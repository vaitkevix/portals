/* SH | Pazemes stāvvietu mazgāšana — grafiks pēc intervāla (slodze, sezona, iedzīvotāju paziņošana iepriekš), izpilde ar bildi. © VAITKEVIX
 * Maršruts POST /stav  { pin, action, … }.  Lomas portālā: perms.stav = admin | vaditajs | izpilditajs; portāla admins = admin, citi = skatitajs.
 * Objekti un grupas — no portāla (objects, groups); savas tabulas stav_obj, stav_visit, stav_log. Laikapstākļi — kopīgi (kv wx, sk. wx.js). */
import * as objinfo from './objinfo.js';
import { kadMap } from './kadstats.js';
import { claimsOf, claimApi } from './pretenzijas.js';
import { audit } from './audit.js';
import { notifyStav } from './parvmail.js';
import { chkList, chkSave, chkTake, chkOf } from './checklist.js';
import { threadCounts, threadApi } from './thread.js';
import { personByPin, companyBy } from './portal.js';
import { assertOpen } from './util.js';
import { groupsOf } from './master.js';
import { lvHolidays } from './personals.js';
import { notify, managers, personNames } from './webpush.js';
import { today, addDays, dow, nowStr, uid, anorm, lvD, kv, kvSet, geoQuery, CORS, out } from './util.js';

export const KEY = 'stav', NAME = 'Pazemes stāvvietu mazgāšana', KIND = 'stav_mazg';
const WEATHER = [], MAX_INT = 400;
export const DEF_CFG = {"interval": 365, "maxQty": 6000, "season": ["01-01", "12-31"], "workdays": [1, 2, 3, 4, 5], "rainMm": 99, "wetDays": 0, "frostC": -50, "noticeDays": 5, "photoReq": true, "veidi": ["Grīda nomazgāta", "Notekas iztīrītas", "Sienas / kolonnas", "Atkritumi savākti"], "photoBefore": true, "repeatDays": 7, "laiksNo": "08:00", "laiksLidz": "16:00", "geoKm": 3, "geoDays": 10, "zina": "Cienījamie iedzīvotāji! {datums} no {no} līdz {lidz} notiks pazemes stāvvietas mazgāšana. Lūdzam līdz {no} izbraukt ar automašīnām no stāvvietas. Paldies par sapratni! SIA SELECTUM HOME"};

/* ---------- Stāvvietu specifika ---------- */
export const NOTEKAS = ['Kārtībā', 'Aizsērējušas', 'Ūdens uz grīdas'];
const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const hm = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : '';
function cleanReq(d) { d = d || {}; return { limeni: int(d.limeni, 0, 10) }; }
/* Pazemes stāvvietas vietas un m² no Mājas lietas kadastra (kopīgā kadstats.js parkUnder — tā pati, kas Mājas lietā): tukšu vietu skaitu aizpilda, citādi lietotne rāda «Kadastrā: …» → { anorm: { m2, n } } */
async function kadFill(db, objects) {
  const M = await kadMap(db, objects.map(o => o.anorm)), out = {}, st = [];
  objects.forEach(o => { const K = M[o.anorm]; if (!K || !(K.parkM2 || K.parkN)) return; out[o.anorm] = { m2: K.parkM2 || 0, n: K.parkN || 0 };
    let d = {}; try { d = JSON.parse(o.dati || '{}') || {}; } catch (e) { return; }
    if (!+d.vietas && K.parkN) { d.vietas = K.parkN; o.dati = JSON.stringify(d); st.push(db.prepare('UPDATE stav_obj SET dati = ? WHERE anorm = ?').bind(o.dati, o.anorm)); } });
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
  return out;
}
function cleanObj(d) { d = d || {}; return { reizes: int(d.reizes, 0, 52), limeni: int(d.limeni, 1, 10) || 1, vieta: str(d.vieta, 120), vietas: int(d.vietas, 0, 5000), iebrauc: str(d.iebrauc, 120) }; }   // vietas — stāvvietu skaits, iebrauc — kur iebraukt
/* Neizbraukušo auto numuri (jaunā forma): [{ nr, vieta }] — vieta, ja zināma */
const cleanNums = (L) => (Array.isArray(L) ? L : []).map(x => ({ nr: String((x && x.nr) || '').toUpperCase().replace(/[^0-9A-ZĀČĒĢĪĶĻŅŠŪŽ -]/g, '').trim().slice(0, 12), vieta: str(x && x.vieta, 40) })).filter(x => x.nr).slice(0, 40);
function cleanDone(d) { d = d || {}; const o = { limeni: (Array.isArray(d.limeni) ? d.limeni : []).map(Number).filter(x => x >= 1 && x <= 10).slice(0, 10), auto: str(d.auto, 300), vietas: str(d.vietas, 300), dalejs: !!d.dalejs && !!str(d.vietas, 300), notekas: NOTEKAS.indexOf(d.notekas) !== -1 ? d.notekas : '' };
  if (Array.isArray(d.numuri)) { o.numuri = cleanNums(d.numuri); if (!o.auto) o.auto = o.numuri.map(x => x.nr).join(', ').slice(0, 300); }   // vecās atskaites lasa «auto»
  return o; }

async function cfgOf(db) { return Object.assign({}, DEF_CFG, (await kv(db, 'stav:cfg')) || {}); }
const push = (X, env, p) => { const run = (async () => { try { await p(); } catch (e) { console.error('push', e); } })(); if (X && X.bg) X.bg(run); else return run; };
const log = (db, t) => db.prepare('INSERT INTO stav_log (laiks, teksts) VALUES (?, ?)').bind(nowStr(), String(t).slice(0, 300));

const hol = (d) => lvHolidays(+d.slice(0, 4)).has(d);   // Latvijas svētku dienas — nemazgā
/* Diena nederīga laikapstākļu dēļ. wx: { datums: { r: mm, s: cm sniega, t: min °C } } */
function badWx(C, wx, d) {
  for (let i = 0; i <= (C.wetDays || 0); i++) { const x = wx[addDays(d, -i)] || {}; if (WEATHER.indexOf('rain') !== -1 && (x.r || 0) >= C.rainMm) return 'lietus'; }
  const x = wx[d] || {};
  if (WEATHER.indexOf('frost') !== -1 && x.t != null && x.t < C.frostC) return 'sals';
  return '';
}
export function nextDay(from, cfg, wx) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  let d = from; for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (C.workdays.indexOf(dow(d)) !== -1 && !hol(d) && !badWx(C, wx, d)) return d;
  return from;
}

/* Attālums km (taisnē) */
export const km = (p, q) => { const r = Math.PI / 180, a = Math.sin((q[0] - p[0]) * r / 2) ** 2 + Math.cos(p[0] * r) * Math.cos(q[0] * r) * Math.sin((q[1] - p[1]) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(a)); };
/* ---------- Grafika aprēķins (tīra funkcija) ----------
 * objs: [{anorm, adrese, qty, intervals, brigade}], visits: [{id, anorm, datums, statuss, prio}] → { moves, adds } */
