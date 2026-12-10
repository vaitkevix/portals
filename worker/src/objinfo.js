// SH | Objekta kartīte administrēšanā: viss par objektu vienuviet — algas pa amatiem, Darba laiks (kods, vajadzība, darbinieki),
// Personāla darbinieki, klients, grafiki. Algas izmanto Personāls (piedāvājums pieņemot darbā). © VAITKEVIX
import { anorm, kvSet } from './util.js';

const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const first = (db, sql, ...a) => db.prepare(sql).bind(...a).first();
const GRAF = [['pl', 'pl_obj', 'Zāles pļaušana'], ['logi', 'logi_obj', 'Logu mazgāšana'], ['darz', 'darz_obj', 'Dārzniecība'], ['stav', 'stav_obj', 'Pazemes stāvvietas'], ['sniegs', 'sniegs_obj', 'Sniega tīrīšana']];
/* Pakalpojumi: karogs obj_info → lietotne, kurā objekts redzams */
export const SVC = { pazemes: ['stav_obj', 'stav_visit', 'Pazemes stāvvieta', 'stav'], zale: ['pl_obj', 'pl_visit', 'Zāliens (pļaušana)', 'pl'], logi: ['logi_obj', 'logi_visit', 'Logu mazgāšana', 'logi'],
  darz: ['darz_obj', 'darz_visit', 'Dārzniecība', 'darz'], sniegs: ['sniegs_obj', 'sniegs_visit', 'Sniega tīrīšana', 'sniegs'] };
const IP = ['stavi', 'kapnu', 'lifti', 'dzivokli'];
/* Pakalpojuma ieslēgšana kā vaicājumu saraksts (masveidam — batch) */
function svcStmts(db, k, key, on) {
  const [tbl, vis] = SVC[key];
  const st = [db.prepare('INSERT INTO obj_info (anorm, ' + key + ') VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET ' + key + ' = excluded.' + key).bind(k, on ? 1 : 0)];
  if (!on) st.push(db.prepare('UPDATE ' + tbl + ' SET aktivs = 0 WHERE anorm = ?').bind(k),
    db.prepare('DELETE FROM ' + vis + " WHERE anorm = ? AND statuss = 'plan'" + (vis === 'pl_visit' ? '' : " AND avots != 'pieteikums'")).bind(k));   // pl_visit nav kolonnas avots
  return st;
}
async function setSvc(db, k, key, on) {
  const [tbl, vis] = SVC[key];
  await db.prepare('INSERT INTO obj_info (anorm, ' + key + ') VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET ' + key + ' = excluded.' + key).bind(k, on ? 1 : 0).run();
  if (!on) {   // nav pakalpojuma → objekts pazūd no lietotnes, grafiks apturēts (vēsture paliek)
    await db.prepare('UPDATE ' + tbl + ' SET aktivs = 0 WHERE anorm = ?').bind(k).run().catch(() => 0);
    await db.prepare('DELETE FROM ' + vis + " WHERE anorm = ? AND statuss = 'plan' AND avots != 'pieteikums'").bind(k).run()
      .catch(() => db.prepare('DELETE FROM ' + vis + " WHERE anorm = ? AND statuss = 'plan'").bind(k).run().catch(() => 0));
  }
}
/* Sinhronizācija ar Mājas lietu: objekts, kura vairs nav `objects` (izņemts), visās lietotnēs kļūst neaktīvs un
   tā ieplānotie automātiskie darbi pazūd. Vēsture (izpildītie darbi, atzīmes) paliek. Sargs: ja objektu saraksts
   ir aizdomīgi mazs (tukšs/salūzis), neko nedara. */
