// SH | Personāls — bez Apps Script: pieņemšana darbā un atvaļinājumi D1 (pers_hire, pers_vac), e-pasts caur Cloudflare (mail.js). © VAITKEVIX
// Ieslēdz kv «pers:native» = '1' (pēc imports()). Darbības un atbildes — tādas pašas kā vecajam GAS doPost (lietotne nemainās).
// Google kalendārs (CALENDAR_ID) vairs netiek lietots — lietotnes kalendārs lasa D1.
import * as G from './sheets.js';
import * as M from './mail.js';
import { personByPin, people } from './portal.js';
import { master, publicLists } from './master.js';
import { anorm } from './util.js';
import { normPhone as dlPhone, workerHours } from './darbalaiks.js';
import { allAlgas } from './objinfo.js';
import * as PC from './perscard.js';
import * as AB from './prombutnes.js';
import { audit } from './audit.js';
import { aiCall, aiLimit } from './ai.js';

const TAB = { hire: 'Personāls · Pieņemšana', vac: 'Personāls · Atvaļinājumi', users: '⚙ Personāls Lietotāji', lists: '⚙ Personāls Saraksti', set: '⚙ Personāls Iestatījumi' };
const HIRE_HEADERS = ['ID', 'Iesniegts', 'Iesniedza', 'Vārds, Uzvārds', 'Personas kods', 'Deklarētā adrese', 'Telefons', 'E-pasts', 'Invaliditāte', 'Pensionārs', 'Veselības pārbaude',
  'SIA', 'Objekts', 'Amats', 'Sāk strādāt', 'Alga (EUR)', 'Banka', 'IBAN', 'Piezīmes', 'Statuss', 'Admina komentārs', 'Kalendāra notikums', 'Begin Time'];
const HIRE_COLS = ['id', 'iesniegts', 'iesniedza', 'vards', 'pk', 'adrese', 'tel', 'epasts', 'inval', 'pens', 'vesel', 'sia', 'objekts', 'amats', 'sakums', 'alga', 'banka', 'iban',
  'piezimes', 'statuss', 'komentars', 'kal', 'begin_time'];
const VAC_HEADERS = ['ID', 'Iesniegts', 'Iesniedza', 'Darbinieks', 'SIA', 'Objekts', 'Amats', 'Veids', 'No', 'Līdz', 'Kalendārās dienas', 'Darba dienas', 'Aizvietotājs',
  'Piezīmes', 'Statuss', 'Admina komentārs', 'Kalendāra notikums'];
const VAC_COLS = ['id', 'iesniegts', 'iesniedza', 'darbinieks', 'sia', 'objekts', 'amats', 'veids', 'no', 'lidz', 'kal_dienas', 'darba_dienas', 'aizv', 'piezimes', 'statuss', 'komentars', 'kal'];
const CHG_HEADERS = ['ID', 'Iesniegts', 'Iesniedza', 'Darbinieks', 'Kas mainās', 'Spēkā no', 'SIA (bija)', 'Objekts (bija)', 'Jaunā SIA', 'Jaunais objekts', 'Jaunais amats',
  'Jaunā alga (EUR)', 'Slodze', 'Stundas nedēļā', 'Jaunā adrese', 'Jaunais telefons', 'Jaunais e-pasts', 'Jaunā banka', 'Jaunais IBAN', 'Invaliditāte', 'Pensionārs',
  'Pēdējā darba diena', 'Beigu iemesls', 'Piezīmes', 'Statuss', 'Admina komentārs'];
const CHG_COLS = ['id', 'iesniegts', 'iesniedza', 'darbinieks', 'veids', 'speka_no', 'sia_bija', 'objekts_bija', 'sia', 'objekts', 'amats', 'alga', 'slodze', 'stundas', 'adrese', 'tel', 'epasts',
  'banka', 'iban', 'inval', 'pens', 'beigu_datums', 'iemesls', 'piezimes', 'statuss', 'komentars'];
const CHG_TYPES = ['Amats / objekts / SIA', 'Alga / slodze', 'Personas dati', 'Darba attiecību beigas'];
const SLODZE = ['Pilna slodze', 'Nepilna slodze'];
const TBL = { hire: 'pers_hire', vac: 'pers_vac', chg: 'pers_chg', bonus: 'pers_bonus' }, PFX_TBL = { P: 'pers_hire', A: 'pers_vac', G: 'pers_chg', M: 'pers_bonus' };
const BONUS_HEADERS = ['ID', 'Iesniegts', 'Iesniedza', 'Darbinieks', 'Mēnesis', 'Iemesls', 'Summa (EUR)', 'Objekts', 'Piezīmes', 'Statuss', 'Admina komentārs'];
const BONUS_COLS = ['id', 'iesniegts', 'iesniedza', 'darbinieks', 'menesis', 'iemesls', 'summa', 'objekts', 'piezimes', 'statuss', 'komentars'];
const BONUS_REASONS = ['Par labu darbu', 'Papilddarbs', 'Aizvietošana', 'Strādāja atvaļinājuma laikā', 'Virsstundas', 'Cits'];
const BEGIN_TIME = ['Kodu kalkulators', 'Aplikācija viedtālrunī'];
const STATUSES = ['Jauns', 'Apstrādē', 'Apstiprināts', 'Noraidīts'];
const INVAL = ['NĒ', '1. grupa', '2. grupa', '3. grupa'];
const OBJ_SEP = '; ', AM_SEP = ' — ';
const READS = ['login', 'records', 'calendar', 'days', 'pay', 'employee', 'mailSet', 'docGet', 'gdprExport', 'absList', 'mgrPay', 'myEmps'], WRITES = ['absSave', 'absDel', 'hire', 'vacation', 'change', 'bonus', 'status', 'delete', 'saveMailSet', 'resend', 'checkSet', 'docUpload', 'docSet', 'gdprAnon', 'endJob', 'aiBonus', 'ovpPhoto'];

const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const kvGet = async (db, k) => { const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); return r ? r.v : null; };
const kvSet = (db, k, v) => db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind(k, v);
const kvJson = async (db, k, def) => { try { return JSON.parse((await kvGet(db, k)) || '') || def; } catch (e) { return def; } };
export const isNative = async (env) => (await kvGet(env.DB, 'pers:native')) === '1';

/* ---------- objekti: "Turaidas 10 — Apkopēja, Sētnieks — 600 EUR; ..." (tāpat kā GAS) ---------- */
const splitObj = (v) => String(v || '').split(';').map(s => s.trim()).filter(Boolean);
function objPair(entry) {
  const parts = String(entry).split('—').map(x => x.trim());
  const name = parts.shift() || '';
  let alga = null;
  const last = parts[parts.length - 1];
  if (last && /^\d+([.,]\d+)?\s*(EUR|€)?$/i.test(last)) { alga = Number(last.replace(/[^\d.,]/g, '').replace(',', '.')); parts.pop(); }
  const amati = (parts[0] || '').split(',').map(a => a.trim()).filter(Boolean);
  return { name, amati, alga };
}
const objNames = (v) => splitObj(v).map(e => objPair(e).name).filter(Boolean);
function objAmati(v) { const out = []; splitObj(v).forEach(e => objPair(e).amati.forEach(a => { if (out.indexOf(a) < 0) out.push(a); })); return out; }
function objEntry(o, withAlga) {
  let s = o.name;
  if (o.amati.length) s += AM_SEP + o.amati.join(', ');
  if (withAlga && o.alga != null) s += AM_SEP + String(o.alga).replace('.', ',') + ' EUR';
  return s;
}
const noAlga = (v) => splitObj(v).map(e => objEntry(objPair(e), false)).join(OBJ_SEP);
const objAlgaSum = (v) => Math.round(splitObj(v).reduce((s, e) => s + (objPair(e).alga || 0), 0) * 100) / 100;
const eur = (n) => (Math.round(n * 100) / 100).toString().replace('.', ',') + ' EUR';
function parseObj(v, hire, keepAlga) {
  const byName = {}, order = [];
  splitObj(v).forEach(e => {
    const p = objPair(e), name = p.name.replace(/[;—]/g, ',').trim();
    if (!name) return;
    const k = name.toLowerCase();
    if (!byName[k]) { byName[k] = { name, amati: [], alga: null }; order.push(k); }
    p.amati.forEach(a => { a = a.replace(/[;—,]/g, ' ').trim(); if (a && byName[k].amati.indexOf(a) < 0) byName[k].amati.push(a); });
    if (p.alga != null) byName[k].alga = (byName[k].alga || 0) + p.alga;
  });
  if (!order.length) throw new Error('Pievienojiet vismaz vienu objektu.');
  if (hire) {
    const noAm = order.filter(k => !byName[k].amati.length).map(k => byName[k].name);
    if (noAm.length) throw new Error('Izvēlieties amatu objektam: ' + noAm.join(', '));
    const noA = order.filter(k => !(byName[k].alga > 0)).map(k => byName[k].name);
    if (noA.length) throw new Error('Norādiet algu objektam: ' + noA.join(', '));
  }
  return order.map(k => objEntry(byName[k], hire || (keepAlga && byName[k].alga > 0))).join(OBJ_SEP);
}

/* ---------- datumi (UTC «kalendāra» datumi; laiks — Rīga) ---------- */
const p2 = (n) => ('0' + n).slice(-2);
const dmy = (d) => p2(d.getUTCDate()) + '.' + p2(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear();
const dm = (d) => p2(d.getUTCDate()) + '.' + p2(d.getUTCMonth() + 1);
const iso = (d) => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
function stamp() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return p.day + '.' + p.month + '.' + p.year + ' ' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute;
}
function parseDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error('Nepareizs datums.');
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}
function toDate(v) { const m = String(v || '').match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/); return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : null; }
const addDays = (d, n) => new Date(d.getTime() + n * 864e5);

/* ---------- validācija ---------- */
function normPK(pk) {
  const d = String(pk || '').replace(/\D/g, '');
  if (d.length !== 11) throw new Error('Personas kodam jābūt 11 cipariem (piem. 010190-12345).');
  if (!d.startsWith('32')) {   // vecā formāta kodiem pārbauda kontrolciparu
    const w = [1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    let s = 0;
    for (let i = 0; i < 10; i++) s += +d[i] * w[i];
    if ((1101 - s) % 11 !== +d[10]) throw new Error('Personas kods nav derīgs — pārbaudiet ciparus.');
  }
  return d.slice(0, 6) + '-' + d.slice(6);
}
function normIBAN(v) {
  const s = String(v || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) throw new Error('Nepareizs IBAN formāts.');
  if (s.startsWith('LV') && s.length !== 21) throw new Error('Latvijas IBAN jābūt 21 simbolam (LV00XXXX0000000000000).');
  const r = s.slice(4) + s.slice(0, 4);
  let m = 0;
  for (const ch of r) { const part = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch; for (const dg of part) m = (m * 10 + +dg) % 97; }
  if (m !== 1) throw new Error('IBAN kontrolsumma nesakrīt — pārbaudiet numuru.');
  return s;
}
function normPhone(kods, nr) {
  const k = (String(kods || '').match(/\+\d{1,4}/) || [''])[0];
  if (!k) throw new Error('Izvēlieties valsts kodu.');
  let n = String(nr || '').replace(/[\s\-()]/g, '');
  if (n.startsWith(k)) n = n.slice(k.length);
  else if (n.startsWith('00' + k.slice(1))) n = n.slice(k.length + 1);
  if (!/^\d{6,12}$/.test(n)) throw new Error('Nepareizs telefona numurs.');
  if (k === '+371' && n.length !== 8) throw new Error('Latvijas numuram jābūt 8 cipariem.');
  return k + ' ' + n;
}

/* ---------- Latvijas svētku dienas un darba dienas ---------- */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4,
    f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}
