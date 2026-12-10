/* SH | Mājas lieta — viss par māju vienuviet: kadastra dati (automātiski no VZD atvērtajiem datiem — vzd.js; detaļas no kadastrs.lv caur «Kadastrs export» pogu + AI), dokumenti (R2), darbu vēsture no visām lietotnēm. © VAITKEVIX
 * Maršruts POST /ml { pin, action, … }. Lomas portālā: perms.ml = admin | vaditajs | skatitajs; portāla admins = admin.
 * Savas tabulas ml_kad, ml_doc, ml_log. Citu lietotņu tabulas tikai lasa.
 * Objekti (agrāk portāla Administrēšana → Objekti) — rediģē tikai ml admin; saglabāšana iet caur TO PAŠU loģiku:
 * X.adm(action) = index.js masterAdmin (saveObjects, objInfoSave, objSvcBulk, objParvBulk), objinfo.js — tabulas objects, obj_info, dl_obj. */
import { personByPin, people } from './portal.js';
import { master } from './master.js';
import * as objinfo from './objinfo.js';
import { aiCall } from './ai.js';
import { today, nowStr, anorm, akey, splitAddr, CORS, out, cleanAddr, uid, geoQuery } from './util.js';
import { audit } from './audit.js';
import { majaAdmin } from './maja.js';
import * as mlreq from './mlreq.js';
import { notify, managers } from './webpush.js';
import * as vzd from './vzd.js';
import * as KS from './kadstats.js';

export const KEY = 'ml', NAME = 'Mājas lieta';
const ROLE_W = { admin: 3, vaditajs: 2, skatitajs: 0 };
const IMG = 'https://vaitkevix.cloud/sh/api/img?sz=w1600&id=';
const MAX_DOC = 10e6, MAX_RAW = 40000, MAX_KAD = 200000;
const DOC_TYPES = { 'application/pdf': 'PDF', 'image/jpeg': 'Bilde', 'image/png': 'Bilde', 'image/webp': 'Bilde', 'image/heic': 'Bilde', 'image/heif': 'Bilde',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word', 'application/msword': 'Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel', 'application/vnd.ms-excel': 'Excel' };
const DOC_KINDS = ['Kadastrs', 'Līgums', 'Akts', 'Plāns / rasējums', 'Tehniskā dokumentācija', 'Cits'];

/** I7 cron: atgādinājumi par pārbaudēm 30 un 7 dienas pirms un nokavētām (vienreiz katram slieksnim), push objekta vadītājam (vai ml adminiem) */
export async function cron(env, force) {
  const db = env.DB, t = today();
  await geoFill(db, 6).catch(e => console.error('ml geo', e));   // ik 5 min — trūkstošās koordinātas if (!force && nowStr().slice(11, 16) < '08:30' || (await db.prepare("SELECT v FROM kv WHERE k = 'ml:iekRem'").first().then(r => r && r.v).catch(() => '')) === t) return;
  if (!force) await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('ml:iekRem', ?)").bind(t).run();
  const L = (await all(db, 'SELECT i.*, o.adrese, o.vaditajs FROM ml_iek i JOIN objects o ON o.anorm = i.anorm WHERE i.aktivs = 1').catch(() => [])).map(iekOut).filter(r => r.nakama);
  const by = {}, st = [], dd = (a) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(t + 'T12:00:00Z')) / 864e5);
  for (const r of L) {
    const n = dd(r.nakama), th = n < 0 ? 0 : n <= 7 ? 7 : n <= 30 ? 30 : -1; if (th < 0) continue;
    const key = th + ':' + r.nakama; if (r.atg === key) continue;
    st.push(db.prepare('UPDATE ml_iek SET atg = ? WHERE id = ?').bind(key, r.id));
    (by[r.vaditajs || ''] = by[r.vaditajs || ''] || []).push({ txt: (r.nosaukums || r.veids) + ' · ' + r.adrese, n });
  }
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
  for (const v in by) {
    const X = by[v].sort((a, b) => a.n - b.n), late = X.filter(x => x.n < 0).length;
    await notify(env, v ? [v] : await managers(env, 'ml'), { title: late ? '⚠ Nokavētas pārbaudes: ' + late : 'Pārbaužu termiņi tuvojas: ' + X.length, body: X.slice(0, 4).map(x => x.txt + (x.n < 0 ? ' (nokavēta)' : ' (' + x.n + ' d.)')).join('; '), url: '/sh/#ml', urgent: !!late }).catch(() => 0);
  }
}

const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
/* F-ml(1): iekārtu reģistrs ar apkopēm; nākamā apkope = pēdējā + intervāls (mēneši) */
/* I7 obligāto pārbaužu veidnes: veids → noklusējuma intervāls (mēneši) */
export const IEK_TPL = { 'Dūmvadu pārbaude': 12, 'Ugunsdzēšamie aparāti': 12, 'Lifta tehniskā apskate': 12, 'Rotaļlaukuma pārbaude': 12, 'Apdrošināšana': 12, 'Elektroinstalācijas pārbaude': 60 };
export const IEK_VEIDI = ['Dūmvadu pārbaude', 'Ugunsdzēšamie aparāti', 'Lifta tehniskā apskate', 'Rotaļlaukuma pārbaude', 'Apdrošināšana', 'Elektroinstalācijas pārbaude', 'Lifts', 'Siltummezgls', 'Vārti / barjera', 'Ventilācija', 'Ugunsdrošības signalizācija', 'Zibensaizsardzība', 'Ūdens sūknis', 'Cits'];
export const SK_VEIDI = ['Siltums (MWh)', 'Aukstais ūdens (m³)', 'Karstais ūdens (m³)', 'Elektrība (kWh)', 'Gāze (m³)'];
export const addMonths = (d, n) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) return ''; const x = new Date(d + 'T12:00:00Z'), day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(day, last)); return x.toISOString().slice(0, 10); };
const iekOut = (r) => Object.assign(r, { nakama: r.nakama || (r.pedeja ? addMonths(r.pedeja, r.intervals || 12) : ''), obligata: r.obligata ? 1 : 0, manual: r.nakama || '' });
/** Panelim: apkopes nokavētas vai ≤ 30 dienās */
export async function iekWarn(db, t) {
  const L = await all(db, 'SELECT i.*, o.adrese FROM ml_iek i JOIN objects o ON o.anorm = i.anorm WHERE i.aktivs = 1').catch(() => []);
  const lim = new Date(Date.parse(t + 'T12:00:00Z') + 30 * 864e5).toISOString().slice(0, 10);
  return L.map(iekOut).map(r => Object.assign(r, { nakama: r.nakama || t })).filter(r => r.nakama <= lim).map(r => ({ adrese: r.adrese, anorm: r.anorm, nosaukums: r.nosaukums || r.veids, nakama: r.nakama, nokavets: r.nakama < t, atbildigais: r.atbildigais, bez: !r.pedeja && !r.manual, obligata: !!r.obligata }))
    .sort((a, b) => a.nakama.localeCompare(b.nakama)).slice(0, 60);
}
const log = (db, t) => db.prepare('INSERT INTO ml_log (laiks, teksts) VALUES (?, ?)').bind(nowStr(), String(t).slice(0, 300)).run();
/** dd.mm.yyyy [hh:mm] → yyyy-mm-dd (citādi kā ir) */
const iso = (s) => { const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(String(s || '').trim()); return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : String(s || '').slice(0, 10); };
const fotos = (v) => String(v || '').split(/[\s,]+/).filter(Boolean).map(x => /^https?:/.test(x) ? x : /^[\w-]{20,80}$/.test(x) ? IMG + x : '').filter(Boolean).slice(0, 6);

/* Darbu vēsture: visas lietotnes, jaunākie pirmie */
const VISITS = [['pl_visit', 'pl', 'Zāles pļaušana'], ['logi_visit', 'logi', 'Logu mazgāšana'], ['darz_visit', 'darz', 'Dārzniecība'], ['stav_visit', 'stav', 'Pazemes stāvvieta'], ['sniegs_visit', 'sniegs', 'Sniega tīrīšana']];
const VST = { plan: 'Plānots', done: 'Izpildīts', cant: 'Nevarēja', skip: 'Izlaists', moved: 'Pārcelts' };
async function history(db, k, adrese, pre) {   // pre = { izv, kais } — vienreiz nolasītas tabulas (apvienotajiem objektiem)
  const t = today(), ak = akey(adrese), rows = [];
  pre = pre || {};
  for (const [tbl, app, name] of VISITS) {
    (await all(db, 'SELECT datums, statuss, izpilditajs, foto, iemesls, piezime FROM ' + tbl + " WHERE anorm = ? AND (statuss != 'plan' OR datums >= ?) ORDER BY datums DESC LIMIT 60", k, t).catch(() => []))
      .forEach(r => rows.push({ app, name, datums: r.datums, statuss: VST[r.statuss] || r.statuss, kas: r.izpilditajs || '', teksts: [r.piezime, r.iemesls].filter(Boolean).join(' · '), foto: fotos(r.foto), plan: r.statuss === 'plan' }));
  }
  (await all(db, 'SELECT datums, tips, apraksts, statuss, brigade, foto, komentars, iemesls FROM jobs WHERE anorm = ? OR lower(adrese) = lower(?) ORDER BY datums DESC LIMIT 80', k, adrese).catch(() => []))
    .forEach(r => rows.push({ app: 'aizv', name: 'Aizvietošana' + (r.tips ? ' · ' + r.tips : ''), datums: r.datums, statuss: r.statuss, kas: r.brigade || '', teksts: [r.apraksts, r.komentars, r.iemesls].filter(Boolean).join(' · '), foto: fotos(r.foto) }));
  // Izvešana un Kaisāmmateriāls glabā tikai adresi → salīdzina pēc normalizētas adreses
  if (!pre.izv) pre.izv = await all(db, "SELECT datums, adrese, maisi, statuss, sia, m3, izv_kom, foto_pec, problema FROM izv_task WHERE statuss != 'Dzēsts'").catch(() => []);
  if (!pre.kais) pre.kais = await all(db, 'SELECT datums, adrese, materials, statuss, kurjers, piegadati, kurj_kom, foto_pec FROM kais_task').catch(() => []);
  pre.izv
    .filter(r => akey(r.adrese) === ak).forEach(r => rows.push({ app: 'izv', name: 'Izvešana' + (r.maisi ? ' · ' + r.maisi : ''), datums: iso(r.datums), statuss: r.statuss, kas: r.sia || '',
      teksts: [r.m3 ? r.m3 + ' m³' : '', r.izv_kom, r.problema].filter(Boolean).join(' · '), foto: fotos(r.foto_pec) }));
  pre.kais
    .filter(r => akey(r.adrese) === ak).forEach(r => rows.push({ app: 'kais', name: 'Kaisāmmateriāls' + (r.materials ? ' · ' + r.materials : ''), datums: iso(r.datums), statuss: r.statuss, kas: r.kurjers || '',
      teksts: [r.piegadati ? r.piegadati + ' maisi' : '', r.kurj_kom].filter(Boolean).join(' · '), foto: fotos(r.foto_pec) }));
  return rows.sort((a, b) => String(b.datums).localeCompare(String(a.datums))).slice(0, 300);
}

