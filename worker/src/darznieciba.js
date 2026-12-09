/* SH | Dārzniecība — grafiks pēc intervāla (slodze, sezona, lietus), izpilde ar bildi. © VAITKEVIX
 * Maršruts POST /darz  { pin, action, … }.  Lomas portālā: perms.darz = admin | vaditajs | izpilditajs; portāla admins = admin, citi = skatitajs.
 * Objekti un grupas — no portāla (objects, groups); savas tabulas darz_obj, darz_visit, darz_log. Laikapstākļi — kopīgi (kv wx, sk. wx.js). */
import * as objinfo from './objinfo.js';
import { claimsOf, claimApi } from './pretenzijas.js';
import { audit } from './audit.js';
import { chkList, chkSave, chkTake, chkOf } from './checklist.js';
import { threadCounts, threadApi } from './thread.js';
import { personByPin, companyBy } from './portal.js';
import { assertOpen } from './util.js';
import { groupsOf } from './master.js';
import { notify, managers, personNames } from './webpush.js';
import { today, addDays, dow, nowStr, uid, anorm, lvD, kv, kvSet, geoQuery, CORS, out } from './util.js';

export const KEY = 'darz', NAME = 'Dārzniecība', KIND = 'darznieks';
const WEATHER = ["rain"], MAX_INT = 120;
export const DEF_CFG = {"interval": 14, "maxQty": 4000, "season": ["04-15", "10-15"], "workdays": [1, 2, 3, 4, 5], "rainMm": 4, "wetDays": 0, "frostC": -50, "noticeDays": 0, "photoReq": true, "veidi": ["Ravēšana", "Krūmu griešana", "Stādīšana", "Laistīšana", "Lapu grābšana", "Mulčēšana"], "photoBefore": true};

/* ---------- Dārzniecības specifika ---------- */
const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const mats = (L) => (Array.isArray(L) ? L : []).map(m => ({ n: str(m && m.n, 60), d: Math.max(0, Math.min(1e5, +(m && m.d) || 0)), mv: str(m && m.mv, 12) || 'gab.' })).filter(m => m.n).slice(0, 12);
const REQ_VEIDI = ['Ravēšana', 'Krūmu griešana', 'Zaru griešana', 'Stādīšana', 'Mulčēšana', 'Lapu grābšana', 'Cits'];   // pieteikumu darbi (bez laistīšanas)
const REQ_COLS = 'id, anorm, adrese, datums, statuss, brigade, apraksts, dati, foto, foto_pirms, pieteica, izveidots, laiks, izpilditajs, termins, cena, cena_st, cena_lidz, cena_kas, cena_apst, cena_piez';
const crewsOf = async (db) => ((await db.prepare('SELECT name, kinds FROM companies WHERE active = 1').all()).results || []).filter(c => String(c.kinds).split(',').indexOf(KIND) !== -1).map(c => c.name);
const darbi = (L) => (Array.isArray(L) ? L : []).map(x => str(x, 40)).filter(Boolean).slice(0, 12);
function cleanReq(d) { d = d || {}; return { veidi: darbi(d.veidi), materiali: mats(d.materiali) }; }
/* Zonas un augi objektā: [{ zona, augi, laist, piez }] */
function cleanObj(d) { d = d || {}; return { zonas: (Array.isArray(d.zonas) ? d.zonas : []).map(z => ({ zona: str(z && z.zona, 60), augi: str(z && z.augi, 300), laist: str(z && z.laist, 60), piez: str(z && z.piez, 300) })).filter(z => z.zona || z.augi).slice(0, 30) }; }
/* Sezonas kalendārs pa darbu veidiem: { 'Ravēšana': [5,6,7,8], … } — mēneši 1…12 */
const cleanMen = (m) => { const o = {}; Object.keys(m && typeof m === 'object' ? m : {}).slice(0, 30).forEach(k => { const L = [...new Set((Array.isArray(m[k]) ? m[k] : []).map(Number).filter(x => x >= 1 && x <= 12))].sort((a, b) => a - b); if (L.length && L.length < 12) o[str(k, 40)] = L; }); return o; };
/* Vai objektam šajā mēnesī ir kāds darbs pēc kalendāra (veidi bez kalendāra — visu sezonu) */
export function monthOk(C, veidi, d) { const M = C.men || {}, L = String(veidi || '').split(',').map(x => x.trim()).filter(Boolean); if (!L.length || !L.some(v => M[v])) return true; const m = +d.slice(5, 7); return L.some(v => !M[v] || M[v].indexOf(m) !== -1); }
function cleanDone(d) { d = d || {}; return { darbi: darbi(d.darbi), materiali: mats(d.materiali), cilveki: int(d.cilveki, 1, 30), stundas: Math.max(0, Math.min(24, Math.round((+d.stundas || 0) * 4) / 4)) }; }

async function cfgOf(db) { return Object.assign({}, DEF_CFG, (await kv(db, 'darz:cfg')) || {}); }
const push = (X, env, p) => { const run = (async () => { try { await p(); } catch (e) { console.error('push', e); } })(); if (X && X.bg) X.bg(run); else return run; };
const log = (db, t) => db.prepare('INSERT INTO darz_log (laiks, teksts) VALUES (?, ?)').bind(nowStr(), String(t).slice(0, 300));

