/* SH | Pārvaldnieka skatīšanās režīms (bez ielogošanās, portāls «Esmu pārvaldnieks — tikai apskatīt»): ko viesis redz, nosaka admins
   ar slēdžiem (Administrēšana → Iestatījumi → Skatīšanās režīms), kv `guest:cfg`. Serveris atraida izslēgtās lietotnes un izņem izslēgtās datu grupas.
   PIN, paroles, atslēgas un piekļuves kodi netiek rādīti nekad. Rakstīt viesis nevar nekad (to sargā katrs modulis). (© VAITKEVIX, SIA) */

/* Lietotnes, kurām ir skatīšanās bez ielogošanās. Personāls, Budžets, Mājas lieta — tikai ar PIN (moduļi bez sesijas neko neatdod). */
export const G_APPS = [['aizv', 'Aizvietošana'], ['izv', 'Izvešana'], ['kais', 'Kaisāmmateriāls'], ['pl', 'Pļaušana'], ['logi', 'Logu mazgāšana'],
  ['sniegs', 'Sniega tīrīšana'], ['darz', 'Dārzniecība'], ['stav', 'Stāvvietas'], ['dl', 'Darba laiks']];
export const G_LOCKED = [['pers', 'Personāls'], ['budz', 'Budžets'], ['ml', 'Mājas lieta']];
/* Datu grupas: [atslēga, nosaukums, apraksts, noklusējums, lauki, saraksti (iztukšo)] */
export const G_DATA = [
  ['vardi', 'Darbinieku vārdi', 'Kas izpilda, brigādes, pieteicēji', true, ['brigade', 'izpilditajs', 'kas', 'vards', 'pasutitajs', 'pieteicejs', 'kurjers', 'izvedejs', 'persons', 'autors', 'darbinieks', 'traktorists'], ['crews', 'staff']],
  ['foto', 'Bildes', 'Izpildes un bojājumu bildes', true, ['foto', 'foto_pirms', 'foto2', 'fotos', 'bildes', 'bilde', 'img', 'photo', 'photos'], []],
  ['piez', 'Piezīmes', 'Piezīmes, iemesli, komentāri', true, ['piezime', 'piezimes', 'iemesls', 'komentars', 'komentari'], ['threadN']],
  ['vest', 'Vēsture un žurnāls', 'Kas ko mainīja, darbību žurnāls', true, [], ['logs', 'log', 'zurnals', 'hist', 'history', 'vesture']],
  ['tel', 'Tālruņi', 'Darbinieku un vadītāju tālruņi', false, ['tel', 'phone', 'phones', 'talrunis', 'telefons', 'vaditajs_tel'], []],
  ['cenas', 'Cenas un summas', 'Cenas, summas, algas, likmes', false, ['cena', 'cenas', 'price', 'prices', 'summa', 'summas', 'alga', 'algas', 'likme', 'bez_pvn', 'eur'], []],
  ['pk', 'Personas kodi', 'Personāla un grāmatvedības dati', false, ['pk', 'personas_kods'], []],
];
const ALWAYS = ['piekluve', 'pin', 'pass', 'parole', 'key', 'token', 'teamLink', 'kods_piekluve'];

export async function guestCfg(db) {
  let c = {}; try { const r = await db.prepare("SELECT v FROM kv WHERE k = 'guest:cfg'").first(); c = r ? JSON.parse(r.v) || {} : {}; } catch (e) {}
  const apps = {}, data = {};
  G_APPS.forEach(([k]) => apps[k] = typeof (c.apps || {})[k] === 'boolean' ? c.apps[k] : true);
  G_DATA.forEach(([k, , , d]) => data[k] = typeof (c.data || {})[k] === 'boolean' ? c.data[k] : d);
  return { on: c.on !== false, apps, data };
}
export async function guestCfgSave(db, inn) {
  const cur = await guestCfg(db), was = JSON.parse(JSON.stringify(cur));
  if (typeof (inn || {}).on === 'boolean') cur.on = inn.on;
  G_APPS.forEach(([k]) => { if (typeof ((inn || {}).apps || {})[k] === 'boolean') cur.apps[k] = inn.apps[k]; });
  G_DATA.forEach(([k]) => { if (typeof ((inn || {}).data || {})[k] === 'boolean') cur.data[k] = inn.data[k]; });
  await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('guest:cfg', ?)").bind(JSON.stringify(cur)).run();
  const on = (v) => v ? 'ieslēgts' : 'izslēgts', ch = [];
  if (was.on !== cur.on) ch.push(['Skatīšanās režīms', on(was.on), on(cur.on)]);
  G_APPS.forEach(([k, n]) => { if (was.apps[k] !== cur.apps[k]) ch.push([n, on(was.apps[k]), on(cur.apps[k])]); });
  G_DATA.forEach(([k, n]) => { if (was.data[k] !== cur.data[k]) ch.push([n, on(was.data[k]), on(cur.data[k])]); });
  return { cfg: cur, changes: ch };
}
/** Publiski portālam: kuras lietotnes viesim rādīt */
export async function guestPublic(db) { const c = await guestCfg(db); return { on: c.on, apps: c.on ? G_APPS.map(([k]) => k).filter(k => c.apps[k]) : [] }; }
export async function guestAllowed(db, app) { const c = await guestCfg(db); return c.on && !!c.apps[app]; }
export const guestDenied = () => ({ ok: false, error: 'Šī sadaļa skatīšanās režīmā nav pieejama. Ienāciet portālā ar PIN.', code: 'auth' });

/** Izņem izslēgtās datu grupas (rekursīvi) */
export async function guestClean(db, j) {
  const c = await guestCfg(db), drop = new Set(ALWAYS), empty = new Set();
  G_DATA.forEach(([k, , , , f, l]) => { if (!c.data[k]) { f.forEach(x => drop.add(x)); l.forEach(x => empty.add(x)); } });
  const cl = (x) => {
    if (Array.isArray(x)) return x.map(v => cl(v));
    if (!x || typeof x !== 'object') return x;
    const o = {};
    for (const k in x) { if (drop.has(k)) continue; if (empty.has(k)) { o[k] = Array.isArray(x[k]) ? [] : {}; continue; } o[k] = cl(x[k]); }
    return o;
  };
  return cl(j);
}
