// SH | Skaitītāju nolasīšana — dzīvokļu skaitītāju reģistrs (skait_meter), rādījumi ml_skait (redzami arī Mājas lietā),
// AI no bildes nolasa sērijas nr. un rādījumu, imports no Excel/CSV. Tikai portāla sesija (admins vai perms.skait). © VAITKEVIX, SIA
import { aiContent, aiJson, aiLimit, imgPart } from './ai.js';
import { session } from './portal.js';
import { akey, uid, today, nowStr } from './util.js';
import * as foto from './foto.js';

const H = { 'Content-Type': 'application/json;charset=utf-8', 'Access-Control-Allow-Origin': '*' };
const out = (o) => new Response(JSON.stringify(o), { headers: H });
const DAILY = 400;   // AI bilžu limits dienā visiem kopā (kv ai:skait:<datums>)
const KIND = { cold: 'Aukstais ūdens (m³)', hot: 'Karstais ūdens (m³)', heat: 'Siltums (MWh)', el: 'Elektrība (kWh)' };   // ml_skait.veids = Mājas lietas SK_VEIDI
const nrk = (s) => String(s || '').replace(/\D/g, '');
const str = (s, n) => String(s == null ? '' : s).trim().slice(0, n || 100);
const lvDate = (d) => d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) : '';
const monthStart = () => today().slice(0, 8) + '01';
const all = async (db, q, ...a) => (await db.prepare(q).bind(...a).all()).results || [];

