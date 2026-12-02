// SH | Skaitītāju nolasīšana — AI no bildes nolasa sērijas nr. un rādījumu. Tikai portāla sesija (admins vai perms.skait). © VAITKEVIX, SIA
import { aiContent, aiJson, aiLimit, imgPart } from './ai.js';
import { session } from './portal.js';

const H = { 'Content-Type': 'application/json;charset=utf-8', 'Access-Control-Allow-Origin': '*' };
const out = (o) => new Response(JSON.stringify(o), { headers: H });
const DAILY = 400;   // bilžu limits dienā visiem kopā (kv ai:skait:<datums>)

const SYS = 'Tu nolasi ūdens, siltuma un elektrības skaitītājus no telefona bildēm. Atbildi TIKAI ar JSON, bez paskaidrojumiem. ' +
  'Nekad neizdomā ciparus: ja cipars nav skaidri salasāms, liec "?" tā vietā un samazini confidence.';

const PROMPT = 'Bildē (iespējams) ir skaitītājs. Nolasi:\n' +
  '1) Sērijas numuru — parasti uz korpusa vai ciparnīcas pie «Nr.», «No», «S/N», zem svītrkoda vai uz plombas. Ja ir vairāki numuri, ņem garāko ražotāja sērijas nr. (nevis DN, Q3, gadu vai standartu). Saglabā defises un atstarpes kā redzams.\n' +
  '2) Rādījumu. Ūdens skaitītājam: melnie/baltie cipari ritenīšos = veseli m³, sarkanie ritenīši vai sarkanās rādītāju ciparnīcas = decimāldaļa (×0,1; ×0,01; ×0,001). Ja ritenītis ir starp diviem cipariem, ņem mazāko. Siltummēram (LCD): galvenais enerģijas rādījums (MWh, kWh vai GJ) ar redzamo komatu. Elektrībai: kWh (ja vairāki tarifi — T1+T2 kopā vai galvenais «1.8.0»).\n' +
  '3) Veidu: "cold" (aukstais ūdens, bieži zils), "hot" (karstais ūdens, bieži sarkans), "heat" (siltummērs), "el" (elektrība), "unknown".\n\n' +
  'Atgriez JSON: {"meter":true|false,"kind":"cold|hot|heat|el|unknown","serial":"... vai null","reading":"cipari ar punktu kā decimālatdalītāju, piem. 00123.456, vai null","unit":"m3|kWh|MWh|GJ|null","confidence":0-100,"note":"īsi latviski, ja kaut kas traucē (atspīdums, nefokusā, nav redzams), citādi tukšs"}';

export async function skaitApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: Object.assign({ 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }, H) });
  if (request.method !== 'POST') return out({ ok: false, error: 'POST' });
  try {
    const me = await session(env, url.searchParams.get('t') || '');
    const p = (me && me.perms) || {};
    if (!me || me.company || !(p.skait || p.portal === 'admin')) return out({ ok: false, code: 'login', error: 'Ienāciet portālā vaitkevix.cloud/sh (skaitītājus pagaidām var tikai admins)' });
    let b = {}; try { b = JSON.parse(await request.text() || '{}'); } catch (e) {}
    if (b.action !== 'read') return out({ ok: false, error: 'Nezināma darbība' });
    const img = String(b.img || '');
    if (img.length > 5e6) return out({ ok: false, error: 'Bilde par lielu' });
    await aiLimit(env.DB, 'skait', DAILY);
    const t0 = Date.now();
    const raw = await aiContent(env, [imgPart(img), { type: 'text', text: PROMPT }], 600, SYS, env.SKAIT_MODEL || 'claude-sonnet-5-5');
    const j = aiJson(raw) || {};
    const kind = ['cold', 'hot', 'heat', 'el'].indexOf(j.kind) !== -1 ? j.kind : '';
    const serial = j.serial ? String(j.serial).replace(/[^\w\s\-\/?]/g, '').trim().slice(0, 40) : '';
    const reading = j.reading != null ? String(j.reading).replace(',', '.').replace(/[^\d.?]/g, '').slice(0, 20) : '';
    const conf = Math.max(0, Math.min(100, Math.round(+j.confidence || 0)));
    return out({ ok: true, meter: !!j.meter, kind, serial, reading, unit: String(j.unit || '').slice(0, 6), conf, note: String(j.note || '').slice(0, 200), ms: Date.now() - t0 });
  } catch (e) {
    return out({ ok: false, error: String((e && e.message) || e) });
  }
}
