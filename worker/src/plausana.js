/* SH | Zāles pļaušana — grafiks, kas veidojas pats (intervāls, slodze, lietus, nepaspētie), izpilde ar bildi. © VAITKEVIX
 * Maršruts POST /pl  { pin, action, … }.  Lomas portālā: perms.pl = admin | vaditajs | izpilditajs.
 * Objekti un grupas — no portāla (tabulas objects, groups); pļaušanai savas tabulas pl_obj, pl_visit, pl_log. */
import * as objinfo from './objinfo.js';
import { claimsOf, claimApi } from './pretenzijas.js';
import { personByPin, companyBy } from './portal.js';
import { assertOpen } from './util.js';
import { groupsOf } from './master.js';
import { notify, managers, personNames } from './webpush.js';
import { audit } from './audit.js';
import { chkList, chkSave, chkTake, chkOf } from './checklist.js';
import { threadCounts, threadApi } from './thread.js';
import * as mlreq from './mlreq.js';
import { send as mailSend, valid as mailValid } from './mail.js';
import { aiCall, aiJson, aiLimit } from './ai.js';

const TZ = 'Europe/Riga';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const out = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: Object.assign({ 'Content-Type': 'application/json;charset=utf-8' }, CORS) });
const fmtD = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtT = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const today = () => fmtD.format(new Date());
const nowStr = () => fmtT.format(new Date()).replace(',', '').slice(0, 16);
export const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const dow = (d) => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };   // 1 = P … 7 = Sv
const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);
const anorm = (s) => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const lvD = (d) => { const [y, m, dd] = d.split('-'); return +dd + '.' + m + '.'; };

export const DEF_CFG = { rainMm: 3, wetDays: 1, maxM2: 6000, workdays: [1, 2, 3, 4, 5], interval: 10, season: ['04-15', '10-15'], photoReq: true, crews: [], m2Person: 4000, askRain: true, bojMail: '', bojName: '' };
/* Objekti, kurus pļaušanas grafiks neņem vērā (lietotāja lēmums 2026-12-08). Dati paliek — tikai neplāno. */
export const EXCL = (a) => /^ganibu dambis\b/.test(String(a || ''));
/* Brigādes ar savu jaudu: [{ n: '1. brigāde', m2: 5000 }]; objekti bez brigādes vai ar nezināmu — kopējā slodze maxM2 (kā līdz šim) */
const cleanCrews = (L) => (Array.isArray(L) ? L : []).map(c => ({ n: String((c && c.n) || '').trim().slice(0, 60), m2: Math.max(100, Math.min(1e6, Math.round(+(c && c.m2) || 0))) })).filter(c => c.n && c.m2).slice(0, 20);

async function kv(db, k) { const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); try { return r ? JSON.parse(r.v) : null; } catch (e) { return null; } }
const kvSet = (db, k, v) => db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind(k, JSON.stringify(v));
async function cfgOf(db) { return Object.assign({}, DEF_CFG, (await kv(db, 'pl:cfg')) || {}); }
const log = (db, t) => db.prepare('INSERT INTO pl_log (laiks, teksts) VALUES (?, ?)').bind(nowStr(), String(t).slice(0, 300));

/* Nākamā darba diena bez lietus / slapja zāliena, sākot ar «from» */
export function nextDay(from, cfg, rain) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  const wet = (d) => { for (let i = 0; i <= C.wetDays; i++) if ((rain[addDays(d, -i)] || 0) >= C.rainMm) return true; return false; };
  let d = from; for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (C.workdays.indexOf(dow(d)) !== -1 && !wet(d)) return d;
  return from;
}

/* ---------- Grafika aprēķins (tīra funkcija — testējama bez D1) ----------
 * objs: [{anorm, adrese, m2, intervals, brigade}], visits: [{id, anorm, datums, statuss, prio}], rain: {datums: mm}
 * atgriež { moves: [{id, datums, why}], adds: [{anorm, adrese, datums, brigade}] } */