/* Kadastrs: AI no kadastrs.lv lapas teksta → strukturēti dati */
const KAD_SYSTEM = 'Tu no Latvijas Kadastra informācijas sistēmas (kadastrs.lv) lapas teksta izvelc datus par nekustamo īpašumu. ' +
  'Atbildi TIKAI ar JSON, bez paskaidrojumiem. Neizdomā: ja vērtības tekstā nav, liec null. Skaitļus raksti kā skaitļus (bez mērvienībām), datumus kā tekstā. Neiekļauj fizisku personu vārdus, personas kodus un īpašnieku datus.';
const KAD_SHAPE = '{"kadastra_nr":"…","adrese":"…","nosaukums":"…","zeme":{"apzimejums":"…","platiba_m2":0,"lietosanas_merkis":"…"},' +
  '"buves":[{"apzimejums":"…","nosaukums":"…","lietosanas_veids":"…","virszemes_stavi":0,"pazemes_stavi":0,"kopplatiba_m2":0,"apbuves_laukums_m2":0,"buvtilpums_m3":0,' +
  '"dzivokli":0,"telpu_grupas":0,"ekspluatacijas_gads":0,"arsienu_materials":"…","jumta_segums":"…","nolietojums_proc":0}],' +
  '"kadastrala_vertiba_eur":0,"vertibas_datums":"…","citi":{"nosaukums":"vērtība"}}';
function matchObj(objs, adr) {
  const a = akey(adr); if (!a) return [];
  const num = (a.match(/\d+[a-z]?(?:\s?k-?\d+)?/) || [''])[0], words = a.replace(/\d.*$/, '').trim().split(' ').filter(w => w.length > 2);
  return objs.map(o => { const b = akey(o.adrese); let s = 0;
    if (b === a) s = 100; else { if (num && new RegExp('(^|\\s)' + num.replace(/\s/g, '\\s?') + '(\\s|$)').test(b)) s += 40; words.forEach(w => { if (b.indexOf(w) !== -1) s += 20; }); }
    return { adrese: o.adrese, anorm: o.anorm, s }; }).filter(x => x.s >= 50).sort((x, y) => y.s - x.s).slice(0, 5);
}
/* ---------- Apvienotie objekti: «Aglonas 11 / Prūšu 4b», «Dumbrāja 18, 18 k-1, 18 k-2» — vairākas mājas zem vienas adreses.
 * Adrese visur paliek tāda pati; šeit tikai parāda, no kurām mājām tas sastāv. Admins var norādīt ar roku (ml_parts). */
export { splitAddr } from './util.js';
export function partsOf(objs, manual) {   // → { anorm: [{ adrese, anorm }] } tikai apvienotajiem
  const byK = {}, byA = {}; objs.forEach(o => { byK[o.anorm] = o; const k = akey(o.adrese); if (k && !byA[k]) byA[k] = o; });
  const find = (x, pfx) => byK[anorm(pfx + x)] || byK[anorm(x)] || byA[akey(x)] || null;
  const res = {};
  objs.forEach(o => {
    const m = manual[o.anorm]; let L;
    if (m && m !== 'auto') { try { L = JSON.parse(m).map(x => ({ adrese: String(x), pfx: '' })); } catch (e) { L = []; } }
    else L = splitAddr(o.adrese);
    if (L.length < (m && m !== 'auto' ? 1 : 2)) return;
    const R = L.map(x => { const f = find(x.adrese, x.pfx); return f ? (f.anorm === o.anorm ? null : { adrese: f.adrese, anorm: f.anorm }) : { adrese: x.adrese, anorm: '' }; }).filter(Boolean);   // pašnorāde nav sastāvdaļa
    if (R.length >= (m && m !== 'auto' ? 1 : 2)) res[o.anorm] = R;
  });
  return res;
}
export const manualParts = async (db) => { const m = {}; (await all(db, 'SELECT anorm, parts FROM ml_parts').catch(() => [])).forEach(r => m[r.anorm] = r.parts); return m; };

/* ---------- Koordinātas: Mājas lieta = vienīgais avots (obj_info.lat/lng/geo_src). Lietotnes tās tikai lasa.
 * Mājai — Nominatim pēc ML adreses (≤ 1/s); apvienotajam — tā māju centrs; admins var pārvilkt kartē (geo_src 'roka' — vairs nepārrēķina). */
const GEO_UA = { 'User-Agent': 'SH-majaslieta/1.0 (+https://vaitkevix.cloud/sh/)', 'Accept-Language': 'lv' };
async function nominatim(adrese) {
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=lv&q=' + encodeURIComponent(geoQuery(adrese)), { signal: AbortSignal.timeout(8000), headers: GEO_UA });
  if (!r.ok) throw new Error('Nominatim ' + r.status);
  const j = await r.json(); return j && j[0] ? [+j[0].lat, +j[0].lon] : null;
}
const geoSet = (db, k, ll, src) => db.prepare('INSERT INTO obj_info (anorm, lat, lng, geo_src) VALUES (?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, geo_src = excluded.geo_src')
  .bind(k, ll ? ll[0] : 0, ll ? ll[1] : 0, ll ? src : 'nav').run();
/** Aizpilda trūkstošās koordinātas: vispirms mājas (Nominatim, max pieprasījumi), tad apvienotie (centrs). → { found, notFound, apv, left } */
export async function geoFill(db, max) {
  const objs = await all(db, 'SELECT o.anorm, o.adrese, i.lat, i.lng, i.geo_src FROM objects o LEFT JOIN obj_info i ON i.anorm = o.anorm');
  const P = partsOf(objs, await manualParts(db)), by = {}; objs.forEach(o => by[o.anorm] = o);
  let ok = 0, miss = 0, apv = 0, n = 0;
  for (const o of objs) {
    if (P[o.anorm] || o.lat != null) continue;
    if (n++ >= (max || 6)) break;
    let ll; try { ll = await nominatim(o.adrese); } catch (e) { break; }
    await geoSet(db, o.anorm, ll, 'osm'); o.lat = ll ? ll[0] : 0; o.lng = ll ? ll[1] : 0; ll ? ok++ : miss++;
    await new Promise(res => setTimeout(res, 1100));
  }
  for (const k in P) {   // apvienotais: māju centrs (ja nav pārvilkts ar roku)
    const o = by[k]; if (!o || o.geo_src === 'roka') continue;
    const pts = P[k].map(x => x.anorm && by[x.anorm]).filter(x => x && x.lat);
    if (!pts.length) { if (o.lat == null && n++ < (max || 6)) { let ll = null; try { ll = await nominatim(P[k][0].adrese); } catch (e) { continue; } await geoSet(db, k, ll, 'osm'); } continue; }
    const c = [pts.reduce((a, x) => a + x.lat, 0) / pts.length, pts.reduce((a, x) => a + x.lng, 0) / pts.length].map(v => Math.round(v * 1e6) / 1e6);
    if (o.lat !== c[0] || o.lng !== c[1]) { await geoSet(db, k, c, 'apv'); apv++; }
  }
  const left = objs.filter(o => !P[o.anorm] && o.lat == null).length;
  return { found: ok, notFound: miss, apv, left };
}
/** Visām lietotnēm: { anorm: { lat, lng, src } } (tikai atrastie). Apvienotajam — centrs; tā mājas ir atsevišķi ieraksti. */
export async function geoMap(db) {
  const m = {}; (await all(db, 'SELECT anorm, lat, lng, geo_src FROM obj_info WHERE lat IS NOT NULL AND lat != 0').catch(() => [])).forEach(r => m[r.anorm] = { lat: r.lat, lng: r.lng, src: r.geo_src }); return m;
}

