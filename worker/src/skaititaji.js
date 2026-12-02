// SH | Skaitītāju nolasīšana — dzīvokļu skaitītāju reģistrs (skait_meter), rādījumi ml_skait (redzami arī Mājas lietā),
// AI no bildes nolasa sērijas nr. un rādījumu, imports no Excel/CSV. Tikai portāla sesija (admins vai perms.skait). © VAITKEVIX, SIA
import { aiContent, aiJson, aiLimit, imgPart } from './ai.js';
import { session } from './portal.js';
import { akey, uid, today, nowStr } from './util.js';
import * as foto from './foto.js';

const H = { 'Content-Type': 'application/json;charset=utf-8', 'Access-Control-Allow-Origin': '*' };
const out = (o) => new Response(JSON.stringify(o), { headers: H });
const DAILY = 1500;   // AI bilžu limits dienā visiem kopā (kv ai:skait:<datums>)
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
  '1) Sērijas numuru (serial). Ūdens skaitītājiem tas parasti ir 7–10 ciparu numurs tieši pie svītrkoda (virs vai zem tā) vai pie «Nr.», «No», «S/N». ' +
  'NAV sērijas numurs: tipa apstiprinājuma kods (piem. «SK 09-MI001-SMU007», «MI001», «PL…», «DE-…»), «M16»/«M21» (metroloģijas gads), CE zīme un tai blakus 4 cipari (paziņotā iestāde, piem. 1781), Q3/Q1/DN/R/H/V/ΔP/T vērtības, ražošanas gads, modeļa nosaukums (piem. JS2,5-03). ' +
  'Ja pie svītrkoda ir cipari — tie ir sērijas nr. Atgriez tikai to, kas redzams, bez atstarpēm ap defisēm.\n' +
  '2) Rādījumu (reading). Ūdens skaitītājam: melnie/baltie cipari ritenīšos = veseli m³, sarkanie ritenīši = decimāldaļa (parasti 3 sarkanie = 0,001 m³). ' +
  'Nolasi VISUS ritenīšus pēc kārtas no kreisās (arī sākuma nulles). Ja ritenītis ir starp diviem cipariem, ņem mazāko (izņemot pāreju 9→0 — tad 9). PĒDĒJAIS (labējais) sarkanais ritenītis griežas visu laiku — tam NEKAD neliec «?», vienmēr dod ciparu (mazāko no redzamajiem). Sarkano rādītāju ciparnīcas (×0,0001) neņem. ' +
  'Piemērs (izdomāts): melnie 0 0 1 2 8 | sarkanie 3 0 4/5 → "00128.304". Katru ritenīti lasi atsevišķi — neizdomā ciparus pēc citiem skaitītājiem. Ritenītis ar slīpu svītru «/» parasti ir 7 vai 1 pārejā. ' +
  'Uzlīme virs ciparnīcas kā «A-SK/07», «S-SK/05» NAV sērijas nr. (A = aukstais, S = siltais/karstais ūdens). Vāciņa krāsa: zils = cold, sarkans = hot. ' +
  'Siltummēram (LCD): galvenais enerģijas rādījums (MWh, kWh vai GJ) ar redzamo komatu. Elektrībai: kWh (ja vairāki tarifi — galvenais «1.8.0» vai kopējais).\n' +
  '3) Veidu: "cold" (aukstais ūdens, bieži zils korpuss/zila iezīme), "hot" (karstais ūdens, sarkans), "heat" (siltummērs), "el" (elektrība), "unknown". Ja ūdens, bet krāsa nav skaidra — "cold".\n' +
  '4) Ražotāju (brand), kas uzrakstīts uz skaitītāja (piem. Qundis, Sensus, Zenner, Apator, Diehl, Itron, Kamstrup), vai null.\n\n' +
  'Atgriez JSON: {"meter":true|false,"kind":"cold|hot|heat|el|unknown","brand":"… vai null","serial":"... vai null","reading":"cipari ar punktu kā decimālatdalītāju, piem. 00128.304, vai null","unit":"m3|kWh|MWh|GJ|null","confidence":0-100,"note":"īsi latviski, ja kaut kas traucē (atspīdums, nefokusā, nav redzams), citādi tukšs"}';

