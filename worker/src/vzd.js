/* SH | Mājas lieta — kadastra dati automātiski no VZD atvērtajiem datiem (data.gov.lv «Kadastra informācijas sistēmas atvērtie dati», CC BY 4.0). © VAITKEVIX
 * Avots: ZIP faili pa ATVK mapēm (Rīga 0001000, Jūrmala 0004000 …), katrā viens liels XML. Worker nelādē visu: ar HTTP Range nolasa ZIP satura rādītāju,
 * tad tikai vajadzīgās ATVK mapes XML (Rīgas būves ~20 MB saspiestas / ~430 MB XML) un straumē caur DecompressionStream — paturot TIKAI mūsu objektu ierakstus.
 * Viens solis (datu kopa × ATVK) vienā cron izsaukumā (*\/5), stāvoklis R2 «vzd/run.json», kopsavilkums kv «vzd:info». Pēdējā pilnā momentuzņēmuma dati R2 «vzd/last.json»
 * (vajadzīgi, lai «Apstiprināt» kandidātu uzreiz ieraksta datus, negaidot nākamo nedēļu).
 * Ieraksta ml_kad.dati tajā pašā formātā, ko lieto UI (KAD_SHAPE + grupas). NEpārraksta: telpas (koplietošanas telpu sadalījums — atvērtajos datos nav, nāk no «Kadastrs export» pogas),
 * kadastra_nr, adrese, rokas atzīmes grupām (park), telpas_n, citus citi laukus; obj_info.ip aizpilda tikai tukšos laukus.
 * Nav atvērtajos datos: īpašnieki, telpu grupu labiekārtojums, atsevišķas telpas telpu grupā (kāpņu telpas, gaiteņi … ar platībām), nekustamā īpašuma (dzīvokļa) kadastra nr. pie būves. */
import { nowStr, today, akey, anorm, splitAddr, dow } from './util.js';
import { audit } from './audit.js';
import { notify } from './webpush.js';

const PKG = 'https://data.gov.lv/dati/api/3/action/package_show?id=kadastra-informacijas-sistemas-atvertie-dati';
const RES = 'https://data.gov.lv/dati/dataset/be841486-4af9-4d38-aa14-6502a2ddb517/resource/';
const DS_URL = { address: RES + '2aeea249-6948-4713-92c2-e01543ea0f33/download/address.zip', building: RES + '9fe29b57-07cd-4458-b22c-b0b9f2bc8915/download/building.zip',
  premisegroup: RES + '5d8b1cfa-1e67-4b77-a6ac-b4e37eba0d7e/download/premisegroup.zip', parcel: RES + '1618f19a-c818-4966-8183-a2e3c108597a/download/parcel.zip',
  valuation: RES + '35a2dbfa-e4b9-41d5-88d0-e1393115dcb1/download/valuation.zip' };
const ORDER = ['address', 'building', 'premisegroup', 'parcel', 'valuation'];
const ITEM = { address: 'AddressItemData', building: 'BuildingItemData', premisegroup: 'PremiseGroupItemData', parcel: 'ParcelItemData', valuation: 'ValuationItemData' };
/* kadastra teritorijas kods (apzīmējuma 4 cipari) → ATVK mape ZIP failā */
const TER = { '0100': '0001000', '1300': '0004000' };
export const SRC = 'VZD atvērtie dati';
const RUN = 'vzd/run.json', LAST = 'vzd/last.json';
const UA = { 'User-Agent': 'SH-majaslieta/1.0 (+https://vaitkevix.cloud/sh/)' };