/* Aizvietošanai: adreses, kas ir «tas pats objekts» — pati adrese, apvienotie objekti, kuros tā ietilpst, un (ja tā ir apvienotā) tās sastāvdaļas. Kaimiņu mājas nē.
 * → [{ adrese, apv }] (apv — saistīts caur apvienoto objektu). */
export async function apvRelated(db, adrese) {
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), P = partsOf(objs, await manualParts(db)), k = akey(adrese), byK = {};
  objs.forEach(o => byK[o.anorm] = o.adrese);
  const me = objs.find(o => akey(o.adrese) === k), out = [{ adrese, apv: false }], add = (a) => { if (a && !out.some(x => akey(x.adrese) === akey(a))) out.push({ adrese: a, apv: true }); };
  for (const [ka, L] of Object.entries(P)) {
    if (me && ka === me.anorm) L.forEach(x => add(x.adrese));
    else if (L.some(x => (me && x.anorm === me.anorm) || akey(x.adrese) === k)) add(byK[ka]);   // citas tā paša apvienotā mājas (kaimiņi) — nē, tie ir atsevišķi darbi
  }
  return out;
}
/* Darba laika kods apvienotajiem: kods ir apvienotajam objektam (dl_obj.kods ir UNIQUE), sastāvdaļas to manto.
 * dlInherit → { sastāvdaļas anorm: { kods, adrese, anorm } }; dlSync(k) — ja k apvienots ar kodu, sastāvdaļu savi kodi izslēgti (aktivs=0, rindas paliek). */
export async function dlInherit(db) {
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), P = partsOf(objs, await manualParts(db)), byK = {}, res = {};
  objs.forEach(o => byK[o.anorm] = o.adrese);
  const codes = {}; (await all(db, 'SELECT anorm, kods FROM dl_obj WHERE aktivs = 1').catch(() => [])).forEach(r => codes[r.anorm] = r.kods);
  for (const k of Object.keys(P)) if (codes[k]) P[k].forEach(x => { if (x.anorm && !res[x.anorm]) res[x.anorm] = { kods: codes[k], adrese: byK[k] || k, anorm: k }; });
  return res;
}
export async function dlSync(db, k) {
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), L = (partsOf(objs, await manualParts(db))[k] || []).map(x => x.anorm).filter(Boolean);
  const own = await db.prepare('SELECT kods FROM dl_obj WHERE anorm = ? AND aktivs = 1').bind(k).first();
  if (!own || !L.length) return 0;
  await db.batch(L.map(a => db.prepare('UPDATE dl_obj SET aktivs = 0 WHERE anorm = ? AND aktivs = 1').bind(a)));
  return L.length;
}

/* Apvienotie objekti visām lietotnēm: GET …/sh/api/apv.js — skripts ar sarakstu (tikai adreses un sastāvdaļas, bez kodiem/personām).
 * Lietotne to ielādē ar <script src defer>; skripts pie katra elementa, kura teksts = apvienotā adrese, pieliek kapsulu «Apvienots». */
export async function apvList(db) {
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), P = partsOf(objs, await manualParts(db)), byK = {};
  objs.forEach(o => byK[o.anorm] = o.adrese);
  return Object.keys(P).filter(k => byK[k]).map(k => ({ a: byK[k], p: P[k].map(x => x.adrese) }));
}
const APV_JS = `(function(L){if(window.__shApv)return;window.__shApv=1;
var n=function(s){return String(s||'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLowerCase().replace(/\\s+/g,' ').trim()},M=Object.create(null);
L.forEach(function(x){M[n(x.a)]=x.p});
var st=document.createElement('style');st.textContent='[data-sh-apv]::before{content:"Apvienots";display:inline-block;margin-right:6px;padding:1px 8px;border-radius:999px;background:#e2ddf2;color:#3d3466;font:800 11px/1.5 Manrope,system-ui,sans-serif;letter-spacing:0;text-transform:none;text-decoration:none;vertical-align:middle;white-space:nowrap}html[data-theme=dark] [data-sh-apv]::before{background:#2c2840;color:#d9d2f5}@media print{[data-sh-apv]::before{display:none!important;content:none!important}}';
(document.head||document.documentElement).appendChild(st);
var SKIP={SCRIPT:1,STYLE:1,TEXTAREA:1,INPUT:1,SELECT:1,TITLE:1,svg:1,SVG:1};
function no(el){return el.closest&&el.closest('[data-no-apv],[contenteditable=true],.print,.no-apv')}
function deco(el){if(!el||el.nodeType!==1)return;
 if(el.tagName==='OPTION'){var p0=M[n(el.textContent||el.value)];if(p0&&!el.dataset.apv){el.dataset.apv=1;el.label=(el.textContent||el.value)+' · apvienots'}return}
 if(el.tagName==='DATALIST'||el.tagName==='SELECT'){[].forEach.call(el.querySelectorAll('option'),deco);return}
 if(SKIP[el.tagName]||el.isContentEditable||no(el))return;
 var kids=el.children;if(kids.length===0){var p=M[n(el.textContent)];
  if(p){if(!el.hasAttribute('data-sh-apv')){el.setAttribute('data-sh-apv','1');if(!el.title){el.title='Apvienots: '+p.join(' + ');el.dataset.apvT=1}}}
  else if(el.hasAttribute('data-sh-apv')){el.removeAttribute('data-sh-apv');if(el.dataset.apvT){el.removeAttribute('title');delete el.dataset.apvT}}
  return}
 for(var i=0;i<kids.length;i++)deco(kids[i])}
var q=[],sch=0;function run(){sch=0;var a=q;q=[];a.forEach(deco)}
function add(x){q.push(x);if(!sch){sch=1;(window.requestAnimationFrame||setTimeout)(run)}}
new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==='characterData'){if(m.target.parentElement)add(m.target.parentElement)}else{if(m.target&&m.target.nodeType===1)add(m.target);[].forEach.call(m.addedNodes,function(x){if(x.nodeType===1)add(x)})}})}).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
if(document.body)add(document.body);else addEventListener('DOMContentLoaded',function(){add(document.body)});
})(`;

