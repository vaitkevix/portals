/* SH | Darba laiks — sētnieki un apkopēji atzīmējas TIKAI ar SMS: «START <objekta kods>» un «STOP» (arī «?» — statuss).
 * SMS vārteja: Android telefons birojā ar «SMS Gateway for Android» (sms-gate.app, Cloud režīms) → webhook POST /dl/sms?key=<DL_HOOK_KEY>.
 * Adminam svarīga adrese: pie katra objekta apkopējs un sētnieks — darbā / beidza / nav.
 * API POST /dl (PIN): perms.dl = admin | vaditajs (pieteicējs) | skatitajs (neredz tālruņus). Vecās dl_mark rindas paliek.
 * Noslēpumi (Worker secrets): SMS_USER, SMS_PASS, DL_HOOK_KEY, pēc izvēles DL_SIGN_KEY (lietotnes Settings → Webhooks → Signing Key). © VAITKEVIX */
import { personByPin } from './portal.js';
import { lvHolidays } from './personals.js';
import { dlInherit, dlSync, partsOf, manualParts } from './majaslieta.js';
import { today, addDays, dow, nowStr, uid, kv, kvSet, CORS, out, assertOpen, akey } from './util.js';
import { notify, managers } from './webpush.js';
import { absMap, absSave, absList, vkey as absKey, ABS_T, standingDrafts } from './prombutnes.js';
import { normas } from './objinfo.js';
import { aiCall, aiLimit } from './ai.js';
import { audit } from './audit.js';
import { notStarted } from './noshow.js';
import * as mlreq from './mlreq.js';

export const KEY = 'dl';
const ROLE_W = { admin: 3, vaditajs: 2, skatitajs: 0 };
const AM = { uzk: 'apkopējs', set: 'sētnieks', abi: 'apkopējs un sētnieks' };
const AMS = ['uzk', 'set', 'abi'];
/* Darbiniekam «abi» — amatu šajā reizē nosaka objekts: ko objektam vajag, kuram amatam nav cita darbinieka, kas vēl nav atzīmēts šodien */
async function roleAt(db, W, o, S) {
  if (W.amats !== 'abi') return W.amats || 'uzk';
  let r = ['uzk', 'set'].filter(a => a === 'uzk' ? o.vajag_uzk : o.vajag_set); if (!r.length) r = ['uzk', 'set'];
  if (r.length > 1) { const other = await all(db, "SELECT amats FROM dl_worker w WHERE aktivs = 1 AND anorm = ? AND phone != ? AND amats IN ('uzk', 'set') AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone AND x.anorm = w.anorm AND x.statuss != 'apstiprinats')", o.anorm, W.phone);
    const f = r.filter(a => !other.some(x => x.amats === a)); if (f.length) r = f; }
  if (r.length > 1) { const f = r.filter(a => roleState(S, o.anorm, a).statuss === 'nav'); if (f.length) r = f; }
  return r[0];
}
const SMS_API = 'https://api.sms-gate.app/3rdparty/v1';
const DEF_CFG = { rits: '07:30', vakars: '20:00', atgadinat: true, brivdienas: false, numurs: '', noshow: '08:00', stopRem: true };   // noshow — «Neieradās» pārbaudes laiks (noshow.js)   // numurs — SMS telefona numurs uzlīmēm
async function all(db, sql, ...a) { return (await db.prepare(sql).bind(...a).all()).results || []; }
const hm = () => nowStr().slice(11, 16);
const mins = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const dur = (m) => Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min';
const okT = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
const isD = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

