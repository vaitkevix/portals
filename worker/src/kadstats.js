/* SH | Kadastra platības un darbu apjoms — VIENA loģika visur (Worker moduļi + lietotnes caur /sh/api/kad.js → window.SHKAD). © VAITKEVIX
 * Uzkopjamā platība (lietotāja lēmums 2026-12-08) = VISAS koplietošanas telpas no kadastra (pagrabi, bēniņi, stāvvietas, ārtelpas — nekas netiek atņemts).
 * factory() ir pašpietiekama (bez importiem) — tās teksts tiek nosūtīts pārlūkam, tāpēc iekšā tikai tīrs JS. */
function factory() {
  const isPark = (x) => /auto\s*st[āa]v|st[āa]vviet|garā[žz]|garaz|auto\s*novietn|transportlīdzekļ|brauktuv|\b124[12]\b/i.test(String(x || ''));   // «ratiņu novietne» NAV stāvvieta
  const gPark = (g) => !!g && (g.park === true || (g.park !== false && (isPark(g.nosaukums + ' ' + g.lv) || (Array.isArray(g.telpas_n) && g.telpas_n.some(isPark)))));
  const overGround = (x) => /virszem|ārtelp/i.test(String(x || ''));
  const cap = (x) => x ? x.charAt(0).toUpperCase() + x.slice(1) : x;
  const r1 = (v) => Math.round((+v || 0) * 10) / 10;
  /* Vecie saglabātie dati: «Kāpnes 396.2 m² (×31); …» → [{nosaukums, m2, skaits}] */
  function parseTelpas(str) {
    const o = {}; String(str || '').split(';').forEach(x => { const m = x.trim().match(/^(.+?)\s+([\d.,]+)\s*m²(?:\s*\(×(\d+)\))?$/); if (!m) return;
      const k = m[1].trim().toLowerCase(), e = o[k] || (o[k] = { nosaukums: cap(m[1].trim()), m2: 0, skaits: 0 }); e.m2 += parseFloat(m[2].replace(',', '.')) || 0; e.skaits += +m[3] || 1; });
    return Object.values(o).map(t => Object.assign(t, { m2: Math.round(t.m2 * 10) / 10 })).sort((a, b) => b.m2 - a.m2);
  }
  const telpasOf = (d) => Array.isArray(d.telpas) ? d.telpas : parseTelpas(d.citi && d.citi['Koplietošanas telpas']);
  /* Pazemes autostāvvieta (Stāvvietu lietotnei): koplietošanas telpas pagrabā + telpu grupas, kas nav virszemes/ārtelpas.
   * n — vietu skaits TIKAI, ja katra vieta/boksis kadastrā ir atsevišķa telpu grupa (≤ 40 m²) un zāļu nav; citādi 0 (kadastrā vietu skaita nav) */
  function parkUnder(d) {
    d = d || {}; let m2 = 0, box = 0, hall = 0;
    (Array.isArray(d.telpas) ? d.telpas : []).forEach(t => { if (isPark(t.nosaukums) && !overGround(t.nosaukums) && (t.zona === 'Pagrabs' || /pazem/i.test(t.nosaukums))) { m2 += +t.m2 || 0; hall++; } });
    (Array.isArray(d.grupas) ? d.grupas : []).forEach(g => { if (gPark(g) && !overGround(g.nosaukums)) { m2 += +g.m2 || 0; if (+g.m2 > 0 && +g.m2 <= 40) box++; else hall++; } });
    return { m2: r1(m2), n: hall ? 0 : box };
  }
  /* Vienas mājas kadastra dati → skaitļi. ip = Mājas lietas «Ēkas dati» (obj_info.ip: kapnu, lifti — ar roku vai no kadastra) */
  function stats(d, ip) {
    d = d && typeof d === 'object' ? d : {}; const B = Array.isArray(d.buves) ? d.buves : [], T = telpasOf(d), G = Array.isArray(d.grupas) ? d.grupas : [], C = d.citi || {};
    const st = Math.max(0, ...B.map(b => +b.virszemes_stavi || 0)), pz = Math.max(0, ...B.map(b => +b.pazemes_stavi || 0)), dz = B.reduce((a, b) => a + (+b.dzivokli || 0), 0), gads = B.map(b => +b.ekspluatacijas_gads || 0).filter(Boolean).sort()[0] || 0;
    const cnt = (re) => T.filter(t => re.test(t.nosaukums)).reduce((a, t) => a + (+t.skaits || 1), 0);
    const park = T.filter(t => isPark(t.nosaukums)), sm = (L) => L.reduce((a, t) => a + (+t.m2 || 0), 0);
    const kap0 = T.filter(t => /^(kāpņu telpa|kāpnes)$/i.test(t.nosaukums) && (t.zona || 'Virszeme') === 'Virszeme').reduce((a, t) => a + (+t.skaits || 1), 0);
    const iek = +C['Koplietošanas iekštelpas, m²'] || 0, ar = +C['Koplietošanas ārtelpas, m²'] || 0, koplC = iek + ar;
    const gP = G.filter(gPark).reduce((a, g) => a + (+g.m2 || 0), 0);
    const per = (x) => x && st ? Math.max(1, Math.round(x / st)) : 0;
    const lv = T.filter(t => /^lifts?$/i.test(t.nosaukums) && (t.zona || 'Virszeme') === 'Virszeme').reduce((a, t) => a + (+t.skaits || 1), 0), ls = cnt(/lifta šaht/i);
    const KL = d.vzd && d.vzd.kopl && Array.isArray(d.vzd.kopl.L) ? d.vzd.kopl.L : [];   // VZD koplietošanas telpu grupas (stāvs <0 = pagrabs)
    const pu = parkUnder(d);
    return { apz: d.kadastra_nr || (B[0] && B[0].apzimejums) || '', gads, st, pz, dz,
      uzk: r1((T.length ? sm(T) : koplC) + gP),   // bez telpu sadalījuma — VZD kopsumma (iekš + ārtelpas) + stāvvietu grupas
      kopl: r1(koplC || (sm(T) + gP)),
      kap: (ip && +ip.kapnu) || per(kap0), balk: cnt(/balkon|lodž/i), ter: cnt(/teras/i),
      nov: park.reduce((a, t) => a + (+t.skaits || 1), 0) + G.filter(gPark).length + cnt(/novietn/i) - park.filter(t => /novietn/i.test(t.nosaukums)).reduce((a, t) => a + (+t.skaits || 1), 0),
      zeme: +(d.zeme && d.zeme.platiba_m2) || 0,
      lifti: (ip && +ip.lifti) || (lv ? per(lv) : ls),
      iek, ar, iekPaz: r1(KL.filter(x => parseInt(x.stavs, 10) < 0).reduce((a, x) => a + (+x.m2 || 0), 0)), parkM2: pu.m2, parkN: pu.n, parkAll: r1(sm(park) + gP),
      src: T.length ? 'telpas' : koplC ? 'vzd' : B.length ? 'buves' : '' };
  }
  /* Apvienotais objekts: summa pa mājām (stāvi — lielākais, būvgads — vecākais) */
  function sum(L) {
    const t = { apz: '', gads: 0, st: 0, pz: 0, dz: 0, uzk: 0, kopl: 0, kap: 0, balk: 0, ter: 0, nov: 0, zeme: 0, lifti: 0, iek: 0, ar: 0, iekPaz: 0, parkM2: 0, parkN: 0, parkAll: 0, src: '' };
    (L || []).forEach(s => { if (!s) return; ['dz', 'uzk', 'kopl', 'kap', 'balk', 'ter', 'nov', 'zeme', 'lifti', 'iek', 'ar', 'iekPaz', 'parkM2', 'parkN', 'parkAll'].forEach(k => t[k] += s[k] || 0);
      t.st = Math.max(t.st, s.st || 0); t.pz = Math.max(t.pz, s.pz || 0); if (s.gads) t.gads = t.gads ? Math.min(t.gads, s.gads) : s.gads; if (s.src && t.src !== 'telpas') t.src = s.src; });
    ['uzk', 'kopl', 'iek', 'ar', 'iekPaz', 'parkM2', 'parkAll'].forEach(k => t[k] = r1(t[k]));
    return t;
  }
  return { stats, sum, isPark, gPark, parseTelpas, parkUnder, v: 1 };
}

