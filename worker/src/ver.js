/* SH | Versija frontendiem: GET /sh/api/ver → { ok, v, a: { sh, aizv, … } }.
   Automātiskā pārbaude IZSLĒGTA (2026-12-10): «Ir jauna versija» parādās TIKAI tad, kad administrators nomaina kv 'ver:force'
   (piem. pēc nopietniem darbiem). Tad visiem, atverot lietotni, parādās «Atjaunot».
   Nomainīt: bunx wrangler d1 execute aizvietosana --remote --command "INSERT OR REPLACE INTO kv(k,v) VALUES('ver:force','<jauns teksts>')"
   Publisks, bez personas datiem. © VAITKEVIX */
export async function verApi(env, kvGet, SITE_KEY) {
  const H = { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  const v = String((await kvGet(env.DB, 'ver:force')) || '0');
  const a = { sh: v }; Object.values(SITE_KEY).forEach(k => { a[k] = v; });
  return new Response(JSON.stringify({ ok: true, v, a, t: new Date().toISOString() }), { headers: H });
}
