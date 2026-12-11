// plays.js — the biggest win-probability swings of one game, with video links. Public and read-only.
//   /.netlify/functions/plays?gameId=831234
// Only reads MLB's public data (no database, no keys, no Odds API credits). Finished games are cached for an hour.
const { keyPlays } = require('./lib/plays-core');

exports.handler = async function (event) {
  const q = event.queryStringParameters || {};
  try {
    const out = await keyPlays({ gameId: q.gameId });
    return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': out.final ? 'public, max-age=3600' : 'no-store' }, body: JSON.stringify(out) };
  } catch (e) {
    const bad = /bad gameId/.test(e.message);
    return { statusCode: bad ? 400 : 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: bad ? 'bad gameId' : 'could not load plays' }) };
  }
};