/* ---------- paraugi (mācīšanās): apstiprināti nolasījumi, ko rāda AI kā piemēru ----------
   kv skait:refs = [{id, img (R2 id), brand, kind, serial, reading, sbox, rbox, fix, t, kas}] — viens katram ražotājam+veidam, ne vairāk par REF_MAX */
const REF_MAX = 16;
const bkey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
async function refsGet(db) { const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind('skait:refs').first(); try { return JSON.parse((r && r.v) || '[]'); } catch (e) { return []; } }
const refsPut = (db, L) => db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind('skait:refs', JSON.stringify(L.slice(0, REF_MAX))).run();
const boxOk = (v) => Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number' && n >= 0 && n <= 1000) ? v.map(Math.round) : null;
async function refAdd(env, me, b) {
  const img = String(b.img || ''), serial = str(b.serial, 40), reading = String(b.reading == null ? '' : b.reading).replace(',', '.').trim();
  const kind = kindOf(b.kind), brand = str(b.brand, 30), fix = !!b.fix;
  if (!/^data:image\/jpeg;base64,/.test(img) || img.length > 6e5) throw new Error('Nav parauga bildes');
  if (nrk(serial).length < 5 || !/^\d+(\.\d+)?$/.test(reading) || !kind) return { ok: true, skip: 'nepilns' };
  const L = await refsGet(env.DB), key = bkey(brand) + '|' + kind, i = L.findIndex(x => bkey(x.brand) + '|' + x.kind === key);
  // tā paša tipa paraugs jau ir svaigs (< 3 d.) vai cilvēka apstiprināts — aizstāj tikai ar cilvēka labotu
  if (i !== -1 && !fix && (L[i].fix || Date.now() - (L[i].ts || 0) < 3 * 864e5)) return { ok: true, skip: 'ir' };   // cilvēka apstiprinātu neaizstāj ar automātisku
  const id = await foto.put(env, img, { adrese: 'Skaitītāju AI paraugs', datums: today() });
  if (!id) throw new Error('Bildi nevar saglabāt');
  const r = { id: uid(), img: id, brand, kind, serial, reading, sbox: boxOk(b.sbox), rbox: boxOk(b.rbox), fix, t: nowStr(), ts: Date.now(), kas: me.name };
  if (i !== -1) L.splice(i, 1);
  L.unshift(r); await refsPut(env.DB, L);
  return { ok: true, id: r.id };
}
const REFC = new Map();   // R2 bilžu kešs šajā izolātā
async function refImg(env, id) {
  if (REFC.has(id)) return REFC.get(id);
  const o = env.FOTO && await env.FOTO.get(id); if (!o) return null;
  const u8 = new Uint8Array(await o.arrayBuffer()); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  const d = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: btoa(s) } };
  if (REFC.size > 40) REFC.clear(); REFC.set(id, d); return d;
}
// labākie paraugi: tas pats ražotājs (+2), tas pats veids (+1); bez mājiena — jaunākie dažādi
async function refParts(env, hint, n, boxes) {
  try {
    const L = await refsGet(env.DB); if (!L.length) return [];
    const hb = bkey(hint && hint.brand), hk = kindOf(hint && hint.kind);
    const sc = (x) => (hb && bkey(x.brand) === hb ? 2 : 0) + (hk && x.kind === hk ? 1 : 0) + (x.fix ? 0.5 : 0);
    const pick = L.map((x, i) => ({ x, s: sc(x) - i / 1000 })).sort((a, b) => b.s - a.s).slice(0, n).map(o => o.x);
    const parts = [];
    for (const r of pick) {
      const im = await refImg(env, r.img); if (!im) continue;
      const ans = { meter: true, kind: r.kind, brand: r.brand || null, serial: r.serial, reading: r.reading };
      if (boxes) { ans.serial_box = r.sbox; ans.reading_box = r.rbox; }
      parts.push({ type: 'text', text: 'PARAUGS ' + (parts.length / 3 + 1) + ' (cilvēks apstiprinājis, ka atbilde ir pareiza' + (r.brand ? '; ' + r.brand : '') + '):' }, im,
        { type: 'text', text: 'Pareizā atbilde paraugam: ' + JSON.stringify(ans) });
    }
    if (parts.length) parts.push({ type: 'text', text: 'Tagad nolasi ŠO bildi (paraugi tikai rāda, kur šāda tipa skaitītājam atrodas sērijas nr. un rādījums — cipari šajā bildē būs citi):' });
    return parts;
  } catch (e) { return []; }
}