export const K = factory();
export const { stats, sum, isPark, gPark, parseTelpas, parkUnder } = K;

/** /sh/api/kad.js — tā pati funkcija pārlūkam (window.SHKAD). __name — wrangler (esbuild keepNames) palīgs, pārlūkā jādefinē pašam */
export function kadScript() {
  return new Response('/* SH kadastra skaitļi — © VAITKEVIX */\n(function(){var __name=function(t,v){try{Object.defineProperty(t,"name",{value:v,configurable:true})}catch(e){}return t};\nwindow.SHKAD=(' + factory.toString() + ')();\n})();\n', { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
}

/** Objektu kadastra skaitļi lietotnēm: { anorm: stats } (apvienotajiem — summa pa mājām, kā Mājas lietā). Bez kadastra datiem — nav atslēgas. */
export async function kadMap(db, anorms) {
  const want = [...new Set((anorms || []).filter(Boolean))]; if (!want.length) return {};
  const ml = await import('./majaslieta.js');
  const allO = ((await db.prepare('SELECT anorm, adrese FROM objects').all()).results) || [];
  const P = ml.partsOf(allO, await ml.manualParts(db));
  const need = new Set(want); want.forEach(k => (P[k] || []).forEach(x => { if (x.anorm) need.add(x.anorm); }));
  const keys = [...need], KD = {}, IP = {};
  for (let i = 0; i < keys.length; i += 80) {
    const part = JSON.stringify(keys.slice(i, i + 80));
    (((await db.prepare('SELECT anorm, dati FROM ml_kad WHERE anorm IN (SELECT value FROM json_each(?))').bind(part).all()).results) || []).forEach(r => { try { KD[r.anorm] = JSON.parse(r.dati || '{}'); } catch (e) {} });
    (((await db.prepare('SELECT anorm, ip FROM obj_info WHERE anorm IN (SELECT value FROM json_each(?))').bind(part).all().catch(() => ({ results: [] }))).results) || []).forEach(r => { try { IP[r.anorm] = JSON.parse(r.ip || '{}') || {}; } catch (e) {} });
  }
  const out = {};
  want.forEach(k => {
    if (P[k]) { const L = P[k].filter(x => x.anorm && KD[x.anorm]).map(x => stats(KD[x.anorm])); if (L.length) out[k] = Object.assign(sum(L), { n: L.length }); }   // kā Mājas lietā: mājām bez ip
    else if (KD[k]) out[k] = stats(KD[k], IP[k]);
  });
  return out;
}