const HOL = {};
export function lvHolidays(y) {
  if (HOL[y]) return HOL[y];
  const set = new Set();
  [[1, 1], [5, 1], [6, 23], [6, 24], [12, 24], [12, 25], [12, 26], [12, 31]].forEach(([m, d]) => set.add(iso(new Date(Date.UTC(y, m - 1, d)))));
  [[5, 4], [11, 18]].forEach(([m, d]) => {   // 4. maijs un 18. novembris — ja brīvdienā, pārceļ uz pirmdienu
    let dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCDay() === 6) dt = addDays(dt, 2); else if (dt.getUTCDay() === 0) dt = addDays(dt, 1);
    set.add(iso(dt));
  });
  const e = easter(y);
  set.add(iso(addDays(e, -2))); set.add(iso(addDays(e, 1)));   // Lielā Piektdiena, Otrās Lieldienas
  return (HOL[y] = set);
}
export function countDays(from, to) {
  let cal = 0, work = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    cal++;
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6 && !lvHolidays(d.getUTCFullYear()).has(iso(d))) work++;
  }
  return { cal, work };
}

/* ---------- iestatījumi un lietotāji ---------- */
const settings = (db) => kvJson(db, 'pers:set', {});
const yes = (S, key, def) => { const v = (String(S[key] || '').trim() || def).toUpperCase(); return v === 'JĀ' || v === 'JA' || v === 'YES'; };

/** PIN → { name, role } — tikai portāla PIN un pilnvaras perms.pers */
async function pinUser(db, pin, login) {
  pin = String(pin || '').trim(); login = String(login || '').trim().toLowerCase();
  if (!pin) return null;
  const p = await personByPin(db, pin);
  if (p) { const r = (p.perms && p.perms.pers) || ''; return r ? { name: p.name, role: (r === 'admin' || r === 'skatitajs' || r === 'izpilditajs') ? 'admin' : 'vaditajs', viewer: r === 'skatitajs',
    label: { admin: 'Administrators', izpilditajs: 'Izpildītājs', skatitajs: 'Skatītājs', vaditajs: 'Pieteicējs' }[r] } : null; }
  return null;   // 2026-11-24: vecais saraksts kv pers:users vairs nedod piekļuvi — tikai portāla PIN un pilnvaras (dati kv paliek kā arhīvs)
}
async function userEmail(db, name) {
  const n = String(name || '').trim().toLowerCase();
  const p = (await people(db)).find(x => x.name.trim().toLowerCase() === n && M.valid(x.email));
  if (p) return p.email.trim();
  const u = (await kvJson(db, 'pers:users', [])).find(r => String(r[0] || '').trim().toLowerCase() === n);
  return u && /@/.test(u[4] || '') ? String(u[4]).trim() : '';
}

/* ---------- ieraksti ---------- */
const rowsOf = (db, t) => all(db, 'SELECT * FROM ' + TBL[t] + " WHERE statuss != 'Dzēsts' ORDER BY row");   // «Dzēsts» — paslēpts, bet datubāzē paliek
const numOr = (v) => /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v;
async function nextId(db, prefix) {
  const tbl = PFX_TBL[prefix];
  let n = Number(await kvGet(db, 'pers:seq:' + prefix) || 0);
  (await all(db, 'SELECT id FROM ' + tbl)).forEach(r => { const m = /^[A-Z]+-(\d+)$/.exec(r.id); if (m && +m[1] > n) n = +m[1]; });
  n++;
  await kvSet(db, 'pers:seq:' + prefix, String(n)).run();
  return prefix + '-' + String(n).padStart(4, '0');
}
async function insert(db, tbl, cols, vals) {
  const mx = await db.prepare('SELECT MAX(row) m FROM ' + tbl).first();
  const c = ['row', ...cols];
  await db.prepare('INSERT INTO ' + tbl + ' (' + c.join(', ') + ') VALUES (' + c.map(() => '?').join(',') + ')').bind(((mx && mx.m) || 1) + 1, ...vals).run();
}

async function masterLists(db) { try { return publicLists(await master(db)); } catch (e) { return null; } }

async function getInit(db, user) {
  const lv = await kvJson(db, 'pers:lists', {});
  const ML = await masterLists(db);
  const MK = { 'SIA': 'sia', 'Banka': 'bankas', 'Atvaļinājuma veids': 'veidi', 'Amats': 'amati', 'Tālruņa kods': 'kodi', 'Objekts': 'objekti' };
  const colVals = (name) => (ML && MK[name] && (ML[MK[name]] || []).length) ? ML[MK[name]].slice() : (lv[name] || []).map(s => String(s || '').trim()).filter(Boolean);
  const employees = {}, objekti = new Set(colVals('Objekts'));
  (await rowsOf(db, 'hire')).forEach(r => {
    if (r.statuss === 'Noraidīts' || !r.vards) return;
    employees[r.vards.toLowerCase()] = { name: r.vards, sia: r.sia, objekts: noAlga(r.objekts), amats: r.amats };
    objNames(r.objekts).forEach(o => objekti.add(o));
  });
  (await rowsOf(db, 'vac')).forEach(r => {
    const name = r.darbinieks;
    if (name && !employees[name.toLowerCase()]) employees[name.toLowerCase()] = { name, sia: r.sia, objekts: r.objekts, amats: r.amats };
    objNames(r.objekts).forEach(o => objekti.add(o));
  });
  // esošās algas pa objektiem un amatiem (pēdējā nenoraidītā pieņemšana) — piedāvājums jaunai pieņemšanai
  const algas = {};
  (await rowsOf(db, 'hire')).forEach(r => { if (r.statuss === 'Noraidīts') return; splitObj(r.objekts).map(objPair).forEach(o => {
    if (!(o.alga > 0)) return; const k = o.name.trim().toLowerCase(), a = algas[k] || (algas[k] = {});
    if (o.amati.length > 1) a[o.amati.join(', ')] = o.alga; else (o.amati.length ? o.amati : ['']).forEach(am => a[am] = o.alga); }); });   // vairāku amatu alga — tikai tieši tādai kombinācijai
  // administrēšanā (Objekti → Algas) iestatītās algas ir galvenās — pārraksta vēsturi
  const OA = await allAlgas(db), ON = {}; (await all(db, 'SELECT anorm, adrese FROM objects')).forEach(o => ON[o.anorm] = o.adrese);
  Object.keys(OA).forEach(k => { const name = String(ON[k] || '').trim().toLowerCase(); if (!name) return; const a = algas[name] || (algas[name] = {}); OA[k].forEach(x => a[x.amats] = x.alga); });
  return {
    user, statuses: STATUSES, inval: INVAL, algas,
    lists: { sia: colVals('SIA'), bankas: colVals('Banka'), veidi: colVals('Atvaļinājuma veids'), amati: colVals('Amats'), kodi: colVals('Tālruņa kods'),
      objekti: [...objekti].sort((a, b) => a.localeCompare(b, 'lv')) },
    employees: Object.values(employees).sort((a, b) => a.name.localeCompare(b.name, 'lv'))
  };
}

const need = (f) => (k, label) => { const v = String(f[k] || '').trim(); if (!v) throw new Error('Aizpildiet lauku: ' + label); return v; };

