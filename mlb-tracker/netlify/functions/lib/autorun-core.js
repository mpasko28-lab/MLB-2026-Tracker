// lib/autorun-core.js — one pass of the automatic run. Called every few minutes by autorun.js (scheduled)
// and on demand by runnow.js. Everything it touches is injected, so tests can replay days with fake data.
//
// Each pass:
//   1. Reads today's MLB schedule (lineups, probable starters, status, scores).
//   2. For games starting in the next WINDOW_MIN minutes that are still "Preview" and have no logged bet:
//        - finds a moneyline: saved line -> MLB Stats API line -> one Odds API call (budget-guarded)
//        - runs the model; if there is a positive edge, logs the bet ONCE (never overwritten later)
//   3. Grades any pending bets whose games are final.

const { evaluateGame, mlToImplied } = require('./model');
const { MLB_ID_TO_ABBR, parseOddsApi } = require('./odds');

const WINDOW_MIN = 60;          // start looking this many minutes before first pitch
const SAVE_ODDS_WITHIN_MIN = 90; // when one call is made, keep the lines of every game starting this soon
const MAX_ATTEMPTS = 2;         // Odds API tries per game before giving up on it
const MONTHLY_CAP = 490;        // stop calling the Odds API at this many calls in a month (free plan is 500)
const MIN_REMAINING = 10;       // ...or when the API says this few credits are left

const etDate = d => d.toLocaleString('en-CA', { timeZone: 'America/New_York' }).split(',')[0];
const etMonth = d => etDate(d).slice(0, 7);

async function getJson(fetchImpl, url, ms = 8000) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${url.split('?')[0]} -> ${res.status}`);
  return res.json();
}

function scheduleUrl(date) {
  return `https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${date}&hydrate=lineups,probablePitcher,linescore,odds&_t=${Date.now()}`;
}

function shapeGame(g, date) {
  const awayAbbr = MLB_ID_TO_ABBR[g.teams?.away?.team?.id];
  const homeAbbr = MLB_ID_TO_ABBR[g.teams?.home?.team?.id];
  if (!awayAbbr || !homeAbbr) return null;
  let mlbAwayML = null, mlbHomeML = null;
  for (const o of g.odds || []) if (o.market === 'h2h') { mlbAwayML = o.awayOdds ?? null; mlbHomeML = o.homeOdds ?? null; }
  return {
    gameId: String(g.gamePk), date, awayAbbr, homeAbbr,
    start: g.gameDate ? new Date(g.gameDate) : null,
    status: g.status?.abstractGameState || 'Preview',
    detailed: g.status?.detailedState || '',
    awayLineup: (g.lineups?.awayPlayers || []).slice(0, 9).map(p => p.fullName).filter(Boolean),
    homeLineup: (g.lineups?.homePlayers || []).slice(0, 9).map(p => p.fullName).filter(Boolean),
    awaySP: g.teams?.away?.probablePitcher?.fullName || null,
    homeSP: g.teams?.home?.probablePitcher?.fullName || null,
    awayScore: g.teams?.away?.score ?? null, homeScore: g.teams?.home?.score ?? null,
    mlbAwayML, mlbHomeML
  };
}

async function readWarOverrides(sb) {
  try {
    const rows = await sb.getAll('war_overrides?select=key,data');
    const o = {};
    for (const r of rows) o[r.key] = (Array.isArray(r.data) && r.data.length) ? r.data : null; // empty list = reset to preseason
    return { hit26: o.hit26 || null, pit26: o.pit26 || null };
  } catch (e) { return { hit26: null, pit26: null, error: e.message }; }
}

// Budget-guarded, at most one Odds API call per pass. Returns { lines, paused, reason }.
async function callOddsApi({ sb, fetchImpl, apiKey, now, log }) {
  const month = etMonth(now);
  const usage = (await sb.getAll(`odds_usage?month=eq.${month}&select=month,calls,remaining`))[0] || { month, calls: 0, remaining: null };
  if (!apiKey) return { lines: [], paused: true, reason: 'no ODDS_API_KEY' };
  if (usage.calls >= MONTHLY_CAP || (usage.remaining !== null && usage.remaining !== undefined && usage.remaining <= MIN_REMAINING)) {
    log(`odds paused: ${usage.calls} calls this month, remaining=${usage.remaining}`);
    return { lines: [], paused: true, reason: `monthly cap reached (${usage.calls} calls)` };
  }
  const url = `https://api.the-odds-api.com/v4/sports/baseball_mlb/odds/?apiKey=${apiKey}&regions=us&markets=h2h&oddsFormat=american&bookmakers=draftkings,fanduel,betmgm`;
  let res;
  try { res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) }); }
  catch (e) { return { lines: [], paused: false, reason: 'odds api unreachable' }; }
  // Count the call even if it failed (it may still have used a credit), and remember what the API says is left.
  const rem = res.headers && res.headers.get ? parseInt(res.headers.get('x-requests-remaining'), 10) : NaN;
  await sb.upsert('odds_usage', [{ month, calls: usage.calls + 1, remaining: Number.isFinite(rem) ? rem : usage.remaining ?? null }], 'month');
  if (!res.ok) return { lines: [], paused: false, reason: `odds api status ${res.status}` };
  return { lines: parseOddsApi(await res.json()), paused: false, calls: usage.calls + 1 };
}