/* Vilkt uz leju = atjaunot — visām lietotnēm (ielādē apv.js). Aizvietošanai savs (data-ptr). */
const PTR_JS = `;(function(){
if(window.__shPtr||window.top===window&&0)return;window.__shPtr=1;
var d=document,de=d.documentElement;
function mk(){var ind=d.createElement('div');
 ind.style.cssText='position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 8px);width:40px;height:40px;margin-left:-20px;border-radius:50%;background:#fff;box-shadow:0 4px 16px rgba(16,32,26,.25);display:grid;place-items:center;z-index:2147483000;opacity:0;pointer-events:none;transform:translateY(-60px)';
 ind.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0f6b5c" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>';
 d.body.appendChild(ind);return ind}
var ind=null,y0=null,x0=0,dy=0,TH=90;
function blocked(t){if(de.dataset.ptr)return true;
 if(d.querySelector('.sheet.open,.modal.open,.sheet-bg.open,[role=dialog][open],dialog[open]'))return true;
 return !!(t&&t.closest&&t.closest('.sheet,textarea,input,select,[contenteditable],.combo-list,.leaflet-container,[data-noptr]'))}
d.addEventListener('touchstart',function(e){
 if(e.touches.length!==1||(window.scrollY||de.scrollTop||d.body.scrollTop)>0||blocked(e.target)){y0=null;return}
 y0=e.touches[0].clientY;x0=e.touches[0].clientX;dy=0},{passive:true});
d.addEventListener('touchmove',function(e){
 if(y0===null)return;var v=e.touches[0].clientY-y0;
 if(Math.abs(e.touches[0].clientX-x0)>Math.abs(v)||v<=0){dy=0;if(ind)ind.style.opacity=0;return}
 if(!ind)ind=mk();dy=Math.min(v,140);var k=Math.min(dy/TH,1);
 ind.style.transition='none';ind.style.opacity=k;ind.style.transform='translateY('+(dy*0.5-60+k*30)+'px) rotate('+(dy*3)+'deg)'},{passive:true});
function end(){if(y0===null)return;var go=dy>=TH;y0=null;if(!ind)return;
 ind.style.transition='all .25s';ind.style.opacity=go?1:0;ind.style.transform=go?'translateY(16px)':'translateY(-60px)';
 if(go){var b=d.getElementById('refreshBtn');if(b&&b.onclick)b.onclick();else setTimeout(function(){location.reload()},150);
  setTimeout(function(){ind.style.opacity=0;ind.style.transform='translateY(-60px)'},900)}}
d.addEventListener('touchend',end,{passive:true});d.addEventListener('touchcancel',end,{passive:true});
})();
`;
export async function apvScript(env, ctx) {
  const cache = caches.default, key = new Request('https://sh-cache/apv.js?' + (PTR_JS.length + APV_JS.length));   // jauns kods → jauns kešs
  let r = await cache.match(key); if (r) return r;
  const list = await apvList(env.DB).catch(() => []);
  r = new Response(PTR_JS + APV_JS + JSON.stringify(list).replace(/</g, '\\u003c') + ');', { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
  ctx.waitUntil(cache.put(key, r.clone()));
  return r;
}

/* Pazemes autostāvvietas platība no kadastra datiem (koplietošanas telpas pagrabā vai telpu grupas ar stāvvietu). 0 = nav */
/* Stāvvietu loģika — kopīgā kadstats.js (tā pati Mājas lietas UI, Stāvvietām, Budžetam) */
export { isPark, gPark } from './kadstats.js';
const parkingM2 = (d) => KS.parkUnder(d).m2;   // tikai pazemes (Stāvvietu lietotnei)
/* Kadastrā ir pazemes stāvvieta → objekts Pazemes stāvvietās + platība (ja tur vēl nav). Ja admins pakalpojumu izslēdzis (pazemes = 0) — neaiztiek.
 * → { m2, state: 'added' | 'in' | 'off' | 'none' } */
async function applyParking(db, k, adrese, dati) {
  const pk = Math.round(parkingM2(dati) * 10) / 10;
  const oi = await db.prepare('SELECT pazemes FROM obj_info WHERE anorm = ?').bind(k).first();
  const cur = oi ? oi.pazemes : null;
  if (!pk) return { m2: 0, state: cur === 1 ? 'in' : 'none' };
  if (cur === 0) return { m2: pk, state: 'off' };   // admins izslēdza — neieslēdzam atpakaļ
  await db.prepare('INSERT INTO obj_info (anorm, pazemes) VALUES (?, 1) ON CONFLICT(anorm) DO UPDATE SET pazemes = 1').bind(k).run();
  // platība Stāvvietu lietotnē, ja tur vēl nav ievadīta (qty > 0 ieslēdz grafiku — lietotājs to vēlas, 1× gadā)
  await db.prepare('INSERT INTO stav_obj (anorm, qty) VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET qty = CASE WHEN stav_obj.qty > 0 THEN stav_obj.qty ELSE excluded.qty END').bind(k, pk).run();
  if (cur !== 1) await log(db, 'Pazemes stāvvietas ← ' + adrese + ' (' + Math.round(pk) + ' m²)');
  return { m2: pk, state: cur === 1 ? 'in' : 'added' };
}
const httpsOnly = (u) => /^https:\/\//i.test(String(u || '')) ? str(u, 500) : '';
const noI = (d) => { (Array.isArray(d && d.grupas) ? d.grupas : []).forEach(g => { delete g._i; }); return d; };

/* Ēkas dati (obj_info.ip: stāvi, kāpņu telpas, lifti, dzīvokļi) no kadastra. Kāpņu telpas un lifti — novērtējums:
 * kadastrā katrs stāvs ir atsevišķa telpa, tāpēc skaits ÷ virszemes stāvi; ja liftu virszemē nav — lifta šahtas pagrabā. */
export function kadIp(d) {
  const B = Array.isArray(d.buves) ? d.buves : [], T = Array.isArray(d.telpas) ? d.telpas : [], ip = {};
  const stavi = Math.max(0, ...B.map(b => +b.virszemes_stavi || 0)), dz = B.reduce((a, b) => a + (+b.dzivokli || 0), 0);
  if (stavi) ip.stavi = stavi;
  if (dz) ip.dzivokli = dz;
  const cnt = (re, z) => T.filter(t => re.test(t.nosaukums) && (!z || (t.zona || 'Virszeme') === z)).reduce((a, t) => a + (+t.skaits || 1), 0);
  const per = (n) => n && stavi ? Math.max(1, Math.round(n / stavi)) : 0;
  const kap = per(cnt(/^(kāpņu telpa|kāpnes)$/i, 'Virszeme')); if (kap) ip.kapnu = kap;
  const lv = cnt(/^lifts?$/i, 'Virszeme'), ls = cnt(/lifta šaht/i);
  const lif = lv ? per(lv) : ls; if (lif) ip.lifti = lif;
  return ip;
}
/* Aizpilda tikai tukšos laukus — ar roku ievadītais paliek */
async function fillIp(db, k, dati) {
  const add = kadIp(dati); if (!Object.keys(add).length) return null;
  const r = await db.prepare('SELECT ip FROM obj_info WHERE anorm = ?').bind(k).first();
  let cur = {}; try { cur = JSON.parse((r && r.ip) || '{}') || {}; } catch (e) {}
  const next = Object.assign({}, cur); let ch = 0;
  for (const x in add) if (next[x] == null || next[x] === '') { next[x] = add[x]; ch++; }
  if (ch) await db.prepare('INSERT INTO obj_info (anorm, ip) VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET ip = excluded.ip').bind(k, JSON.stringify(next)).run();
  return next;
}
async function kadParse(env, db, b) {
  if (b.dati && typeof b.dati === 'object') {   // jau sakārtoti dati no «SH Kadastrs» pogas — AI nevajag
    const objs = await all(db, 'SELECT anorm, adrese FROM objects ORDER BY ord');
    return { dati: b.dati, ieteikumi: matchObj(objs, str(b.dati.adrese, 300)) };
  }
  const text = str(b.text, MAX_RAW); if (text.length < 40) throw new Error('Kadastra lapas teksts ir par īsu — atveriet objekta lapu kadastrs.lv');
  const raw = await aiCall(env, KAD_SYSTEM, 'Lapas adrese: ' + str(b.url, 300) + '\nVirsraksts: ' + str(b.title, 200) + '\n\nLapas teksts:\n' + text + '\n\nAtgriez JSON šādā formā: ' + KAD_SHAPE, 4000);
  const m = String(raw).match(/\{[\s\S]*\}/); if (!m) throw new Error('AI neatgrieza datus');
  let dati; try { dati = JSON.parse(m[0]); } catch (e) { throw new Error('AI atgrieza nederīgus datus'); }
  const objs = await all(db, 'SELECT anorm, adrese FROM objects ORDER BY ord');
  return { dati, ieteikumi: matchObj(objs, dati.adrese || b.title || '') };
}

async function docPut(env, b) {
  const m = /^data:([\w.+/-]+);base64,(.+)$/s.exec(String(b.data || ''));
  if (!m) throw new Error('Nederīgs fails');
  const ct = m[1].toLowerCase(); if (!DOC_TYPES[ct]) throw new Error('Var pievienot PDF, bildes, Word un Excel failus');
  if (m[2].length * 0.75 > MAX_DOC + 4) throw new Error('Fails par lielu (līdz 10 MB)');
  const s = atob(m[2]), bin = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bin[i] = s.charCodeAt(i);
  if (bin.length > MAX_DOC) throw new Error('Fails par lielu (līdz 10 MB)');
  if (!env.FOTO) throw new Error('Failu glabātuve nav pieslēgta');
  const key = 'ml-' + crypto.randomUUID().replace(/-/g, '');
  await env.FOTO.put(key, bin, { httpMetadata: { contentType: ct }, customMetadata: { app: 'ml', name: str(b.name, 150) } });
  return { key, ct, size: bin.length };
}

const nmV = (x) => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const mineObj = (vad, name) => { const a = nmV(vad), b = nmV(name); return !!a && !!b && (a === b || a === b.split(' ')[0] || b.startsWith(a + ' ') || a.startsWith(b + ' ')); };
export async function api(request, env, X) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  let b = {}; try { b = await request.json(); } catch (e) { return out({ ok: false, error: 'Nederīgs pieprasījums' }, 400); }
  const db = env.DB, me = await personByPin(db, b.pin);
  const role = me && ((me.perms || {})[KEY] || ((me.perms || {}).portal === 'admin' ? 'admin' : ''));
  if (!me || !role) { await new Promise(r => setTimeout(r, 700)); return out({ ok: false, error: 'Nepareizs PIN vai nav piekļuves: ' + NAME, code: 'auth' }); }
  const need = (r) => { if ((ROLE_W[role] || 0) < ROLE_W[r]) throw new Error('Jums ir tikai skatīšanās tiesības'); };
  const a = b.action, k = anorm(b.anorm || b.adrese);
  try {
    if (a === 'boot') {
      const objects = await all(db, 'SELECT o.anorm, o.adrese, o.vaditajs, o.grupa, CASE WHEN o.piekluve != \'\' THEN 1 ELSE 0 END pk, k.kad_nr, k.atjaunots kad_t, (SELECT COUNT(*) FROM ml_doc d WHERE d.anorm = o.anorm AND d.dzests = 0) docs, (SELECT MAX(CAST(json_extract(b.value, \'$.virszemes_stavi\') AS REAL)) FROM json_each(CASE WHEN json_valid(k.dati) THEN k.dati ELSE \'{}\' END, \'$.buves\') b) st, (SELECT MAX(CAST(json_extract(b.value, \'$.pazemes_stavi\') AS REAL)) FROM json_each(CASE WHEN json_valid(k.dati) THEN k.dati ELSE \'{}\' END, \'$.buves\') b) pz, (SELECT SUM(CAST(json_extract(b.value, \'$.dzivokli\') AS REAL)) FROM json_each(CASE WHEN json_valid(k.dati) THEN k.dati ELSE \'{}\' END, \'$.buves\') b) dz, (SELECT SUM(CAST(json_extract(b.value, \'$.kopplatiba_m2\') AS REAL)) FROM json_each(CASE WHEN json_valid(k.dati) THEN k.dati ELSE \'{}\' END, \'$.buves\') b) m2, (SELECT MIN(CAST(json_extract(b.value, \'$.ekspluatacijas_gads\') AS REAL)) FROM json_each(CASE WHEN json_valid(k.dati) THEN k.dati ELSE \'{}\' END, \'$.buves\') b WHERE CAST(json_extract(b.value, \'$.ekspluatacijas_gads\') AS INTEGER) > 1700) gads FROM objects o LEFT JOIN ml_kad k ON k.anorm = o.anorm ORDER BY o.ord, o.adrese');
      if ((ROLE_W[role] || 0) < 2) objects.forEach(o => { delete o.pk; });
      const parts = partsOf(objects, await manualParts(db));
      const reqN = {}; (await all(db, "SELECT anorm, COUNT(*) n FROM ml_req WHERE statuss = 'jauns' GROUP BY anorm").catch(() => [])).forEach(r => reqN[r.anorm] = r.n);
      /* Pēdējais izpildītais darbs katram objektam (datora tabulai): grafika lietotnes, Aizvietošana; Izvešana/Kaisāmmateriāls pēc adreses */
      const last = {}, t0 = today(), put = (k, d, app) => { d = String(d || '').slice(0, 10); if (!k || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d > t0) return; if (!last[k] || last[k].d < d) last[k] = { d, app }; };
      for (const [tbl, app] of VISITS) (await all(db, 'SELECT anorm, MAX(datums) d FROM ' + tbl + " WHERE statuss != 'plan' AND datums <= ? GROUP BY anorm", t0).catch(() => [])).forEach(r => put(r.anorm, r.d, app));
      (await all(db, "SELECT anorm, MAX(datums) d FROM jobs WHERE anorm != '' AND datums <= ? GROUP BY anorm", t0).catch(() => [])).forEach(r => put(r.anorm, r.d, 'aizv'));
      const byA = {}; objects.forEach(o => { const x = akey(o.adrese); if (x) byA[x] = o.anorm; });
      (await all(db, "SELECT adrese, datums FROM izv_task WHERE statuss != 'Dzēsts'").catch(() => [])).forEach(r => put(byA[akey(r.adrese)], iso(r.datums), 'izv'));
      (await all(db, 'SELECT adrese, datums FROM kais_task').catch(() => [])).forEach(r => put(byA[akey(r.adrese)], iso(r.datums), 'kais'));
      const vzdKand = {}; (await all(db, "SELECT anorm, COUNT(*) n FROM ml_vzd WHERE statuss = 'kand' GROUP BY anorm").catch(() => [])).forEach(r => vzdKand[r.anorm] = r.n);
      const vi = await vzd.status(env), vzdInfo = { datums: vi.datums || '', finished: vi.finished || '', st: vi.st || '', step: vi.step || 0, of: vi.of || 0, obj: vi.obj || 0, kand: vi.kand || 0, off: !vzd.enabled(env), err: (ROLE_W[role] || 0) >= 3 ? vi.err || '' : '' };
      return out({ ok: true, me: { name: me.name, role }, reqN, vzdKand, vzdInfo, objects, last, kinds: DOC_KINDS, parts, svc: await objinfo.svcMap(db).catch(() => ({})), names: Object.fromEntries(Object.keys(objinfo.SVC).map(x => [x, objinfo.SVC[x][2]])) });
    }
    if (a === 'obj') {
      if (!k) throw new Error('Nav objekta');
      const o = await db.prepare('SELECT o.anorm, o.adrese, o.vaditajs, o.grupa, o.piekluve, i.ip, i.parv, i.lat, i.lng, i.geo_src FROM objects o LEFT JOIN obj_info i ON i.anorm = o.anorm WHERE o.anorm = ?').bind(k).first().catch(() => null)
        || await db.prepare('SELECT anorm, adrese, vaditajs, grupa, piekluve FROM objects WHERE anorm = ?').bind(k).first();
      if (!o) throw new Error('Objekts nav atrasts');
      if ((ROLE_W[role] || 0) < 2) o.piekluve = '';
      const kad = await db.prepare('SELECT kad_nr, dati, avots, atjaunots, kas FROM ml_kad WHERE anorm = ?').bind(k).first();
      if (kad) { try { kad.dati = JSON.parse(kad.dati || '{}'); } catch (e) { kad.dati = {}; } }
      const docs = await all(db, 'SELECT id, nosaukums, tips, izmers, pievienoja, laiks FROM ml_doc WHERE anorm = ? AND dzests = 0 ORDER BY laiks DESC', k);
      const allO = await all(db, 'SELECT anorm, adrese FROM objects'), man = await manualParts(db), P = partsOf(allO, man)[k] || null;
      let parts = null, histParts = []; const pre = {};
      if (P) {
        parts = [];
        for (const x of P) {
          const r = x.anorm ? await db.prepare('SELECT dati, atjaunots FROM ml_kad WHERE anorm = ?').bind(x.anorm).first() : null;
          let d = null; if (r) { try { d = JSON.parse(r.dati || '{}'); } catch (e) { d = {}; } }
          const g = x.anorm ? await db.prepare('SELECT lat, lng FROM obj_info WHERE anorm = ? AND lat IS NOT NULL AND lat != 0').bind(x.anorm).first().catch(() => null) : null;
          parts.push({ adrese: x.adrese, anorm: x.anorm, kad: d, kad_t: r ? r.atjaunots : '', lat: g ? g.lat : null, lng: g ? g.lng : null });
          if (x.anorm) (await history(db, x.anorm, x.adrese, pre)).forEach(h => histParts.push(Object.assign(h, { part: x.adrese })));
        }
        histParts.sort((a, b) => String(b.datums).localeCompare(String(a.datums))); histParts = histParts.slice(0, 300);
      }
      const W = ROLE_W[role] || 0, ed = W >= 3 || (W >= 2 && mineObj(o.vaditajs, me.name));
      const contacts = await all(db, 'SELECT id, vards, loma, tel, epasts, piezime, kas, laiks FROM ml_contact WHERE anorm = ? AND dzests = 0 ORDER BY laiks', k).catch(() => []);
      const comm = await all(db, 'SELECT id, datums, kas, ar, teksts, laiks FROM ml_comm WHERE anorm = ? AND dzests = 0 ORDER BY datums DESC, laiks DESC LIMIT 200', k).catch(() => []);
      if (W < 2) contacts.forEach(c => { c.tel = ''; c.epasts = ''; });   // skatītājam — bez tālruņiem un e-pastiem
      const maja = W >= 2 ? { token: ((await db.prepare('SELECT v FROM kv WHERE k = ?').bind('majaTok:' + k).first()) || {}).v || '',
        notices: await all(db, "SELECT id, teksts, no, lidz, kas, izveidots FROM ml_notice WHERE anorm = ? AND (lidz = '' OR lidz >= ?) ORDER BY no DESC, izveidots DESC LIMIT 50", k, today()).catch(() => []) } : null;
      const iek = (await all(db, 'SELECT * FROM ml_iek WHERE anorm = ? AND aktivs = 1 ORDER BY nosaukums', k).catch(() => [])).map(iekOut);
      const apk = iek.length ? await all(db, `SELECT id, iek, datums, kas, piezime, dok FROM ml_apk WHERE iek IN (${iek.map(() => '?').join(',')}) ORDER BY datums DESC LIMIT 200`, ...iek.map(x => x.id)).catch(() => []) : [];
      const skait = await all(db, 'SELECT id, veids, nr, datums, radijums, foto, kas FROM ml_skait WHERE anorm = ? AND mid = \'\' ORDER BY veids, nr, datums DESC LIMIT 600', k).catch(() => []);
      const changes = W >= 2 ? await all(db, "SELECT laiks, kas, modulis, objekts, lauks, bija, kluva FROM audit WHERE objekts = ? OR objekts = ? OR objekts LIKE ? ORDER BY id DESC LIMIT 300", o.adrese, k, o.adrese + ' ·%').catch(() => []) : [];   // G3
      const vzdCand = W >= 2 ? (await vzd.candList(db, k)).filter(c => c.statuss === 'kand') : [];
      return out({ ok: true, vzdCand, iek, apk, skait, changes, iekVeidi: IEK_VEIDI, iekTpl: IEK_TPL, skVeidi: SK_VEIDI, obj: o, kad: kad || null, docs, hist: await history(db, k, o.adrese, pre), parts, manual: !!(man[k] && man[k] !== 'auto'), histParts, contacts, comm: W >= 2 ? comm : [], ed, maja });
    }
    /* ---------- I3/I4 pieteikumi par māju (iedzīvotāji, darbinieki) — vadītājs savos objektos, admins visur; kontaktu redz vadītājs+ ---------- */
    if (/^req[A-Z]/.test(a)) {
      const W = ROLE_W[role] || 0;
      if (a === 'reqList') {   // k — viens objekts; bez k — visi atvērtie (vadītājam savējie)
        let mine = null; if (!k && W < 3) mine = new Set((await all(db, 'SELECT anorm, vaditajs FROM objects')).filter(o => mineObj(o.vaditajs, me.name)).map(o => o.anorm));
        return out({ ok: true, list: await mlreq.list(db, k, mine, W >= 2), kat: mlreq.KAT, st: mlreq.ST, apps: mlreq.JOB_APPS, ai: (await db.prepare("SELECT v FROM kv WHERE k = 'mlreq:ai'").first().catch(() => null) || {}).v === '1' });
      }
      need('vaditajs');
      const r = await db.prepare('SELECT r.anorm, o.vaditajs FROM ml_req r LEFT JOIN objects o ON o.anorm = r.anorm WHERE r.id = ?').bind(str(b.id, 20)).first();
      if (!r) throw new Error('Pieteikums nav atrasts');
      if (W < 3 && !mineObj(r.vaditajs, me.name)) throw new Error('Mainīt var savos objektos — šis ir cita vadītāja objekts');
      if (a === 'reqSet') { await mlreq.setStatus(env, me.name, b.id, b.statuss, b.atbilde); return out({ ok: true, list: await mlreq.list(db, r.anorm, null, true) }); }
      if (a === 'reqJob') { const j = await mlreq.makeJob(env, me.name, b.id, String(b.app || ''), b.datums, b.tips); return out({ ok: true, job: j, list: await mlreq.list(db, r.anorm, null, true) }); }
      throw new Error('Nezināma darbība');
    }
    if (a === 'mlreqAi') { need('admin'); await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('mlreq:ai', ?)").bind(b.on ? '1' : '0').run(); await audit(db, me.name, NAME, 'Pieteikumi', ['AI kategorija', '', b.on ? 'ieslēgta' : 'izslēgta']); return out({ ok: true, ai: !!b.on }); }
    /* ---------- F-ml: iekārtas un apkopes, skaitītāju rādījumi — ml admin visur, vadītājs savos objektos ---------- */
    if (/^(iek|sk)[A-Z]/.test(a)) {
      need('vaditajs');
      const own = async (an) => { const x = await db.prepare('SELECT anorm, adrese, vaditajs FROM objects WHERE anorm = ?').bind(an).first(); if (!x) throw new Error('Objekts nav atrasts');
        if ((ROLE_W[role] || 0) < 3 && !mineObj(x.vaditajs, me.name)) throw new Error('Mainīt var savos objektos — šis ir cita vadītāja objekts'); return x; };
      const isD = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
      if (a === 'iekSave') {
        const i = b.i || {}, old = i.id ? await db.prepare('SELECT * FROM ml_iek WHERE id = ?').bind(str(i.id, 20)).first() : null, ob = await own(old ? old.anorm : k);
        const v = { nosaukums: str(i.nosaukums, 100), veids: IEK_VEIDI.indexOf(i.veids) !== -1 ? i.veids : 'Cits', intervals: Math.max(1, Math.min(120, Math.round(+i.intervals || 12))), pedeja: isD(i.pedeja), atbildigais: str(i.atbildigais, 100), dok: str(i.dok, 300), piezime: str(i.piezime, 500), aktivs: i.aktivs === false ? 0 : 1, nakama: isD(i.nakama), obligata: typeof i.obligata === 'boolean' ? (i.obligata ? 1 : 0) : (IEK_TPL[i.veids] ? 1 : 0) };
        if (!v.nosaukums) v.nosaukums = v.veids;
        if (old) { await db.prepare('UPDATE ml_iek SET nosaukums = ?, veids = ?, intervals = ?, pedeja = ?, atbildigais = ?, dok = ?, piezime = ?, aktivs = ?, kas = ?, laiks = ?, nakama = ?, obligata = ?, atg = CASE WHEN nakama = ? AND pedeja = ? THEN atg ELSE \'\' END WHERE id = ?').bind(v.nosaukums, v.veids, v.intervals, v.pedeja, v.atbildigais, v.dok, v.piezime, v.aktivs, me.name, nowStr(), v.nakama, v.obligata, v.nakama, v.pedeja, old.id).run();
          await audit(db, me.name, 'Mājas lieta', ob.adrese, ['nosaukums', 'intervals', 'pedeja', 'nakama', 'obligata', 'atbildigais', 'dok', 'aktivs'].filter(f => String(old[f]) !== String(v[f])).map(f => ['Iekārta «' + v.nosaukums + '» ' + ({ nosaukums: 'nosaukums', intervals: 'intervāls (mēn.)', pedeja: 'pēdējā apkope', nakama: 'nākamā (ar roku)', obligata: 'obligāta', atbildigais: 'atbildīgais', dok: 'dokuments', aktivs: 'aktīva' })[f], old[f], v[f]])); }
        else { await db.prepare('INSERT INTO ml_iek (id, anorm, nosaukums, veids, intervals, pedeja, atbildigais, dok, piezime, aktivs, kas, laiks, nakama, obligata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').bind(uid(), ob.anorm, v.nosaukums, v.veids, v.intervals, v.pedeja, v.atbildigais, v.dok, v.piezime, me.name, nowStr(), v.nakama, v.obligata).run();
          await audit(db, me.name, 'Mājas lieta', ob.adrese, ['Iekārta', '', v.nosaukums + ' (ik ' + v.intervals + ' mēn.)']); }
        return out({ ok: true });
      }
      if (a === 'iekApk') {   // apkope veikta → vēsture + pēdējā apkope
        const i = await db.prepare('SELECT * FROM ml_iek WHERE id = ?').bind(str(b.id, 20)).first(); if (!i) throw new Error('Iekārta nav atrasta'); const ob = await own(i.anorm);
        const d = isD(b.datums) || today(); if (d > today()) throw new Error('Apkopes datums nevar būt nākotnē');
        await db.batch([db.prepare('INSERT INTO ml_apk (id, iek, datums, kas, piezime, dok, laiks) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(uid(), i.id, d, str(b.kas, 100) || me.name, str(b.piezime, 500), str(b.dok, 300), nowStr()),
          db.prepare('UPDATE ml_iek SET pedeja = ?, nakama = \'\', atg = \'\' WHERE id = ? AND (pedeja = \'\' OR pedeja < ?)').bind(d, i.id, d)]);   // I7: pēc pārbaudes nākamā = pēdējā + intervāls
        await audit(db, me.name, 'Mājas lieta', ob.adrese, ['Apkope «' + i.nosaukums + '»', i.pedeja, d + (b.piezime ? ' · ' + str(b.piezime, 80) : '')]);
        return out({ ok: true });
      }
      if (a === 'skAdd') {   // skaitītāja rādījums (+ bilde)
        const ob = await own(k), veids = SK_VEIDI.indexOf(b.veids) !== -1 ? b.veids : '', d = isD(b.datums) || today(), r = +String(b.radijums).replace(',', '.');
        if (!veids) throw new Error('Izvēlieties skaitītāja veidu'); if (!isFinite(r) || r < 0) throw new Error('Ierakstiet rādījumu');
        const nr = str(b.nr, 40), prev = await db.prepare('SELECT radijums, datums FROM ml_skait WHERE anorm = ? AND veids = ? AND nr = ? AND datums < ? ORDER BY datums DESC LIMIT 1').bind(ob.anorm, veids, nr, d).first();
        if (prev && r < prev.radijums && !b.force) throw new Error('Rādījums mazāks nekā ' + prev.datums + ' (' + prev.radijums + ') — pārbaudiet');
        const photos = (b.photos || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 1);
        const ids = photos.length && X && X.savePhotos ? await X.savePhotos({ datums: d, adrese: 'Skaitītājs · ' + ob.adrese }, photos) : [];
        await db.prepare('INSERT INTO ml_skait (id, anorm, veids, nr, datums, radijums, foto, kas, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(uid(), ob.anorm, veids, nr, d, r, ids.join(','), me.name, nowStr()).run();
        await audit(db, me.name, 'Mājas lieta', ob.adrese, ['Skaitītājs ' + veids + (nr ? ' ' + nr : '') + ' · ' + d, prev ? String(prev.radijums) : '', String(r)]);
        return out({ ok: true });
      }
      throw new Error('Nezināma darbība');
    }
    /* ---------- C7 kontakti un saziņas žurnāls; E8 mājas lapa iedzīvotājiem — ml admin visur, vadītājs savos objektos ---------- */
    if (/^(contact|comm|maja)/.test(a)) {
      need('vaditajs');
      const ob = k && await db.prepare('SELECT anorm, adrese, vaditajs FROM objects WHERE anorm = ?').bind(k).first();
      const own = async (an) => { const x = await db.prepare('SELECT vaditajs FROM objects WHERE anorm = ?').bind(an).first(); if ((ROLE_W[role] || 0) < 3 && !(x && mineObj(x.vaditajs, me.name))) throw new Error('Mainīt var savos objektos — šis ir cita vadītāja'); };
      if (a === 'contactSave') {
        if (!ob) throw new Error('Objekts nav atrasts'); await own(ob.anorm);
        const c = b.c || {}, v = { vards: str(c.vards, 80), loma: str(c.loma, 60), tel: str(c.tel, 30).replace(/[^\d+ ]/g, ''), epasts: str(c.epasts, 120), piezime: str(c.piezime, 300) };
        if (!v.vards) throw new Error('Ierakstiet vārdu'); if (v.epasts && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.epasts)) throw new Error('Nepareizs e-pasts');
        const id = /^[a-z0-9]{10}$/.test(String(c.id || '')) ? c.id : '';
        const old = id ? await db.prepare('SELECT * FROM ml_contact WHERE id = ? AND anorm = ?').bind(id, ob.anorm).first() : null;
        if (old) await db.prepare('UPDATE ml_contact SET vards = ?, loma = ?, tel = ?, epasts = ?, piezime = ?, kas = ?, laiks = ? WHERE id = ?').bind(v.vards, v.loma, v.tel, v.epasts, v.piezime, me.name, nowStr(), id).run();
        else await db.prepare('INSERT INTO ml_contact (id, anorm, vards, loma, tel, epasts, piezime, kas, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(uid(), ob.anorm, v.vards, v.loma, v.tel, v.epasts, v.piezime, me.name, nowStr()).run();
        await audit(db, me.name, 'Mājas lieta', ob.adrese, old ? ['vards', 'loma', 'tel', 'epasts', 'piezime'].filter(f => old[f] !== v[f]).map(f => ['Kontakts ' + f, old[f], v[f]]) : ['Kontakts', '', v.vards + (v.loma ? ' (' + v.loma + ')' : '')]);
        return out({ ok: true, contacts: await all(db, 'SELECT id, vards, loma, tel, epasts, piezime, kas, laiks FROM ml_contact WHERE anorm = ? AND dzests = 0 ORDER BY laiks', ob.anorm) });
      }
      if (a === 'contactDel') {
        const c = await db.prepare('SELECT * FROM ml_contact WHERE id = ? AND dzests = 0').bind(str(b.id, 20)).first(); if (!c) throw new Error('Kontakts nav atrasts'); await own(c.anorm);
        await db.prepare('UPDATE ml_contact SET dzests = 1 WHERE id = ?').bind(c.id).run();
        await audit(db, me.name, 'Mājas lieta', c.anorm, ['Kontakts', c.vards, 'noņemts']);
        return out({ ok: true, contacts: await all(db, 'SELECT id, vards, loma, tel, epasts, piezime, kas, laiks FROM ml_contact WHERE anorm = ? AND dzests = 0 ORDER BY laiks', c.anorm) });
      }
      if (a === 'commAdd') {
        if (!ob) throw new Error('Objekts nav atrasts'); await own(ob.anorm);
        const tx = str(b.teksts, 2000), d = /^\d{4}-\d{2}-\d{2}$/.test(String(b.datums || '')) ? b.datums : today();
        if (tx.length < 2) throw new Error('Ierakstiet, par ko bija saziņa');
        await db.prepare('INSERT INTO ml_comm (id, anorm, datums, kas, ar, teksts, laiks) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(uid(), ob.anorm, d, me.name, str(b.ar, 80), tx, nowStr()).run();
        await audit(db, me.name, 'Mājas lieta', ob.adrese, ['Saziņa ' + d, '', tx.slice(0, 120)]);
        return out({ ok: true, comm: await all(db, 'SELECT id, datums, kas, ar, teksts, laiks FROM ml_comm WHERE anorm = ? AND dzests = 0 ORDER BY datums DESC, laiks DESC LIMIT 200', ob.anorm) });
      }
      if (/^maja/.test(a)) {   // E8: atslēga / QR un brīdinājumi — tā pati loģika kā portāla administrēšanā (maja.js)
        let an = k; if (a === 'majaNoticeDel') { const n = await db.prepare('SELECT anorm FROM ml_notice WHERE id = ?').bind(str(b.id, 20)).first(); if (!n) throw new Error('Nav atrasts'); an = n.anorm; }
        if (!an) throw new Error('Izvēlieties objektu'); await own(an);
        if (['majaLink', 'majaNotices', 'majaNoticeSave', 'majaNoticeDel'].indexOf(a) === -1) throw new Error('Nezināma darbība');
        return out(Object.assign({ ok: true }, await majaAdmin(env, a, Object.assign({}, b, { anorm: an }), me.name)));
      }
      throw new Error('Nezināma darbība');
    }
    /* ---------- Objekti ---------- */
    const adm = async (act, body) => { if (!X || !X.adm) throw new Error('Nav pieejams'); const r = await X.adm(act, body, me); if (r && r.ok === false) throw new Error(r.error || 'Kļūda'); return r || {}; };
    const objList = async () => (await master(db)).objects;
    const saveList = async (list) => { await adm('saveObjects', { objects: list }); return out({ ok: true, objects: await objList() }); };
    if (a === 'objInfo') {   // objekta kartīte; algas un darbinieki (personas dati) — adminam visur, darbu vadītājam tikai savos objektos
      const orow = (await db.prepare('SELECT adrese, vaditajs FROM objects WHERE anorm = ?').bind(k).first().catch(() => null)) || {};
      const ad = b.adrese || orow.adrese;
      if (!ad) throw new Error('Objekts nav atrasts');
      const d = await objinfo.info(db, ad);
      const inh = (await dlInherit(db).catch(() => ({})))[k]; if (inh) d.dl.apv = { kods: inh.kods, adrese: inh.adrese, anorm: inh.anorm };
      const W = ROLE_W[role] || 0, own = W >= 2 && mineObj(orow.vaditajs, me.name);   // tā pati «mans objekts» loģika kā action obj (ed)
      d.algasRedz = W >= 3 || own;
      if (!d.algasRedz) { d.algas = []; d.personals = []; d.dl = { kods: (ROLE_W[role] || 0) >= 2 ? d.dl.kods : '', vajag_uzk: d.dl.vajag_uzk, vajag_set: d.dl.vajag_set, darbinieki: [] }; }
      return out(Object.assign({ ok: true }, d));
    }
    if (a === 'objMeta') {
      need('admin');
      const m = await master(db), P = await people(db);
      const mgrs = [...new Set(P.filter(p => p.active && (p.perms.portal === 'admin' || Object.keys(p.perms).some(x => x !== 'portal' && (p.perms[x] === 'vaditajs' || p.perms[x] === 'admin')))).map(p => p.name))].sort((x, y) => x.localeCompare(y, 'lv'));
      const parv = m.companies.filter(c => c.active !== false && c.kinds.includes('darba_devejs')).map(c => c.name);
      return out({ ok: true, objects: m.objects, mgrs, parv, amati: (m.lists && m.lists.amati) || [], svc: await objinfo.svcMap(db), names: Object.fromEntries(Object.keys(objinfo.SVC).map(x => [x, objinfo.SVC[x][2]])) });
    }
    if (a === 'objSave') {   // { old: anorm vai '' (jauns), obj: { adrese, vaditajs, grupa, piekluve } }
      need('admin');
      const o = b.obj || {}, n = { adrese: str(o.adrese, 200), vaditajs: str(o.vaditajs, 80), grupa: str(o.grupa, 80) || 'SH objekti', piekluve: str(o.piekluve, 2000) };
      n.adrese = cleanAddr(n.adrese);
      if (!n.adrese) throw new Error('Ierakstiet adresi');
      const list = await objList(), i = b.old ? list.findIndex(x => anorm(x.adrese) === b.old) : -1;
      if (b.old && i < 0) throw new Error('Objekts nav atrasts — atjaunojiet lapu');
      if (list.some((x, j) => j !== i && anorm(x.adrese) === anorm(n.adrese))) throw new Error('Šāda adrese jau ir');
      if (i >= 0 && anorm(list[i].adrese) !== anorm(n.adrese)) {   // pārdēvēšana: visas saites (darbi, grafiki, kadastrs, dokumenti…) pāriet uz jauno adresi
        const rn = X && X.adm && X.adm.renameObject;
        if (!rn) throw new Error('Pārdēvēšana vēl nav pieejama');
        const old = list[i].adrese; await rn(old, n.adrese, me);
        await db.prepare("UPDATE obj_info SET lat = NULL, lng = NULL, geo_src = '' WHERE anorm = ? AND geo_src != 'roka'").bind(anorm(n.adrese)).run().catch(() => 0);   // jauna adrese → jāatrod no jauna
        await log(db, me.name + ' · objekts pārdēvēts · ' + old + ' → ' + n.adrese);
        const l2 = await objList(), j = l2.findIndex(x => anorm(x.adrese) === anorm(n.adrese));
        if (j >= 0) { l2[j] = Object.assign({}, l2[j], n); return await saveList(l2); }
        return out({ ok: true, objects: l2 });
      }
      if (i >= 0) list[i] = n; else list.unshift(n);
      await log(db, me.name + ' · objekts ' + (i >= 0 ? 'labots' : 'pievienots') + ' · ' + n.adrese);
      return await saveList(list);
    }
    if (a === 'objDel') {
      need('admin');
      const list = await objList(), i = list.findIndex(x => anorm(x.adrese) === k); if (i < 0) throw new Error('Objekts nav atrasts');
      const [g] = list.splice(i, 1); await log(db, me.name + ' · objekts izņemts no saraksta · ' + g.adrese);
      const res = await saveList(list); await objinfo.orphanSweep(db).catch(() => 0);   // uzreiz pazūd no visām lietotnēm
      return res;
    }
    if (a === 'objMgrBulk') {   // darbu vadītājs vairākiem objektiem
      need('admin');
      const set = new Set((b.list || []).map(anorm)), v = str(b.vaditajs, 80);
      return await saveList((await objList()).map(o => set.has(anorm(o.adrese)) ? Object.assign({}, o, { vaditajs: v }) : o));
    }
    if (a === 'partsSave') {   // { anorm, parts: [adreses] | 'auto' } — [] = nav apvienots
      need('admin'); if (!k) throw new Error('Nav objekta');
      const v = b.parts === 'auto' ? 'auto' : JSON.stringify((Array.isArray(b.parts) ? b.parts : []).map(x => str(x, 200)).filter(Boolean).slice(0, 30));
      await db.prepare('INSERT INTO ml_parts (anorm, parts, kas, laiks) VALUES (?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET parts = excluded.parts, kas = excluded.kas, laiks = excluded.laiks').bind(k, v, me.name, nowStr()).run();
      await log(db, me.name + ' · sastāvdaļas · ' + k + ' → ' + v.slice(0, 200));
      await dlSync(db, k).catch(() => 0);
      return out({ ok: true });
    }
    if (a === 'geoSave') {   // { anorm, lat, lng } — admins pārvilka punktu kartē
      need('admin'); if (!k) throw new Error('Nav objekta');
      const la = +b.lat, ln = +b.lng; if (!(la > 55 && la < 58.2 && ln > 20.8 && ln < 28.3)) throw new Error('Punkts nav Latvijā');
      if (!await db.prepare('SELECT 1 FROM objects WHERE anorm = ?').bind(k).first()) throw new Error('Objekts nav atrasts');
      const ll = [Math.round(la * 1e6) / 1e6, Math.round(ln * 1e6) / 1e6]; await geoSet(db, k, ll, 'roka');
      await log(db, me.name + ' · punkts kartē · ' + k + ' → ' + ll.join(', '));
      return out({ ok: true, lat: ll[0], lng: ll[1], geo_src: 'roka' });
    }
    if (a === 'geoAuto') {   // { anorm } — atcelt roku un atrast no jauna pēc adreses / māju centra
      need('admin'); if (!k) throw new Error('Nav objekta');
      await db.prepare("UPDATE obj_info SET lat = NULL, lng = NULL, geo_src = '' WHERE anorm = ?").bind(k).run();
      await log(db, me.name + ' · punkts kartē automātiski · ' + k);
      const o = await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first(); if (!o) throw new Error('Objekts nav atrasts');
      if (partsOf(await all(db, 'SELECT anorm, adrese FROM objects'), await manualParts(db))[k]) await geoFill(db, 1).catch(() => 0);   // apvienotais — māju centrs
      else await geoSet(db, k, await nominatim(o.adrese).catch(() => { throw new Error('Karšu serviss neatbild — mēģiniet vēlāk'); }), 'osm');
      const g = await db.prepare('SELECT lat, lng, geo_src FROM obj_info WHERE anorm = ?').bind(k).first();
      return out({ ok: true, lat: g ? g.lat : null, lng: g ? g.lng : null, geo_src: g ? g.geo_src : '' });
    }
    if (a === 'geoFill') { need('admin'); return out(Object.assign({ ok: true }, await geoFill(db, 12))); }
    if (a === 'objInfoSave') {   // sastāvdaļai savs Darba laika kods nav — tā manto apvienotā objekta kodu
      need('admin');
      const inh = (await dlInherit(db))[k]; if (inh && b.dl) b.dl.kods = '';
      const r = await adm(a, b); await dlSync(db, k);
      if (inh && r.dl) r.dl.apv = { kods: inh.kods, adrese: inh.adrese, anorm: inh.anorm };
      return out(Object.assign({ ok: true }, r));
    }
    if (a === 'objSvcBulk' || a === 'objParvBulk') { need('admin'); return out(Object.assign({ ok: true }, await adm(a, b))); }

    if (a === 'kadParse') { need('vaditajs'); return out(Object.assign({ ok: true }, await kadParse(env, db, b))); }
    if (a === 'kadSave') {
      need('vaditajs'); if (!k) throw new Error('Izvēlieties objektu');
      const o = await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first(); if (!o) throw new Error('Objekts nav atrasts');
      const dati = noI(b.dati && typeof b.dati === 'object' ? b.dati : {});
      if ((ROLE_W[role] || 0) < 3) {   // «autostāvvieta» atzīmi (park) drīkst mainīt tikai admins — vadītājam paliek iepriekšējās atzīmes
        const prev = await db.prepare('SELECT dati FROM ml_kad WHERE anorm = ?').bind(k).first(); let pd = {}; try { pd = JSON.parse((prev && prev.dati) || '{}'); } catch (e) {}
        const pm = {}; (pd.grupas || []).forEach(g => { if (g && g.apz && typeof g.park === 'boolean') pm[g.apz] = g.park; });
        (Array.isArray(dati.grupas) ? dati.grupas : []).forEach(g => { delete g.park; if (g && g.apz in pm) g.park = pm[g.apz]; });
      }
      const js = JSON.stringify(dati); if (js.length > MAX_KAD) throw new Error('Par daudz datu');
      await db.prepare('INSERT INTO ml_kad (anorm, kad_nr, dati, raw, avots, atjaunots, kas) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET kad_nr = excluded.kad_nr, dati = excluded.dati, raw = excluded.raw, avots = excluded.avots, atjaunots = excluded.atjaunots, kas = excluded.kas')
        .bind(k, str(dati.kadastra_nr, 40), js, '', httpsOnly(b.url), nowStr(), me.name).run();
      await log(db, me.name + ' · kadastra dati · ' + o.adrese);
      const st = await applyParking(db, k, o.adrese, dati);
      const ipNew = await fillIp(db, k, dati);
      return out({ ok: true, stav: st.state === 'added' || st.state === 'in' ? Math.round(st.m2) : 0, stavState: st.state, ip: ipNew });
    }
    if (a === 'vzdRun') { need('admin'); const s = await vzd.start(env, me.name); await log(db, me.name + ' · VZD kadastra datu atjaunošana'); return out({ ok: true, vzdInfo: s }); }
    if (a === 'vzdStatus') { const s = await vzd.status(env); return out({ ok: true, vzdInfo: { datums: s.datums || '', finished: s.finished || '', st: s.st || '', step: s.step || 0, of: s.of || 0, obj: s.obj || 0, kand: s.kand || 0, off: !vzd.enabled(env), err: (ROLE_W[role] || 0) >= 3 ? s.err || '' : '' } }); }
    if (a === 'vzdCand') {   // { anorm, part, bnr, ok } — atrastais kadastra apzīmējums: apstiprināt / nē
      need('vaditajs'); if (!k) throw new Error('Nav objekta');
      const bnr = str(b.bnr, 20); if (!/^\d{14}$/.test(bnr)) throw new Error('Nederīgs kadastra apzīmējums');
      return out(Object.assign({ ok: true }, await vzd.candSet(env, k, str(b.part, 200), bnr, !!b.ok, me.name)));
    }
    if (a === 'kadPark') {   // { anorm, i, park } — tikai atzīme; kadastra «atjaunots/kas» nemainās
      need('admin'); if (!k) throw new Error('Nav objekta');
      const r = await db.prepare('SELECT dati FROM ml_kad WHERE anorm = ?').bind(k).first(); if (!r) throw new Error('Kadastra datu nav');
      const o = await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first(); if (!o) throw new Error('Objekts nav atrasts');
      let d = {}; try { d = JSON.parse(r.dati || '{}'); } catch (e) {}
      const g = (Array.isArray(d.grupas) ? d.grupas : [])[parseInt(b.i, 10)]; if (!g) throw new Error('Telpu grupa nav atrasta — atjaunojiet lapu');
      if (b.apz && g.apz !== b.apz) throw new Error('Kadastra dati mainījušies — atjaunojiet lapu');
      g.park = !!b.park; noI(d);
      await db.prepare('UPDATE ml_kad SET dati = ? WHERE anorm = ?').bind(JSON.stringify(d), k).run();
      await log(db, me.name + ' · ' + (g.park ? 'autostāvvieta' : 'nav autostāvvieta') + ' · ' + o.adrese + ' · ' + (g.nosaukums || g.apz));
      const st = await applyParking(db, k, o.adrese, d);
      return out({ ok: true, park: g.park, stav: Math.round(st.m2), stavState: st.state });
    }
    if (a === 'docUpload') {
      need('vaditajs'); if (!k) throw new Error('Izvēlieties objektu');
      if (!await db.prepare('SELECT 1 FROM objects WHERE anorm = ?').bind(k).first()) throw new Error('Objekts nav atrasts');
      const f = await docPut(env, b), id = f.key, tips = DOC_KINDS.indexOf(b.tips) !== -1 ? b.tips : 'Cits';
      await db.prepare('INSERT INTO ml_doc (id, anorm, nosaukums, tips, r2, izmers, pievienoja, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, k, str(b.name, 150) || 'Dokuments', tips, f.key, f.size, me.name, nowStr()).run();
      await log(db, me.name + ' · dokuments · ' + str(b.name, 80));
      return out({ ok: true, id });
    }
    if (a === 'docList') return out({ ok: true, docs: await all(db, 'SELECT id, nosaukums, tips, izmers, pievienoja, laiks FROM ml_doc WHERE anorm = ? AND dzests = 0 ORDER BY laiks DESC', k) });
    if (a === 'docGet') {   // fails tikai ar PIN (dokumenti nav publiski)
      const d = await db.prepare('SELECT r2, nosaukums FROM ml_doc WHERE id = ? AND dzests = 0').bind(str(b.id, 60)).first(); if (!d || !env.FOTO) throw new Error('Dokuments nav atrasts');
      const o = await env.FOTO.get(d.r2); if (!o) throw new Error('Dokuments nav atrasts');
      return new Response(o.body, { headers: Object.assign({ 'Content-Type': (o.httpMetadata && o.httpMetadata.contentType) || 'application/octet-stream', 'Cache-Control': 'private, no-store',
        'Content-Disposition': 'inline; filename*=UTF-8\'\'' + encodeURIComponent(d.nosaukums) }, CORS) });
    }
    if (a === 'docDel') {   // tikai paslēpj — fails R2 paliek (datus nedzēšam)
      need('vaditajs'); const id = str(b.id, 60);
      const d = await db.prepare('SELECT nosaukums FROM ml_doc WHERE id = ?').bind(id).first(); if (!d) throw new Error('Dokuments nav atrasts');
      await db.prepare('UPDATE ml_doc SET dzests = 1 WHERE id = ?').bind(id).run();
      await log(db, me.name + ' · noņemts dokuments · ' + d.nosaukums);
      return out({ ok: true });
    }
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) { return out({ ok: false, error: String((e && e.message) || e) }); }
}