async function submitHire(env, user, f) {
  const db = env.DB, req = need(f);
  const vards = req('vards', 'Vārds, Uzvārds');
  const pk = normPK(req('pk', 'Personas kods'));
  const adrese = req('adrese', 'Deklarētā adrese');
  const tel = normPhone(f.telKods, req('tel', 'Telefona numurs'));
  const epasts = String(f.epasts || '').trim();
  if (epasts && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(epasts)) throw new Error('Nepareiza e-pasta adrese.');
  const inval = INVAL.indexOf(f.inval) >= 0 ? f.inval : 'NĒ';
  const pens = f.pens === 'JĀ' ? 'JĀ' : 'NĒ';
  const vesel = f.vesel === 'IR' ? 'IR' : 'NAV';
  const bt = BEGIN_TIME.indexOf(f.begintime) >= 0 ? f.begintime : '';   // vairs netiek prasīts — darba laiku atzīmē ar SMS (Darba laiks)
  const sia = req('sia', 'SIA');
  const objekts = parseObj(f.objekts, true);
  const amats = objAmati(objekts).join(', ');
  const sakums = parseDate(req('sakums', 'Datums, ar kuru sāk strādāt'));
  const alga = objAlgaSum(objekts);
  const banka = req('banka', 'Banka');
  const iban = normIBAN(req('iban', 'IBAN'));
  const piez = String(f.piezimes || '').trim();
  // Dokumentu bildes (2026-12-08): OVP — ja nav bildes, «Gaida OVP»; invaliditāte — obligāti kartiņa + personas dokuments
  const docs = (Array.isArray(f.docs) ? f.docs : []).filter(d => d && /^data:image\//.test(String(d.data || ''))).slice(0, 4);
  const hasDoc = (t) => docs.some(d => d.tips === t);
  if (inval !== 'NĒ' && f.docs !== undefined && (!hasDoc('Invaliditātes apliecība') || !hasDoc('Pase / ID karte'))) throw new Error('Invaliditātei pievienojiet bildes: invaliditātes kartiņa un personas dokuments.');
  const ovp = f.docs === undefined ? '' : hasDoc('Veselības pārbaude') ? 'ok' : 'gaida';   // vecā lietotnes versija (bez docs) — kā līdz šim

  const dup = (await all(db, "SELECT id, sakums FROM pers_hire WHERE pk = ? AND statuss NOT IN ('Noraidīts', 'Dzēsts')", pk)).find(r => { const d = toDate(r.sakums); return d && d.getTime() === sakums.getTime(); });
  if (dup) throw new Error('Šis darbinieks ar šo datumu jau ir pieteikts (' + dup.id + ').');
  const id = await nextId(db, 'P');
  await insert(db, 'pers_hire', HIRE_COLS, [id, stamp(), user.name, vards, pk, adrese, tel, epasts, inval, pens, vesel, sia, objekts, amats, dmy(sakums), String(alga), banka, iban, piez, 'Jauns', '', '', bt]);
  if (ovp) await db.prepare('UPDATE pers_hire SET ovp = ? WHERE id = ?').bind(ovp, id).run();
  const docErr = [];
  for (const d of docs) { try { await PC.docPut(env, user, { vards, tips: d.tips, name: (d.tips || 'Dokuments') + ' ' + vards + '.jpg', data: d.data }); } catch (e) { docErr.push(d.tips + ': ' + (e.message || e)); } }

  const mailErr = await mailHire(env, { id, by: user.name, vards, pk, adrese, tel, epasts, inval, pens, vesel: vesel + (ovp === 'gaida' ? ' · gaida OVP bildi' : ovp === 'ok' ? ' · bilde pievienota' : ''), sia, objekts, amats, sakums: dmy(sakums), alga, banka, iban, piez, bt });
  if (mailErr) await db.prepare('UPDATE pers_hire SET mail_err = ? WHERE id = ?').bind(mailErr, id).run();
  return { id, mailErr, ovp, docErr: docErr.join('; ') };
}

function previewDays(no, lidz) { const a = parseDate(no), b = parseDate(lidz); return b < a ? null : countDays(a, b); }

async function submitVacation(env, user, f) {
  const db = env.DB, req = need(f);
  const darb = req('darbinieks', 'Darbinieks');
  const sia = req('sia', 'SIA');
  const objekts = parseObj(f.objekts, false);
  const myObj = objNames(objekts).map(o => o.toLowerCase());
  const amats = objAmati(objekts).join(', ');
  const veids = req('veids', 'Atvaļinājuma veids');
  const no = parseDate(req('no', 'No'));
  const lidz = parseDate(req('lidz', 'Līdz'));
  if (lidz < no) throw new Error('Datums "Līdz" nevar būt agrāks par "No".');
  const aizv = String(f.aizvietotajs || '').trim();
  const piez = String(f.piezimes || '').trim();
  const strada = f.strada === true || f.strada === 'Jā' || f.strada === '1' ? 'Jā' : '';   // strādās atvaļinājuma laikā
  const days = countDays(no, lidz);
  const warnings = [];
  (await rowsOf(db, 'vac')).forEach(r => {
    if (r.statuss === 'Noraidīts') return;
    const a = toDate(r.no), b = toDate(r.lidz);
    if (!a || !b || a > lidz || b < no) return;
    const name = String(r.darbinieks), range = dm(a) + '–' + dmy(b);
    if (name.trim().toLowerCase() === darb.toLowerCase()) throw new Error(darb + ' jau ir atvaļinājums šajā periodā (' + range + ', ' + r.id + ').');
    const common = objNames(r.objekts).filter(o => myObj.indexOf(o.toLowerCase()) >= 0);
    if (common.length) warnings.push(name + ' (' + common.join(', ') + ') arī būs atvaļinājumā ' + range);
  });
  const id = await nextId(db, 'A');
  await insert(db, 'pers_vac', VAC_COLS, [id, stamp(), user.name, darb, sia, objekts, amats, veids, dmy(no), dmy(lidz), String(days.cal), String(days.work), aizv, piez, 'Jauns', '', '']);
  if (strada) await db.prepare('UPDATE pers_vac SET strada = ? WHERE id = ?').bind(strada, id).run();

  const mailErr = await mailVacation(env, { id, by: user.name, darb, sia, objekts, amats, veids, no: dmy(no), lidz: dmy(lidz), cal: days.cal, work: days.work, aizv, piez, strada, warnings });
  if (mailErr) await db.prepare('UPDATE pers_vac SET mail_err = ? WHERE id = ?').bind(mailErr, id).run();
  return { id, days, warnings, mailErr };
}

/* ---------- Personāls → Darba laiks (dl_worker): apstiprināta pieņemšana / grozījumi pārnesas paši. © VAITKEVIX ---------- */
const dlAmats = (a) => /s[eē]tn/i.test(String(a || '')) ? 'set' : 'uzk';
function todayIso() { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value])); return p.year + '-' + p.month + '-' + p.day; }
/** Visi objekti ar amatu katrā (Darba laika dl_assign): [{ anorm, amats }] — tikai tie, kas ir objektu sarakstā */
async function dlObjs(db, objekts) {
  const out = [];
  for (const p of splitObj(objekts).map(objPair)) {
    const o = await db.prepare('SELECT anorm FROM objects WHERE anorm = ?').bind(anorm(p.name)).first(); if (!o) continue;
    const r = [...new Set(p.amati.map(dlAmats))]; out.push({ anorm: o.anorm, amats: r.length > 1 ? 'abi' : r[0] || '' });
  }
  return out;
}
async function setAssign(db, phone, list, fallback) {
  const keep = new Set(list.map(x => x.anorm));   // izņemtie → «nestrada» (nedzēš); Personālā apstiprinātie — apstiprināti
  const old = (await db.prepare("SELECT anorm FROM dl_assign WHERE phone = ? AND statuss != 'nestrada'").bind(phone).all()).results || [];
  await db.batch([...old.filter(x => !keep.has(x.anorm)).map(x => db.prepare("UPDATE dl_assign SET statuss = 'nestrada', apst_kas = 'Personāls' WHERE phone = ? AND anorm = ?").bind(phone, x.anorm)),
    ...list.map(x => db.prepare("INSERT INTO dl_assign (phone, anorm, amats, statuss, apst_kas, avots) VALUES (?, ?, ?, 'apstiprinats', 'Personāls', 'personals') ON CONFLICT(phone, anorm) DO UPDATE SET amats = excluded.amats, statuss = 'apstiprinats', apst_kas = 'Personāls'").bind(phone, x.anorm, x.amats || fallback || 'uzk'))]);
}
async function dlObj(db, objekts) {
  const first = splitObj(objekts).map(objPair)[0]; if (!first) return { anorm: '', amats: '' };
  const k = anorm(first.name), o = await db.prepare('SELECT anorm FROM objects WHERE anorm = ?').bind(k).first();
  const all = [...new Set(splitObj(objekts).map(objPair).flatMap(x => x.amati).map(dlAmats))];   // visos objektos gan apkopējs, gan sētnieks → «abi»
  return { anorm: o ? o.anorm : '', amats: all.length > 1 ? 'abi' : all[0] || '' };
}
export async function dlSync(env) {
  const db = env.DB, today = todayIso(), log = [];
  const on = await db.prepare("SELECT v FROM kv WHERE k = 'pers:dlSync'").first();   // izslēgts (2026-11-23): Darba laika darbiniekus vada vadītāji paši; ieslēgt — kv pers:dlSync = '1'
  if (!on || on.v !== '1') return log;
  const W = () => all(db, 'SELECT phone, vards, amats, anorm, aktivs FROM dl_worker');
  // 1) apstiprināta pieņemšana → jauns darbinieks (vai atjauno esošo pēc tālruņa)
  for (const h of await all(db, "SELECT * FROM pers_hire WHERE statuss = 'Apstiprināts' AND dl_sync = ''")) {
    const phone = dlPhone(h.tel);
    if (!phone) { await db.prepare('UPDATE pers_hire SET dl_sync = ? WHERE id = ?').bind('kļūda: nav derīga tālruņa', h.id).run(); continue; }
    const o = await dlObj(db, h.objekts);
    await db.prepare('INSERT INTO dl_worker (phone, vards, amats, anorm, aktivs) VALUES (?, ?, ?, ?, 1) ON CONFLICT(phone) DO UPDATE SET vards = excluded.vards, amats = excluded.amats, anorm = CASE WHEN excluded.anorm != \'\' THEN excluded.anorm ELSE dl_worker.anorm END, aktivs = 1')
      .bind(phone, h.vards, o.amats || dlAmats(h.amats), o.anorm).run();
    { const L = await dlObjs(db, h.objekts); if (L.length) await setAssign(db, phone, L, o.amats || dlAmats(h.amats)); }
    await db.prepare('UPDATE pers_hire SET dl_sync = ? WHERE id = ?').bind('ok ' + today + (o.anorm ? '' : ' (objekts nav sarakstā)'), h.id).run();
    log.push(h.id);
  }
  // 2) apstiprināti grozījumi: izmaiņas no «Spēkā no», beigas — pēc pēdējās darba dienas
  for (const g of await all(db, "SELECT * FROM pers_chg WHERE statuss = 'Apstiprināts' AND (dl_sync = '' OR dl_sync = 'gaida beigas' OR dl_sync LIKE 'kļūda: darbinieks%')")) {
    const nameK = String(g.darbinieks || '').trim().toLowerCase();
    let w = (await W()).find(x => String(x.vards || '').trim().toLowerCase() === nameK);
    if (!w) { const h = (await all(db, "SELECT tel FROM pers_hire WHERE lower(trim(vards)) = ? AND statuss NOT IN ('Noraidīts', 'Dzēsts') ORDER BY row DESC", nameK))[0]; const ph = h && dlPhone(h.tel); if (ph) w = await db.prepare('SELECT * FROM dl_worker WHERE phone = ?').bind(ph).first(); }
    const sp = g.speka_no ? iso(toDate(g.speka_no)) : '', end = g.beigu_datums ? iso(toDate(g.beigu_datums)) : '';
    if (g.dl_sync === '' || g.dl_sync.indexOf('kļūda: darbinieks') === 0) {   // kļūdu mēģina vēlreiz — darbinieks var parādīties vēlāk
      if (sp && sp > today) continue;   // vēl nav spēkā
      if (!w) { await db.prepare('UPDATE pers_chg SET dl_sync = ? WHERE id = ?').bind('kļūda: darbinieks nav Darba laikā', g.id).run(); continue; }
      let phone = w.phone;
      if (g.tel) { const np = dlPhone(g.tel); if (np && np !== phone && !(await db.prepare('SELECT 1 FROM dl_worker WHERE phone = ?').bind(np).first())) { await db.batch([db.prepare('UPDATE dl_worker SET phone = ? WHERE phone = ?').bind(np, phone), db.prepare('UPDATE dl_assign SET phone = ? WHERE phone = ?').bind(np, phone)]); phone = np; } }
      if (g.objekts) { const L = await dlObjs(db, g.objekts); if (L.length) await setAssign(db, phone, L, w.amats); }
      if (g.objekts) { const o = await dlObj(db, g.objekts); await db.prepare('UPDATE dl_worker SET anorm = CASE WHEN ? != \'\' THEN ? ELSE anorm END, amats = CASE WHEN ? != \'\' THEN ? ELSE amats END WHERE phone = ?').bind(o.anorm, o.anorm, o.amats, o.amats, phone).run(); }
      await db.prepare('UPDATE pers_chg SET dl_sync = ? WHERE id = ?').bind(end ? 'gaida beigas' : 'ok ' + today, g.id).run();
      log.push(g.id);
      if (!end) continue;
      w = await db.prepare('SELECT * FROM dl_worker WHERE phone = ?').bind(phone).first();
    }
    if (end && end < today) {   // pēc pēdējās darba dienas — izslēdz (dati paliek)
      if (w) await db.prepare('UPDATE dl_worker SET aktivs = 0 WHERE phone = ?').bind(w.phone).run();
      await db.prepare('UPDATE pers_chg SET dl_sync = ? WHERE id = ?').bind('ok ' + today + (w ? ' · izslēgts' : ' · nav Darba laikā'), g.id).run();
      log.push(g.id + ' beigas');
    }
  }
  return log;
}

