// runnow.js — run one automatic pass on demand, to check that everything is wired up.
// Open it with:  /.netlify/functions/runnow?passcode=YOURPASSCODE   (POST or GET)
// Add &dry=1 to see what it would do without writing anything or spending an Odds API call.
const crypto = require('crypto');
const { run } = require('./lib/autorun-core');
const { makeSb } = require('./lib/sb');

function passOk(given) {
  const want = process.env.ADMIN_PASSCODE || '';
  if (!want || typeof given !== 'string') return false;
  const h = s => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(want));
}

exports.handler = async function (event) {
  const q = event.queryStringParameters || {};
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (!passOk(q.passcode || event.headers['x-admin-passcode'])) {
    await new Promise(r => setTimeout(r, 1500)); // slow down guessing
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Wrong passcode' }) };
  }
  try {
    const real = makeSb(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
    const dry = q.dry === '1';
    // Dry run: reads are real, every write is swallowed, and no Odds API call is made.
    const sb = dry ? { ...real, insertIgnore: async () => {}, upsert: async () => {}, patch: async () => {} } : real;
    const summary = await run({ sb, apiKey: dry ? '' : process.env.ODDS_API_KEY });
    return { statusCode: 200, headers, body: JSON.stringify({ dry, ...summary }, null, 2) };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message }) };
  }
};
