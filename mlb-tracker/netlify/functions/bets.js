// bets.js — Netlify function: shared bet log backed up in Supabase (plain REST, no packages)
//
// GET  /.netlify/functions/bets?season=2026
//        -> { rows: [...bet entries...], pastSeasons: { "2026": {w, l} }, season }
//        Public, read-only. The bet log is the model's record, so nothing personal is in it.
// POST /.netlify/functions/bets   body: { rows: [...] }   header: x-admin-passcode
//        -> upserts rows. Only someone who knows ADMIN_PASSCODE can write.
//
// Netlify environment variables: SUPABASE_URL, SUPABASE_SECRET_KEY, ADMIN_PASSCODE

const crypto = require('crypto');

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-passcode',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store'
};

const reply = (statusCode, obj) => ({ statusCode, headers: HEADERS, body: JSON.stringify(obj) });

function sbHeaders(extra) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const h = { apikey: key, 'Content-Type': 'application/json', ...(extra || {}) };
  // Legacy service_role keys are JWTs and also need the Authorization header.
  if (key && key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
  return h;
}

// Read every row of a query (Supabase returns at most 1000 per request).
async function sbGetAll(path) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, '');
  const out = [];
  const PAGE = 1000;
  for (let offset = 0; offset < 50000; offset += PAGE) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${base}/rest/v1/${path}${sep}limit=${PAGE}&offset=${offset}`, { headers: sbHeaders() });
    if (!res.ok) throw new Error(`Supabase read failed: ${res.status}`);
    const page = await res.json();
    out.push(...page);
    if (page.length < PAGE) break;
  }
  return out;
}

function passcodeOk(given) {
  const want = process.env.ADMIN_PASSCODE || '';
  if (!want || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

const numOrNull = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const intOrNull = v => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : null; };
const textOrNull = (v, max = 200) => (v === null || v === undefined || v === '') ? null : String(v).slice(0, max);

// Turn whatever the browser sent into a clean row; reject anything malformed.
function cleanRow(r) {
  if (!r || typeof r !== 'object') return null;
  const season = intOrNull(r.season);
  if (!season || season < 2019 || season > 2100) return null;
  if (r.type !== 'daily' && r.type !== 'season') return null;
  const gameId = textOrNull(r.game_id, 64);
  if (!gameId) return null;
  const result = ['W', 'L', 'P', 'PUSH'].includes(r.result) ? r.result : 'P';
  let details = (r.details && typeof r.details === 'object') ? r.details : {};
  if (JSON.stringify(details).length > 5000) details = {};
  return {
    season, type: r.type, game_id: gameId,
    date: textOrNull(r.date, 20), matchup: textOrNull(r.matchup),
    bet_on: textOrNull(r.bet_on), bet_abbr: textOrNull(r.bet_abbr, 8),
    away_abbr: textOrNull(r.away_abbr, 8), home_abbr: textOrNull(r.home_abbr, 8),
    model_pct: numOrNull(r.model_pct), vegas_pct: numOrNull(r.vegas_pct), edge: numOrNull(r.edge),
    vegas_ml: intOrNull(r.vegas_ml), result, score: textOrNull(r.score, 20), details
  };
}

// Rebuild the browser's bet-log entry from a database row.
function fromRow(r) {
  const d = (r.details && typeof r.details === 'object') ? r.details : {};
  const entry = { ...d, type: r.type, result: r.result };
  if (r.score !== null && r.score !== undefined) entry.score = r.score;
  else if (r.type === 'daily' && entry.score === undefined) entry.score = '—';
  if (r.type === 'season' && !entry.abbr) entry.abbr = r.bet_abbr;
  return entry;
}

exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: HEADERS, body: '' };
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
    return reply(500, { error: 'Backup is not configured' });
  }
  const base = process.env.SUPABASE_URL.replace(/\/$/, '');

  try {
    if (event.httpMethod === 'GET') {
      const season = intOrNull(event.queryStringParameters && event.queryStringParameters.season) || new Date().getFullYear();
      const rows = await sbGetAll(`bet_log?season=eq.${season}&order=id.asc`);
      const past = await sbGetAll(`bet_log?type=eq.season&season=lt.${season}&select=season,result&order=id.asc`);
      const pastSeasons = {};
      for (const p of past) {
        const y = String(p.season);
        pastSeasons[y] = pastSeasons[y] || { w: 0, l: 0 };
        if (p.result === 'W') pastSeasons[y].w++;
        if (p.result === 'L') pastSeasons[y].l++;
      }
      return reply(200, { season, rows: rows.map(fromRow), pastSeasons });
    }

    if (event.httpMethod === 'POST') {
      if (!passcodeOk(event.headers['x-admin-passcode'])) return reply(401, { error: 'Wrong passcode' });
      if ((event.body || '').length > 2000000) return reply(413, { error: 'Too large' });
      let body;
      try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Bad JSON' }); }
      if (!Array.isArray(body.rows) || body.rows.length > 5000) return reply(400, { error: 'rows must be an array' });
      const rows = body.rows.map(cleanRow).filter(Boolean);
      if (!rows.length) return reply(200, { saved: 0 });

      // Never let a stale browser turn a graded bet back into pending.
      const seasons = [...new Set(rows.map(r => r.season))];
      const existing = await sbGetAll(`bet_log?season=in.(${seasons.join(',')})&select=season,game_id,result,score`);
      const have = new Map(existing.map(e => [`${e.season}|${e.game_id}`, e]));
      for (const r of rows) {
        const e = have.get(`${r.season}|${r.game_id}`);
        if (e && e.result !== 'P' && r.result === 'P') {
          r.result = e.result; r.score = e.score;
          r.details = { ...r.details, result: e.result, score: e.score };
        }
      }

      for (let i = 0; i < rows.length; i += 500) {
        const res = await fetch(`${base}/rest/v1/bet_log?on_conflict=season,game_id`, {
          method: 'POST',
          headers: sbHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
          body: JSON.stringify(rows.slice(i, i + 500))
        });
        if (!res.ok) throw new Error(`Supabase write failed: ${res.status} ${await res.text()}`);
      }
      return reply(200, { saved: rows.length });
    }

    return reply(405, { error: 'Method not allowed' });
  } catch (e) {
    return reply(500, { error: e.message });
  }
};