export async function orphanSweep(db) {
  const n = (await first(db, 'SELECT COUNT(*) n FROM objects').catch(() => null) || {}).n || 0; if (n < 20) return { skip: n };
  const NOT = ' AND anorm NOT IN (SELECT anorm FROM objects)', st = [db.prepare('UPDATE dl_obj SET aktivs = 0 WHERE aktivs = 1' + NOT)];
  for (const [tbl] of Object.values(SVC)) st.push(db.prepare('UPDATE ' + tbl + ' SET aktivs = 0 WHERE aktivs = 1' + NOT));
  let r = 0; for (const s of st) r += ((await s.run().catch(() => null)) || { meta: {} }).meta.changes || 0;
  for (const [, vis] of Object.values(SVC)) {
    const q = 'DELETE FROM ' + vis + " WHERE statuss = 'plan'" + NOT;
    r += ((await db.prepare(q + " AND avots != 'pieteikums'").run().catch(() => db.prepare(q).run().catch(() => null))) || { meta: {} }).meta.changes || 0;
  }
  return { changes: r };
}
/* Mājas lieta → lietotnes (Pļaušana, Logi, Dārzniecība, Stāvvietas, Sniegs): pakalpojuma atzīme obj_info.<atslēga> (SVC) ir vienīgais avots.
   1) atzīmēts objekts bez *_obj ieraksta → izveido (aktīvs, noklusējumi; parādās lietotnē, kad Mājas lietā aizpilda pakalpojuma laukus — svcFilled;
      Sniegam brigade='' = «nepiešķirts maršrutam», maršrutus neaiztiek);
   2) atzīme noņemta → aktivs = 0 un ieplānotie automātiskie izbraukumi pazūd (vēsture, izpildes, pieteikumi paliek — nekas netiek dzēsts);
   3) atzīme tikko ieslēgta (nav iepriekšējā momentuzņēmumā kv svc:snap:<atslēga>) un ieraksts neaktīvs → atkal aktīvs ar saglabātajiem iestatījumiem.
   Esošos iestatījumus nemaina. Sargs: objektu < 20 → neko nedara. only — tikai viena atslēga (masveida darbībai). */
export async function svcSync(db, only) {
  const n = (await first(db, 'SELECT COUNT(*) n FROM objects').catch(() => null) || {}).n || 0; if (n < 20) return { skip: n };
  const run = async (q, ...a) => ((await db.prepare(q).bind(...a).run().catch(() => null)) || { meta: {} }).meta.changes || 0;
  const out = {};
  for (const key of Object.keys(SVC)) {
    if (only && key !== only) continue;
    const [T, V] = SVC[key], r = out[key] = { created: 0, off: 0, on: 0, visits: 0 };
    const ON = 'SELECT anorm FROM obj_info WHERE ' + key + ' = 1', NOTON = ' AND anorm NOT IN (' + ON + ')';
    r.created = await run('INSERT INTO ' + T + ' (anorm, aktivs) SELECT anorm, 1 FROM obj_info WHERE ' + key + ' = 1 AND anorm IN (SELECT anorm FROM objects) AND anorm NOT IN (SELECT anorm FROM ' + T + ')');
    const cur = (await all(db, ON + ' AND anorm IN (SELECT anorm FROM objects)').catch(() => [])).map(x => x.anorm), sk = 'svc:snap:' + key;
    const snapRow = await first(db, 'SELECT v FROM kv WHERE k = ?', sk).catch(() => null), snap = snapRow ? new Set(pj(snapRow.v, [])) : null;
    if (snap) for (const k of cur) if (!snap.has(k)) r.on += await run('UPDATE ' + T + ' SET aktivs = 1 WHERE aktivs = 0 AND anorm = ?', k);
    r.off = await run('UPDATE ' + T + ' SET aktivs = 0 WHERE aktivs = 1' + NOTON);
    if (r.off) r.visits = await run('DELETE FROM ' + V + " WHERE statuss = 'plan'" + NOTON + ' AND anorm IN (SELECT anorm FROM ' + T + ' WHERE aktivs = 0)' + " AND avots != 'pieteikums'");
    await kvSet(db, sk, cur).run();
  }
  return out;
}
const pj = (s, d) => { try { return JSON.parse(s || '') || d; } catch (e) { return d; } };

/** Visas objektu algas: { anorm: [{ amats, alga, slodze }] } */
export async function allAlgas(db) {
  const o = {}; (await all(db, "SELECT anorm, algas FROM obj_info WHERE algas != '[]'").catch(() => [])).forEach(r => o[r.anorm] = pj(r.algas, [])); return o;
}


/* ---------- Pakalpojumu dati — labo TIKAI Mājas lietā (Objekts → Pakalpojumi). Fiziski glabājas lietotnes tabulā (*_obj),
 * bet lietotnes saveObj šos laukus nemaina (mlKeep). Lietotnē objekts redzams tikai, ja lauki aizpildīti (svcFilled SQL). ---------- */
