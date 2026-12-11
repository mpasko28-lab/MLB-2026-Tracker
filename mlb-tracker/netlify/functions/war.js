// war.js — stores your uploaded Steamer RoS CSVs (the "Upload & Summary" tab) so the automatic run can use them.
// GET  -> { hit26, pit26 }  (public; it's projection data, nothing personal)
// POST -> { kind: 'hit26' | 'pit26', data: [...] | null }   header x-admin-passcode   (null = reset to preseason)
const crypto = require('crypto');
const { makeSb } = require('./lib/sb');
const HEADERS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-admin-passcode',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store'
};
const reply = (statusCode, obj) => ({ statusCode, headers: HEADERS, body: JSON.stringify(obj) });
function passOk(given) {
  const want = process.env.ADMIN_PASSCODE || '';
  if (!want || typeof given !== 'string') return false;
  const h = s => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(want));
}
exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: HEADERS, body: '' };
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) return reply(500, { error: 'Backup is not configured' });
  const sb = makeSb(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
  try {
    if (event.httpMethod === 'GET') {
      const rows = await sb.getAll('war_overrides?select=key,data');
      const out = { hit26: null, pit26: null };
      for (const r of rows) if (r.key in out) out[r.key] = (Array.isArray(r.data) && r.data.length) ? r.data : null;
      return reply(200, out);
    }
    if (event.httpMethod === 'POST') {
      if (!passOk(event.headers['x-admin-passcode'])) return reply(401, { error: 'Wrong passcode' });
      if ((event.body || '').length > 3000000) return reply(413, { error: 'Too large' });
      let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Bad JSON' }); }
      if (body.kind !== 'hit26' && body.kind !== 'pit26') return reply(400, { error: 'kind must be hit26 or pit26' });
      let data = body.data;
      if (data !== null) {
        if (!Array.isArray(data) || data.length > 6000) return reply(400, { error: 'data must be a list' });
        data = data.map(p => ({ name: String(p.name || '').slice(0, 80), team: String(p.team || '').slice(0, 8), war: Number(p.war) }))
                   .filter(p => p.name && Number.isFinite(p.war));
        if (!data.length) return reply(400, { error: 'no valid rows' });
      }
      // null (reset) is stored as an empty list so a reset is also remembered
      await sb.upsert('war_overrides', [{ key: body.kind, data: data === null ? [] : data, updated_at: new Date().toISOString() }], 'key');
      return reply(200, { saved: data === null ? 0 : data.length });
    }
    return reply(405, { error: 'Method not allowed' });
  } catch (e) { return reply(500, { error: e.message }); }
};