function lineFor(oddsLines, g) {
  const cands = oddsLines.filter(o => o.awayAbbr === g.awayAbbr && o.homeAbbr === g.homeAbbr);
  if (!cands.length) return null;
  return cands.reduce((best, o) => Math.abs(new Date(o.commenceTime) - g.start) < Math.abs(new Date(best.commenceTime) - g.start) ? o : best);
}

async function run({ sb, fetchImpl = fetch, apiKey, now = new Date(), log = () => {} }) {
  const today = etDate(now);
  const season = parseInt(today.slice(0, 4), 10);
  const summary = { today, checked: 0, candidates: 0, logged: [], waiting: [], oddsCalls: 0, oddsPaused: null, graded: [], errors: [] };

  // ---- 1. schedule
  const sched = await getJson(fetchImpl, scheduleUrl(today));
  const games = [];
  for (const d of sched.dates || []) for (const g of d.games || []) { const s = shapeGame(g, today); if (s) games.push(s); }
  summary.checked = games.length;

  // ---- 2. candidates: Preview, starts within the window, no bet logged yet
  const ids = games.map(g => g.gameId);
  const logged = ids.length ? await sb.getAll(`bet_log?season=eq.${season}&type=eq.daily&game_id=in.(${ids.join(',')})&select=game_id`) : [];
  const alreadyLogged = new Set(logged.map(r => r.game_id));
  const candidates = games.filter(g => {
    if (!g.start || g.status !== 'Preview' || alreadyLogged.has(g.gameId)) return false;
    const mins = (g.start - now) / 60000;
    return mins > 0 && mins <= WINDOW_MIN;
  });
  summary.candidates = candidates.length;

  if (candidates.length) {
    const overrides = await readWarOverrides(sb);
    if (overrides.error) summary.errors.push('war overrides: ' + overrides.error);
    const ready = candidates.filter(g => g.awayLineup.length && g.homeLineup.length && g.awaySP && g.homeSP);
    for (const g of candidates) if (!ready.includes(g)) summary.waiting.push(`${g.awayAbbr}@${g.homeAbbr} (no lineup/starter yet)`);

    // ---- 3. moneylines: saved -> MLB Stats API -> one Odds API call
    const saved = ready.length ? await sb.getAll(`game_odds?game_id=in.(${ready.map(g => g.gameId).join(',')})&select=game_id,away_ml,home_ml,attempts`) : [];
    const savedBy = new Map(saved.map(r => [r.game_id, r]));
    const mlOf = new Map();
    for (const g of ready) {
      const s = savedBy.get(g.gameId);
      if (s && s.away_ml !== null && s.home_ml !== null) mlOf.set(g.gameId, { awayML: s.away_ml, homeML: s.home_ml, source: 'saved' });
      else if (g.mlbAwayML !== null && g.mlbHomeML !== null) mlOf.set(g.gameId, { awayML: g.mlbAwayML, homeML: g.mlbHomeML, source: 'mlb-api' });
    }
    const needLine = ready.filter(g => !mlOf.has(g.gameId) && ((savedBy.get(g.gameId) || {}).attempts || 0) < MAX_ATTEMPTS);
    if (needLine.length) {
      const r = await callOddsApi({ sb, fetchImpl, apiKey, now, log });
      if (r.paused) summary.oddsPaused = r.reason;
      if (r.calls) summary.oddsCalls = 1;
      if (r.reason && !r.paused) summary.errors.push('odds: ' + r.reason);
      if (!r.paused) {
        const rows = [];
        for (const g of games) {
          const mins = g.start ? (g.start - now) / 60000 : -1;
          if (g.status !== 'Preview' || mins <= 0 || mins > SAVE_ODDS_WITHIN_MIN) continue;
          const l = lineFor(r.lines, g);
          const prior = (savedBy.get(g.gameId) || {}).attempts || 0;
          const wasNeeded = needLine.includes(g);
          if (l) {
            rows.push({ game_id: g.gameId, season, away_ml: l.awayML, home_ml: l.homeML, attempts: prior + (wasNeeded ? 1 : 0) });
            if (wasNeeded) mlOf.set(g.gameId, { awayML: l.awayML, homeML: l.homeML, source: 'odds-api' });
          } else if (wasNeeded) {
            rows.push({ game_id: g.gameId, season, away_ml: null, home_ml: null, attempts: prior + 1 });
          }
        }
        await sb.upsert('game_odds', rows.filter(r2 => !(r2.away_ml === null && alreadyHasLine(savedBy, r2.game_id))), 'game_id');
      }
    }

    // ---- 4. model + log bets (once)
    const toLog = [];
    for (const g of ready) {
      const ml = mlOf.get(g.gameId);
      if (!ml) { summary.waiting.push(`${g.awayAbbr}@${g.homeAbbr} (no moneyline)`); continue; }
      const ev = evaluateGame({ ...g, awayML: ml.awayML, homeML: ml.homeML }, overrides);
      if (!ev.ready) { summary.waiting.push(`${g.awayAbbr}@${g.homeAbbr} (${ev.reason})`); continue; }
      if (!ev.bet) continue; // no edge on either side — nothing to log (may re-check next pass)
      const entry = {
        type: 'daily', date: g.date, gameId: g.gameId,
        matchup: `${ev.awayTeam.name} @ ${ev.homeTeam.name}`,
        betOn: ev.bet.name, betAbbr: ev.bet.abbr, awayAbbr: g.awayAbbr, homeAbbr: g.homeAbbr,
        modelPct: (ev.bet.winPct * 100).toFixed(1),
        vegasPct: (mlToImplied(ev.bet.ml) * 100).toFixed(1),
        edge: (ev.bet.edge * 100).toFixed(1),
        vegasML: ev.bet.ml, result: 'P', score: '—', source: 'server', loggedAt: now.toISOString()
      };
      toLog.push({
        season, type: 'daily', game_id: g.gameId, date: g.date, matchup: entry.matchup,
        bet_on: entry.betOn, bet_abbr: entry.betAbbr, away_abbr: g.awayAbbr, home_abbr: g.homeAbbr,
        model_pct: parseFloat(entry.modelPct), vegas_pct: parseFloat(entry.vegasPct), edge: parseFloat(entry.edge),
        vegas_ml: entry.vegasML, result: 'P', score: null, details: entry
      });
      summary.logged.push(`${entry.betAbbr} ${entry.edge}% (${entry.matchup})`);
    }
    await sb.insertIgnore('bet_log', toLog, 'season,game_id'); // ignore-duplicates: a logged bet is never rewritten
  }

  // ---- 5. grade pending bets
  try {
    const pending = await sb.getAll(`bet_log?season=eq.${season}&type=eq.daily&result=eq.P&select=game_id,date,bet_abbr,away_abbr,home_abbr`);
    const dates = [...new Set(pending.map(p => p.date).filter(Boolean))].filter(d => d <= today).slice(0, 7);
    const finals = new Map();
    for (const d of dates) {
      const s = d === today ? sched : await getJson(fetchImpl, scheduleUrl(d));
      for (const dd of s.dates || []) for (const g of dd.games || []) {
        if (g.status?.abstractGameState === 'Final' && g.teams?.away?.score != null && g.teams?.home?.score != null) {
          finals.set(String(g.gamePk), { away: g.teams.away.score, home: g.teams.home.score });
        }
      }
    }
    for (const p of pending) {
      const f = finals.get(String(p.game_id));
      if (!f || f.away === f.home) continue;
      const betIsAway = p.bet_abbr === p.away_abbr;
      const won = betIsAway ? f.away > f.home : f.home > f.away;
      await sb.patch('bet_log', `season=eq.${season}&game_id=eq.${p.game_id}&result=eq.P`, { result: won ? 'W' : 'L', score: `${f.away}-${f.home}` });
      summary.graded.push(`${p.bet_abbr} ${won ? 'W' : 'L'} ${f.away}-${f.home}`);
    }
  } catch (e) { summary.errors.push('grading: ' + e.message); }

  return summary;
}

function alreadyHasLine(savedBy, id) {
  const s = savedBy.get(id);
  return !!(s && s.away_ml !== null && s.home_ml !== null);
}

module.exports = { run, WINDOW_MIN, MONTHLY_CAP, MAX_ATTEMPTS };