/* ---------- DARBINIEKA PROFILS: dati, darbs, Darba laiks, atvaļinājumi, piemaksas, vēsture ---------- */
async function employee(db, user, vards) {
  const name = String(vards || '').trim(), k = name.toLowerCase(); if (!name) throw new Error('Nav darbinieka');
  const mine = (r) => String(r.vards || r.darbinieks || '').trim().toLowerCase() === k;
  const H = (await rowsOf(db, 'hire')).filter(mine), G = (await rowsOf(db, 'chg')).filter(mine), V = (await rowsOf(db, 'vac')).filter(mine), B = (await rowsOf(db, 'bonus')).filter(mine);
  if (user.role !== 'admin' && !H.concat(G, V, B).some(r => r.iesniedza === user.name) && !(await myEmployees(db, user))[nmK(name)]) throw new Error('Nav piekļuves šim darbiniekam');
  const admin = user.role === 'admin' && !user.viewer, h = H.filter(r => r.statuss !== 'Noraidīts').slice(-1)[0] || {};
  const cur = { sia: h.sia || '', objekts: noAlga(h.objekts || ''), amats: h.amats || '', alga: Number(String(h.alga || '').replace(',', '.')) || 0, slodze: '', sakums: h.sakums || '', beidz: '',
    tel: h.tel || '', epasts: h.epasts || '', adrese: admin ? h.adrese || '' : '', pk: admin ? h.pk || '' : '', banka: h.banka || '', iban: admin ? h.iban || '' : '', inval: h.inval || '', pens: h.pens || '' };
  G.filter(g => g.statuss === 'Apstiprināts').forEach(g => {
    if (g.sia) cur.sia = g.sia; if (g.objekts) { cur.objekts = noAlga(g.objekts); cur.amats = g.amats || cur.amats; } if (g.alga) cur.alga = Number(g.alga) || cur.alga;
    if (g.slodze) cur.slodze = g.slodze + (g.stundas ? ' · ' + g.stundas + ' h/ned.' : ''); if (g.tel) cur.tel = g.tel; if (g.epasts) cur.epasts = g.epasts;
    if (g.adrese && admin) cur.adrese = g.adrese; if (g.banka) cur.banka = g.banka; if (g.iban && admin) cur.iban = g.iban; if (g.inval) cur.inval = g.inval; if (g.pens) cur.pens = g.pens;
    if (g.beigu_datums) cur.beidz = g.beigu_datums; });
  { let src = h.objekts || ''; G.filter(g => g.statuss === 'Apstiprināts' && g.objekts).forEach(g => { src = g.objekts; });   // objekti ar amatu un algu (grozījumiem pa objektiem)
    const hAlg = {}; splitObj(h.objekts || '').map(objPair).forEach(o => { if (o.alga > 0) hAlg[o.name.toLowerCase()] = o.alga; });
    cur.obj = splitObj(src).map(objPair).map(o => ({ name: o.name, amati: o.amati, alga: user.viewer ? null : (o.alga != null ? o.alga : hAlg[o.name.toLowerCase()] || null) })); }
  cur.ovp = h.ovp || ''; cur.statuss = h.statuss || ''; cur.id = h.id || '';
  if (user.viewer) { cur.alga = 0; cur.banka = ''; }
  // Darba laiks: darbinieks pēc tālruņa vai vārda; šī un iepriekšējā mēneša stundas
  const ph = dlPhone(cur.tel), w = (ph && await db.prepare('SELECT * FROM dl_worker WHERE phone = ?').bind(ph).first()) || await db.prepare('SELECT * FROM dl_worker WHERE lower(trim(vards)) = ?').bind(k).first();
  let dl = null;
  if (w) {
    const o = w.anorm ? await db.prepare('SELECT adrese FROM objects WHERE anorm = ?').bind(w.anorm).first() : null, t = todayIso(), y = +t.slice(0, 4), m = +t.slice(5, 7);
    const span = (yy, mm) => [yy + '-' + p2(mm) + '-01', iso(new Date(Date.UTC(yy, mm, 0)))], prev = m === 1 ? [y - 1, 12] : [y, m - 1];
    const hrs = async (a) => { const x = await workerHours(db, a[0], a[1]).catch(() => ({})), r = x[w.phone] || Object.values(x).find(v => String(v.vards || '').trim().toLowerCase() === k); return r ? { h: Math.round(r.min / 6) / 10, d: r.dienas } : { h: 0, d: 0 }; };
    dl = { phone: w.phone, objekts: o ? o.adrese : '', amats: w.amats === 'set' ? 'Sētnieks' : 'Apkopējs', aktivs: !!w.aktivs, sis: await hrs(span(y, m)), iepr: await hrs(span(prev[0], prev[1])) };
  }
  const ev = [];
  H.forEach(r => ev.push({ t: 'hire', id: r.id, d: r.iesniegts, txt: 'Pieņemšana darbā · sāk ' + r.sakums, st: r.statuss }));
  G.forEach(r => ev.push({ t: 'chg', id: r.id, d: r.iesniegts, txt: 'Grozījumi: ' + r.veids + (r.speka_no ? ' · no ' + r.speka_no : '') + (r.beigu_datums ? ' · pēdējā diena ' + r.beigu_datums : ''), st: r.statuss }));
  V.forEach(r => ev.push({ t: 'vac', id: r.id, d: r.iesniegts, txt: 'Atvaļinājums ' + r.no + ' – ' + r.lidz + ' · ' + r.veids, st: r.statuss }));
  B.forEach(r => ev.push({ t: 'bonus', id: r.id, d: r.iesniegts, txt: 'Piemaksa ' + (user.viewer ? '' : eur(Number(r.summa) || 0) + ' · ') + r.iemesls + ' · ' + r.menesis, st: r.statuss }));
  const key = (s) => { const m = /^(\d{2})\.(\d{2})\.(\d{4})(?: (\d{2}):(\d{2}))?/.exec(String(s || '')); return m ? m[3] + m[2] + m[1] + (m[4] || '00') + (m[5] || '00') : ''; };
  ev.sort((a, b) => key(b.d).localeCompare(key(a.d)));
  const vacDays = V.filter(r => r.statuss === 'Apstiprināts' && String(r.no).slice(-4) === todayIso().slice(0, 4)).reduce((n, r) => n + (Number(r.darba_dienas) || 0), 0);
  const kart = await PC.card(db, name).catch(() => null);
  const beigas = await db.prepare("SELECT pedeja, iemesls, kas, laiks, dl_done FROM pers_end WHERE vkey = ? AND atcelts = '' ORDER BY laiks DESC").bind(k.replace(/\s+/g, ' ')).first().catch(() => null);
  if (beigas && !cur.beidz) cur.beidz = beigas.pedeja.split('-').reverse().join('.');
  return { beigas, vards: name, cur, dl, vacDays, kart, gdpr: user.role === 'admin' && !user.viewer && user.label === 'Administrators', labot: user.role === 'admin' && !user.viewer, piemaksas: user.viewer ? 0 : B.filter(r => r.statuss === 'Apstiprināts').reduce((n, r) => n + (Number(r.summa) || 0), 0), vesture: ev };
}

