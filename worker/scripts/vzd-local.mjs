/* SH | Mājas lieta — VZD kadastra sinhronizācija ĀRPUS Workera (bezmaksas Workers plānā CPU nepietiek Rīgas XML atspiešanai). © VAITKEVIX
 * Tas pats kods (src/vzd.js): lejupielādē no data.gov.lv tikai vajadzīgās ATVK daļas (HTTP Range), straumē, paturot mūsu objektus.
 * Dzīvās tabulas nolasa ar wrangler, aprēķina lokālā kopijā (node:sqlite), visas izmaiņas (INSERT/UPDATE) ieraksta SQL failā un izpilda D1 ar wrangler;
 * momentuzņēmumu «Apstiprināt» pogai augšupielādē R2 sh-foto/vzd/last.json. Neko nedzēš.
 * Palaišana (Node ≥ 22, no mapes worker/):  node scripts/vzd-local.mjs            → aprēķina un izpilda
 *                                           node scripts/vzd-local.mjs --dry      → tikai SQL fails (nepilda)
 * Vajag: bunx wrangler pieslēgtu kontam (wrangler login). Noslēpumus neizmanto. */
import { register } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const STUB = 'data:text/javascript,export class EmailMessage{};export class DurableObject{};export class WorkerEntrypoint{};export class PhotonImage{};export const SamplingFilter={};export const resize=()=>0;export default {}';
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('cloudflare:') || s.startsWith('@cf-wasm') || s.startsWith('@cloudflare/')) return { url: ${JSON.stringify(STUB)}, shortCircuit: true }; return n(s, c); }`));

const W = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DRY = process.argv.includes('--dry'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vzd-'));
const wr = (args, o) => execFileSync('bunx', ['wrangler', ...args], Object.assign({ cwd: W, encoding: 'utf8', maxBuffer: 256e6 }, o || {}));
const q = (sql) => JSON.parse(wr(['d1', 'execute', 'aizvietosana', '--remote', '--json', '--command', sql]))[0].results;

const V = await import(path.join(W, 'src/vzd.js'));
const sq = new DatabaseSync(':memory:');
const TABLES = ['objects', 'ml_kad', 'ml_parts', 'obj_info', 'ml_vzd', 'kv'];
for (const t of TABLES) sq.exec(q(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '${t}'`)[0].sql);
sq.exec("CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, laiks TEXT, kas TEXT, modulis TEXT, objekts TEXT, lauks TEXT, bija TEXT, kluva TEXT); CREATE TABLE ml_log (id INTEGER PRIMARY KEY AUTOINCREMENT, laiks TEXT, teksts TEXT); CREATE TABLE people (name TEXT, perms TEXT, active INTEGER); CREATE TABLE push_subs (name TEXT)");
for (const t of TABLES) for (const r of q(t === 'kv' ? "SELECT * FROM kv WHERE k LIKE 'vzd:%'" : 'SELECT * FROM ' + t)) { const k = Object.keys(r); sq.prepare(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map(x => r[x])); }

/* D1 saskarne: lokāli izpilda un pieraksta katru rakstīšanu kā SQL */
const lit = (v) => v == null ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'";
const OUT = [];
const stmt = (sql) => { let a = []; const o = { bind: (...x) => { a = x.map(v => v === undefined ? null : v); return o; }, first: async () => sq.prepare(sql).get(...a) || null, all: async () => ({ results: sq.prepare(sql).all(...a) }),
  run: async () => { const r = sq.prepare(sql).run(...a); if (/^\s*(INSERT|UPDATE)/i.test(sql) && !/^\s*INSERT INTO (people|push_subs)/i.test(sql)) { let i = 0; OUT.push(sql.replace(/\?/g, () => lit(a[i++])) + ';'); } return r; } }; return o; };
const store = {};
const env = { VZD_SYNC: 'on', DB: { prepare: stmt, batch: async (L) => { for (const s of L) await s.run(); } }, FOTO: { put: async (k, v) => { store[k] = v; }, get: async (k) => store[k] ? { json: async () => JSON.parse(store[k]) } : null } };

console.log(await V.start(env, 'VZD (ārējs palaidējs)'));
while (await V.step(env)) { const s = await V.status(env); console.log(s.step + '/' + s.of, s.msg); }
const s = await V.status(env); console.log('Gatavs:', JSON.stringify(s).slice(0, 600));
const sqlF = path.join(TMP, 'vzd.sql'); fs.writeFileSync(sqlF, OUT.join('\n') + '\n');
const lastF = path.join(TMP, 'last.json'); fs.writeFileSync(lastF, store['vzd/last.json'] || '{}');
console.log('SQL:', sqlF, OUT.length, 'rindas; momentuzņēmums', lastF);
if (DRY) process.exit(0);
wr(['d1', 'execute', 'aizvietosana', '--remote', '--file', sqlF, '-y'], { stdio: 'inherit' });
wr(['r2', 'object', 'put', 'sh-foto/vzd/last.json', '--remote', '--file', lastF, '--content-type', 'application/json'], { stdio: 'inherit' });
console.log('Ierakstīts D1 un R2.');