/* Tālrunis → +371XXXXXXXX (8 cipari = Latvija). Nederīgs → '' */
export function normPhone(s) {
  let d = String(s || '').replace(/[^\d+]/g, ''); const plus = d.startsWith('+'); d = d.replace(/\+/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (!plus && d.length === 8) d = '371' + d;
  return d.length >= 8 && d.length <= 15 ? '+' + d : '';
}
/* ---------- SMS funkcijas: admins ieslēdz/izslēdz (portāls → Administrēšana → SMS), kv sms:cfg ---------- */
export const SMS_F = [
  ['atbildes', 'Atbildes uz START / STOP / ?', 'Darbinieks saņem apstiprinājumu «darbā no 07:02», «darbs beigts».', true],
  ['ru', 'Krievu valoda', 'СТАРТ, СТОП, ЧАСЫ… un atbilde krieviski, ja raksta kirilicā.', true],
  ['stundas', 'STUNDAS — manas stundas', 'Atbild ar šī un iepriekšējā mēneša stundām un dienām.', true],
  ['labot', 'Laika labojumi (STOP 17:30, VAKAR 8-17)', 'Aizmirsts STOP — darbinieks atsūta laiku, vadītājs apstiprina.', true],
  ['slims', 'SLIMS un ATV', 'Slimība / atvaļinājuma pieteikums → push vadītājam.', true],
  ['vaditajs', 'Vadītāja tālrunis atbildēs', 'Pie «Nesapratu» pieliek objekta vadītāja tālruni.', true],
  ['rits', 'Rīta atgādinājums', 'Ja līdz rīta laikam nav START — atgādinājums ar objekta kodu.', true],
  ['vakars', 'Vakara atgādinājums', 'Ja darbs nav beigts ar STOP — atgādinājums vakarā.', true],
  ['brivdienas', 'Atgādinājumi arī brīvdienās un svētkos', 'Sestdienās, svētdienās un svētku dienās.', false],
  ['sveiciens', 'Sveiciena SMS jaunam darbiniekam', 'Instrukcija un objektu kodi, pievienojot darbinieku.', true],
  ['objekti', 'SMS par objektu maiņu', 'Mainot darbinieka objektus — jaunās adreses un kodi.', true],
  ['aizv', 'Aizvietošanas plāns brigādei', 'Publicējot plānu — SMS brigādes cilvēkiem ar adresēm un START kodiem.', true],
  ['aizv_ja', 'Atbilde JĀ / NĒ uz aizvietošanas plānu', 'Brigādes cilvēks atbild JA (apstiprina) vai NE — vadītājs saņem push «X nevar».', true],
  ['sniegs', 'Sniega izsaukums ārējiem traktoristiem (SIA)', 'SMS uz uzņēmuma tālruni, kad izsaukts sniegs.', true],
  ['neieradas', 'Neieradās → aizvietošana', 'Ja darbinieks ar piesaisti līdz iestatītajam laikam (Darba laiks → Iestatījumi, noklusējums 08:00) nav START — vadītājam push un aizvietošanas melnraksts šodienai (publicē tikai vadītājs). Prombūtnē un brīvdienās neziņo.', false],
  ['boj', 'BOJ — ziņot par bojājumu', 'Darbinieks sūta «BOJ <kods> <teksts>» → Mājas lietā iedzīvotāju/darbinieku pieteikums, push vadītājam.', false],
  ['sia_darbs', 'Jauns darbs izvedējam / kurjeram (SIA)', 'Jauns izvešanas vai kaisāmmateriāla pieteikums — SMS uz uzņēmuma tālruni (Uzņēmumi → Tālrunis).', true]];
export async function smsCfg(db) { const c = (await kv(db, 'sms:cfg')) || {}; const o = {}; SMS_F.forEach(([k, , , d]) => o[k] = typeof c[k] === 'boolean' ? c[k] : d); return o; }
export async function smsOn(db, k) { return (await smsCfg(db))[k] !== false; }
/* SMS teksts → komanda */
const RU_CMD = [[/^(СТАРТ|НАЧАЛ[А-Я]*|НАЧИНАЮ)/, 'START'], [/^(СТОП|КОНЕЦ|ЗАКОНЧИЛ[А-Я]*)/, 'STOP'], [/^(ЧАСЫ|ЧАС)/, 'STUNDAS'], [/^(БОЛЕН|БОЛЬНА|БОЛЬНИЧНЫЙ|БОЛЬН[А-Я]*)/, 'SLIMS'], [/^ОТПУСК/, 'ATV'], [/^ВЧЕРА/, 'VAKAR'], [/^(СТАТУС|ИНФО)/, '?'], [/^ДА(?=[\s.!]*$)/, 'JA'], [/^НЕТ(?=[\s.!]*$)/, 'NE']];
export const isCyr = (t) => /[А-Яа-яЁё]/.test(String(t || ''));
const dmD = (s, base) => { const m = /^(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?$/.exec(s || ''); if (!m) return ''; let y = m[3] ? +(m[3].length === 2 ? '20' + m[3] : m[3]) : +base.slice(0, 4);
  let d = y + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0'); if (!m[3] && d < addDays(base, -60)) d = (y + 1) + d.slice(4); return isD(d) ? d : ''; };
const hhmm = (s) => { const m = /^(\d{1,2})(?::|\.)?(\d{2})?$/.exec(s || ''); if (!m || +m[1] > 24) return ''; const t = m[1].padStart(2, '0') + ':' + (m[2] || '00'); return okT(t) || t === '24:00' ? t : ''; };
export function parseCmd(t) {
  { const b = /^\s*(?:BOJ|BOJĀJUMS|BOJAJUMS|БОЙ|ПОВРЕЖДЕНИЕ)[.:!]?\s+(?:#?((?=[0-9A-Za-z-]*\d)[0-9A-Za-z-]{1,8})\s+)?([\s\S]{3,})$/i.exec(String(t || ''));   // I4: BOJ [kods] teksts
    if (b) return { cmd: 'boj', kods: (b[1] || '').toUpperCase(), teksts: b[2].trim().slice(0, 500) }; }
  let s0 = String(t || '').trim().toUpperCase(); for (const [re, w] of RU_CMD) s0 = s0.replace(re, w);
  const s = s0.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
  let x;
  if (/^(JA|DA|YES|OK|LABI)[.! ]*$/.test(s)) return { cmd: 'ja' };
  if (/^(NE|NET|NEE|NO|NEVARU)[.! ]*$/.test(s)) return { cmd: 'ne' };
  if (/^(STUNDAS|STUNDA|H)$/.test(s)) return { cmd: 'stundas' };
  if ((x = /^(SLIMS|SLIMA|SLIMI)(?:\s+(\S+?)(?:\s*-\s*(\S+))?)?$/.exec(s))) return { cmd: 'slims', no: x[2] || '', lidz: x[3] || '' };
  if ((x = /^(ATV|ATVALINAJUMS)\s+(\S+?)\s*-\s*(\S+)$/.exec(s))) return { cmd: 'atv', no: x[2], lidz: x[3] };
  if ((x = /^VAKAR\s+(\d{1,2}(?:[:.]\d{2})?)(?:\s*-\s*(\d{1,2}(?:[:.]\d{2})?))?$/.exec(s))) return x[2] ? { cmd: 'labot', den: 'vakar', sak: hhmm(x[1]), beidz: hhmm(x[2]) } : { cmd: 'labot', den: 'vakar', beidz: hhmm(x[1]) };
  if ((x = /^(STOP|BEIDZU)\s+(\d{1,2}[:.]\d{2})$/.exec(s))) return { cmd: 'beidz', laiks: hhmm(x[2]) };
  let m = /^(SAKU|SAKT|SAKUMS|START|S)(?=[\s#0-9]|$)\s*#?\s*([0-9A-Z-]{1,8})?/.exec(s);
  if (m && /^(DARBU|DARBA|DARBS|DARB|TAGAD|SEIT|OBJEKTA)$/.test(m[2] || '')) { const n = /^\S+\s+[A-Z]+\s*(?:#\s*|\s+)([0-9A-Z-]{1,8})/.exec(s); m[2] = n ? n[1] : ''; }   // «SAKU DARBU [104]» — vārds nav kods
  if (m && (m[1] !== 'S' || m[2])) return { cmd: 'sak', kods: m[2] || '' };
  if (/^(BEIDZU|BEIDZ|BEIGAS|BEIGT|STOP|B)\b/.test(s) || /^(STOP|BEIDZU)/.test(s)) return { cmd: 'beidz' };
  if (/^(\?|STATUSS|STATUS|INFO)/.test(s)) return { cmd: 'stat' };
  return { cmd: '' };
}

/* ---------- dati ---------- */
async function cfgOf(db) { return Object.assign({}, DEF_CFG, (await kv(db, 'dl:cfg')) || {}); }
async function objs(db) {
  // Objekts izņemts no Mājas lietas (nav `objects`) → neaktīvs; rinda paliek vēsturei/adresei
  return all(db, `SELECT d.anorm, d.kods, d.vajag_uzk, d.vajag_set, CASE WHEN o.anorm IS NULL THEN 0 ELSE d.aktivs END aktivs, COALESCE(o.adrese, d.anorm) adrese, COALESCE(o.vaditajs, '') vaditajs
    FROM dl_obj d LEFT JOIN objects o ON o.anorm = d.anorm ORDER BY COALESCE(o.adrese, d.anorm)`);
}
async function marksOn(db, d1, d2) { return all(db, "SELECT id, datums, vards, veids, laiks, avots, kas, anorm, amats, phone FROM dl_mark WHERE datums >= ? AND datums <= ? AND anorm != '' AND veids IN ('sak', 'beidz') ORDER BY datums, laiks, izveidots", d1, d2 || d1); }
/* Atzīmes → darba posmi: viens posms = sākums (+ beigas). Pāros pēc tālruņa (vai vārda) un objekta. */
function sessions(marks) {
  const S = [], open = {};
  marks.forEach(m => { const k = m.datums + '|' + (m.phone || m.vards) + '|' + m.anorm + '|' + m.amats;
    if (m.veids === 'sak') { if (open[k]) return; open[k] = { datums: m.datums, anorm: m.anorm, amats: m.amats, vards: m.vards, phone: m.phone, sak: m.laiks, beidz: '', ids: [m.id] }; S.push(open[k]); }
    else if (open[k]) { open[k].beidz = m.laiks; open[k].ids.push(m.id); delete open[k]; } });
  S.forEach(s => { const a = mins(s.sak), b = s.beidz ? mins(s.beidz) : null; s.min = a != null && b != null && b >= a ? b - a : 0; });
  return S;
}
/* Lomas stāvoklis objektā dienā: darba (kāds strādā) | beidza | nav */
function roleState(S, anorm, amats) {
  const x = S.filter(s => s.anorm === anorm && (s.amats === amats || s.amats === 'abi')); if (!x.length) return { statuss: 'nav', laiks: '' };
  const o = x.filter(s => !s.beidz); if (o.length) return { statuss: 'darba', laiks: o[0].sak, kopa: x.length };
  return { statuss: 'beidza', laiks: x[0].sak, beidz: x[x.length - 1].beidz, kopa: x.length };
}
/* «Trūkst darbinieka» tikai, ja lomai objektā ir piesaistīts darbinieks (dl_assign) un viņš nav atzīmējies.
   Loma bez piesaistīta darbinieka un bez atzīmēm = `bez` (iestatījumu trūkums, nevis kavējums). A = asgMap(); bez A — vecā loģika. */
function objState(o, S, A) {
  const r = { anorm: o.anorm, adrese: o.adrese, kods: o.kods, vaditajs: o.vaditajs, vajag_uzk: !!o.vajag_uzk, vajag_set: !!o.vajag_set,
    uzk: o.vajag_uzk ? roleState(S, o.anorm, 'uzk') : { statuss: 'nevajag' }, set: o.vajag_set ? roleState(S, o.anorm, 'set') : { statuss: 'nevajag' } };
  const has = (k) => !A || !!(A[o.anorm] && A[o.anorm][k]), miss = (k) => o['vajag_' + k] && r[k].statuss === 'nav';
  r.trukst = (miss('uzk') && has('uzk')) || (miss('set') && has('set'));
  r.bez = (miss('uzk') && !has('uzk')) || (miss('set') && !has('set')); return r;
}
/** { anorm: { uzk: 1, set: 1 } } — kurām lomām objektā ir piesaistīts aktīvs darbinieks */
async function asgMap(db) {
  const m = {}; (await allAssign(db)).forEach(w => ['uzk', 'set'].forEach(k => { if (fits(w.amats, k)) (m[w.anorm] = m[w.anorm] || {})[k] = 1; })); return m;
}
/** Visu aktīvo objektu šodienas stāvoklis: { anorm: objState } (vadītāja panelim) */
export async function objStates(db, d) {
  d = d || today(); const O = (await objs(db)).filter(o => o.aktivs), S = sessions(await marksOn(db, d)), A = await asgMap(db), out = {};
  O.forEach(o => out[o.anorm] = objState(o, S, A)); return { datums: d, darbaDiena: dow(d) <= 5, map: out };
}
/* Kopsavilkums portāla kartītei un sākumam */
export async function summary(db, d) {
  d = d || today(); const O = (await objs(db)).filter(o => o.aktivs), S = sessions(await marksOn(db, d));
  const A = await asgMap(db), st = O.map(o => objState(o, S, A)), tr = st.filter(x => x.trukst);
  return { datums: d, objekti: O.length, kartiba: st.filter(x => !x.trukst && !x.bez).length, trukst: tr.length, bez: st.filter(x => x.bez && !x.trukst).length,
    atzimejas: new Set(S.map(s => s.phone || s.vards)).size, darba: S.filter(s => !s.beidz).length,
    truksAdr: tr.slice(0, 6).map(x => ({ a: x.adrese, u: x.uzk.statuss, s: x.set.statuss })), darbaDiena: dow(d) <= 5, who: await whoList(db, d, O, S, tr) };
}
/* «Darbā tagad» (portāla kartīte): vispirms trūkstošie (piesaistītie, nav atzīmējušies; SLIMS/ATV no dl:pending), tad šodienas sesijas. Līdz 40. */
async function whoList(db, d, O, S, tr) {
  const W = [], seen = new Set(), adr = {}; O.forEach(o => adr[o.anorm] = o.adrese);
  try {
    const abs = {}; ((await kv(db, 'dl:pending')) || []).forEach(p => { if ((p.tips === 'slims' || p.tips === 'atv') && p.phone && p.no && (p.lidz ? p.no <= d && d <= p.lidz : p.no === d)) abs[p.phone] = p.tips; });
    if (tr.length) {
      const asg = await allAssign(db), nm = {}; (await all(db, 'SELECT phone, vards FROM dl_worker WHERE aktivs = 1')).forEach(w => nm[w.phone] = w.vards);
      tr.forEach(x => ['uzk', 'set'].forEach(k => { if (!x['vajag_' + k] || x[k].statuss !== 'nav') return;
        asg.forEach(a => { if (a.anorm !== x.anorm || !fits(a.amats, k)) return; const key = a.phone + '|' + x.anorm; if (seen.has(key)) return; seen.add(key);
          W.push({ v: nm[a.phone] || '', a: x.adrese, t: '', s: abs[a.phone] || 'nav', tel: a.phone }); }); }));
    }
  } catch (e) { /* izlaiž */ }
  S.forEach(s => W.push({ v: s.vards || '', a: adr[s.anorm] || s.anorm, t: s.sak || '', s: s.beidz ? 'beidza' : 'darba', tel: s.phone || '' }));
  return W.slice(0, 40);
}

/* ---------- SMS sūtīšana (sms-gate.app Cloud) ---------- */
async function logSms(db, virziens, phone, anorm, teksts, statuss, msgId) {
  const id = uid();
  await db.prepare('INSERT INTO dl_sms (id, laiks, virziens, phone, anorm, teksts, statuss, msg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, nowStr() + ':' + String(new Date().getSeconds()).padStart(2, '0'), virziens, phone || '', anorm || '', String(teksts || '').slice(0, 640), statuss || '', msgId || '').run();
  return id;
}
/* SMS = 1 daļa: latviešu garumzīmes → bez (GSM-7 160 zīmes, nevis 70); domuzīmes/pēdiņas → vienkāršas. Kirilicu neaiztiek. */
const LV = { 'ā': 'a', 'č': 'c', 'ē': 'e', 'ģ': 'g', 'ī': 'i', 'ķ': 'k', 'ļ': 'l', 'ņ': 'n', 'š': 's', 'ū': 'u', 'ž': 'z', 'Ā': 'A', 'Č': 'C', 'Ē': 'E', 'Ģ': 'G', 'Ī': 'I', 'Ķ': 'K', 'Ļ': 'L', 'Ņ': 'N', 'Š': 'S', 'Ū': 'U', 'Ž': 'Z' };
export const gsm = (t) => String(t || '').replace(/[āčēģīķļņšūžĀČĒĢĪĶĻŅŠŪŽ]/g, c => LV[c]).replace(/[—–]/g, '-').replace(/[«»„“”]/g, '"').replace(/[‘’]/g, "'");
const up1 = (x) => String(x || '').charAt(0).toUpperCase() + String(x || '').slice(1);
const gwAuth = (env) => 'Basic ' + btoa(env.SMS_USER + ':' + env.SMS_PASS);
/* Sūta vienu tekstu vairākiem (pa 50 numuriem). Žurnālā — rinda katram numuram. */
export async function sendSms(env, to, text, anorm) {
  const db = env.DB, list = [...new Set((to || []).map(normPhone).filter(Boolean))]; if (!list.length) return 0;
  text = gsm(text);
  let st = 'nav vārtejas', sent = 0;
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    let gid = '';
    // Dublēšanās aizsardzība: tas pats teksts tam pašam numuram pēdējās 45 s netiek sūtīts vēlreiz
    const recent = [];
    for (const ph of part) { const r0 = await db.prepare("SELECT 1 FROM dl_sms WHERE virziens = 'izej' AND phone = ? AND teksts = ? AND statuss NOT LIKE 'kļūda%' AND laiks >= ? LIMIT 1").bind(ph, String(text).slice(0, 640), new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Riga', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(Date.now() - 45000))).first().catch(() => null); if (r0) recent.push(ph); }
    const send = part.filter(ph => !recent.includes(ph)); if (!send.length) continue;
    if (env.SMS_USER && env.SMS_PASS) {
      const cid = crypto.randomUUID();   // viens id visiem mēģinājumiem — pēc taimauta/5xx vispirms pārbauda, vai vārteja jau pieņēma
      for (let t = 0; t < 4; t++) {   // 429 = vārteja «pārāk bieži» → mēģina vēlreiz (2, 5, 10 s)
        try {
          if (t > 0) { const c = await fetch(SMS_API + '/messages/' + cid, { headers: { Authorization: gwAuth(env) } }).catch(() => null); if (c && c.ok) { st = 'rindā'; gid = cid; break; } }
          const r = await fetch(SMS_API + '/messages', { method: 'POST', headers: { Authorization: gwAuth(env), 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: cid, textMessage: { text: String(text).slice(0, 640) }, phoneNumbers: send, ttl: 3600 }) });
          if (r.ok) { st = 'rindā'; gid = cid; try { gid = String((await r.json()).id || cid); } catch (e) {} break; }   // telefons vēl nav aizsūtījis — statusu atjauno webhook sms:sent/delivered/failed
          st = 'kļūda ' + r.status; console.error('sms', r.status, (await r.text()).slice(0, 200));
          if ((r.status !== 429 && r.status < 500) || t === 3) break;
          const ra = +r.headers.get('Retry-After'); await new Promise(z => setTimeout(z, Math.min(15, ra > 0 ? ra : [2, 5, 10][t]) * 1000)); }
        catch (e) { st = 'kļūda'; console.error('sms', e); if (t === 3) break; await new Promise(z => setTimeout(z, 2000)); }
      }
    }
    for (const p of send) await logSms(db, 'izej', p, anorm, text, st, gid);
    sent += send.length;
  }
  return sent;
}

/* Jaunam darbiniekam — īsa instrukcija ar viņa objektu kodiem (sūta vienreiz; atkārtoti — ar pogu). kv dl:welcome:<tel> = laiks */
export async function welcomeText(db, phone, lang) { return (await welcomeParts(db, phone, lang)).join('\n\n'); }
/* Visi darbinieka objekti (nekad nenogriež): rindas «kods adrese»; ja >160 zīmēm — vairākas SMS, dalot pa rindām */
export async function welcomeParts(db, phone, lang) {   // lang 'ru' — krieviski (kirilica, garāka daļa — telefons sūta kā vienu saliktu SMS)
  const w = await workerOf(db, phone); if (!w) return [];
  const A = await myAnorms(db, phone, w), set = new Set(A);
  const all0 = await objs(db), inh = await dlInherit(db).catch(() => ({})), seen = new Set(), O = [];
  for (const a of set) {   // apvienotā objekta māja → apvienotā objekta kods
    let o = all0.find(x => x.anorm === a); if ((!o || !o.aktivs || !o.kods) && inh[a]) o = all0.find(x => x.aktivs && x.anorm === inh[a].anorm) || o;
    const key = o ? o.anorm : a; if (seen.has(key)) continue; seen.add(key);
    O.push({ kods: o && o.aktivs && o.kods ? o.kods : '', adrese: o ? o.adrese : a });
  }
  const ascii = (x) => gsm(x).replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
  const v = ascii(String(w.vards || '').trim().split(/\s+/)[0]);
  const one = O.length === 1 && O[0].kods;
  const RU = lang === 'ru', T = RU ? ['Здравствуйте', 'SMS на этот номер:', 'код', ' - начало работы', 'STOP - конец работы', '? - статус', 'Объект: ', 'Код объекта спросите у руководителя.', 'Коды:', 'без кода']
    : ['Sveiki', 'SMS uz so numuru:', 'kods', ' - sakot darbu', 'STOP - beidzot', '? - statuss', 'Objekts: ', 'Objekta kodu pajauta vaditajam.', 'Kodi:', 'bez koda'];
  const lines = [(v ? T[0] + ', ' + v + '!' : T[0] + '!'), RU ? 'Вас добавили в систему учёта рабочего времени SH.' : 'Jus pievienoja SH darba laika uzskaites sistemai.', T[1], 'START ' + (one ? O[0].kods : T[2]) + T[3], T[4], T[5]];
  if (one) lines.push(T[6] + ascii(O[0].adrese));
  else if (!O.length) lines.push(T[7]);
  else { lines.push(T[8]); O.forEach(o => lines.push((o.kods || T[9]) + ' | ' + ascii(o.adrese))); }
  const glen = (x) => x.length + (x.match(/[|^{}\[\]~\\€]/g) || []).length;   // «|» GSM-7 aizņem 2 vietas
  const parts = []; let cur = '';
  const lim = RU ? 134 : 160;   // kirilica: 2 × 67 zīmes vienā saliktā SMS
  for (const l0 of lines) { const l = l0.slice(0, 150); if (cur && glen(cur + '\n' + l) > lim) { parts.push(cur); cur = l; } else cur = cur ? cur + '\n' + l : l; }
  if (cur) parts.push(cur);
  return parts;
}
/* Vienreizēja izsūtīšana: kv dl:backfill = 'YYYY-MM-DD' → sveiciena SMS tiem, kuru piesaiste apstiprināta šajā dienā un sveiciens vēl nav sūtīts. Pēc darba atslēgu izdzēš. */
/** Vienreizēja SMS izsūtīšana no admina (kv «dl:sendOnce» = [{ to: [tālruņi], t: teksts, a: anorm }]) — cron nosūta un iztīra; rezultāts kv «dl:sendOnceOut» */
export async function sendOnce(env) {
  const db = env.DB, L = await kv(db, 'dl:sendOnce'); if (!Array.isArray(L) || !L.length) return;
  await kvSet(db, 'dl:sendOnce', []).run();
  const res = []; for (const x of L.slice(0, 20)) res.push(await sendSms(env, x.to || [], String(x.t || ''), x.a || '').catch(e => 'kļūda ' + e.message));
  await kvSet(db, 'dl:sendOnceOut', nowStr() + ' · ' + res.join(', ')).run();
}
export async function backfillWelcome(env) {
  const db = env.DB, d = await kv(db, 'dl:backfill'); if (!d || !/^\d{4}-\d\d-\d\d$/.test(String(d))) return;
  await db.prepare("DELETE FROM kv WHERE k = 'dl:backfill'").run();   // vispirms izdzēš — lai atkārtots trigeris nesūta divreiz
  const R = await all(db, "SELECT DISTINCT a.phone FROM dl_assign a JOIN dl_worker w ON w.phone = a.phone WHERE a.statuss = 'apstiprinats' AND w.aktivs = 1 AND a.apst_laiks >= ?", d);
  let sent = 0, skip = 0;
  for (const r of R) { try { const x = await sendWelcome(env, r.phone, false); if (x.sent) sent++; else skip++; } catch (e) { console.error('dl backfill', e); } }
  await kvSet(db, 'dl:backfill:res', d + ' · nosūtīts ' + sent + ', izlaists ' + skip).run();
}
export async function sendWelcome(env, phone, force, lang) {
  const db = env.DB, key = 'dl:welcome:' + phone;
  if (!force && await kv(db, key)) return { sent: false, why: 'jau nosūtīts' };
  const P = await welcomeParts(db, phone, lang); if (!P.length) return { sent: false, why: 'nav darbinieka' };
  for (const t of P) await sendSms(env, [phone], t, '');
  await kvSet(db, key, nowStr()).run();
  return { sent: true, text: P.join('\n\n'), sms: P.length };
}

/* ---------- ienākošā SMS ---------- */
/* Darbinieka amats konkrētā objektā (dl_assign); vecie ieraksti — galvenais objekts dl_worker.anorm */
async function assignOf(db, phone, anorm) { const r = await db.prepare("SELECT amats FROM dl_assign WHERE phone = ? AND anorm = ? AND statuss = 'apstiprinats'").bind(phone, anorm).first(); return r ? r.amats : ''; }
/** Darbinieka objekti, kuros viņš drīkst atzīmēties: apstiprinātās piesaistes + vecais galvenais objekts (dl_worker.anorm), ja tam nav piesaistes rindas */
async function myAnorms(db, phone, W) {
  const R = await all(db, 'SELECT anorm, statuss FROM dl_assign WHERE phone = ?', phone), L = R.filter(r => r.statuss === 'apstiprinats').map(r => r.anorm);
  if (W && W.anorm && !R.some(r => r.anorm === W.anorm)) L.push(W.anorm);
  return L;
}
/** Aktīvie darbinieki objektā ar amatu tajā: [{ phone, vards, amats, aktivs }] */
async function workersAt(db, anorm, withInactive) {
  return all(db, `SELECT w.phone, w.vards, COALESCE(a.amats, w.amats) amats, w.aktivs FROM dl_worker w LEFT JOIN dl_assign a ON a.phone = w.phone AND a.anorm = ? AND a.statuss = 'apstiprinats'
    WHERE (a.anorm IS NOT NULL OR (w.anorm = ? AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone AND x.anorm = w.anorm)))` + (withInactive ? '' : ' AND w.aktivs = 1') + ' ORDER BY amats, w.vards', anorm, anorm);
}
async function allAssign(db) { return all(db, `SELECT w.phone, a.anorm, a.amats FROM dl_assign a JOIN dl_worker w ON w.phone = a.phone WHERE w.aktivs = 1 AND a.statuss = 'apstiprinats'
  UNION SELECT w.phone, w.anorm, w.amats FROM dl_worker w WHERE w.aktivs = 1 AND w.anorm != '' AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone AND x.anorm = w.anorm)`); }
const fits = (am, want) => am === want || am === 'abi';
async function workerOf(db, phone) { return db.prepare('SELECT phone, vards, amats, anorm, aktivs FROM dl_worker WHERE phone = ?').bind(phone).first(); }
async function addMark(db, m) {
  await db.prepare('INSERT INTO dl_mark (id, datums, vards, veids, laiks, vieniba, avots, kas, izveidots, anorm, amats, phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(uid(), m.datums, m.vards || '', m.veids, m.laiks, '', m.avots || 'sms', m.kas || '', nowStr(), m.anorm, m.amats, m.phone || '').run();
}
/* SMS atbilžu veidnes (2026-12-08): [atslēga, nosaukums, LV, RU, mainīgie]. Admins var pārrakstīt — kv dl:tpl { k: { lv, ru } }.
 * {mainīgais} aizstāj ar vērtību; rinda, kurā visi mainīgie ir tukši, izkrīt (piem. «Vadītājs: {vaditajs_tel}»). */
export const TPL = [
  ['start_ok', 'START — darbs sākts', '{adrese}\nDarbā no {laiks}\nBeigās sūti STOP\nSlimības lapa līdz {slimiba_lidz}', '{adrese}\nНа работе с {laiks}\nВ конце отправь STOP\nБольничный до {slimiba_lidz}', 'adrese, amats, laiks, slimiba_lidz'],
  ['jau_darba', 'START — jau darbā', '{adrese}\nJau darbā kopš {sak}\nBeigās sūti STOP', '{adrese}\nУже на работе с {sak}\nВ конце отправь STOP', 'adrese, sak'],
  ['kods_nav', 'START — kods nav atrasts', 'Kods {kods} nav atrasts.\nPārbaudi kodu uz uzlīmes un sūti vēlreiz, piem.:\nSTART 104', 'Код {kods} не найден.\nПроверь код на наклейке и отправь ещё раз, напр.:\nSTART 104', 'kods'],
  ['start_bez', 'START — bez koda', 'Sūti START un objekta kodu no uzlīmes, piem.:\nSTART 104', 'Отправь START и код объекта с наклейки, напр.:\nSTART 104', ''],
  ['ne_tavs', 'START — nav tavs objekts', 'Kods {kods} ({adrese}) nav tavos objektos.\nTavi kodi: {tavi_kodi}\nJa strādā šeit - zvani darbu vadītājam.', 'Код {kods} ({adrese}) не в твоих объектах.\nТвои коды: {tavi_kodi}\nЕсли работаешь здесь - позвони руководителю.', 'kods, adrese, tavi_kodi'],
  ['stop_ok', 'STOP — darbs beigts', '{adrese}\nBeigts {laiks} ({ilgums})', '{adrese}\nЗакончено {laiks} ({ilgums})', 'adrese, laiks, ilgums'],
  ['stop_nav', 'STOP — šodien nav START', 'Šodien nav START.\nSūti: START kods', 'Сегодня нет START.\nОтправь: START код', ''],
  ['stop_vakar', 'STOP — vakar palika bez STOP', 'Šodien nav atzīmēts darba sākums.\nVakar {adrese} palika bez STOP - sūti: VAKAR un beigu laiku, piem. VAKAR 17:00', 'Сегодня начало работы не отмечено.\nВчера {adrese} остался без STOP - отправь: VAKAR и время, напр. VAKAR 17:00', 'adrese'],
  ['stat_darba', '? — ir darbā', '{adrese}\nDarbā kopš {sak}\nBeigās sūti STOP', '{adrese}\nНа работе с {sak}\nВ конце отправь STOP', 'adrese, sak'],
  ['stat_beidza', '? — šodien jau beidza', 'Šodien: {adrese}\n{sak}-{beidz}\nŠobrīd neesi darbā.', 'Сегодня: {adrese}\n{sak}-{beidz}\nСейчас не на работе.', 'adrese, sak, beidz'],
  ['stat_nav', '? — šodien nav atzīmējies', 'Šodien neesi atzīmējies.\nSūti: START kods', 'Сегодня не отмечался.\nОтправь: START код', ''],
  ['stundas', 'STUNDAS — manas stundas', 'Šis mēnesis: {sis_h} h, {sis_d} dienas\nBez STOP: {bez_stop}\nIepriekšējais: {iepr_h} h, {iepr_d} dienas', 'Этот месяц: {sis_h} ч, {sis_d} дн.\nБез STOP: {bez_stop}\nПрошлый: {iepr_h} ч, {iepr_d} дн.', 'sis_h, sis_d, bez_stop, iepr_h, iepr_d'],
  ['labot_ok', 'VAKAR — labojums pieņemts', '{adrese} ({datums}) {laiks}\nPieņemts, gaida vadītāja apstiprinājumu.', '{adrese} ({datums}) {laiks}\nПринято, ждёт подтверждения руководителя.', 'adrese, datums, laiks'],
  ['labot_err', 'VAKAR — laiks nav saprotams', 'Laiks nav saprotams. Piem.: VAKAR 8-17', 'Непонятное время. Напр.: VAKAR 8-17', ''],
  ['slims_ok', 'SLIMS — pieņemts', 'Slimības ziņa nodota vadītājam. Veseļojies!', 'Сообщение о болезни передано руководителю. Выздоравливай!', ''],
  ['atv_ok', 'ATV — pieņemts', 'Atvaļinājuma pieteikums nodots vadītājam.', 'Заявка на отпуск передана руководителю.', ''],
  ['datums_err', 'SLIMS / ATV — datums nav saprotams', 'Neizprotams datums. Piem.: ATV 12.12-20.12', 'Непонятная дата. Напр.: ATV 12.12-20.12', ''],
  ['ja_ok', 'JA — aizvietošana apstiprināta', 'Paldies! Apstiprināts: {datums}', 'Спасибо! Подтверждено: {datums}', 'datums'],
  ['ne_ok', 'NE — nevar aizvietot', 'Sapratu - vadītājs informēts, ka nevari {datums}', 'Понял - руководитель знает, что ты не можешь {datums}', 'datums'],
  ['ja_nav', 'JA / NE — nav plāna', 'Nav aktīva aizvietošanas plāna, uz ko atbildēt.', 'Нет активного плана замены, на который можно ответить.', ''],
  ['boj_ok', 'BOJ — bojājums pieņemts', '{adrese}\nPaldies! Ziņojums par bojājumu nodots vadītājam.', '{adrese}\nСпасибо! Сообщение о повреждении передано руководителю.', 'adrese'],
  ['boj_kods_nav', 'BOJ — kods nav atrasts', 'Kods {kods} nav atrasts.\nPiem.: BOJ 104 nedeg lampa 2. stāvā', 'Код {kods} не найден.\nНапр.: BOJ 104 не горит лампа на 2 этаже', 'kods'],
  ['boj_bez', 'BOJ — bez koda', 'Norādi objekta kodu, piem.:\nBOJ 104 nedeg lampa 2. stāvā', 'Укажи код объекта, напр.:\nBOJ 104 не горит лампа на 2 этаже', ''],
  ['nesapratu', 'Nesaprasta ziņa', 'Nesapratu.\nSTART kods - sākot darbu\nSTOP - beidzot\n? - statuss\nSTUNDAS - manas stundas\nVadītājs: {vaditajs_tel}', 'Не понял.\nSTART код - начало работы\nSTOP - конец\n? - статус\nSTUNDAS - мои часы\nРуководитель: {vaditajs_tel}', 'vaditajs_tel'],
  ['rem_start', 'Atgādinājums rītā (07:30) un vadītāja poga', '{adrese}\nNeesi atzīmējies.\nSūti: START {kods}', '{adrese}\nТы не отметился.\nОтправь: START {kods}', 'adrese, kods'],
  ['rem_vakars', 'Atgādinājums vakarā (20:00)', '{adrese}\nVēl darbā? Ja beidzi, sūti STOP', '{adrese}\nЕщё на работе? Если закончил, отправь STOP', 'adrese'],
  ['rem_stop', 'Atgādinājums pēc parastā beigu laika', 'Neaizmirsi STOP? Ja jau beidzi, sūti STOP vai STOP 15:30.', 'Не забыл STOP? Если закончил, отправь STOP или STOP 15:30.', ''],
  ['nereg', 'Nezināms numurs', 'Numurs nav reģistrēts SH Darba laikā.\nZvani darbu vadītājam.', 'Номер не зарегистрирован в SH.\nПозвони руководителю.', ''],
  ['off', 'Funkcija izslēgta', 'Šī SMS funkcija nav ieslēgta. Jautā vadītājam.', 'Эта SMS-функция не включена. Спроси руководителя.', '']];
const TPLM = Object.fromEntries(TPL.map(x => [x[0], x]));
export function tplRender(src, v) {
  const has = (k) => Object.prototype.hasOwnProperty.call(v, k), val = (k) => String(v[k] == null ? '' : v[k]);
  return String(src || '').split('\n').filter(l => { const K = [...l.matchAll(/\{(\w+)\}/g)].map(m => m[1]).filter(has); return !K.length || K.some(k => val(k) !== ''); })
    .map(l => l.replace(/\{(\w+)\}/g, (m, k) => has(k) ? val(k) : m).replace(/[ \t]+$/gm, '')).join('\n').trim();
}
const mkT = (lang, over) => (k, v) => { const d = TPLM[k], o = (over || {})[k] || {}; return tplRender(lang === 'ru' ? (o.ru || d[3]) : (o.lv || d[2]), v || {}); };
/* Komandu vārdi: [komanda, nosaukums, iebūvētie (1. = kanoniskais)]. Papildu vārdi — kv dl:cmds { komanda: [vārdi] } */
export const CMDS = [['sak', 'START — sākt darbu', ['START', 'SAKU', 'SAKT', 'SAKUMS', 'S', 'СТАРТ', 'НАЧИНАЮ']], ['beidz', 'STOP — beigt darbu', ['STOP', 'BEIDZU', 'BEIDZ', 'BEIGAS', 'BEIGT', 'B', 'СТОП', 'КОНЕЦ']],
  ['stat', '? — statuss', ['?', 'STATUSS', 'STATUS', 'INFO', 'СТАТУС', 'ИНФО']], ['stundas', 'STUNDAS — manas stundas', ['STUNDAS', 'STUNDA', 'H', 'ЧАСЫ', 'ЧАС']], ['labot', 'VAKAR — labot vakardienu', ['VAKAR', 'ВЧЕРА']],
  ['slims', 'SLIMS — slimības ziņa', ['SLIMS', 'SLIMA', 'SLIMI', 'БОЛЕН', 'БОЛЬНА']], ['atv', 'ATV — atvaļinājums', ['ATV', 'ATVALINAJUMS', 'ОТПУСК']],
  ['ja', 'JA — piekrīt aizvietošanai', ['JA', 'DA', 'YES', 'OK', 'LABI', 'ДА']], ['ne', 'NE — nevar aizvietot', ['NE', 'NET', 'NEE', 'NO', 'NEVARU', 'НЕТ']], ['boj', 'BOJ — ziņot par bojājumu', ['BOJ', 'BOJAJUMS', 'БОЙ']]];
export const cmdKey = (w) => String(w || '').trim().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const BUILTIN = new Set(CMDS.flatMap(c => c[2].map(cmdKey)));
function applyAlias(text, al) {   // pirmais vārds = papildu vārds → kanoniskais komandas vārds
  const m = /^\s*(\S+)/.exec(String(text || '')); if (!m || !al) return text; const w = cmdKey(m[1]);
  for (const [k, , b] of CMDS) if ((al[k] || []).some(x => cmdKey(x) === w)) return b[0] + String(text).slice(m[0].length);
  return text;
}
export async function smsTxtGet(db) {
  const o = (await kv(db, 'dl:tpl')) || {}, al = (await kv(db, 'dl:cmds')) || {};
  return { tpl: TPL.map(([k, label, lv, ru, vars]) => ({ k, label, lv, ru, vars: vars ? vars.split(', ') : [], olv: (o[k] || {}).lv || '', oru: (o[k] || {}).ru || '' })),
    cmds: CMDS.map(([k, label, b]) => ({ k, label, builtin: b, extra: al[k] || [] })) };
}
export async function smsTxtSave(db, b) {
  const o = {}, al = {}, seen = {};
  for (const [k, x] of Object.entries((b && b.tpl) || {})) { if (!TPLM[k]) continue; const z = {};
    for (const L of ['lv', 'ru']) { const t = String((x || {})[L] || '').replace(/\r/g, '').trim(); if (t.length > 320) throw new Error('«' + TPLM[k][1] + '»: teksts par garu (līdz 320 zīmēm)');
      const okV = (TPLM[k][4] || '').split(', '); for (const m of t.matchAll(/\{(\w+)\}/g)) if (okV.indexOf(m[1]) === -1) throw new Error('«' + TPLM[k][1] + '»: nezināms mainīgais {' + m[1] + '}'); if (t && t !== TPLM[k][L === 'lv' ? 2 : 3]) z[L] = t; }
    if (z.lv || z.ru) o[k] = z; }
  for (const [k, , bi] of CMDS) { const L = [];
    for (const w0 of ((b && b.cmds) || {})[k] || []) { const w = String(w0 || '').trim().toUpperCase(); if (!w) continue; const kk = cmdKey(w);
      if (!/^[\p{L}\p{N}?!.-]{1,20}$/u.test(w) || /^\d+$/.test(w)) throw new Error('«' + w + '»: vienam vārdam jābūt bez atstarpēm (līdz 20 zīmēm, ne tikai cipari)');
      if (BUILTIN.has(kk)) throw new Error('«' + w + '» jau ir iebūvēta komanda');
      if (seen[kk] && seen[kk] !== k) throw new Error('«' + w + '» jau ir citai komandai'); seen[kk] = k; if (L.indexOf(w) === -1) L.push(w); }
    if (L.length) al[k] = L.slice(0, 10); }
  await kvSet(db, 'dl:tpl', o).run(); await kvSet(db, 'dl:cmds', al).run();
  return smsTxtGet(db);
}
/* Gaidošie labojumi / slimība / atvaļinājums no SMS — vadītājs apstiprina Darba laikā */
async function addPending(db, p) { const L = (await kv(db, 'dl:pending')) || []; p.id = uid(); p.laiks = nowStr(); L.push(p); await kvSet(db, 'dl:pending', L.slice(-300)).run(); return p; }
/* Apstrādā vienu SMS → atbildes teksts (vai '' — neatbildēt) */
export async function handleSms(db, phone, text) {
  const ru = isCyr(text) || (!/[A-Za-z]/.test(String(text || '')) && (await kv(db, 'dl:lang:' + phone)) === 'ru');   // valoda — pēc šīs ziņas; bez burtiem («?») — kā iepriekš
  if (isCyr(text)) await kvSet(db, 'dl:lang:' + phone, 'ru').run(); else if (/^[A-Z?]/i.test(String(text || '').trim())) await kvSet(db, 'dl:lang:' + phone, 'lv').run();
  const F = await smsCfg(db);
  if (!F.ru && isCyr(text)) return { reply: '', anorm: '' };
  const T = mkT(ru && F.ru ? 'ru' : 'lv', (await kv(db, 'dl:tpl')) || {}); text = applyAlias(text, (await kv(db, 'dl:cmds')) || {}); const c0 = parseCmd(text);
  if ((c0.cmd === 'stundas' && !F.stundas) || (c0.cmd === 'labot' && !F.labot) || ((c0.cmd === 'slims' || c0.cmd === 'atv') && !F.slims) || ((c0.cmd === 'ja' || c0.cmd === 'ne') && !F.aizv_ja) || (c0.cmd === 'boj' && !F.boj)) c0.off = true;
  const r = c0.off ? { reply: T('off'), anorm: '' } : await handleSms0(db, phone, text, F, T, ru && F.ru);
  if (!F.atbildes && ['sak', 'beidz', 'stat'].indexOf(c0.cmd) !== -1) r.reply = '';
  return r;
}
/** Darbinieks sāka darbu, bet viņam ir atvērta slimības lapa (B/S, sākusies pirms šodienas) → «līdz» = vakardiena; Aizvietošanas melnraksti beidzas vakar */
async function dnlClose(db, vards, d, phone) {
  const r = await db.prepare("SELECT id, tips, no, lidz FROM pers_abs WHERE dzests = 0 AND vkey = ? AND tips IN ('B', 'S') AND no < ? AND (lidz = '' OR lidz >= ?) ORDER BY no DESC").bind(absKey(vards), d, d).first();
  if (!r) return null; const y = addDays(d, -1);
  await db.prepare('UPDATE pers_abs SET lidz = ? WHERE id = ?').bind(y, r.id).run();
  await db.prepare("UPDATE standing SET beigas = ? WHERE avots LIKE ? AND (beigas = '' OR beigas > ?)").bind(y, 'abs:' + r.id + ':%', y).run().catch(() => 0);
  await audit(db, 'SMS ' + (phone || ''), 'Prombūtnes', vards, [['Līdz', r.lidz || '…', y + ' (START — atgriezās darbā)']]).catch(() => 0);
  return { vards, no: r.no, lidz: y };
}
async function mgrOf(db, anorm) {   // objekta vadītājs → { name, phone }
  const o = anorm && await db.prepare('SELECT vaditajs FROM objects WHERE anorm = ?').bind(anorm).first(); if (!o || !o.vaditajs) return null;
  const p = (await all(db, 'SELECT name, phone FROM people WHERE active = 1')).find(x => isMine(o.vaditajs, x.name)); return p ? { name: p.name, phone: p.phone || '' } : { name: o.vaditajs, phone: '' };
}
/* Vai darbinieks drīkst sākt darbu šajā objektā: piesaistīts profilā (dl_worker.anorm / dl_assign, arī apvienotā objekta māja)
 * vai šodien ir Aizvietošanas darbs šajā objektā brigādei, kurā viņš ir. */
async function mayStart(db, W, phone, anorm, d) {
  const my = await myAnorms(db, phone, W);   // tikai apstiprinātās piesaistes (gaida / nestrada — nē)
  if (my.indexOf(anorm) !== -1) return true;
  const inh = await dlInherit(db).catch(() => ({}));
  if (my.some(a => inh[a] && inh[a].anorm === anorm) || (inh[anorm] && my.indexOf(inh[anorm].anorm) !== -1)) return true;
  const nm = (x) => String(x || '').trim().toLowerCase(), v = nm(W.vards);
  const crews = (await all(db, 'SELECT name, persons FROM crew WHERE datums = ?', d).catch(() => [])).filter(c => String(c.persons || '').split(/[,;\n]/).some(p => nm(p) === v)).map(c => c.name);
  if (!crews.length) return false;
  const j = await db.prepare(`SELECT 1 FROM jobs WHERE datums = ? AND anorm = ? AND brigade IN (${crews.map(() => '?').join(',')}) LIMIT 1`).bind(d, anorm, ...crews).first().catch(() => null);
  return !!j;
}
async function handleSms0(db, phone, text, F, T, ru) {
  const W = await workerOf(db, phone), c = parseCmd(text), d = today(), t = hm();
  if (!W || !W.aktivs) return { reply: T('nereg'), anorm: '' };
  const S = sessions(await marksOn(db, d)).filter(s => s.phone === phone), open = S.filter(s => !s.beidz);
  const O = await objs(db), adr = (a) => (O.find(o => o.anorm === a) || {}).adrese || a, am = AM[W.amats] || 'darbinieks';
  if (c.cmd === 'sak') {
    let o = null;
    const up = async (x) => { if (!x || x.aktivs) return x; const h = (await dlInherit(db).catch(() => ({})))[x.anorm]; return h ? O.find(y => y.aktivs && y.anorm === h.anorm) || x : x; };   // apvienotā objekta māja (vecs mājas kods) → apvienotais objekts
    if (c.kods) { o = O.find(x => x.aktivs && String(x.kods).toUpperCase() === c.kods) || await up(O.find(x => String(x.kods).toUpperCase() === c.kods)); if (o && !o.aktivs) o = null; if (!o) return { reply: T('kods_nav', { kods: c.kods }), anorm: '' }; }
    else { o = await up(O.find(x => x.anorm === W.anorm) || (W.anorm ? { anorm: W.anorm } : null)); if (o && !o.aktivs) o = null; if (!o) return { reply: T('start_bez'), anorm: '' }; }
    if (!(await mayStart(db, W, phone, o.anorm, d))) {   // 2026-12-07: kods der tikai darbinieka objektiem (profils) vai šodienas aizvietošanas darbam
      const my = await myAnorms(db, phone, W);
      const mine = O.filter(x => x.aktivs && my.indexOf(x.anorm) !== -1).slice(0, 4).map(x => 'START ' + x.kods + ' - ' + x.adrese);
      return { reply: T('ne_tavs', { kods: c.kods || '', adrese: o.adrese, tavi_kodi: mine.length ? '\n' + mine.join('\n') : '' }), anorm: '' };
    }
    const same = open.find(s => s.anorm === o.anorm);
    if (same) return { reply: T('jau_darba', { adrese: o.adrese, sak: same.sak }), anorm: o.anorm };
    for (const s of open) await addMark(db, { datums: d, vards: W.vards, veids: 'beidz', laiks: t, anorm: s.anorm, amats: s.amats, phone, kas: phone });   // pārgāja uz citu objektu
    const ra = (await assignOf(db, phone, o.anorm)) || await roleAt(db, W, o, sessions(await marksOn(db, d)));   // amats šajā objektā (abi → abi)
    await addMark(db, { datums: d, vards: W.vards, veids: 'sak', laiks: t, anorm: o.anorm, amats: ra, phone, kas: phone });
    const dnl = await dnlClose(db, W.vards, d, phone).catch(e => { console.error('dnl close', e); return null; });   // atgriezās pēc slimības → lapa slēgta līdz vakardienai
    return { reply: T('start_ok', { adrese: o.adrese, amats: up1(AM[ra]), laiks: t, slimiba_lidz: dnl ? dnl.lidz.slice(8) + '.' + dnl.lidz.slice(5, 7) + '.' : '' }), anorm: o.anorm, dnlEnd: dnl ? Object.assign({ anorm: o.anorm }, dnl) : null };
  }
  if (c.cmd === 'beidz') {
    if (!open.length) {
      /* STOP pēc pusnakts: vakardienas vaļējo posmu aizver 24:00 un šodien pieraksta 00:00–STOP (līdz 06:00).
       * Vēlāk (aizmirsts STOP) neko neizdomā — posms paliek «nav beigu» tabelē, vadītājs labo. */
      const y = addDays(d, -1), yo = sessions(await marksOn(db, y)).filter(s => s.phone === phone && !s.beidz);
      if (yo.length && mins(t) < 6 * 60) {
        const s = yo[yo.length - 1];
        await addMark(db, { datums: y, vards: W.vards, veids: 'beidz', laiks: '24:00', anorm: s.anorm, amats: s.amats, phone, kas: phone });
        if (mins(t) > 0) { await addMark(db, { datums: d, vards: W.vards, veids: 'sak', laiks: '00:00', anorm: s.anorm, amats: s.amats, phone, kas: phone });
          await addMark(db, { datums: d, vards: W.vards, veids: 'beidz', laiks: t, anorm: s.anorm, amats: s.amats, phone, kas: phone }); }
        return { reply: T('stop_ok', { adrese: adr(s.anorm), laiks: t, ilgums: dur(1440 - mins(s.sak) + mins(t)) }), anorm: s.anorm };
      }
      if (yo.length) return { reply: T('stop_vakar', { adrese: adr(yo[0].anorm) }), anorm: yo[0].anorm };
      return { reply: T('stop_nav'), anorm: W.anorm };
    }
    const s = open[open.length - 1], tt = c.laiks && mins(c.laiks) <= mins(t) && mins(c.laiks) >= mins(s.sak) ? c.laiks : t;   // «STOP 17:30» — aizmirsa laikā
    await addMark(db, { datums: d, vards: W.vards, veids: 'beidz', laiks: tt, anorm: s.anorm, amats: s.amats, phone, kas: phone, avots: tt !== t ? 'sms-laiks' : 'sms' });
    const m = Math.max(0, mins(tt) - mins(s.sak));
    return { reply: T('stop_ok', { adrese: adr(s.anorm), laiks: tt, ilgums: dur(m) }), anorm: s.anorm };
  }
  if (c.cmd === 'ja' || c.cmd === 'ne') {   // B4: atbilde uz aizvietošanas plāna SMS
    const ask = await kv(db, 'aizv:ask:' + phone);
    if (!ask || !ask.datums || ask.datums < d) return { reply: T('ja_nav'), anorm: '' };
    const ck = 'aizv:conf:' + ask.datums, C = (await kv(db, ck)) || {}, ok = c.cmd === 'ja';
    C[phone] = { vards: W.vards, brig: ask.brig || '', ok, laiks: nowStr() }; await kvSet(db, ck, C).run();
    const dd = ask.datums.slice(8) + '.' + ask.datums.slice(5, 7) + '.';
    return ok ? { reply: T('ja_ok', { datums: dd }), anorm: '' } : { reply: T('ne_ok', { datums: dd }), anorm: '', nevar: { vards: W.vards, datums: ask.datums, vaditaji: ask.vaditaji || [], brig: ask.brig || '' } };
  }
  if (c.cmd === 'stundas') {
    const m0 = d.slice(0, 8) + '01', p0 = addDays(m0, -1).slice(0, 8) + '01', p1 = addDays(m0, -1);
    const a = (await workerHours(db, m0, d))[phone] || { min: 0, dienas: 0 }, b = (await workerHours(db, p0, p1))[phone] || { min: 0, dienas: 0 };
    const h = (x) => String(Math.round(x.min / 6) / 10).replace('.', ',');
    return { reply: T('stundas', { sis_h: h(a), sis_d: a.dienas, bez_stop: a.navBeigu || '', iepr_h: h(b), iepr_d: b.dienas }), anorm: W.anorm };
  }
  if (c.cmd === 'labot') {
    const y = addDays(d, -1); if ((c.sak === '' && c.sak !== undefined) || !c.beidz) return { reply: T('labot_err'), anorm: W.anorm };
    const yo = sessions(await marksOn(db, y)).filter(s => s.phone === phone && !s.beidz), an = yo.length ? yo[yo.length - 1].anorm : W.anorm;
    const am = yo.length ? yo[yo.length - 1].amats : ((await assignOf(db, phone, an)) || W.amats);
    const p = await addPending(db, { tips: 'labot', phone, vards: W.vards, datums: y, anorm: an, amats: am, sak: c.sak || (yo.length ? '' : ''), beidz: c.beidz, aizvert: !c.sak && yo.length ? yo[yo.length - 1].id : '' });
    return { reply: T('labot_ok', { adrese: adr(an), datums: y.slice(8) + '.' + y.slice(5, 7) + '.', laiks: (c.sak ? c.sak + '-' : (ru ? 'до ' : 'līdz ')) + c.beidz }), anorm: an, pending: p };
  }
  if (c.cmd === 'slims' || c.cmd === 'atv') {
    const no = c.no ? dmD(c.no, d) : d, lidz = c.lidz ? dmD(c.lidz, d) : (c.cmd === 'slims' ? '' : '');
    if ((c.no && !no) || (c.lidz && !lidz) || (c.cmd === 'atv' && (!no || !lidz || lidz < no))) return { reply: T('datums_err'), anorm: W.anorm };
    const p = await addPending(db, { tips: c.cmd, phone, vards: W.vards, anorm: W.anorm, no, lidz });
    return { reply: T(c.cmd === 'slims' ? 'slims_ok' : 'atv_ok'), anorm: W.anorm, pending: p };
  }
  if (c.cmd === 'boj') {   // I4: «BOJ <kods> <teksts>» → Mājas lietas pieteikums (hook izveido ar env)
    const o = c.kods ? O.find(x => String(x.kods).toUpperCase() === c.kods) : O.find(x => x.anorm === W.anorm) || (open[0] && O.find(x => x.anorm === open[0].anorm));
    if (!o) return { reply: c.kods ? T('boj_kods_nav', { kods: c.kods }) : T('boj_bez'), anorm: '' };
    return { reply: T('boj_ok', { adrese: o.adrese }), anorm: o.anorm, boj: { anorm: o.anorm, teksts: c.teksts, vards: W.vards } };
  }
  if (c.cmd === 'stat') {
    if (open.length) return { reply: T('stat_darba', { adrese: adr(open[0].anorm), sak: open[0].sak }), anorm: open[0].anorm };
    if (S.length) { const l = S[S.length - 1]; return { reply: T('stat_beidza', { adrese: adr(l.anorm), sak: l.sak, beidz: l.beidz }), anorm: l.anorm }; }
    return { reply: T('stat_nav'), anorm: W.anorm };
  }
  const mg = F && F.vaditajs ? await mgrOf(db, W.anorm).catch(() => null) : null;
  return { reply: T('nesapratu', { vaditajs_tel: mg && mg.phone ? mg.phone : '' }), anorm: W.anorm };
}
async function hmacHex(key, data) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
/* Webhook no SMS vārtejas: POST /dl/sms?key=… */
export async function hook(request, env, X, url) {
  if (request.method !== 'POST') return new Response('SH darba laiks', { status: 200 });
  if (!env.DL_HOOK_KEY || url.searchParams.get('key') !== env.DL_HOOK_KEY) return new Response('forbidden', { status: 403 });
  const raw = await request.text();
  if (env.DL_SIGN_KEY) {
    const ts = request.headers.get('X-Timestamp') || '', sig = (request.headers.get('X-Signature') || '').toLowerCase();
    if (!ts || Math.abs(Date.now() / 1000 - +ts) > 300 || sig !== await hmacHex(env.DL_SIGN_KEY, raw + ts)) return new Response('bad signature', { status: 401 });
  }
  let b = {}; try { b = JSON.parse(raw); } catch (e) { return new Response('bad json', { status: 400 }); }
  const db = env.DB;
  const evOut = { 'sms:sent': 'nosūtīts', 'sms:delivered': 'piegādāts', 'sms:failed': 'kļūda: telefons nenosūtīja' };
  if (evOut[b.event]) {   // izejošās SMS liktenis no telefona
    const p = b.payload || {}, mid = String(p.messageId || ''), ph = normPhone(p.phoneNumber || '');
    let st = evOut[b.event]; if (b.event === 'sms:failed' && p.reason) st += ' (' + String(p.reason).slice(0, 80) + ')';
    if (mid) await db.prepare("UPDATE dl_sms SET statuss = ? WHERE msg_id = ? AND virziens = 'izej'" + (ph ? ' AND phone = ?' : '') + (b.event === 'sms:sent' ? " AND statuss = 'rindā'" : '')).bind(...[st, mid].concat(ph ? [ph] : [])).run();
    return out({ ok: true }); }
  if (X && X.bg && env.SMS_USER && env.SMS_PASS && (await kv(db, 'dl:hookEv')) !== '2') {   // vienreiz piereģistrē izejošo SMS statusu webhookus
    await kvSet(db, 'dl:hookEv', '2').run();
    const u = new URL(request.url), i = u.pathname.indexOf('/dl'), base = u.origin + (i > 0 ? u.pathname.slice(0, i) : '');
    X.bg((async () => { for (const ev of Object.keys(evOut)) { const r = await fetch(SMS_API + '/webhooks', { method: 'POST', headers: { Authorization: gwAuth(env), 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: base + '/dl/sms?key=' + encodeURIComponent(env.DL_HOOK_KEY), event: ev }) }); console.log('dl hook', ev, r.status); } })().catch(e => console.error('dl hookEv', e))); }
  if (b.event === 'system:ping') { await kvSet(db, 'dl:ping', { laiks: nowStr(), health: (b.payload && b.payload.health) || {} }).run(); return out({ ok: true }); }
  if (b.event !== 'sms:received') return out({ ok: true, skip: b.event || '' });
  const p = b.payload || {}, phone = normPhone(p.sender || p.phoneNumber), text = String(p.message || '').slice(0, 300), msgId = String(p.messageId || b.id || '');
  if (msgId && await db.prepare("SELECT 1 FROM dl_sms WHERE msg_id = ? AND virziens = 'ien'").bind(msgId).first()) return out({ ok: true, dup: true });   // vārteja sūta atkārtoti
  await kvSet(db, 'dl:ping', { laiks: nowStr(), sms: true }).run();
  if (!phone) { await logSms(db, 'ien', String(p.sender || ''), '', text, 'nederīgs numurs', msgId); return out({ ok: true }); }
  const lid = await logSms(db, 'ien', phone, '', text, 'apstrādā', msgId);   // ieraksta PIRMS apstrādes — atkārtota piegāde = dublikāts
  const r = await handleSms(db, phone, text), known = !!(await workerOf(db, phone));
  await db.prepare('UPDATE dl_sms SET anorm = ?, statuss = ? WHERE id = ?').bind(r.anorm || '', known ? 'ok' : 'nezināms numurs', lid).run();
  if (!known) { const k = 'dl:unk:' + phone; if ((await kv(db, k)) === today()) r.reply = ''; else await kvSet(db, k, today()).run(); }   // nezināmam — atbilde reizi dienā
  if (r.reply) { const job = sendSms(env, [phone], r.reply, r.anorm); if (X && X.bg) X.bg(job); else await job; }
  if (r.nevar) { const n = r.nevar, job = (async () => notify(env, [...new Set((n.vaditaji || []).concat(await managers(env, 'aizv')))], { title: 'Aizvietošana: ' + n.vards + ' nevar ' + n.datums.slice(8) + '.' + n.datums.slice(5, 7) + '.', body: (n.brig ? n.brig + ' · ' : '') + 'atbildēja NĒ uz plāna SMS', url: '/sh/#aizv' }))().catch(e => console.error('aizv ne push', e));
    if (X && X.bg) X.bg(job); else await job; }
  if (r.dnlEnd) { const x = r.dnlEnd, mg = await mgrOf(db, x.anorm).catch(() => null), dd = (v) => v.slice(8) + '.' + v.slice(5, 7) + '.';
    const job = (async () => notify(env, [...new Set((mg ? [mg.name] : []).concat(await managers(env, 'dl')))], { title: 'Atgriezās darbā: ' + x.vards, body: 'Slimības lapa ' + dd(x.no) + '–' + dd(x.lidz) + ' slēgta (sūtīja START)', url: '/sh/#dl' }))().catch(e => console.error('dnl push', e));
    if (X && X.bg) X.bg(job); else await job; }
  if (r.boj) { const job = mlreq.create(env, { anorm: r.boj.anorm, avots: 'darbinieks', kategorija: 'Bojājums', teksts: r.boj.teksts, kas: r.boj.vards + ' (SMS)', app: 'dl' }, X && X.bg ? (p) => X.bg(p) : null).catch(e => console.error('boj sms', e));
    if (X && X.bg) X.bg(job); else await job; }
  if (r.pending) { const p = r.pending, mg = await mgrOf(db, p.anorm).catch(() => null);
    const txt = p.tips === 'labot' ? p.vards + ': ' + (p.sak ? p.sak + '–' : 'beidza ') + p.beidz + ' (' + p.datums.slice(8) + '.' + p.datums.slice(5, 7) + '.)' : p.tips === 'slims' ? p.vards + ' slimo' + (p.lidz ? ' līdz ' + p.lidz.slice(8) + '.' + p.lidz.slice(5, 7) + '.' : '') : p.vards + ' atvaļinājums ' + p.no.slice(8) + '.' + p.no.slice(5, 7) + '.–' + p.lidz.slice(8) + '.' + p.lidz.slice(5, 7) + '.';
    const job = (async () => notify(env, [...new Set((mg ? [mg.name] : []).concat(await managers(env, 'dl')))], { title: p.tips === 'labot' ? 'Darba laiks: labojums jāapstiprina' : p.tips === 'slims' ? 'Darbinieks slimo' : 'Atvaļinājuma pieteikums', body: txt, url: '/sh/#dl' }))().catch(e => console.error('dl push', e));
    if (X && X.bg) X.bg(job); else await job; }
  return out({ ok: true });
}

/* ---------- atgādinājumi (no 5 min trigera) ---------- */
/* Rīta atgādinājums: katram darbiniekam VIENA SMS. Viens objekts — veidne «rem_start» (vienādiem tekstiem kopā);
   vairāki objekti — «Neesi atzīmējies:\n{adrese1}: START k1\n{adrese2}: START k2». per = { phone: [objekts, …] } */
export async function sendRem(env, db, per) {
  const T = mkT('lv', await kv(db, 'dl:tpl')), one = {}; let n = 0;
  for (const [p, L] of Object.entries(per)) { if (L.length === 1) (one[L[0].anorm] = one[L[0].anorm] || { o: L[0], to: [] }).to.push(p);
    else n += await sendSms(env, [p], 'Neesi atzīmējies:\n' + L.map(o => o.adrese + ': START ' + o.kods).join('\n'), L[0].anorm); }
  for (const x of Object.values(one)) n += await sendSms(env, x.to, T('rem_start', { adrese: x.o.adrese, kods: x.o.kods }), x.o.anorm);
  return n;
}
export async function reminders(env, force) {
  const db = env.DB, d = today(), t = hm(), C = await cfgOf(db);
  const F = await smsCfg(db), BR = F.brivdienas || C.brivdienas;
  if (!C.atgadinat || (dow(d) > 5 && !BR) || (!force && !BR && lvHolidays(+d.slice(0, 4)).has(d))) return { rits: 0, vakars: 0 };   // brīvdienās/svētkos — tikai ja iestatījumos «brivdienas»
  let a = 0, b = 0;
  const due = async (k) => (await kv(db, k)) !== d, done = (k) => kvSet(db, k, d).run();   // atzīme PĒC sūtīšanas
  if (F.rits && (force ? force === 'rits' : (mins(t) >= mins(C.rits) && mins(t) < mins(C.rits) + 120)) && await due('dl:remRits')) {
    const O = (await objs(db)).filter(o => o.aktivs), S = sessions(await marksOn(db, d)), W = await allAssign(db), per = {};
    for (const o of O) { const sent = new Set();   // «abi» darbiniekam vienā objektā tikai vienreiz
      for (const am of ['uzk', 'set']) {
      if (!(am === 'uzk' ? o.vajag_uzk : o.vajag_set) || roleState(S, o.anorm, am).statuss !== 'nav') continue;
      const to = [...new Set(W.filter(w => w.anorm === o.anorm && fits(w.amats, am) && !sent.has(w.phone) && !S.some(s => s.phone === w.phone && s.anorm === o.anorm)).map(w => w.phone))];
      to.forEach(p => { sent.add(p); (per[p] = per[p] || []).push(o); });
    } }
    a += await sendRem(env, db, per);
    await done('dl:remRits');
  }
  if (F.vakars && (force ? force === 'vakars' : (mins(t) >= mins(C.vakars) && mins(t) < mins(C.vakars) + 120)) && await due('dl:remVak')) {
    const O = await objs(db), open = sessions(await marksOn(db, d)).filter(s => !s.beidz && s.phone);
    for (const s of open) { const o = O.find(x => x.anorm === s.anorm) || { adrese: s.anorm };
      b += await sendSms(env, [s.phone], mkT('lv', await kv(db, 'dl:tpl'))('rem_vakars', { adrese: o.adrese }), s.anorm); }
    await done('dl:remVak');
  }
  return { rits: a, vakars: b };
}
/* ---------- gudrais STOP atgādinājums ---------- */
/* Mediāna (minūtēs) no pēdējo ≤20 pabeigto dienu beigu laikiem; <5 dienu — null. days = [{datums, min}] */
export function medianEnd(days) {
  const v = days.slice().sort((a, b) => a.datums < b.datums ? -1 : 1).slice(-20).map(x => x.min).sort((a, b) => a - b);
  if (v.length < 5) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}
/* Vai šim darbiniekam tagad sūtīt atgādinājumu (tīra funkcija — testējama): n = pašreizējais laiks minūtēs, med = mediāna, open = šodien ir vaļējs posms, closedToday = šodien jau bija STOP */
export function stopDue({ n, med, open, closedToday, away, sak }) {
  if (med == null || !open || closedToday || away) return false; if (n < 6 * 60 || n >= 22 * 60) return false; return n >= Math.max(med, sak == null ? 0 : sak) + 60;   // sak = vaļējā posma sākums (min): jauns posms pēc STOP — slieksnis no tā sākuma
}
export async function stopReminders(env, dry) {
  const db = env.DB, d = today(), C = await cfgOf(db), res = [];
  if (C.stopRem === false || dow(d) > 5 || lvHolidays(+d.slice(0, 4)).has(d)) return res;
  const n = mins(hm()); if (n < 6 * 60 || n >= 22 * 60) return res;
  const O = await objs(db), sent = (await kv(db, 'dl:stopRemSent')) || {}, S = sent.d === d ? sent : { d, p: [] };
  const today_ = sessions(await marksOn(db, d)).filter(s => s.phone); if (!today_.some(s => !s.beidz)) return res;
  const hist = await marksOn(db, addDays(d, -60), addDays(d, -1)), byP = {};
  for (const s of sessions(hist)) { if (!s.phone) continue; const x = (byP[s.phone] = byP[s.phone] || {}); (x[s.datums] = x[s.datums] || []).push(s); }
  const AB = await absMap(db, d, d).catch(() => ({})), remVak = (await kv(db, 'dl:remVak')) === d;
  for (const phone of [...new Set(today_.filter(s => !s.beidz).map(s => s.phone))]) {
    if (S.p.includes(phone) || remVak) continue;
    const W = await workerOf(db, phone); if (!W || !W.aktivs) continue;
    const days = []; for (const [dd, ss] of Object.entries(byP[phone] || {})) { if (ss.some(x => !x.beidz)) continue; const e = Math.max(...ss.map(x => mins(x.beidz)).filter(v => v != null && v < 1440)); if (isFinite(e)) days.push({ datums: dd, min: e }); }
    const mine = today_.filter(s => s.phone === phone), med = medianEnd(days);
    const away = !!(AB[absKey(W.vards)] || {})[d];
    if (!stopDue({ n, med, open: mine.some(s => !s.beidz), closedToday: false, away, sak: Math.max(...mine.filter(s => !s.beidz).map(s => mins(s.sak) || 0)) })) continue;
    const ru = (await kv(db, 'dl:lang:' + phone)) === 'ru';
    const txt = mkT(ru ? 'ru' : 'lv', await kv(db, 'dl:tpl'))('rem_stop', {});
    const open = mine.find(s => !s.beidz);
    res.push({ phone, med, txt });
    if (dry) continue;
    await sendSms(env, [phone], txt, open.anorm); S.p.push(phone); await kvSet(db, 'dl:stopRemSent', S).run();
  }
  return res;
}
export async function cron(env) { if (env.SMS_USER) { await reminders(env); await stopReminders(env).catch(e => console.error('stopRem', e)); } }

/* ---------- API portālam un lietotnei ---------- */
const hidePh = (p) => p ? p.slice(0, 5) + '•••' + p.slice(-2) : '';
async function boot(db, d, role) {
  const O = (await objs(db)).filter(o => o.aktivs), S = sessions(await marksOn(db, d)), A = await asgMap(db), st = O.map(o => objState(o, S, A));
  const AS = await allAssign(db);   // katram piesaistītajam darbiniekam savs aplītis
  const AB = await absMap(db, d, d).catch(() => ({})), Wn = {}; (await all(db, 'SELECT phone, vards FROM dl_worker')).forEach(w => Wn[w.phone] = w.vards);
  const abOf = (p) => (AB[absKey(Wn[p] || p)] || {})[d] || '';
  st.forEach(r => ['uzk', 'set'].forEach(k => { if (r[k].statuss === 'nevajag') return;
    const mine = S.filter(s => s.anorm === r.anorm && fits(s.amats, k));
    const ph = [...new Set(AS.filter(w => w.anorm === r.anorm && fits(w.amats, k)).map(w => w.phone).concat(mine.map(s => s.phone || s.vards)))];
    r[k].ppl = ph.map(p => { const x = mine.filter(s => (s.phone || s.vards) === p); return !x.length ? (abOf(p) ? 'promb' : 'nav') : x.some(s => !s.beidz) ? 'darba' : 'beidza'; });
    if (role >= 2) r[k].pn = ph.map(p => Wn[p] || (/^\+?\d+$/.test(p) ? '' : p));   // vārdi (paralēli ppl) — jaunajam sarakstam «J. Ozols · nav atnācis»
    if (r[k].statuss === 'nav' && r[k].ppl.length && r[k].ppl.every(x => x === 'promb')) r[k].promb = true; }));
  /* Pa cilvēkam (lietotnes saraksts): katrs piesaistītais + katrs šodien atzīmējies; statuss pēc tālruņa, ne lomas.
     s: darba | beidza | nav | slims | atv | cits; sms=1 — «SLIMS» vēl gaida apstiprinājumu. Vārdus/tālruņus viesim nedod. */
  const PEND = ((await kv(db, 'dl:pending')) || []).filter(q => q.tips === 'slims' && (!q.no || q.no <= d) && (!q.lidz || q.lidz >= d));
  st.forEach(r => { const mine = S.filter(s => s.anorm === r.anorm), isPh = (p) => /^\+?\d+$/.test(p);
    const keys = [...new Set(AS.filter(w => w.anorm === r.anorm).map(w => w.phone).concat(mine.map(s => s.phone || s.vards)))];
    r.ppl = keys.map(p => { const x = mine.filter(s => (s.phone || s.vards) === p), as = AS.find(w => w.anorm === r.anorm && w.phone === p);
      const ab = x.length ? '' : abOf(p), pend = !x.length && !ab && PEND.some(q => q.phone === p), open = x.filter(z => !z.beidz);
      const o = { amats: as ? as.amats : (x[0] && x[0].amats) || '', s: x.length ? (open.length ? 'darba' : 'beidza') : ab ? (ab === 'A' ? 'atv' : ab === 'B' || ab === 'S' ? 'slims' : 'cits') : pend ? 'slims' : 'nav',
        sak: x.length ? (open.length ? open[0].sak : x[0].sak) : '', beidz: x.length && !open.length ? x[x.length - 1].beidz : '', min: x.reduce((n, z) => n + (+z.min || 0), 0) };
      if (pend) o.sms = 1;
      if (role >= 2) { o.v = Wn[p] || (isPh(p) ? '' : p); o.phone = isPh(p) ? p : ''; }
      return o; }); });
  /* Šodien prombūtnē (piesaistītie aktīvie darbinieki): slimības lapa, atvaļinājums u.c. — ar ierakstu, lai var slēgt */
  const AL = await absList(db, d, d), asPh = new Set(AS.map(w => w.phone));
  const promb = role >= 2 ? (await all(db, 'SELECT phone, vards FROM dl_worker WHERE aktivs = 1')).filter(w => asPh.has(w.phone) && abOf(w.phone)).map(w => { const k = abOf(w.phone), rec = AL.find(x => x.vkey === absKey(w.vards));
    return { vards: w.vards, phone: w.phone, kods: k, nos: k === 'A' ? 'Atvaļinājums' : ABS_T[k] || k, id: rec && (k !== 'A' || rec.tips === 'A') ? rec.id : '', no: rec ? rec.no : '', lidz: rec ? rec.lidz : '',
      objekti: [...new Set(AS.filter(a => a.phone === w.phone).map(a => (O.find(o => o.anorm === a.anorm) || {}).adrese).filter(Boolean))].slice(0, 3) }; }) : [];
  const ping = await kv(db, 'dl:ping'), W = await all(db, 'SELECT phone, vards, amats, anorm FROM dl_worker WHERE aktivs = 1');
  const last = await all(db, "SELECT laiks, virziens, phone, anorm, teksts, statuss FROM dl_sms WHERE laiks >= ? ORDER BY laiks DESC LIMIT 12", d);
  const sum = { objekti: O.length, kartiba: st.filter(x => !x.trukst && !x.bez).length, trukst: st.filter(x => x.trukst).length, bez: st.filter(x => x.bez && !x.trukst).length, darba: S.filter(s => !s.beidz).length, darbinieki: W.length };
  const cnt = await db.prepare("SELECT SUM(CASE WHEN virziens = 'ien' THEN 1 ELSE 0 END) ien, SUM(CASE WHEN virziens = 'izej' THEN 1 ELSE 0 END) izej FROM dl_sms WHERE laiks >= ?").bind(d).first();
  return { datums: d, objekti: st, kopsavilkums: sum, promb, pedejas: last.map(x => smsRow(x, O, W, role)), varteja: { iestatita: false, ping: ping ? ping.laiks : '', ien: (cnt && cnt.ien) || 0, izej: (cnt && cnt.izej) || 0 } };
}
function smsRow(x, O, W, role) {
  const o = O.find(z => z.anorm === x.anorm), w = W.find(z => z.phone === x.phone);
  return { laiks: x.laiks, virziens: x.virziens, adrese: o ? o.adrese : '', amats: w ? w.amats : '', vards: role >= 2 && w ? w.vards : '', phone: role >= 2 ? x.phone : hidePh(x.phone), teksts: x.teksts, statuss: x.statuss };
}
function monday(d) { return addDays(d, 1 - dow(d)); }
async function objekts(db, anorm, d, role) {
  const o = (await objs(db)).find(x => x.anorm === anorm); if (!o) throw new Error('Objekts nav atrasts');
  const m0 = monday(d), m6 = addDays(m0, 6), S = sessions(await marksOn(db, m0, m6)), day = S.filter(s => s.datums === d), AG = (await asgMap(db))[anorm] || {};
  const week = [0, 1, 2, 3, 4, 5, 6].map(i => { const dd = addDays(m0, i), x = S.filter(s => s.datums === dd), fut = dd > today();
    const f = (am, need) => !need ? 'nevajag' : fut ? '' : x.some(s => s.anorm === anorm && (s.amats === am || s.amats === 'abi')) ? 'ok' : (i >= 5 || !AG[am] ? 'brivs' : 'nav');   // bez piesaistīta darbinieka — nav «nebija»
    return { datums: dd, uzk: f('uzk', o.vajag_uzk), set: f('set', o.vajag_set) }; });
  const mStart = d.slice(0, 8) + '01', MS = sessions(await marksOn(db, mStart, d)).filter(s => s.anorm === anorm);
  const W = await workersAt(db, anorm, true), Oall = await objs(db), Wall = await all(db, 'SELECT phone, vards, amats FROM dl_worker');
  const sms = await all(db, 'SELECT laiks, virziens, phone, anorm, teksts, statuss FROM dl_sms WHERE anorm = ? AND laiks >= ? ORDER BY laiks DESC LIMIT 30', anorm, d);
  const ABd = await absMap(db, d, d).catch(() => ({}));
  const roleP = (k) => { if (!(k === 'uzk' ? o.vajag_uzk : o.vajag_set)) return [];   // katrs lomas darbinieks atsevišķi
    const mine = day.filter(s => s.anorm === anorm && fits(s.amats, k));
    const keys = [...new Set(W.filter(w => w.aktivs && fits(w.amats, k)).map(w => w.phone).concat(mine.map(s => s.phone || s.vards)))];
    return keys.map(p => { const w = W.find(x => x.phone === p), x = mine.filter(s => (s.phone || s.vards) === p);
      const ab = !x.length && w ? (ABd[absKey(w.vards)] || {})[d] || '' : '';
      return { vards: role >= 2 ? ((w && w.vards) || (x[0] && x[0].vards) || '') : '', phone: role >= 2 && w ? w.phone : '', statuss: !x.length ? (ab ? 'promb' : 'nav') : x.some(s => !s.beidz) ? 'darba' : 'beidza', promb: ab ? (ab === 'A' ? 'atvaļinājumā' : ab === 'B' || ab === 'S' ? 'slimo' : 'prombūtnē') : '', posmi: x.map(s => ({ sak: s.sak, beidz: s.beidz, min: s.min })) }; }); };
  const norma = await normaOf(db, anorm, d).catch(() => null);
  return { norma, objekts: objState(o, day, await asgMap(db)), datums: d, ppl: { uzk: roleP('uzk'), set: roleP('set') }, posmi: day.filter(s => s.anorm === anorm).map(s => ({ amats: s.amats, vards: role >= 2 ? s.vards : '', sak: s.sak, beidz: s.beidz, min: s.min, ids: role >= 3 ? s.ids : [] })),
    nedela: week, menesis: { uzk: MS.filter(s => s.amats === 'uzk').reduce((n, s) => n + s.min, 0), set: MS.filter(s => s.amats === 'set').reduce((n, s) => n + s.min, 0), abi: MS.filter(s => s.amats === 'abi').reduce((n, s) => n + s.min, 0) },
    darbinieki: W.map(w => ({ vards: role >= 2 ? w.vards : '', amats: w.amats, phone: role >= 2 ? w.phone : hidePh(w.phone), aktivs: !!w.aktivs })), sms: sms.map(x => smsRow(x, Oall, Wall, role)) };
}
async function tabele(db, no, lidz, role) {
  if (!isD(no) || !isD(lidz) || lidz < no) throw new Error('Nepareizs periods'); if (addDays(no, 92) < lidz) throw new Error('Periods līdz 3 mēnešiem');
  const O = await objs(db), S = sessions(await marksOn(db, no, lidz)), td = today(), days = [], hol = holSet(no, lidz);
  for (let d = no; d <= lidz && d <= td; d = addDays(d, 1)) days.push(d);
  const AB = await absMap(db, no, lidz).catch(() => ({})), AS = await allAssign(db), WN = {}; (await all(db, 'SELECT phone, vards FROM dl_worker')).forEach(w => WN[w.phone] = absKey(w.vards));
  const absent = (an, am, d) => AS.some(w => w.anorm === an && fits(w.amats, am) && (AB[WN[w.phone]] || {})[d]);   // darbinieks atvaļinājumā / slimo — nav «trūkst»
  const rows = O.filter(o => o.aktivs || S.some(s => s.anorm === o.anorm)).map(o => {
    const x = S.filter(s => s.anorm === o.anorm), promb = [];
    const gap = (d, am) => !x.some(s => s.datums === d && (s.amats === am || s.amats === 'abi'));
    const miss = days.filter(d => { if (dow(d) > 5 || hol.has(d)) return false; const g = ['uzk', 'set'].filter(am => (am === 'uzk' ? o.vajag_uzk : o.vajag_set) && gap(d, am)); if (!g.length) return false;
      if (g.every(am => absent(o.anorm, am, d))) { promb.push(d); return false; } return true; });
    return { anorm: o.anorm, adrese: o.adrese, kods: o.kods, navBeigu: x.filter(s => !s.beidz && s.datums < td).length, uzk: x.filter(s => s.amats === 'uzk').reduce((n, s) => n + s.min, 0), set: x.filter(s => s.amats === 'set').reduce((n, s) => n + s.min, 0), abi: x.filter(s => s.amats === 'abi').reduce((n, s) => n + s.min, 0), trukaDienas: miss, prombDienas: promb };
  });
  const det = S.map(s => ({ datums: s.datums, adrese: (O.find(o => o.anorm === s.anorm) || {}).adrese || s.anorm, amats: s.amats, vards: role >= 2 ? s.vards : '', sak: s.sak, beidz: s.beidz, min: s.min,
    navBeigu: !s.beidz && s.datums < td }));   // aizmirsts STOP — 0 h, jālabo
  return { no, lidz, rindas: rows, kopa: { uzk: rows.reduce((n, r) => n + r.uzk, 0), set: rows.reduce((n, r) => n + r.set, 0), abi: rows.reduce((n, r) => n + r.abi, 0) }, detalas: det };
}
function holSet(no, lidz) { const h = new Set(); for (let y = +no.slice(0, 4); y <= +lidz.slice(0, 4); y++) lvHolidays(y).forEach(d => h.add(d)); return h; }
/** C1: tabele pa darbiniekiem — dienas × stundas; kodi A (atvaļinājums), B/S (slimība), AB, M, C; «sv» svētki; «X» trūkst (darba diena bez atzīmes un bez prombūtnes) */
async function tabeleDarb(db, no, lidz, role, me) {
  if (!isD(no) || !isD(lidz) || lidz < no) throw new Error('Nepareizs periods'); if (addDays(no, 62) < lidz) throw new Error('Periods līdz 2 mēnešiem');
  const S = sessions(await marksOn(db, no, lidz)), td = today(), hol = holSet(no, lidz), AB = await absMap(db, no, lidz).catch(() => ({}));
  const days = []; for (let d = no; d <= lidz; d = addDays(d, 1)) days.push({ d, w: dow(d), sv: hol.has(d) });
  let W = await all(db, 'SELECT phone, vards, amats, anorm, aktivs FROM dl_worker ORDER BY vards');
  if (role < 3) { const m = await myPhones(db, me); W = W.filter(w => m.phones.indexOf(w.phone) !== -1); }
  const O = await objs(db), AS = await all(db, "SELECT phone, anorm FROM dl_assign WHERE statuss = 'apstiprinats'"), AR = await all(db, 'SELECT phone, anorm FROM dl_assign'), adr = (a) => (O.find(o => o.anorm === a) || {}).adrese || a;
  const rows = W.map(w => {
    const my = S.filter(s => s.phone === w.phone), k = absKey(w.vards), ab = AB[k] || {}, h = {}, kods = {};
    my.forEach(s => h[s.datums] = (h[s.datums] || 0) + (s.min || 0));
    const cnt = { A: 0, B: 0, X: 0 };
    days.forEach(({ d, w: wd, sv }) => {
      if (ab[d]) { kods[d] = ab[d]; const c = ab[d] === 'S' ? 'B' : ab[d]; if ((c === 'A' || c === 'B') && wd <= 5 && !sv) cnt[c]++; return; }
      if (h[d] || my.some(s => s.datums === d)) return;
      if (sv) kods[d] = 'sv'; else if (wd <= 5 && d <= td && w.aktivs) { kods[d] = 'X'; cnt.X++; }
    });
    const obA = [...new Set(AS.filter(a => a.phone === w.phone).map(a => a.anorm).concat(w.anorm && !AR.some(a => a.phone === w.phone && a.anorm === w.anorm) ? [w.anorm] : []))], ob = obA.map(adr);
    const vOf = (a) => ((O.find(o => o.anorm === a) || {}).vaditajs || '').trim(), vm = {};
    obA.forEach(a => { const v = vOf(a); if (v) vm[v] = (vm[v] || 0) + 1e9; });   // piesaistītā objekta vadītājs vienmēr pirmais; aizvietošana citur — «arī» my.forEach(x => { const v = vOf(x.anorm); if (v) vm[v] = (vm[v] || 0) + (x.min || 0) + 1; });
    const vad = Object.keys(vm).filter(v => vm[v] >= 60).sort((a, b) => vm[b] - vm[a] || a.localeCompare(b, 'lv'));   // pirmais — piesaistītā objekta vadītājs, tad pēc nostrādātā
    /* F-dl(2): norma (darba dienas P–Pk bez svētkiem un prombūtnes × 8 h) pret faktu; nedēļā > 40 h → virsstundas */
    const nd = days.filter(({ d, w: wd, sv }) => wd <= 5 && !sv && !ab[d]).length, wk = {};
    days.forEach(({ d, w: wd }) => { if (!h[d]) return; const mo = addDays(d, 1 - wd); wk[mo] = (wk[mo] || 0) + h[d]; });
    const virs = Object.keys(wk).filter(k => wk[k] > 40 * 60).sort().map(k => ({ no: k, h: Math.round(wk[k] / 6) / 10 }));
    return { vad, vards: role >= 2 ? w.vards : '', phone: role >= 2 ? w.phone : hidePh(w.phone), amats: w.amats, aktivs: !!w.aktivs, objekti: ob.slice(0, 4), h, kods, min: Object.values(h).reduce((a, b) => a + b, 0),
      pos: role >= 2 ? my.map(s => ({ d: s.datums, sak: s.sak, beidz: s.beidz, min: s.min || 0, adrese: adr(s.anorm) })) : [],
      dienas: Object.keys(h).filter(d => h[d] > 0).length, navBeigu: my.filter(s => !s.beidz && s.datums < td).length, A: cnt.A, B: cnt.B, X: cnt.X,
      normaH: nd * 8, virs, virsH: Math.round(virs.reduce((n, x) => n + Math.max(0, x.h - 40), 0) * 10) / 10 };
  }).filter(r => r.aktivs || r.min || Object.keys(r.kods).some(d => /^(A|B|S|AB|M|C)$/.test(r.kods[d])));
  return { no, lidz, today: td, days, rows, kodi: Object.assign({ sv: 'Svētku diena', X: 'Trūkst (nav atzīmes)', A: 'Atvaļinājums' }, ABS_T) };
}
/* C6: objekta norma (Mājas lieta → algas → slodze) pret faktu */
async function normaOf(db, anorm, d) {
  const N = (await normas(db).catch(() => ({})))[anorm]; if (!N) return null;
  const m0 = monday(d), p0 = addDays(m0, -7), hol = holSet(p0, addDays(m0, 6));
  const f = async (a, b) => sessions(await marksOn(db, a, b)).filter(s => s.anorm === anorm).reduce((n, s) => n + (s.min || 0), 0);
  const wdays = (a) => [0, 1, 2, 3, 4].filter(i => !hol.has(addDays(a, i))).length;
  return { ned: N, sis: Math.round(await f(m0, addDays(m0, 6)) / 6) / 10, pag: Math.round(await f(p0, addDays(p0, 6)) / 6) / 10, pagNorma: Math.round(N * wdays(p0) / 5 * 10) / 10 };
}
/** Panelim: objekti, kuros pagājušajā nedēļā fakts < 85 % normas */
export async function normaWarn(db, d) {
  const N = await normas(db).catch(() => ({})), keys = Object.keys(N); if (!keys.length) return [];
  const p0 = addDays(monday(d || today()), -7), p6 = addDays(p0, 6), hol = holSet(p0, p6), wd = [0, 1, 2, 3, 4].filter(i => !hol.has(addDays(p0, i))).length;
  const F = {}; sessions(await marksOn(db, p0, p6)).forEach(s => F[s.anorm] = (F[s.anorm] || 0) + (s.min || 0));
  const A = {}; (await all(db, 'SELECT anorm, adrese FROM objects')).forEach(o => A[o.anorm] = o.adrese);
  return keys.map(k => { const n = Math.round(N[k] * wd / 5 * 10) / 10, f = Math.round((F[k] || 0) / 6) / 10; return { anorm: k, adrese: A[k] || k, norma: n, fakts: f, pct: n ? Math.round(f / n * 100) : 100 }; })
    .filter(x => x.norma > 0 && x.fakts < x.norma * 0.85 && A[x.anorm]).sort((a, b) => a.pct - b.pct);
}
/** Nostrādātais pa darbiniekiem (Personāla algām): { phone: { vards, min, dienas } } periodā no..lidz (YYYY-MM-DD) */
export async function workerHours(db, no, lidz) {
  const out = {};
  for (const x of sessions(await marksOn(db, no, lidz))) { const k = x.phone || ('v:' + String(x.vards || '').toLowerCase()); const o = out[k] || (out[k] = { vards: x.vards || '', phone: x.phone || '', min: 0, dienas: new Set() });
    o.min += x.min || 0; o.dienas.add(x.datums); if (!x.beidz && x.datums < today()) o.navBeigu = (o.navBeigu || 0) + 1; }
  Object.values(out).forEach(o => o.dienas = o.dienas.size);
  return out;
}
/** Nostrādātās minūtes pa objektiem (pabeigtie posmi) — rentabilitātei */
export async function objMinutes(db, no, lidz) { const o = {}; for (const x of sessions(await marksOn(db, no, lidz))) o[x.anorm] = (o[x.anorm] || 0) + (x.min || 0); return o; }
async function recipients(db, b) {
  const L = await recipients0(db, b);
  if (b.vad) {   // sašaurina: tikai šī vadītāja objektu darbinieki
    const ph = new Set(); for (const o of (await objs(db)).filter(o => o.aktivs && isMine(b.vad === '-' ? '' : b.vad, o.vaditajs) || (b.vad === '-' && !o.vaditajs))) (await workersAt(db, o.anorm)).forEach(w => ph.add(w.phone));
    return L.filter(w => ph.has(w.phone));
  }
  return L;
}
async function recipients0(db, b) {
  const W = await all(db, 'SELECT phone, amats, anorm FROM dl_worker WHERE aktivs = 1'), k = b.kam;
  const uniq = (L) => { const m = new Map(); L.forEach(w => m.set(w.phone, w)); return [...m.values()]; };
  if (k === 'set' || k === 'uzk') { const A = await allAssign(db); return uniq(W.filter(w => fits(w.amats, k) || A.some(x => x.phone === w.phone && fits(x.amats, k)))); }
  if (k === 'obj') return uniq((await workersAt(db, b.anorm)).filter(w => !b.amats || fits(w.amats, b.amats)));
  if (k === 'nav') { const S = sessions(await marksOn(db, today())); return W.filter(w => !S.some(s => s.phone === w.phone)); }
  return W;
}
/* Vadītāja objekts: objekts.vaditajs = vārds vai tikai priekšvārds (piem. «Rostislavs» ↔ «Rostislavs F.») */
const nm = (x) => String(x || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const isMine = (vad, name) => { const a = nm(vad), b = nm(name); return !!a && !!b && (a === b || a === b.split(' ')[0] || b.startsWith(a + ' ') || a.startsWith(b + ' ')); };
/** Vadītāja darbinieki: strādā viņa objektos vai viņš pievienoja */
async function myPhones(db, name) {
  const O = (await all(db, 'SELECT anorm, vaditajs FROM objects')).filter(o => isMine(o.vaditajs, name)).map(o => o.anorm), set = new Set(O);
  const W = await all(db, 'SELECT phone, anorm, pievienoja FROM dl_worker'), A = await all(db, 'SELECT phone, anorm FROM dl_assign');
  return { objekti: O, phones: [...new Set(W.filter(w => set.has(w.anorm) || isMine(w.pievienoja, name)).map(w => w.phone).concat(A.filter(a => set.has(a.anorm)).map(a => a.phone)))] };
}
/* ---------- Darbinieki: piesaistu apstiprināšana (gaida / apstiprinats / nestrada) un Excel imports ----------
 * Tikai «apstiprinats» dod START, atgādinājumus, tabeli. Vadītājs apstiprina savos objektos, admins — visus. Imports neko nesūta (ne SMS, ne sveicienu). */
const WK_ST = ['gaida', 'apstiprinats', 'nestrada'];
async function wkAll(db) {
  const sel = `w.vards, w.aktivs, w.pievienoja, COALESCE(o.adrese, '') adrese, COALESCE(o.vaditajs, '') vaditajs, CASE WHEN d.aktivs = 1 THEN d.kods ELSE '' END kods`;
  const A = await all(db, `SELECT a.phone, a.anorm, a.amats, a.statuss, a.apst_kas, a.apst_laiks, a.avots, a.izveidots, ${sel}
    FROM dl_assign a JOIN dl_worker w ON w.phone = a.phone LEFT JOIN objects o ON o.anorm = a.anorm LEFT JOIN dl_obj d ON d.anorm = a.anorm`);
  const L = await all(db, `SELECT w.phone, w.anorm, w.amats, 'apstiprinats' statuss, '' apst_kas, '' apst_laiks, 'vecs' avots, '' izveidots, ${sel}
    FROM dl_worker w LEFT JOIN objects o ON o.anorm = w.anorm LEFT JOIN dl_obj d ON d.anorm = w.anorm WHERE w.anorm != '' AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone AND x.anorm = w.anorm)`);
  const N = await all(db, `SELECT w.phone, '' anorm, w.amats, '' statuss, '' apst_kas, '' apst_laiks, '' avots, '' izveidots, w.vards, w.aktivs, w.pievienoja, '' adrese, '' vaditajs, '' kods
    FROM dl_worker w WHERE w.anorm = '' AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone)`);
  return A.concat(L, N);
}
const wkMineObj = (r, me) => isMine(r.vaditajs, me.name);
async function wkCount(db, me, W) {
  const R = await all(db, "SELECT a.phone, COALESCE(o.vaditajs, '') vaditajs FROM dl_assign a JOIN dl_worker w ON w.phone = a.phone LEFT JOIN objects o ON o.anorm = a.anorm WHERE a.statuss = 'gaida'");
  return new Set((W >= 3 ? R : R.filter(r => wkMineObj(r, me))).map(r => r.phone)).size;   // darbinieku skaits (ne piesaistu)
}
async function wkObjOk(db, me, W, anorm) {   // vai drīkst lemt par šo objektu
  const o = await db.prepare('SELECT anorm, adrese, vaditajs FROM objects WHERE anorm = ?').bind(anorm).first();
  if (!o) throw new Error('Objekts nav atrasts Mājas lietā');
  return { o, mine: W >= 3 || isMine(o.vaditajs, me.name) };
}
/* Piesaistes rinda (vecajam galvenajam objektam bez rindas — izveido) un statusa maiņa; dl_worker.anorm / aktivs saskaņo */
async function wkSet(db, me, phone, anorm, st, extra) {
  const w = await workerOf(db, phone); if (!w) throw new Error('Darbinieks nav atrasts');
  const t = nowStr(), r = await db.prepare('SELECT amats, statuss FROM dl_assign WHERE phone = ? AND anorm = ?').bind(phone, anorm).first();
  const am = extra && AMS.indexOf(extra.amats) !== -1 ? extra.amats : r ? r.amats : (w.anorm === anorm ? (AMS.indexOf(w.amats) !== -1 ? w.amats : 'uzk') : '');
  if (!am) throw new Error('Piesaiste nav atrasta');
  await db.prepare(`INSERT INTO dl_assign (phone, anorm, amats, statuss, apst_kas, apst_laiks, avots, izveidots) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(phone, anorm) DO UPDATE SET amats = excluded.amats, statuss = excluded.statuss, apst_kas = excluded.apst_kas, apst_laiks = excluded.apst_laiks`)
    .bind(phone, anorm, am, st, me.name, t, (extra && extra.avots) || (r ? '' : 'vecs'), t).run();
  const R = await all(db, 'SELECT anorm, statuss FROM dl_assign WHERE phone = ? ORDER BY anorm', phone), ok = R.filter(x => x.statuss === 'apstiprinats').map(x => x.anorm), live = R.filter(x => x.statuss !== 'nestrada');
  let na = w.anorm, ak = w.aktivs;
  if (st === 'apstiprinats') { ak = 1; if (!na || ok.indexOf(na) === -1) na = anorm; }
  else if (na === anorm) na = ok[0] || '';
  if (!live.length && !ok.length) ak = 0;   // nevienas dzīvas piesaistes — neaktīvs (kā «unassign»)
  if (na !== w.anorm || ak !== w.aktivs) await db.prepare('UPDATE dl_worker SET anorm = ?, aktivs = ? WHERE phone = ?').bind(na, ak, phone).run();
  return { w, prev: r ? r.statuss : 'apstiprinats', amats: am };
}
const STL = { gaida: 'Gaida', apstiprinats: 'Apstiprināts', nestrada: 'Nestrādā' };
/* Importa palīgi: amats no teksta; vārda atslēga (bez reģistra/diakritikas) */
export function amatsOf(t) {
  const s = String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const se = /setniek|setniec|dvornik|дворник/.test(s), uz = /apkop|uzkop|уборщ/.test(s) && !/meistar|vaditaj|vadit/.test(s);
  if (/\babi\b|оба/.test(s) || (se && uz)) return 'abi';
  return se && !/meistar|vaditaj/.test(s) ? 'set' : uz ? 'uzk' : '';
}
export const nameKey = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zа-я0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim();
/* Adrese → daļas: «A 11 / B 4b», «X 7, 9», «Dumbrāja 18, 18/1» (18/1 = 18 k-1), «19k1» → katra māja atsevišķi (akey) */
export function addrParts(a) {
  const out = [];
  String(a || '').replace(/(\d+[a-zA-Z]?)\s*\/\s*(\d+)(?=\s*(?:,|$|\/))/g, '$1 k-$2').split(/\s*\/\s*/).forEach(seg => { let street = '';
    seg.split(/\s*,\s*/).forEach(it => { it = it.trim(); if (!it) return;
      const m = /^(.*?)(\d+\s*[a-zA-Z]?(?:\s*k\s*-?\s*\d+)?)$/i.exec(it); if (!m) { out.push(it); return; }
      if (m[1].trim()) street = m[1].trim();
      out.push(street + ' ' + m[2].replace(/\s*k\s*-?\s*(\d+)$/i, ' k-$1').replace(/(\d)\s+([a-zA-Z])$/, '$1$2')); }); });
  return [...new Set(out.map(akey).filter(Boolean))];
}
function lev(a, b) { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; } return p[b.length]; }
/** Adrese → { o } (droši) vai { sug } (ieteikums: drukas kļūda ielā, trūkst «k-N») vai {} */
export function objMatcher(O) {
  const full = {}, PS = O.map(o => ({ o, P: addrParts(o.adrese) })), allP = [...new Set(PS.flatMap(x => x.P))];
  O.forEach(o => { full[akey(o.adrese)] = o; });
  const bySet = (P) => { if (!P.length) return null; const eq = PS.filter(x => x.P.length === P.length && P.every(p => x.P.includes(p)));
    if (eq.length === 1) return eq[0].o; if (eq.length > 1) return null;
    const sup = PS.filter(x => P.every(p => x.P.includes(p))).sort((a, b) => a.P.length - b.P.length);
    return sup.length && (sup.length === 1 || sup[0].P.length < sup[1].P.length) ? sup[0].o : null; };
  const split = (k) => { const m = /^(.*?)\s*(\d.*)$/.exec(k); return m ? [m[1], m[2]] : [k, '']; };
  const near = (p) => { const [st, nr] = split(p);
    let C = allP.filter(q => { const [s2, n2] = split(q); return n2 === nr && s2 !== st && lev(s2, st) <= (st.length >= 8 ? 2 : 1); });
    if (!C.length && nr && !/k-/.test(nr)) C = allP.filter(q => q.startsWith(p + ' k-'));
    return C.length === 1 ? C[0] : null; };
  return (adr) => { const k = akey(adr); if (full[k]) return { o: full[k] };
    const P = addrParts(adr), o = bySet(P); if (o) return { o };
    const P2 = P.map(p => allP.includes(p) ? p : near(p)); if (P2.every(Boolean)) { const s2 = bySet([...new Set(P2)]); if (s2) return { sug: s2 }; }
    return {}; };
}
/* ---------- Veidlapas imports (admins): Vārds, Uzvārds, Tālrunis, Objekts N / Amats N. Visas jaunās piesaistes — «gaida», SMS nesūta.
   Darbinieku identificē pēc tālruņa; bez tālruņa — pēc vārda+uzvārda (bez reģistra/diakritikas), ja tāds ir tieši viens. Ja vārds sakrīt ar
   esošu darbinieku, bet tālrunis cits — «iespējams dublikāts» (neimportē, kamēr lietotājs neizlemj: pievienot esošajam vai izlaist). ---------- */
/* Apvienotie objekti (Mājas lieta): daļas anorm → apvienotā objekta anorm (tikai ja daļa pieder tieši vienam apvienotajam).
   Piesaiste vienmēr uz apvienoto objektu, nevis atsevišķu daļu. */
export async function combMap(db) {
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), P = partsOf(objs, await manualParts(db)), C = {}, n = {};
  for (const [k, L] of Object.entries(P)) L.forEach(x => { if (x.anorm) { n[x.anorm] = (n[x.anorm] || 0) + 1; C[x.anorm] = k; } });
  Object.keys(n).forEach(k => { if (n[k] > 1) delete C[k]; }); return C;
}
const amJoin = (a, b) => !a ? b : !b ? a : a === b ? a : 'abi';
const phoneOk = (raw) => { raw = String(raw || '').trim(); const dg = raw.replace(/\D/g, ''), p = raw ? normPhone(raw) : '';
  return !raw ? '' : (!p || (!/^\s*(\+|00)/.test(raw) && dg.length !== 8 && !(dg.length === 11 && dg.startsWith('371')))) ? null : p; };
async function wkFormPlan(db, b) {
  const RS = (Array.isArray(b.rows) ? b.rows : []).slice(0, 2000);
  const ex = {}, exByName = {}; (await all(db, 'SELECT phone, vards, aktivs FROM dl_worker')).forEach(w => { ex[w.phone] = w; const k = nameKey(w.vards); if (k) (exByName[k] = exByName[k] || []).push(w.phone); });
  const O = await all(db, 'SELECT anorm, adrese FROM objects ORDER BY adrese'), byA = {}, match = objMatcher(O), CM = await combMap(db); O.forEach(o => byA[o.anorm] = o);
  const up = (o) => o && CM[o.anorm] && byA[CM[o.anorm]] ? byA[CM[o.anorm]] : o;   // daļa → apvienotais objekts
  const A = {}; (await all(db, 'SELECT phone, anorm, statuss FROM dl_assign')).forEach(a => A[a.phone + '|' + a.anorm] = a.statuss);
  (await all(db, "SELECT phone, anorm FROM dl_worker WHERE anorm != ''")).forEach(w => { if (!A[w.phone + '|' + w.anorm]) A[w.phone + '|' + w.anorm] = 'apstiprinats'; });
  const fileByName = {};   // tālrunis no citas šī faila rindas ar to pašu vārdu
  RS.forEach(x => { const p = phoneOk(x && x.phone), k = nameKey(x && x.vards); if (p && k) (fileByName[k] = fileByName[k] || new Set()).add(p); });
  const rows = RS.map((x, i) => { x = x || {};
    const vards = String(x.vards || '').trim().replace(/\s+/g, ' ').slice(0, 80), k = nameKey(vards), raw = String(x.phone || '').trim();
    let phone = phoneOk(raw), err = '', dupV = '', dupP = '';
    const pairs = (Array.isArray(x.pairs) ? x.pairs : []).slice(0, 60).map(pr => ({ adrese: String((pr && pr.adrese) || '').trim().slice(0, 160), amatsTxt: String((pr && pr.amats) || '').trim().slice(0, 60), fixA: String((pr && pr.anorm) || ''), fixM: String((pr && pr.am) || '') })).filter(pr => pr.adrese || pr.amatsTxt);
    if (!vards || vards.split(' ').filter(w => w.length > 1).length < 2) err = 'nav vārda un uzvārda';
    else if (phone === null) err = 'nederīgs tālrunis';
    else if (!phone) { const c = [...new Set([...(exByName[k] || []), ...(fileByName[k] || [])])]; if (c.length === 1) phone = c[0]; else err = c.length > 1 ? 'vairāki ar šo vārdu — ierakstiet tālruni' : 'nav tālruņa'; }
    if (!err && !ex[phone] && !x.dupOk) { const o = (exByName[k] || []).filter(p => p !== phone); if (o.length) { err = 'iespējams dublikāts'; dupV = ex[o[0]].vards; dupP = o[0]; } }
    const L = pairs.map(pr => { const r = { adrese: pr.adrese, amatsTxt: pr.amatsTxt, anorm: '', obj: '', amats: '' };
      if (!pr.adrese) { r.err = 'nav objekta'; return r; }
      let o = null; if (pr.fixA === '-') r.skip = 1; else if (pr.fixA && byA[pr.fixA]) o = up(byA[pr.fixA]); else { const m = match(pr.adrese); o = up(m.o) || null; if (!o && m.sug) { const sg = up(m.sug); r.sug = sg.anorm; r.sugA = sg.adrese; } }
      if (o && r.adrese && akey(o.adrese) !== akey(r.adrese)) r.apv = o.adrese;
      r.amats = AMS.indexOf(pr.fixM) !== -1 ? pr.fixM : amatsOf(pr.amatsTxt);
      if (r.skip) return r;
      if (!o) r.err = 'adrese nesakrīt'; else { r.anorm = o.anorm; r.obj = o.adrese; }
      if (!r.amats) r.err = r.err ? r.err + ', nezināms amats' : 'nezināms amats';
      if (!r.err && phone && A[phone + '|' + o.anorm]) r.jau = STL[A[phone + '|' + o.anorm]] || A[phone + '|' + o.anorm];
      return r; });
    /* vairākas viena apvienotā objekta daļas → viena piesaiste (amati kopā: Sētnieks + Apkopējs = Abi) */
    L.forEach((r, j) => { if (r.err || r.skip || !r.anorm) return; const f = L.findIndex(x => !x.err && !x.skip && x.anorm === r.anorm); if (f < j) { L[f].amats = amJoin(L[f].amats, r.amats); r.skip = 1; r.dup = L[f].obj; } });
    if (!err && !L.length) err = 'nav neviena objekta';
    return { i, vards, phone: err === 'nederīgs tālrunis' ? '' : phone, err, dupV, dupP, jau: !!(phone && ex[phone]), pairs: L };
  });
  /* vienā failā tas pats cilvēks vairākās rindās → viens darbinieks */
  const seen = {}; rows.forEach(r => { if (r.err || !r.phone) return; if (seen[r.phone]) r.merged = seen[r.phone].i + 2; else seen[r.phone] = r; });
  const okR = rows.filter(r => !r.err), newL = new Set(), probl = rows.filter(r => r.err).length + rows.reduce((n, r) => n + r.pairs.filter(p => p.err).length, 0);
  okR.forEach(r => r.pairs.filter(p => !p.err && !p.skip && !p.jau).forEach(p => newL.add(r.phone + '|' + p.anorm)));
  return { rows, cnt: { darbinieki: new Set(okR.map(r => r.phone)).size, jauni: new Set(okR.filter(r => !r.jau).map(r => r.phone)).size, piesaistes: newL.size, problemas: probl,
    jau: okR.reduce((n, r) => n + r.pairs.filter(p => p.jau).length, 0) } };
}
async function wkApi(db, a, b, me, W, env, X) {
  const ph = normPhone(b.phone), an = String(b.anorm || '');
  if (a === 'wkCount') return { gaida: await wkCount(db, me, W) };
  if (a === 'wkList') {
    let R = (await wkAll(db)).filter(r => !(r.statuss === 'nestrada' && r.apst_kas === 'apvienots')); if (W < 3) R = R.filter(r => r.anorm ? wkMineObj(r, me) : isMine(r.pievienoja, me.name));
    R.forEach(r => { if (r.anorm && !r.adrese) r.adrese = r.anorm; r.ed = W >= 3 || wkMineObj(r, me); });
    const cnt = { visi: R.length }; WK_ST.forEach(k => cnt[k] = R.filter(r => r.statuss === k).length); cnt.gaidaDarb = new Set(R.filter(r => r.statuss === 'gaida' && r.anorm).map(r => r.phone)).size;
    const q = nm(b.q || ''); let L = R; if (WK_ST.indexOf(b.f) !== -1) L = L.filter(r => r.statuss === b.f);
    if (q) L = L.filter(r => nm(r.vards + ' ' + r.phone + ' ' + r.adrese).includes(q));
    L.sort((x, y) => (x.statuss === 'gaida' ? 0 : 1) - (y.statuss === 'gaida' ? 0 : 1) || String(x.vards).localeCompare(String(y.vards), 'lv') || String(x.adrese).localeCompare(String(y.adrese), 'lv'));
    const O = (await all(db, 'SELECT o.anorm, o.adrese, o.vaditajs, CASE WHEN d.aktivs = 1 THEN d.kods ELSE \'\' END kods FROM objects o LEFT JOIN dl_obj d ON d.anorm = o.anorm ORDER BY o.adrese')).map(o => Object.assign(o, { mine: isMine(o.vaditajs, me.name) }));
    const CM = await combMap(db);
    return { rows: L, cnt, objekti: O.filter(o => !CM[o.anorm]) };   // apvienoto objektu daļas izvēlē nerāda
  }
  if (a === 'wkApprove' || a === 'wkReject') {
    if (!ph || !an) throw new Error('Nav datu'); const { o, mine } = await wkObjOk(db, me, W, an); if (!mine) throw new Error('Apstiprināt var tikai savos objektos — šis ir cita vadītāja');
    const st = a === 'wkApprove' ? 'apstiprinats' : 'nestrada', r = await wkSet(db, me, ph, an, st);
    await audit(db, me.name, 'Darba laiks', o.adrese, [st === 'apstiprinats' ? 'Piesaiste apstiprināta' : 'Nestrādā šeit', STL[r.prev] || '', (r.w.vards || ph) + ' · ' + AM[r.amats]]).catch(() => 0);
    /* Apstiprinot — darbiniekam aiziet SMS ar objektiem un START/STOP instrukciju: pirmo reizi pilns sveiciens (visi apstiprinātie objekti), vēlāk — «jauns objekts». b.noSms — nesūtīt. */
    let sms = null;
    if (st === 'apstiprinats' && !b.noSms && r.prev !== 'apstiprinats' && env) {
      try {
        if (!(await kv(db, 'dl:welcome:' + ph)) && await smsOn(db, 'sveiciens')) { const jobW = sendWelcome(env, ph, false); if (X && X.bg) { X.bg(jobW.catch(e => console.error('dl welcome', e))); sms = 'sveiciens'; } else { const w = await jobW; sms = w.sent ? 'sveiciens' : null; } }
        else if (await smsOn(db, 'objekti')) { const job = sendSms(env, [ph], 'SH Darba laiks: jauns objekts\n+ ' + o.adrese + (o.kods ? ' - START ' + o.kods : ''), an).catch(e => console.error('dl assign sms', e)); if (X && X.bg) X.bg(job); else await job; sms = 'objekts'; }
      } catch (e) { console.error('dl approve sms', e); }
    }
    return { statuss: st, sms, gaida: await wkCount(db, me, W) };
  }
  /* masveida apstiprināšana (wkApproveMany) apzināti nav — katra piesaiste jāapstiprina atsevišķi */
  if (a === 'wkMove') {   // Mainīt objektu ar to pašu amatu: jaunā piesaiste (apstiprināta, ja objekts ir savs), vecā → nestrada
    const CMm = await combMap(db), to = CMm[String(b.to || '')] || String(b.to || ''); if (!ph || !an || !to) throw new Error('Izvēlieties objektu'); if (to === an) throw new Error('Tas pats objekts');
    const { o, mine } = await wkObjOk(db, me, W, an); if (!mine) throw new Error('Mainīt var tikai savos objektos');
    const T = await wkObjOk(db, me, W, to), cur = await db.prepare('SELECT amats, statuss FROM dl_assign WHERE phone = ? AND anorm = ?').bind(ph, to).first();
    if (cur && cur.statuss === 'apstiprinats') throw new Error('Darbinieks jau ir piesaistīts šim objektam');
    const old = await db.prepare('SELECT amats FROM dl_assign WHERE phone = ? AND anorm = ?').bind(ph, an).first(), w = await workerOf(db, ph);
    const am = AMS.indexOf(b.amats) !== -1 ? b.amats : old ? old.amats : (w && w.anorm === an ? w.amats : 'uzk');
    const nst = T.mine ? 'apstiprinats' : 'gaida';
    await wkSet(db, me, ph, to, nst, { amats: am, avots: 'mainits' });
    await wkSet(db, me, ph, an, 'nestrada');
    await audit(db, me.name, 'Darba laiks', o.adrese, ['Mainīts objekts', o.adrese, T.o.adrese + ' · ' + AM[am] + (nst === 'gaida' ? ' (gaida objekta vadītāju)' : '')]).catch(() => 0);
    return { statuss: nst, gaida: await wkCount(db, me, W) };
  }
  if (a === 'wkRole') {
    const am = AMS.indexOf(b.amats) !== -1 ? b.amats : ''; if (!ph || !an || !am) throw new Error('Izvēlieties amatu');
    const { o, mine } = await wkObjOk(db, me, W, an); if (!mine) throw new Error('Mainīt var tikai savos objektos');
    const cur = await db.prepare('SELECT statuss FROM dl_assign WHERE phone = ? AND anorm = ?').bind(ph, an).first(), st = b.approve === false ? (cur ? cur.statuss : 'apstiprinats') : 'apstiprinats';
    const r = await wkSet(db, me, ph, an, st, { amats: am });
    await audit(db, me.name, 'Darba laiks', o.adrese, ['Mainīts amats', '', (r.w.vards || ph) + ' · ' + AM[am]]).catch(() => 0);
    return { statuss: st, gaida: await wkCount(db, me, W) };
  }
  if (a === 'wkAdd') {   // «Pievienot objektam»: savā objektā — apstiprināta, cita vadītāja — gaida. Daļa → apvienotais objekts
    const am = AMS.indexOf(b.amats) !== -1 ? b.amats : ''; if (!ph || !an || !am) throw new Error('Izvēlieties objektu un amatu');
    { const CMa = await combMap(db); if (CMa[an]) return await wkApi(db, a, Object.assign({}, b, { anorm: CMa[an] }), me, W, env, X); }
    const w = await workerOf(db, ph); if (!w) throw new Error('Darbinieks nav atrasts');
    const { o, mine } = await wkObjOk(db, me, W, an), cur = await db.prepare('SELECT statuss FROM dl_assign WHERE phone = ? AND anorm = ?').bind(ph, an).first();
    if ((cur && cur.statuss !== 'nestrada') || (!cur && w.anorm === an)) throw new Error('Darbinieks jau ir piesaistīts šim objektam');
    const st = mine ? 'apstiprinats' : 'gaida'; await wkSet(db, me, ph, an, st, { amats: am, avots: 'pievienots' });
    await audit(db, me.name, 'Darba laiks', o.adrese, ['Pievienots objektam', '', (w.vards || ph) + ' · ' + AM[am] + (mine ? '' : ' (gaida)')]).catch(() => 0);
    return { statuss: st, gaida: await wkCount(db, me, W) };
  }
  if (a === 'wkImportPrev') { if (W < 3) throw new Error('Importēt var tikai administrators'); return await wkFormPlan(db, b); }
  if (a === 'wkImport') { if (W < 3) throw new Error('Importēt var tikai administrators');
    const P = await wkFormPlan(db, b), t = nowStr(), st = [], ex = new Set((await all(db, 'SELECT phone FROM dl_worker')).map(w => w.phone)), done = new Set();
    let jauni = 0, pies = 0;
    for (const r of P.rows.filter(x => !x.err)) { const L = r.pairs.filter(p => !p.err && !p.skip && !p.jau);
      if (!ex.has(r.phone)) { const ams = [...new Set(L.map(p => p.amats))];
        st.push(db.prepare("INSERT INTO dl_worker (phone, vards, amats, anorm, aktivs, pievienoja) VALUES (?, ?, ?, '', 0, ?) ON CONFLICT(phone) DO NOTHING").bind(r.phone, r.vards, ams.length > 1 ? 'abi' : ams[0] || 'uzk', me.name + ' (veidlapa)')); ex.add(r.phone); jauni++; }
      for (const p of L) { const k = r.phone + '|' + p.anorm; if (done.has(k)) continue; done.add(k); p.amats = P.rows.filter(x => !x.err && x.phone === r.phone).flatMap(x => x.pairs).filter(x => !x.err && !x.skip && x.anorm === p.anorm).reduce((m, x) => amJoin(m, x.amats), '');
        st.push(db.prepare("INSERT INTO dl_assign (phone, anorm, amats, statuss, apst_kas, apst_laiks, avots, izveidots) VALUES (?, ?, ?, 'gaida', '', '', 'veidlapa', ?) ON CONFLICT(phone, anorm) DO NOTHING").bind(r.phone, p.anorm, p.amats, t)); pies++; } }
    if (!st.length) throw new Error('Nav ko importēt');
    for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
    await audit(db, me.name, 'Darba laiks', 'Imports no veidlapas', ['Darbinieki / piesaistes', '', jauni + ' jauni darbinieki, ' + pies + ' piesaistes (gaida)']).catch(() => 0);
    return { jauni, piesaistes: pies, gaida: await wkCount(db, me, W) };
  }
  throw new Error('Nezināma darbība');
}
async function iestatijumi(db) {
  const all_o = await all(db, `SELECT o.anorm, o.adrese, o.vaditajs, o.grupa, d.kods, d.vajag_uzk, d.vajag_set, d.aktivs FROM objects o LEFT JOIN dl_obj d ON d.anorm = o.anorm ORDER BY o.adrese`);
  const inh = await dlInherit(db).catch(() => ({}));
  return { objekti: all_o.map(o => ({ anorm: o.anorm, adrese: o.adrese, vaditajs: o.vaditajs, grupa: o.grupa, kods: o.kods || '', vajag_uzk: o.kods ? !!o.vajag_uzk : true, vajag_set: o.kods ? !!o.vajag_set : true, aktivs: !!(o.kods && o.aktivs), apv: inh[o.anorm] || null })),
    darbinieki: await all(db, 'SELECT phone, vards, amats, anorm, aktivs, pievienoja FROM dl_worker ORDER BY vards, phone'), piesaistes: await all(db, "SELECT phone, anorm, amats, statuss FROM dl_assign WHERE statuss != 'nestrada'"), cfg: await cfgOf(db),
    ru: (await all(db, "SELECT k FROM kv WHERE k LIKE 'dl:lang:%' AND v = ?", '"ru"')).map(r => r.k.slice(8)) };   // darbinieki, kam SMS atbild krieviski
}
export async function api(request, env, X) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  let b = {}; try { b = await request.json(); } catch (e) { return out({ ok: false, error: 'Nederīgs pieprasījums' }, 400); }
  const db = env.DB, a = b.action;
  try {
    let me = b.pin ? await personByPin(db, b.pin) : null;
    if (b.pin && !me) { await new Promise(r => setTimeout(r, 700)); return out({ ok: false, error: 'Nepareizs PIN', code: 'auth' }); }
    if (!me) me = { name: 'Pārvaldnieks', perms: { dl: 'skatitajs' } };   // skatīšanās bez ielogošanās
    const role = me.perms.dl || (me.perms.portal === 'admin' ? 'admin' : 'skatitajs'), W = ROLE_W[role] || 0;
    const need = (n) => { if (W < n) throw new Error(n >= 3 ? 'Tikai administrators' : 'Vajag pieteicēja vai administratora tiesības'); };
    const d = isD(b.datums) ? b.datums : today();
    if (a === 'boot') { const r = await boot(db, d, W); r.varteja.iestatita = !!(env.SMS_USER && env.SMS_PASS); if (W >= 2) r.wkGaida = await wkCount(db, me, W).catch(() => 0); return out(Object.assign({ ok: true, me: { name: me.name, role }, today: today() }, r)); }
    if (a === 'objekts') return out(Object.assign({ ok: true }, await objekts(db, String(b.anorm || ''), d, W)));
    if (a === 'tabele') return out(Object.assign({ ok: true }, await tabele(db, b.no, b.lidz, W)));
    if (a === 'tabeleDarb') { need(2); const r = await tabeleDarb(db, b.no, b.lidz, W, me.name);
      if (b.pk) {   // F-dl(3): eksports grāmatvedībai ar personas kodu (Personāls → pers_hire pēc vārda) — tikai adminam, ierakstās auditā
        need(3); const P = {}; (await all(db, "SELECT vards, pk, iesniegts FROM pers_hire WHERE pk != '' ORDER BY iesniegts").catch(() => [])).forEach(h => P[nm(h.vards)] = h.pk);
        r.rows.forEach(x => { x.pk = P[nm(x.vards)] || ''; });
        await audit(db, me.name, 'Darba laiks', 'Tabele ' + r.no + '–' + r.lidz, ['Eksports grāmatvedībai ar personas kodiem', '', r.rows.filter(x => x.pk).length + ' no ' + r.rows.length]);
      }
      return out(Object.assign({ ok: true }, r)); }
    if (a === 'slimsPromb') { need(2); const L = (await kv(db, 'dl:pending')) || [], p = L.find(x => x.id === b.id); if (!p || p.tips !== 'slims') throw new Error('Jau apstrādāts');   // C3: SMS «SLIMS» → prombūtņu reģistrs
      if (W < 3) { const m = await myPhones(db, me.name); if (m.phones.indexOf(p.phone) === -1 && m.objekti.indexOf(p.anorm) === -1) throw new Error('Šis darbinieks ir cita vadītāja'); }
      const lidz = isD(b.lidz) ? b.lidz : (p.lidz || '');
      await absSave(env, { name: me.name, role: W >= 3 ? 'admin' : 'vaditajs' }, { vards: p.vards, tips: 'B', no: p.no || today(), lidz, piezime: 'SMS ' + (p.laiks || ''), avots: 'sms', phone: p.phone });
      await kvSet(db, 'dl:pending', L.filter(x => x.id !== p.id)).run();
      return out({ ok: true }); }
    if (a === 'smsZurnals') { need(2); const O = await objs(db), Wk = await all(db, 'SELECT phone, vards, amats FROM dl_worker');
      return out({ ok: true, sms: (await all(db, 'SELECT laiks, virziens, phone, anorm, teksts, statuss FROM dl_sms WHERE laiks >= ? ORDER BY laiks DESC LIMIT 300', addDays(d, -2))).map(x => smsRow(x, O, Wk, W)) }); }
    if (a === 'smsAi') { need(2); const t = String(b.teksts || '').trim().slice(0, 600); if (!t) throw new Error('Uzraksti dažus vārdus, un AI tos noformēs');
      await aiLimit(db, 'dl', 40);
      const x = await aiCall(env, 'Tu raksti īsas SMS ziņas apsaimniekošanas uzņēmuma sētniekiem un apkopējiem latviešu valodā. Pārraksti lietotāja tekstu skaidri, mierīgi, cieņpilni un sirsnīgi, bez izsaukumu pārpilnības, ar pareizu gramatiku un garumzīmēm. ' +
        'Saglabā visus faktus un norādījumus, neko neizdomā. Bez emoji. Ne vairāk kā 150 rakstzīmes (lai bez garumzīmēm ietilptu 1 SMS). Beigās īss paldies. Atbildē raksti TIKAI gatavo ziņu, bez pēdiņām un paskaidrojumiem.', t, 600);
      return out({ ok: true, teksts: String(x || '').trim().replace(/^["„“]|["”“]$/g, '') }); }
    if (a === 'smsPrev') { need(2); const to = await recipients(db, b), nmx = {}; (await all(db, 'SELECT phone, vards FROM dl_worker')).forEach(w => nmx[w.phone] = w.vards);
      return out({ ok: true, n: to.length, vardi: to.map(w => nmx[w.phone] || w.phone).sort((x, y) => String(x).localeCompare(y, 'lv')).slice(0, 80) }); }
    if (a === 'sms') { need(2); const t = String(b.teksts || '').trim(); if (!t) throw new Error('Ieraksti tekstu'); if (t.length > 640) throw new Error('Teksts par garu (līdz 640 zīmēm)');
      const to = await recipients(db, b); if (!to.length) throw new Error('Nav kam sūtīt');
      if (b.ver != null && +b.ver !== to.length) throw new Error('Adresātu skaits mainījies (' + to.length + '), pārbaudi vēlreiz');
      return out({ ok: true, nosutits: await sendSms(env, to.map(w => w.phone), t, b.kam === 'obj' ? b.anorm : '') }); }
    if (a === 'atgadinat') { need(2); const o = (await objs(db)).find(x => x.anorm === b.anorm); if (!o) throw new Error('Objekts nav atrasts'); const am = b.amats === 'set' ? 'set' : 'uzk';
      let to; if (b.phone) { const ph = normPhone(b.phone); if (!ph || !(await workersAt(db, o.anorm)).some(w => w.phone === ph)) throw new Error('Šis darbinieks nav piesaistīts objektam'); to = [ph]; }   // viens cilvēks (Objektu saraksts)
      else to = (await recipients(db, { kam: 'obj', anorm: o.anorm, amats: am })).map(w => w.phone); if (!to.length) throw new Error('Šim objektam nav ' + (am === 'set' ? 'sētnieka' : 'apkopēja') + ' ar tālruni');
      return out({ ok: true, nosutits: await sendSms(env, to, mkT('lv', await kv(db, 'dl:tpl'))('rem_start', { adrese: o.adrese, kods: o.kods }), o.anorm) }); }
    if (a === 'gaida') { need(2); let L = (await kv(db, 'dl:pending')) || [];
      if (W < 3) { const m = await myPhones(db, me.name); L = L.filter(p => m.phones.indexOf(p.phone) !== -1 || m.objekti.indexOf(p.anorm) !== -1); }
      const O = await objs(db); return out({ ok: true, gaida: L.map(p => Object.assign({ adrese: (O.find(o => o.anorm === p.anorm) || {}).adrese || '' }, p)) }); }
    if (a === 'apstiprinat') { need(2); const L = (await kv(db, 'dl:pending')) || [], p = L.find(x => x.id === b.id); if (!p) throw new Error('Jau apstrādāts'); if (b.ok && p.tips === 'labot') await assertOpen(db, p.datums);
      if (W < 3) { const m = await myPhones(db, me.name); if (m.phones.indexOf(p.phone) === -1 && m.objekti.indexOf(p.anorm) === -1) throw new Error('Šis darbinieks ir cita vadītāja'); }
      if (b.ok && p.tips === 'labot') {
        if (p.aizvert) { const m = await db.prepare("SELECT * FROM dl_mark WHERE id = ? AND veids = 'sak'").bind(p.aizvert).first(); if (m && mins(p.beidz) >= mins(m.laiks)) await addMark(db, { datums: m.datums, vards: m.vards, veids: 'beidz', laiks: p.beidz, anorm: m.anorm, amats: m.amats, phone: m.phone, avots: 'sms-labojums', kas: me.name }); }
        else if (p.sak && p.beidz && mins(p.beidz) > mins(p.sak)) { const mm = { datums: p.datums, vards: p.vards, anorm: p.anorm, amats: p.amats, phone: p.phone, avots: 'sms-labojums', kas: me.name };
          await addMark(db, Object.assign({}, mm, { veids: 'sak', laiks: p.sak })); await addMark(db, Object.assign({}, mm, { veids: 'beidz', laiks: p.beidz })); }
      }
      await kvSet(db, 'dl:pending', L.filter(x => x.id !== p.id)).run();
      return out({ ok: true }); }
    if (a === 'labot') { await assertOpen(db, b.aizvert || b.id ? ((await db.prepare('SELECT datums FROM dl_mark WHERE id = ?').bind(b.aizvert || b.id).first()) || {}).datums : d); if (W < 3) {   // vadītājs labo savos objektos (C2)
        need(2); const mo = (await myPhones(db, me.name)).objekti, an = b.aizvert || b.id ? ((await db.prepare('SELECT anorm FROM dl_mark WHERE id = ?').bind(b.aizvert || b.id).first()) || {}).anorm : b.anorm;
        if (mo.indexOf(an) === -1) throw new Error('Labot var savos objektos — šis ir cita vadītāja');
      }
      if (b.aizvert) { if (!okT(b.laiks)) throw new Error('Laiks HH:MM'); const m = await db.prepare("SELECT * FROM dl_mark WHERE id = ? AND veids = 'sak'").bind(b.aizvert).first(); if (!m) throw new Error('Atzīme nav atrasta');
        if (mins(b.laiks) < mins(m.laiks)) throw new Error('Beigas nevar būt pirms sākuma ' + m.laiks);
        await addMark(db, { datums: m.datums, vards: m.vards, veids: 'beidz', laiks: b.laiks, anorm: m.anorm, amats: m.amats, phone: m.phone, avots: 'labots', kas: me.name }); return out({ ok: true }); }
      if (b.id) { if (b.atcelt) await db.prepare("UPDATE dl_mark SET veids = 'atcelts', kas = ? WHERE id = ?").bind(me.name, b.id).run();
        else { if (!okT(b.laiks)) throw new Error('Laiks HH:MM'); await db.prepare('UPDATE dl_mark SET laiks = ?, kas = ?, avots = ? WHERE id = ?').bind(b.laiks, me.name, 'labots', b.id).run(); }
        return out({ ok: true }); }
      const am = AMS.indexOf(b.amats) !== -1 ? b.amats : 'uzk'; if (!b.anorm || !okT(b.sak) || (b.beidz && !okT(b.beidz))) throw new Error('Norādi objektu un laiku HH:MM');
      const m = { datums: d, vards: String(b.vards || '').slice(0, 80), anorm: b.anorm, amats: am, phone: normPhone(b.phone), avots: 'labots', kas: me.name };
      await addMark(db, Object.assign({}, m, { veids: 'sak', laiks: b.sak })); if (b.beidz) await addMark(db, Object.assign({}, m, { veids: 'beidz', laiks: b.beidz }));
      return out({ ok: true }); }
    if (/^wk[A-Z]/.test(a || '')) { need(2); return out(Object.assign({ ok: true }, await wkApi(db, a, b, me, W, env, X))); }
    if (a === 'iestatijumi') { need(2); const r = await iestatijumi(db), m = await myPhones(db, me.name); return out(Object.assign({ ok: true, mani: m.phones, maniObj: m.objekti }, r)); }
    if (a === 'saveObj') { need(3); const k = String(b.kods || '').trim().toUpperCase();
      if (!b.anorm) throw new Error('Nav objekta');
      const inh = (await dlInherit(db))[b.anorm]; if (inh && k) throw new Error('Šī māja ir apvienotajā objektā «' + inh.adrese + '» — kods ' + inh.kods + ' tiek ņemts no tā');
      if (!k) { await db.prepare('UPDATE dl_obj SET aktivs = 0 WHERE anorm = ?').bind(b.anorm).run(); return out({ ok: true }); }
      if (!/^[0-9A-Z-]{1,8}$/.test(k)) throw new Error('Kods — līdz 8 cipariem/burtiem, piem. 104');
      const other = await db.prepare('SELECT anorm FROM dl_obj WHERE kods = ? AND anorm != ?').bind(k, b.anorm).first(); if (other) throw new Error('Kods ' + k + ' jau ir citam objektam');
      await db.prepare('INSERT INTO dl_obj (anorm, kods, vajag_uzk, vajag_set, aktivs) VALUES (?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET kods = excluded.kods, vajag_uzk = excluded.vajag_uzk, vajag_set = excluded.vajag_set, aktivs = excluded.aktivs')
        .bind(b.anorm, k, b.vajag_uzk === false ? 0 : 1, b.vajag_set === false ? 0 : 1, b.aktivs === false ? 0 : 1).run();
      await dlSync(db, b.anorm); return out({ ok: true }); }
    if (a === 'delWorker') { need(3); const p = normPhone(b.phone); if (!p) throw new Error('Nav tālruņa');   // atzīmes un SMS vēsture paliek
      await db.batch([db.prepare('DELETE FROM dl_worker WHERE phone = ?').bind(p), db.prepare('DELETE FROM dl_assign WHERE phone = ?').bind(p)]); return out({ ok: true }); }
    if (a === 'unassign') { need(2); const p = normPhone(b.phone), an = String(b.anorm || ''); if (!p || !an) throw new Error('Nav datu');   // noņem darbinieku no objekta; nedzēš
      if (W < 3 && (await myPhones(db, me.name)).phones.indexOf(p) === -1) throw new Error('Šis darbinieks ir cita vadītāja — noņemt var administrators');
      await db.prepare("UPDATE dl_assign SET statuss = 'nestrada', apst_kas = ?, apst_laiks = ? WHERE phone = ? AND anorm = ?").bind(me.name, nowStr(), p, an).run();   // nedzēš — «nestrādā šeit», atjaunojams
      const rest = await all(db, "SELECT anorm FROM dl_assign WHERE phone = ? AND statuss != 'nestrada' ORDER BY anorm", p), w0 = await workerOf(db, p);
      let ak = 1; if (w0) { const na = w0.anorm === an ? (rest[0] ? rest[0].anorm : '') : w0.anorm; ak = na || rest.length ? w0.aktivs : 0;
        await db.prepare('UPDATE dl_worker SET anorm = ?, aktivs = ? WHERE phone = ?').bind(na, ak, p).run(); }
      return out({ ok: true, neaktivs: !ak }); }
    if (a === 'saveWorker' && Array.isArray(b.objekti)) {   // apvienotā objekta daļas → apvienotais objekts (viena piesaiste)
      const CMs = await combMap(db), M = {}; b.objekti.filter(x => x && x.anorm).forEach(x => { const k = CMs[x.anorm] || x.anorm; M[k] = { anorm: k, amats: M[k] ? amJoin(M[k].amats, x.amats) : x.amats }; });
      b.objekti = Object.values(M); if (b.anorm && CMs[b.anorm]) b.anorm = CMs[b.anorm]; }
    if (a === 'saveWorker') { need(2); const p = normPhone(b.phone); if (!p) throw new Error('Nepareizs tālrunis — ievadiet valsts kodu un numuru');
      if (String(b.vards || '').trim().split(/\s+/).filter(x => x.length > 1).length < 2) throw new Error('Ierakstiet pilnu vārdu un uzvārdu');
      if (b.aktivs !== false) {   // aktīvam darbiniekam obligāti: vismaz viens objekts ar amatu
        const L = Array.isArray(b.objekti) ? b.objekti.filter(x => x && x.anorm) : [];
        if (!L.length) throw new Error('Pievienojiet vismaz vienu objektu');
        if (L.some(x => AMS.indexOf(x.amats) === -1)) throw new Error('Katram objektam izvēlieties amatu');
        const ok = new Set((await all(db, 'SELECT anorm FROM objects')).map(o => o.anorm)); if (L.some(x => !ok.has(x.anorm))) throw new Error('Objekts nav atrasts sarakstā');
      }
      const wasNew = !(await workerOf(db, normPhone(b.oldPhone) || p));
      if (wasNew && !b.dupOk) {   // tas pats cilvēks ar citu tālruni → nevis otrs darbinieks, bet piesaiste esošajam
        const k = nameKey(b.vards), d = (await all(db, 'SELECT phone, vards FROM dl_worker')).find(w => w.phone !== p && nameKey(w.vards) === k);
        if (d) { const e = new Error('Darbinieks «' + d.vards + '» jau ir sarakstā (' + d.phone + '). Atveriet viņa kartīti un pievienojiet objektu.'); e.code = 'dup'; throw e; } }
      if (W < 3) {   // vadītājs: jauns darbinieks vai savējais
        const ex = normPhone(b.oldPhone) || p, mine = (await myPhones(db, me.name)).phones;
        if ((await workerOf(db, ex)) && mine.indexOf(ex) === -1) throw new Error('Šis darbinieks ir cita vadītāja — labot var administrators');
        if (!normPhone(b.oldPhone) && await workerOf(db, p)) throw new Error('Darbinieks ar šo numuru jau ir sarakstā');
      }
      const am = AMS.indexOf(b.amats) !== -1 ? b.amats : 'uzk', old = normPhone(b.oldPhone);
      if (old && old !== p) { if (await workerOf(db, p)) throw new Error('Šis numurs jau ir sarakstā'); await db.batch([db.prepare('UPDATE dl_worker SET phone = ? WHERE phone = ?').bind(p, old), db.prepare('UPDATE dl_assign SET phone = ? WHERE phone = ?').bind(p, old)]); }
      let chg = null;
      if (Array.isArray(b.objekti)) {   // objekti un amats katrā: [{ anorm, amats }]
        const L = b.objekti.filter(x => x && x.anorm).map(x => ({ anorm: String(x.anorm), amats: AMS.indexOf(x.amats) !== -1 ? x.amats : am }));
        const cur = await all(db, 'SELECT anorm, statuss FROM dl_assign WHERE phone = ?', p), live = cur.filter(x => x.statuss !== 'nestrada');
        const was = new Set(live.map(x => x.anorm)), now = new Set(L.map(x => x.anorm)), t0 = nowStr();
        chg = { add: L.filter(x => !was.has(x.anorm)).map(x => x.anorm), del: [...was].filter(x => !now.has(x)) };
        // izņemtie objekti → «nestrada» (nedzēš); esošajiem maina tikai amatu (statuss paliek); jaunie — apstiprināti (pievieno vadītājs/admins)
        await db.batch([...chg.del.map(an => db.prepare("UPDATE dl_assign SET statuss = 'nestrada', apst_kas = ?, apst_laiks = ? WHERE phone = ? AND anorm = ?").bind(me.name, t0, p, an)),
          ...L.map(x => was.has(x.anorm) ? db.prepare('UPDATE dl_assign SET amats = ? WHERE phone = ? AND anorm = ?').bind(x.amats, p, x.anorm)
            : db.prepare(`INSERT INTO dl_assign (phone, anorm, amats, statuss, apst_kas, apst_laiks, avots, izveidots) VALUES (?, ?, ?, 'apstiprinats', ?, ?, 'forma', ?)
              ON CONFLICT(phone, anorm) DO UPDATE SET amats = excluded.amats, statuss = 'apstiprinats', apst_kas = excluded.apst_kas, apst_laiks = excluded.apst_laiks`).bind(p, x.anorm, x.amats, me.name, t0, t0))]);
        if (!b.anorm && L.length) b.anorm = L[0].anorm;
      }
      await db.prepare('INSERT INTO dl_worker (phone, vards, amats, anorm, aktivs, pievienoja) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(phone) DO UPDATE SET vards = excluded.vards, amats = excluded.amats, anorm = excluded.anorm, aktivs = excluded.aktivs')
        .bind(p, String(b.vards || '').trim().replace(/\s+/g, ' ').slice(0, 80), am, String(b.anorm || ''), b.aktivs === false ? 0 : 1, me.name).run();
      let welcome = null;   // jaunam aktīvam darbiniekam — SMS ar instrukciju un kodiem (ja nav atslēgts ar b.noSms)
      if (wasNew && b.aktivs !== false && !b.noSms && await smsOn(db, 'sveiciens')) welcome = await sendWelcome(env, p, false).catch(e => ({ sent: false, why: String(e.message || e) }));
      // esošam darbiniekam mainīti objekti → SMS ar jaunajām adresēm un kodiem (B5)
      if (!wasNew && b.aktivs !== false && !b.noSms && chg && (chg.add.length || chg.del.length) && await smsOn(db, 'objekti')) {
        const O = await objs(db), ad = (k) => (O.find(o => o.anorm === k) || {}), lines = ['SH Darba laiks: izmaiņas tavos objektos'];
        chg.add.forEach(k => { const o = ad(k); lines.push('+ ' + (o.adrese || k) + (o.kods ? ' - START ' + o.kods : '')); });
        chg.del.forEach(k => lines.push('- ' + (ad(k).adrese || k) + ' (vairs nav)'));
        const job = sendSms(env, [p], lines.join('\n'), chg.add[0] || '').catch(e => console.error('dl chg sms', e)); if (X && X.bg) X.bg(job); else await job;
      }
      return out({ ok: true, phone: p, welcome }); }
    /* Objekta kartītē: esošu darbinieku piesaista objektam ar amatu (SMS ar adresi un kodu, ja «objekti» SMS ieslēgts) */
    if (a === 'assign') { need(2); const p = normPhone(b.phone), an = String(b.anorm || ''), am = AMS.indexOf(b.amats) !== -1 ? b.amats : '';
      if (!p || !an || !am) throw new Error('Izvēlieties darbinieku un amatu');
      const w = await workerOf(db, p); if (!w || !w.aktivs) throw new Error('Darbinieks nav atrasts vai nav aktīvs');
      if (W < 3 && (await myPhones(db, me.name)).phones.indexOf(p) === -1) throw new Error('Šis darbinieks ir cita vadītāja — piesaistīt var administrators');
      const o = (await objs(db)).find(x => x.anorm === an && x.aktivs); if (!o) throw new Error('Objekts nav atrasts');
      const prev = await assignOf(db, p, an), nam = prev && prev !== am ? 'abi' : am, st = [];
      if (w.anorm && w.anorm !== an && !(await db.prepare('SELECT 1 FROM dl_assign WHERE phone = ?').bind(p).first()))   // vecais galvenais objekts nepazūd
        st.push(db.prepare('INSERT OR REPLACE INTO dl_assign (phone, anorm, amats) VALUES (?, ?, ?)').bind(p, w.anorm, w.amats || 'uzk'));
      st.push(db.prepare(`INSERT INTO dl_assign (phone, anorm, amats, statuss, apst_kas, apst_laiks, avots, izveidots) VALUES (?, ?, ?, 'apstiprinats', ?, ?, 'objekts', ?)
        ON CONFLICT(phone, anorm) DO UPDATE SET amats = excluded.amats, statuss = 'apstiprinats', apst_kas = excluded.apst_kas, apst_laiks = excluded.apst_laiks`).bind(p, an, nam, me.name, nowStr(), nowStr())); await db.batch(st);
      await audit(db, me.name, 'Darba laiks', o.adrese, ['Piesaistīts darbinieks', prev || '', (w.vards || p) + ' · ' + AM[nam]]).catch(() => 0);
      let sms = false;
      if (!prev && !b.noSms && await smsOn(db, 'objekti')) { const job = sendSms(env, [p], 'SH Darba laiks: jauns objekts\n+ ' + o.adrese + (o.kods ? ' - START ' + o.kods : ''), an).catch(e => console.error('dl assign sms', e)); if (X && X.bg) X.bg(job); else await job; sms = true; }
      return out({ ok: true, amats: nam, sms }); }
    /* Objektā šodien trūkst darbinieka → Aizvietošanas MELNRAKSTS šodienai (publicē vadītājs Aizvietošanā) */
    if (a === 'aizvietot') { need(2); const an = String(b.anorm || ''), am = AMS.indexOf(b.amats) !== -1 ? b.amats : 'uzk', t = today();
      const o = (await objs(db)).find(x => x.anorm === an && x.aktivs); if (!o) throw new Error('Objekts nav atrasts');
      if (W < 3 && o.vaditajs && o.vaditajs !== me.name) throw new Error('Šis ir cita vadītāja objekts — aizvietošanu izveido viņš vai administrators');
      const n = await standingDrafts(env, { src: 'dl:' + t + ':' + an + ':' + am, vards: String(b.vards || '').trim() || AM[am], no: t, lidz: t, prombutne: '', silent: true,
        objs: [{ anorm: an, adrese: o.adrese, vaditajs: o.vaditajs || me.name, amats: am }], apraksts: 'Darba laiks: šodien trūkst — ' + AM[am] });
      if (!n) throw new Error('Aizvietošana šim objektam šodien jau ir izveidota');
      await audit(db, me.name, 'Darba laiks', o.adrese, ['Aizvietošanas melnraksts šodienai', '', AM[am]]).catch(() => 0);
      return out({ ok: true }); }
    /* Prombūtne no Darba laika (Personāla reģistrs pers_abs): slimības lapa, bezalgas, mācības, cits. Atvaļinājumu noformē Personālā. */
    if (a === 'promb') { need(2);
      const r = await absSave(env, { name: me.name, role: W >= 3 ? 'admin' : 'vaditajs' }, { vards: b.vards, tips: b.tips, no: b.no, lidz: b.lidz, piezime: b.piezime, avots: 'dl', phone: normPhone(b.phone) || '' });
      return out({ ok: true, id: r.id }); }
    if (a === 'prombBeigt') { need(2); const r = await db.prepare('SELECT * FROM pers_abs WHERE id = ? AND dzests = 0').bind(String(b.id || '')).first(); if (!r) throw new Error('Ieraksts nav atrasts');
      const l = isD(b.lidz) ? b.lidz : addDays(today(), -1); if (l < r.no) throw new Error('«Līdz» nevar būt pirms ' + r.no);
      await absSave(env, { name: me.name, role: W >= 3 ? 'admin' : (r.kas === me.name ? 'vaditajs' : 'admin') }, { id: r.id, vards: r.vards, tips: r.tips, no: r.no, lidz: l, piezime: r.piezime });
      await db.prepare("UPDATE standing SET beigas = ? WHERE avots LIKE ? AND (beigas = '' OR beigas > ?)").bind(l, 'abs:' + r.id + ':%', l).run().catch(() => 0);
      return out({ ok: true }); }
    if (a === 'welcome') { need(2); const p = normPhone(b.phone); if (!p) throw new Error('Nepareizs tālrunis');
      if (W < 3 && (await myPhones(db, me.name)).phones.indexOf(p) === -1) throw new Error('Šis darbinieks ir cita vadītāja');
      const lg = b.lang === 'ru' ? 'ru' : 'lv';   // bez b.lang — latviski (kā līdz šim)
      if (b.preview) { const P = await welcomeParts(db, p, lg); return out({ ok: true, text: P.join('\n\n'), parts: P, lang: lg, langNow: (await kv(db, 'dl:lang:' + p)) || 'lv' }); }
      if (b.lang) await kvSet(db, 'dl:lang:' + p, lg).run();   // turpmākās atbildes tajā pašā valodā
      return out(Object.assign({ ok: true }, await sendWelcome(env, p, true, lg))); }
    if (a === 'saveCfg') { need(3); const c = Object.assign({}, await cfgOf(db));
      if (okT(b.rits)) c.rits = b.rits; if (okT(b.vakars)) c.vakars = b.vakars; if (okT(b.noshow)) c.noshow = b.noshow; if (typeof b.atgadinat === 'boolean') c.atgadinat = b.atgadinat; if (typeof b.brivdienas === 'boolean') c.brivdienas = b.brivdienas; if (typeof b.stopRem === 'boolean') c.stopRem = b.stopRem; if (b.numurs != null) c.numurs = normPhone(b.numurs) || '';
      await kvSet(db, 'dl:cfg', c).run(); return out({ ok: true, cfg: c }); }
    if (a === 'noshowPreview') { need(2); const C = await cfgOf(db), d = today(); return out({ ok: true, laiks: C.noshow, on: (await smsCfg(db)).neieradas, datums: d, list: await notStarted(db, d, C.noshow || '08:00'), log: await kv(db, 'noshow:log') }); }   // I2: kas šodien nav atnācis (bez sūtīšanas)
    if (a === 'smsTxt') { need(3); return out(Object.assign({ ok: true }, await smsTxtGet(db))); }
    if (a === 'smsTxtSave') { need(3); return out(Object.assign({ ok: true }, await smsTxtSave(db, b))); }
    if (a === 'registerHook') { need(3);
      if (!env.SMS_USER || !env.SMS_PASS || !env.DL_HOOK_KEY) throw new Error('Worker noslēpumi SMS_USER, SMS_PASS, DL_HOOK_KEY nav iestatīti');
      const u = new URL(request.url), i = u.pathname.indexOf('/dl'), base = u.origin + (i > 0 ? u.pathname.slice(0, i) : ''), res = [];   // piem. https://vaitkevix.cloud/sh/api
      try {   // vecās (arī nepareizās) /dl/sms adreses noņem, lai nedublējas
        const old = await (await fetch(SMS_API + '/webhooks', { headers: { Authorization: gwAuth(env) } })).json();
        for (const w of (Array.isArray(old) ? old : [])) if (/\/dl\/sms/.test(w.url || '') && w.id) await fetch(SMS_API + '/webhooks/' + encodeURIComponent(w.id), { method: 'DELETE', headers: { Authorization: gwAuth(env) } });
      } catch (e) { console.error('webhooks', e); }
      for (const ev of ['sms:received', 'system:ping', 'sms:sent', 'sms:delivered', 'sms:failed']) { const r = await fetch(SMS_API + '/webhooks', { method: 'POST', headers: { Authorization: gwAuth(env), 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: base + '/dl/sms?key=' + encodeURIComponent(env.DL_HOOK_KEY), event: ev }) }); res.push(ev + ': ' + r.status); }
      return out({ ok: true, rezultats: res }); }
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) { return out(Object.assign({ ok: false, error: e.message || String(e) }, e.code ? { code: e.code } : {})); }
}