function kindOf(v) {
  const s = String(v || '').toLowerCase();
  if (/^(cold|hot|heat|el)$/.test(s)) return s;
  if (/auk|ūa|aū|cold|хол|ūdens auk/.test(s)) return 'cold';
  if (/kar|kū|hot|гор/.test(s)) return 'hot';
  if (/silt|heat|тепл|mwh|gj/.test(s)) return 'heat';
  if (/elek|kwh|элек/.test(s)) return 'el';
  return '';
}
function parseDate(v) {
  const s = String(v || '').trim(); let m;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) return m[1] + '-' + m[2] + '-' + m[3];
  if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(s))) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  if (/^\d{5}(\.\d+)?$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 864e5); return d.toISOString().slice(0, 10); }   // Excel datuma skaitlis
  return '';
}
const num = (v) => { const n = +String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.'); return String(v == null ? '' : v).trim() !== '' && isFinite(n) ? n : null; };

/* ---------- AI nolasīšana ---------- */
const SYS = 'Tu nolasi ūdens, siltuma un elektrības skaitītājus no telefona bildēm. Atbildi TIKAI ar JSON, bez paskaidrojumiem. ' +
  'Nekad neizdomā ciparus: ja cipars nav skaidri salasāms, liec "?" tā vietā un samazini confidence.';
const PROMPT = 'Bildē (iespējams) ir skaitītājs. Nolasi:\n' +
  '1) Sērijas numuru — parasti uz korpusa vai ciparnīcas pie «Nr.», «No», «S/N», zem svītrkoda vai uz plombas. Ja ir vairāki numuri, ņem garāko ražotāja sērijas nr. (nevis DN, Q3, gadu vai standartu). Saglabā defises un atstarpes kā redzams.\n' +
  '2) Rādījumu. Ūdens skaitītājam: melnie/baltie cipari ritenīšos = veseli m³, sarkanie ritenīši vai sarkanās rādītāju ciparnīcas = decimāldaļa (×0,1; ×0,01; ×0,001). Ja ritenītis ir starp diviem cipariem, ņem mazāko. Siltummēram (LCD): galvenais enerģijas rādījums (MWh, kWh vai GJ) ar redzamo komatu. Elektrībai: kWh (ja vairāki tarifi — T1+T2 kopā vai galvenais «1.8.0»).\n' +
  '3) Veidu: "cold" (aukstais ūdens, bieži zils), "hot" (karstais ūdens, bieži sarkans), "heat" (siltummērs), "el" (elektrība), "unknown".\n\n' +
  'Atgriez JSON: {"meter":true|false,"kind":"cold|hot|heat|el|unknown","serial":"... vai null","reading":"cipari ar punktu kā decimālatdalītāju, piem. 00123.456, vai null","unit":"m3|kWh|MWh|GJ|null","confidence":0-100,"note":"īsi latviski, ja kaut kas traucē (atspīdums, nefokusā, nav redzams), citādi tukšs"}';

async function aiRead(env, b) {
  const img = String(b.img || '');
  if (img.length > 5e6) throw new Error('Bilde par lielu');
  await aiLimit(env.DB, 'skait', DAILY);
  const t0 = Date.now();
  const raw = await aiContent(env, [imgPart(img), { type: 'text', text: PROMPT }], 600, SYS, env.SKAIT_MODEL || 'claude-sonnet-5-5');
  const j = aiJson(raw) || {};
  return {
    meter: !!j.meter, kind: ['cold', 'hot', 'heat', 'el'].indexOf(j.kind) !== -1 ? j.kind : '',
    serial: j.serial ? String(j.serial).replace(/[^\w\s\-\/?]/g, '').trim().slice(0, 40) : '',
    reading: j.reading != null ? String(j.reading).replace(',', '.').replace(/[^\d.?]/g, '').slice(0, 20) : '',
    unit: String(j.unit || '').slice(0, 6), conf: Math.max(0, Math.min(100, Math.round(+j.confidence || 0))), note: String(j.note || '').slice(0, 200), ms: Date.now() - t0
  };
}

/* ---------- dati ---------- */
async function boot(db) {
  const ms = monthStart();
  const objs = await all(db, 'SELECT o.anorm, o.adrese, COUNT(m.id) n FROM objects o LEFT JOIN skait_meter m ON m.anorm = o.anorm AND m.aktivs = 1 GROUP BY o.anorm ORDER BY o.adrese');
  const rd = await all(db, 'SELECT m.anorm, COUNT(DISTINCT s.mid) r, SUM(CASE WHEN s.piezime != \'\' THEN 1 ELSE 0 END) p FROM ml_skait s JOIN skait_meter m ON m.id = s.mid AND m.aktivs = 1 WHERE s.datums >= ? GROUP BY m.anorm', ms);
  const na = await all(db, 'SELECT m.anorm, COUNT(*) n FROM skait_noacc x JOIN skait_meter m ON m.id = x.mid AND m.aktivs = 1 WHERE x.men = ? GROUP BY m.anorm', ms.slice(0, 7));
  const R = Object.fromEntries(rd.map(x => [x.anorm, x])), N = Object.fromEntries(na.map(x => [x.anorm, x.n]));
  return { month: ms.slice(0, 7), objects: objs.map(o => ({ id: o.anorm, addr: o.adrese, n: o.n, r: (R[o.anorm] || {}).r || 0, p: ((R[o.anorm] || {}).p || 0) + (N[o.anorm] || 0) })) };
}

async function objData(db, an) {
  const o = await db.prepare('SELECT anorm, adrese FROM objects WHERE anorm = ?').bind(an).first();
  if (!o) throw new Error('Objekts nav atrasts');
  const ms = monthStart(), from = (+ms.slice(0, 4) - 1) + ms.slice(4);
  const meters = await all(db, 'SELECT id, dz, veids, nr, vieta, statuss, jauns_nr FROM skait_meter WHERE anorm = ? AND aktivs = 1', an);
  const rows = await all(db, 'SELECT s.id, s.mid, s.datums, s.radijums, s.piezime, s.kas, s.laiks FROM ml_skait s JOIN skait_meter m ON m.id = s.mid WHERE m.anorm = ? AND m.aktivs = 1 AND s.datums >= ? ORDER BY s.datums, s.laiks', an, from);
  const na = new Set((await all(db, 'SELECT x.mid FROM skait_noacc x JOIN skait_meter m ON m.id = x.mid WHERE m.anorm = ? AND x.men = ?', an, ms.slice(0, 7))).map(x => x.mid));
  const by = {}; rows.forEach(r => (by[r.mid] = by[r.mid] || []).push(r));
  return {
    id: o.anorm, addr: o.adrese, month: ms.slice(0, 7),
    meters: meters.map(m => {
      const h = by[m.id] || [], before = h.filter(r => r.datums < ms), cur = h.filter(r => r.datums >= ms).pop() || null, prev = before[before.length - 1] || null;
      let avg = null;
      if (before.length >= 2) { const a = before[0], z = prev, days = (Date.parse(z.datums) - Date.parse(a.datums)) / 864e5; if (days >= 25 && z.radijums >= a.radijums) avg = Math.round((z.radijums - a.radijums) / days * 30.4 * 1000) / 1000; }
      return { id: m.id, apt: m.dz, kind: m.veids, sn: m.nr, place: m.vieta, statuss: m.statuss, jaunsNr: m.jauns_nr, noacc: na.has(m.id),
        prev: prev ? prev.radijums : null, prevDate: prev ? lvDate(prev.datums) : '', avg,
        cur: cur ? { id: cur.id, val: cur.radijums, note: cur.piezime, kas: cur.kas, laiks: cur.laiks } : null };
    })
  };
}

async function save(env, me, b) {
  const db = env.DB, m = await db.prepare('SELECT m.*, o.adrese FROM skait_meter m JOIN objects o ON o.anorm = m.anorm WHERE m.id = ?').bind(str(b.mid, 40)).first();
  if (!m) throw new Error('Skaitītājs nav atrasts');
  const val = num(b.val); if (val == null || val < 0) throw new Error('Nav rādījuma');
  const id = /^[\w-]{6,40}$/.test(String(b.cid || '')) ? 'sk-' + b.cid : uid();
  if (await db.prepare('SELECT 1 FROM ml_skait WHERE id = ?').bind(id).first()) return { ok: true, id, dup: true };   // atkārtota sūtīšana no rindas
  const d = today(), note = str(b.note, 300);
  let ids = [];
  if (/^data:image\/(jpeg|png|webp);base64,/.test(String(b.img || '')) && env.FOTO) ids = await foto.putMany(env, [b.img], { adrese: 'Skaitītājs · ' + m.adrese + ' dz. ' + m.dz, datums: d });
  const st = [db.prepare('INSERT INTO ml_skait (id, anorm, veids, nr, datums, radijums, foto, kas, laiks, dz, mid, piezime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, m.anorm, KIND[m.veids] || m.veids, m.nr, d, val, ids.join(','), me.name, nowStr(), m.dz, m.id, note),
    db.prepare('DELETE FROM skait_noacc WHERE mid = ? AND men = ?').bind(m.id, d.slice(0, 7))];
  if (str(b.newSn, 40)) st.push(db.prepare('UPDATE skait_meter SET statuss = \'nomainits\', jauns_nr = ? WHERE id = ?').bind(str(b.newSn, 40), m.id));
  await db.batch(st);
  return { ok: true, id };
}

async function addMeter(db, me, b) {
  const o = await db.prepare('SELECT anorm FROM objects WHERE anorm = ?').bind(str(b.anorm, 200)).first();
  if (!o) throw new Error('Objekts nav atrasts');
  const kind = kindOf(b.kind), nr = str(b.nr, 40), dz = str(b.dz, 12);
  if (!kind) throw new Error('Izvēlieties veidu'); if (!dz) throw new Error('Ievadiet dzīvokli'); if (nrk(nr).length < 3) throw new Error('Ievadiet sērijas nr.');
  const ex = await db.prepare('SELECT m.dz, o.adrese FROM skait_meter m JOIN objects o ON o.anorm = m.anorm WHERE m.nrk = ? AND m.aktivs = 1').bind(nrk(nr)).first();
  if (ex) throw new Error('Šāds sērijas nr. jau ir: ' + ex.adrese + ', dz. ' + ex.dz);
  const id = uid();
  await db.prepare('INSERT INTO skait_meter (id, anorm, dz, veids, nr, nrk, vieta, kas, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, o.anorm, dz, kind, nr, nrk(nr), str(b.vieta, 60), me.name, nowStr()).run();
  return { ok: true, meter: { id, apt: dz, kind, sn: nr, place: str(b.vieta, 60), prev: null, prevDate: '', avg: null, cur: null, noacc: false } };
}

async function importRows(db, me, b) {
  const rows = Array.isArray(b.rows) ? b.rows.slice(0, 20000) : [];
  const objs = await all(db, 'SELECT anorm, adrese FROM objects'), A = {};
  objs.forEach(o => { A[akey(o.adrese)] = o.anorm; });
  const have = new Set((await all(db, 'SELECT nrk FROM skait_meter WHERE aktivs = 1')).map(x => x.nrk));
  const noAddr = {}, bad = [], st = []; let added = 0, skipped = 0, readings = 0;
  rows.forEach((r, i) => {
    const an = A[akey(r.adrese)], kind = kindOf(r.veids), nr = str(r.nr, 40), k = nrk(nr), dz = str(r.dz, 12);
    if (!an) { noAddr[str(r.adrese, 120)] = (noAddr[str(r.adrese, 120)] || 0) + 1; return; }
    if (!kind || k.length < 3 || !dz) { if (bad.length < 20) bad.push({ rinda: i + 2, iemesls: !kind ? 'veids' : !dz ? 'dzīvoklis' : 'sērijas nr.' }); return; }
    if (have.has(k)) { skipped++; return; }
    have.add(k); added++;
    const id = uid();
    st.push(db.prepare('INSERT INTO skait_meter (id, anorm, dz, veids, nr, nrk, vieta, kas, laiks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, an, dz, kind, nr, k, str(r.vieta, 60), 'Imports · ' + me.name, nowStr()));
    const v = num(r.radijums), d = parseDate(r.datums);
    if (v != null && d) { readings++; st.push(db.prepare('INSERT INTO ml_skait (id, anorm, veids, nr, datums, radijums, foto, kas, laiks, dz, mid, piezime) VALUES (?, ?, ?, ?, ?, ?, \'\', ?, ?, ?, ?, \'\')').bind(uid(), an, KIND[kind], nr, d, v, 'Imports', nowStr(), dz, id)); }
  });
  if (!b.dry) for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
  return { ok: true, dry: !!b.dry, added, skipped, readings, noAddr: Object.entries(noAddr).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([a, n]) => ({ adrese: a, n })), bad };
}

export async function skaitApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: Object.assign({ 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }, H) });
  if (request.method !== 'POST') return out({ ok: false, error: 'POST' });
  try {
    const me = await session(env, url.searchParams.get('t') || '');
    const p = (me && me.perms) || {}, adm = p.portal === 'admin' || p.skait === 'admin';
    if (!me || me.company || !(p.skait || adm)) return out({ ok: false, code: 'login', error: 'Ienāciet portālā vaitkevix.cloud/sh (skaitītājus pagaidām var tikai admins)' });
    let b = {}; try { b = JSON.parse(await request.text() || '{}'); } catch (e) {}
    const db = env.DB, a = b.action;
    if (a === 'read') return out(Object.assign({ ok: true }, await aiRead(env, b)));
    if (a === 'boot') return out(Object.assign({ ok: true, me: { name: me.name, admin: adm } }, await boot(db)));
    if (a === 'obj') return out(Object.assign({ ok: true }, await objData(db, str(b.anorm, 200))));
    if (a === 'save') return out(await save(env, me, b));
    if (a === 'add') return out(await addMeter(db, me, b));
    if (a === 'noacc') {
      const m = await db.prepare('SELECT id FROM skait_meter WHERE id = ?').bind(str(b.mid, 40)).first(); if (!m) throw new Error('Skaitītājs nav atrasts');
      const mm = today().slice(0, 7);
      if (b.on) await db.prepare('INSERT OR REPLACE INTO skait_noacc (mid, men, kas, laiks) VALUES (?, ?, ?, ?)').bind(m.id, mm, me.name, nowStr()).run();
      else await db.prepare('DELETE FROM skait_noacc WHERE mid = ? AND men = ?').bind(m.id, mm).run();
      return out({ ok: true });
    }
    if (a === 'import') { if (!adm) throw new Error('Importēt var tikai admins'); return out(await importRows(db, me, b)); }
    return out({ ok: false, error: 'Nezināma darbība' });
  } catch (e) {
    return out({ ok: false, error: String((e && e.message) || e) });
  }
}