/* žurnāls diagnostikai: kv skait:ailog (pēdējie 40) + bilde R2 skaitai/<laiks>.jpg */
async function aiLog(env, me, img, res, err, ms, model) {
  try {
    const t = nowStr(), key = 'skaitai/' + Date.now() + '.jpg', m = /^data:image\/\w+;base64,(.+)$/s.exec(img);
    if (m && env.FOTO) await env.FOTO.put(key, Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)), { httpMetadata: { contentType: 'image/jpeg' } });
    const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind('skait:ailog').first();
    let L = []; try { L = JSON.parse((r && r.v) || '[]'); } catch (e) {}
    L.unshift({ t, kas: me && me.name, model, kb: Math.round(img.length * 0.75 / 1024), ms, key, err: err || undefined, res: res || undefined });
    await env.DB.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind('skait:ailog', JSON.stringify(L.slice(0, 40))).run();
  } catch (e) {}
}

// viens AI izsaukums ar 30 s taimautu
async function aiCall(env, img, model, refs) {
  const raw = await Promise.race([aiContent(env, [{ type: 'text', text: PROMPT }, ...(refs || []), imgPart(img)], 800, SYS, model),
    new Promise((_, no) => setTimeout(() => no(new Error('AI neatbildēja 30 s laikā (' + model + ')')), 30000))]);
  return { raw: String(raw), j: aiJson(raw) || {} };
}
// cipari sakrīt vai atšķiras ne vairāk kā par 1 (aizstāts / iztrūkst / lieks cipars)
function near(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0, k = 0, d = 0;
  while (i < a.length && k < b.length) {
    if (a[i] === b[k]) { i++; k++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) k++; else { i++; k++; }
  }
  return d + (a.length - i) + (b.length - k) <= 1;
}
// Jauktais režīms (kv skait:model = 'mix', noklusējums): vispirms lētais Haiku; ja tā sērijas nr. droši atbilst
// tieši vienam šī objekta skaitītājam un rādījums ir bez «?», pietiek; citādi to pašu bildi nolasa Sonnet.
async function aiRead(env, b, me) {
  const img = String(b.img || '');
  if (img.length > 5e6) throw new Error('Bilde par lielu');
  await aiLimit(env.DB, 'skait', DAILY);
  const kvm = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind('skait:model').first();
  const CHEAP = 'claude-haiku-5-5', GOOD = 'claude-sonnet-5-5';
  // q=good: ātrā režīma fona nolasīšana (lietotājs negaida) — uzreiz precīzākais modelis
  const mode = b.q === 'good' ? GOOD : (kvm && /^(mix|claude-[\w-]+)$/.test(kvm.v) && kvm.v) || env.SKAIT_MODEL || 'mix';
  // zināmie sērijas nr.: objekta skaitītāji no D1 + lietotnes atsūtītie (testa vidē)
  const known = new Set((Array.isArray(b.sns) ? b.sns.slice(0, 500) : []).map(x => String(x || '').slice(0, 40)).filter(x => nrk(x).length >= 5));
  if (b.anorm) (await all(env.DB, 'SELECT nr FROM skait_meter WHERE anorm = ? AND aktivs = 1', str(b.anorm, 200))).forEach(x => known.add(x.nr));
  const t0 = Date.now(), steps = [], refs = await refParts(env, b.hint, 2, false);
  let j = null, used = '', fixedSn = '';
  try {
    if (mode === 'mix') {
      const h = await aiCall(env, img, CHEAP, refs); steps.push({ m: CHEAP, ms: Date.now() - t0, res: h.raw.slice(0, 300) });
      const k = nrk(h.j.serial); let hits = k.length >= 5 ? [...known].filter(x => near(nrk(x), k)) : [];
      // telefons pats (OCR) jau atpazina reģistrā esošu nr. — ja Haiku nr. nesalasīja vai salasīja līdzīgi, ticam telefonam
      const seen = str(b.seen, 40); if (seen && known.has(seen) && (!k || near(nrk(seen), k))) hits = [seen];
      const okRead = /^\d+(\.\d+)?$/.test(String(h.j.reading == null ? '' : h.j.reading).replace(',', '.'));
      if (h.j.meter && hits.length === 1 && okRead) { j = h.j; used = CHEAP; fixedSn = hits[0]; }
      else {
        const t1 = Date.now(), g = await aiCall(env, img, GOOD, refs); j = g.j; used = GOOD;
        steps.push({ m: GOOD, ms: Date.now() - t1, why: !h.j.meter ? 'nav skaitītāja' : !hits.length ? 'nr. nav zināms' : hits.length > 1 ? 'vairāki līdzīgi nr.' : 'rādījums neskaidrs', res: g.raw.slice(0, 300) });
      }
    } else { const g = await aiCall(env, img, mode, refs); j = g.j; used = mode; steps.push({ m: mode, ms: Date.now() - t0, res: g.raw.slice(0, 300) }); }
  } catch (e) { await aiLog(env, me, img, steps, String(e.message || e), Date.now() - t0, mode); throw e; }
  if (refs.length) steps.push({ refs: (refs.length - 1) / 3 });
  await aiLog(env, me, img, steps, null, Date.now() - t0, used);
  return {
    meter: !!j.meter, kind: ['cold', 'hot', 'heat', 'el'].indexOf(j.kind) !== -1 ? j.kind : '',
    serial: fixedSn || (j.serial ? String(j.serial).replace(/[^\w\s\-\/?]/g, '').trim().slice(0, 40) : ''),
    reading: j.reading != null ? String(j.reading).replace(',', '.').replace(/[^\d.?]/g, '').slice(0, 20) : '',
    brand: str(j.brand, 30), unit: String(j.unit || '').slice(0, 6), conf: Math.max(0, Math.min(100, Math.round(+j.confidence || 0))), note: String(j.note || '').slice(0, 200), ms: Date.now() - t0, model: used
  };
}