/* ---------- DARBA ATTIECĪBU IZBEIGŠANA (no kartītes): pēdējā diena → pēc tās Darba laikā neaktīvs; kontrolsaraksts «Atlaižot» ---------- */
async function endDl(db, e, t) {
  let w = e.phone ? await db.prepare('SELECT phone FROM dl_worker WHERE phone = ?').bind(e.phone).first() : null;
  if (!w) w = await db.prepare('SELECT phone FROM dl_worker WHERE lower(trim(vards)) = ?').bind(e.vkey).first();
  if (w) await db.prepare('UPDATE dl_worker SET aktivs = 0 WHERE phone = ?').bind(w.phone).run();
  await db.prepare('UPDATE pers_end SET dl_done = ? WHERE id = ?').bind(t + (w ? ' · izslēgts' : ' · nav Darba laikā'), e.id).run();
  await db.prepare('INSERT OR REPLACE INTO pers_check (vkey, posms, punkts, vards, izdarits, datums, kas, laiks) VALUES (?, ?, ?, ?, 1, ?, ?, ?)').bind(e.vkey, 'atl', 'dl', e.vards, t, 'sistēma', t).run().catch(() => {});
  await audit(db, 'sistēma', 'Personāls', e.vards, ['Darba laiks', 'aktīvs', w ? 'izslēgts (pēc ' + e.pedeja + ')' : 'nav Darba laikā']);
}
async function endJob(env, user, b) {
  const db = env.DB;
  if (user.role !== 'admin' || user.viewer) throw new Error('Izbeigt var tikai administrators.');
  const v = String(b.vards || '').trim().slice(0, 120); if (!v) throw new Error('Nav darbinieka.');
  const vkey = v.toLowerCase().replace(/\s+/g, ' '), t = todayIso();
  const cur = await db.prepare("SELECT * FROM pers_end WHERE vkey = ? AND atcelts = '' ORDER BY laiks DESC").bind(vkey).first();
  if (b.cancel) {
    if (!cur) throw new Error('Izbeigšana nav atrasta.');
    if (cur.dl_done) throw new Error('Jau izpildīts (Darba laikā izslēgts) — atjaunot var Darba laikā.');
    await db.prepare('UPDATE pers_end SET atcelts = ? WHERE id = ?').bind(t + ' ' + user.name, cur.id).run();
    await audit(db, user.name, 'Personāls', v, ['Darba attiecību beigas', cur.pedeja, 'atcelts']);
    return employee(db, user, v);
  }
  const ped = String(b.pedeja || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(ped)) throw new Error('Norādiet pēdējo darba dienu.');
  const iem = String(b.iemesls || '').trim().slice(0, 200); if (!iem) throw new Error('Norādiet iemeslu.');
  if (cur && cur.dl_done) throw new Error('Darba attiecības jau izbeigtas ' + cur.pedeja + '.');
  const h = (await all(db, "SELECT tel FROM pers_hire WHERE lower(trim(vards)) = ? AND statuss NOT IN ('Noraidīts', 'Dzēsts') ORDER BY row DESC", vkey))[0];
  const phone = (h && dlPhone(h.tel)) || '', laiks = new Date().toISOString();
  if (cur) await db.prepare('UPDATE pers_end SET pedeja = ?, iemesls = ?, kas = ?, laiks = ?, phone = ? WHERE id = ?').bind(ped, iem, user.name, laiks, phone, cur.id).run();
  else await db.prepare('INSERT INTO pers_end (id, vkey, vards, pedeja, iemesls, phone, kas, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('E' + Date.now().toString(36), vkey, v, ped, iem, phone, user.name, laiks).run();
  await audit(db, user.name, 'Personāls', v, [['Darba attiecību beigas · pēdējā diena', cur ? cur.pedeja : '', ped], ['Iemesls', cur ? cur.iemesls : '', iem]]);
  if (ped < t) { const e = await db.prepare("SELECT * FROM pers_end WHERE vkey = ? AND atcelts = '' ORDER BY laiks DESC").bind(vkey).first(); if (e) await endDl(db, e, t); }   // datums jau pagājis → uzreiz
  return employee(db, user, v);
}
/** Cron: pēc pēdējās darba dienas → Darba laikā neaktīvs (dati paliek) */
export async function endCron(env) {
  const db = env.DB, t = todayIso();
  for (const e of await all(db, "SELECT * FROM pers_end WHERE atcelts = '' AND dl_done = '' AND pedeja < ?", t).catch(() => [])) await endDl(db, e, t);
}

/* ---------- ALGAS UN PIEMAKSAS ---------- */
const ymOk = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
async function submitBonus(env, user, f) {
  const db = env.DB, req = need(f);
  const darb = req('darbinieks', 'Darbinieks'), men = String(f.menesis || '').trim();
  if (!ymOk(men)) throw new Error('Izvēlieties mēnesi.');
  const iem = req('iemesls', 'Iemesls'); if (BONUS_REASONS.indexOf(iem) < 0) throw new Error('Nezināms iemesls.');
  const sum = parseFloat(String(f.summa || '').replace(',', '.')); if (!(sum > 0 && sum < 100000)) throw new Error('Ievadiet summu (EUR).');
  const piez = String(f.piezimes || '').trim();
  if ((iem === 'Cits' || iem === 'Papilddarbs') && !piez) throw new Error('Īsi aprakstiet, par ko piemaksa.');
  const id = await nextId(db, 'M');
  await insert(db, 'pers_bonus', BONUS_COLS, [id, stamp(), user.name, darb, men, iem, String(Math.round(sum * 100) / 100), String(f.objekts || '').trim(), piez, 'Jauns', '']);
  return { id };
}
/** Mēneša algas: pamatalga (pieņemšana + apstiprinātie grozījumi līdz mēneša beigām) + piemaksas. Vadītājs redz tikai savas piemaksas. */
async function payMonth(db, user, men) {
  if (user.viewer) throw new Error('Algu pārskats nav pieejams skatītājam.');
  if (!ymOk(men)) throw new Error('Nepareizs mēnesis.');
  const [y, m] = men.split('-').map(Number), start = men + '-01', end = iso(new Date(Date.UTC(y, m, 0)));
  const bonus = (await rowsOf(db, 'bonus')).filter(b => b.menesis === men && (user.role === 'admin' || b.iesniedza === user.name));
  const out = bonus.map(b => { const o = {}; BONUS_HEADERS.forEach((h, i) => o[h] = String(b[BONUS_COLS[i]] == null ? '' : b[BONUS_COLS[i]])); return o; });
  if (user.role !== 'admin') return { menesis: men, bonus: out, rows: null };
  const emp = {};
  (await rowsOf(db, 'hire')).filter(h => h.statuss === 'Apstiprināts' && h.vards).forEach(h => {
    const d = toDate(h.sakums); if (d && iso(d) > end) return;
    const k = h.vards.trim().toLowerCase();
    emp[k] = { darbinieks: h.vards, sia: h.sia, objekts: noAlga(h.objekts), alga: Number(String(h.alga).replace(',', '.')) || 0, sakums: h.sakums, beidz: '', slodze: '', phone: dlPhone(h.tel) };
  });
  (await rowsOf(db, 'chg')).filter(g => g.statuss === 'Apstiprināts').forEach(g => {
    const e = emp[String(g.darbinieks || '').trim().toLowerCase()]; if (!e) return;
    const sp = g.speka_no ? iso(toDate(g.speka_no)) : '';
    if (!sp || sp <= end) { if (g.tel) e.phone = dlPhone(g.tel) || e.phone; if (g.alga) e.alga = Number(g.alga) || e.alga; if (g.slodze) e.slodze = g.slodze + (g.stundas ? ' · ' + g.stundas + ' h/ned.' : ''); if (g.sia) e.sia = g.sia; if (g.objekts) e.objekts = noAlga(g.objekts); }
    if (g.beigu_datums) e.beidz = g.beigu_datums;
  });
  const rows = Object.values(emp).filter(e => !e.beidz || iso(toDate(e.beidz)) >= start);
  const ok = bonus.filter(b => b.statuss === 'Apstiprināts'), pend = bonus.filter(b => b.statuss === 'Jauns' || b.statuss === 'Apstrādē');
  rows.forEach(e => { const k = e.darbinieks.trim().toLowerCase(), mine = (x) => x.darbinieks.trim().toLowerCase() === k;
    e.piemaksas = Math.round(ok.filter(mine).reduce((a, b) => a + (Number(b.summa) || 0), 0) * 100) / 100;
    e.gaida = Math.round(pend.filter(mine).reduce((a, b) => a + (Number(b.summa) || 0), 0) * 100) / 100;
    e.kopa = Math.round((e.alga + e.piemaksas) * 100) / 100; });
  // piemaksas darbiniekiem, kuru nav pieņemšanas ierakstos (piem. pieņemti pirms sistēmas)
  bonus.forEach(b => { const k = b.darbinieks.trim().toLowerCase(); if (!rows.some(e => e.darbinieks.trim().toLowerCase() === k)) {
    const r = { darbinieks: b.darbinieks, sia: '', objekts: b.objekts, alga: 0, sakums: '', beidz: '', slodze: '', piemaksas: 0, gaida: 0, kopa: 0, bezAlgas: true }; rows.push(r); }
    const r = rows.find(e => e.darbinieks.trim().toLowerCase() === k);
    if (r.bezAlgas) { if (b.statuss === 'Apstiprināts') r.piemaksas += Number(b.summa) || 0; else if (b.statuss !== 'Noraidīts') r.gaida += Number(b.summa) || 0; r.kopa = r.piemaksas; } });
  // Darba laiks (SMS): nostrādātās stundas un dienas mēnesī — pēc tālruņa, citādi pēc vārda
  const H = await workerHours(db, start, end).catch(() => ({})), byName = {};
  Object.values(H).forEach(h => { if (h.vards) byName[h.vards.trim().toLowerCase()] = h; });
  rows.forEach(e => { const h = (e.phone && H[e.phone]) || byName[e.darbinieks.trim().toLowerCase()]; e.stundas = h ? Math.round(h.min / 6) / 10 : null; e.dienas = h ? h.dienas : null; delete e.phone; });
  rows.sort((a, b) => a.darbinieks.localeCompare(b.darbinieks, 'lv'));
  return { menesis: men, bonus: out, rows };
}

/* ---------- GROZĪJUMI (amats/objekts/SIA, alga/slodze, personas dati, darba attiecību beigas) ---------- */
async function submitChange(env, user, f) {
  const db = env.DB, req = need(f);
  const darb = req('darbinieks', 'Darbinieks');
  const veids = (Array.isArray(f.veids) ? f.veids : String(f.veids || '').split(',')).map(x => String(x).trim()).filter(x => CHG_TYPES.indexOf(x) >= 0);
  if (!veids.length) throw new Error('Atzīmējiet, kas mainās.');
  const has = (i) => veids.indexOf(CHG_TYPES[i]) >= 0, onlyEnd = veids.length === 1 && has(3);
  const t = (k) => String(f[k] == null ? '' : f[k]).trim();
  const v = { sia: '', objekts: '', amats: '', alga: '', slodze: '', stundas: '', adrese: '', tel: '', epasts: '', banka: '', iban: '', inval: '', pens: '', beigu_datums: '', iemesls: '' };
  if (has(0)) {
    v.sia = t('sia'); v.objekts = f.objekts ? parseObj(f.objekts, false, !!f.poObj) : ''; v.amats = v.objekts ? objAmati(v.objekts).join(', ') : '';
    if (f.poObj && v.objekts && !has(1)) { const L = splitObj(v.objekts).map(objPair); if (L.length && L.every(o => o.alga > 0)) v.alga = String(objAlgaSum(v.objekts)); }   // grozījumi pa objektiem: kopējā alga = objektu algu summa
    if (!v.sia && !v.objekts) throw new Error('Norādiet jauno SIA vai objektu un amatu.');
  }
  if (has(1)) {
    const a = parseFloat(t('alga').replace(',', '.')); if (t('alga') && !(a > 0)) throw new Error('Nepareiza alga.');
    v.alga = a > 0 ? String(Math.round(a * 100) / 100) : ''; v.slodze = SLODZE.indexOf(t('slodze')) >= 0 ? t('slodze') : '';
    const h = parseFloat(t('stundas').replace(',', '.')); v.stundas = h > 0 ? String(h) : '';
    if (v.slodze === 'Nepilna slodze' && !v.stundas) throw new Error('Nepilnai slodzei norādiet stundas nedēļā.');
    if (f.poObj && f.objekts) {   // alga katram objektam: objekti ar algām, kopā = summa
      const ob = parseObj(f.objekts, false, true), L = splitObj(ob).map(objPair);
      if (L.length && L.every(o => o.alga > 0)) { v.objekts = ob; v.amats = objAmati(ob).join(', '); v.alga = String(objAlgaSum(ob)); }
      else if (L.length) throw new Error('Norādiet algu katram objektam.');
    }
    if (!v.alga && !v.slodze) throw new Error('Norādiet jauno algu vai slodzi.');
  }
  if (has(2)) {
    v.adrese = t('adrese'); v.tel = t('tel') ? normPhone(f.telKods, t('tel')) : ''; v.epasts = t('epasts');
    if (v.epasts && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.epasts)) throw new Error('Nepareiza e-pasta adrese.');
    v.iban = t('iban') ? normIBAN(t('iban')) : ''; v.banka = t('banka');
    v.inval = INVAL.indexOf(t('inval')) >= 0 ? t('inval') : ''; v.pens = ['JĀ', 'NĒ'].indexOf(t('pens')) >= 0 ? t('pens') : '';
    if (![v.adrese, v.tel, v.epasts, v.iban, v.banka, v.inval, v.pens].some(Boolean)) throw new Error('Norādiet, kuri personas dati mainās.');
  }
  if (has(3)) { v.beigu_datums = dmy(parseDate(req('beigu_datums', 'Pēdējā darba diena'))); v.iemesls = req('iemesls', 'Beigu iemesls'); }
  const speka = onlyEnd ? '' : dmy(parseDate(req('speka_no', 'Spēkā no')));
  const emp = (await getInit(db, user)).employees.find(e => e.name.toLowerCase() === darb.toLowerCase()) || {};
  const id = await nextId(db, 'G'), piez = t('piezimes');
  await insert(db, 'pers_chg', CHG_COLS, [id, stamp(), user.name, darb, veids.join(', '), speka, emp.sia || '', emp.objekts || '', v.sia, v.objekts, v.amats, v.alga, v.slodze, v.stundas,
    v.adrese, v.tel, v.epasts, v.banka, v.iban, v.inval, v.pens, v.beigu_datums, v.iemesls, piez, 'Jauns', '']);
  const mailErr = await mailChange(env, Object.assign({ id, by: user.name, darb, veids, speka, siaBija: emp.sia || '', objBija: emp.objekts || '', piez }, v));
  if (mailErr) await db.prepare('UPDATE pers_chg SET mail_err = ? WHERE id = ?').bind(mailErr, id).run();
  return { id, mailErr };
}
/** Administrators: nosūtīt pieteikuma e-pastu vēlreiz (piem., pēc pagaidu novirzīšanas izslēgšanas) */
async function resendMail(env, user, type, id) {
  if (user.role !== 'admin') throw new Error('Tikai administratoram');
  const tbl = TBL[type]; if (!tbl || type === 'bonus') throw new Error('Nezināms pieteikuma veids');
  const r = await env.DB.prepare('SELECT * FROM ' + tbl + ' WHERE id = ?').bind(String(id || '')).first();
  if (!r) throw new Error('Pieteikums nav atrasts: ' + id);
  const by = r.iesniedza;
  let err;
  if (type === 'hire') err = await mailHire(env, { id: r.id, by, vards: r.vards, pk: r.pk, adrese: r.adrese, tel: r.tel, epasts: r.epasts, inval: r.inval, pens: r.pens, vesel: r.vesel, sia: r.sia,
    objekts: r.objekts, amats: r.amats, sakums: r.sakums, alga: +r.alga || 0, banka: r.banka, iban: r.iban, piez: r.piezimes, bt: r.begin_time });
  else if (type === 'vac') err = await mailVacation(env, { id: r.id, by, darb: r.darbinieks, sia: r.sia, objekts: r.objekts, amats: r.amats, veids: r.veids, no: r.no, lidz: r.lidz,
    cal: r.kal_dienas, work: r.darba_dienas, aizv: r.aizv, piez: r.piezimes, warnings: [] });
  else err = await mailChange(env, { id: r.id, by, darb: r.darbinieks, veids: String(r.veids || '').split(',').map(x => x.trim()).filter(Boolean), speka: r.speka_no, siaBija: r.sia_bija,
    objBija: r.objekts_bija, sia: r.sia, objekts: r.objekts, amats: r.amats, alga: r.alga, slodze: r.slodze, stundas: r.stundas, adrese: r.adrese, tel: r.tel, epasts: r.epasts,
    banka: r.banka, iban: r.iban, inval: r.inval, pens: r.pens, beigu_datums: r.beigu_datums, iemesls: r.iemesls, piez: r.piezimes });
  await env.DB.prepare('UPDATE ' + tbl + ' SET mail_err = ? WHERE id = ?').bind(err || '', r.id).run();
  return { id: r.id, mailErr: err || '' };
}

/** kv «pers:resend» = 'chg:G-0001,hire:P-0003' → cron nosūta šo pieteikumu e-pastus vēlreiz; rezultāts kv «pers:resendOut» */
export async function resendQueued(env) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k = 'pers:resend'").first();
  if (!r || !r.v) return;
  await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('pers:resend', '')").run();
  const out = [];
  for (const it of String(r.v).split(',').map(x => x.trim()).filter(Boolean)) {
    const [type, id] = it.split(':');
    try { const x = await resendMail(env, { role: 'admin' }, type, id); out.push(id + ': ' + (x.mailErr || 'nosūtīts')); } catch (e) { out.push(it + ': ' + (e.message || e)); }
  }
  await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('pers:resendOut', ?)").bind(new Date().toISOString() + ' ' + out.join('; ')).run();
}

async function mailChange(env, d) {
  const S = await settings(env.DB), full = yes(S, 'PILNI_DATI_EPASTA', 'NĒ'), end = d.veids.indexOf(CHG_TYPES[3]) >= 0;
  if (!yes(S, 'MAIL_CHG', 'JĀ')) return '';
  const secs = [{ title: 'DARBINIEKS', rows: [['Vārds, Uzvārds', d.darb], ['Pašlaik', [d.siaBija, splitObj(d.objBija).join('; ')].filter(Boolean).join(' · ')], ['Kas mainās', d.veids.join(', ')], ['Spēkā no', d.speka]] }];
  const oAlg = splitObj(d.objekts).map(objPair).filter(o => o.alga > 0);
  if ((d.sia || d.objekts) && d.veids.indexOf(CHG_TYPES[0]) >= 0) secs.push({ title: 'AMATS / OBJEKTS / SIA', rows: [['Jaunā SIA', d.sia], ['Objekti un amati', splitObj(d.objekts).join('\n')]] });
  if (d.alga || d.slodze) secs.push({ title: 'ALGA / SLODZE', rows: [...oAlg.map(o => [o.name, eur(o.alga)]), [oAlg.length ? 'Alga kopā' : 'Jaunā alga', d.alga ? eur(+d.alga) : ''], ['Slodze', d.slodze + (d.stundas ? ' · ' + d.stundas + ' h nedēļā' : '')]] });
  if ([d.adrese, d.tel, d.epasts, d.iban, d.banka, d.inval, d.pens].some(Boolean)) secs.push({ title: 'PERSONAS DATI', rows: [['Deklarētā adrese', full ? d.adrese : (d.adrese ? 'mainīta (redzama lietotnē)' : '')],
    ['Telefons', d.tel], ['E-pasts', d.epasts], ['Banka', d.banka], ['IBAN', full ? d.iban : (d.iban ? 'mainīts (redzams lietotnē)' : '')], ['Invaliditāte', d.inval], ['Pensionārs', d.pens]] });
  if (end) secs.push({ title: 'DARBA ATTIECĪBU BEIGAS', rows: [['Pēdējā darba diena', d.beigu_datums], ['Iemesls', d.iemesls]] });
  secs.push({ title: 'PIETEIKUMS', rows: [['Iesniedza', d.by], ['Piezīmes', d.piez]] });
  return sendMail(env, S, await withIzp(env.DB, recipients(S, 'chg')), (end ? 'Darba attiecību beigas: ' : 'Grozījumi: ') + d.darb + (d.speka ? ' no ' + d.speka : d.beigu_datums ? ' — ' + d.beigu_datums : ''),
    end ? 'Darba attiecību beigas' : 'Grozījumi', d.darb + ' · ' + d.id, secs, '', end ? '#8a2a3b' : '#5b3fa0', d.id);
}