const pjo = (v) => { try { const o = JSON.parse(v || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } };
const clampN = (v, a, b) => { const n = +String(v == null ? '' : v).replace(',', '.'); return isFinite(n) && n > 0 ? Math.min(b, Math.max(a, n)) : 0; };
export const S_TEH = ['Traktors', 'Frontālais iekrāvējs', 'Mini traktors', 'Ar rokām'];
export const L_KAS = ['Uzkopēja', 'Brigāde', 'Katošana', 'Alpīnisti'];
/** SQL nosacījums lietotnes sarakstam (alias s/p): objekts parādās tikai ar aizpildītiem ML laukiem */
export const svcFilled = { zale: (a) => a + '.m2 > 0', logi: (a) => a + '.qty > 0', pazemes: (a) => a + '.qty > 0',
  sniegs: (a) => "COALESCE(json_extract(" + a + ".dati, '$.tehnika'), '') != ''", darz: (a) => "COALESCE(json_array_length(json_extract(" + a + ".dati, '$.zonas')), 0) > 0" };
/** Mājas lietai: pakalpojumu lauki no *_obj → { zale: { m2, reizes }, logi: { qty, reizes, kas }, sniegs: { tehnika }, darz: { zonas, reizes }, pazemes: { m2, limeni, reizes, vieta } } */
export async function svcData(db, k) {
  const r = async (t) => await first(db, 'SELECT * FROM ' + t + ' WHERE anorm = ?', k).catch(() => null);
  const pl = await r('pl_obj'), lg = await r('logi_obj'), sn = await r('sniegs_obj'), dz = await r('darz_obj'), st = await r('stav_obj');
  const lgd = pjo(lg && lg.dati), snd = pjo(sn && sn.dati), dzd = pjo(dz && dz.dati), std = pjo(st && st.dati);
  const perM = (iv) => iv > 0 ? Math.max(1, Math.round(30 / iv)) : 0, perY = (d, iv) => +d.reizes || (iv > 0 ? Math.max(1, Math.round(365 / iv)) : 0);
  return {
    zale: { m2: pl ? pl.m2 || 0 : 0, reizes: pl ? perM(pl.intervals) : 0 },
    logi: { qty: lg ? lg.qty || 0 : 0, reizes: lg ? perY(lgd, lg.intervals) : 0, kas: lgd.kas || (lgd.tehnika === 'Alpīnisti' ? 'Alpīnisti' : '') },
    sniegs: { tehnika: snd.tehnika || '' },
    darz: { zonas: Array.isArray(dzd.zonas) ? dzd.zonas : [], reizes: dz ? perM(dz.intervals) : 0 },
    pazemes: { m2: st ? st.qty || 0 : 0, limeni: +std.limeni || 0, reizes: st ? perY(std, st.intervals) : 0, vieta: std.vieta || '' },
  };
}
/** Saglabā viena pakalpojuma laukus (no Mājas lietas). act — vai ieslēgt objektu lietotnē (pakalpojums tikko ieslēgts / jauns ieraksts) */
async function svcDataSave(db, k, key, v, flagOn, turnedOn) {
  v = v || {}; const T = SVC[key][0], row = await first(db, 'SELECT * FROM ' + T + ' WHERE anorm = ?', k).catch(() => null), d = pjo(row && row.dati);
  const aktNew = flagOn ? 1 : 0, akt = row ? (turnedOn ? 1 : row.aktivs) : aktNew;
  if (key === 'zale') {
    const m2 = Math.round(clampN(v.m2, 1, 1e6) * 10) / 10, r = Math.round(clampN(v.reizes, 1, 8)), iv = r ? Math.max(1, Math.round(30 / r)) : (row ? row.intervals : 10);
    return db.prepare('INSERT INTO pl_obj (anorm, m2, intervals, aktivs) VALUES (?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET m2 = excluded.m2, intervals = excluded.intervals, aktivs = excluded.aktivs').bind(k, m2, iv, akt).run();
  }
  const put = (q, iv) => db.prepare('INSERT INTO ' + T + ' (anorm, qty, intervals, aktivs, dati) VALUES (?, ?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET qty = excluded.qty, intervals = excluded.intervals, aktivs = excluded.aktivs, dati = excluded.dati')
    .bind(k, q, iv, akt, JSON.stringify(d)).run();
  if (key === 'logi') {
    const r = Math.round(clampN(v.reizes, 1, 52)); d.reizes = r || undefined; d.kas = L_KAS.indexOf(v.kas) !== -1 ? v.kas : '';
    return put(Math.round(clampN(v.qty, 1, 1e5)), r ? Math.max(1, Math.floor(365 / r)) : (row ? row.intervals : 0));
  }
  if (key === 'pazemes') {
    const r = Math.round(clampN(v.reizes, 1, 52)); d.reizes = r || undefined; d.limeni = Math.round(clampN(v.limeni, 1, 10)) || undefined; d.vieta = String(v.vieta || '').trim().slice(0, 120);
    return put(Math.round(clampN(v.m2, 1, 1e6) * 10) / 10, r ? Math.max(1, Math.floor(365 / r)) : (row ? row.intervals : 0));
  }
  if (key === 'darz') {
    const r = Math.round(clampN(v.reizes, 1, 8));
    d.zonas = (Array.isArray(v.zonas) ? v.zonas : []).map(z => ({ zona: String(z.zona || '').trim().slice(0, 60), augi: String(z.augi || '').trim().slice(0, 200), laist: String(z.laist || '').trim().slice(0, 60), piez: String(z.piez || '').trim().slice(0, 200) })).filter(z => z.zona || z.augi).slice(0, 40);
    return put(row ? row.qty || 0 : 0, r ? Math.max(1, Math.round(30 / r)) : (row ? row.intervals : 0));
  }
  if (key === 'sniegs') {
    d.tehnika = S_TEH.indexOf(v.tehnika) !== -1 ? v.tehnika : '';
    return db.prepare('INSERT INTO sniegs_obj (anorm, aktivs, dati) VALUES (?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET aktivs = excluded.aktivs, dati = excluded.dati').bind(k, akt, JSON.stringify(d)).run();
  }
}
/** Lietotnes saveObj: Mājas lietas laukus nemaina — ņem esošos no DB (jaunam ierakstam — tukši, līdz aizpilda ML) */
export async function mlKeep(db, key, k, o) {
  const T = SVC[key][0], row = await first(db, 'SELECT * FROM ' + T + ' WHERE anorm = ?', k).catch(() => null), d = pjo(row && row.dati);
  const od = typeof o.dati === 'string' ? pjo(o.dati) : Object.assign({}, o.dati || {});
  if (key === 'zale') { o.m2 = row ? row.m2 : 0; o.intervals = row ? row.intervals : 10; return o; }
  if (key === 'sniegs') { od.tehnika = d.tehnika || ''; o.dati = od; return o; }
  o.intervals = row ? row.intervals : 0;
  if (key === 'logi') { o.qty = row ? row.qty : 0; od.reizes = d.reizes; od.kas = d.kas || ''; }
  if (key === 'pazemes') { o.qty = row ? row.qty : 0; od.reizes = d.reizes; od.limeni = d.limeni; od.vieta = d.vieta || ''; }
  if (key === 'darz') { od.zonas = Array.isArray(d.zonas) ? d.zonas : []; }
  o.dati = od; return o;
}

export async function info(db, adrese) {
  const k = anorm(adrese), out = { anorm: k };
  const oi = await first(db, 'SELECT * FROM obj_info WHERE anorm = ?', k).catch(() => null);
  out.algas = pj(oi && oi.algas, []); out.piezimes = (oi && oi.piezimes) || ''; out.pazemes = !!(oi && oi.pazemes);
  out.svc = Object.fromEntries(Object.keys(SVC).map(x => [x, !!(oi && oi[x])])); out.svcNames = Object.fromEntries(Object.keys(SVC).map(x => [x, SVC[x][2]]));
  out.ip = pj(oi && oi.ip, {}); out.parv = (oi && oi.parv) || '';
  out.svcData = await svcData(db, k).catch(() => null);
  const pl = await first(db, 'SELECT m2 FROM pl_obj WHERE anorm = ?', k).catch(() => null), lg = await first(db, 'SELECT qty FROM logi_obj WHERE anorm = ?', k).catch(() => null);
  out.apjoms = { zale_m2: pl ? pl.m2 : null, logi: lg ? lg.qty : null };
  const d = await first(db, 'SELECT kods, vajag_uzk, vajag_set, aktivs FROM dl_obj WHERE anorm = ?', k).catch(() => null);
  out.dl = { kods: d && d.aktivs ? d.kods : '', vajag_uzk: d ? !!d.vajag_uzk : true, vajag_set: d ? !!d.vajag_set : true,
    darbinieki: (await all(db, 'SELECT w.phone, w.vards, COALESCE(a.amats, w.amats) amats, w.aktivs FROM dl_worker w LEFT JOIN dl_assign a ON a.phone = w.phone AND a.anorm = ? AND a.statuss = \'apstiprinats\' WHERE a.anorm IS NOT NULL OR (w.anorm = ? AND NOT EXISTS (SELECT 1 FROM dl_assign x WHERE x.phone = w.phone AND x.anorm = w.anorm)) ORDER BY w.aktivs DESC, w.vards', k, k).catch(() => [])) };
  const c = await first(db, 'SELECT c.name FROM client_obj o JOIN clients c ON c.id = o.client WHERE o.anorm = ?', k).catch(() => null);
  out.klients = c ? c.name : '';
  out.grafiki = [];
  for (const [app, tbl, name] of GRAF) { const r = await first(db, 'SELECT aktivs FROM ' + tbl + ' WHERE anorm = ?', k).catch(() => null); if (r) out.grafiki.push({ app, name, aktivs: !!r.aktivs }); }
  // Personāls: apstiprināti/jauni pieņemšanas ieraksti ar šo objektu
  const low = String(adrese || '').trim().toLowerCase();
  out.personals = (await all(db, "SELECT id, vards, amats, objekts, statuss, sakums FROM pers_hire WHERE statuss NOT IN ('Noraidīts', 'Dzēsts')").catch(() => []))
    .filter(h => String(h.objekts || '').split(';').some(e => e.split('—')[0].trim().toLowerCase() === low)).map(h => ({ id: h.id, vards: h.vards, statuss: h.statuss, sakums: h.sakums,
      amats: (String(h.objekts).split(';').find(e => e.split('—')[0].trim().toLowerCase() === low) || '').split('—').slice(1).filter(x => !/\d\s*(EUR|€)?\s*$/i.test(x.trim())).join('').trim() }));
  return out;
}

export async function save(db, b) {
  const k = anorm(b.adrese); if (!k) throw new Error('Nav objekta');
  const algas = (Array.isArray(b.algas) ? b.algas : []).map(a => ({ amats: String(a.amats || '').trim(), alga: Math.round((parseFloat(String(a.alga || '').replace(',', '.')) || 0) * 100) / 100, slodze: String(a.slodze || '').trim().slice(0, 40) }))
    .filter(a => a.amats && a.alga > 0);
  const kods = b.dl ? String(b.dl.kods || '').trim().toUpperCase() : '';
  if (kods) {   // vispirms pārbauda — lai nekas netiek saglabāts pa pusei
    if (!/^[0-9A-Z-]{1,8}$/.test(kods)) throw new Error('Darba laika kods — līdz 8 cipariem/burtiem, piem. 104');
    if (await first(db, 'SELECT anorm FROM dl_obj WHERE kods = ? AND anorm != ?', kods, k)) throw new Error('Darba laika kods ' + kods + ' jau ir citam objektam');
  }
  const now = new Date().toISOString();
  await db.prepare('INSERT INTO obj_info (anorm, algas, piezimes, atjaunots) VALUES (?, ?, ?, ?) ON CONFLICT(anorm) DO UPDATE SET algas = excluded.algas, piezimes = excluded.piezimes, atjaunots = excluded.atjaunots')
    .bind(k, JSON.stringify(algas), String(b.piezimes || '').trim().slice(0, 2000), now).run();
  if ('pazemes' in b && !b.svc) b.svc = { pazemes: !!b.pazemes };
  const was = await first(db, 'SELECT * FROM obj_info WHERE anorm = ?', k).catch(() => null) || {};
  if (b.svc) for (const x of Object.keys(SVC)) if (x in b.svc) {
    await setSvc(db, k, x, !!b.svc[x]);
    if (b.svc[x] && !was[x]) await db.prepare('UPDATE ' + SVC[x][0] + ' SET aktivs = 1 WHERE anorm = ?').bind(k).run().catch(() => 0);   // atzīme tikko ieslēgta → esošais ieraksts atkal aktīvs
    if (b.svc[x]) await db.prepare('INSERT OR IGNORE INTO ' + SVC[x][0] + ' (anorm, aktivs) VALUES (?, 1)').bind(k).run().catch(() => 0);   // uzreiz parādās lietotnē (kad aizpildīti lauki)
  }
  if (b.svcData) for (const x of Object.keys(SVC)) if (b.svcData[x]) {
    const on = b.svc && x in b.svc ? !!b.svc[x] : !!was[x];
    await svcDataSave(db, k, x, b.svcData[x], on, on && !was[x]);
  }
  if (b.ip) { const ip = {}; IP.forEach(x => { const n = parseInt(b.ip[x], 10); if (n >= 0 && n < 10000) ip[x] = n; }); await db.prepare('UPDATE obj_info SET ip = ? WHERE anorm = ?').bind(JSON.stringify(ip), k).run(); }
  if ('parv' in b) await db.prepare('UPDATE obj_info SET parv = ? WHERE anorm = ?').bind(String(b.parv || '').trim().slice(0, 120), k).run();
  if (b.dl) {   // Darba laiks: SMS kods un vajadzība (tā pati loģika kā Darba laika Iestatījumos)
    if (!kods) await db.prepare('UPDATE dl_obj SET aktivs = 0 WHERE anorm = ?').bind(k).run();
    else {
      await db.prepare('INSERT INTO dl_obj (anorm, kods, vajag_uzk, vajag_set, aktivs) VALUES (?, ?, ?, ?, 1) ON CONFLICT(anorm) DO UPDATE SET kods = excluded.kods, vajag_uzk = excluded.vajag_uzk, vajag_set = excluded.vajag_set, aktivs = 1')
        .bind(k, kods, b.dl.vajag_uzk === false ? 0 : 1, b.dl.vajag_set === false ? 0 : 1).run();
    }
  }
  return info(db, b.adrese);
}

/** Vairākiem objektiem uzreiz: ieslēgt/izslēgt pakalpojumu. adreses → on (true/false) */
export async function bulk(db, key, list) {
  if (!SVC[key]) throw new Error('Nezināms pakalpojums');
  const L = (list || []).filter(x => anorm(x && x.adrese)); if (L.length > 300) throw new Error('Vienā reizē līdz 300 objektiem — sadaliet sarakstu');
  const st = []; L.forEach(x => st.push(...svcStmts(db, anorm(x.adrese), key, !!x.on)));
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90));   // D1: ≤1000 vaicājumu uz izsaukumu
  await svcSync(db, key).catch(() => 0);   // masveida atzīme → uzreiz Pļaušanas objekti
  return L.length;
}
/** Kopsavilkums objektu sarakstam: { anorm: { pazemes, zale, ... } } */
export async function svcMap(db) {
  const o = {}; (await all(db, 'SELECT * FROM obj_info').catch(() => [])).forEach(r => { o[r.anorm] = Object.fromEntries(Object.keys(SVC).map(x => [x, !!r[x]])); o[r.anorm].parv = r.parv || ''; }); return o;
}

