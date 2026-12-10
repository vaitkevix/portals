/* SH | Versija frontendiem: GET /sh/api/ver → { ok, v, a: { sh, aizv, … } }.
   Katras lietotnes index no GitHub Pages ar to pašu CF kešu kā /sh* proxy (cacheTtl 60) → lapas satura hash (ne ETag).
   v = visu kopā īss hash; mainās tikai, kad mainās kāda index.html saturs. Publisks, bez personas datiem. © VAITKEVIX */
let MEM = null;   // { at, body } — izolāta kešs 30 s
const h12 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)))].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
export async function verApi(SITES, SITE_KEY) {
  const H = { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  if (MEM && Date.now() - MEM.at < 30e3) return new Response(MEM.body, { headers: H });
  const keys = Object.keys(SITES);
  const tags = await Promise.all(keys.map(async (base) => {
    try {
      const r = await fetch(SITES[base] + '/', { headers: { 'User-Agent': 'vaitkevix-proxy' }, cf: { cacheTtl: 60, cacheEverything: true } });
      if (r.status !== 200) { if (r.body) r.body.cancel(); return ''; }
      // Saturs, nevis ETag: GitHub Pages ETag mainās ar katru pārbūvi (arī PDF/README push), kaut lapa nav mainījusies → viltus «Ir jauna versija»
      const d = new Uint8Array(await crypto.subtle.digest('SHA-1', await r.arrayBuffer()));
      return [...d].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
  }));
  if (tags.some(t => !t)) return new Response(JSON.stringify({ ok: false, error: 'Versiju neizdevās noteikt' }), { headers: H });   // nepilnīgs → klients neko nedara
  const a = {};
  for (let i = 0; i < keys.length; i++) a[SITE_KEY[keys[i]] || 'sh'] = tags[i].slice(0, 12);
  const v = await h12(keys.map(k => a[SITE_KEY[k] || 'sh']).join('|'));
  const body = JSON.stringify({ ok: true, v, a, t: new Date().toISOString() });
  MEM = { at: Date.now(), body };
  return new Response(body, { headers: H });
}
