// games.js — Netlify serverless function
// Returns today's schedule with lineups, starters, and moneylines for the page.
// Moneylines come from the lines the scheduled run already saved in Supabase (game_odds),
// then the MLB Stats API odds field. This function NEVER calls the Odds API, so visitors can't use up credits.

const { MLB_ID_TO_ABBR } = require('./lib/odds');
const { makeSb } = require('./lib/sb');

exports.handler = async function(event, context) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  };
  try {
    const today = new Date().toLocaleString('en-CA', { timeZone: 'America/New_York' }).split(',')[0];
    const schedRes = await fetch(`https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${today}&hydrate=lineups,probablePitcher,linescore,odds&_t=${Date.now()}`);
    const schedData = await schedRes.json();

    // Saved moneylines from the scheduled run
    const savedMl = new Map();
    try {
      const ids = [];
      for (const d of schedData.dates || []) for (const g of d.games || []) ids.push(g.gamePk);
      if (ids.length && process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
        const sb = makeSb(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
        const rows = await sb.getAll(`game_odds?game_id=in.(${ids.join(',')})&select=game_id,away_ml,home_ml`);
        for (const r of rows) if (r.away_ml !== null && r.home_ml !== null) savedMl.set(String(r.game_id), r);
      }
    } catch (e) { console.error('saved odds read failed:', e.message); }

    const games = [];
    for (const dateObj of schedData.dates || []) {
      for (const g of dateObj.games || []) {
        const awayAbbr = MLB_ID_TO_ABBR[g.teams?.away?.team?.id];
        const homeAbbr = MLB_ID_TO_ABBR[g.teams?.home?.team?.id];
        if (!awayAbbr || !homeAbbr) continue;

        const awayLineup = (g.lineups?.awayPlayers || []).slice(0, 9).map(p => p.fullName).filter(Boolean);
        const homeLineup = (g.lineups?.homePlayers || []).slice(0, 9).map(p => p.fullName).filter(Boolean);
        const awaySP = g.teams?.away?.probablePitcher?.fullName || null;
        const homeSP = g.teams?.home?.probablePitcher?.fullName || null;
        const gameTime = g.gameDate
          ? new Date(g.gameDate).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })
          : '';

        let awayML = null, homeML = null, mlSource = null;
        const saved = savedMl.get(String(g.gamePk));
        if (saved) { awayML = saved.away_ml; homeML = saved.home_ml; mlSource = 'odds-api'; }
        if (awayML === null && g.odds) {
          for (const odd of g.odds) {
            if (odd.market === 'h2h') { awayML = odd.awayOdds ?? null; homeML = odd.homeOdds ?? null; mlSource = 'mlb-api'; }
          }
        }
        if (awayML === null) mlSource = 'manual';

        games.push({
          gameId: String(g.gamePk), date: today, awayAbbr, homeAbbr, awayLineup, homeLineup, awaySP, homeSP,
          time: gameTime, awayML, homeML, mlSource, status: g.status?.abstractGameState || 'Preview'
        });
      }
    }
    return { statusCode: 200, headers, body: JSON.stringify({ games }) };
  } catch(e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message, games: [] }) };
  }
};