export function plan(objs, visits, cfg, rain, t, days) {
  const C = Object.assign({}, DEF_CFG, cfg || {});
  const dayCap = {}, skip = new Set(), crewD = new Set();   // brigādes diena: cilvēki × m² uz cilvēku; «Nē, pārcelt» → diena izlaista
  (days || []).forEach(x => { const k = x.datums + '|' + (x.brigade || ''); crewD.add(x.brigade || ''); if (!x.plauj) skip.add(k); else if (+x.cilveki > 0) dayCap[k] = +x.cilveki * (+C.m2Person || 4000); });
  const wet = (d) => { for (let i = 0; i <= C.wetDays; i++) if ((rain[addDays(d, -i)] || 0) >= C.rainMm) return true; return false; };
  const inSeason = (d) => { const md = d.slice(5); return md >= C.season[0] && md <= C.season[1]; };
  const okDay0 = (d) => C.workdays.indexOf(dow(d)) !== -1 && !wet(d);
  const m2Of = {}, brOf = {}, cap = {}; objs.forEach(o => { m2Of[o.anorm] = +o.m2 || 0; brOf[o.anorm] = o.brigade || ''; });
  cleanCrews(C.crews).forEach(c => cap[c.n] = c.m2);
  const bk = (a) => cap[brOf[a]] || (brOf[a] && crewD.has(brOf[a])) ? brOf[a] : '';   // slodzes «grozs»: brigāde ar savu jaudu vai kopējais
  const lim = (b, d) => dayCap[d + '|' + b] || (b ? cap[b] || C.maxM2 : C.maxM2);
  const okDay = (d, a) => okDay0(d) && !(a != null && skip.has(d + '|' + bk(a)));
  const load = {}; const addLoad = (d, a) => { const k = d + '|' + bk(a); load[k] = (load[k] || 0) + (m2Of[a] || 0); }; const subLoad = (d, a) => { const k = d + '|' + bk(a); load[k] = (load[k] || 0) - (m2Of[a] || 0); };
  const firstDay = (from, need, a) => { const b = bk(a); let d = from; for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (okDay(d, a) && (load[d + '|' + b] || 0) + need <= lim(b, d)) return d;
    d = from; for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (okDay(d, a)) return d; return from; };   // pārpildīts → vismaz darba diena
  const moves = [], adds = [];
  const plans = visits.filter(v => v.statuss === 'plan');
  // 1) nepaspētie no pagātnes → nākamā derīgā diena, pirmie rindā (kavēts)
  plans.filter(v => v.datums >= t).forEach(v => addLoad(v.datums, v.anorm));   // jau plānotie — slodze pirms pārcelšanas
  plans.filter(v => v.datums < t).sort((a, b) => a.datums.localeCompare(b.datums)).forEach(v => {
    let d = t; for (let i = 0; i < 60 && !okDay(d, v.anorm); i++) d = addDays(d, 1);   // kavētie — nākamajā darba dienā saraksta augšā (bez slodzes limita)
    moves.push({ id: v.id, datums: d, why: 'nepaspēts ' + lvD(v.datums), kav: v.datums }); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  // 2) lietus / slapjš zāliens tuvākajās dienās → nākamā sausā
  plans.filter(v => v.datums >= t && v.datums <= addDays(t, 3) && !okDay(v.datums, v.anorm) && C.workdays.indexOf(dow(v.datums)) !== -1).forEach(v => {
    const d = firstDay(addDays(v.datums, 1), m2Of[v.anorm] || 0, v.anorm); moves.push({ id: v.id, datums: d, why: 'lietus ' + lvD(v.datums) }); subLoad(v.datums, v.anorm); v.datums = d; v.prio = 1; addLoad(d, v.anorm); });
  // 3) jauni izbraukumi objektiem bez nākotnes plāna — no pēdējās īstās pļaušanas + intervāls
  const sched = visits.filter(v => v.avots !== 'pieteikums');   // vienreizēji pieteikumi intervālu neietekmē
  const lastDone = {}; sched.filter(v => v.statuss === 'done').forEach(v => { if (!lastDone[v.anorm] || v.datums > lastDone[v.anorm]) lastDone[v.anorm] = v.datums; });
  const hasPlan = new Set(sched.filter(v => v.statuss === 'plan' && v.datums >= t).map(v => v.anorm));
  objs.filter(o => (+o.m2 > 0) && !hasPlan.has(o.anorm))
    .map(o => ({ o, due: lastDone[o.anorm] ? addDays(lastDone[o.anorm], +o.intervals || C.interval) : t }))
    .sort((a, b) => a.due.localeCompare(b.due))
    .forEach(({ o, due }) => {
      let from = due < t ? t : due;
      if (!inSeason(from)) { const y = from.slice(0, 4), s = y + '-' + C.season[0]; if (from < s) from = s; else return; }
      const d = firstDay(from, +o.m2, o.anorm); adds.push({ anorm: o.anorm, adrese: o.adrese, datums: d, brigade: o.brigade || '' }); addLoad(d, o.anorm);
    });
  return { moves, adds };
}

export async function schedule(db) {
  const C = await cfgOf(db), t = today(), rain = (await kv(db, 'pl:rain')) || {};
  const objs = (await db.prepare('SELECT p.anorm, o.adrese, p.m2, p.intervals, p.brigade FROM pl_obj p JOIN objects o ON o.anorm = p.anorm WHERE p.aktivs = 1').all()).results || [];
  const visits = (await db.prepare("SELECT id, anorm, datums, statuss, prio, avots FROM pl_visit WHERE statuss = 'plan' OR (statuss = 'done' AND datums >= ?)").bind(addDays(t, -120)).all()).results || [];
  const days = (await db.prepare('SELECT datums, brigade, cilveki, plauj FROM pl_day WHERE datums >= ?').bind(t).all().catch(() => ({ results: [] }))).results || [];
  const r = plan(objs.filter(o => !EXCL(o.anorm)), visits.filter(v => !EXCL(v.anorm)), C, rain, t, days), st = [];
  const adrOf = {}; objs.forEach(o => adrOf[o.anorm] = o.adrese); const vOf = {}; visits.forEach(v => vOf[v.id] = v);
  r.moves.forEach(m => { st.push(db.prepare("UPDATE pl_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, kavets = CASE WHEN kavets = '' THEN ? ELSE kavets END WHERE id = ?").bind(m.datums, m.kav || '', m.id));
    st.push(log(db, (adrOf[(vOf[m.id] || {}).anorm] || 'Adrese') + ' → ' + lvD(m.datums) + ' (' + m.why + ')')); });
  r.adds.forEach(a => st.push(db.prepare('INSERT INTO pl_visit (id, anorm, adrese, datums, brigade, izveidots) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), a.anorm, a.adrese, a.datums, a.brigade, nowStr())));
  if (st.length) await db.batch(st);
  return { moved: r.moves.length, added: r.adds.length };
}

/* Lietus prognoze (Open-Meteo, bez atslēgas) — Rīga; mm pa dienām */
export async function fetchRain(db) {
  const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=56.95&longitude=24.11&daily=precipitation_sum&timezone=Europe%2FRiga&past_days=2&forecast_days=5');
  if (!r.ok) throw new Error('Open-Meteo ' + r.status);
  const j = await r.json(), m = {};
  (j.daily && j.daily.time || []).forEach((d, i) => m[d] = +(j.daily.precipitation_sum[i] || 0));
  await db.batch([kvSet(db, 'pl:rain', m)]);
  return m;
}
/* Koordinātas no adreses (OpenStreetMap Nominatim, ≤ 1 pieprasījums sekundē) — tikai pļaušanas objektiem bez koordinātām */
function geoQuery(adr) {
  let a = String(adr || '').trim(), city = 'Rīga';
  if (/^\s*j\s*\|/i.test(a)) city = 'Jūrmala';
  a = a.replace(/^\s*(j|vn[iī])\s*\|\s*/i, '').replace(/,?\s*latvija.*$/i, '').replace(/,?\s*lv-?\d{4}\b/i, '');
  a = a.replace(/(\d+[a-z]?)\s*,\s*\d+[a-z]?(\s*,\s*\d+[a-z]?)*/i, '$1').replace(/\s+k-\d+/i, '');   // «4, 6» → «4»; korpusus nost
  if (!/r[iī]ga|j[uū]rmala|mārupe|marupe|ķekava|kekava|salaspils|ādaži|adazi/i.test(a)) a += ', ' + city;
  return a + ', Latvija';
}
export async function geocode(db, max) {
  const L = (await db.prepare("SELECT p.anorm, o.adrese FROM pl_obj p JOIN objects o ON o.anorm = p.anorm WHERE p.aktivs = 1 AND p.m2 > 0 AND p.lat IS NULL LIMIT ?").bind(max || 10).all()).results || [];
  let ok = 0, miss = 0;
  for (const o of L) {
    try {
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=lv&q=' + encodeURIComponent(geoQuery(o.adrese)), { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'SH-plausana/1.0 (+https://vaitkevix.cloud/sh/)', 'Accept-Language': 'lv' } });
      const j = r.ok ? await r.json() : [];
      if (j && j[0]) { await db.prepare('UPDATE pl_obj SET lat = ?, lng = ? WHERE anorm = ?').bind(+j[0].lat, +j[0].lon, o.anorm).run(); ok++; }
      else { await db.prepare('UPDATE pl_obj SET lat = 0, lng = 0 WHERE anorm = ?').bind(o.anorm).run(); miss++; }
    } catch (e) { break; }
    await new Promise(res => setTimeout(res, 1100));
  }
  const left = (await db.prepare('SELECT COUNT(*) n FROM pl_obj WHERE aktivs = 1 AND m2 > 0 AND lat IS NULL').first()).n;
  return { found: ok, notFound: miss, left };
}

/* Cron: reizi dienā no 05:00 (Rīgas laiks) — prognoze + grafiks */
export async function plCron(env) {
  const db = env.DB, t = today(), h = +fmtT.format(new Date()).slice(11, 13);
  if (h < 5 || (await kv(db, 'pl:ran')) === t) return;
  await fetchRain(db).catch(e => console.error('pl rain', e));
  await schedule(db);
  await db.batch([kvSet(db, 'pl:ran', t)]);   // atzīme PĒC veiksmīga grafika
  await geocode(db, 20).catch(e => console.error('pl geo', e));
}

/* «Nē, pārcelt» pēc lietus: šīs brigādes dienas izbraukumus izliek nākamajās dienās. AI (ai.js) izvēlas secību/dienas no atļautajām
   (darba diena, bez lietus, brīvā jauda); ko AI nedod vai dod nederīgi — paliek grafikam (schedule) kā līdz šim. Datus nedzēš. */
async function rainMove(env, db, d, br) {
  const C = await cfgOf(db), rain = (await kv(db, 'pl:rain')) || {};
  const V = ((await db.prepare("SELECT v.id, v.anorm, v.adrese, v.brigade, v.kavets, v.steidzami, p.m2 FROM pl_visit v LEFT JOIN pl_obj p ON p.anorm = v.anorm WHERE v.datums = ? AND v.statuss = 'plan'").bind(d).all()).results || [])
    .filter(v => (v.brigade || '') === br || (!br));
  if (!V.length) return { moved: 0 };
  const wet = (x) => { for (let i = 0; i <= C.wetDays; i++) if ((rain[addDays(x, -i)] || 0) >= C.rainMm) return true; return false; };
  const crew = cleanCrews(C.crews).find(c => c.n === br), capD = crew ? crew.m2 : C.maxM2, days = [];
  for (let i = 1, x = addDays(d, 1); i <= 14 && days.length < 6; i++, x = addDays(x, 1)) if (C.workdays.indexOf(dow(x)) !== -1 && !wet(x)) {
    const used = (await db.prepare("SELECT COALESCE(SUM(p.m2), 0) s FROM pl_visit v LEFT JOIN pl_obj p ON p.anorm = v.anorm WHERE v.datums = ? AND v.statuss = 'plan' AND v.brigade = ?").bind(x, br).first()).s || 0;
    days.push({ d: x, free: Math.max(0, capD - used), mm: +(rain[x] || 0) }); }
  if (!days.length) return { moved: 0 };
  let pick = null;
  try {
    await aiLimit(db, 'pl', 40);
    const sys = 'Tu plāno zāles pļaušanas grafiku. Atbildi TIKAI ar JSON {"moves":[{"id":"…","d":"YYYY-MM-DD"}]}. Katram izbraukumam izvēlies dienu tikai no dotā saraksta. ' +
      'Kavētos un steidzamos liec pirmajā dienā. Dienā kopā m² nedrīkst pārsniegt «free». Lielus objektus izkārto vienmērīgi.';
    const prompt = JSON.stringify({ visits: V.map(v => ({ id: v.id, adrese: v.adrese, m2: Math.round(+v.m2 || 0), kavets: !!v.kavets, steidzami: !!v.steidzami })), days });
    const j = aiJson(await aiCall(env, sys, prompt, 800));
    if (j && Array.isArray(j.moves)) pick = j.moves;
  } catch (e) { pick = null; }
  const ok = {}, free = {}; days.forEach(x => free[x.d] = x.free); const byId = {}; V.forEach(v => byId[v.id] = v);
  (pick || []).forEach(m => { const v = m && byId[m.id]; if (!v || ok[v.id] || free[m.d] == null) return; const need = +v.m2 || 0; if (need > free[m.d] && free[m.d] < capD) return; free[m.d] -= need; ok[v.id] = m.d; });
  if (!pick) V.slice().sort((a, b) => (!!b.kavets - !!a.kavets) || (b.steidzami - a.steidzami)).forEach(v => { const need = +v.m2 || 0; const x = days.find(z => free[z.d] >= need) || days[0]; free[x.d] -= need; ok[v.id] = x.d; });
  const st = []; Object.keys(ok).forEach(id => { st.push(db.prepare("UPDATE pl_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, iemesls = 'Lietus' WHERE id = ? AND statuss = 'plan'").bind(ok[id], id));
    st.push(log(db, byId[id].adrese + ' → ' + lvD(ok[id]) + ' (lietus' + (pick ? ', AI' : '') + ')')); });
  const n = Object.keys(ok).length, info = { d, brigade: br, n, ai: !!pick };
  st.push(kvSet(db, 'pl:replan', info)); if (st.length) await db.batch(st);
  return info;
}

/* ---------- API ---------- */
const ROLE_W = { admin: 3, vaditajs: 2, izpilditajs: 1, skatitajs: 0 };
/* Bezsaistē atzīmēts: izpildes laiks no telefona (kad), ja ≤3 dienas vecs un nav nākotnē; citādi tagad */
const kadOf = (b) => { const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String((b && b.kad) || '')), t = today(); return m && m[1] <= t && m[1] >= addDays(t, -3) ? { d: m[1], t: m[2] } : { d: t, t: nowStr().slice(11) }; };
export async function plausana(request, env, X) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  let b = {}; try { b = await request.json(); } catch (e) { return out({ ok: false, error: 'Nederīgs pieprasījums' }, 400); }
  const db = env.DB;
  let me = await personByPin(db, b.pin);
  if (!me && b.pin) { const c = await companyBy(db, 'pass', b.pin); if (c && c.perms.pl) me = c; }   // darbu izpildītājs (SIA) ar pilnvaru pļaušanai
  const GUEST = !b.pin && ['boot', 'month', 'obj'].indexOf(b.action) !== -1;   // skatīšanās bez ielogošanās (pārvaldniekiem)
  if (GUEST) me = { name: 'Pārvaldnieks', perms: { pl: 'skatitajs' } };
  const role = me && (me.company ? me.perms.pl : ((me.perms || {}).pl || ((me.perms || {}).portal === 'admin' ? 'admin' : 'skatitajs')));
  if (!me || !role) { await new Promise(r => setTimeout(r, 700)); return out({ ok: false, error: 'Nepareizs PIN vai nav piekļuves pļaušanai', code: 'auth' }); }
  const need = (r) => { if ((ROLE_W[role] || 0) < ROLE_W[r]) throw new Error('Jums ir tikai skatīšanās tiesības'); };
  const a = b.action;
  try {
    if (a === 'boot') {
      const t = today(), from = b.from || addDays(t, -7), to = b.to || addDays(t, 14);
      const objects = (await db.prepare('SELECT o.anorm, o.adrese, CASE WHEN ' + objinfo.svcFilled.zale('p') + ' THEN 0 ELSE 1 END nf, o.vaditajs, o.grupa, o.piekluve, p.m2, p.intervals, p.aktivs, p.brigade, p.piezime, p.lat, p.lng FROM objects o JOIN pl_obj p ON p.anorm = o.anorm JOIN obj_info i ON i.anorm = o.anorm AND i.zale = 1 ORDER BY o.ord').all()).results || [];
      if (ROLE_W[role] < 1) objects.forEach(o => { o.piekluve = ''; });   // vārtu / atslēgu kodi — tikai izpildītājam un vadītājam
      let visits = (await db.prepare("SELECT * FROM pl_visit WHERE (datums >= ? AND datums <= ?) OR (avots = 'pieteikums' AND statuss = 'plan') ORDER BY datums, steidzami DESC, prio DESC, adrese").bind(from, to).all()).results || [];
      if (me.company) visits = visits.filter(v => !v.brigade || v.brigade === me.name);   // SIA redz savus darbus
      const last = (await db.prepare("SELECT anorm, MAX(datums) d FROM pl_visit WHERE statuss = 'done' GROUP BY anorm").all()).results || [];
      const logs = ROLE_W[role] < 2 ? [] : ((await db.prepare('SELECT laiks, teksts FROM pl_log ORDER BY id DESC LIMIT 30').all()).results || []);
      const chk = await chkList(db, 'pl'), threadN = await threadCounts(db, 'pl', visits.map(v => v.id));
      objects.forEach(o => { if (EXCL(o.anorm)) o.excl = 1; });
      const days = (await db.prepare('SELECT datums, brigade, cilveki, plauj, kas, laiks FROM pl_day WHERE datums >= ? AND datums <= ?').bind(addDays(t, -1), addDays(t, 1)).all().catch(() => ({ results: [] }))).results || [];
      const yearN = (await db.prepare("SELECT anorm, COUNT(*) n FROM pl_visit WHERE statuss = 'done' AND datums >= ? GROUP BY anorm").bind(t.slice(0, 4) + '-01-01').all()).results || [];
      const C = await cfgOf(db), cfg = Object.assign({}, C, { bojOn: mailValid(C.bojMail) ? 1 : 0 }); if (ROLE_W[role] < 3) delete cfg.bojMail;   // adrese — tikai adminam
      return out({ ok: true, checklist: chk, threadN, claims: await claimsOf(db, 'pl', me), me: { name: me.name, role, company: !!me.company }, today: t, cfg, rain: (await kv(db, 'pl:rain')) || {}, objects, visits, last, logs, days, yearN, replan: (await kv(db, 'pl:replan')) || null,
        groups: (await groupsOf(db).catch(() => [])).map(g => ({ name: g.name, adreses: g.adreses })) });
    }
    if (a === 'month') {
      const ym = String(b.ym || today().slice(0, 7)).slice(0, 7);
      const visits = (await db.prepare("SELECT id, anorm, adrese, datums, statuss, prio, parcelts, foto, izpilditajs, laiks, iemesls, brigade, avots, steidzami, stundas, sakums, kavets FROM pl_visit WHERE substr(datums, 1, 7) = ? ORDER BY datums").bind(ym).all()).results || [];
      return out({ ok: true, visits: me.company ? visits.filter(v => !v.brigade || v.brigade === me.name) : visits });
    }
    if (a === 'obj') {
      const k = anorm(b.anorm || b.adrese);
      let hist = (await db.prepare('SELECT id, datums, statuss, laiks, izpilditajs, foto, iemesls, piezime, parcelts, brigade, avots, apraksts, stundas, sakums, kavets FROM pl_visit WHERE anorm = ? ORDER BY datums DESC LIMIT 40').bind(k).all()).results || [];
      if (me.company) hist = hist.filter(v => !v.brigade || v.brigade === me.name);
      const ck = await chkOf(db, 'pl', hist.map(h => h.id)); hist.forEach(h => { if (ck[h.id]) h.checks = ck[h.id]; });
      return out({ ok: true, hist });
    }
    if (a === 'geo') { need('vaditajs'); return out(Object.assign({ ok: true }, await geocode(db, 12))); }
    if (a === 'saveObj') {
      need('vaditajs');
      const list = (Array.isArray(b.objs) ? b.objs : [b]).slice(0, 500), st = [], aud = [];
      for (const o of list) {
        const k = anorm(o.adrese || o.anorm); if (!k) continue;
        await objinfo.mlKeep(db, 'zale', k, o);   // pakalpojuma laukus labo tikai Mājas lietā
        const was = await db.prepare('SELECT p.m2, p.intervals, p.aktivs, p.brigade, o.adrese FROM pl_obj p JOIN objects o ON o.anorm = p.anorm WHERE p.anorm = ?').bind(k).first();
        if (was) { const ch = [['m²', was.m2, Math.max(0, +o.m2 || 0)], ['Intervāls', was.intervals, Math.round(+o.intervals || 10)], ['Brigāde', was.brigade, String(o.brigade || '')], ['Aktīvs', was.aktivs ? 'jā' : 'nē', o.aktivs === false || o.aktivs === 0 ? 'nē' : 'jā']].filter(x => String(x[1]) !== String(x[2]));
          if (ch.length) aud.push([was.adrese, ch]); }
        st.push(db.prepare('INSERT INTO obj_info (anorm, zale) VALUES (?, 1) ON CONFLICT(anorm) DO UPDATE SET zale = 1').bind(k));   // grafikā = pakalpojums ieslēgts
        st.push(db.prepare('INSERT INTO pl_obj (anorm, m2, intervals, aktivs, brigade, piezime) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET m2 = excluded.m2, intervals = excluded.intervals, aktivs = excluded.aktivs, brigade = excluded.brigade, piezime = excluded.piezime')
          .bind(k, Math.max(0, Math.min(1e6, +o.m2 || 0)), Math.max(1, Math.min(90, Math.round(+o.intervals || 10))), o.aktivs === false || o.aktivs === 0 ? 0 : 1, String(o.brigade || '').slice(0, 60), String(o.piezime || '').slice(0, 300)));
        if (o.aktivs === false || o.aktivs === 0) st.push(db.prepare("DELETE FROM pl_visit WHERE anorm = ? AND statuss = 'plan'").bind(k));
      }
      if (st.length) await db.batch(st);
      for (const [adr, ch] of aud.slice(0, 50)) await audit(db, me.who || me.name, 'Zāles pļaušana', adr, ch);
      return out(Object.assign({ ok: true }, await schedule(db)));
    }
    if (a === 'request') {   // vienreizējs pieteikums ārpus grafika (kā logi/dārzs)
      need('vaditajs');
      const k = anorm(b.adrese); const o = k && await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(k).first(); if (!o) throw new Error('Izvēlieties adresi no saraksta');
      const t = today(), d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') && b.datums >= t ? b.datums : t, term = /^\d{4}-\d{2}-\d{2}$/.test(b.termins || '') ? b.termins : '';
      await assertOpen(db, d);
      const po = await db.prepare('SELECT brigade FROM pl_obj WHERE anorm = ?').bind(k).first(), br = String(b.brigade != null && b.brigade !== '' ? b.brigade : (po && po.brigade) || '').slice(0, 60), id = uid();
      await db.batch([db.prepare("INSERT INTO pl_visit (id, anorm, adrese, datums, brigade, avots, termins, steidzami, apraksts, prio, pieteica, izveidots) VALUES (?, ?, ?, ?, ?, 'pieteikums', ?, ?, ?, ?, ?, ?)")
        .bind(id, k, o.adrese, d, br, term, b.steidzami ? 1 : 0, String(b.apraksts || '').slice(0, 500), b.steidzami ? 1 : 0, me.name, nowStr()),
        log(db, me.name + ' pieteica: ' + o.adrese + ' (' + lvD(d) + (b.steidzami ? ', steidzami' : '') + ')')]);
      await audit(db, me.name, 'Zāles pļaušana', o.adrese, ['Pieteikums ' + lvD(d), '', (b.steidzami ? 'steidzami · ' : '') + String(b.apraksts || '').slice(0, 200)]);
      if (b.steidzami) { const pn = (async () => { const who = await personNames(env, [br]); await notify(env, (who.length ? who.concat(await managers(env, 'pl')) : await managers(env, 'pl')).filter(n => n !== me.name), { title: '⚡ Steidzami · Zāles pļaušana', body: o.adrese + (b.apraksts ? ' — ' + String(b.apraksts).slice(0, 80) : '') + ' (' + me.name + ')', url: '/sh/#pl', urgent: true }); })().catch(() => 0);
        if (X && X.bg) X.bg(pn); else await pn; }
      return out({ ok: true, id });
    }
    if (a === 'editReq') {   // izbraukuma / pieteikuma datums, brigāde, apraksts, steidzamība
      need('vaditajs');
      const v = await db.prepare('SELECT * FROM pl_visit WHERE id = ?').bind(String(b.id || '')).first(); if (!v || v.statuss === 'done') throw new Error('Nav atrasts vai jau izpildīts');
      const d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') ? b.datums : v.datums; await assertOpen(db, v.datums); await assertOpen(db, d);
      const n = { datums: d, brigade: b.brigade != null ? String(b.brigade).slice(0, 60) : v.brigade, apraksts: b.apraksts != null ? String(b.apraksts).slice(0, 500) : v.apraksts, steidzami: b.steidzami != null ? (b.steidzami ? 1 : 0) : v.steidzami };
      await db.batch([db.prepare('UPDATE pl_visit SET datums = ?, brigade = ?, apraksts = ?, steidzami = ?, parcelts = parcelts + ? WHERE id = ?').bind(n.datums, n.brigade, n.apraksts, n.steidzami, d !== v.datums ? 1 : 0, v.id),
        log(db, me.name + ' laboja: ' + v.adrese + (d !== v.datums ? ' → ' + lvD(d) : ''))]);
      await audit(db, me.name, 'Zāles pļaušana', v.adrese, [['Datums', v.datums, n.datums], ['Brigāde', v.brigade, n.brigade], ['Apraksts', v.apraksts, n.apraksts], ['Steidzami', v.steidzami ? 'jā' : 'nē', n.steidzami ? 'jā' : 'nē']].filter(x => String(x[1]) !== String(x[2])));
      return out({ ok: true });
    }
    if (a === 'chkSave') { need('admin'); return out({ ok: true, checklist: await chkSave(db, 'pl', 'Zāles pļaušana', me.name, b.list) }); }
    if (a === 'thread' || a === 'threadAdd') { const v = await db.prepare('SELECT id, adrese, datums, brigade, izpilditajs FROM pl_visit WHERE id = ?').bind(String(b.id || '')).first(); return out(Object.assign({ ok: true }, await threadApi(env, X, 'pl', 'Zāles pļaušana', v, me, ROLE_W[role] || 0, b))); }
    if (a === 'done' || a === 'cant') {
      need('izpilditajs');
      const v = await db.prepare('SELECT * FROM pl_visit WHERE id = ?').bind(String(b.id || '')).first();
      if (v) await assertOpen(db, v.datums);   // slēgts mēnesis
      if (!v) throw new Error('Izbraukums nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (v.statuss === 'done') return out({ ok: true, already: true });
      if (a === 'done') {
        const C = await cfgOf(db), photos = (b.photos || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
        if (C.photoReq && !photos.length) throw new Error('Pievienojiet bildi pēc pļaušanas');
        const ck = await chkTake(db, 'pl', v.id, me.who || me.name, b.checks, []);   // G1 — obligātie punkti bloķē
        const ids = photos.length ? await X.savePhotos({ datums: v.datums, adrese: 'Pļaušana · ' + v.adrese }, photos) : [];
        const fin = kadOf(b), mins = (hm) => { const m = /^(\d\d):(\d\d)/.exec(hm || ''); return m ? +m[1] * 60 + +m[2] : null; };
        const s0 = mins(v.sakums), s1 = mins(fin.t), auto = s0 != null && s1 != null && s1 > s0 && fin.d === v.datums ? (s1 - s0) / 60 : 0;   // stundas nav jāievada: sākums → beigas
        const hrs = Math.max(0, Math.min(24, Math.round((+b.stundas || auto || 0) * 4) / 4));
        await db.batch([db.prepare("UPDATE pl_visit SET statuss = 'done', datums = ?, laiks = ?, izpilditajs = ?, foto = ?, piezime = ?, stundas = ? WHERE id = ?")
          .bind(kadOf(b).d, kadOf(b).t, (me.who || me.name), ids.join(','), String(b.piezime || '').slice(0, 300), hrs, v.id)].concat(ck ? [ck] : []));
      } else {
        const why = String(b.iemesls || 'Nepaspēja').slice(0, 60), C = await cfgOf(db), rain = (await kv(db, 'pl:rain')) || {};
        const d = nextDay(addDays(v.datums > today() ? v.datums : today(), 1), C, rain);
        await db.batch([db.prepare('UPDATE pl_visit SET datums = ?, prio = 1, parcelts = parcelts + 1, iemesls = ?, izpilditajs = ? WHERE id = ?').bind(d, why, (me.who || me.name), v.id),
          log(db, v.adrese + ' → ' + lvD(d) + ' (' + why.toLowerCase() + ', ' + me.name + ')')]);
        await audit(db, me.who || me.name, 'Zāles pļaušana', v.adrese, ['Datums (nevar: ' + why + ')', v.datums, d]);
        const pn = (async () => notify(env, await managers(env, 'pl'), { title: 'Pļaušana: nevar izpildīt', body: v.adrese + ' — ' + why + ' (' + me.name + '), pārcelts uz ' + lvD(d), url: '/sh/#pl' }))().catch(e => console.error('pl push', e));
        if (X && X.bg) X.bg(pn); else await pn;
      }
      return out(Object.assign({ ok: true }, await schedule(db)));
    }
    if (a === 'start') {   // «Sākt»: sākuma laiks (stundas tad aprēķinās pašas)
      need('izpilditajs');
      const v = await db.prepare('SELECT id, datums, statuss, brigade, sakums FROM pl_visit WHERE id = ?').bind(String(b.id || '')).first();
      if (!v) throw new Error('Izbraukums nav atrasts — atjaunojiet');
      if (me.company && v.brigade && v.brigade !== me.name) throw new Error('Šis darbs nav jūsu brigādei');
      if (v.statuss === 'done' || v.sakums) return out({ ok: true, sakums: v.sakums });
      const k = kadOf(b); await db.prepare("UPDATE pl_visit SET sakums = ?, izpilditajs = CASE WHEN izpilditajs = '' THEN ? ELSE izpilditajs END WHERE id = ? AND sakums = ''").bind(k.t, me.who || me.name, v.id).run();
      return out({ ok: true, sakums: k.t });
    }
    if (a === 'dayStart') {   // brigadieris no rīta: «Vai šodien pļaujat?» + cilvēku skaits → dienas m² pēc noteikumiem
      need('izpilditajs');
      const t = today(), d = /^\d{4}-\d{2}-\d{2}$/.test(b.datums || '') && b.datums >= t ? b.datums : t;
      const br = me.company ? me.name : String(b.brigade || '').slice(0, 60), plauj = b.plauj === false || b.plauj === 0 ? 0 : 1, n = Math.max(0, Math.min(30, Math.round(+b.cilveki || 0)));
      const was = await db.prepare('SELECT cilveki FROM pl_day WHERE datums = ? AND brigade = ?').bind(d, br).first();
      await db.batch([db.prepare('INSERT INTO pl_day (datums, brigade, cilveki, plauj, kas, laiks) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(datums, brigade) DO UPDATE SET cilveki = CASE WHEN excluded.cilveki > 0 THEN excluded.cilveki ELSE pl_day.cilveki END, plauj = excluded.plauj, kas = excluded.kas, laiks = excluded.laiks')
        .bind(d, br, plauj ? n : (was ? was.cilveki : 0), plauj, me.who || me.name, nowStr()),
        log(db, (br || 'Brigāde') + (plauj ? ': šodien ' + n + ' cilv.' : ': šodien nepļauj (lietus)') + ' — ' + (me.who || me.name))]);
      let ai = null; if (!plauj) ai = await rainMove(env, db, d, br).catch(e => { console.error('pl ai', e); return null; });
      const r = await schedule(db);
      return out(Object.assign({ ok: true, ai }, r));
    }
    if (a === 'boj2') {   // «Pamanīju bojājumu» ar vairākām bildēm → Mājas lietas pieteikums + (pēc izvēles) uzreiz e-pastā darbu vadītājam
      need('izpilditajs');
      const k = anorm(b.adrese), photos = (b.photos || []).filter(p => /^data:image\/(jpeg|png|webp);base64,/.test(String(p))).slice(0, 4);
      const tx = String(b.teksts || '').trim().slice(0, 1000); if (tx.length < 3) throw new Error('Aprakstiet bojājumu');
      if (await mlreq.over(db, 'w:' + (me.who || me.name), 40)) throw new Error('Šodien jau nosūtīts daudz ziņojumu — zvaniet vadītājam');
      const r = await mlreq.create(env, { anorm: k, avots: 'darbinieks', kategorija: b.kategorija, teksts: tx, foto: photos[0] || '', kas: me.who || me.name, app: 'pl', visit: String(b.id || '') }, (p) => X && X.bg ? X.bg(p) : p);
      if (photos.length > 1) {   // pārējās bildes — R2, saites pieteikuma tekstā
        const ids = await X.savePhotos({ datums: today(), adrese: 'Bojājums · ' + String(b.adrese || '') }, photos.slice(1)).catch(() => []);
        if (ids.length) await db.prepare('UPDATE ml_req SET teksts = teksts || ? WHERE id = ?').bind('\nVēl bildes: ' + ids.map(id => 'https://vaitkevix.cloud/sh/api/img?id=' + encodeURIComponent(id)).join(' '), r.id).run().catch(() => 0);
      }
      let mail = { asked: !!b.mail, sent: false, reason: '' };
      if (b.mail) {
        const C = await cfgOf(db);
        if (!mailValid(C.bojMail)) mail.reason = 'nav';   // adrese nav iestatīta Noteikumos — nesūta
        else {
          const e = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
          const html = '<h2 style="font-family:sans-serif">Bojājums · ' + e(b.adrese) + '</h2><p style="font-family:sans-serif"><b>' + e(b.kategorija || 'Bojājums') + '</b></p><p style="font-family:sans-serif;white-space:pre-wrap">' + e(tx) + '</p>' +
            '<p style="font-family:sans-serif;color:#59625e">Ziņoja ' + e(me.who || me.name) + ' · ' + nowStr() + ' · Zāles pļaušana</p><p style="font-family:sans-serif;color:#59625e;font-size:12px">© VAITKEVIX</p>';
          const att = photos.map((p, i) => ({ name: 'bojajums-' + (i + 1) + '.jpg', mime: (/^data:(image\/\w+)/.exec(p) || [])[1] || 'image/jpeg', b64: p.split(',')[1] }));
          try { const sr = await mailSend(env, { to: C.bojMail, subject: 'Bojājums: ' + String(b.adrese || '').slice(0, 80), html, fromName: 'SH Zāles pļaušana', attachments: att });
            mail.sent = sr.sent.length > 0; if (!mail.sent) mail.reason = 'neapstiprināta'; }
          catch (er) { mail.reason = String(er.message || er).slice(0, 120); }
          await db.batch([log(db, 'Bojājums ' + String(b.adrese || '') + ' → e-pasts ' + (mail.sent ? 'nosūtīts' : 'nav nosūtīts (' + mail.reason + ')'))]);
        }
      }
      return out({ ok: true, id: r.id, mail });
    }
    if (a === 'saveCfg') {
      need('admin'); const c = b.cfg || {}, C = await cfgOf(db);
      const n = { rainMm: Math.max(0, +c.rainMm || C.rainMm), wetDays: Math.max(0, Math.min(3, Math.round(+c.wetDays))), maxM2: Math.max(100, +c.maxM2 || C.maxM2),
        interval: Math.max(1, Math.min(90, Math.round(+c.interval || C.interval))), photoReq: c.photoReq !== false,
        workdays: Array.isArray(c.workdays) && c.workdays.length ? c.workdays.map(Number).filter(x => x >= 1 && x <= 7) : C.workdays,
        season: Array.isArray(c.season) && /^\d\d-\d\d$/.test(c.season[0]) && /^\d\d-\d\d$/.test(c.season[1]) ? c.season : C.season,
        crews: Array.isArray(c.crews) ? cleanCrews(c.crews) : cleanCrews(C.crews),
        m2Person: Math.max(100, Math.min(1e5, Math.round(+c.m2Person || C.m2Person || 4000))), askRain: c.askRain != null ? !!c.askRain : C.askRain !== false,
        bojMail: c.bojMail != null ? (mailValid(c.bojMail) ? String(c.bojMail).trim().slice(0, 120) : '') : (C.bojMail || ''), bojName: c.bojName != null ? String(c.bojName).trim().slice(0, 60) : (C.bojName || '') };
      if (isNaN(n.wetDays)) n.wetDays = C.wetDays;
      await db.batch([kvSet(db, 'pl:cfg', n)]);
      await audit(db, me.name, 'Zāles pļaušana', 'Noteikumi', [['Maks. m² dienā', C.maxM2, n.maxM2], ['Brigādes', cleanCrews(C.crews).map(x => x.n + ' ' + x.m2).join('; '), n.crews.map(x => x.n + ' ' + x.m2).join('; ')], ['Intervāls', C.interval, n.interval], ['m² uz cilvēku', C.m2Person, n.m2Person], ['Bojājumu e-pasts', C.bojMail || '', n.bojMail]].filter(x => String(x[1]) !== String(x[2])));
      return out(Object.assign({ ok: true, cfg: Object.assign({}, n, { bojOn: mailValid(n.bojMail) ? 1 : 0 }) }, await schedule(db)));
    }
    if (a === 'replan') { need('vaditajs'); await fetchRain(db).catch(() => 0); return out(Object.assign({ ok: true }, await schedule(db))); }
    if (a === 'claim' || a === 'claimFix') return out(Object.assign({ ok: true }, await claimApi(env, X, 'pl', 'Zāles pļaušana', 'pl_visit', me, ROLE_W[role] || 0, b), { claims: await claimsOf(db, 'pl', me) }));   // E3 pretenzijas
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) { return out({ ok: false, error: e.message || String(e) }); }
}