/* Diena nederīga laikapstākļu dēļ. wx: { datums: { r: mm, s: cm sniega, t: min °C } } */
function badWx(C, wx, d) {
  for (let i = 0; i <= (C.wetDays || 0); i++) { const x = wx[addDays(d, -i)] || {}; if (WEATHER.indexOf('rain') !== -1 && (x.r || 0) >= C.rainMm) return 'lietus'; }
  const x = wx[d] || {};
  if (WEATHER.indexOf('frost') !== -1 && x.t != null && x.t < C.frostC) return 'sals';
  return '';
}
export function nextDay(from, cfg, wx) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  let d = from; for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (C.workdays.indexOf(dow(d)) !== -1 && !badWx(C, wx, d)) return d;
  return from;
}

/* ---------- Grafika aprēķins (tīra funkcija) ----------
 * objs: [{anorm, adrese, qty, intervals, brigade}], visits: [{id, anorm, datums, statuss, prio}] → { moves, adds } */
export function plan(objs, visits, cfg, wx, t) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  const inSeason = (d) => { const md = d.slice(5); return C.season[0] <= C.season[1] ? md >= C.season[0] && md <= C.season[1] : md >= C.season[0] || md <= C.season[1]; };
  const okDay = (d) => C.workdays.indexOf(dow(d)) !== -1 && !badWx(C, wx, d);
  const qOf = {}; objs.forEach(o => qOf[o.anorm] = +o.qty || 0);
  const load = {}; const addLoad = (d, a) => { load[d] = (load[d] || 0) + (qOf[a] || 0); }; const subLoad = (d, a) => { load[d] = (load[d] || 0) - (qOf[a] || 0); };
  const firstDay = (from, need) => { let d = from; for (let i = 0; i < 90; i++, d = addDays(d, 1)) if (okDay(d) && (load[d] || 0) + need <= C.maxQty) return d;
    d = from; for (let i = 0; i < 90; i++, d = addDays(d, 1)) if (okDay(d)) return d; return from; };
  const moves = [], adds = [];
  const plans = visits.filter(v => v.statuss === 'plan');
  plans.filter(v => v.datums >= t).forEach(v => addLoad(v.datums, v.anorm));   // jau plānotie — slodze pirms pārcelšanas
  plans.filter(v => v.datums < t).sort((a, b) => a.datums.localeCompare(b.datums)).forEach(v => {
    const d = firstDay(t, qOf[v.anorm] || 0); moves.push({ id: v.id, datums: d, why: 'nepaspēts ' + lvD(v.datums) }); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  plans.filter(v => v.datums >= t && v.datums <= addDays(t, 3) && C.workdays.indexOf(dow(v.datums)) !== -1 && badWx(C, wx, v.datums)).forEach(v => {
    const why = badWx(C, wx, v.datums), d = firstDay(addDays(v.datums, 1), qOf[v.anorm] || 0); moves.push({ id: v.id, datums: d, why: why + ' ' + lvD(v.datums) }); subLoad(v.datums, v.anorm); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  const sched = visits.filter(v => v.avots !== 'pieteikums');   // vienreizēji pieteikumi intervālu neietekmē
  const lastDone = {}; sched.filter(v => v.statuss === 'done').forEach(v => { if (!lastDone[v.anorm] || v.datums > lastDone[v.anorm]) lastDone[v.anorm] = v.datums; });
  const hasPlan = new Set(sched.filter(v => v.statuss === 'plan' && v.datums >= t).map(v => v.anorm));
  const earliest = addDays(t, C.noticeDays || 0);
  objs.filter(o => (+o.qty > 0) && !hasPlan.has(o.anorm))
    .map(o => ({ o, due: lastDone[o.anorm] ? addDays(lastDone[o.anorm], +o.intervals || C.interval) : t }))
    .sort((a, b) => a.due.localeCompare(b.due))
    .forEach(({ o, due }) => {
      let from = due < earliest ? earliest : due;
      if (!inSeason(from)) { const y = +from.slice(0, 4), s = y + '-' + C.season[0]; from = from < s ? s : (y + 1) + '-' + C.season[0]; }
      for (let k = 0; k < 13 && !monthOk(C, o.veidi, from); k++) { const y = +from.slice(0, 4), m = +from.slice(5, 7); from = (m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0')) + '-01'; }   // sezonas kalendārs
      if (!inSeason(from)) { const y = +from.slice(0, 4), s = y + '-' + C.season[0]; from = from < s ? s : (y + 1) + '-' + C.season[0]; }
      if (from > addDays(t, 400)) return;
      let d = firstDay(from, +o.qty); if (!monthOk(C, o.veidi, d)) d = from; adds.push({ anorm: o.anorm, adrese: o.adrese, datums: d, brigade: o.brigade || '' }); addLoad(d, o.anorm);
    });
  return { moves, adds };
}

export async function schedule(db) {
  const C = await cfgOf(db), t = today(), wx = (await kv(db, 'wx')) || {};
  const objs = (await db.prepare('SELECT s.anorm, o.adrese, s.qty, s.intervals, s.brigade, s.veidi FROM darz_obj s JOIN objects o ON o.anorm = s.anorm WHERE s.aktivs = 1').all()).results || [];
  const visits = (await db.prepare("SELECT id, anorm, datums, statuss, prio, avots FROM darz_visit WHERE cena_st = '' AND (statuss = 'plan' OR (statuss = 'done' AND datums >= ?))").bind(addDays(t, -800)).all()).results || [];   // cenu pieteikumi (cena_st) grafikā nepārceļas
  const r = plan(objs, visits, C, wx, t), st = [];
  const adrOf = {}; objs.forEach(o => adrOf[o.anorm] = o.adrese); const vOf = {}; visits.forEach(v => vOf[v.id] = v);
  r.moves.forEach(m => { st.push(db.prepare('UPDATE darz_visit SET datums = ?, prio = 1, parcelts = parcelts + 1 WHERE id = ?').bind(m.datums, m.id));
    st.push(log(db, (adrOf[(vOf[m.id] || {}).anorm] || 'Adrese') + ' → ' + lvD(m.datums) + ' (' + m.why + ')')); });
  r.adds.forEach(a => st.push(db.prepare('INSERT INTO darz_visit (id, anorm, adrese, datums, brigade, izveidots) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), a.anorm, a.adrese, a.datums, a.brigade, nowStr())));
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));
  return { moved: r.moves.length, added: r.adds.length };
}

/* Koordinātas: no citām lietotnēm (tā pati adrese), tad Nominatim (≤ 1/s) */
export async function geocode(db, max) {
  for (const T of ['pl_obj', 'logi_obj', 'darz_obj', 'stav_obj', 'sniegs_obj'].filter(x => x !== 'darz_obj'))
    await db.prepare(`UPDATE darz_obj SET lat = (SELECT x.lat FROM ${T} x WHERE x.anorm = darz_obj.anorm AND x.lat IS NOT NULL), lng = (SELECT x.lng FROM ${T} x WHERE x.anorm = darz_obj.anorm AND x.lat IS NOT NULL) WHERE lat IS NULL AND EXISTS (SELECT 1 FROM ${T} x WHERE x.anorm = darz_obj.anorm AND x.lat IS NOT NULL)`).run().catch(() => 0);
  const L = (await db.prepare('SELECT s.anorm, o.adrese FROM darz_obj s JOIN objects o ON o.anorm = s.anorm WHERE s.aktivs = 1 AND s.lat IS NULL LIMIT ?').bind(max || 10).all()).results || [];
  let ok = 0, miss = 0;
  for (const o of L) {
    try {
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=lv&q=' + encodeURIComponent(geoQuery(o.adrese)), { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'SH-darz/1.0 (+https://vaitkevix.cloud/sh/)', 'Accept-Language': 'lv' } });
      const j = r.ok ? await r.json() : [];
      if (j && j[0]) { await db.prepare('UPDATE darz_obj SET lat = ?, lng = ? WHERE anorm = ?').bind(+j[0].lat, +j[0].lon, o.anorm).run(); ok++; }
      else { await db.prepare('UPDATE darz_obj SET lat = 0, lng = 0 WHERE anorm = ?').bind(o.anorm).run(); miss++; }
    } catch (e) { break; }
    await new Promise(res => setTimeout(res, 1100));
  }
  const left = (await db.prepare('SELECT COUNT(*) n FROM darz_obj WHERE aktivs = 1 AND lat IS NULL').first()).n;
  return { found: ok, notFound: miss, left };
}

/* Cron: reizi dienā no 05:00 — grafiks + koordinātas */
export async function cron(env) {
  const db = env.DB, t = today(), h = +nowStr().slice(11, 13);
  if (h < 5 || (await kv(db, 'darz:ran')) === t) return;
  await schedule(db);
  await db.batch([kvSet(db, 'darz:ran', t)]);   // atzīme PĒC veiksmīga grafika
  await geocode(db, 5).catch(() => 0);
}

/* ---------- API ---------- */
const ROLE_W = { admin: 3, vaditajs: 2, izpilditajs: 1, skatitajs: 0 };
/* Bezsaistē atzīmēts: izpildes laiks no telefona (kad), ja ≤3 dienas vecs un nav nākotnē; citādi tagad */
const kadOf = (b) => { const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String((b && b.kad) || '')), t = today(); return m && m[1] <= t && m[1] >= addDays(t, -3) ? { d: m[1], t: m[2] } : { d: t, t: nowStr().slice(11) }; };
export async function api(request, env, X, fetchWx) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  let b = {}; try { b = await request.json(); } catch (e) { return out({ ok: false, error: 'Nederīgs pieprasījums' }, 400); }
  const db = env.DB;
  let me = await personByPin(db, b.pin);
  if (!me && b.pin) { const c = await companyBy(db, 'pass', b.pin); if (c && c.perms[KEY]) me = c; }
  const GUEST = !b.pin && ['boot', 'month', 'obj', 'stats'].indexOf(b.action) !== -1;   // skatīšanās bez ielogošanās (pārvaldniekiem)
  if (GUEST) me = { name: 'Pārvaldnieks', perms: { [KEY]: 'skatitajs' } };   // darbu izpildītājs (SIA) ar pilnvaru
  const role = me && (me.company ? me.perms[KEY] : ((me.perms || {})[KEY] || ((me.perms || {}).portal === 'admin' ? 'admin' : 'skatitajs')));
  if (!me || !role) { await new Promise(r => setTimeout(r, 700)); return out({ ok: false, error: 'Nepareizs PIN vai nav piekļuves: ' + NAME, code: 'auth' }); }
  const need = (r) => { if ((ROLE_W[role] || 0) < ROLE_W[r]) throw new Error('Jums ir tikai skatīšanās tiesības'); };
  const a = b.action;
  try {
    if (a === 'boot') {
      const t = today(), from = b.from || addDays(t, -7), to = b.to || addDays(t, 21);
      const objects = (await db.prepare('SELECT o.anorm, o.adrese, CASE WHEN ' + objinfo.svcFilled.darz('s') + ' THEN 0 ELSE 1 END nf, o.vaditajs, o.grupa, o.piekluve, s.qty, s.intervals, s.aktivs, s.brigade, s.piezime, s.veidi, s.dati, s.lat, s.lng FROM objects o JOIN darz_obj s ON s.anorm = o.anorm JOIN obj_info i ON i.anorm = o.anorm AND i.darz = 1 ORDER BY o.ord').all()).results || [];
      if (ROLE_W[role] < 1) objects.forEach(o => { o.piekluve = ''; });
      let visits = (await db.prepare("SELECT * FROM darz_visit WHERE cena_st = '' AND ((datums >= ? AND datums <= ?) OR (avots = 'pieteikums' AND statuss = 'plan')) ORDER BY datums, steidzami DESC, prio DESC, adrese").bind(from, to).all()).results || [];
      if (me.company) visits = visits.filter(v => !v.brigade || v.brigade === me.name);   // SIA redz savus darbus
      let reqs = (await db.prepare("SELECT " + REQ_COLS + " FROM darz_visit WHERE cena_st != '' AND statuss IN ('plan', 'done') AND (statuss = 'plan' OR datums >= ?) ORDER BY izveidots DESC LIMIT 400").bind(addDays(t, -120)).all()).results || [];
      if (me.company) reqs = reqs.filter(v => !v.brigade || v.brigade === me.name);
      const last = (await db.prepare("SELECT anorm, MAX(datums) d FROM darz_visit WHERE statuss = 'done' GROUP BY anorm").all()).results || [];
      const logs = ROLE_W[role] < 2 ? [] : ((await db.prepare('SELECT laiks, teksts FROM darz_log ORDER BY id DESC LIMIT 30').all()).results || []);
      const crews = ((await db.prepare('SELECT name, kinds FROM companies WHERE active = 1').all()).results || []).filter(c => String(c.kinds).split(',').indexOf(KIND) !== -1).map(c => c.name);
      const chk = await chkList(db, KEY), threadN = await threadCounts(db, KEY, visits.map(v => v.id));
      return out({ ok: true, checklist: chk, threadN, claims: await claimsOf(db, KEY, me), me: { name: me.name, role, company: !!me.company }, today: t, cfg: await cfgOf(db), wx: (await kv(db, 'wx')) || {}, objects, visits, reqs, calls: [], last, logs, crews, adreses: ROLE_W[role] >= 2 ? ((await db.prepare('SELECT adrese FROM objects ORDER BY ord').all()).results || []).map(r => r.adrese) : [],
        groups: (await groupsOf(db).catch(() => [])).map(g => ({ name: g.name, adreses: g.adreses })) });
    }
    if (a === 'month') {
      const ym = String(b.ym || today().slice(0, 7)).slice(0, 7);
      const visits = (await db.prepare("SELECT id, anorm, adrese, datums, statuss, prio, parcelts, foto, izpilditajs, laiks, iemesls, pazinots, avots, steidzami, brigade FROM darz_visit WHERE substr(datums, 1, 7) = ? AND statuss != 'atcelts' AND (cena_st IN ('', 'ok') OR statuss = 'done') ORDER BY datums").bind(ym).all()).results || [];
      return out({ ok: true, visits: me.company ? visits.filter(v => !v.brigade || v.brigade === me.name) : visits });
    }
    if (a === 'obj') {
      let hist = (await db.prepare("SELECT id, datums, statuss, laiks, sakums, izpilditajs, foto, foto_pirms, iemesls, piezime, parcelts, avots, apraksts, izpilde, brigade, dati, cena, cena_st FROM darz_visit WHERE anorm = ? AND statuss != 'atcelts' ORDER BY datums DESC LIMIT 60").bind(anorm(b.anorm || b.adrese)).all()).results || [];
      if (me.company) hist = hist.filter(v => !v.brigade || v.brigade === me.name);   // SIA redz tikai savus darbus
      const ck = await chkOf(db, KEY, hist.map(h => h.id)); hist.forEach(h => { if (ck[h.id]) h.checks = ck[h.id]; });
      return out({ ok: true, hist });
    }
    if (a === 'reopen') {   // «nevar» → atpakaļ maršrutā
      need('vaditajs');
      await db.prepare("UPDATE darz_visit SET statuss = 'plan', iemesls = '' WHERE id = ? AND statuss = 'cant'").bind(String(b.id || '')).run();
      return out({ ok: true });
    }
    if (a === 'geo') { need('vaditajs'); return out(Object.assign({ ok: true }, await geocode(db, 12))); }
    if (a === 'saveObj') {
      need('vaditajs');
      const OLD = {}; ((await db.prepare('SELECT s.anorm, s.brigade, s.aktivs, o.adrese FROM darz_obj s JOIN objects o ON o.anorm = s.anorm').all()).results || []).forEach(r => OLD[r.anorm] = r);
      const list = (Array.isArray(b.objs) ? b.objs : [b]).slice(0, 500), st = [], C = await cfgOf(db);
      for (const o of list) {
        const k = anorm(o.adrese || o.anorm); if (!k) continue;
        await objinfo.mlKeep(db, 'darz', k, o);   // pakalpojuma laukus labo tikai Mājas lietā
        st.push(db.prepare('INSERT INTO obj_info (anorm, darz) VALUES (?, 1) ON CONFLICT(anorm) DO UPDATE SET darz = 1').bind(k));   // grafikā = pakalpojums ieslēgts
        const act = !(o.aktivs === false || o.aktivs === 0), br = String(o.brigade || '').slice(0, 80);
        st.push(db.prepare('INSERT INTO darz_obj (anorm, qty, intervals, aktivs, brigade, piezime, veidi, dati) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET qty = excluded.qty, intervals = excluded.intervals, aktivs = excluded.aktivs, brigade = excluded.brigade, piezime = excluded.piezime, veidi = excluded.veidi, dati = excluded.dati')
          .bind(k, Math.max(0, Math.min(1e6, +o.qty || 0)), Math.max(1, Math.min(MAX_INT, Math.round(+o.intervals || C.interval))), act ? 1 : 0, br, String(o.piezime || '').slice(0, 300),
            (Array.isArray(o.veidi) ? o.veidi : String(o.veidi || '').split(',')).map(x => String(x).trim()).filter(x => (C.veidi || []).indexOf(x) !== -1).join(','), JSON.stringify(cleanObj(o.dati))));
        st.push(act ? db.prepare("UPDATE darz_visit SET brigade = ? WHERE anorm = ? AND statuss = 'plan'").bind(br, k) : db.prepare("DELETE FROM darz_visit WHERE anorm = ? AND statuss = 'plan' AND avots != 'pieteikums'").bind(k));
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
      await db.batch([db.prepare("INSERT INTO darz_visit (id, anorm, adrese, datums, brigade, avots, termins, steidzami, apraksts, dati, prio, pieteica, laiks_no, laiks_lidz, izveidots) VALUES (?, ?, ?, ?, ?, 'pieteikums', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, k, o.adrese, d, String(b.brigade || '').slice(0, 80), term, b.steidzami ? 1 : 0, String(b.apraksts || '').slice(0, 500), JSON.stringify(cleanReq(b.dati)), b.steidzami ? 1 : 0, me.name, String(b.laiksNo || C.laiksNo || '').slice(0, 5), String(b.laiksLidz || C.laiksLidz || '').slice(0, 5), nowStr()),
        log(db, me.name + ' pieteica: ' + o.adrese + ' (' + lvD(d) + (b.steidzami ? ', steidzami' : '') + ')')]);
      if (b.steidzami) push(X, env, async () => { const who = await personNames(env, [String(b.brigade || '')]); await notify(env, who.length ? who.concat(await managers(env, KEY)) : await managers(env, KEY), { title: '⚡ Steidzami · ' + NAME, body: o.adrese + (b.apraksts ? ' — ' + String(b.apraksts).slice(0, 80) : '') + ' (' + me.name + ')', url: '/sh/#darz', urgent: true }); });
      return out({ ok: true, id });
    }
    if (a === 'editReq') {   // pieteikuma vai izbraukuma datums, laiks, izpildītājs
      need('vaditajs');
      const v = await db.prepare('SELECT * FROM darz_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v || v.statuss === 'done') throw new Error('Nav atrasts vai jau izpildīts');
      const d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') ? b.datums : v.datums, hmv = (x, y) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x || '')) ? x : y;
      await db.batch([db.prepare('UPDATE darz_visit SET datums = ?, laiks_no = ?, laiks_lidz = ?, brigade = ?, apraksts = ?, steidzami = ? WHERE id = ?')
        .bind(d, hmv(b.laiksNo, v.laiks_no), hmv(b.laiksLidz, v.laiks_lidz), b.brigade != null ? String(b.brigade).slice(0, 80) : v.brigade, b.apraksts != null ? String(b.apraksts).slice(0, 500) : v.apraksts, b.steidzami != null ? (b.steidzami ? 1 : 0) : v.steidzami, v.id)]);
      { const n = await db.prepare('SELECT * FROM darz_visit WHERE id = ?').bind(v.id).first() || v;   // G3 kas ko mainīja
        await audit(db, me.name, NAME, v.adrese, [['Datums', v.datums, n.datums], ['Laiks', (v.laiks_no || '') + '–' + (v.laiks_lidz || ''), (n.laiks_no || '') + '–' + (n.laiks_lidz || '')], ['Izpildītājs', v.brigade, n.brigade], ['Apraksts', v.apraksts, n.apraksts], ['Steidzami', v.steidzami ? 'jā' : 'nē', n.steidzami ? 'jā' : 'nē']].filter(x => String(x[1]) !== String(x[2]))); }
      return out({ ok: true });
    }
    if (a === 'start') {
      need('izpilditajs');
      const v = await db.prepare('SELECT id, sakums, brigade FROM darz_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v) throw new Error('Nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (!v.sakums) await db.batch([db.prepare('UPDATE darz_visit SET sakums = ?, izpilditajs = ? WHERE id = ?').bind(nowStr().slice(11), (me.who || me.name), v.id)]);
      return out({ ok: true });
    }
    if (a === 'report') {   // mēneša kopsavilkums (rēķinam)
      need('vaditajs');
      const ym = String(b.ym || today().slice(0, 7)).slice(0, 7);
      const rows = (await db.prepare("SELECT id, adrese, datums, izpilditajs, brigade, sakums, laiks, izpilde, avots, cena, cena_st, dati FROM darz_visit WHERE statuss = 'done' AND substr(datums, 1, 7) = ? ORDER BY datums").bind(ym).all()).results || [];
      return out({ ok: true, rows: me.company ? rows.filter(r => !r.brigade || r.brigade === me.name) : rows });
    }
    if (a === 'notice') {   // iedzīvotāji paziņoti (stāvvietām)
      need('vaditajs');
      await db.batch([db.prepare('UPDATE darz_visit SET pazinots = ? WHERE id = ?').bind(b.undo ? '' : today() + ' ' + me.name, String(b.id || ''))]);
      return out({ ok: true });
    }
    if (a === 'done' || a === 'cant') {
      need('izpilditajs');
      const v = await db.prepare('SELECT * FROM darz_visit WHERE id = ?').bind(String(b.id || '')).first();
      if (v) await assertOpen(db, v.datums);   // slēgts mēnesis
      if (!v) throw new Error('Nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (v.statuss === 'done') return out({ ok: true, already: true });
      if (v.cena_st && v.cena_st !== 'ok') throw new Error(v.statuss === 'atcelts' ? 'Pieteikums atcelts' : 'Cena vēl nav saskaņota');
      if (a === 'cant' && v.cena_st) throw new Error('Cenas pieteikumu nevar pārcelt — rakstiet komentārā');
      if (a === 'done') {
        const C = Object.assign({}, await cfgOf(db), v.cena_st ? { photoReq: true } : {}), photos = (b.photos || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
        const before = (b.photosBefore || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
        if (C.photoBefore && !before.length && !v.foto_pirms) throw new Error('Pievienojiet bildi pirms darba');
        if (C.photoReq && !photos.length) throw new Error('Pievienojiet bildi pēc darba');
        const ov = await db.prepare('SELECT * FROM darz_obj WHERE anorm = ?').bind(v.anorm).first().catch(() => null), vd = (() => { try { return JSON.parse(v.dati || '{}').veidi || []; } catch (e) { return []; } })();
        const ck = await chkTake(db, KEY, v.id, me.who || me.name, b.checks, vd.concat(String((ov && ov.veidi) || '').split(',').map(x => x.trim()).filter(Boolean)));   // G1 — obligātie punkti bloķē
        const ids = photos.length ? await X.savePhotos({ datums: v.datums, adrese: NAME + ' · ' + v.adrese }, photos) : [];
        const idsB = before.length ? await X.savePhotos({ datums: v.datums, adrese: NAME + ' · pirms · ' + v.adrese }, before) : [];
        await db.batch([db.prepare("UPDATE darz_visit SET statuss = 'done', datums = ?, laiks = ?, sakums = CASE WHEN sakums = '' THEN ? ELSE sakums END, izpilditajs = ?, foto = ?, foto_pirms = CASE WHEN ? = '' THEN foto_pirms ELSE ? END, piezime = ?, izpilde = ? WHERE id = ?")
          .bind(kadOf(b).d, kadOf(b).t, String(b.sakums || '').slice(0, 5), (me.who || me.name), ids.join(','), idsB.join(','), idsB.join(','), String(b.piezime || '').slice(0, 300), JSON.stringify(cleanDone(b.izpilde)), v.id)].concat(ck ? [ck] : []));
      } else {
        const why = String(b.iemesls || 'Nepaspēja').slice(0, 60), C = await cfgOf(db), wx = (await kv(db, 'wx')) || {};
        const d = nextDay(addDays(v.datums > today() ? v.datums : today(), 1), C, wx);
        await db.batch([db.prepare('UPDATE darz_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, iemesls = ?, izpilditajs = ? WHERE id = ?').bind(d, why, (me.who || me.name), v.id),
          log(db, v.adrese + ' → ' + lvD(d) + ' (' + why.toLowerCase() + ', ' + me.name + ')')]);
        await audit(db, me.who || me.name, NAME, v.adrese, ['Datums (nevar: ' + why + ')', v.datums, d]);
        push(X, env, async () => notify(env, (await managers(env, KEY)).filter(n => n !== me.name), { title: NAME + ' · nevar', body: v.adrese + ': ' + why + ' (' + me.name + ') → ' + lvD(d), url: '/sh/#darz' }));
      }
      return out(Object.assign({ ok: true }, await schedule(db)));
    }
    /* ---------- Cenu pieteikumi: pieteikums ar bildēm pirms → SIA dod cenu → pieteicējs/admins saskaņo → izpilde ar bildi pēc ---------- */
    if (a === 'pieteikt') {
      need('vaditajs');
      const k = anorm(b.adrese); const o = k && await db.prepare('SELECT o.adrese, s.brigade FROM objects o LEFT JOIN darz_obj s ON s.anorm = o.anorm WHERE o.anorm = ?').bind(k).first(); if (!o) throw new Error('Izvēlieties adresi no saraksta');
      const veidi = darbi(b.veidi).filter(v => REQ_VEIDI.indexOf(v) !== -1); if (!veidi.length) throw new Error('Izvēlieties, kas jādara');
      const before = (b.photosBefore || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 6); if (!before.length) throw new Error('Pievienojiet bildi pirms');
      const apr = str(b.apraksts, 500); if (veidi.indexOf('Cits') !== -1 && apr.length < 3) throw new Error('Aprakstiet, kas jādara');
      const crews = await crewsOf(db), br = crews.indexOf(str(b.brigade, 80)) !== -1 ? str(b.brigade, 80) : (o.brigade && crews.indexOf(o.brigade) !== -1 ? o.brigade : (crews.length === 1 ? crews[0] : ''));
      const t = today(), id = uid(), ids = await X.savePhotos({ datums: t, adrese: NAME + ' · pirms · ' + o.adrese }, before);
      await db.batch([db.prepare("INSERT INTO darz_visit (id, anorm, adrese, datums, brigade, avots, apraksts, dati, pieteica, foto_pirms, cena_st, izveidots) VALUES (?, ?, ?, ?, ?, 'pieteikums', ?, ?, ?, ?, 'cena', ?)")
        .bind(id, k, o.adrese, t, br, apr, JSON.stringify({ veidi, materiali: [] }), me.who || me.name, ids.join(','), nowStr()), log(db, me.name + ' pieteica (cena): ' + o.adrese + ' — ' + veidi.join(', '))]);
      push(X, env, async () => notify(env, await personNames(env, br ? [br] : crews), { title: NAME + ' · ' + 'jādod cena', body: o.adrese + ' — ' + veidi.join(', ') + (apr ? ' · ' + apr.slice(0, 80) : ''), url: '/sh/#darz' }));
      return out({ ok: true, id });
    }
    if (a === 'cena' || a === 'cenaOk' || a === 'reqCancel') {
      const v = await db.prepare('SELECT * FROM darz_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v || !v.cena_st) throw new Error('Nav atrasts — atjaunojiet');
      if (v.statuss !== 'plan') throw new Error(v.statuss === 'done' ? 'Jau izpildīts' : 'Pieteikums atcelts');
      if (a === 'cena') {
        need('izpilditajs');
        if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
        if (v.cena_st === 'ok') throw new Error('Cena jau apstiprināta');
        const c = Math.round((+String(b.cena || '').replace(',', '.') || 0) * 100) / 100; if (!(c > 0 && c <= 1e6)) throw new Error('Ierakstiet cenu');
        const lidz = /^\d{4}-\d{2}-\d{2}$/.test(b.lidz || '') && b.lidz >= today() ? b.lidz : ''; if (!lidz) throw new Error('Izvēlieties datumu «Izdarīs līdz»');
        await db.batch([db.prepare("UPDATE darz_visit SET cena = ?, cena_lidz = ?, cena_kas = ?, cena_st = 'gaida', termins = ?, brigade = CASE WHEN brigade = '' THEN ? ELSE brigade END WHERE id = ?")
          .bind(c, lidz, me.who || me.name, lidz, me.company ? me.name : '', v.id), log(db, (me.who || me.name) + ' cena ' + c + ' €: ' + v.adrese)]);
        push(X, env, async () => notify(env, [...new Set([v.pieteica].concat(await managers(env, KEY)))].filter(n => n && n !== me.name), { title: NAME + ' · saskaņot cenu', body: v.adrese + ': ' + c + ' € (' + me.name + ')', url: '/sh/#darz' }));
        return out({ ok: true });
      }
      need('vaditajs');
      if (role !== 'admin' && v.pieteica !== (me.who || me.name) && v.pieteica !== me.name) throw new Error('To var tikai pieteicējs vai administrators');
      if (a === 'reqCancel') {
        await db.batch([db.prepare("UPDATE darz_visit SET statuss = 'atcelts', iemesls = ? WHERE id = ?").bind(str(b.iemesls, 120) || 'Atcelts', v.id), log(db, me.name + ' atcēla pieteikumu: ' + v.adrese)]);
        return out({ ok: true });
      }
      if (v.cena_st !== 'gaida') throw new Error('Cena vēl nav iesniegta');
      if (b.ok) {
        await db.batch([db.prepare("UPDATE darz_visit SET cena_st = 'ok', cena_apst = ?, cena_piez = '' WHERE id = ?").bind((me.who || me.name) + ' · ' + nowStr(), v.id), log(db, me.name + ' apstiprināja ' + v.cena + ' €: ' + v.adrese)]);
        await audit(db, me.who || me.name, NAME, v.adrese, [['Cena (apstiprināta)', '', v.cena + ' €']]);
        push(X, env, async () => notify(env, await personNames(env, [v.brigade, v.cena_kas]), { title: NAME + ' · cena apstiprināta', body: v.adrese + ': ' + v.cena + ' € — var darīt', url: '/sh/#darz' }));
      } else {
        const why = 'Noraidīta ' + v.cena + ' €' + (b.piezime ? ' · ' + str(b.piezime, 200) : '');
        await db.batch([db.prepare("UPDATE darz_visit SET cena_st = 'cena', cena = 0, cena_piez = ? WHERE id = ?").bind(why, v.id), log(db, me.name + ' noraidīja cenu: ' + v.adrese)]);
        push(X, env, async () => notify(env, await personNames(env, [v.brigade, v.cena_kas]), { title: NAME + ' · cena noraidīta', body: v.adrese + ': ' + why, url: '/sh/#darz' }));
      }
      return out({ ok: true });
    }
    if (a === 'stats') {   // gada statistika (cenu pieteikumi)
      const y = /^\d{4}$/.test(String(b.y || '')) ? String(b.y) : today().slice(0, 4);
      let rows = (await db.prepare("SELECT id, anorm, adrese, datums, brigade, dati, cena, foto, foto_pirms, pieteica, izpilditajs FROM darz_visit WHERE statuss = 'done' AND cena_st = 'ok' AND substr(datums, 1, 4) = ? ORDER BY datums").bind(y).all()).results || [];
      let wait = (await db.prepare("SELECT id, brigade FROM darz_visit WHERE statuss = 'plan' AND cena_st IN ('cena', 'gaida')").all()).results || [];
      const yrs = ((await db.prepare("SELECT DISTINCT substr(datums, 1, 4) y FROM darz_visit WHERE cena_st != '' ORDER BY y DESC").all()).results || []).map(r => r.y);
      if (me.company) { rows = rows.filter(v => !v.brigade || v.brigade === me.name); wait = wait.filter(v => !v.brigade || v.brigade === me.name); }
      return out({ ok: true, y, rows, gaida: wait.length, years: yrs });
    }
    if (a === 'saveCfg') {
      need('admin'); const c = b.cfg || {}, C = await cfgOf(db), n = Object.assign({}, C);
      const num = (k, lo, hi) => { if (c[k] != null && c[k] !== '' && !isNaN(+c[k])) n[k] = Math.max(lo, Math.min(hi, +c[k])); };
      if (typeof c.photoBefore === 'boolean') n.photoBefore = c.photoBefore;
      ['laiksNo', 'laiksLidz'].forEach(k => { if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(c[k] || ''))) n[k] = c[k]; });
      if (typeof c.zina === 'string' && c.zina.trim()) n.zina = c.zina.trim().slice(0, 800);
      num('rainMm', 0, 99); num('wetDays', 0, 3); num('maxQty', 1, 1e6); num('interval', 1, MAX_INT); num('frostC', -50, 20); num('noticeDays', 0, 30);
      ['wetDays', 'interval', 'noticeDays'].forEach(k => n[k] = Math.round(n[k]));
      if (typeof c.photoReq === 'boolean') n.photoReq = c.photoReq;
      if (Array.isArray(c.workdays) && c.workdays.length) n.workdays = c.workdays.map(Number).filter(x => x >= 1 && x <= 7);
      if (Array.isArray(c.season) && /^\d\d-\d\d$/.test(c.season[0]) && /^\d\d-\d\d$/.test(c.season[1])) n.season = c.season;
      if (Array.isArray(c.veidi)) { const v = c.veidi.map(x => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 12); if (v.length) n.veidi = v; }
      if (c.men && typeof c.men === 'object') n.men = cleanMen(c.men);
      await db.batch([kvSet(db, 'darz:cfg', n)]);
      await audit(db, me.name, NAME, 'Noteikumi', [['Sezonas kalendārs', JSON.stringify(C.men || {}), JSON.stringify(n.men || {})], ['Intervāls', C.interval, n.interval]].filter(x => String(x[1]) !== String(x[2])));
      return out(Object.assign({ ok: true, cfg: n }, await schedule(db)));
    }
    if (a === 'replan') { need('vaditajs'); await fetchWx(db).catch(() => 0); return out(Object.assign({ ok: true }, await schedule(db))); }
    if (a === 'chkSave') { need('admin'); return out({ ok: true, checklist: await chkSave(db, KEY, NAME, me.name, b.list) }); }
    if (a === 'thread' || a === 'threadAdd') { const v = await db.prepare('SELECT id, adrese, datums, brigade, izpilditajs FROM darz_visit WHERE id = ?').bind(String(b.id || '')).first(); return out(Object.assign({ ok: true }, await threadApi(env, X, KEY, NAME, v, me, ROLE_W[role] || 0, b))); }
    if (a === 'claim' || a === 'claimFix') return out(Object.assign({ ok: true }, await claimApi(env, X, KEY, NAME, 'darz_visit', me, ROLE_W[role] || 0, b), { claims: await claimsOf(db, KEY, me) }));   // E3 pretenzijas
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) { return out({ ok: false, error: e.message || String(e) }); }
}
