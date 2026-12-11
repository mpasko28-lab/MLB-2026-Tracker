// lib/model.js — the daily win-probability model, ported line-for-line from index.html
// (calcTeamDay, pythag, findWar26, normName, mlToImplied and the two-team combine in computeAndLogGame).
// Data tables live in modeldata.json (generated from index.html). If you change the model on the
// page, change it here too — the parity test compares the two.

const DATA = require('./modeldata.json');
const TEAMS = DATA.TEAMS;
const HITTER_26 = DATA.HITTER_26;
const PITCHER_26 = DATA.PITCHER_26;
const PARK_FACTORS = DATA.PARK_FACTORS;

function pythag(rs, ra) {
  const e = 1.83;
  return Math.pow(rs, e) / (Math.pow(rs, e) + Math.pow(ra, e));
}

function normName(name) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/gi, '').toLowerCase().trim()
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '').replace(/\s+/g, ' ').trim();
}

function findWar26(name, data, overrideData, teamAbbr) {
  const src = overrideData || data;
  const n = normName(name);
  if (teamAbbr) {
    for (const p of src) if (normName(p.name) === n && p.team === teamAbbr) return p.war;
  }
  for (const p of src) if (normName(p.name) === n) return p.war;
  return null;
}

function mlToImplied(ml) {
  if (!ml) return null;
  if (ml < 0) return (-ml) / (-ml + 100);
  return 100 / (ml + 100);
}

// overrides = { hit26: [...]|null, pit26: [...]|null }  (the uploaded Steamer RoS CSVs)
function calcTeamDay(team, lineup, spName, isHomeTeam, homeTeamAbbr, overrides) {
  const ov = overrides || {};
  const teamAbbr = team.abbr;
  const parkFactor = PARK_FACTORS[homeTeamAbbr] || 1.0;
  const hfaRS = isHomeTeam ? 20.25 : 0;
  const hfaRA = isHomeTeam ? -20.25 : 0;
  const baseRS = ((parseFloat(team.rs) || 700) + hfaRS) * parkFactor;
  const baseRA = ((parseFloat(team.ra) || 700) + hfaRA) * parkFactor;

  const teamLineupBaseline = HITTER_26
    .filter(p => p.team === teamAbbr && !isNaN(parseFloat(p.war)))
    .sort((a, b) => b.war - a.war).slice(0, 9)
    .reduce((s, p) => s + (parseFloat(p.war) || 0), 0);

  let lineupWar26Sum = 0;
  lineup.forEach(playerName => {
    const war26 = findWar26(playerName, HITTER_26, ov.hit26 || null, teamAbbr);
    lineupWar26Sum += war26 !== null ? war26 : 0;
  });
  const offDelta = lineupWar26Sum - teamLineupBaseline;
  const newRS = baseRS + offDelta * 10;

  const teamSpProj = PITCHER_26
    .filter(p => p.team === teamAbbr && !isNaN(parseFloat(p.war)))
    .sort((a, b) => b.war - a.war).slice(0, 5)
    .reduce((s, p) => s + (parseFloat(p.war) || 0), 0);

  const spWar26 = findWar26(spName, PITCHER_26, ov.pit26 || null, teamAbbr) || 0;
  const spDelta = (spWar26 * 5) - teamSpProj;
  const newRA = baseRA - spDelta * 10;
  const winPct = pythag(Math.max(newRS, 1), Math.max(newRA, 1));
  return { winPct, newRS, newRA };
}

// game = { awayAbbr, homeAbbr, awayLineup[], homeLineup[], awaySP, homeSP, awayML, homeML }
// Returns { ready, awayWin, homeWin, awayEdge, homeEdge, bet: null | {abbr, name, edge, winPct, ml} }
function evaluateGame(game, overrides) {
  const awayTeam = TEAMS.find(t => t.abbr === game.awayAbbr);
  const homeTeam = TEAMS.find(t => t.abbr === game.homeAbbr);
  const hasLineup = game.awayLineup && game.homeLineup && game.awayLineup.length > 0 && game.homeLineup.length > 0;
  const hasSP = game.awaySP && game.homeSP;
  if (!awayTeam || !homeTeam || !hasLineup || !hasSP) return { ready: false, reason: 'no lineup or starter' };

  const a = calcTeamDay(awayTeam, game.awayLineup, game.awaySP, false, game.homeAbbr, overrides);
  const h = calcTeamDay(homeTeam, game.homeLineup, game.homeSP, true, game.homeAbbr, overrides);
  const pA = a.winPct, pB = h.winPct;
  const awayWin = (pA - pA * pB) / (pA + pB - 2 * pA * pB);
  const homeWin = 1 - awayWin;
  if (isNaN(awayWin)) return { ready: false, reason: 'model returned NaN' };

  const out = { ready: true, awayWin, homeWin, awayEdge: null, homeEdge: null, bet: null, awayTeam, homeTeam };
  if (game.awayML !== null && game.awayML !== undefined && game.homeML !== null && game.homeML !== undefined) {
    const awayEdge = awayWin - mlToImplied(game.awayML);
    const homeEdge = homeWin - mlToImplied(game.homeML);
    out.awayEdge = awayEdge; out.homeEdge = homeEdge;
    if (awayEdge > homeEdge && awayEdge > 0) {
      out.bet = { abbr: game.awayAbbr, name: awayTeam.name, edge: awayEdge, winPct: awayWin, ml: game.awayML };
    } else if (homeEdge > 0) {
      out.bet = { abbr: game.homeAbbr, name: homeTeam.name, edge: homeEdge, winPct: homeWin, ml: game.homeML };
    }
  }
  return out;
}

module.exports = { TEAMS, calcTeamDay, evaluateGame, mlToImplied, pythag, normName, findWar26 };