/* ---------- XML palīgi (vienkārši: VZD XML ir bez atribūtiem un CDATA) ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const dec = (s) => s.indexOf('&') === -1 ? s : s.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (m, e) => e[0] === '#' ? String.fromCharCode(+e.slice(1)) : ENT[e]);
const tv = (x, t, from) => { const o = '<' + t + '>', a = x.indexOf(o, from || 0); if (a === -1) return ''; const b = x.indexOf('</' + t + '>', a); return b === -1 ? '' : dec(x.slice(a + o.length, b)).trim(); };
const tvs = (x, t) => { const o = '<' + t + '>', c = '</' + t + '>', R = []; let a = 0; for (;;) { a = x.indexOf(o, a); if (a === -1) return R; const b = x.indexOf(c, a); if (b === -1) return R; R.push(dec(x.slice(a + o.length, b)).trim()); a = b; } };
const blocks = (x, t) => { const o = '<' + t + '>', c = '</' + t + '>', R = []; let a = 0; for (;;) { a = x.indexOf(o, a); if (a === -1) return R; const b = x.indexOf(c, a); if (b === -1) return R; R.push(x.slice(a + o.length, b)); a = b + c.length; } };
const num = (s) => { const n = parseFloat(String(s || '').replace(',', '.')); return isFinite(n) ? n : 0; };
const r1 = (n) => Math.round(n * 10) / 10;

/* ---------- ZIP ar HTTP Range ---------- */
async function rng(url, a, b) {
  const r = await fetch(url, { headers: Object.assign({ Range: 'bytes=' + a + '-' + b }, UA), signal: AbortSignal.timeout(120000) });
  if (r.status !== 206) { try { r.body && r.body.cancel(); } catch (e) {} throw new Error('VZD serveris neatbalsta daļēju lejupielādi (' + r.status + ')'); }
  return r;
}
/** → { lastMod, total, entries: [{ name, method, csize, size, off }] } */
export async function zipDir(url, fetcher) {
  const F = fetcher || rng;
  const head = fetcher && fetcher.head ? await fetcher.head(url) : await fetch(url, { method: 'HEAD', headers: UA, signal: AbortSignal.timeout(30000) }).catch(() => null);
  const total = head && head.ok ? +head.headers.get('content-length') : 0, lastMod = head ? head.headers.get('last-modified') || '' : '';
  if (!total) throw new Error('VZD fails nav pieejams: ' + url.split('/').pop());
  const tailN = Math.min(total, 65557 + 4096), tail = new Uint8Array(await (await F(url, total - tailN, total - 1)).arrayBuffer());
  const dv = new DataView(tail.buffer); let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('VZD ZIP: nav satura rādītāja');
  const cdSize = dv.getUint32(e + 12, true), cdOff = dv.getUint32(e + 16, true);
  let cd, base;
  if (cdOff >= total - tailN) { cd = tail; base = cdOff - (total - tailN); }
  else { cd = new Uint8Array(await (await F(url, cdOff, cdOff + cdSize - 1)).arrayBuffer()); base = 0; }
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength), td = new TextDecoder(), entries = [];
  for (let p = base; p + 46 <= base + cdSize && cv.getUint32(p, true) === 0x02014b50;) {
    const n = cv.getUint16(p + 28, true), x = cv.getUint16(p + 30, true), c = cv.getUint16(p + 32, true);
    entries.push({ name: td.decode(cd.subarray(p + 46, p + 46 + n)), method: cv.getUint16(p + 10, true), csize: cv.getUint32(p + 20, true), size: cv.getUint32(p + 24, true), off: cv.getUint32(p + 42, true) });
    p += 46 + n + x + c;
  }
  if (entries.some(z => z.csize === 0xffffffff || z.off === 0xffffffff)) throw new Error('VZD ZIP64 nav atbalstīts');
  return { lastMod, total, entries };
}
/** Viena ZIP ieraksta teksts kā straume (string gabali) */
export async function entryStream(url, z, fetcher) {
  const F = fetcher || rng;
  const h = new DataView(await (await F(url, z.off, z.off + 29)).arrayBuffer());
  if (h.getUint32(0, true) !== 0x04034b50) throw new Error('VZD ZIP: bojāts ieraksts');
  const start = z.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  let body = (await F(url, start, start + z.csize - 1)).body;
  if (z.method === 8) body = body.pipeThrough(new DecompressionStream('deflate-raw'));
  else if (z.method !== 0) throw new Error('VZD ZIP: nezināma saspiešana ' + z.method);
  return body.pipeThrough(new TextDecoderStream());
}
/** Straumē XML un katram </tag> ierakstam izsauc fn(buf, s, e) — bez liekas kopēšanas */
export async function scan(stream, tag, fn) {
  const end = '</' + tag + '>', rd = stream.getReader(); let buf = '', n = 0;
  for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    buf += value; let s = 0, i;
    while ((i = buf.indexOf(end, s)) !== -1) { fn(buf, s, i); n++; s = i + end.length; }
    if (s) buf = buf.slice(s);
    if (buf.length > 8e6) throw new Error('VZD XML: neparedzēta struktūra');
  }
  return n;
}
const keyAt = (buf, t, s, e) => { const o = '<' + t + '>', a = buf.indexOf(o, s); if (a === -1 || a > e) return ''; const b = buf.indexOf('<', a + o.length); return b === -1 || b > e ? '' : buf.slice(a + o.length, b).trim(); };

/* ---------- Adreses salīdzināšana ---------- */
export const hkey = (s) => akey(s).replace(/\bk ?-? ?(\d+)\b/g, 'k-$1').replace(/(\d) ([a-z])(?![\w-])/g, '$1$2').replace(/\s+/g, ' ').trim();
const strictK = (s) => anorm(s).replace(/^(j|vni) ?\| ?/, '').replace(/,.*$/, '').replace(/\biela\b/g, ' ').replace(/(\d) ([a-z])(?![\w-])/g, '$1$2').replace(/\s+/g, ' ').trim();
const terOf = (bnr) => TER[String(bnr).slice(0, 4)] || '';
const terOfAddr = (adr) => /^\s*j\s*\|/i.test(adr) || /j[uū]rmala/i.test(adr) ? '0004000' : '0001000';

