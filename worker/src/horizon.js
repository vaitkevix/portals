/* Horizon: izvešanas rēķini (lapas, zari, bio) par mēnesi — viens rēķins katrai adresei, rinda = katra izvešanas reize (m³).
 * Klients = pārvaldīšanas SIA (Mājas lieta → obj_info.parv) ar Horizon kodu (kv hz:izv.kodi). Excel failu veido pārlūks. © VAITKEVIX, SIA */
import { parvOf } from './siarekini.js';
import { audit } from './audit.js';

const J = (s) => { try { return JSON.parse(s || '{}') || {}; } catch (e) { return {}; } };
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const dmyIso = (s) => { const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(String(s || '').trim()); return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : (/^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : ''); };
const num = (v) => parseFloat(String(v == null ? '' : v).replace(',', '.')) || 0;
const kindOf = (b) => { const v = String(b || '').trim().toLowerCase(); return v === 'zari' ? 'branches' : v.indexOf('bio') === 0 ? 'bio' : v.indexOf('lielgab') === 0 ? 'bulky' : 'bags'; };
const pct = (s) => { let p = 0; String(s || '').replace(/([+-]?\d+(?:[.,]\d+)?)\s*%/g, (_, n) => { p += +n.replace(',', '.'); return _; }); return p; };
const T = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 80);

export const HZ_DEF = { veidlapa: 'Faktūrrēķins', valuta: 'EUR', darijums: 'PSN', iestade: 'Clean', projekts: 'V', periodTips: 'Iepriekšējais', pvn: 21, dienas: 14, mervien: 'm³',
  pamat: 'Lapu un zaru izvešanas pakalpojumi',
  cenas: { bags: 15, branches: 15, bio: 15, bulky: 15 },
  art: { bags: ['LP', 'Lapu un zaru izvešana'], branches: ['LP', 'Lapu un zaru izvešana'], bio: ['BIO', 'Bioloģisko atkritumu izvešana'], bulky: ['LG', 'Lielgabarīta atkritumu izvešana'] }, kodi: {},
  // Horizon importa veidne «Pavadzīme» (lauki kā grāmatvedības paraugā)
  docTips: 'RREK', banka: '26209Clean', pvnKat: 'M', apmVeids: 'BP', rekVeids: '42', izmPost: 'V', finPost: 'REK_TĀLĀK', numNext: '', strukt: {} };
const STR = ['veidlapa', 'valuta', 'darijums', 'iestade', 'projekts', 'periodTips', 'mervien', 'pamat', 'docTips', 'banka', 'pvnKat', 'apmVeids', 'rekVeids', 'izmPost', 'finPost', 'numNext'];
export async function hzCfg(db) {
  const r = await db.prepare("SELECT v FROM kv WHERE k = 'hz:izv'").first(), o = J(r && r.v);
  return Object.assign({}, HZ_DEF, o, { cenas: Object.assign({}, HZ_DEF.cenas, o.cenas || {}), art: Object.assign({}, HZ_DEF.art, o.art || {}), kodi: Object.assign({}, o.kodi || {}), strukt: Object.assign({}, o.strukt || {}) });
}
export async function hzCfgSave(db, b, who) {
  b = b || {}; const o = {};
  STR.forEach(k => { o[k] = T(b[k] == null ? HZ_DEF[k] : b[k], 120); });
  o.pvn = Math.max(0, Math.min(100, +b.pvn || 0)); o.dienas = Math.max(0, Math.min(120, Math.round(+b.dienas || 0)));
  o.cenas = {}; Object.keys(HZ_DEF.cenas).forEach(k => { o.cenas[k] = Math.max(0, Math.round((+String((b.cenas || {})[k] == null ? '' : b.cenas[k]).replace(',', '.') || 0) * 10000) / 10000); });
  o.art = {}; Object.keys(HZ_DEF.art).forEach(k => { const a = (b.art || {})[k] || []; o.art[k] = [T(a[0], 30), T(a[1], 120)]; });
  o.kodi = {}; Object.keys(b.kodi || {}).slice(0, 200).forEach(k => { const v = T(b.kodi[k], 30); if (v) o.kodi[T(k, 120)] = v; });
  o.strukt = {}; Object.keys(b.strukt || {}).slice(0, 2000).forEach(k => { const v = T(b.strukt[k], 30); if (v) o.strukt[T(k, 160)] = v; });
  if (who) await audit(db, who, 'Horizon', 'Izvešanas rēķinu iestatījumi', [['kodi', '', Object.keys(o.kodi).length + ' pārvaldnieki']]);
  await db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('hz:izv', ?)").bind(JSON.stringify(o)).run(); return hzCfg(db);
}
/** Mēneša izvešanas (pēc izpildes datuma) → dokumenti pa (izpildītājs, pārvaldnieks, adrese) */
export async function hzIzv(db, ym, company) {
  if (!/^\d{4}-\d{2}$/.test(ym || '')) throw new Error('Norādiet mēnesi');
  const pv = await parvOf(db), C = await hzCfg(db), docs = {}, nav = new Set();
  for (const t of await all(db, "SELECT adrese, m3, sia, izpildits, datums, maisi, koef FROM izv_task WHERE statuss = 'Izpildīts'")) {
    const d = dmyIso(t.izpildits) || dmyIso(t.datums); if (!d || d.slice(0, 7) !== ym) continue;   // veciem ierakstiem izpildes datuma nav
    const sia = String(t.sia || '').split(' · ')[0].trim(); if (company && sia !== company) continue;
    const adr = String(t.adrese || '').trim(), parv = pv(adr); if (!parv) nav.add(adr);
    const k = parv + '|' + adr, D = docs[k] || (docs[k] = { sia, parv, adrese: adr, rows: [] });   // viens rēķins objektam (arī ja izveda vairāki izpildītāji)
    if (D.sia.split(', ').indexOf(sia) === -1) D.sia += ', ' + sia;
    const kind = kindOf(t.maisi); D.rows.push({ datums: d, kind, sia, m3: Math.round(num(t.m3) * 100) / 100, koef: pct(t.koef), koefT: T(t.koef, 60), cena: +C.cenas[kind] || 0 });   // SH Cleaning cena pārvaldniekam (Horizon iestatījumi), ne izvedēja cena
  }
  const list = Object.values(docs).sort((a, b) => (a.parv + a.adrese).localeCompare(b.parv + b.adrese, 'lv')), KO = { bags: 0, branches: 1, bio: 2, bulky: 3 };
  list.forEach(D => D.rows.sort((a, b) => (KO[a.kind] - KO[b.kind]) || a.datums.localeCompare(b.datums)));   // apakšgrupas pēc pakalpojuma, tajās pēc datuma
  const sias = (await all(db, "SELECT name, kinds FROM companies WHERE active = 1").catch(() => [])).filter(c => String(c.kinds).split(',').indexOf('izvedejs') !== -1).map(c => c.name);
  const parvs = (await all(db, "SELECT name, kinds FROM companies").catch(() => [])).filter(c => String(c.kinds).split(',').indexOf('darba_devejs') !== -1).map(c => c.name);
  return { ym, company: company || '', docs: list, nav: [...nav], sias, parvs, cfg: C };
}
