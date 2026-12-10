/* SH | Jauna versija → pilnekrāna ekrāns ar vienu pogu «Atjaunot» (portāls un atsevišķi atvērtas lietotnes).
 * Versija: Worker GET /sh/api/ver → { ok, v (visas lietotnes kopā), a: { sh, aizv, … } } no GitHub Pages ETag.
 * Lieto tikai augšējais logs (lietotnes rāmī portālā neko nedara — portāls pārlādē arī rāmjus).
 * <script src="/sh/ver.js" data-app="aizv"> — skatās tikai šīs lietotnes versiju; bez data-app — visas kopā.
 * Atjaunot: notīra Cache Storage, atjauno service worker (neatreģistrē — push abonements paliek), sesija/PIN/tēma (localStorage) un bezsaistes rinda (IndexedDB) paliek.
 * © VAITKEVIX */
(function () {
  if (window.top !== window || window.SHVER) return;
  const me = document.currentScript, app = (me && me.dataset.app) || '';
  const API = '/sh/api/ver', T0 = Date.now(), QUIET = 20e3, EVERY = 5 * 60e3;
  const V = window.SHVER = { base: null, next: null, last: 0, shown: false, check };

  async function get() {
    const r = await fetch(API + '?t=' + Date.now(), { cache: 'no-store' });
    const j = await r.json();
    if (!j || !j.ok) return null;
    return app ? (j.a && j.a[app]) || null : j.v || null;
  }
  async function check(force) {
    if (V.shown || document.hidden || navigator.onLine === false) return;
    if (!force && Date.now() - V.last < 60e3) return;
    V.last = Date.now();
    let v = null; try { v = await get(); } catch (e) { return; }   // bez tīkla — pārbaudīs vēlāk
    if (!v) return;
    if (!V.base) { V.base = v; return; }
    if (v !== V.base) { V.next = v; maybeShow(); }
  }

  /* Nepārtrauc darbu: ja raksta laukā vai atvērtā logā ir neiesniegts teksts/bilde — gaida, līdz aizver */
  const EDIT = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=search]):not([type=button]):not([type=submit]),textarea';
  const MODAL = '#sheetBg, .sheet-bg, .shx-sheet, dialog[open], [role="dialog"], [aria-modal="true"], .modal, .sheet';
  function busyDoc(d) {
    try {
      const a = d.activeElement;
      if (a && (a.isContentEditable || (/^(INPUT|TEXTAREA)$/.test(a.tagName) && a.type !== 'search' && a.value !== a.defaultValue))) return true;   // raksta tieši tagad
      for (const m of d.querySelectorAll(MODAL)) {
        if (m.id === 'shVer' || !m.getClientRects().length) continue;
        for (const el of m.querySelectorAll(EDIT)) {
          if (el.type === 'file' ? el.files && el.files.length : el.value !== el.defaultValue) return true;
        }
      }
      for (const f of d.querySelectorAll('iframe')) { const fd = f.contentDocument; if (fd && f.getClientRects().length && busyDoc(fd)) return true; }   // tās pašas izcelsmes lietotņu rāmji
    } catch (e) { /* cita izcelsme — nevar pārbaudīt */ }
    return false;
  }
  let wait = 0;
  function maybeShow() {
    clearTimeout(wait);
    const left = QUIET - (Date.now() - T0);
    if (left > 0) { wait = setTimeout(maybeShow, left + 50); return; }
    if (document.hidden) return;   // parādīs, kad atgriežas
    if (busyDoc(document)) { wait = setTimeout(maybeShow, 15e3); return; }
    show();
  }

  function show() {
    if (V.shown) return; V.shown = true;
    const st = document.createElement('style');
    st.textContent = `
#shVer{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:20px;border:0;background:rgba(8,20,16,.62);display:flex;align-items:center;justify-content:center;z-index:2147483647;font-family:'Manrope',system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased;box-sizing:border-box}
#shVer::backdrop{background:rgba(8,20,16,.62)}
#shVer .c{width:min(400px,100%);box-sizing:border-box;background:var(--surface-solid,var(--surface,#fff));color:var(--ink,#17201c);border:1px solid var(--line,rgba(20,40,32,.09));border-radius:16px;padding:30px 22px 22px;text-align:center;box-shadow:0 24px 60px -20px rgba(0,0,0,.45)}
#shVer .i{width:64px;height:64px;margin:0 auto 16px;border-radius:16px;display:grid;place-items:center;background:var(--brand-soft,rgba(15,107,92,.1));color:var(--brand,#0f6b5c)}
#shVer h2{margin:0 0 8px;font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-.01em;color:var(--ink,#17201c)}
#shVer p{margin:0 0 22px;font-size:17px;line-height:1.45;font-weight:600;color:var(--ink-2,#47504c)}
#shVer button{width:100%;min-height:56px;border:0;border-radius:12px;background:var(--brand,#0f6b5c);color:#fff;font:inherit;font-size:18px;font-weight:800;cursor:pointer}
#shVer button:focus-visible{outline:3px solid var(--brand-2,#13897a);outline-offset:3px}
#shVer button[disabled]{opacity:.7}
:root[data-theme="dark"] #shVer .c{background:var(--surface,#151d1a);color:var(--ink,#eef2ef);border-color:var(--line,rgba(255,255,255,.08))}`;
    document.head.appendChild(st);
    const d = document.createElement('dialog');
    d.id = 'shVer'; d.setAttribute('aria-labelledby', 'shVerH'); d.setAttribute('aria-describedby', 'shVerP');
    d.innerHTML = '<div class="c"><div class="i" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 4v5h-5"/></svg></div>'
      + '<h2 id="shVerH">Ir jauna versija</h2><p id="shVerP">Nospied, lai atjaunotu lietotni. Neaizsūtītie darbi nepazudīs.</p>'
      + '<button type="button">Atjaunot</button></div>';
    d.addEventListener('cancel', (e) => e.preventDefault());   // Esc / atpakaļ neaizver — viena poga
    const b = d.querySelector('button');
    b.onclick = () => { b.disabled = true; b.textContent = 'Atjauno…'; reload(); };
    document.body.appendChild(d);
    if (d.showModal) { try { d.showModal(); } catch (e) { d.setAttribute('open', ''); } } else d.setAttribute('open', '');
    b.focus();
  }

  async function reload() {
    const t = setTimeout(go, 3000);   // ja kešu tīrīšana iestrēgst — pārlādē tāpat
    try {
      // service worker NEatreģistrē — tad pazustu push paziņojumu abonements; tikai atjauno (sw.js neko nekešo)
      if ('serviceWorker' in navigator) { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(r => r.update().catch(() => 0))); }
      if (window.caches) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    } catch (e) { /* turpina */ }
    clearTimeout(t); go();
  }
  function go() {   // localStorage (sh_t, sh_pin, sh_theme …) un IndexedDB sh_offline netiek aiztikti
    try { sessionStorage.setItem('sh_ver_to', V.next || ''); } catch (e) {}
    location.reload();
  }

  check(true);
  setInterval(() => check(true), EVERY);
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (V.next && !V.shown) maybeShow(); else check(); });
  addEventListener('online', () => check(true));
  addEventListener('pageshow', (e) => { if (e.persisted) check(true); });   // atgriežas no bfcache
})();