export function plan(objs, visits, cfg, wx, t) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  const inSeason = (d) => { const md = d.slice(5); return C.season[0] <= C.season[1] ? md >= C.season[0] && md <= C.season[1] : md >= C.season[0] || md <= C.season[1]; };
  const okDay = (d) => C.workdays.indexOf(dow(d)) !== -1 && !hol(d) && !badWx(C, wx, d);
  const qOf = {}; objs.forEach(o => qOf[o.anorm] = +o.qty || 0);
  const pos = {}, brOf = {}; objs.forEach(o => { if (+o.lat && +o.lng) pos[o.anorm] = [+o.lat, +o.lng]; brOf[o.anorm] = o.brigade || ''; });
  const load = {}, onDay = {};   // onDay[d] = [anorm…] — maršruti: tuvas stāvvietas vienā dienā
  const addLoad = (d, a) => { load[d] = (load[d] || 0) + (qOf[a] || 0); (onDay[d] = onDay[d] || []).push(a); };
  const subLoad = (d, a) => { load[d] = (load[d] || 0) - (qOf[a] || 0); const L = onDay[d] || [], i = L.indexOf(a); if (i !== -1) L.splice(i, 1); };
  const firstDay = (from, need) => { let d = from; for (let i = 0; i < 90; i++, d = addDays(d, 1)) if (okDay(d) && (load[d] || 0) + need <= C.maxQty) return d;
    d = from; for (let i = 0; i < 90; i++, d = addDays(d, 1)) if (okDay(d)) return d; return from; };
  /* Maršruti: no termiņa līdz +geoDays izvēlas dienu, kurā tās pašas brigādes stāvvieta ir tuvāk par geoKm (katra vēlāka diena = +0,3 km sods) */
  const geoDay = (from, need, a) => {
    const p = pos[a], K = +C.geoKm || 0, W = Math.round(+C.geoDays || 0); if (!p || !K || !W) return firstDay(from, need);
    let best = null, bs = 1e9, d = from, k = 0;
    for (let i = 0; i < 120 && k <= W; i++, d = addDays(d, 1)) { if (!okDay(d) || (load[d] || 0) + need > C.maxQty) continue;
      let m = K, far = 0; (onDay[d] || []).forEach(b => { const q = pos[b]; if (!q || (brOf[b] || '') !== (brOf[a] || '')) return; const x = km(p, q); if (x < m) m = x; else far = 2; });
      if (m >= K) m = K + far;   // diena ar tālām stāvvietām — sliktāka par tukšu dienu (jauns rajons)
      const sc = m + 0.3 * k; if (sc < bs) { bs = sc; best = d; } k++; }
    return best || firstDay(from, need);
  };
  const moves = [], adds = [];
  const plans = visits.filter(v => v.statuss === 'plan');
  plans.filter(v => v.datums >= t).forEach(v => addLoad(v.datums, v.anorm));   // jau plānotie — slodze pirms pārcelšanas
  plans.filter(v => v.datums < t && v.avots !== 'darbs').sort((a, b) => a.datums.localeCompare(b.datums)).forEach(v => {
    const d = firstDay(t, qOf[v.anorm] || 0); moves.push({ id: v.id, datums: d, why: 'nepaspēts ' + lvD(v.datums) }); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  plans.filter(v => v.datums >= t && v.avots !== 'darbs' && (hol(v.datums) || (v.datums <= addDays(t, 3) && C.workdays.indexOf(dow(v.datums)) !== -1 && badWx(C, wx, v.datums)))).forEach(v => {
    const why = hol(v.datums) ? 'svētki' : badWx(C, wx, v.datums), d = firstDay(addDays(v.datums, 1), qOf[v.anorm] || 0); moves.push({ id: v.id, datums: d, why: why + ' ' + lvD(v.datums) }); subLoad(v.datums, v.anorm); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  const sched = visits.filter(v => v.avots !== 'pieteikums');   // vienreizēji pieteikumi intervālu neietekmē
  /* Biežums pēc līguma: N reizes gadā → sadala pa sezonu, gadā ne vairāk par N */
  const seasonLen = (() => { const a = Date.parse('2001-' + C.season[0] + 'T12:00:00Z'), b = Date.parse('2001-' + C.season[1] + 'T12:00:00Z'); let n = Math.round((b - a) / 864e5) + 1; if (n <= 0) n += 365; return n; })();
  const reizesOf = (o) => { try { return Math.max(0, Math.min(52, Math.round(+JSON.parse(o.dati || '{}').reizes || 0))); } catch (e) { return 0; } };
  const perYear = {}; sched.forEach(v => { const k = v.anorm + '|' + v.datums.slice(0, 4); perYear[k] = (perYear[k] || 0) + 1; });
  const lastDone = {}; sched.filter(v => v.statuss === 'done').forEach(v => { if (!lastDone[v.anorm] || v.datums > lastDone[v.anorm]) lastDone[v.anorm] = v.datums; });
  const hasPlan = new Set(sched.filter(v => (v.statuss === 'plan' && (v.datums >= t || v.avots === 'darbs')) || v.statuss === 'gaida').map(v => v.anorm));   // «gaida» — nosūtīts izpildītājam, gaida datumu
  const earliest = addDays(t, C.noticeDays || 0);
  objs.filter(o => (+o.qty > 0) && !hasPlan.has(o.anorm))
    .map(o => { const n = reizesOf(o), iv = n ? Math.max(1, Math.floor(seasonLen / n)) : (+o.intervals || C.interval); return { o, n, due: lastDone[o.anorm] ? addDays(lastDone[o.anorm], iv) : t }; })
    .sort((a, b) => a.due.localeCompare(b.due))
    .forEach(({ o, n, due }) => {
      let from = due < earliest ? earliest : due;
      if (!inSeason(from)) { const y = +from.slice(0, 4), s = y + '-' + C.season[0]; from = from < s ? s : (y + 1) + '-' + C.season[0]; }
      if (n && (perYear[o.anorm + '|' + from.slice(0, 4)] || 0) >= n) from = (+from.slice(0, 4) + 1) + '-' + C.season[0];   // šī gada reizes izsmeltas
      if (from > addDays(t, 400)) return;
      const d = geoDay(from, +o.qty, o.anorm); adds.push({ anorm: o.anorm, adrese: o.adrese, datums: d, brigade: o.brigade || '' }); addLoad(d, o.anorm);
      perYear[o.anorm + '|' + d.slice(0, 4)] = (perYear[o.anorm + '|' + d.slice(0, 4)] || 0) + 1;
    });
  return { moves, adds };
}

export async function schedule(db) {
  const C = await cfgOf(db), t = today(), wx = (await kv(db, 'wx')) || {};
  const objs = (await db.prepare('SELECT s.anorm, o.adrese, s.qty, s.intervals, s.brigade, s.dati, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lat ELSE s.lat END lat, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lng ELSE s.lng END lng FROM stav_obj s JOIN objects o ON o.anorm = s.anorm LEFT JOIN obj_info i ON i.anorm = s.anorm WHERE s.aktivs = 1').all()).results || [];
  const visits = (await db.prepare("SELECT id, anorm, datums, statuss, prio, avots FROM stav_visit WHERE statuss IN ('plan', 'gaida') OR (statuss = 'done' AND datums >= ?)").bind(addDays(t, -800)).all()).results || [];
  const r = plan(objs, visits, C, wx, t), st = [];
  const adrOf = {}; objs.forEach(o => adrOf[o.anorm] = o.adrese); const vOf = {}; visits.forEach(v => vOf[v.id] = v);
  r.moves.forEach(m => { st.push(db.prepare("UPDATE stav_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, pazinots = '', seq = 0 WHERE id = ?").bind(m.datums, m.id));
    st.push(log(db, (adrOf[(vOf[m.id] || {}).anorm] || 'Adrese') + ' → ' + lvD(m.datums) + ' (' + m.why + ')')); });
  r.adds.forEach(a => st.push(db.prepare('INSERT INTO stav_visit (id, anorm, adrese, datums, brigade, izveidots) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), a.anorm, a.adrese, a.datums, a.brigade, nowStr())));
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
  return { moved: r.moves.length, added: r.adds.length };
}

/* «Sakārtot maršrutus»: esošos automātiskos izbraukumus, kas vēl nav paziņošanas logā un nav paziņoti, pārliek pa dienām tā,
 * lai tuvas stāvvietas būtu vienā dienā. Neko nedzēš — tikai maina datumu tiem pašiem ierakstiem. */
export async function regroup(db) {
  const C = await cfgOf(db), t = today(), wx = (await kv(db, 'wx')) || {}, lim = addDays(t, (C.noticeDays || 0) + 2), M = (await kv(db, 'stav:mailed')) || {};
  const objs = (await db.prepare('SELECT s.anorm, o.adrese, s.qty, s.intervals, s.brigade, s.dati, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lat ELSE s.lat END lat, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lng ELSE s.lng END lng FROM stav_obj s JOIN objects o ON o.anorm = s.anorm LEFT JOIN obj_info i ON i.anorm = s.anorm WHERE s.aktivs = 1').all()).results || [];
  const visits = (await db.prepare("SELECT id, anorm, datums, statuss, prio, avots, pazinots, sakums, iemesls FROM stav_visit WHERE statuss = 'plan' OR (statuss = 'done' AND datums >= ?)").bind(addDays(t, -800)).all()).results || [];
  const free = visits.filter(v => v.statuss === 'plan' && v.avots !== 'pieteikums' && v.avots !== 'darbs' && !v.iemesls && !v.pazinots && !v.sakums && v.datums > lim && M[v.id] !== v.datums);   // pārvaldniekam jau paziņots tieši šis datums — neaiztiek   // arī «pārceltie» grafika dēļ; ne tie, ko izpildītājs atzīmēja «nevar»
  const fid = new Set(free.map(v => v.id)), r = plan(objs, visits.filter(v => !fid.has(v.id)), C, wx, t), to = {};
  r.adds.forEach(a => { if (!to[a.anorm]) to[a.anorm] = a.datums; });
  const adrOf = {}; objs.forEach(o => adrOf[o.anorm] = o.adrese);
  const st = [], ch = free.filter(v => to[v.anorm] && to[v.anorm] !== v.datums);
  ch.forEach(v => st.push(db.prepare("UPDATE stav_visit SET datums = ?, seq = 0, prio = 0 WHERE id = ? AND statuss = 'plan'").bind(to[v.anorm], v.id)));
  if (ch.length) st.push(log(db, 'Maršruti sakārtoti: ' + ch.length + ' izbraukumi pārlikti pa rajoniem'));
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
  return { regrouped: ch.length, checked: free.length };
}

/* Koordinātas: no citām lietotnēm (tā pati adrese), tad Nominatim (≤ 1/s) */
export async function geocode(db, max) {
  for (const T of ['pl_obj', 'logi_obj', 'darz_obj', 'stav_obj', 'sniegs_obj'].filter(x => x !== 'stav_obj'))
    await db.prepare(`UPDATE stav_obj SET lat = (SELECT x.lat FROM ${T} x WHERE x.anorm = stav_obj.anorm AND x.lat IS NOT NULL), lng = (SELECT x.lng FROM ${T} x WHERE x.anorm = stav_obj.anorm AND x.lat IS NOT NULL) WHERE lat IS NULL AND EXISTS (SELECT 1 FROM ${T} x WHERE x.anorm = stav_obj.anorm AND x.lat IS NOT NULL)`).run().catch(() => 0);
  const L = (await db.prepare('SELECT s.anorm, o.adrese FROM stav_obj s JOIN objects o ON o.anorm = s.anorm WHERE s.aktivs = 1 AND s.lat IS NULL LIMIT ?').bind(max || 10).all()).results || [];
  let ok = 0, miss = 0;
  for (const o of L) {
    try {
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=lv&q=' + encodeURIComponent(geoQuery(o.adrese)), { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'SH-stav/1.0 (+https://vaitkevix.cloud/sh/)', 'Accept-Language': 'lv' } });
      const j = r.ok ? await r.json() : [];
      if (j && j[0]) { await db.prepare('UPDATE stav_obj SET lat = ?, lng = ? WHERE anorm = ?').bind(+j[0].lat, +j[0].lon, o.anorm).run(); ok++; }
      else { await db.prepare('UPDATE stav_obj SET lat = 0, lng = 0 WHERE anorm = ?').bind(o.anorm).run(); miss++; }
    } catch (e) { break; }
    await new Promise(res => setTimeout(res, 1100));
  }
  const left = (await db.prepare('SELECT COUNT(*) n FROM stav_obj WHERE aktivs = 1 AND lat IS NULL').first()).n;
  return { found: ok, notFound: miss, left };
}

/* Cron: reizi dienā no 05:00 — grafiks + koordinātas */
/* F-stav(1): pārvaldniekam e-pasts, kad mazgāšana nonāk paziņošanas logā (noticeDays) — vienreiz katram datumam (kv stav:mailed) */
async function mailPlanned(env) {
  const db = env.DB, C = await cfgOf(db), t = today(), M = (await kv(db, 'stav:mailed')) || {};
  const L = (await db.prepare("SELECT id, anorm, adrese, datums, laiks_no, laiks_lidz FROM stav_visit WHERE statuss = 'plan' AND datums >= ? AND datums <= ?").bind(t, addDays(t, (C.noticeDays || 0) + 1)).all()).results || [];
  const nw = L.filter(v => M[v.id] !== v.datums); if (!nw.length) return 0;
  await notifyStav(env, nw.map(v => ({ anorm: v.anorm, adrese: v.adrese, datums: v.datums, no: v.laiks_no || C.laiksNo, lidz: v.laiks_lidz || C.laiksLidz, bija: M[v.id] || '' })));
  nw.forEach(v => M[v.id] = v.datums); Object.keys(M).forEach(k => { if (M[k] < addDays(t, -30)) delete M[k]; });
  await db.batch([kvSet(db, 'stav:mailed', M)]); return nw.length;
}
export async function cron(env) {
  const db = env.DB, t = today(), h = +nowStr().slice(11, 13);
  if (h < 5 || (await kv(db, 'stav:ran')) === t) return;
  await schedule(db);
  await db.batch([kvSet(db, 'stav:ran', t)]);   // atzīme PĒC veiksmīga grafika — kļūdas gadījumā mēģina vēlreiz
  await geocode(db, 5).catch(() => 0);
  await mailPlanned(env).catch(e => console.error('stav mail', e));
  /* Atgādinājums vadītājiem: rīt jāpaziņo iedzīvotājiem */
  try { const C = await cfgOf(db), d = addDays(t, (C.noticeDays || 0) + 1);
    const L = (await db.prepare("SELECT adrese, datums FROM stav_visit WHERE statuss = 'plan' AND pazinots = '' AND datums <= ? AND datums >= ?").bind(d, t).all()).results || [];
    if (L.length) await notify(env, await managers(env, KEY), { title: 'Stāvvietas · jāpaziņo iedzīvotājiem', body: L.slice(0, 3).map(x => x.adrese + ' (' + lvD(x.datums) + ')').join(', ') + (L.length > 3 ? ' +' + (L.length - 3) : ''), url: '/sh/#stav' }); } catch (e) { console.error('stav notice', e); }
}

/* ---------- API ---------- */
const ROLE_W = { admin: 3, vaditajs: 2, izpilditajs: 1, skatitajs: 0 };
/* Bezsaistē atzīmēts: izpildes laiks no telefona (kad), ja ≤3 dienas vecs un nav nākotnē; citādi tagad */
const kadOf = (b) => { const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String((b && b.kad) || '')), t = today(); return m && m[1] <= t && m[1] >= addDays(t, -3) ? { d: m[1], t: m[2] } : { d: t, t: nowStr().slice(11) }; };
/* Viesim (pārvaldnieks bez ielogošanās) auto numurus nerāda */
const noPlates = (v) => { if (!v || !v.izpilde) return; try { const iz = JSON.parse(v.izpilde || '{}'); if (iz.numuri) iz.numuri = iz.numuri.map(x => ({ nr: '•••', vieta: x.vieta || '' })); if (iz.auto) iz.auto = ''; v.izpilde = JSON.stringify(iz); } catch (e) { v.izpilde = '{}'; } };
export async function api(request, env, X, fetchWx) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  let b = {}; try { b = await request.json(); } catch (e) { return out({ ok: false, error: 'Nederīgs pieprasījums' }, 400); }
  const db = env.DB;
  let me = await personByPin(db, b.pin);
  if (!me && b.pin) { const c = await companyBy(db, 'pass', b.pin); if (c && c.perms[KEY]) me = c; }
  const GUEST = !b.pin && ['boot', 'month', 'obj'].indexOf(b.action) !== -1;   // skatīšanās bez ielogošanās (pārvaldniekiem)
  if (GUEST) me = { name: 'Pārvaldnieks', perms: { [KEY]: 'skatitajs' } };   // darbu izpildītājs (SIA) ar pilnvaru
  const role = me && (me.company ? me.perms[KEY] : ((me.perms || {})[KEY] || ((me.perms || {}).portal === 'admin' ? 'admin' : 'skatitajs')));
  if (!me || !role) { await new Promise(r => setTimeout(r, 700)); return out({ ok: false, error: 'Nepareizs PIN vai nav piekļuves: ' + NAME, code: 'auth' }); }
  const need = (r) => { if ((ROLE_W[role] || 0) < ROLE_W[r]) throw new Error('Jums ir tikai skatīšanās tiesības'); };
  const a = b.action;
  try {
    if (a === 'boot') {
      const t = today(), from = b.from || addDays(t, -7), to = b.to || addDays(t, 21);
      const objects = (await db.prepare('SELECT o.anorm, o.adrese, CASE WHEN ' + objinfo.svcFilled.pazemes('s') + ' THEN 0 ELSE 1 END nf, o.vaditajs, o.grupa, o.piekluve, s.qty, s.intervals, s.aktivs, s.brigade, s.piezime, s.veidi, s.dati, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lat ELSE s.lat END lat, CASE WHEN i.lat IS NOT NULL AND i.lat != 0 THEN i.lng ELSE s.lng END lng FROM objects o JOIN stav_obj s ON s.anorm = o.anorm JOIN obj_info i ON i.anorm = o.anorm AND i.pazemes = 1 ORDER BY o.ord').all()).results || [];   // tikai objekti ar pazemes stāvvietu (Administrēšana → Objekti)
      if (ROLE_W[role] < 1) objects.forEach(o => { o.piekluve = ''; });
      let visits = (await db.prepare("SELECT * FROM stav_visit WHERE (datums >= ? AND datums <= ?) OR (avots IN ('pieteikums', 'darbs') AND statuss IN ('plan', 'gaida')) ORDER BY datums, steidzami DESC, prio DESC, adrese").bind(from, to).all()).results || [];
      if (me.company) visits = visits.filter(v => !v.brigade || v.brigade === me.name);   // SIA redz savus darbus
      if (GUEST) visits.forEach(noPlates);
      const last = (await db.prepare("SELECT anorm, MAX(datums) d FROM stav_visit WHERE statuss = 'done' GROUP BY anorm").all()).results || [];
      const logs = ROLE_W[role] < 2 ? [] : ((await db.prepare('SELECT laiks, teksts FROM stav_log ORDER BY id DESC LIMIT 30').all()).results || []);
      const crews = ((await db.prepare('SELECT name, kinds FROM companies WHERE active = 1').all()).results || []).filter(c => String(c.kinds).split(',').indexOf(KIND) !== -1).map(c => c.name);
      const chk = await chkList(db, KEY), threadN = await threadCounts(db, KEY, visits.map(v => v.id));
      const kad = await kadFill(db, objects).catch(e => { console.error('stav kad', e); return {}; });   // vietas un m² no Mājas lietas kadastra (tukšās vietas aizpilda)
      return out({ ok: true, checklist: chk, threadN, claims: await claimsOf(db, KEY, me), me: { name: me.name, role, company: !!me.company }, today: t, cfg: await cfgOf(db), wx: (await kv(db, 'wx')) || {}, objects, visits, calls: [], last, logs, crews, kad,
        groups: (await groupsOf(db).catch(() => [])).map(g => ({ name: g.name, adreses: g.adreses })) });
    }
    if (a === 'month') {
      const ym = String(b.ym || today().slice(0, 7)).slice(0, 7);
      const visits = (await db.prepare('SELECT id, anorm, adrese, datums, statuss, prio, parcelts, foto, izpilditajs, laiks, iemesls, pazinots, avots, steidzami, brigade, seq FROM stav_visit WHERE substr(datums, 1, 7) = ? ORDER BY datums').bind(ym).all()).results || [];
      if (GUEST) visits.forEach(noPlates);
      return out({ ok: true, visits: me.company ? visits.filter(v => !v.brigade || v.brigade === me.name) : visits });
    }
    if (a === 'obj') {
      let hist = (await db.prepare('SELECT id, datums, statuss, laiks, sakums, izpilditajs, foto, foto_pirms, iemesls, piezime, parcelts, avots, apraksts, izpilde, brigade FROM stav_visit WHERE anorm = ? ORDER BY datums DESC LIMIT 40').bind(anorm(b.anorm || b.adrese)).all()).results || [];
      if (me.company) hist = hist.filter(v => !v.brigade || v.brigade === me.name);   // SIA redz tikai savus darbus
      if (GUEST) hist.forEach(noPlates);
      const ck = await chkOf(db, KEY, hist.map(h => h.id)); hist.forEach(h => { if (ck[h.id]) h.checks = ck[h.id]; });
      return out({ ok: true, hist });
    }
    if (a === 'kadTake') {   // admins: «Ņemt no kadastra» — platība (m²) un/vai vietu skaits no Mājas lietas kadastra (pazemes stāvvietas telpu grupas)
      need('admin');
      const k = anorm(b.anorm || b.adrese), K = (await kadMap(db, [k]))[k]; if (!K || !(K.parkM2 || K.parkN)) throw new Error('Mājas lietas kadastrā šim objektam nav stāvvietu datu');
      const row = await db.prepare('SELECT o.adrese, s.qty, s.dati FROM objects o JOIN stav_obj s ON s.anorm = o.anorm WHERE o.anorm = ?').bind(k).first(); if (!row) throw new Error('Objekts nav atrasts');
      let d = {}; try { d = JSON.parse(row.dati || '{}') || {}; } catch (e) {}
      const ch = [], f = Array.isArray(b.f) ? b.f : ['m2', 'vietas']; let q = +row.qty || 0;
      if (f.indexOf('m2') !== -1 && K.parkM2 && Math.round(q) !== Math.round(K.parkM2)) { ch.push(['Platība, m²', q || '', K.parkM2]); q = K.parkM2; }
      if (f.indexOf('vietas') !== -1 && K.parkN && +d.vietas !== K.parkN) { ch.push(['Vietas', d.vietas || '', K.parkN]); d.vietas = K.parkN; }
      if (ch.length) { await db.prepare('UPDATE stav_obj SET qty = ?, dati = ? WHERE anorm = ?').bind(q, JSON.stringify(d), k).run(); await audit(db, me.name, NAME, row.adrese, ch.map(x => [x[0] + ' (no kadastra)', String(x[1]), String(x[2])])); }
      return out({ ok: true, qty: q, dati: d, changed: ch.length });
    }
    if (a === 'reopen') {   // «nevar» → atpakaļ maršrutā
      need('vaditajs');
      await db.prepare("UPDATE stav_visit SET statuss = 'plan', iemesls = '' WHERE id = ? AND statuss = 'cant'").bind(String(b.id || '')).run();
      return out({ ok: true });
    }
    if (a === 'reorder') {   // maršruta secība dienā vienai brigādei: order = [id…]; tukšs = atpakaļ automātiski
      need('vaditajs');
      const d = String(b.datums || ''), br = String(b.brigade || '').slice(0, 80); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Nav datuma');
      const L = (Array.isArray(b.order) ? b.order : []).map(String).slice(0, 200), st = [db.prepare('UPDATE stav_visit SET seq = 0 WHERE datums = ? AND brigade = ?').bind(d, br)];
      L.forEach((id, i) => st.push(db.prepare('UPDATE stav_visit SET seq = ? WHERE id = ? AND datums = ? AND brigade = ?').bind(i + 1, id, d, br)));
      await db.batch(st);
      await audit(db, me.name, NAME, 'Maršruts ' + lvD(d) + ' · ' + (br || 'bez brigādes'), ['Secība', '', L.length ? L.length + ' adreses ar roku' : 'automātiski']);
      return out({ ok: true });
    }
    if (a === 'regroup') { need('vaditajs'); await fetchWx(db).catch(() => 0); const g = await regroup(db); return out(Object.assign({ ok: true }, g, await schedule(db))); }
    if (a === 'geo') { need('vaditajs'); return out(Object.assign({ ok: true }, await geocode(db, 12))); }
    if (a === 'saveObj') {
      need('vaditajs');
      const OLD = {}; ((await db.prepare('SELECT s.anorm, s.brigade, s.aktivs, o.adrese FROM stav_obj s JOIN objects o ON o.anorm = s.anorm').all()).results || []).forEach(r => OLD[r.anorm] = r);
      const list = (Array.isArray(b.objs) ? b.objs : [b]).slice(0, 500), st = [], C = await cfgOf(db);
      for (const o of list) {
        const k = anorm(o.adrese || o.anorm); if (!k) continue;
        await objinfo.mlKeep(db, 'pazemes', k, o);   // pakalpojuma laukus labo tikai Mājas lietā
        const act = !(o.aktivs === false || o.aktivs === 0), br = String(o.brigade || '').slice(0, 80);
        st.push(db.prepare('INSERT INTO obj_info (anorm, pazemes) VALUES (?, 1) ON CONFLICT(anorm) DO UPDATE SET pazemes = 1').bind(k));   // grafikā = ir pazemes stāvvieta
        st.push(db.prepare('INSERT INTO stav_obj (anorm, qty, intervals, aktivs, brigade, piezime, veidi, dati) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET qty = excluded.qty, intervals = excluded.intervals, aktivs = excluded.aktivs, brigade = excluded.brigade, piezime = excluded.piezime, veidi = excluded.veidi, dati = excluded.dati')
          .bind(k, Math.max(0, Math.min(1e6, +o.qty || 0)), Math.max(1, Math.min(MAX_INT, Math.round(+o.intervals || C.interval))), act ? 1 : 0, br, String(o.piezime || '').slice(0, 300),
            (Array.isArray(o.veidi) ? o.veidi : String(o.veidi || '').split(',')).map(x => String(x).trim()).filter(x => (C.veidi || []).indexOf(x) !== -1).join(','), JSON.stringify(cleanObj(o.dati))));
        st.push(act ? db.prepare("UPDATE stav_visit SET seq = CASE WHEN brigade = ? THEN seq ELSE 0 END, brigade = ? WHERE anorm = ? AND statuss = 'plan'").bind(br, br, k) : db.prepare("DELETE FROM stav_visit WHERE anorm = ? AND statuss = 'plan' AND avots != 'pieteikums'").bind(k));
      }
      for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
      for (const o of list.slice(0, 50)) { const w = OLD[anorm(o.adrese || o.anorm)]; if (!w) continue;   // G3
        const ch = [['Izpildītājs', w.brigade, String(o.brigade || '')], ['Aktīvs', w.aktivs ? 'jā' : 'nē', o.aktivs === false || o.aktivs === 0 ? 'nē' : 'jā']].filter(x => String(x[1]) !== String(x[2]));
        if (ch.length) await audit(db, me.name, NAME, w.adrese, ch); }
      return out(Object.assign({ ok: true }, await schedule(db)));
    }
    if (a === 'request') {   // vienreizējs pieteikums ārpus grafika
      need('vaditajs');
      const k = anorm(b.adrese); const o = k && await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first(); if (!o) throw new Error('Izvēlieties adresi no saraksta');
      const t = today(), d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') && b.datums >= t ? b.datums : t, term = /^\d{4}-\d{2}-\d{2}$/.test(b.termins || '') ? b.termins : '';
      const id = uid(), C = await cfgOf(db);
      await db.batch([db.prepare("INSERT INTO stav_visit (id, anorm, adrese, datums, brigade, avots, termins, steidzami, apraksts, dati, prio, pieteica, laiks_no, laiks_lidz, izveidots) VALUES (?, ?, ?, ?, ?, 'pieteikums', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, k, o.adrese, d, String(b.brigade || '').slice(0, 80), term, b.steidzami ? 1 : 0, String(b.apraksts || '').slice(0, 500), JSON.stringify(cleanReq(b.dati)), b.steidzami ? 1 : 0, me.name, String(b.laiksNo || C.laiksNo || '').slice(0, 5), String(b.laiksLidz || C.laiksLidz || '').slice(0, 5), nowStr()),
        log(db, me.name + ' pieteica: ' + o.adrese + ' (' + lvD(d) + (b.steidzami ? ', steidzami' : '') + ')')]);
      if (b.steidzami) push(X, env, async () => { const who = await personNames(env, [String(b.brigade || '')]); await notify(env, who.length ? who.concat(await managers(env, KEY)) : await managers(env, KEY), { title: '⚡ Steidzami · ' + NAME, body: o.adrese + (b.apraksts ? ' — ' + String(b.apraksts).slice(0, 80) : '') + ' (' + me.name + ')', url: '/sh/#stav', urgent: true }); });
      return out({ ok: true, id });
    }
    if (a === 'editReq') {   // pieteikuma vai izbraukuma datums, laiks, izpildītājs
      need('vaditajs');
      const v = await db.prepare('SELECT * FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v || v.statuss === 'done') throw new Error('Nav atrasts vai jau izpildīts');
      if (/^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') && b.datums < today() && b.datums !== v.datums) throw new Error('Datums nevar būt pagātnē');
      const d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') ? b.datums : v.datums, hmv = (x, y) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x || '')) ? x : y;
      await db.batch([db.prepare('UPDATE stav_visit SET datums = ?, laiks_no = ?, laiks_lidz = ?, brigade = ?, apraksts = ?, steidzami = ?, seq = CASE WHEN datums = ? AND brigade = ? THEN seq ELSE 0 END WHERE id = ?')
        .bind(d, hmv(b.laiksNo, v.laiks_no), hmv(b.laiksLidz, v.laiks_lidz), b.brigade != null ? String(b.brigade).slice(0, 80) : v.brigade, b.apraksts != null ? String(b.apraksts).slice(0, 500) : v.apraksts, b.steidzami != null ? (b.steidzami ? 1 : 0) : v.steidzami, d, b.brigade != null ? String(b.brigade).slice(0, 80) : v.brigade, v.id)]);
      { const n = await db.prepare('SELECT * FROM stav_visit WHERE id = ?').bind(v.id).first() || v;   // G3 kas ko mainīja
        await audit(db, me.name, NAME, v.adrese, [['Datums', v.datums, n.datums], ['Laiks', (v.laiks_no || '') + '–' + (v.laiks_lidz || ''), (n.laiks_no || '') + '–' + (n.laiks_lidz || '')], ['Izpildītājs', v.brigade, n.brigade], ['Apraksts', v.apraksts, n.apraksts], ['Steidzami', v.steidzami ? 'jā' : 'nē', n.steidzami ? 'jā' : 'nē']].filter(x => String(x[1]) !== String(x[2])));
        if (n.datums !== v.datums || n.laiks_no !== v.laiks_no) {   // F-stav(1): pārcelts → e-pasts pārvaldniekam un mājas lapa (planOf) atjaunojas pati
          const C = await cfgOf(db), M = (await kv(db, 'stav:mailed')) || {};
          if (M[v.id] || n.datums <= addDays(today(), (C.noticeDays || 0) + 1)) { const job = notifyStav(env, [{ anorm: v.anorm, adrese: v.adrese, datums: n.datums, no: n.laiks_no || C.laiksNo, lidz: n.laiks_lidz || C.laiksLidz, bija: v.datums !== n.datums ? v.datums : '' }])
            .then(() => { M[v.id] = n.datums; return db.batch([kvSet(db, 'stav:mailed', M)]); }).catch(() => 0); if (X && X.bg) X.bg(job); else await job; } }
      }
      return out({ ok: true });
    }
    if (a === 'start') {
      need('izpilditajs');
      const v = await db.prepare('SELECT id, sakums, brigade, statuss FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v) throw new Error('Nav atrasts — atjaunojiet');
      if (v.statuss === 'gaida') throw new Error('Vispirms norādiet datumu');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (!v.sakums) await db.batch([db.prepare('UPDATE stav_visit SET sakums = ?, izpilditajs = ? WHERE id = ?').bind(nowStr().slice(11), (me.who || me.name), v.id)]);
      return out({ ok: true });
    }
    if (a === 'report') {   // mēneša kopsavilkums (rēķinam)
      need('vaditajs');
      const ym = String(b.ym || today().slice(0, 7)).slice(0, 7);
      const rows = (await db.prepare("SELECT id, adrese, datums, izpilditajs, brigade, sakums, laiks, izpilde, avots FROM stav_visit WHERE statuss = 'done' AND substr(datums, 1, 7) = ? ORDER BY datums").bind(ym).all()).results || [];
      return out({ ok: true, rows: me.company ? rows.filter(r => !r.brigade || r.brigade === me.name) : rows });
    }
    if (a === 'notice') {   // iedzīvotāji paziņoti (stāvvietām)
      need('vaditajs');
      await db.batch([db.prepare('UPDATE stav_visit SET pazinots = ? WHERE id = ?').bind(b.undo ? '' : today() + ' ' + me.name, String(b.id || ''))]);
      return out({ ok: true });
    }
    if (a === 'done' || a === 'cant') {
      need('izpilditajs');
      const v = await db.prepare('SELECT * FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first();
      if (v) await assertOpen(db, v.datums);   // slēgts mēnesis
      if (!v) throw new Error('Nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (v.statuss === 'done') return out({ ok: true, already: true });
      if (v.statuss === 'gaida' || v.statuss === 'atcelts') throw new Error(v.statuss === 'gaida' ? 'Vispirms norādiet datumu' : 'Darbs atcelts');
      if (a === 'done') {
        const nf = Array.isArray((b.izpilde || {}).numuri);   // jaunā forma: neizbraukušo auto numuri + bilde pēc (obligāta), bilde pirms nav jāprasa
        const C = await cfgOf(db), photos = (b.photos || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
        const before = (b.photosBefore || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
        if (!nf && C.photoBefore && !before.length && !v.foto_pirms) throw new Error('Pievienojiet bildi pirms darba');
        if ((nf || C.photoReq) && !photos.length) throw new Error('Pievienojiet bildi pēc darba');
        const ov = await db.prepare('SELECT * FROM stav_obj WHERE anorm = ?').bind(v.anorm).first().catch(() => null), vd = (() => { try { return JSON.parse(v.dati || '{}').veidi || []; } catch (e) { return []; } })();
        const ck = await chkTake(db, KEY, v.id, me.who || me.name, b.checks, vd.concat(String((ov && ov.veidi) || '').split(',').map(x => x.trim()).filter(Boolean)));   // G1 — obligātie punkti bloķē
        const ids = photos.length ? await X.savePhotos({ datums: v.datums, adrese: NAME + ' · ' + v.adrese }, photos) : [];
        const idsB = before.length ? await X.savePhotos({ datums: v.datums, adrese: NAME + ' · pirms · ' + v.adrese }, before) : [];
        const izp = cleanDone(b.izpilde);
        if (izp.vietas) {   // F-stav(2): neizbraukušās mašīnas → daļēji; atkārtot tikai šīm vietām pēc N dienām
          izp.dalejs = true; const rd = nextDay(addDays(today(), Math.max(1, +C.repeatDays || 7)), C, (await kv(db, 'wx')) || {});
          await db.batch([db.prepare("INSERT INTO stav_visit (id, anorm, adrese, datums, brigade, avots, steidzami, apraksts, dati, prio, pieteica, laiks_no, laiks_lidz, izveidots) VALUES (?, ?, ?, ?, ?, 'pieteikums', 0, ?, ?, 1, ?, ?, ?, ?)")
            .bind(uid(), v.anorm, v.adrese, rd, v.brigade || '', 'Atkārtoti — tikai vietas: ' + izp.vietas, JSON.stringify({ vietas: izp.vietas, atkartot: v.id }), 'Sistēma (daļēji ' + lvD(v.datums) + ')', v.laiks_no || '', v.laiks_lidz || '', nowStr()),
            log(db, v.adrese + ': daļēji (neizbraukušas ' + izp.vietas + ') → atkārtot ' + lvD(rd))]);
          await audit(db, me.who || me.name, NAME, v.adrese, ['Daļēji · neizbraukušās vietas', '', izp.vietas + ' → atkārtot ' + lvD(rd)]);
        }
        b.izpilde = izp;
        await db.batch([db.prepare("UPDATE stav_visit SET statuss = 'done', datums = ?, laiks = ?, sakums = CASE WHEN sakums = '' THEN ? ELSE sakums END, izpilditajs = ?, foto = ?, foto_pirms = CASE WHEN ? = '' THEN foto_pirms ELSE ? END, piezime = ?, izpilde = ? WHERE id = ?")
          .bind(kadOf(b).d, kadOf(b).t, String(b.sakums || '').slice(0, 5), (me.who || me.name), ids.join(','), idsB.join(','), idsB.join(','), String(b.piezime || '').slice(0, 300), JSON.stringify(cleanDone(b.izpilde)), v.id)].concat(ck ? [ck] : []));
      } else {
        const why = String(b.iemesls || 'Nepaspēja').slice(0, 60), C = await cfgOf(db), wx = (await kv(db, 'wx')) || {};
        const d = nextDay(addDays(v.datums > today() ? v.datums : today(), 1), C, wx);
        await db.batch([db.prepare('UPDATE stav_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, iemesls = ?, izpilditajs = ?, pazinots = \'\', seq = 0 WHERE id = ?').bind(d, why, (me.who || me.name), v.id),
          log(db, v.adrese + ' → ' + lvD(d) + ' (' + why.toLowerCase() + ', ' + me.name + ')')]);
        await audit(db, me.who || me.name, NAME, v.adrese, ['Datums (nevar: ' + why + ')', v.datums, d]);
        push(X, env, async () => notify(env, (await managers(env, KEY)).filter(n => n !== me.name), { title: NAME + ' · nevar', body: v.adrese + ': ' + why + ' (' + me.name + ') → ' + lvD(d), url: '/sh/#stav' }));
      }
      return out(Object.assign({ ok: true }, await schedule(db)));
    }
    if (a === 'send') {   // 16.1: admins izvēlas stāvvietas un nosūta izpildītājam → «gaida» datumu
      need('vaditajs');
      const t = today(), term = /^\d{4}-\d{2}-\d{2}$/.test(b.termins || '') && b.termins >= t ? b.termins : '', C = await cfgOf(db);
      const keys = [...new Set((Array.isArray(b.anorms) ? b.anorms : []).map(x => anorm(x)).filter(Boolean))].slice(0, 100); if (!keys.length) throw new Error('Izvēlieties stāvvietas');
      const rows = (await db.prepare('SELECT o.anorm, o.adrese, s.brigade, s.dati FROM objects o JOIN stav_obj s ON s.anorm = o.anorm WHERE o.anorm IN (' + keys.map(() => '?').join(',') + ')').bind(...keys).all()).results || [];
      const open = new Set(((await db.prepare("SELECT anorm FROM stav_visit WHERE avots = 'darbs' AND statuss IN ('gaida', 'plan')").all()).results || []).map(r => r.anorm));
      const br0 = str(b.brigade, 80), st = [], sent = [], skip = [], who = new Set();
      rows.forEach(o => { if (open.has(o.anorm)) { skip.push(o.adrese); return; }
        const br = br0 || o.brigade || '', lim = (() => { try { return +JSON.parse(o.dati || '{}').limeni || 0; } catch (e) { return 0; } })();
        st.push(db.prepare("INSERT INTO stav_visit (id, anorm, adrese, datums, statuss, brigade, avots, termins, apraksts, dati, pieteica, laiks_no, laiks_lidz, izveidots) VALUES (?, ?, ?, ?, 'gaida', ?, 'darbs', ?, ?, ?, ?, ?, ?, ?)")
          .bind(uid(), o.anorm, o.adrese, term || t, br, term, str(b.apraksts, 500), JSON.stringify(lim ? { limeni: lim } : {}), me.name, C.laiksNo || '', C.laiksLidz || '', nowStr()));
        sent.push(o.adrese); if (br) who.add(br); });
      if (sent.length) st.push(log(db, me.name + ' nosūtīja izpildītājam: ' + sent.slice(0, 5).join(', ') + (sent.length > 5 ? ' +' + (sent.length - 5) : '') + (term ? ' (līdz ' + lvD(term) + ')' : '')));
      for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
      if (sent.length) { await audit(db, me.name, NAME, sent.join(', ').slice(0, 200), ['Nosūtīts izpildītājam', '', (br0 || 'pēc objekta') + (term ? ' · līdz ' + lvD(term) : '')]);
        push(X, env, async () => notify(env, await personNames(env, [...who]), { title: NAME + ' · jauns darbs', body: sent.slice(0, 3).join(', ') + (sent.length > 3 ? ' +' + (sent.length - 3) : '') + ' — norādiet datumu' + (term ? ' (līdz ' + lvD(term) + ')' : ''), url: '/sh/#stav' })); }
      return out({ ok: true, sent: sent.length, skipped: skip });
    }
    if (a === 'setDate') {   // 16.2: izpildītājs norāda datumu un laiku (arī maina, kamēr iedzīvotāji nav paziņoti); vadītājs — vienmēr
      need('izpilditajs');
      const v = await db.prepare('SELECT * FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v) throw new Error('Nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      const mgr = (ROLE_W[role] || 0) >= 2;
      if (!(v.statuss === 'gaida' || (v.statuss === 'plan' && (mgr || !v.pazinots)))) throw new Error(v.pazinots ? 'Iedzīvotāji jau paziņoti — datumu mainīt var vadītājs' : 'Šim darbam datumu mainīt nevar');
      const d = String(b.datums || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < today()) throw new Error('Norādiet datumu (ne pagātnē)');
      const no = hm(b.laiksNo), lidz = hm(b.laiksLidz); if (!no || !lidz || lidz <= no) throw new Error('Norādiet laiku: no — līdz');
      await db.batch([db.prepare("UPDATE stav_visit SET statuss = 'plan', datums = ?, laiks_no = ?, laiks_lidz = ?, seq = 0, prio = 0, pazinots = CASE WHEN ? THEN pazinots ELSE '' END WHERE id = ?").bind(d, no, lidz, v.datums === d && v.laiks_no === no && v.laiks_lidz === lidz ? 1 : 0, v.id),
        log(db, v.adrese + ': datums ' + lvD(d) + ' ' + no + '–' + lidz + ' (' + (me.who || me.name) + ')')]);
      await audit(db, me.who || me.name, NAME, v.adrese, [['Datums', v.statuss === 'gaida' ? '' : v.datums + ' ' + v.laiks_no + '–' + v.laiks_lidz, d + ' ' + no + '–' + lidz]]);
      if (!mgr) push(X, env, async () => notify(env, await managers(env, KEY), { title: NAME + ' · jāpaziņo iedzīvotājiem', body: v.adrese + ': ' + lvD(d) + ' ' + no + '–' + lidz + ' (' + me.name + ')', url: '/sh/#stav' }));
      if (v.statuss === 'plan' && (v.datums !== d || v.laiks_no !== no)) {   // pārcelts → e-pasts pārvaldniekam (kā editReq)
        const C = await cfgOf(db), M = (await kv(db, 'stav:mailed')) || {};
        if (M[v.id]) { const job = notifyStav(env, [{ anorm: v.anorm, adrese: v.adrese, datums: d, no, lidz, bija: v.datums !== d ? v.datums : '' }]).then(() => { M[v.id] = d; return db.batch([kvSet(db, 'stav:mailed', M)]); }).catch(() => 0); if (X && X.bg) X.bg(job); else await job; } }
      return out({ ok: true });
    }
    if (a === 'cancel') {   // nosūtītu darbu atsauc (neko nedzēš — statuss «atcelts»)
      need('vaditajs');
      const v = await db.prepare('SELECT * FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v || v.avots !== 'darbs' || ['gaida', 'plan'].indexOf(v.statuss) === -1) throw new Error('Šo darbu atsaukt nevar');
      await db.batch([db.prepare("UPDATE stav_visit SET statuss = 'atcelts', iemesls = ? WHERE id = ?").bind('Atsaukts (' + me.name + ')', v.id), log(db, v.adrese + ': darbs atsaukts (' + me.name + ')')]);
      await audit(db, me.name, NAME, v.adrese, ['Darbs', v.statuss, 'atsaukts']);
      return out({ ok: true });
    }
    if (a === 'saveCfg') {
      need('admin'); const c = b.cfg || {}, C = await cfgOf(db), n = Object.assign({}, C);
      const num = (k, lo, hi) => { if (c[k] != null && c[k] !== '' && !isNaN(+c[k])) n[k] = Math.max(lo, Math.min(hi, +c[k])); };
      if (typeof c.photoBefore === 'boolean') n.photoBefore = c.photoBefore;
      ['laiksNo', 'laiksLidz'].forEach(k => { if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(c[k] || ''))) n[k] = c[k]; });
      if (typeof c.zina === 'string' && c.zina.trim()) n.zina = c.zina.trim().slice(0, 800);
      if (typeof c.zinaRu === 'string' && c.zinaRu.trim()) n.zinaRu = c.zinaRu.trim().slice(0, 800);   // E9: paziņojums krieviski
      num('rainMm', 0, 99); num('repeatDays', 1, 60); num('wetDays', 0, 3); num('maxQty', 1, 1e6); num('interval', 1, MAX_INT); num('frostC', -50, 20); num('noticeDays', 0, 30); num('geoKm', 0, 50); num('geoDays', 0, 30);
      ['wetDays', 'interval', 'noticeDays', 'geoDays'].forEach(k => n[k] = Math.round(n[k]));
      if (typeof c.photoReq === 'boolean') n.photoReq = c.photoReq;
      if (Array.isArray(c.workdays) && c.workdays.length) n.workdays = c.workdays.map(Number).filter(x => x >= 1 && x <= 7);
      if (Array.isArray(c.season) && /^\d\d-\d\d$/.test(c.season[0]) && /^\d\d-\d\d$/.test(c.season[1])) n.season = c.season;
      if (Array.isArray(c.veidi)) { const v = c.veidi.map(x => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 12); if (v.length) n.veidi = v; }
      await db.batch([kvSet(db, 'stav:cfg', n)]);
      return out(Object.assign({ ok: true, cfg: n }, await schedule(db)));
    }
    if (a === 'replan') { need('vaditajs'); await fetchWx(db).catch(() => 0); return out(Object.assign({ ok: true }, await schedule(db))); }
    if (a === 'chkSave') { need('admin'); return out({ ok: true, checklist: await chkSave(db, KEY, NAME, me.name, b.list) }); }
    if (a === 'thread' || a === 'threadAdd') { const v = await db.prepare('SELECT id, adrese, datums, brigade, izpilditajs FROM stav_visit WHERE id = ?').bind(String(b.id || '')).first(); return out(Object.assign({ ok: true }, await threadApi(env, X, KEY, NAME, v, me, ROLE_W[role] || 0, b))); }
    if (a === 'claim' || a === 'claimFix') return out(Object.assign({ ok: true }, await claimApi(env, X, KEY, NAME, 'stav_visit', me, ROLE_W[role] || 0, b), { claims: await claimsOf(db, KEY, me) }));   // E3 pretenzijas
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) { return out({ ok: false, error: e.message || String(e) }); }
}