/* ---------- Viena soļa apstrādātāji ---------- */
const H = {
  address(run, buf, s, e) {
    const nr = keyAt(buf, 'ObjectCadastreNr', s, e); if (!nr) return;
    const known = run.want.b[nr];
    const house = keyAt(buf, 'House', s, e); const hk = house ? house.toLowerCase().replace(/\s+/g, ' ') : '';
    if (!known && !(hk && (run.hs[hk] || run.hs[hk.split('/')[0]]))) return;
    const x = buf.slice(s, e), typ = tv(x, 'ObjectType'); if (typ !== 'BUILDING') return;
    const street = tv(x, 'Street'), town = tv(x, 'Town') || tv(x, 'Village') || tv(x, 'Parish');
    const adr = [street ? street + ' ' + house : house, town].filter(Boolean).join(', ');
    if (known) run.addr[nr] = adr;
    if (!street) return;
    const k1 = hkey(street + ' ' + house), k2 = house.indexOf('/') > 0 ? hkey(street + ' ' + house.split('/')[0]) : '';
    for (const k0 of [k1, k2]) { const k = k0 && run.cur + '|' + k0; if (k && run.tk[k]) { (run.cand[k] = run.cand[k] || []); if (run.cand[k].indexOf(nr) === -1) run.cand[k].push(nr); run.addr[nr] = adr; run.want.b[nr] = run.want.b[nr] || 2; } }
  },
  building(run, buf, s, e) {
    const nr = keyAt(buf, 'BuildingCadastreNr', s, e); if (!nr || !run.want.b[nr]) return;
    const x = buf.slice(s, e), mats = {};
    blocks(x, 'ConstructionDataList').forEach(c => { const n = tv(c, 'BuildingElementName'); if (n) mats[n] = tvs(c, 'MaterialKindName').join(', '); });
    let vol = 0; blocks(x, 'BuildingAmountData').forEach(a => { if (/Būvtilpums/i.test(tv(a, 'AmountKindName'))) vol = num(tv(a, 'BuildingAmountQuantity')); });
    const par = blocks(x, 'ObjectRelation').filter(r => tv(r, 'ObjectType') === 'PARCEL').map(r => tv(r, 'ObjectCadastreNr')).filter(Boolean);
    const kid = tv(x, 'BuildingKindId'), kn = tv(x, 'BuildingKindName');
    run.bld[nr] = { nr, name: tv(x, 'BuildingName'), use: [tv(x, 'BuildingUseKindId'), tv(x, 'BuildingUseKindName')].filter(Boolean).join(' - '), kind: [kid, kn].filter(Boolean).join(' - '),
      area: num(tv(x, 'BuildingArea')), constr: num(tv(x, 'BuildingConstrArea')), st: num(tv(x, 'BuildingGroundFloors')), pz: num(tv(x, 'BuildingUndergroundFloors')), preg: num(tv(x, 'BuildingPregCount')),
      gads: num(tv(x, 'BuildingExploitYear')), pien: num(tv(x, 'BuildingAcceptionYears')), nol: tv(x, 'BuildingDeprecation'), nolD: tv(x, 'BuildingDepValDate'), uzm: tv(x, 'BuildingSurveyDate'), vol,
      walls: mats['Sienas (vertikālā konstrukcija)'] || '', roof: mats['Jumta segums'] || '',
      flat: num(tv(x, 'FlatArea')), flatOut: num(tv(x, 'FlatOuterArea')), nonl: num(tv(x, 'NonlivingTotalArea')), shIn: num(tv(x, 'SharedInteriorArea')), shOut: num(tv(x, 'SharedOuterArea')),
      impr: [...new Set(tvs(x, 'ImprovementTypeName'))].slice(0, 30), par };
    par.forEach(p => { run.want.p[p] = 1; });
  },
  premisegroup(run, buf, s, e) {
    const g = keyAt(buf, 'PremiseGroupCadastreNr', s, e); if (!g) return;
    const nr = g.slice(0, 14); if (!run.want.b[nr]) return;
    const x = buf.slice(s, e), id = tv(x, 'PremiseGroupUseKindId'), o = run.grp[nr] = run.grp[nr] || { dz: 0, tg: 0, dzM2: 0, kopl: [], L: [] };
    const m2 = num(tv(x, 'PremiseGroupArea')), cnt = num(tv(x, 'PremiseGroupPremiseCount')), fl = tv(x, 'PremiseGroupBuildingFloor');
    if (id === '1200') { o.kopl.push({ apz: g, m2, telpas: cnt, stavs: fl }); return; }
    o.tg++;
    if (/^11/.test(id)) { o.dz++; o.dzM2 += m2; return; }
    if (o.L.length < 400) o.L.push({ apz: g, nosaukums: tv(x, 'PremiseGroupName'), lv: [id, tv(x, 'PremiseGroupUseKindName')].filter(Boolean).join(' - '), m2, stavs: fl, telpas: cnt });
  },
  parcel(run, buf, s, e) {
    const nr = keyAt(buf, 'ParcelCadastreNr', s, e); if (!nr || !run.want.p[nr]) return;
    const x = buf.slice(s, e);
    run.par[nr] = { m2: num(tv(x, 'ParcelArea')), merkis: blocks(x, 'LandPurposeData').map(l => [tv(l, 'LandPurposeKindId'), tv(l, 'LandPurposeKindName')].filter(Boolean).join(' - ') + (num(tv(l, 'LandPurposeArea')) ? ' (' + num(tv(l, 'LandPurposeArea')) + ' m²)' : '')).filter(Boolean).join('; ') };
  },
  valuation(run, buf, s, e) {
    const nr = keyAt(buf, 'ObjectCadastreNr', s, e); if (!nr || !(run.want.b[nr] || run.want.p[nr])) return;
    const x = buf.slice(s, e), v = {};
    blocks(x, 'ValuationRowData').forEach(r => { const t = tv(r, 'ValueType'); if (t) v[t] = { v: num(tv(r, 'ObjectCadastralValue')), d: tv(r, 'ObjectCadastralValueDate') }; });
    run.val[nr] = v;
  }
};

/* ---------- Mērķi: kuras būves vajag un kurām adresēm meklēt kandidātus ---------- */
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const isB = (s) => /^\d{14}$/.test(String(s || '').trim());
async function targets(env) {
  const db = env.DB, ml = await import('./majaslieta.js');
  const objs = await all(db, 'SELECT o.anorm, o.adrese, k.dati FROM objects o LEFT JOIN ml_kad k ON k.anorm = o.anorm');
  const vz = await all(db, 'SELECT anorm, part, bnr, statuss FROM ml_vzd').catch(() => []);
  const parts = ml.partsOf(objs, await ml.manualParts(db));
  const okBy = {}, noBy = {}; vz.forEach(r => { (r.statuss === 'ok' ? okBy : noBy)[r.anorm + '|' + r.part] = ((r.statuss === 'ok' ? okBy : noBy)[r.anorm + '|' + r.part] || []).concat(r.bnr); });
  const want = { b: {}, p: {} }, T = [], perObj = {};
  for (const o of objs) {
    let d = {}; try { d = JSON.parse(o.dati || '{}') || {}; } catch (e) {}
    const B = new Set((Array.isArray(d.buves) ? d.buves : []).map(b => String(b && b.apzimejums || '').trim()).filter(isB));
    Object.keys(okBy).filter(k => k.indexOf(o.anorm + '|') === 0).forEach(k => okBy[k].forEach(b => B.add(b)));
    String((d.zeme && d.zeme.apzimejums) || '').split(/[,;\s]+/).filter(p => /^\d{11}$/.test(p)).forEach(p => { want.p[p] = 1; });
    if (B.size) { perObj[o.anorm] = [...B]; B.forEach(b => { want.b[b] = 1; }); }
    const P = parts[o.anorm];
    if (P) { for (const x of P) if (!x.anorm && !(okBy[o.anorm + '|' + x.adrese] || []).length) T.push({ anorm: o.anorm, part: x.adrese, key: hkey(x.adrese), ter: terOfAddr(o.adrese), no: noBy[o.anorm + '|' + x.adrese] || [] }); }
    else if (!B.size) T.push({ anorm: o.anorm, part: '', adrese: o.adrese, key: hkey(o.adrese), ter: terOfAddr(o.adrese), no: noBy[o.anorm + '|'] || [] });
  }
  return { want, T: T.filter(t => /\d/.test(t.key)), perObj };
}