const SENS_RE = /personas kods|adrese|banka|iban|alga|summa|likme/i;
async function getRecords(db, user, type) {
  const headers = { hire: HIRE_HEADERS.concat(['Darba laiks', 'OVP']), vac: VAC_HEADERS.concat(['Strādās atvaļinājuma laikā']), chg: CHG_HEADERS.concat(['Darba laiks']), bonus: BONUS_HEADERS }[type], cols = { hire: HIRE_COLS.concat(['dl_sync', 'ovp']), vac: VAC_COLS.concat(['strada']), chg: CHG_COLS.concat(['dl_sync']), bonus: BONUS_COLS }[type];
  let rows = (await rowsOf(db, type)).filter(r => r.id);
  if (user.role !== 'admin') rows = rows.filter(r => r.iesniedza === user.name);
  rows.reverse();
  const hide = user.viewer ? (h) => SENS_RE.test(h) : () => false;   // skatītājs: bez personas koda, adreses, bankas, algām
  return rows.slice(0, 400).map(r => { const o = {}; headers.forEach((h, i) => o[h] = hide(h) ? '' : String(r[cols[i]] == null ? '' : r[cols[i]])); return o; });
}

/** Admins izdzēš pieteikumu: paslēpj visur (statuss «Dzēsts»), ieraksts paliek datubāzē atjaunošanai */
async function delRec(db, user, type, id) {
  if (user.role !== 'admin') throw new Error('Dzēst var tikai administrators.');
  const tbl = TBL[type]; if (!tbl) throw new Error('Nezināms veids.');
  const row = await db.prepare('SELECT id, komentars FROM ' + tbl + ' WHERE id = ?').bind(String(id == null ? '' : id)).first();
  if (!row) throw new Error('Ieraksts nav atrasts.');
  await db.prepare('UPDATE ' + tbl + " SET statuss = 'Dzēsts', komentars = ? WHERE id = ?").bind(('Dzēsa ' + user.name + ' ' + todayIso() + (row.komentars ? ' · ' + row.komentars : '')).slice(0, 500), row.id).run();
  return true;
}
async function setStatus(env, user, type, id, status, comment) {
  const db = env.DB;
  if (user.role !== 'admin') throw new Error('Statusu var mainīt tikai administrators.');
  if (STATUSES.indexOf(status) < 0) throw new Error('Nezināms statuss.');
  const isHire = type === 'hire', tbl = TBL[type]; if (!tbl) throw new Error('Nezināms veids.');
  const row = await db.prepare('SELECT * FROM ' + tbl + ' WHERE id = ?').bind(String(id == null ? '' : id)).first();
  if (!row) throw new Error('Ieraksts nav atrasts.');
  comment = String(comment || '').trim();
  await db.prepare('UPDATE ' + tbl + ' SET statuss = ?, komentars = ? WHERE id = ?').bind(status, comment, row.id).run();
  if (status === 'Apstiprināts' && type !== 'vac') await dlSync(env).catch(e => console.error('dlSync', e));
  if (status === 'Apstiprināts' && type === 'vac' && !row.strada) {   // C4: apstiprināts atvaļinājums → aizvietošanas melnraksts darbinieka objektos
    const a = toDate(row.no), b = toDate(row.lidz);
    if (a && b) await AB.standingDrafts(env, { src: 'vac:' + row.id, vards: row.darbinieks, no: iso(a), lidz: iso(b), prombutne: 'Atvaļinājums', objekti: row.objekts, kas: user.name }).catch(e => console.error('vac drafts', e));
  }
  if (String(row.statuss) !== status && yes(await settings(db), 'ZINOT_VADITAJAM', 'JĀ')) {   // paziņojums darbu vadītājam
    const to = await userEmail(db, row.iesniedza);
    if (to) {
      const err = await mailStatus(env, to, type, row.id, isHire ? row.vards : row.darbinieks, status, comment);
      await db.prepare('UPDATE ' + tbl + ' SET mail_err = ? WHERE id = ?').bind(err ? 'statuss: ' + err : '', row.id).run();
    }
  }
  return true;
}

async function getCalendarRange(db, fromStr, toStr) {
  const from = parseDate(fromStr), to = parseDate(toStr);
  if (to < from) throw new Error('Nepareizs periods.');
  if ((to - from) / 864e5 > 400) throw new Error('Periods par garu.');
  const events = [];
  (await rowsOf(db, 'vac')).forEach(r => {
    const st = r.statuss;
    if (!r.id || st === 'Noraidīts') return;
    const a = toDate(r.no), b = toDate(r.lidz);
    if (!a || !b || a > to || b < from) return;
    events.push({ type: 'vac', id: r.id, name: r.darbinieks, sia: r.sia, objekts: r.objekts, amats: r.amats, veids: r.veids,
      no: iso(a), lidz: iso(b), work: numOr(r.darba_dienas), aizv: r.aizv, strada: r.strada || '', status: st, by: r.iesniedza });
  });
  (await rowsOf(db, 'hire')).forEach(r => {
    const st = r.statuss;
    if (!r.id || st === 'Noraidīts') return;
    const d = toDate(r.sakums);
    if (!d || d < from || d > to) return;
    events.push({ type: 'hire', id: r.id, name: r.vards, sia: r.sia, objekts: noAlga(r.objekts), amats: r.amats, no: iso(d), lidz: iso(d), status: st, by: r.iesniedza });
  });
  const holidays = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (lvHolidays(d.getUTCFullYear()).has(iso(d))) holidays.push(iso(d));
  return { events, holidays };
}

/* ---------- e-pasti (tas pats izskats kā GAS sendMail_) ---------- */
/** Personāla izpildītāji (Pilnvaras → Personāls: Izpildītājs) ar e-pastu — arī saņem jaunos pieteikumus */
async function izpEmails(db) { return (await people(db)).filter(p => p.active && p.perms && p.perms.pers === 'izpilditajs' && M.valid(p.email)).map(p => p.email.trim().toLowerCase()); }
const withIzp = async (db, to) => [...new Set(String(to || '').split(',').concat(await izpEmails(db)).map(x => x.trim()).filter(Boolean))].join(',');
function recipients(S, type) {
  const k = type === 'hire' ? ['EMAIL_PIENEMSANA'] : type === 'chg' ? ['EMAIL_GROZIJUMI', 'EMAIL_PIENEMSANA'] : ['EMAIL_ATVALINAJUMI'];
  const own = k.map(x => S[x] || '').find(x => /@/.test(x)) || '';
  const list = [S.ADMIN_EMAIL || '', own].join(',').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(s => /@/.test(s));
  return [...new Set(list)].join(',');
}
const webAppUrl = (S) => /^https:\/\/\S+$/.test(String(S.WEB_APP_URL || '').trim()) ? String(S.WEB_APP_URL).trim() : 'https://vaitkevix.cloud/sh/#pers';
async function sendMail(env, S, to, subject, heading, sub, sections, note, accent, recId) {
  if (!to) return 'nav norādīts saņēmējs (Iestatījumi → ADMIN_EMAIL)';
  const e = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const color = accent || '#1f3a5f', base = webAppUrl(S);
  const url = recId ? (base.indexOf('#') >= 0 ? base : base + (base.indexOf('?') < 0 ? '?' : '&') + 'id=' + encodeURIComponent(recId)) : base;
  let html = '<div style="font-family:Arial,Helvetica,sans-serif;background:#f4f6f9;padding:24px 12px">' +
    '<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e3e7ee">' +
    '<div style="background:' + color + ';color:#fff;padding:18px 22px">' +
    '<div style="font-size:12px;letter-spacing:.08em;opacity:.8;text-transform:uppercase">Personāla pieteikumi</div>' +
    '<div style="font-size:20px;font-weight:bold;margin-top:4px">' + e(heading) + '</div>' +
    (sub ? '<div style="font-size:14px;opacity:.9;margin-top:4px">' + e(sub) + '</div>' : '') + '</div>' +
    '<div style="padding:8px 22px 20px">';
  if (note) html += '<div style="background:#fdf3d8;color:#7a5400;border-radius:8px;padding:10px 12px;margin-top:14px;font-size:14px">' + note + '</div>';
  sections.forEach(sec => {
    html += '<div style="font-size:12px;font-weight:bold;letter-spacing:.06em;color:' + color + ';margin:18px 0 6px">' + e(sec.title) + '</div>' +
      '<table style="width:100%;border-collapse:collapse;font-size:14px">';
    sec.rows.filter(r => r[1] !== '' && r[1] != null).forEach(r => {
      html += '<tr><td style="padding:6px 0;color:#667085;width:42%;border-bottom:1px solid #f0f2f5;vertical-align:top">' + e(r[0]) +
        '</td><td style="padding:6px 0;border-bottom:1px solid #f0f2f5;font-weight:bold">' + e(r[1]).replace(/\n/g, '<br>') + '</td></tr>';
    });
    html += '</table>';
  });
  html += '<div style="margin-top:22px">' +
    '<a href="' + url + '" style="display:inline-block;background:' + color + ';color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;font-size:15px">' + (recId ? 'Atvērt pieteikumu' : 'Atvērt lietotni') + ' →</a>' +
    '</div></div></div>' +
    '<div style="text-align:center;font-size:11px;color:#98a2b3;margin-top:12px">Automātisks paziņojums — uz šo e-pastu nav jāatbild · © VAITKEVIX</div></div>';
  try {
    const r = await M.send(env, { to, subject, html, fromName: 'Personāla pieteikumi' });
    if (r.failed.length) console.warn('pers e-pasts: ' + r.failed.map(x => x.to + ' ' + x.error).join('; '));
    return r.sent.length ? '' : (r.failed.map(x => x.error).join('; ') || 'neizdevās nosūtīt');
  } catch (err) {
    console.warn('pers e-pasts: ' + (err && err.message || err));
    return String(err && err.message || err);
  }
}
/* Ko sūtīt: admins atzīmē lietotnē (?) → E-pasta paziņojumi */
const MAIL_KEYS = { MAIL_HIRE: 'JĀ', MAIL_VAC: 'JĀ', MAIL_CHG: 'JĀ', ZINOT_VADITAJAM: 'JĀ', PILNI_DATI_EPASTA: 'NĒ' }, MAIL_TO = ['ADMIN_EMAIL', 'EMAIL_PIENEMSANA', 'EMAIL_ATVALINAJUMI', 'EMAIL_GROZIJUMI'];
async function mailSet(db, user) {
  if (user.role !== 'admin') throw new Error('Tikai administrators.');
  const S = await settings(db), o = {}; Object.keys(MAIL_KEYS).forEach(k => o[k] = yes(S, k, MAIL_KEYS[k])); MAIL_TO.forEach(k => o[k] = String(S[k] || '')); return { set: o };
}
async function saveMailSet(db, user, b) {
  if (user.role !== 'admin') throw new Error('Tikai administrators.');
  const S = await settings(db); b = b || {};
  Object.keys(MAIL_KEYS).forEach(k => { if (typeof b[k] === 'boolean') S[k] = b[k] ? 'JĀ' : 'NĒ'; });
  MAIL_TO.forEach(k => { if (typeof b[k] === 'string') { const v = b[k].split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean); if (v.some(x => !M.valid(x))) throw new Error('Nepareiza e-pasta adrese: ' + b[k]); S[k] = v.join(', '); } });
  await kvSet(db, 'pers:set', JSON.stringify(S)).run(); return mailSet(db, user);
}
async function mailHire(env, d) {
  const S = await settings(env.DB), full = yes(S, 'PILNI_DATI_EPASTA', 'NĒ'), objs = splitObj(d.objekts);
  if (!yes(S, 'MAIL_HIRE', 'JĀ')) return '';
  return sendMail(env, S, await withIzp(env.DB, recipients(S, 'hire')), 'Pieņemt darbā: ' + d.vards + ' — ' + d.sia + ', sāk ' + d.sakums, 'Pieņemt darbinieku', d.vards + ' · ' + d.id, [
    { title: 'DARBINIEKS', rows: [['Vārds, Uzvārds', d.vards], ['Personas kods', full ? d.pk : ''], ['Deklarētā adrese', full ? d.adrese : ''],
      ['Telefona numurs', d.tel], ['E-pasts', d.epasts], ['Invaliditāte', d.inval], ['Pensionārs', d.pens], ['Veselības pārbaude', d.vesel]] },
    { title: 'DARBS', rows: [['SIA', d.sia], ['Objekti un amati', objs.map(e => objEntry(objPair(e), false)).join('\n')], ['Sāk strādāt', d.sakums], ['Begin Time', d.bt]] },
    { title: 'ATALGOJUMS', rows: [['Alga', objs.length > 1 ? objs.map(e => { const p = objPair(e); return p.name + ': ' + eur(p.alga || 0); }).join('\n') + '\nKopā: ' + eur(d.alga) : eur(d.alga)],
      ['Banka', d.banka], ['IBAN', full ? d.iban : '']] },
    { title: 'PIETEIKUMS', rows: [['Iesniedza', d.by], ['Piezīmes', d.piez]] }
  ], full ? '' : 'Personas kods, adrese un IBAN redzami lietotnē.', '', d.id);
}
async function mailVacation(env, d) {
  const S = await settings(env.DB); if (!yes(S, 'MAIL_VAC', 'JĀ')) return '';
  return sendMail(env, S, await withIzp(env.DB, recipients(S, 'vac')), 'Atvaļinājums: ' + d.darb + ' ' + d.no + ' – ' + d.lidz + (d.strada ? ' (strādās)' : ''), 'Atvaļinājuma pieteikums', d.darb + ' · ' + d.id, [
    { title: 'DARBINIEKS', rows: [['Vārds, Uzvārds', d.darb], ['SIA', d.sia], ['Objekti un amati', splitObj(d.objekts).join('\n')]] },
    { title: 'ATVAĻINĀJUMS', rows: [['Veids', d.veids], ['No', d.no], ['Līdz', d.lidz], ['Ilgums', d.cal + ' kalendārās dienas, ' + d.work + ' darba dienas'], ['Aizvietotājs', d.aizv], ['Strādās atvaļinājuma laikā', d.strada || 'Nē']] },
    { title: 'PIETEIKUMS', rows: [['Iesniedza', d.by], ['Piezīmes', d.piez]] }
  ], d.warnings.length ? '<b>Uzmanību:</b><br>' + d.warnings.map(w => String(w).replace(/</g, '&lt;')).join('<br>') : '', '#0e5e6f', d.id);
}
async function mailStatus(env, to, type, id, name, status, comment) {
  const colors = { 'Apstiprināts': '#1e7a4a', 'Noraidīts': '#b42318', 'Apstrādē': '#9a6a00', 'Jauns': '#1f3a5f' };
  const L = { hire: ['Pieņemšana', 'Pieņemšana darbā'], vac: ['Atvaļinājums', 'Atvaļinājums'], chg: ['Grozījumi', 'Grozījumi'], bonus: ['Piemaksa', 'Piemaksa'] }[type] || ['Pieteikums', 'Pieteikums'];
  return sendMail(env, await settings(env.DB), to, L[0] + ' — ' + name + ': ' + status,
    status, L[1] + ' · ' + name + ' · ' + id,
    [{ title: 'STATUSS', rows: [['Pieteikums', id], ['Darbinieks', name], ['Jaunais statuss', status], ['Komentārs', comment]] }], '', colors[status], id);
}

