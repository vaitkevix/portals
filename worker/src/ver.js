/* SH | Versija frontendiem: GET /sh/api/ver → { ok, v, a: { sh, aizv, … } }.
   Katras lietotnes index no GitHub Pages ar to pašu CF kešu kā /sh* proxy (cacheTtl 60) → ETag (mtime-izmērs).
   v = visu kopā īss hash; mainās ar jebkuru push portālā vai lietotnē. Publisks, bez personas datiem. © VAITKEVIX */
let MEM = null;   // { at, body } — izolāta kešs 30 s
const h12 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)))].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
export async function verApi(SITES, SITE_KEY) {
  const H = { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  if (MEM && Date.now() - MEM.at < 30e3) return new Response(MEM.body, { headers: H });
  const keys = Object.keys(SITES);
  const tags = await Promise.all(keys.map(async (base) => {
    try {
      const r = await fetch(SITES[base] + '/', { headers: { 'User-Agent': 'vaitkevix-proxy' }, cf: { cacheTtl: 60, cacheEverything: true } });
      const t = r.status === 200 ? (r.headers.get('etag') || r.headers.get('last-modified') || '') : '';
      if (r.body) r.body.cancel();
      return t;
    } catch (e) { return ''; }
  }));
  if (tags.some(t => !t)) return new Response(JSON.stringify({ ok: false, error: 'Versiju neizdevās noteikt' }), { headers: H });   // nepilnīgs → klients neko nedara
  const a = {};
  for (let i = 0; i < keys.length; i++) a[SITE_KEY[keys[i]] || 'sh'] = await h12(tags[i].replace(/^W\//, ''));
  const v = await h12(keys.map(k => a[SITE_KEY[k] || 'sh']).join('|'));
  const body = JSON.stringify({ ok: true, v, a, t: new Date().toISOString() });
  MEM = { at: Date.now(), body };
  return new Response(body, { headers: H });
}