/* ---------- tiešā skenēšana: lēti Haiku kadri ik ~1,5 s, ar vietu, kur bildē ir nr. un rādījums ---------- */
const LIVE_DAILY = 6000;   // kadri dienā visiem kopā (~0,02 c katrs)
const LIVE_PROMPT = 'Telefona kameras kadrs. Ja tajā ir ūdens/siltuma/elektrības skaitītājs, nolasi:\n' +
  '- serial: sērijas nr. (parasti 7–10 cipari pie svītrkoda vai «Nr.»; NAV tipa kods kā «SK 09-MI001-SMU007», «CH-MI001-07004», M16/M23, CE 1259, Q3, gads, modelis, uzlīme «A-SK/07»);\n' +
  '- kind: zils vāciņš vai uzlīme «A-…» = cold, sarkans vāciņš vai «S-…» = hot;\n' +
  '- reading: rādījums no ritenīšiem (melnie = veseli m³, sarkanie = decimāldaļa; visi ritenīši pēc kārtas; starp cipariem — mazākais; neskaidru ciparu aizstāj ar «?»); siltumam/elektrībai — galvenais LCD rādījums;\n' +
  '- brand: ražotājs, kas uzrakstīts uz skaitītāja (Qundis, Sensus, Zenner, Apator…), vai null;\n' +
  '- serial_box un reading_box: taisnstūris [x0,y0,x1,y1] skalā 0–1000 attiecībā pret bildes platumu un augstumu, vai null.\n' +
  'Atgriez TIKAI JSON: {"meter":true|false,"kind":"cold|hot|heat|el|unknown","brand":"…|null","serial":"…|null","reading":"NNNNN.NNN|null","serial_box":[..]|null,"reading_box":[..]|null}';
