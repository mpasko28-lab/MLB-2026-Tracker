// lib/plays-core.js — the biggest swings of a game, with a video link for each.
// Sources (both MLB Stats API, read-only):
//   /api/v1/game/{pk}/winProbability   -> per plate appearance: home win probability and how much the play added
//   /api/v1.1/game/{pk}/feed/live      -> play descriptions, inning, score, and each pitch's playId
// Video link: Baseball Savant plays the clip for a playId:  https://baseballsavant.mlb.com/sporty-videos?playId=<id>
// Nothing here uses the Odds API or the database.

const TOP_N = 4;

function pct(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${url.split('?')[0]} -> ${res.status}`);
  return res.json();
}

function videoIdFor(play) {
  const evs = play && play.playEvents ? play.playEvents : [];
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i] && evs[i].playId && evs[i].isPitch) return evs[i].playId; // the pitch that ended the at-bat
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i] && evs[i].playId) return evs[i].playId;
  return null;
}

async function keyPlays({ gameId, fetchImpl = fetch, topN = TOP_N }) {
  if (!/^\d{5,9}$/.test(String(gameId))) throw new Error('bad gameId');
  const pk = String(gameId);
  const [wp, feed] = await Promise.all([
    getJson(fetchImpl, `https://statsapi.mlb.com/api/v1/game/${pk}/winProbability`),
    getJson(fetchImpl, `https://statsapi.mlb.com/api/v1.1/game/${pk}/feed/live`)
  ]);
  const rows = Array.isArray(wp) ? wp : (wp && wp.winProbability) || [];
  const plays = (feed.liveData && feed.liveData.plays && feed.liveData.plays.allPlays) || [];
  const status = feed.gameData && feed.gameData.status && feed.gameData.status.abstractGameState;
  const teams = feed.gameData && feed.gameData.teams || {};
  // probabilities may come as 0-100 or 0-1; work in percentage points either way
  const maxProb = Math.max(0, ...rows.map(r => pct(r.homeTeamWinProbability) || 0));
  const k = maxProb > 1.0001 ? 1 : 100;

  const swings = rows.map((r, i) => {
    const idx = (r.atBatIndex !== undefined && r.atBatIndex !== null) ? r.atBatIndex : (r.about && r.about.atBatIndex !== undefined ? r.about.atBatIndex : i);
    const homeAdded = pct(r.homeTeamWinProbabilityAdded);
    return { idx, homeAdded: homeAdded === null ? null : homeAdded * k, li: pct(r.leverageIndex), r };
  }).filter(x => x.homeAdded !== null && x.homeAdded !== 0);

  swings.sort((a, b) => Math.abs(b.homeAdded) - Math.abs(a.homeAdded));
  const top = swings.slice(0, topN).sort((a, b) => a.idx - b.idx);

  const out = top.map(x => {
    const play = plays.find(p => p.atBatIndex === x.idx) || plays[x.idx] || {};
    const about = play.about || (x.r && x.r.about) || {};
    const result = play.result || (x.r && x.r.result) || {};
    const id = videoIdFor(play);
    return {
      inning: about.inning ? `${about.halfInning === 'top' || about.isTopInning ? 'Top' : 'Bot'} ${about.inning}` : null,
      description: result.description || result.event || '(no description)',
      event: result.event || null,
      score: (result.awayScore !== undefined && result.homeScore !== undefined) ? `${result.awayScore}-${result.homeScore}` : null,
      awaySwing: +(-x.homeAdded).toFixed(1),   // percentage points the play added for the AWAY team (negative = helped home)
      homeSwing: +x.homeAdded.toFixed(1),
      leverage: x.li === null ? null : +x.li.toFixed(2),
      videoUrl: id ? `https://baseballsavant.mlb.com/sporty-videos?playId=${id}` : null
    };
  });
  return {
    gameId: pk, final: status === 'Final',
    away: teams.away && teams.away.abbreviation || null, home: teams.home && teams.home.abbreviation || null,
    plays: out,
    gamedayUrl: `https://www.mlb.com/gameday/${pk}`,
    note: 'Swing = change in win probability from that plate appearance. Videos open on Baseball Savant.'
  };
}

module.exports = { keyPlays };