/* ---------- /pers {action, pin, login, ...} → {ok, ...} ---------- */
/* ---------- C3 prombūtnes un C5 vadītāja algu kopsavilkums ---------- */
const nmK = (x) => AB.vkey(x);
const isMineV = (vad, name) => { const a = nmK(vad), b = nmK(name); return !!a && !!b && (a === b || a === b.split(' ')[0] || b.startsWith(a + ' ') || a.startsWith(b + ' ')); };
/** Vadītāja darbinieki: viņš iesniedza pieņemšanu/grozījumus/atvaļinājumu VAI darbinieks strādā viņa objektos (Darba laiks). { vkey: { vards, phone } } */
async function myEmployees(db, user) {
  const M = {}, add = (v, ph) => { const k = nmK(v); if (!k) return; const x = M[k] || (M[k] = { vards: String(v).trim(), phone: '' }); if (ph && !x.phone) x.phone = ph; };
  const own = (r) => user.role === 'admin' || r.iesniedza === user.name;
  (await rowsOf(db, 'hire')).filter(r => r.statuss !== 'Noraidīts' && r.vards && own(r)).forEach(r => add(r.vards, dlPhone(r.tel)));
  for (const t of ['chg', 'vac', 'bonus']) (await rowsOf(db, t)).filter(r => r.darbinieks && own(r)).forEach(r => add(r.darbinieks));
  const O = new Set((await all(db, 'SELECT anorm, vaditajs FROM objects')).filter(o => user.role === 'admin' || isMineV(o.vaditajs, user.name)).map(o => o.anorm));
  const A = await all(db, "SELECT phone, anorm FROM dl_assign WHERE statuss = 'apstiprinats'").catch(() => []);
  (await all(db, 'SELECT phone, vards, anorm, aktivs FROM dl_worker').catch(() => [])).filter(w => w.aktivs && (O.has(w.anorm) || A.some(a => a.phone === w.phone && O.has(a.anorm)))).forEach(w => add(w.vards, w.phone));
  return M;
}
async function absOut(db, user, req) {
  const t = todayIso(), no = /^\d{4}-\d{2}-\d{2}$/.test(req.no || '') ? req.no : t.slice(0, 4) + '-01-01', lidz = /^\d{4}-\d{2}-\d{2}$/.test(req.lidz || '') ? req.lidz : String(+t.slice(0, 4) + 1) + '-12-31';
  let list = await AB.absList(db, no, lidz);
  if (user.role !== 'admin') { const M = await myEmployees(db, user); list = list.filter(r => r.kas === user.name || M[r.vkey]); }
  return { list: list.map(r => ({ id: r.id, vards: r.vards, tips: r.tips, veids: (AB.ABS_ALL || AB.ABS_T)[r.tips] || r.tips, no: r.no, lidz: r.lidz, piezime: r.piezime, avots: r.avots, kas: r.kas, izveidots: r.izveidots, var: user.role === 'admin' || r.kas === user.name })), tipi: AB.ABS_T };
}
/** C5: vadītāja mēneša kopsavilkums par saviem darbiniekiem — stundas pret slodzi, aizvietošanas darbi, piemaksu ieteikums (tikai ieteikums, nekādas naudas) */
async function mgrPay(db, user, men) {
  if (user.viewer) throw new Error('Nav pieejams skatītājam.');
  if (!ymOk(men)) throw new Error('Nepareizs mēnesis.');
  const [y, m] = men.split('-').map(Number), start = men + '-01', end = iso(new Date(Date.UTC(y, m, 0))), t = todayIso(), upto = end < t ? end : t;
  const M = await myEmployees(db, user), keys = Object.keys(M); if (!keys.length) return { menesis: men, rows: [] };
  // slodze: pēdējais apstiprinātais grozījums «Alga / slodze» līdz mēneša beigām; citādi pieņemšanas objekta slodze (Mājas lieta → algas); citādi pilna
  const sl = {}; (await rowsOf(db, 'chg')).filter(g => g.statuss === 'Apstiprināts' && (g.slodze || g.stundas)).forEach(g => { const sp = g.speka_no ? iso(toDate(g.speka_no) || new Date(0)) : ''; if (!sp || sp <= end) sl[nmK(g.darbinieks)] = { slodze: g.slodze, stundas: Number(String(g.stundas || '').replace(',', '.')) || 0 }; });
  let work = 0; for (let d = start; d <= upto; d = iso(addDays(new Date(d + 'T00:00:00Z'), 1))) { const wd = new Date(d + 'T12:00:00Z').getUTCDay(); if (wd && wd !== 6 && !lvHolidays(y).has(d)) work++; }
  const H = await workerHours(db, start, end).catch(() => ({})), byName = {}; Object.values(H).forEach(h => { if (h.vards) byName[nmK(h.vards)] = h; });
  const AM = await AB.absMap(db, start, upto);
  // Aizvietošana: vienības sastāvā (crew.persons) šajā dienā un tās darbs izpildīts
  const crew = await all(db, 'SELECT datums, name, persons FROM crew WHERE datums >= ? AND datums <= ?', start, end).catch(() => []);
  const jobs = await all(db, "SELECT datums, brigade, adrese FROM jobs WHERE datums >= ? AND datums <= ? AND statuss = 'izpildīts' AND brigade != ''", start, end).catch(() => []);
  const vac = (await rowsOf(db, 'vac')).filter(r => r.statuss === 'Apstiprināts' && r.strada);
  const bonus = (await rowsOf(db, 'bonus')).filter(b => b.menesis === men && b.statuss !== 'Noraidīts');
  const rows = keys.map(k => {
    const e = M[k], h = (e.phone && H[e.phone]) || byName[k], st = Math.round(((h && h.min) || 0) / 6) / 10;
    const s = sl[k] || {}, hNed = s.stundas > 0 ? s.stundas : /nepiln/i.test(s.slodze || '') ? 20 : 40;
    const absD = Object.keys(AM[k] || {}).filter(d => { const wd = new Date(d + 'T12:00:00Z').getUTCDay(); return wd && wd !== 6 && !lvHolidays(y).has(d); }).length;
    const norma = Math.round(Math.max(0, work - absD) * hNed / 5 * 10) / 10;
    const aj = jobs.filter(j => crew.some(c => c.datums === j.datums && String(j.brigade).split('|').map(x => x.trim()).indexOf(c.name) !== -1 && String(c.persons).split(',').some(p => nmK(p) === k)));
    const ieteik = [];
    if (norma > 0 && st > norma * 1.05) ieteik.push({ iemesls: 'Virsstundas', txt: 'Virs normas ' + String(Math.round((st - norma) * 10) / 10).replace('.', ',') + ' h' });
    if (aj.length) ieteik.push({ iemesls: 'Aizvietošana', txt: aj.length + ' aizvietošanas darbi' });
    const sv = vac.filter(r => nmK(r.darbinieks) === k && dmyOverlap(r, start, end)); if (sv.length) ieteik.push({ iemesls: 'Strādāja atvaļinājuma laikā', txt: 'Strādāja atvaļinājuma laikā (' + sv.map(r => r.no + '–' + r.lidz).join(', ') + ')' });
    if (h && h.navBeigu) ieteik.push({ iemesls: '', txt: h.navBeigu + ' posmi bez STOP — vispirms labojiet Darba laikā' });
    const bz = bonus.filter(b => nmK(b.darbinieks) === k);
    return { vards: e.vards, stundas: st, dienas: h ? h.dienas : 0, norma, slodze: s.slodze ? s.slodze + (s.stundas ? ' · ' + s.stundas + ' h/ned.' : '') : '', prombutne: absD, aizv: aj.length, aizvAdr: [...new Set(aj.map(j => j.adrese))].slice(0, 6), ieteik, piemaksas: bz.map(b => ({ iemesls: b.iemesls, summa: Number(b.summa) || 0, statuss: b.statuss })) };
  }).filter(r => r.stundas || r.aizv || r.ieteik.length || r.prombutne).sort((a, b) => a.vards.localeCompare(b.vards, 'lv'));
  return { menesis: men, darbaDienas: work, lidz: upto, rows };
}
const dmyOverlap = (r, a, b) => { const x = toDate(r.no), y = toDate(r.lidz); return x && y && iso(x) <= b && iso(y) >= a; };