async function liveRead(env, b) {
  const img = String(b.img || '');
  if (img.length > 1.5e6) throw new Error('Kadrs par lielu');
  await aiLimit(env.DB, 'skaitlive', LIVE_DAILY);
  const known = new Set((Array.isArray(b.sns) ? b.sns.slice(0, 500) : []).map(x => String(x || '').slice(0, 40)).filter(x => nrk(x).length >= 5));
  if (b.anorm) (await all(env.DB, 'SELECT nr FROM skait_meter WHERE anorm = ? AND aktivs = 1', str(b.anorm, 200))).forEach(x => known.add(x.nr));
  const t0 = Date.now(), refs = await refParts(env, b.hint, 1, true);
  const raw = await Promise.race([aiContent(env, [{ type: 'text', text: LIVE_PROMPT }, ...refs, imgPart(img)], 300, SYS, 'claude-haiku-5-5'),
    new Promise((_, no) => setTimeout(() => no(new Error('AI neatbildēja')), 15000))]);
  const j = aiJson(raw) || {};
  const k = nrk(j.serial), hits = k.length >= 5 ? [...known].filter(x => near(nrk(x), k)) : [];
  const box = boxOk;
  const reading = j.reading != null ? String(j.reading).replace(',', '.').replace(/[^\d.?]/g, '').slice(0, 20) : '';
  try {   // īss žurnāls bez bildēm: kv skait:livelog (pēdējie 60)
    const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind('skait:livelog').first(); let L = []; try { L = JSON.parse((r && r.v) || '[]'); } catch (e) {}
    L.unshift({ t: nowStr(), ms: Date.now() - t0, s: j.serial || '', hit: hits.length === 1 ? hits[0] : '', r: reading, sb: !!j.serial_box, rb: !!j.reading_box, ref: refs.length ? 1 : 0 });
    await env.DB.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind('skait:livelog', JSON.stringify(L.slice(0, 60))).run();
  } catch (e) {}
  return { ok: true, meter: !!j.meter, brand: str(j.brand, 30), kind: ['cold', 'hot', 'heat', 'el'].indexOf(j.kind) !== -1 ? j.kind : '',
    serial: hits.length === 1 ? hits[0] : (j.serial ? String(j.serial).slice(0, 40) : ''), matched: hits.length === 1,
    reading, readingOk: /^\d+(\.\d+)?$/.test(reading), sbox: box(j.serial_box), rbox: box(j.reading_box), ms: Date.now() - t0 };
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
    if (a === 'read') return out(Object.assign({ ok: true }, await aiRead(env, b, me)));
    if (a === 'live') return out(await liveRead(env, b));
    if (a === 'ref') return out(await refAdd(env, me, b));
    if (a === 'refs') return out({ ok: true, refs: (await refsGet(db)).map(r => Object.assign({}, r, { src: foto.API + '/img?id=' + r.img + '&sz=w400' })) });
    if (a === 'refdel') { if (!adm) throw new Error('Tikai admins'); const L = (await refsGet(db)).filter(r => r.id !== str(b.id, 40)); await refsPut(db, L); return out({ ok: true }); }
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
