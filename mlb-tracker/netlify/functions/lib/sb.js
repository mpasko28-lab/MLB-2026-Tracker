// lib/sb.js — tiny Supabase REST helper (no packages). Uses the secret key, server side only.
function makeSb(url, key, fetchImpl) {
  const f = fetchImpl || fetch;
  const base = String(url || '').replace(/\/$/, '');
  const headers = extra => {
    const h = { apikey: key, 'Content-Type': 'application/json', ...(extra || {}) };
    if (key && key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`; // legacy service_role JWT
    return h;
  };
  async function check(res, what) {
    if (!res.ok) throw new Error(`Supabase ${what} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  return {
    async getAll(path) {
      const out = [];
      for (let offset = 0; offset < 50000; offset += 1000) {
        const sep = path.includes('?') ? '&' : '?';
        const res = await f(`${base}/rest/v1/${path}${sep}limit=1000&offset=${offset}`, { headers: headers() });
        await check(res, 'read');
        const page = await res.json();
        out.push(...page);
        if (page.length < 1000) break;
      }
      return out;
    },
    // Insert rows; rows that already exist (same conflict key) are left untouched.
    async insertIgnore(table, rows, onConflict) {
      if (!rows.length) return;
      const res = await f(`${base}/rest/v1/${table}?on_conflict=${onConflict}`, {
        method: 'POST', headers: headers({ Prefer: 'resolution=ignore-duplicates,return=minimal' }), body: JSON.stringify(rows)
      });
      await check(res, 'insert');
    },
    async upsert(table, rows, onConflict) {
      if (!rows.length) return;
      const res = await f(`${base}/rest/v1/${table}?on_conflict=${onConflict}`, {
        method: 'POST', headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(rows)
      });
      await check(res, 'upsert');
    },
    async patch(table, filter, values) {
      const res = await f(`${base}/rest/v1/${table}?${filter}`, {
        method: 'PATCH', headers: headers({ Prefer: 'return=minimal' }), body: JSON.stringify(values)
      });
      await check(res, 'update');
    }
  };
}
module.exports = { makeSb };