/* ---------- 2026-12-08 Portāls v2: «Mani darbinieki», OVP bilde, piemaksas teksts ar AI. © VAITKEVIX ---------- */
/** Vadītāja (adminam — visi) darbinieki sarakstam: amats, objekti, birka Gaida OVP / Jauns / Atvaļ. / Beidz */
async function myEmps(db, user) {
  const M = await myEmployees(db, user), t = todayIso(), dIso = (s) => { const d = toDate(s); return d ? iso(d) : ''; }, dd = (s) => String(s || '').slice(0, 6);
  const H = {}; (await rowsOf(db, 'hire')).filter(r => r.vards && r.statuss !== 'Noraidīts').forEach(r => { H[nmK(r.vards)] = r; });
  const G = {}; (await rowsOf(db, 'chg')).filter(r => r.statuss === 'Apstiprināts' && r.darbinieks).forEach(r => { const k = nmK(r.darbinieks), x = G[k] || (G[k] = {}); if (r.objekts) { x.objekts = r.objekts; x.amats = r.amats; } if (r.sia) x.sia = r.sia; if (r.beigu_datums) x.beidz = r.beigu_datums; });
  const V = {}; (await rowsOf(db, 'vac')).filter(r => r.statuss === 'Apstiprināts' && r.darbinieks).forEach(r => { const a = dIso(r.no), b = dIso(r.lidz); if (a && b && a <= t && t <= b) V[nmK(r.darbinieks)] = r; });
  const E = {}; (await all(db, "SELECT vkey, pedeja FROM pers_end WHERE atcelts = ''").catch(() => [])).forEach(r => { E[r.vkey] = r.pedeja; });
  const out = [];
  Object.keys(M).forEach(k => {
    const h = H[k] || {}, g = G[k] || {}, end = E[k] || dIso(g.beidz);
    if (end && end < t) return;   // darba attiecības beigušās
    const objekts = g.objekts || h.objekts || '', amats = g.amats || h.amats || '';
    let b = '', bd = '';
    if (h.ovp === 'gaida') b = 'ovp';
    else if (h.statuss === 'Jauns' || h.statuss === 'Apstrādē' || (h.sakums && dIso(h.sakums) > t)) { b = 'jauns'; bd = dd(h.sakums); }
    else if (V[k]) { b = 'atv'; bd = dd(V[k].lidz); }
    else if (end) { b = 'beidz'; bd = end.slice(8) + '.' + end.slice(5, 7) + '.'; }
    out.push({ vards: M[k].vards, amats, sia: g.sia || h.sia || '', objekti: objNames(objekts), no: h.statuss && b === 'jauns' ? dd(h.sakums) : '', b, bd });
  });
  out.sort((a, b) => a.vards.localeCompare(b.vards, 'lv'));
  return { list: out };
}
/** OVP bilde vēlāk (vadītājs saviem darbiniekiem, admins visiem) → «Gaida OVP» pazūd */
async function ovpPhoto(env, user, b) {
  const v = String(b.vards || '').trim(); if (!v) throw new Error('Nav darbinieka');
  if (user.role !== 'admin' && !(await myEmployees(env.DB, user))[nmK(v)]) throw new Error('Nav piekļuves šim darbiniekam');
  if (!/^data:image\//.test(String(b.data || ''))) throw new Error('Pievienojiet bildi');
  await PC.docPut(env, user, { vards: v, tips: 'Veselības pārbaude', name: 'OVP ' + v + '.jpg', data: b.data });
  return { ok: true };
}
const BONUS_AI_SYS = 'Tu palīdzi apsaimniekošanas uzņēmuma darbu vadītājam uzrakstīt īsu piemaksas pamatojumu personāla vadītājai latviešu valodā. ' +
  'Pārraksti vadītāja tekstu skaidrā, pieklājīgā, lietišķā latviešu valodā ar pareizu gramatiku un garumzīmēm. Saglabā visus faktus (datumus, adreses, apjomus, summas), neko neizdomā. ' +
  'Ja teksts ir tukšs vai ļoti īss, uzraksti 1 teikumu tikai no dotā iemesla un darbinieka, bez izdomātām detaļām. Garums: 1–3 teikumi, līdz 300 rakstzīmēm. Atbildē TIKAI gatavais teksts, bez pēdiņām.';
async function aiBonus(env, user, b) {
  await aiLimit(env.DB, 'pers', 200);
  const prompt = 'Iemesls: ' + String(b.iemesls || '—').slice(0, 80) + '\nDarbinieks: ' + String(b.darbinieks || '—').slice(0, 80) + (b.objekts ? '\nObjekts: ' + String(b.objekts).slice(0, 120) : '') +
    (b.summa ? '\nSumma: ' + String(b.summa).slice(0, 12) + ' EUR' : '') + '\n\nVadītāja teksts:\n' + (String(b.text || '').trim() ? String(b.text).slice(0, 1000) : '(tukšs)');
  const text = await aiCall(env, BONUS_AI_SYS, prompt, 600);
  return { text: String(text || '').trim().replace(/^["„“]|["”“]$/g, '').slice(0, 600) };
}

export async function api(env, req) {
  const db = env.DB;
  try {
    const action = String(req.action || '');
    if (READS.indexOf(action) === -1 && WRITES.indexOf(action) === -1) return { ok: false, error: 'Nezināma darbība' };
    const u = await pinUser(db, req.pin, req.login);
    if (!u) { await new Promise(r => setTimeout(r, 600)); return { ok: false, error: 'Nepareizs PIN' }; }
    if (WRITES.indexOf(action) !== -1 && u.viewer) return { ok: false, error: 'Jums ir tikai skatīšanās tiesības' };
    const user = { name: u.name, role: u.role, viewer: !!u.viewer, label: u.label || (u.role === 'admin' ? 'Administrators' : 'Pieteicējs') };
    let out;
    if (action === 'login') out = { user, meta: await getInit(db, user) };
    else if (action === 'hire') out = await submitHire(env, user, req.form || {});
    else if (action === 'vacation') out = await submitVacation(env, user, req.form || {});
    else if (action === 'change') out = await submitChange(env, user, req.form || {});
    else if (action === 'bonus') out = await submitBonus(env, user, req.form || {});
    else if (action === 'pay') out = await payMonth(db, user, req.menesis);
    else if (action === 'employee') out = await employee(db, user, req.vards);
    else if (action === 'endJob') out = await endJob(env, user, req);
    else if (action === 'checkSet') out = { kart: await PC.checkSet(db, user, req) };
    else if (action === 'docUpload') out = { kart: await PC.docUpload(env, user, req) };
    else if (action === 'docSet') out = { kart: await PC.docSet(db, user, req) };
    else if (action === 'docGet') out = await PC.docGet(env, user, req.id);
    else if (action === 'gdprExport') out = await PC.gdprExport(db, user, req);
    else if (action === 'gdprAnon') out = await PC.gdprAnon(db, user, req);
    else if (action === 'absList') out = await absOut(db, user, req);
    else if (action === 'absSave') { await AB.absSave(env, user, req.form || {}); out = await absOut(db, user, req); }
    else if (action === 'absDel') { await AB.absDel(db, user, req.id); out = await absOut(db, user, req); }
    else if (action === 'mgrPay') out = await mgrPay(db, user, req.menesis);
    else if (action === 'myEmps') out = await myEmps(db, user);
    else if (action === 'aiBonus') out = await aiBonus(env, user, req);
    else if (action === 'ovpPhoto') out = await ovpPhoto(env, user, req);
    else if (action === 'days') out = { days: previewDays(req.no, req.lidz) };
    else if (action === 'records') out = { hire: await getRecords(db, user, 'hire'), vac: await getRecords(db, user, 'vac'), chg: await getRecords(db, user, 'chg'), bonus: await getRecords(db, user, 'bonus') };
    else if (action === 'mailSet') out = await mailSet(db, user);
    else if (action === 'saveMailSet') out = await saveMailSet(db, user, req.set);
    else if (action === 'delete') { await delRec(db, user, req.type, req.id); out = {}; }
    else if (action === 'resend') out = await resendMail(env, user, req.type, req.id);
    else if (action === 'status') { await setStatus(env, user, req.type, req.id, req.status, req.comment); out = {}; }
    else out = await getCalendarRange(db, req.from, req.to);
    return Object.assign({ ok: true }, out || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).replace(/^Error:\s*/, '') };
  }
}

/* ---------- vienreizējs imports no «SH | Dati» + pārslēgšana (kv pers:switch = '1') ---------- */
const DATE_COLS = { hire: { 1: 'dt', 14: 'd' }, vac: { 1: 'dt', 8: 'd', 9: 'd' } };
/** Neformatēta šūna → tas pats teksts, ko deva GAS getRecords (Date → 'dd.MM.yyyy[ HH:mm]', pārējais String(v)) */
function cell(v, kind) {
  if (v == null) return '';
  if (kind && typeof v === 'number') { const s = G.serial(v); return p2(s.d) + '.' + p2(s.m) + '.' + s.y + (kind === 'dt' ? ' ' + p2(s.H) + ':' + p2(s.M) : ''); }
  return String(v);
}
const importTab = async (env, type) => importRows(env, type, await G.readRaw(env, TAB[type], 'A1:' + (type === 'hire' ? 'W' : 'Q')));
/** Lapas rindas (readRaw, ar virsrakstu) → D1; esošos ID nepārraksta */
export async function importRows(env, type, v) {
  const db = env.DB, isHire = type === 'hire', cols = isHire ? HIRE_COLS : VAC_COLS, tbl = isHire ? 'pers_hire' : 'pers_vac';
  const have = new Set((await all(db, 'SELECT id FROM ' + tbl)).map(r => r.id)), st = [];
  v.forEach((r, i) => {
    const id = String(r[0] == null ? '' : r[0]).trim(); if (!i || !id || have.has(id)) return; have.add(id);
    const vals = cols.map((c, k) => k === 0 ? id : cell(r[k], DATE_COLS[type][k]));
    st.push(db.prepare('INSERT OR IGNORE INTO ' + tbl + ' (row, ' + cols.join(', ') + ') VALUES (?,' + cols.map(() => '?').join(',') + ')').bind(i + 1, ...vals));
  });
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return { lapa: Math.max(0, v.length - 1), ievesti: st.length };
}
export async function imports(env) {
  const db = env.DB;
  const hire = await importTab(env, 'hire'), vac = await importTab(env, 'vac');
  // iestatījumi (A: atslēga, B: vērtība), vecie lietotāji (A–E), saraksti (kolonnas pēc virsraksta) — kā GAS getDisplayValues
  const set = {}; (await G.read(env, TAB.set, 'A1:B')).forEach(r => { const k = String(r[0] || '').trim(); if (k) set[k] = String(r[1] == null ? '' : r[1]).trim(); });
  const users = (await G.read(env, TAB.users, 'A2:E')).map(r => [0, 1, 2, 3, 4].map(i => String(r[i] == null ? '' : r[i]))).filter(r => r[0].trim());
  const lv = await G.read(env, TAB.lists, 'A1:Z'), lists = {};
  (lv[0] || []).forEach((h, i) => { h = String(h || '').trim(); if (h) lists[h] = lv.slice(1).map(r => String(r[i] == null ? '' : r[i]).trim()).filter(Boolean); });
  await db.batch([kvSet(db, 'pers:set', JSON.stringify(set)), kvSet(db, 'pers:users', JSON.stringify(users)), kvSet(db, 'pers:lists', JSON.stringify(lists))]);
  return { hire, vac, iestatijumi: Object.keys(set).length, lietotaji: users.length, saraksti: Object.keys(lists).length };
}
export async function maybeSwitch(env) {
  if (await isNative(env)) { await dlSync(env).catch(e => console.error('dlSync', e)); return; }
  const db = env.DB;
  if ((await kvGet(db, 'pers:switch')) !== '1' || await isNative(env) || !env.GOOGLE_SA) return;
  const r = await imports(env);
  await db.batch([kvSet(db, 'pers:native', '1'), kvSet(db, 'pers:switch', 'done'), kvSet(db, 'pers:switchLog', new Date().toISOString() + ' ' + JSON.stringify(r))]);
}
