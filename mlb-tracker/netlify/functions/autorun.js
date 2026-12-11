// autorun.js — runs on a schedule (see netlify.toml). Fetches lineups/odds shortly before each game,
// runs the model, logs flagged bets to Supabase, and grades finished games. No browser needed.
const { run } = require('./lib/autorun-core');
const { makeSb } = require('./lib/sb');

exports.handler = async function () {
  try {
    const sb = makeSb(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
    const summary = await run({ sb, apiKey: process.env.ODDS_API_KEY, log: m => console.log(m) });
    console.log('autorun', JSON.stringify(summary));
    return { statusCode: 200, body: JSON.stringify(summary) };
  } catch (e) {
    console.error('autorun failed:', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
