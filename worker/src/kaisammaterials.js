// SH | Kaisāmmateriāls — bez Apps Script: pieteikumi D1 (kais_task), Google tabula «Kaisāmmateriāls · Pieteikumi» = kopija ar tām pašām kolonnām. © VAITKEVIX, SIA
// Ieslēdz kv «kais:native» = '1' (pēc imports()). Bildes: Drive caur veco GAS (saveFileToDrive), līdz būs R2.
import * as G from './sheets.js';
import * as F from './foto.js';
import * as AI from './ai.js';
import { newJob, answer } from './siadarbs.js';
import { audit } from './audit.js';
import { today as todayR, addDays } from './util.js';
import { geocodeAddresses } from './izvesana.js';

const TAB = 'Kaisāmmateriāls · Pieteikumi';
const BAG_KG = 25, PENDING = 'Gaida piegādi', DONE = 'Piegādāts', CANCELLED = 'Atcelts';
const DUE_DAYS = 3, DUE_MAX = 14, MAX_PHOTOS = 5, MAX_ALL = 15, AI_DAILY = 200;
const HEAD = ['ID', 'Datums', 'Adrese', 'Pasūtītājs', 'Materiāls', 'Pasūtīti maisi', 'Komentārs', 'Bilde (pieteikums)', 'Statuss', 'Kurjers',
  'Bilde (pēc piegādes)', 'Piegādāti maisi', 'Kurjera komentārs', 'Piegādes laiks', 'Pasūtīts (kg)', 'Piegādāts (kg)'];
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const kvGet = async (db, k) => { const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); return r ? r.v : null; };

export const isNative = async (env) => (await kvGet(env.DB, 'kais:native')) === '1';

const out = (t) => ({ rowIndex: t.row, id: t.id, date: t.datums, address: t.adrese, requester: t.pasutitajs, material: t.materials, bagsEst: t.maisi, comment: t.komentars,
  photoBefore: t.foto_pirms, status: t.statuss || PENDING, sia: t.kurjers, photoAfter: t.foto_pec, m3Hauled: t.piegadati, carrierComment: t.kurj_kom, deliveredAt: t.piegadats, accepted: t.pienem || '', declined: t.nevar || '', problem: t.problema || '', problemPhoto: t.prob_foto || '', cancelled: t.atcelts || '',
  urgent: !!t.steidzami, deadline: t.termins || '', history: t.vesture || '' });

/** Dzēstie (dzests != '') sarakstos nav — ieraksts paliek D1 ar statusu «Atcelts» */
export async function tasks(db) { return (await all(db, "SELECT * FROM kais_task WHERE dzests = '' ORDER BY row")).map(out); }
/** Agrāk kopija kv portālam; tagad portāls lasa kais_task ar SQL — nekas nav jādara. */
async function cache() {}

export async function initialData(db) {
  const [objs, ppl, comp, mat] = await Promise.all([all(db, 'SELECT adrese FROM objects ORDER BY ord, adrese'), all(db, 'SELECT name, phone, perms, active FROM people ORDER BY ord, name'),
    all(db, 'SELECT name, kinds, active FROM companies ORDER BY ord, name'), all(db, "SELECT value FROM lists WHERE kind = 'materiali' ORDER BY ord, value")]);
  const P = ppl.filter(p => { let x = {}; try { x = JSON.parse(p.perms || '{}'); } catch (e) {} return p.active && x.kais; });
  const phones = {};
  P.forEach(p => { let t = String(p.phone || '').trim(); if (/^\d{8}$/.test(t)) t = '+371 ' + t; if (t) phones[p.name] = t; });
  return { addresses: objs.map(o => o.adrese), people: P.map(p => p.name), siaList: comp.filter(c => c.active && String(c.kinds).split(',').indexOf('kurjers') !== -1).map(c => c.name),
    materials: mat.length ? mat.map(m => m.value) : ['Sāls', 'Smiltis', 'Sāls/smilts mix'], phones };
}

/** Kurjera parole (Uzņēmumi → Parole) */
export async function courierByPassword(db, pw) {
  const p = String(pw || '').trim().toUpperCase(); if (!p) return '';
  const m = (await all(db, "SELECT name, kinds FROM companies WHERE active = 1 AND pass = ?", p)).filter(c => String(c.kinds).split(',').indexOf('kurjers') !== -1);
  return m.length === 1 ? m[0].name : '';
}

const num = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isNaN(n) ? '' : String(n); };
const nowLV = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return p.day + '.' + p.month + '.' + p.year + ' ' + p.hour + ':' + p.minute; };
const pd = (s) => { const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(s || '').trim()); return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0))) : null; };
const dmy = (d) => ('0' + d.getUTCDate()).slice(-2) + '.' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '.' + d.getUTCFullYear();
/** Termiņš: norādītais datums (no šodienas līdz +14 d.) vai pieteikuma datums + 3 dienas */
function dueDate(value, created) {
  const c = pd(created) || pd(nowLV()), base = new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()));
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  let d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : new Date(base.getTime() + DUE_DAYS * 864e5);
  const max = new Date(base.getTime() + DUE_MAX * 864e5);
  if (d < base) d = base; if (d > max) d = max;
  return dmy(d);
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fail = (message, code) => ({ status: 'error', message, code: code || '' });
const anorm = (s) => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** 2026-11-25: pieteikt var tikai Mājas lietas objektus; vecā adrese (labojot) drīkst palikt */
async function unknownAddr(db, a, old) {
  if (old != null && anorm(a) === anorm(old)) return '';
  const k = new Set((await all(db, 'SELECT adrese FROM objects')).map(o => anorm(o.adrese)));
  return k.has(anorm(a)) ? '' : 'Adrese «' + String(a).trim() + '» nav Mājas lietas objektu sarakstā. Izvēlies adresi no saraksta — jaunu objektu pievieno admins Mājas lietā.';
}
const byId = (db, id) => db.prepare('SELECT * FROM kais_task WHERE id = ? AND dzests = \'\'').bind(String(id || '').trim()).first();
/* Vēsture (kā Izvešanā): «dd.mm.gggg hh:mm · teksts» rindās. Administratora labojumi vēsturē neparādās (tāpat kā Izvešanā) — statusa maiņas gan. */
const log = (t, text) => (t.vesture ? t.vesture + '\n' : '') + nowLV() + ' · ' + text;
const logAs = (me, t, text) => isAdm(me) ? (t.vesture || '') : log(t, text);
const isOwner = (me, t) => !!me && !me.company && (me.perms || {}).kais === 'pieteicejs' && t.pasutitajs === me.name;
const isCourier = (me) => !!me && (me.perms || {}).kais === 'kurjers';
const urlList = (v) => String(v || '').split(/\s+/).filter(Boolean);