/* ---------- Palaišana ---------- */
async function info(db, patch) {
  let cur = {}; try { cur = JSON.parse(((await db.prepare("SELECT v FROM kv WHERE k = 'vzd:info'").first()) || {}).v || '{}'); } catch (e) {}
  const nx = Object.assign(cur, patch); await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('vzd:info', ?)").bind(JSON.stringify(nx)).run(); return nx;
}
export async function status(env) { try { return JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'vzd:info'").first()) || {}).v || '{}'); } catch (e) { return {}; } }
async function urls() {   // resursu adreses no data.gov.lv (ja mainītas), citādi zināmās
  const U = Object.assign({}, DS_URL);
  try {
    const j = await (await fetch(PKG, { headers: UA, signal: AbortSignal.timeout(20000) })).json();
    (j.result.resources || []).forEach(r => { const f = String(r.url || '').split('/').pop().toLowerCase().replace('.zip', ''); if (U[f] && /^https:\/\/data\.gov\.lv\//.test(r.url)) U[f] = r.url; });
  } catch (e) {}
  return U;
}
/** Sākt jaunu sinhronizāciju (admins vai nedēļas grafiks) */
export async function start(env, kas) {
  if (!enabled(env)) throw new Error('Automātiskā VZD atjaunošana Workerī nav ieslēgta (vajag Cloudflare Workers Paid plānu). Dati tiek atjaunoti ar ārēju palaidēju.');
  const cur = await status(env);
  if (cur.st === 'run' && Date.now() - Date.parse(cur.t || 0) < 3 * 3600e3) return cur;
  const run = { id: Date.now().toString(36), kas: kas || 'grafiks', started: nowStr(), urls: await urls(), dirs: {}, i: 0, steps: [], addr: {}, cand: {}, bld: {}, grp: {}, par: {}, val: {}, prep: {} };
  const t = await targets(env); run.want = t.want; run.T = t.T; run.perObj = t.perObj;
  run.tk = {}; run.hs = {}; t.T.forEach(x => { run.tk[x.ter + '|' + x.key] = 1; const m = x.key.match(/(\d[\d/]*[a-z]?(?: k-\d+)?)$/); if (m) run.hs[m[1]] = 1; });
  const ters = new Set(t.T.map(x => x.ter)); Object.keys(t.want.b).forEach(b => { const a = terOf(b); if (a) ters.add(a); });
  run.ters = [...ters].sort();
  ORDER.forEach(ds => run.ters.forEach(a => run.steps.push([ds, a])));
  await env.FOTO.put(RUN, JSON.stringify(run));
  return info(env.DB, { st: 'run', t: new Date().toISOString(), started: run.started, kas: run.kas, step: 0, of: run.steps.length + 1, msg: 'Sākts', err: '' });
}
/* hs atslēgas: «12», «3 k-1», «99a» — VZD <House> ar mazajiem burtiem */

/** Viens solis. Atgriež true, ja vēl ir darāmais */
export async function step(env, fetcher) {
  const o = await env.FOTO.get(RUN); if (!o) return false;
  const run = await o.json();
  if (run.done) return false;
  if (run.i >= run.steps.length) { await finish(env, run); return false; }
  const [ds, ter] = run.steps[run.i], url = run.urls[ds];
  const t0 = Date.now();
  if (!run.dirs[ds]) { const d = await zipDir(url, fetcher); run.dirs[ds] = { lastMod: d.lastMod, E: d.entries.filter(z => /\.xml$/i.test(z.name)).map(z => ({ name: z.name, method: z.method, csize: z.csize, size: z.size, off: z.off })) }; }
  const E = run.dirs[ds].E.filter(z => z.name.indexOf('/' + ter + '_') !== -1);
  let n = 0; run.cur = ter;
  for (const z of E) {
    const st = await entryStream(url, z, fetcher);
    n += await scan(st, ITEM[ds], (buf, s, e) => H[ds](run, buf, s, e));
    const m = /(\d{8})_\d+\//.exec(z.name); if (m) run.prep[ds] = m[1].slice(0, 4) + '-' + m[1].slice(4, 6) + '-' + m[1].slice(6, 8);
  }
  run.i++;
  run.log = (run.log || []).concat(ds + ' ' + ter + ': ' + n + ' ieraksti, ' + Math.round((Date.now() - t0) / 1000) + ' s');
  await env.FOTO.put(RUN, JSON.stringify(run));
  await info(env.DB, { st: 'run', t: new Date().toISOString(), step: run.i, of: run.steps.length + 1, msg: ds + ' ' + ter + ' · ' + n });
  return true;
}

/* ---------- Dati UI formātā ---------- */
const val = (run, nr) => { const v = run.val[nr] || {}; return v.univ || v.fisc || null; };
/** Vienas vai vairāku būvju VZD dati → ml_kad.dati daļa (formāts kā KAD_SHAPE) */
export function build(run, bnrs, zemeOld) {
  const B = bnrs.map(b => run.bld[b]).filter(Boolean); if (!B.length) return null;
  const zf = (L) => { const pm = L.map(p => run.par[p]).filter(Boolean);   // ja kāda zemes vienība nav atrasta — platība 0 (paliek iepriekšējā)
    return { apzimejums: L.join(', '), platiba_m2: pm.length && pm.length === L.length ? r1(pm.reduce((a, p) => a + p.m2, 0)) : 0, lietosanas_merkis: pm.map(p => p.merkis).filter(Boolean).join('; ') }; };
  const PV = [...new Set(B.flatMap(b => b.par || []))];   // VZD: zeme, uz kuras būve stāv
  const PO = [...new Set(String(zemeOld || '').split(/[,;\s]+/).filter(p => /^\d{11}$/.test(p)))];   // iepriekš (no pogas — var būt vairākas zemes vienības, piem. Ikšķiles 13)
  const P = [...new Set(PV.concat(PO))];
  let kv = 0, kd = '', fisc = 0, zv = 0, bv = 0;
  B.forEach(b => { const v = val(run, b.nr); if (v) { kv += v.v; bv += v.v; if (v.d > kd) kd = v.d; } const f = (run.val[b.nr] || {}).fisc; if (f) fisc += f.v; });
  P.forEach(p => { const v = val(run, p); if (v) { kv += v.v; zv += v.v; if (v.d > kd) kd = v.d; } const f = (run.val[p] || {}).fisc; if (f) fisc += f.v; });
  const grupas = [], kopl = [];
  const buves = B.map(b => { const g = run.grp[b.nr] || { dz: 0, tg: 0, L: [], kopl: [] };
    g.L.forEach(x => grupas.push({ apz: x.apz, nosaukums: x.nosaukums, lv: x.lv, m2: x.m2, stavs: x.stavs, telpas: x.telpas }));
    g.kopl.forEach(x => kopl.push(Object.assign({ buve: b.nr }, x)));
    return { apzimejums: b.nr, nosaukums: b.name, lietosanas_veids: b.kind || b.use, virszemes_stavi: b.st, pazemes_stavi: b.pz, kopplatiba_m2: b.area, apbuves_laukums_m2: b.constr, buvtilpums_m3: b.vol,
      dzivokli: g.dz, telpu_grupas: g.tg || b.preg, ekspluatacijas_gads: b.gads, arsienu_materials: b.walls, jumta_segums: b.roof, nolietojums_proc: 0,
      nolietojums: b.nol, adrese: run.addr[b.nr] || '', kadastrala_vertiba_eur: (val(run, b.nr) || {}).v || 0, labiekartojums: b.impr }; });
  const sum = (k) => r1(B.reduce((a, b) => a + (b[k] || 0), 0));
  const citi = {};
  if (sum('flat')) citi['Dzīvokļu platība, m²'] = sum('flat');
  if (sum('shIn')) citi['Koplietošanas iekštelpas, m²'] = sum('shIn');
  if (sum('shOut')) citi['Koplietošanas ārtelpas, m²'] = sum('shOut');
  if (sum('nonl')) citi['Nedzīvojamās telpas, m²'] = sum('nonl');
  const nol = [...new Set(B.map(b => b.nol).filter(Boolean))]; if (nol.length) citi['Nolietojuma pakāpe'] = nol.join(', ');
  if (fisc) citi['Fiskālā kadastrālā vērtība, €'] = fisc;
  if (zv) citi['Zemes kadastrālā vērtība, €'] = zv;
  if (bv && zv) citi['Būvju kadastrālā vērtība, €'] = bv;
  const lifts = [...new Set(B.flatMap(b => b.impr || []).filter(x => /^Lifts/i.test(x)))]; if (lifts.length) citi['Lifti'] = lifts.map(x => x.replace(/^Lifts\.\s*/i, '')).join(', ');
  return {
    nosaukums: B[0].name, adrese_vzd: B.map(b => run.addr[b.nr]).filter(Boolean).join('; '),
    zeme: zf(PV.length ? PV : PO), zemeO: PO.length ? zf(PO) : null,
    buves, kadastrala_vertiba_eur: kv, vertibas_datums: kd, citi, grupas,
    kopl: kopl.length ? { m2: r1(kopl.reduce((a, x) => a + x.m2, 0)), telpas: kopl.reduce((a, x) => a + x.telpas, 0), L: kopl } : null
  };
}
/** Apvieno ar esošajiem datiem: rokas atzīmes, telpas, kadastra nr. paliek */
export function merge(old, nw, meta) {
  old = old && typeof old === 'object' ? old : {};
  const d = JSON.parse(JSON.stringify(old));
  d.nosaukums = d.nosaukums || nw.nosaukums; if (!d.adrese) d.adrese = nw.adrese_vzd || '';
  if (d.kadastra_nr == null) d.kadastra_nr = '';
  /* Zeme: ja iepriekšējās zemes vienības nāca no pogas (ne no VZD), tās paliek — VZD tikai atjauno to platības; VZD zemes vienību parāda «Citi dati», ja atšķiras */
  const oz = old.zeme || {}, fromBtn = !!String(oz.apzimejums || '').trim() && !(old.vzd && old.vzd.zemeVzd);
  const z = fromBtn ? nw.zemeO : nw.zeme;
  if (z) d.zeme = Object.assign({}, oz, { apzimejums: z.apzimejums || oz.apzimejums || '' }, z.platiba_m2 ? { platiba_m2: z.platiba_m2 } : {}, z.lietosanas_merkis ? { lietosanas_merkis: z.lietosanas_merkis } : {});
  const zemeVzd = !fromBtn;
  const emp = (v) => v == null || v === '' || v === 0 || (Array.isArray(v) && !v.length);
  const ob = {}; (Array.isArray(old.buves) ? old.buves : []).forEach(b => { if (b && b.apzimejums) ob[b.apzimejums] = b; });
  nw.buves.forEach(b => { const o = ob[b.apzimejums]; if (o) for (const k in o) if (emp(b[k]) && !emp(o[k])) b[k] = o[k]; });   // VZD tukšs/0 (piem. platība nav uzmērīta) → paliek iepriekšējais
  const nb = {}; nw.buves.forEach(b => { nb[b.apzimejums] = 1; });
  d.buves = nw.buves.concat((Array.isArray(old.buves) ? old.buves : []).filter(b => b && !nb[b.apzimejums]));   // VZD neatrastās būves paliek kā bija
  if (nw.kadastrala_vertiba_eur) { d.kadastrala_vertiba_eur = nw.kadastrala_vertiba_eur; d.vertibas_datums = nw.vertibas_datums; }
  d.citi = Object.assign({}, d.citi || {}, nw.citi);
  if (fromBtn && nw.zeme.apzimejums && nw.zeme.apzimejums !== d.zeme.apzimejums) d.citi['Zemes vienība pēc VZD'] = nw.zeme.apzimejums + (nw.zeme.platiba_m2 ? ' (' + nw.zeme.platiba_m2 + ' m²)' : '');
  else delete d.citi['Zemes vienība pēc VZD'];
  const om = {}; (Array.isArray(old.grupas) ? old.grupas : []).forEach(g => { if (g && g.apz) om[g.apz] = g; });
  d.grupas = nw.grupas.map(g => { const p = om[g.apz] || {}; const x = Object.assign({}, g); if (typeof p.park === 'boolean') x.park = p.park; if (!+x.m2 && +p.m2) x.m2 = p.m2; if (Array.isArray(p.telpas_n) && p.telpas_n.length) x.telpas_n = p.telpas_n; return x; });
  if (!Array.isArray(d.telpas)) d.telpas = [];
  d.vzd = Object.assign({ zemeVzd, avots: SRC, licence: 'CC BY 4.0', url: 'https://data.gov.lv/dati/lv/dataset/kadastra-informacijas-sistemas-atvertie-dati' }, meta || {}, nw.kopl ? { kopl: nw.kopl } : {});
  return d;
}
/** Izmaiņas cilvēkam saprotamā veidā: [[lauks, bija, kļuva]] */
export function diff(a, b) {
  a = a || {}; b = b || {}; const R = [], f = (v) => v == null || v === '' ? '—' : typeof v === 'number' ? String(r1(v)) : String(v);
  const ch = (l, x, y) => { if (f(x) !== f(y) && !((x == null || x === '' || x === 0) && (y == null || y === '' || y === 0))) R.push([l, f(x), f(y)]); };
  const AB = {}, BB = {}; (a.buves || []).forEach(x => AB[x.apzimejums] = x); (b.buves || []).forEach(x => BB[x.apzimejums] = x);
  const one = Object.keys(BB).length === 1;
  for (const k in BB) { const x = AB[k], y = BB[k], p = one ? '' : k + ' · ';
    if (!x) { R.push([p + 'Būve', '—', k + ' ' + (y.nosaukums || '')]); continue; }
    ch(p + 'Kopplatība, m²', +x.kopplatiba_m2, +y.kopplatiba_m2); ch(p + 'Virszemes stāvi', +x.virszemes_stavi, +y.virszemes_stavi); ch(p + 'Pazemes stāvi', +x.pazemes_stavi, +y.pazemes_stavi);
    ch(p + 'Dzīvokļi', +x.dzivokli, +y.dzivokli); ch(p + 'Telpu grupas', +x.telpu_grupas, +y.telpu_grupas); ch(p + 'Ekspluatācijā', +x.ekspluatacijas_gads, +y.ekspluatacijas_gads); }
  for (const k in AB) if (!BB[k]) R.push(['Būve', k, '—']);
  ch('Zemes vienība', (a.zeme || {}).apzimejums, (b.zeme || {}).apzimejums); ch('Zemes platība, m²', +(a.zeme || {}).platiba_m2, +(b.zeme || {}).platiba_m2);
  ch('Kadastrālā vērtība, €', +a.kadastrala_vertiba_eur, +b.kadastrala_vertiba_eur);
  ['Dzīvokļu platība, m²', 'Koplietošanas iekštelpas, m²'].forEach(k => ch(k, (a.citi || {})[k], (b.citi || {})[k]));
  const ga = {}, gb = {}; (a.grupas || []).forEach(g => ga[g.apz] = g); (b.grupas || []).forEach(g => gb[g.apz] = g);
  const add = Object.keys(gb).filter(k => !ga[k]), del = Object.keys(ga).filter(k => !gb[k]), chg = Object.keys(gb).filter(k => ga[k] && +ga[k].m2 && r1(+ga[k].m2) !== r1(+gb[k].m2));
  if (add.length) R.push(['Telpu grupas · jaunas', '', add.slice(0, 6).map(k => (gb[k].nosaukums || k) + ' ' + r1(+gb[k].m2) + ' m²').join('; ') + (add.length > 6 ? ' … +' + (add.length - 6) : '')]);
  if (del.length) R.push(['Telpu grupas · vairs nav', del.slice(0, 6).map(k => (ga[k].nosaukums || k)).join('; ') + (del.length > 6 ? ' … +' + (del.length - 6) : ''), '']);
  chg.slice(0, 6).forEach(k => R.push(['Telpu grupa ' + (gb[k].nosaukums || k) + ', m²', String(r1(+ga[k].m2)), String(r1(+gb[k].m2))]));
  return R;
}

/* obj_info.ip — tikai tukšie lauki (tā pati loģika kā kadSave) */
async function fillIp(db, k, dati) {
  const ml = await import('./majaslieta.js'), add = ml.kadIp(dati); if (!Object.keys(add).length) return;
  const r = await db.prepare('SELECT ip FROM obj_info WHERE anorm = ?').bind(k).first();
  let cur = {}; try { cur = JSON.parse((r && r.ip) || '{}') || {}; } catch (e) {}
  let ch = 0; for (const x in add) if (cur[x] == null || cur[x] === '') { cur[x] = add[x]; ch++; }
  if (ch) await db.prepare('INSERT INTO obj_info (anorm, ip) VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET ip = excluded.ip').bind(k, JSON.stringify(cur)).run();
}
/** Ieraksta vienam objektam. → izmaiņu saraksts (vai null, ja nav datu) */
export async function applyObj(db, run, k, bnrs, kas) {
  const r = await db.prepare('SELECT o.adrese, k.dati FROM objects o LEFT JOIN ml_kad k ON k.anorm = o.anorm WHERE o.anorm = ?').bind(k).first(); if (!r) return null;
  let old = null; try { old = r.dati ? JSON.parse(r.dati) : null; } catch (e) {}
  const nw = build(run, bnrs, old && old.zeme && old.zeme.apzimejums); if (!nw) return null;
  const d = merge(old, nw, { datums: run.prep.building || '', sinhr: today() });
  const ch = diff(old, d), first = !(old && old.vzd);
  const js = JSON.stringify(d); if (js.length > 200000) return null;
  await db.prepare('INSERT INTO ml_kad (anorm, kad_nr, dati, raw, avots, atjaunots, kas) VALUES (?, ?, ?, \'\', ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET dati = excluded.dati, avots = excluded.avots, atjaunots = excluded.atjaunots, kas = excluded.kas')
    .bind(k, String(d.kadastra_nr || ''), js, SRC, nowStr(), kas || 'VZD').run();
  const chA = first ? ch.filter(([, b]) => b !== '—' && b !== '0' && b !== '') : ch;   // pirmajā reizē — tikai īstas atšķirības, ne jauni lauki
  if (chA.length) await audit(db, kas || 'VZD', 'Kadastrs', r.adrese, chA.map(([l, b, c]) => [(first ? 'VZD (pirmā reize) · ' : 'VZD · ') + l, b, c]));
  await fillIp(db, k, d).catch(() => 0);
  return { adrese: r.adrese, ch, first };
}
async function admins(env) {
  const rows = (await env.DB.prepare('SELECT name, perms, active FROM people').all()).results || [];
  return rows.filter(r => r.active).filter(r => { let p = {}; try { p = JSON.parse(r.perms || '{}'); } catch (e) {} return p.portal === 'admin' || p.ml === 'admin'; }).map(r => r.name);
}
const candInfo = (run, b) => { const x = run.bld[b]; if (!x) return { adrese: run.addr[b] || '' }; const g = run.grp[b] || {};
  return { adrese: run.addr[b] || '', nosaukums: x.name, veids: x.kind || x.use, st: x.st, m2: x.area, dz: g.dz || 0, gads: x.gads }; };
async function finish(env, run) {
  const db = env.DB, upd = [], newC = [];
  for (const k in run.perObj) { const r = await applyObj(db, run, k, run.perObj[k], 'VZD').catch(e => { console.error('vzd apply', k, e); return null; }); if (r) upd.push(r); }
  /* kandidāti: jauni → ml_vzd 'kand' (noraidītos neatkārto) */
  const st = [];
  for (const t of run.T) {
    const C = (run.cand[t.ter + '|' + t.key] || []).filter(b => t.no.indexOf(b) === -1 && run.bld[b]);
    // ja vienā adresē vairākas būves — vispirms dzīvojamās / lielākās
    C.sort((a, b) => (/^11/.test(run.bld[b].use) - /^11/.test(run.bld[a].use)) || (run.bld[b].area - run.bld[a].area));
    const want = strictK(t.part || t.adrese || ''), ex = want ? C.filter(b => strictK(run.addr[b] || '') === want) : [];
    if (ex.length) C.splice(0, C.length, ...ex);   // «Brīvības bulvāris 32» ≠ «Brīvības iela 32»
    for (const b of C.slice(0, 4)) {
      st.push(db.prepare("INSERT INTO ml_vzd (anorm, part, bnr, statuss, info, atrasts) VALUES (?, ?, ?, 'kand', ?, ?) ON CONFLICT(anorm, part, bnr) DO UPDATE SET info = excluded.info WHERE ml_vzd.statuss = 'kand'")
        .bind(t.anorm, t.part, b, JSON.stringify(candInfo(run, b)), nowStr()));
      newC.push(t.anorm);
    }
  }
  for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
  const pend = (await db.prepare("SELECT COUNT(DISTINCT anorm || '|' || part) n FROM ml_vzd WHERE statuss = 'kand'").first().catch(() => ({ n: 0 }))).n || 0;
  run.done = 1; run.finished = nowStr();
  /* momentuzņēmums apstiprināšanai: tikai vajadzīgais */
  await env.FOTO.put(LAST, JSON.stringify({ prep: run.prep, finished: run.finished, addr: run.addr, bld: run.bld, grp: run.grp, par: run.par, val: run.val }));
  await env.FOTO.put(RUN, JSON.stringify({ done: 1, id: run.id, finished: run.finished, log: run.log }));
  const chg = upd.filter(x => x.ch.length && !x.first);
  await db.prepare('INSERT INTO ml_log (laiks, teksts) VALUES (?, ?)').bind(nowStr(), ('VZD kadastra dati: atjaunoti ' + upd.length + ' objekti, izmaiņas ' + chg.length + ', kandidāti ' + pend).slice(0, 300)).run();
  await info(db, { st: 'ok', t: new Date().toISOString(), finished: run.finished, datums: run.prep.building || '', obj: upd.length, chg: chg.length, first: upd.filter(x => x.first).length, kand: pend, step: run.steps.length + 1, of: run.steps.length + 1, msg: (run.log || []).join(' | ').slice(0, 900), err: '', nedela: isoWeek() });
  const A = await admins(env);
  if (chg.length) await notify(env, A, { title: 'Kadastra izmaiņas (VZD): ' + chg.length, body: chg.slice(0, 4).map(x => x.adrese + ': ' + x.ch.slice(0, 2).map(c => c[0] + ' ' + c[1] + ' → ' + c[2]).join(', ')).join('; ').slice(0, 400), url: '/sh/#ml' }).catch(() => 0);
  if (pend && newC.length) await notify(env, A, { title: 'Atrasti kadastra numuri: ' + pend, body: 'Mājas lietā apstipriniet, vai būve ir pareizā (Kadastrs un platības).', url: '/sh/#ml' }).catch(() => 0);
}
const isoWeek = () => { const d = new Date(today() + 'T12:00:00Z'), w = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - w + 3); const y = d.getUTCFullYear(), j = new Date(Date.UTC(y, 0, 4)); return y + '-W' + String(1 + Math.round(((d - j) / 864e5 - 3 + ((j.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0'); };

/** Cron (*\/5): ceturtdienās no 01:00 sāk (VZD datus publicē trešdienās), tad pa solim katrā izsaukumā */
/* Bezmaksas Workers plānā CPU ~10 ms (praksē nogalina pie ~2 s) — Rīgas XML atspiešana tur neiet un nogalinātu VISUS ik-5-min. darbus.
 * Tāpēc soļi Workerī tikai, ja var VZD_SYNC = "on" (Workers Paid + [limits] cpu_ms = 60000). Citādi dati nāk no ārēja palaidēja (tas pats kods, scripts). */
export const enabled = (env) => String(env.VZD_SYNC || '') === 'on';
export async function cron(env) {
  if (!env.FOTO || !enabled(env)) return;
  const s = await status(env);
  if (s.st === 'run') {
    try { const t0 = Date.now(); for (let i = 0; i < 4 && Date.now() - t0 < 15000; i++) if (!await step(env)) break; }   // solis ~1–3 s CPU (mērīts: Rīgas vērtības 1,1 milj. ierakstu ≈ 2,4 s)
    catch (e) { const n = (s.errN || 0) + 1; await info(env.DB, { errN: n, err: String(e && e.message || e).slice(0, 300), st: n >= 4 ? 'err' : 'run', t: new Date().toISOString() }); if (n >= 4) throw e; return; }
    if (s.errN) await info(env.DB, { errN: 0 });
    return;
  }
  if (s.st === 'start') { await start(env, s.kas || 'kv'); return; }   // pieprasīts ar kv (piem. pēc izvietošanas)
  const hm = nowStr().slice(11, 16);
  if (dow(today()) === 4 && hm >= '01:00' && s.nedela !== isoWeek() && s.startW !== isoWeek()) { await info(env.DB, { startW: isoWeek() }); await start(env, 'grafiks'); }
}

/* ---------- Kandidātu apstiprināšana ---------- */
export async function candList(db, k) {
  return (await all(db, "SELECT anorm, part, bnr, statuss, info, atrasts, kas, laiks FROM ml_vzd WHERE anorm = ? ORDER BY statuss, part, atrasts", k).catch(() => []))
    .map(r => { let i = {}; try { i = JSON.parse(r.info || '{}'); } catch (e) {} return Object.assign(r, { info: i }); });
}
/** ok = true → apstiprina (un uzreiz ieraksta datus no pēdējā momentuzņēmuma); false → noraida */
export async function candSet(env, k, part, bnr, ok, kas) {
  const db = env.DB;
  const r = await db.prepare('SELECT statuss FROM ml_vzd WHERE anorm = ? AND part = ? AND bnr = ?').bind(k, part, bnr).first(); if (!r) throw new Error('Kandidāts nav atrasts — atjaunojiet lapu');
  await db.prepare('UPDATE ml_vzd SET statuss = ?, kas = ?, laiks = ? WHERE anorm = ? AND part = ? AND bnr = ?').bind(ok ? 'ok' : 'ne', String(kas || '').slice(0, 80), nowStr(), k, part, bnr).run();
  const o = await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first();
  await audit(db, kas, 'Kadastrs', o ? o.adrese : k, [[(part ? part + ' · ' : '') + 'Kadastra apzīmējums (VZD)', ok ? '' : bnr, ok ? bnr : 'noraidīts']]);
  if (!ok) return { ok: true };
  const L = await env.FOTO.get(LAST); if (!L) return { ok: true, later: true };
  const snap = await L.json(); snap.prep = snap.prep || {};
  if (!snap.bld[bnr]) return { ok: true, later: true };
  /* visas objekta būves: esošās + apstiprinātās */
  const cur = await db.prepare('SELECT dati FROM ml_kad WHERE anorm = ?').bind(k).first(); let d = {}; try { d = JSON.parse((cur && cur.dati) || '{}'); } catch (e) {}
  const B = new Set((d.buves || []).map(b => b.apzimejums).filter(isB)); (await all(db, "SELECT bnr FROM ml_vzd WHERE anorm = ? AND statuss = 'ok'", k)).forEach(x => B.add(x.bnr));
  const res = await applyObj(db, snap, k, [...B].filter(b => snap.bld[b]), kas);
  return { ok: true, applied: !!res };
}