/** Vairākiem objektiem uzreiz: pārvaldnieks */
export async function bulkParv(db, parv, list) {
  const v = String(parv || '').trim().slice(0, 120); let n = 0;
  const ks = [...new Set((list || []).map(anorm).filter(Boolean))]; if (ks.length > 900) throw new Error('Vienā reizē līdz 900 objektiem — sadaliet sarakstu');
  const st = ks.map(k => db.prepare('INSERT INTO obj_info (anorm, parv) VALUES (?, ?) ON CONFLICT(anorm) DO UPDATE SET parv = excluded.parv').bind(k, v));
  for (let i = 0; i < st.length; i += 90) await db.batch(st.slice(i, i + 90)); n = ks.length;
  return n;
}

/* C6: plānotās stundas nedēļā no algām pa amatiem (slodze): pilna 40 h, nepilna / 0,5 — 20 h, 0,25 — 10 h; «NN h» — tieši. Bez slodzes — nav normas. */
export function normaNed(algas) {
  let h = 0;
  for (const a of algas || []) { const s = String(a.slodze || '').toLowerCase().replace(',', '.'); let x = 0;
    if (/(\d+(?:\.\d+)?)\s*h/.test(s)) x = +RegExp.$1; else if (/^0?\.\d+|^1(\.0+)?\b/.test(s)) x = 40 * parseFloat(s); else if (/nepiln/.test(s)) x = 20; else if (/piln/.test(s)) x = 40;
    h += x > 0 && x <= 80 ? x : 0; }
  return Math.round(h * 10) / 10;
}
/** { anorm: stundas nedēļā } objektiem, kam norādīta slodze */
export async function normas(db) {
  const o = {}, A = await allAlgas(db); for (const k in A) { const n = normaNed(A[k]); if (n > 0) o[k] = n; } return o;
}