/** photo: data:image → Drive (vecais GAS saveFileToDrive) — līdz R2 */
async function savePhoto(env, gas, data, name) {
  if (!data || !/^data:image\//.test(data)) return String(data || '');
  if (env.FOTO) return F.url(await F.put(env, data, { app: 'kais', name }));
  try { const t = JSON.parse(await gas('saveFileToDrive', JSON.stringify([data, name]))); return (t.ok && t.result) || ''; } catch (e) { return ''; }
}

/** Vairākas bildes → R2; atgriež saites rindās (vecie viena lauka ieraksti der tāpat) */
async function savePhotos(env, gas, list, id, suffix, max) {
  const arr = (Array.isArray(list) ? list : [list]).filter(Boolean).slice(0, max || MAX_PHOTOS), urls = [];
  for (let i = 0; i < arr.length; i++) { const p = arr[i];
    if (/^https:\/\/vaitkevix\.cloud\/sh\/api\/img\?id=r2-[\w-]+/.test(p)) { urls.push(p); continue; }
    if (!/^data:image\//.test(p)) continue;
    const u = await savePhoto(env, gas, p, id + '_' + suffix + (i ? '_' + (i + 1) : '') + '.jpg'); if (u) urls.push(u); }
  return urls.join('\n');
}

export async function saveTask(env, ctx, gas, d) {
  const db = env.DB;
  if (!String(d.address || '').trim()) throw new Error('Nav norādīta adrese');
  if (!(d.jaunaAdrese && String(d.address).trim().length >= 4)) { const u = await unknownAddr(db, d.address); if (u) throw new Error(u); }   // vienreizēja adrese (bez objekta) — tikai šim pieteikumam
  const id = /^KM-\d{10,}$/.test(String(d.id || '')) ? String(d.id) : 'KM-' + Date.now();
  if (await db.prepare('SELECT 1 FROM kais_task WHERE id = ?').bind(id).first()) return { status: 'success', id };
  const ph = d.photos && (!Array.isArray(d.photos) || d.photos.length) ? d.photos : d.photo;
  const photo = ph ? await savePhotos(env, gas, ph, id, 'Pieteikums') : '', now = nowLV();
  await db.prepare('INSERT INTO kais_task (id, row, datums, adrese, pasutitajs, materials, maisi, komentars, foto_pirms, statuss, sheet, steidzami, termins, vesture) SELECT ?, COALESCE(MAX(row), 1) + 1, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? FROM kais_task')
    .bind(id, now, String(d.address || '').trim(), String(d.requester || ''), String(d.material || ''), num(d.bagsEst), String(d.comment || ''), photo, PENDING,
      d.urgent ? 1 : 0, dueDate(d.deadline, now), now + ' · Izveidots' + (d.requester ? ' (' + d.requester + ')' : '') + (d.jaunaAdrese ? ' · vienreizēja adrese' : '')).run();
  await cache(db);
  ctx.waitUntil(pushSheet(env).catch(e => console.error('kais sheet', e)));
  ctx.waitUntil(newJob(env, 'kais', { adrese: String(d.address || '').trim(), materials: String(d.material || '') }));   // E1: SIA paziņojums
  return { status: 'success', id };
}

export async function completeTask(env, ctx, gas, d) {
  const db = env.DB;
  const t = d.id ? await byId(db, d.id) : await db.prepare("SELECT * FROM kais_task WHERE row = ? AND dzests = ''").bind(parseInt(d.rowIndex, 10) || 0).first();
  if (!t) return { status: 'error', message: 'Pieteikums netika atrasts' };
  if (t.statuss === DONE) return { status: 'error', message: 'Šis pieteikums jau ir atzīmēts kā piegādāts' };
  if (t.statuss === CANCELLED) return { status: 'error', message: 'Šis pieteikums ir atcelts' };
  const ph = d.photosAfter && (!Array.isArray(d.photosAfter) || d.photosAfter.length) ? d.photosAfter : d.photoAfter;
  const photo = ph ? await savePhotos(env, gas, ph, t.id, 'Piegadats') : '';
  const n = num(d.m3Hauled), v = log(t, 'Piegādāts' + (n ? ' · ' + n + ' maisi (' + (+n * BAG_KG) + ' kg)' : '') + (d.sia ? ' · ' + d.sia : ''));
  const u = await db.prepare('UPDATE kais_task SET statuss = ?, kurjers = ?, foto_pec = ?, piegadati = ?, kurj_kom = ?, piegadats = ?, vesture = ?, sheet = 0 WHERE id = ? AND statuss != ?')
    .bind(DONE, String(d.sia || ''), photo || t.foto_pec, n, String(d.carrierComment || ''), nowLV(), v, t.id, DONE).run();
  if (!(u.meta && u.meta.changes)) return { status: 'error', message: 'Šis pieteikums jau ir atzīmēts kā piegādāts' };   // dubults klikšķis / divi kurjeri
  await cache(db);
  ctx.waitUntil(pushSheet(env).catch(e => console.error('kais sheet', e)));
  return { status: 'success' };
}

/* ---------- problēma / atteikums (kurjers) un atcelšana ar iemeslu (admins vai pieteicējs) ---------- */
export async function reportProblem(env, gas, d, me) {
  const db = env.DB; d = d || {};
  if (!me || !((me.perms || {}).kais === 'kurjers' || isAdm(me))) return { status: 'error', message: 'Problēmu ziņot var kurjers vai administrators' };
  const reason = String(d.reason || '').trim().slice(0, 80); if (!reason) return { status: 'error', message: 'Izvēlieties iemeslu' };
  const t = await db.prepare('SELECT * FROM kais_task WHERE id = ?').bind(String(d.id || '')).first();
  if (!t) return { status: 'error', message: 'Pieteikums nav atrasts' };
  if ((t.statuss || PENDING) !== PENDING) return { status: 'error', message: 'Pieteikums vairs negaida piegādi' };
  const photo = d.photo ? await savePhoto(env, gas, d.photo, t.id + '_Problema.jpg') : '';
  const text = nowLV() + ' · ' + (me.name || '') + ' · ' + reason + (d.comment ? ' — ' + String(d.comment).trim().slice(0, 300) : '');
  await db.prepare('UPDATE kais_task SET problema = ?, prob_foto = ?, vesture = ? WHERE id = ?').bind(text, photo || t.prob_foto || '', log(t, 'Nevar piegādāt: ' + reason + (d.comment ? ' — ' + String(d.comment).trim().slice(0, 300) : '') + ' (' + (me.name || '') + ')'), t.id).run();
  await audit(db, me.name, 'Kaisāmmateriāls', t.adrese, ['Problēma', t.problema || '', text]);
  return { status: 'success', tasks: await tasks(db) };
}
export async function cancelTask(env, d, me) {
  const db = env.DB; d = d || {};
  const t = await byId(db, d.id);
  if (!t) return { status: 'error', message: 'Pieteikums nav atrasts' };
  if (!me || me.company || !(isAdm(me) || ((me.perms || {}).kais === 'pieteicejs' && t.pasutitajs === me.name))) return { status: 'error', message: 'Atcelt var administrators vai pieteikuma autors' };
  if (d.undo) {
    if (t.statuss !== CANCELLED) return { status: 'error', message: 'Pieteikums nav atcelts' };
    await db.prepare('UPDATE kais_task SET statuss = ?, vesture = ?, sheet = 0 WHERE id = ?').bind(PENDING, log(t, 'Atjaunots (' + me.name + ')'), t.id).run();
    await audit(db, me.name, 'Kaisāmmateriāls', t.adrese, ['Statuss', CANCELLED, PENDING]);
    return { status: 'success', tasks: await tasks(db) };
  }
  if (t.statuss !== PENDING) return { status: 'error', message: 'Atcelt var tikai gaidošu pieteikumu' };
  const why = String(d.reason || '').trim().slice(0, 300); if (!why) return { status: 'error', message: 'Norādiet iemeslu' };
  await db.prepare('UPDATE kais_task SET statuss = ?, atcelts = ?, vesture = ?, sheet = 0 WHERE id = ? AND statuss = ?').bind(CANCELLED, nowLV() + ' · ' + me.name + ' · ' + why, log(t, 'Atcelts: ' + why + ' (' + me.name + ')'), t.id, PENDING).run();
  await audit(db, me.name, 'Kaisāmmateriāls', t.adrese, [['Statuss', PENDING, CANCELLED], ['Atcelšanas iemesls', '', why]]);
  return { status: 'success', tasks: await tasks(db) };
}

/* ---------- sezonas pieteikumi (kais_reg): ziemā ik N dienas un/vai pēc apstiprināta sniega izsaukuma ---------- */
const inSeason = (r, d) => { const m = +String(d).slice(5, 7), a = +r.no_men || 1, b = +r.lidz_men || 12; return a <= b ? m >= a && m <= b : m >= a || m <= b; };
export async function regList(db, me) {
  if (!me || me.company || !(isAdm(me) || (me.perms || {}).kais === 'pieteicejs')) return { status: 'error', message: 'Sezonas pieteikumus pārvalda administrators vai pieteicējs' };
  return { status: 'success', list: await all(db, 'SELECT * FROM kais_reg ORDER BY aktivs DESC, adrese') };
}
export async function regSave(env, d, me) {
  const db = env.DB; d = d || {};
  if (!me || me.company || !(isAdm(me) || (me.perms || {}).kais === 'pieteicejs')) return { status: 'error', message: 'Sezonas pieteikumus pārvalda administrators vai pieteicējs' };
  const old = d.id ? await db.prepare('SELECT * FROM kais_reg WHERE id = ?').bind(String(d.id)).first() : null;
  if (d.id && !old) return { status: 'error', message: 'Nav atrasts' };
  if (old && !isAdm(me) && old.izveidoja !== me.name) return { status: 'error', message: 'Mainīt var tas, kas izveidoja, vai administrators' };
  const adrese = String(d.adrese || '').trim(); if (!adrese) return { status: 'error', message: 'Norādiet adresi' };
  if (!old || old.adrese !== adrese) { const an = (x) => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!((await all(db, 'SELECT adrese FROM objects')).some(o => an(o.adrese) === an(adrese)))) return { status: 'error', message: 'Adrese nav Mājas lietas objektu sarakstā' }; }
  const ik = Math.max(0, Math.min(90, parseInt(d.ik, 10) || 0)), sn = d.sniegs ? 1 : 0;
  if (!ik && !sn) return { status: 'error', message: 'Norādiet «ik N dienas» vai atzīmējiet «pēc sniega izsaukuma»' };
  const v = { adrese, ik, sn, nak: /^\d{4}-\d{2}-\d{2}$/.test(String(d.nakamais || '')) ? String(d.nakamais) : (ik ? addDays(todayR(), ik) : ''), ak: d.aktivs === 0 || d.aktivs === false ? 0 : 1,
    no: Math.max(1, Math.min(12, +d.no_men || 11)), li: Math.max(1, Math.min(12, +d.lidz_men || 3)), mat: String(d.materials || 'Sāls').slice(0, 40), mai: String(d.maisi || '').replace(/[^0-9.,]/g, '').slice(0, 6), kom: String(d.komentars || '').slice(0, 300) };
  if (old) await db.prepare('UPDATE kais_reg SET adrese=?, ik=?, nakamais=?, aktivs=?, no_men=?, lidz_men=?, sniegs=?, materials=?, maisi=?, komentars=? WHERE id = ?').bind(v.adrese, v.ik, v.nak, v.ak, v.no, v.li, v.sn, v.mat, v.mai, v.kom, old.id).run();
  else await db.prepare('INSERT INTO kais_reg (id, adrese, ik, nakamais, aktivs, no_men, lidz_men, sniegs, materials, maisi, komentars, pasutitajs, izveidoja, izveidots) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind('K' + Date.now().toString(36), v.adrese, v.ik, v.nak, v.ak, v.no, v.li, v.sn, v.mat, v.mai, v.kom, me.name, me.name, nowLV()).run();
  await audit(db, me.name, 'Kaisāmmateriāls', adrese, ['Sezonas pieteikums', old ? 'ik ' + old.ik + ' d.' + (old.sniegs ? ' + sniegs' : '') + (old.aktivs ? '' : ' (apturēts)') : '', 'ik ' + ik + ' d.' + (sn ? ' + sniegs' : '') + (v.ak ? '' : ' (apturēts)')]);
  return regList(db, me);
}
async function regTask(env, r, why) {
  const db = env.DB;
  if (await db.prepare('SELECT 1 FROM kais_task WHERE adrese = ? AND statuss = ?').bind(r.adrese, PENDING).first()) return 0;   // jau gaida — otru neveido
  const id = 'KM-' + (Date.now() + Math.floor(Math.random() * 1000)), now = nowLV();
  await db.prepare('INSERT INTO kais_task (id, row, datums, adrese, pasutitajs, materials, maisi, komentars, foto_pirms, statuss, sheet, termins, vesture) SELECT ?, COALESCE(MAX(row), 1) + 1, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ? FROM kais_task')
    .bind(id, now, r.adrese, r.pasutitajs || 'Sezonas', r.materials || 'Sāls', r.maisi || '', '🔁 ' + why + (r.komentars ? ' · ' + r.komentars : ''), '', PENDING, dueDate('', now), now + ' · Izveidots automātiski (' + why + ')').run();
  await newJob(env, 'kais', { adrese: r.adrese, materials: r.materials || '' });
  return 1;
}
/** Cron: sezonā, kad nākamais ≤ šodien → pieteikums; nākamais += ik */
export async function regCron(env) {
  if (!await isNative(env)) return;
  const db = env.DB, t = todayR();
  for (const r of await all(db, "SELECT * FROM kais_reg WHERE aktivs = 1 AND ik > 0 AND nakamais != '' AND nakamais <= ?", t).catch(() => [])) {
    let n = r.nakamais; while (n <= t) n = addDays(n, r.ik);
    const u = await db.prepare('UPDATE kais_reg SET nakamais = ?, pedejais = ? WHERE id = ? AND nakamais = ?').bind(n, t, r.id, r.nakamais).run();
    if (u.meta && u.meta.changes && inSeason(r, t)) await regTask(env, r, 'Sezonas pieteikums (ik ' + r.ik + ' d.)');
  }
}
/** Sniega izsaukums apstiprināts (sniegs.js) → pieteikums objektiem ar atzīmi «pēc sniega izsaukuma» */
export async function onSnowCall(env, datums) {
  try {
    if (!await isNative(env)) return 0;
    const db = env.DB; let n = 0;
    for (const r of await all(db, 'SELECT * FROM kais_reg WHERE aktivs = 1 AND sniegs = 1')) { if (!inSeason(r, datums || todayR())) continue;
      if (r.pedejais === 'sn:' + datums) continue;
      await db.prepare('UPDATE kais_reg SET pedejais = ? WHERE id = ?').bind('sn:' + datums, r.id).run();
      n += await regTask(env, r, 'Pēc sniega izsaukuma ' + String(datums).split('-').reverse().join('.')); }
    return n;
  } catch (e) { console.error('kais onSnowCall', e); return 0; }
}


/* ---------- labošana, dzēšana, bildes (kā Izvešanā; drīkst pieteikuma autors vai administrators) ---------- */
export async function updateTask(env, d, me) {
  const db = env.DB; d = d || {};
  if (!String(d.address || '').trim()) return fail('Nav norādīta adrese');
  const t = await byId(db, d.id); if (!t) return fail('Pieteikums nav atrasts — iespējams, tas ir izdzēsts');
  const adm = isAdm(me);
  if (!adm && !isOwner(me, t)) return fail('Labot var pieteikuma autors vai administrators');
  const st = t.statuss || PENDING;
  if (st === CANCELLED) return fail('Atceltu pieteikumu labot nevar');
  if (st === DONE && !adm) return fail('Piegādātu pieteikumu labot var tikai administrators');
  if (!(d.jaunaAdrese && String(d.address).trim().length >= 4)) { const u = await unknownAddr(db, d.address, t.adrese); if (u) return fail(u); }
  const req = adm && d.requester != null && String(d.requester).trim() ? String(d.requester).trim() : t.pasutitajs;
  const F = [['adrese', t.adrese, String(d.address).trim()], ['pasūtītājs', t.pasutitajs, req], ['materiāls', t.materials, d.material == null ? t.materials : String(d.material)],
    ['maisi', t.maisi, d.bagsEst == null || d.bagsEst === '' ? t.maisi : num(d.bagsEst)], ['komentārs', t.komentars, d.comment == null ? t.komentars : String(d.comment)]];
  if (st === DONE) F.push(['piegādāti maisi', t.piegadati, d.m3Hauled == null || d.m3Hauled === '' ? t.piegadati : num(d.m3Hauled)], ['kurjera komentārs', t.kurj_kom, d.carrierComment == null ? t.kurj_kom : String(d.carrierComment)]);
  const changed = F.filter(f => String(f[1] == null ? '' : f[1]).trim() !== String(f[2] == null ? '' : f[2]).trim());
  const urgent = d.urgent == null ? !!t.steidzami : !!d.urgent;
  const termins = /^\d{4}-\d{2}-\d{2}$/.test(String(d.deadline || '')) && st !== DONE ? dueDate(d.deadline, t.datums) : t.termins;
  const names = changed.map(f => f[0] === 'piegādāti maisi' || f[0] === 'maisi' ? f[0] + ' ' + (f[1] || '—') + ' → ' + f[2] : f[0]);
  if (urgent !== !!t.steidzami) names.push(urgent ? 'steidzams' : 'nav steidzams');
  if (termins !== t.termins) names.push('termiņš ' + (t.termins || '—') + ' → ' + termins);
  if (!names.length) return { status: 'success', tasks: await tasks(db) };
  const v = F.map(f => f[2]);
  await db.prepare('UPDATE kais_task SET adrese = ?, pasutitajs = ?, materials = ?, maisi = ?, komentars = ?, steidzami = ?, termins = ?, vesture = ?, sheet = 0' + (st === DONE ? ', piegadati = ?, kurj_kom = ?' : '') + ' WHERE id = ?')
    .bind(...[v[0], v[1], v[2], String(v[3]), v[4], urgent ? 1 : 0, termins, logAs(me, t, (st === DONE ? 'Labots pēc piegādes: ' : 'Labots: ') + names.join(', ') + ' (' + me.name + ')')]
      .concat(st === DONE ? [String(v[5]), v[6]] : [], [t.id])).run();
  await audit(db, me.name, 'Kaisāmmateriāls', t.adrese, changed.map(f => [f[0], f[1] || '', f[2] || '']));
  return { status: 'success', tasks: await tasks(db) };
}
/** Dzēst: ieraksts paliek D1 (statuss «Atcelts», dzests = kad/kas) — sarakstos, atskaitēs un rēķinos vairs nav */
export async function deleteTask(env, id, me) {
  const db = env.DB, t = await byId(db, id);
  if (!t) return { status: 'success', tasks: await tasks(db) };
  const adm = isAdm(me);
  if (!adm && !isOwner(me, t)) return fail('Dzēst var pieteikuma autors vai administrators');
  if (!adm && (t.statuss || PENDING) !== PENDING) return fail('Dzēst var tikai gaidošu pieteikumu — piegādātu dzēš administrators');
  await db.prepare('UPDATE kais_task SET statuss = ?, dzests = ?, vesture = ?, sheet = 0 WHERE id = ?')
    .bind(CANCELLED, nowLV() + ' · ' + me.name, log(t, 'Dzēsts (bija: ' + (t.statuss || PENDING) + ') · ' + me.name), t.id).run();
  await audit(db, me.name, 'Kaisāmmateriāls', t.adrese, ['Dzēsts', t.statuss || PENDING, 'Dzēsts']);
  return { status: 'success', tasks: await tasks(db) };
}
/** Bildes vēlāk: «pēc» — piegādātam (kurjers savējam vai admins); «pirms» — negaidītam (autors vai admins) */
const PH_COL = { before: ['foto_pirms', 'Bilde pie pieteikuma'], after: ['foto_pec', 'Bilde pēc piegādes'], problem: ['prob_foto', 'Problēmas bilde'] };
function photoRight(me, t, field) {
  if (isAdm(me)) return '';
  if (field === 'after') return isCourier(me) && (!t.kurjers || t.kurjers === me.name) ? '' : 'Bildes pēc piegādes var mainīt kurjers vai administrators';
  if (field === 'before') return isOwner(me, t) ? '' : 'Bildes pie pieteikuma var mainīt autors vai administrators';
  return 'Nav atļauts';
}
export async function addPhotos(env, gas, d, me) {
  const db = env.DB; d = d || {};
  const field = d.field === 'before' ? 'before' : 'after', col = PH_COL[field];
  const ph = (Array.isArray(d.photos) ? d.photos : [d.photos]).filter(x => /^data:image\/[\w.+-]+;base64,/.test(String(x || '')));
  if (!ph.length) return fail('Izvēlieties bildi');
  const t0 = await byId(db, d.id); if (!t0) return fail('Pieteikums nav atrasts — iespējams, tas ir izdzēsts');
  const r = photoRight(me, t0, field); if (r) return fail(r);
  if (field === 'after' && t0.statuss !== DONE) return fail('Bildes pēc piegādes var pievienot tikai piegādātam pieteikumam');
  if (field === 'before' && t0.statuss === CANCELLED) return fail('Pieteikums ir atcelts');
  const have = urlList(t0[col[0]]);
  if (have.length + ph.length > MAX_ALL) return fail('Par daudz bilžu: kopā līdz ' + MAX_ALL + ' (jau ir ' + have.length + ')');
  const urls = await savePhotos(env, gas, ph, t0.id, field === 'after' ? 'Piegadats' : 'Pieteikums');
  const t = await byId(db, d.id);
  await db.prepare('UPDATE kais_task SET ' + col[0] + ' = ?, vesture = ?, sheet = 0 WHERE id = ?')
    .bind(urlList(t[col[0]]).concat(urlList(urls)).join('\n'), logAs(me, t, 'Pievienotas bildes (' + col[1].toLowerCase() + '): ' + ph.length + ' (' + me.name + ')'), t.id).run();
  return { status: 'success', tasks: await tasks(db) };
}
/** Noņem vienu bildi no pieteikuma (fails R2 paliek — noņem tikai saiti) */
export async function removePhoto(env, d, me) {
  const db = env.DB; d = d || {};
  const col = PH_COL[d.field]; if (!col) return fail('Nezināms bilžu lauks');
  const t = await byId(db, d.id); if (!t) return fail('Pieteikums nav atrasts — iespējams, tas ir izdzēsts');
  const r = photoRight(me, t, d.field); if (r) return fail(r);
  const url = String(d.url || '').trim(), have = urlList(t[col[0]]), left = have.filter(x => x !== url);
  if (left.length === have.length) return fail('Bilde nav atrasta — atjaunojiet lapu');
  await db.prepare('UPDATE kais_task SET ' + col[0] + ' = ?, vesture = ?, sheet = 0 WHERE id = ?').bind(left.join('\n'), logAs(me, t, 'Noņemta bilde: ' + col[1].toLowerCase() + ' (' + me.name + ')'), t.id).run();
  return { status: 'success', tasks: await tasks(db) };
}
/** Kurjera atbilde (siadarbs.js) → vēsturē */
async function logAnswer(db, d, me) {
  const t = await byId(db, (d || {}).id); if (!t || !me) return;
  await db.prepare('UPDATE kais_task SET vesture = ? WHERE id = ?').bind(log(t, d.ok ? 'Pieņemts (' + me.name + ')' : 'Kurjers nevar šajā datumā: ' + String(d.reason || '').slice(0, 200) + ' (' + me.name + ')'), t.id).run();
}

/* ---------- atskaite (HTML → lietotne drukā / saglabā PDF), kā Izvešanā ---------- */
const MONTHS = ['janvāris', 'februāris', 'marts', 'aprīlis', 'maijs', 'jūnijs', 'jūlijs', 'augusts', 'septembris', 'oktobris', 'novembris', 'decembris'];
const matK = (m) => { const s = String(m || '').toLowerCase(); return s.includes('mix') || (s.includes('sāl') && s.includes('smil')) ? 'mix' : s.includes('sāl') || s.includes('sal') ? 'salt' : s.includes('smil') ? 'sand' : 'other'; };
const nb = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isNaN(n) ? 0 : n; };
export async function reportData(db, year, month) {
  const o = { year, month, addr: {}, count: 0, months: [], items: [], speedH: 0, speedN: 0, ord: 0, n: 0 };
  for (let i = 0; i < 12; i++) o.months.push({ n: 0, salt: 0, sand: 0, mix: 0, other: 0, total: 0 });
  for (const t of await all(db, "SELECT * FROM kais_task WHERE dzests = '' ORDER BY row")) {
    const d = pd(t.datums); if (!d || d.getUTCFullYear() !== year || (month >= 0 && d.getUTCMonth() !== month)) continue;
    o.n++; o.ord += nb(t.maisi);
    if (t.statuss !== DONE) continue;
    const address = String(t.adrese || '—').trim() || '—', a = o.addr[address] || (o.addr[address] = { n: 0, salt: 0, sand: 0, mix: 0, other: 0, total: 0 });
    const v = nb(t.piegadati), k = matK(t.materials), mo = o.months[d.getUTCMonth()];
    a.n++; a[k] += v; a.total += v; mo.n++; mo[k] += v; mo.total += v; o.count++;
    const dn = pd(t.piegadats); if (dn && dn >= d) { o.speedH += (dn - d) / 36e5; o.speedN++; }
    o.items.push({ date: dmy(d), done: dn ? dmy(dn) : '', address, mat: t.materials || '—', k, bags: v, sia: t.kurjers || '',
      before: urlList(t.foto_pirms).filter(u => /^https?:/.test(u)), after: urlList(t.foto_pec).filter(u => /^https?:/.test(u)) });
  }
  return o;
}
function reportHtml(rep) {
  const nowS = nowLV(), today = nowS.slice(0, 10);
  const period = rep.month >= 0 ? MONTHS[rep.month].charAt(0).toUpperCase() + MONTHS[rep.month].slice(1) + ' ' + rep.year : rep.year + '. gads';
  const KEYS = ['salt', 'sand', 'mix', 'other'];
  const KIND = { salt: { t: 'Sāls', c: '#5c6f86', s: '#d8e6f2' }, sand: { t: 'Smiltis', c: '#b7862a', s: '#f4e4b4' }, mix: { t: 'Sāls/smilts mix', c: '#8b5a2b', s: '#eee5dc' }, other: { t: 'Cits', c: '#6d7672', s: '#e5e7e6' } };
  const ACC = '#d8e6f2', INK = '#17201c', INK2 = '#4a534f', MUTED = '#6d7672', LINE = '#dfe5e2', CARD = '#f3f5f4', ZEBRA = '#fafbfa';
  const f0 = (n) => { const r = Math.round(n * 10) / 10; return r ? String(r).replace('.', ',') : '–'; };
  const kg = (n) => n ? Math.round(n * BAG_KG).toLocaleString('lv-LV') + ' kg' : '–';
  const pct = (v, max) => max > 0 ? Math.max(v > 0 ? 1.5 : 0, Math.round(v / max * 1000) / 10) : 0;
  const cell_ = (w, color) => '<td width="' + w + '%" style="width:' + w + '%;border-top:6px solid ' + color + ';font-size:1px;line-height:1px;padding:0">&nbsp;</td>';
  const bar = (v, max, color) => { const p = pct(v, max); return '<table class="bar"><tr>' + (p > 0 ? cell_(p, color) : '') + (p < 100 ? cell_(100 - p, '#ffffff') : '') + '</tr></table>'; };
  const card = (title, hint, body) => '<table class="card"><tr><td class="ci">' + (title ? '<div class="ct">' + title + (hint ? ' <span class="ch">' + hint + '</span>' : '') + '</div>' : '') + body + '</td></tr></table>';
  const grand = { n: 0, salt: 0, sand: 0, mix: 0, other: 0, total: 0 };
  Object.keys(rep.addr).forEach(a => { const o = rep.addr[a]; grand.n += o.n; KEYS.forEach(k => grand[k] += o[k]); grand.total += o.total; });
  const nAddr = Object.keys(rep.addr).length;
  const head = '<table class="top"><tr><td class="brand"><div class="bn">SELECTUM HOME</div><div class="bs">Kaisāmmateriāla atskaite · sāls, smiltis, mix</div></td>' +
    '<td class="tr"><div class="bd">' + today + '</div><div class="bs">' + period + '</div></td></tr></table>' +
    '<table class="band"><tr><td class="sl"><div class="st">Kaisāmmateriāls · ' + period + '</div><div class="ss">Piegādātie pieteikumi, pēc pieteikuma datuma · 1 maiss = ' + BAG_KG + ' kg</div></td>' +
    '<td class="sr"><span class="big">' + f0(grand.total) + '</span> <span class="u">maisi · ' + kg(grand.total) + '</span></td></tr></table>';
  const wrap = (inner) => '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Kaisāmmateriāla atskaite · ' + period + '</title><style>' +
    '@page{size:A4;margin:14mm}html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    'body{font-family:Manrope,-apple-system,"Segoe UI",Arial,sans-serif;font-size:11px;line-height:1.35;color:' + INK + ';margin:0;background:#fff}' +
    'table{border-collapse:collapse;width:100%}td,th{vertical-align:middle}tr{page-break-inside:avoid;break-inside:avoid}' +
    '.top td{padding:0 0 12px}.bn{font-size:13px;font-weight:800;letter-spacing:-.02em}.bs{font-size:10px;color:' + MUTED + ';margin-top:1px}.tr{text-align:right}.bd{font-size:12px;font-weight:700}' +
    '.band{background:' + ACC + ';border-radius:14px}.band td{padding:14px 16px}.sl{width:62%}.sr{width:38%;text-align:right;white-space:nowrap}' +
    '.st{font-size:22px;font-weight:800;letter-spacing:-.02em}.ss{font-size:11px;color:' + INK2 + ';margin-top:3px}.big{font-size:24px;font-weight:800}.u{font-size:11px;color:' + INK2 + '}' +
    '.card{background:' + CARD + ';border-radius:12px;margin-top:10px}.ci{padding:12px 14px 13px}.ct{font-size:12.5px;font-weight:800;margin-bottom:8px}.ch{font-size:10px;font-weight:400;color:' + MUTED + ';margin-left:6px}' +
    '.h2{font-size:15px;font-weight:800;margin:14px 0 8px}.kpis{margin-top:10px}.kpi{background:' + CARD + ';border-radius:12px;padding:10px 12px 11px;width:18.4%}.gap{width:2%}.kl{font-size:10px;color:' + MUTED + '}' +
    '.kv{font-size:18px;font-weight:800;margin-top:3px}.ku{font-size:10.5px;font-weight:400;color:' + MUTED + '}.kinds td{padding:4px 0;border:0}.kn{width:26%;font-weight:700}.kb{padding-right:8px !important}' +
    '.bar{table-layout:fixed}.bar td{height:6px;padding:0;border:0}.kvv{width:22%;text-align:right;font-weight:700;white-space:nowrap}.kp{width:9%;text-align:right;color:' + MUTED + '}' +
    '.dt{border-collapse:separate;border-spacing:0;margin-top:2px}.dt th{background:' + INK + ';color:#fff;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding:7px;text-align:left}' +
    '.dt th.f{border-radius:8px 0 0 8px}.dt th.l{border-radius:0 8px 8px 0}.dt td{font-size:11px;padding:6px 7px;border-bottom:1px solid ' + LINE + '}.dt tr.zb td{background:' + ZEBRA + '}' +
    '.r{text-align:right !important;white-space:nowrap}.b{font-weight:700}.nw{white-space:nowrap}.z{color:#b9c0bd}.n{color:' + MUTED + ';width:18px;font-size:10px}' +
    'tr.tot td{font-weight:800;font-size:12px;background:' + ACC + ';border-bottom:0;padding:9px 7px}.chip{display:inline-block;border-radius:999px;padding:1px 8px;font-size:10px;font-weight:700;white-space:nowrap}' +
    '.empty{padding:28px;text-align:center;color:' + MUTED + ';font-size:12.5px}.foot{margin-top:16px;border-top:1px solid ' + LINE + '}.foot td{padding-top:7px;font-size:9.5px;color:' + MUTED + '}.foot .fr{text-align:right}' +
    '.newpage{page-break-before:always}.ap td{font-size:10.5px;padding:5px 6px}.ph{white-space:nowrap}.ph a{display:inline-block;margin:0 4px 0 0;vertical-align:top}.ph img{width:78px;height:58px;object-fit:cover;border-radius:6px;display:block;background:' + CARD + '}.more{font-size:10px;color:' + MUTED + '}' +
    '</style></head><body>' + inner + '<table class="foot"><tr><td>SELECTUM HOME · vaitkevix.cloud/sh · Kaisāmmateriāla atskaite · sagatavots ' + nowS + '</td><td class="fr">© VAITKEVIX, SIA</td></tr></table></body></html>';
  if (!rep.count) return wrap(head + card('', '', '<div class="empty">Šajā periodā nav piegādātu pieteikumu</div>'));
  const kpi = (label, value, unit, accent) => '<td class="kpi"' + (accent ? ' style="background:' + ACC + '"' : '') + '><div class="kl">' + label + '</div><div class="kv">' + value + '<span class="ku">' + (unit ? ' ' + unit : '') + '</span></div></td>';
  const sp = rep.speedN ? rep.speedH / rep.speedN : null, speedTxt = sp == null ? '–' : sp < 24 ? Math.max(1, Math.round(sp)) + ' h' : f0(sp / 24) + ' d.';
  const kpis = '<table class="kpis"><tr>' + kpi('Piegādāts', f0(grand.total), 'maisi', true) + '<td class="gap"></td>' + kpi('Svars', kg(grand.total), '') + '<td class="gap"></td>' +
    kpi('Piegādes', grand.n + ' / ' + rep.n, '') + '<td class="gap"></td>' + kpi('Adreses', nAddr, '') + '<td class="gap"></td>' + kpi('Vidēji piegādā', speedTxt, '') + '</tr></table>';
  const kindRows = KEYS.filter(k => grand[k] > 0).map(k => '<tr><td class="kn">' + KIND[k].t + '</td><td class="kb">' + bar(grand[k], grand.total, KIND[k].c) + '</td><td class="kvv">' + f0(grand[k]) + ' maisi · ' + kg(grand[k]) + '</td><td class="kp">' + (grand.total ? Math.round(grand[k] / grand.total * 100) : 0) + '%</td></tr>').join('');
  let monthsBlock = '';
  if (rep.month < 0) { const maxM = Math.max.apply(null, rep.months.map(m => m.total));
    monthsBlock = card('Pa mēnešiem', '', '<table class="kinds">' + rep.months.map((m, i) => !m.total && !m.n ? '' : '<tr><td class="kn">' + MONTHS[i].charAt(0).toUpperCase() + MONTHS[i].slice(1) + '</td><td class="kb">' + bar(m.total, maxM, INK) + '</td><td class="kvv">' + f0(m.total) + ' maisi</td><td class="kp">' + m.n + '×</td></tr>').join('') + '</table>'); }
  const names = Object.keys(rep.addr).sort((a, b) => a.localeCompare(b, 'lv')), COLK = KEYS.filter(k => grand[k] > 0);
  const cells = o => '<td class="r">' + o.n + '</td>' + COLK.map(k => '<td class="r' + (o[k] ? '' : ' z') + '">' + f0(o[k]) + '</td>').join('') + '<td class="r b">' + f0(o.total) + '</td><td class="r">' + kg(o.total) + '</td>';
  const table = '<div class="h2">Pa adresēm <span class="ch">' + nAddr + (nAddr === 1 ? ' adrese' : ' adreses') + ' · maisi</span></div><table class="dt"><thead><tr><th class="f"></th><th>Adrese</th><th class="r">Reizes</th>' +
    COLK.map(k => '<th class="r">' + KIND[k].t + '</th>').join('') + '<th class="r">Kopā</th><th class="r l">kg</th></tr></thead><tbody>' +
    names.map((n, i) => '<tr class="' + (i % 2 ? 'zb' : '') + '"><td class="n">' + (i + 1) + '</td><td>' + esc(n) + '</td>' + cells(rep.addr[n]) + '</tr>').join('') +
    '<tr class="tot"><td></td><td>Pavisam kopā</td>' + cells(grand) + '</tr></tbody></table>';
  const links = (arr, label) => arr.slice(0, 2).map((u, i) => '<a href="' + esc(u) + '"><img src="' + esc(u.replace(/([?&]sz=)w\d+/, '$1w400')) + '" alt="' + label + ' ' + (i + 1) + '"></a>').join('') + (arr.length > 2 ? '<span class="more">+' + (arr.length - 2) + '</span>' : '');
  const pk = d => { const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(d); return m ? m[3] + m[2] + m[1] : d; };
  const items = rep.items.slice().sort((a, b) => pk(a.date) < pk(b.date) ? -1 : pk(a.date) > pk(b.date) ? 1 : 0);
  const appendix = '<div class="newpage"></div><div class="h2">Piegādātie pieteikumi ar bildēm <span class="ch">' + items.length + ' pieteikumi</span></div>' +
    '<table class="dt ap"><thead><tr><th class="f"></th><th>Pieteikts</th><th>Piegādāts</th><th>Adrese</th><th>Materiāls</th><th class="r">Maisi</th><th>Kurjers</th><th class="l">Bildes</th></tr></thead><tbody>' +
    items.map((it, i) => '<tr class="' + (i % 2 ? 'zb' : '') + '"><td class="n">' + (i + 1) + '</td><td class="nw">' + esc(it.date) + '</td><td class="nw">' + (esc(it.done) || '<span class="z">–</span>') + '</td><td>' + esc(it.address) + '</td>' +
      '<td><span class="chip" style="background:' + KIND[it.k].s + '">' + esc(it.mat) + '</span></td><td class="r b">' + f0(it.bags) + '</td><td>' + esc(it.sia) + '</td><td class="ph">' + (links(it.after.concat(it.before), 'Bilde') || '<span class="z">nav</span>') + '</td></tr>').join('') + '</tbody></table>';
  return wrap(head + kpis + card('Pa materiāliem', '', '<table class="kinds">' + kindRows + '</table>') + monthsBlock + table + appendix);
}
export async function reportPdf(db, year, month) {
  year = parseInt(year, 10); month = (month === '' || month == null) ? -1 : parseInt(month, 10);
  if (!year) return fail('Nav norādīts gads');
  if (isNaN(month) || month < -1 || month > 11) month = -1;
  const rep = await reportData(db, year, month);
  return { status: 'success', name: 'Kaisammaterials_atskaite_' + year + (month >= 0 ? '-' + ('0' + (month + 1)).slice(-2) : '') + '.pdf', html: reportHtml(rep), count: rep.count };
}

/* ---------- AI (Claude): ziņa → pieteikums, bildes pārbaude, jautājumi, kopsavilkums ---------- */
function matchAddr(a, list) {
  const n = x => String(x || '').toLowerCase().replace(/^(j|vnī) ?\| ?|^(kk|ir|ee) /, '').replace(/\s+/g, ' ').trim();
  const q = n(a); if (!q) return '';
  const ex = list.find(x => n(x) === q); if (ex) return ex;
  const m = /^(.*?\D)\s(\d+[a-z]?(?:\s?k-\d+)?)$/.exec(q);
  const hits = list.filter(x => { const e = n(x); if (e.indexOf(q) === 0) return true; if (!m || e.indexOf(m[1]) < 0) return false; return e.split(/[,/]/).some(part => part.trim().replace(m[1], '').trim() === m[2]); });
  return hits.length === 1 ? hits[0] : '';
}
export async function ai(env, fn, a) {
  const db = env.DB;
  try {
    await AI.aiLimit(db, 'kais', AI_DAILY);
    if (fn === 'aiParseMessage') {
      const text = String(a[0] || '').trim().slice(0, 2000); if (!text) return fail('Nav teksta');
      const L = await initialData(db);
      const prompt = 'No šīs ziņas izveido kaisāmmateriāla (sāls, smilts) piegādes pieteikumu.\n\nZIŅA:\n' + text + '\n\nADREŠU SARAKSTS (izvēlies tieši vienu no šiem vai ""):\n' + L.addresses.join('\n') + '\n\n' +
        'PASŪTĪTĀJI (izvēlies vienu no šiem vai ""):\n' + L.people.join('\n') + '\n\nMATERIĀLI (izvēlies vienu no šiem):\n' + L.materials.join('\n') + '\n\n' +
        'Atbildi TIKAI ar JSON: {"address":"", "requester":"", "material":"", "bags":"maisu skaits (1 maiss = ' + BAG_KG + ' kg; ja minēti kg, pārrēķini) vai \\"\\"", "urgent":true/false, "comment":"īss komentārs latviski ar pārējo informāciju (kur nolikt, piekļuve), bez adreses un daudzuma"}. ' +
        'Ja adrese ziņā rakstīta saīsināti, atrodi atbilstošo no saraksta.';
      const j = AI.aiJson(await AI.aiContent(env, prompt, 3000)); if (!j) return fail('AI nesaprata ziņu');
      j.address = matchAddr(j.address, L.addresses); if (L.people.indexOf(j.requester) < 0) j.requester = '';
      if (L.materials.indexOf(j.material) < 0) j.material = '';
      const b = parseInt(j.bags, 10); j.bags = b > 0 && b < 1000 ? b : '';
      return { status: 'success', data: j };
    }
    if (fn === 'aiCheckPhoto') {
      const prompt = 'Šī ir bilde kaisāmmateriāla (sāls/smilts maisi) pieteikumam vai piegādei. Atbildi TIKAI ar JSON: {"ok":true/false, "bags":maisu skaits bildē vai null, "note":"ja ok=false, īsi latviski kāpēc (piem., izplūdusi, tumša, nav redzama vieta vai maisi)"}.';
      const j = AI.aiJson(await AI.aiContent(env, [AI.imgPart(a[0]), { type: 'text', text: prompt }], 2000)); if (!j) return fail('AI neatbildēja');
      return { status: 'success', data: { ok: j.ok !== false, bags: parseInt(j.bags, 10) || null, note: String(j.note || '') } };
    }
    if (fn === 'aiAsk') {
      const question = String(a[0] || '').trim().slice(0, 400); if (!question) return fail('Nav jautājuma');
      const agg = {}, mon = {};
      (await tasks(db)).forEach(t => { const m = /(\d\d)\.(\d\d)\.(\d{4})/.exec(String(t.date)); if (!m) return;
        const ym = m[3] + '-' + m[2], key = ym + '|' + t.address + '|' + (t.material || '—');
        const o = agg[key] || (agg[key] = { n: 0, done: 0, bags: 0, open: 0, prob: 0 }), M = mon[ym] || (mon[ym] = { n: 0, done: 0, bags: 0, open: 0 });
        o.n++; M.n++; if (t.status === DONE) { o.done++; M.done++; o.bags += nb(t.m3Hauled); M.bags += nb(t.m3Hauled); } else if (t.status === PENDING) { o.open++; M.open++; } if (t.problem) o.prob++; });
      const monLines = Object.keys(mon).sort().map(ym => ym + ': ' + mon[ym].n + ' pieteikumi, ' + mon[ym].done + ' piegādāti, ' + mon[ym].bags + ' maisi, ' + mon[ym].open + ' gaida');
      const rows = Object.keys(agg).sort().map(key => { const o = agg[key]; return key.split('|').join(';') + ';' + o.n + ';' + o.done + ';' + o.bags + ';' + o.open + (o.prob ? ';problēmas ' + o.prob : ''); });
      const system = 'Tu atbildi uz jautājumiem par kaisāmmateriāla (sāls, smilts) piegāžu datiem. 1 maiss = ' + BAG_KG + ' kg. Atbildi latviski, īsi (līdz 6 teikumiem), ar konkrētiem skaitļiem. Šodien ir ' + nowLV().slice(0, 10) + '. Ja datos atbildes nav, pasaki to.';
      const prompt = 'KOPĀ PA MĒNEŠIEM:\n' + monLines.join('\n') + '\n\nPA MĒNEŠIEM UN ADRESĒM (mēnesis;adrese;materiāls;pieteikumi;piegādāti;piegādātie maisi;gaida):\n' + rows.join('\n') + '\n\nJAUTĀJUMS: ' + question;
      return { status: 'success', text: await AI.aiContent(env, prompt, 6000, system) };
    }
    if (fn === 'aiMonthSummary') {
      const year = Number(a[0]), month = Number(a[1]), d = await reportData(db, year, month);
      const lines = Object.keys(d.addr).map(x => { const o = d.addr[x]; return x + ': ' + o.n + ' piegādes, ' + o.total + ' maisi (sāls ' + o.salt + ', smiltis ' + o.sand + ', mix ' + o.mix + ')'; });
      const prompt = 'Periods: ' + (month >= 0 ? (month + 1) + '. mēnesis ' : '') + year + '. gads. Pieteikumi: ' + d.n + ', piegādāti: ' + d.count + '. 1 maiss = ' + BAG_KG + ' kg. Vidējais laiks līdz piegādei: ' + (d.speedN ? Math.round(d.speedH / d.speedN) + ' h' : 'nav datu') + '.\n' +
        'Pa adresēm:\n' + lines.join('\n') + '\n\nUzraksti īsu kopsavilkumu latviski (4–6 teikumi) vadībai: kopējais apjoms (maisi un kg), lielākās adreses, materiālu sadalījums, ātrums, kam pievērst uzmanību. Bez virsrakstiem un saraksta zīmēm.';
      return { status: 'success', text: await AI.aiContent(env, prompt, 6000) };
    }
  } catch (e) { return fail(String(e && e.message || e)); }
  return fail('Nezināma darbība');
}

/** Nesinhronizētās rindas → tabula (jaunas pieliek beigās ar kg formulām, esošās atjauno pēc ID kolonnā A) */
export async function pushSheet(env) {
  if (!env.GOOGLE_SA || (await kvGet(env.DB, 'noGoogle')) === '1') return;
  const db = env.DB, list = await all(db, 'SELECT * FROM kais_task WHERE sheet = 0 ORDER BY row LIMIT 50');
  if (!list.length) return;
  const ids = (await G.read(env, TAB, 'A:A')).map(r => String(r[0] || ''));
  for (const t of list) {
    const v = [t.id, t.datums, G.txt(t.adrese), G.txt(t.pasutitajs), G.txt(t.materials), t.maisi, G.txt(t.komentars), t.foto_pirms, t.statuss, G.txt(t.kurjers), t.foto_pec, t.piegadati, G.txt(t.kurj_kom), t.piegadats];
    let n = ids.indexOf(t.id) + 1;
    if (!n) { n = await G.appendUser(env, TAB, [v]); ids[n - 1] = t.id; }
    else await G.writeUser(env, TAB, 'A' + n + ':N' + n, [v]);
    if (n) await G.writeUser(env, TAB, 'O' + n + ':P' + n, [['=IF(F' + n + '="";"";F' + n + '*' + BAG_KG + ')', '=IF(L' + n + '="";"";L' + n + '*' + BAG_KG + ')']]);
    await db.prepare('UPDATE kais_task SET sheet = 1 WHERE id = ?').bind(t.id).run();
  }
}

/** Vienreizējs imports no tabulas (rindas numurs = rowIndex, kā līdz šim). Esošos ID nepārraksta. */
export async function imports(env) {
  const v = await G.read(env, TAB, 'A1:N');
  const st = [], db = env.DB, have = new Set((await all(db, 'SELECT id FROM kais_task')).map(r => r.id));
  v.forEach((r, i) => { const id = String(r[0] || '').trim(); if (!i || !id || have.has(id)) return; have.add(id);
    const s = (k) => String(r[k] == null ? '' : r[k]);
    st.push(db.prepare('INSERT OR IGNORE INTO kais_task (id, row, datums, adrese, pasutitajs, materials, maisi, komentars, foto_pirms, statuss, kurjers, foto_pec, piegadati, kurj_kom, piegadats, sheet) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)')
      .bind(id, i + 1, s(1), s(2), s(3), s(4), s(5), s(6), s(7), s(8) || PENDING, s(9), s(10), s(11), s(12), s(13))); });
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  await cache(db);
  return { lapa: v.length - 1, ievesti: st.length };
}

/** /kais?fn=… bez Apps Script. Atgriež Response teksta saturu vai null (→ vecais ceļš) */
/* Kas ir sesijā: kurjers (SIA ar kais='kurjers'), admins (portāla vai kais), pieteicējs */
const isAdm = (me) => !!me && !me.company && ((me.perms || {}).portal === 'admin' || (me.perms || {}).kais === 'admin');
export async function handle(env, ctx, fn, args, gas, me) {
  const db = env.DB, a = Array.isArray(args) ? args : [];
  if (fn === 'getTasks') return await tasks(db);
  if (fn === 'getInitialData') { const r = await initialData(db); if (!me) r.phones = {}; r.ai = !!env.ANTHROPIC_API_KEY; return r; }
  if (fn === 'saveTask') { const d = Object.assign({}, a[0] || {}); if (me && !isAdm(me)) d.requester = me.name; return await saveTask(env, ctx, gas, d); }
  if (fn === 'updateTask') return await updateTask(env, a[0], me);
  if (fn === 'deleteTask') return await deleteTask(env, a[0], me);
  if (fn === 'addPhotos') return await addPhotos(env, gas, a[0], me);
  if (fn === 'removePhoto') return await removePhoto(env, a[0], me);
  if (fn === 'reportPdf') return await reportPdf(db, a[0], a[1]);
  if (/^ai/.test(fn)) return await ai(env, fn, a);
  if (fn === 'completeTask') {
    const d = Object.assign({}, a[0] || {});
    if (me) {
      const kurj = (me.perms || {}).kais === 'kurjers';
      if (!kurj && !isAdm(me)) return { status: 'error', message: 'Piegādi atzīmēt var tikai kurjers vai administrators' };
      if (!isAdm(me)) d.sia = me.name;   // kurjers atzīmē tikai uz sava vārda
    }
    return await completeTask(env, ctx, gas, d);
  }
  if (fn === 'carrierAnswer') { const r = await answer(env, 'kais', a[0], me); if (r.status === 'success') { await logAnswer(db, a[0], me).catch(() => 0); r.tasks = await tasks(db); } return r; }
  if (fn === 'reportProblem') return await reportProblem(env, gas, a[0], me);
  if (fn === 'cancelTask') return await cancelTask(env, a[0], me);
  if (fn === 'regList') return await regList(db, me);
  if (fn === 'regSave') return await regSave(env, a[0], me);
  if (fn === 'geocodeAddresses') return await geocodeAddresses(db, a[0]);
  if (fn === 'saveFileToDrive') return await savePhoto(env, gas, a[0], a[1] || 'bilde.jpg');
  return undefined;
}

/** Pārslēgšana uz D1: kv «kais:switch» = '1' → (kad vecā rinda tukša) imports no tabulas → kais:native = '1'. Rezultāts kv «kais:switchLog». */
export async function maybeSwitch(env) {
  const db = env.DB;
  if ((await kvGet(db, 'kais:switch')) !== '1' || await isNative(env) || !env.GOOGLE_SA) return;
  const q = await db.prepare("SELECT COUNT(*) n FROM izv_q WHERE part = 0 AND fn LIKE 'kais|%' AND err = ''").first();
  if (q && q.n) { await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('kais:switchLog', ?)").bind('gaida rindu: ' + q.n).run(); return; }
  const r = await imports(env);
  await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('kais:native', '1'), ('kais:switch', 'done'), ('kais:switchLog', ?)").bind(new Date().toISOString() + ' ' + JSON.stringify(r)).run();
}
