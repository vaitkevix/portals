/* SH | SPA mēģinājums: lietotne portālā bez iframe. © VAITKEVIX
 * Ieslēdz tikai karogs (localStorage sh_spa=1 vai ?spa=1); bez tā portāls lieto iframe kā līdz šim.
 * Lietotnes index.html iegūst ar fetch (tas pats origin), ieliek Shadow DOM (CSS izolēts),
 * skriptus izpilda apvalkā ar savu window/document/location (globālie vārdi neizsit portāla mainīgos).
 * Ja kaut kas neizdodas — portāls atver to pašu lietotni iframe (shSpa.mount noraida solījumu). */
(function () {
  'use strict';
  if (window.shSpa) return;
  const RW = /(^|[\s,>+~(])(html|body|:root)(?=$|[\s.#:[,>+~)])/g;
  const rwSel = (s) => s.replace(RW, (m, p, t) => p + (t === ':root' ? '.spa-html' : t === 'html' ? 'div:where(.spa-html)' : 'div:where(.spa-body)'));
  const absUrl = (css, base) => css.replace(/url\(\s*(['"]?)(?!data:|https?:|blob:|#|\/)([^'")]+)\1\s*\)/g, (m, q, u) => 'url("' + new URL(u, base).href + '")');
  /* html/body/:root selektori → .spa-html/.spa-body (tā pati specifitāte); @font-face ēnā nestrādā — paliek dokumentā */
  function rwCss(css, base) {
    css = css.replace(/\/\*[\s\S]*?\*\//g, '');
    css = css.replace(/([^{}]*)\{/g, (m, pre) => /^\s*@/.test(pre) ? m : rwSel(pre) + '{');
    css = css.replace(/(^|[^\w.-])(\d*\.?\d+)[dsl]?vh\b/g, (m, p, n) => p + 'calc(' + n + ' * var(--spa-vh, 1vh))');   // vh = rāmja augstums (kā iframe)
    return base ? absUrl(css, base) : css;
  }
  const BASE_CSS = ':host{all:initial;display:block}:host([hidden]){display:none!important}' +
    '.spa-html{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain;-webkit-text-size-adjust:100%;text-size-adjust:100%}.spa-head{display:none!important}';
  const KEYS = /^key(down|up|press)$/;
  const EVT = ['click', 'dblclick', 'contextmenu', 'input', 'change', 'submit', 'reset', 'invalid', 'toggle', 'keydown', 'keyup', 'focus', 'blur', 'focusin', 'focusout', 'paste', 'copy', 'cut',
    'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'load', 'error', 'dragstart', 'dragover', 'drop', 'select', 'search'];
  const TG = Object.getOwnPropertyDescriptor(Event.prototype, 'target').get;
  function keepTarget(e) { const inner = TG.call(e); if (inner && !Object.prototype.hasOwnProperty.call(e, 'target')) try { Object.defineProperty(e, 'target', { configurable: true, get() { return TG.call(this) || inner; } }); } catch (x) {} }
  const LOCAL_ONLY = /^(SH[A-Z]*|__sh\w*)$/;   // lietotnes kopīgie palīgi (SHX, SHXR, SHI, __shApv) — portālam ir savi

  /* valodas paziņojums: SHI.on nav atrakstīšanās — reģistrējam vienu reizi, aizvērtās lietotnes paši izņemamies no kopas */
  const langSubs = new Set();
  function onLang() { if (window.__shSpaLang || !window.SHI || !window.SHI.on) return; window.__shSpaLang = 1; window.SHI.on((l) => langSubs.forEach((f) => f(l))); }

  /* mount ar tīrīšanu: ja kaut kas neizdodas pēc ēnas izveides, noņem visus novērotājus/klausītājus (portāls tad atver iframe) */
  async function mount(host, k, src) {
    try { return await mount1(host, k, src); }
    catch (e) { try { host.__spa && host.__spa.destroy(); } catch (x) {} throw e; }
  }
  async function mount1(host, k, src) {
    const url = new URL(src, location.href), base = url.href.split('#')[0];
    const r = await fetch(base, { credentials: 'same-origin', cache: 'no-cache' });
    if (!r.ok) throw new Error('HTML ' + r.status);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    if (!host.isConnected) return host;   // lietotni aizvēra, kamēr ielādējās — nekas nav jāveido
    if (doc.querySelector('meta[name="sh-spa"][content="no"]')) throw new Error('lietotne atteicās no SPA');

    /* ---------- vide ---------- */
    const root = host.attachShadow({ mode: 'open' });
    host.style.contain = 'layout paint';   // position:fixed lietotnē — attiecībā pret rāmi (kā iframe), nevis visu ekrānu
    const vh = () => htmlEl.style.setProperty('--spa-vh', (host.clientHeight || innerHeight) / 100 + 'px');
    const ro = new ResizeObserver(vh); ro.observe(host);
    const htmlEl = document.createElement('div'); htmlEl.className = 'spa-html';
    const headEl = document.createElement('div'); headEl.className = 'spa-head';
    const bodyEl = document.createElement('div'); bodyEl.className = 'spa-body';
    [].forEach.call(doc.documentElement.attributes, (a) => { if (a.name !== 'class') htmlEl.setAttribute(a.name, a.value); else htmlEl.className += ' ' + a.value; });
    [].forEach.call(doc.body.attributes, (a) => { if (a.name !== 'class') bodyEl.setAttribute(a.name, a.value); else bodyEl.className += ' ' + a.value; });
    /* Ēnā pēc notikuma beigām event.target kļūst null (async apstrādātājiem «e.target.value = ''» lūztu) — saglabā īsto mērķi */
    EVT.forEach((t) => root.addEventListener(t, keepTarget, true));
    const base0 = document.createElement('style'); base0.textContent = BASE_CSS; root.appendChild(base0);
    root.appendChild(headEl); htmlEl.appendChild(bodyEl);

    let dead = false, mo2 = null, mo3 = null, langFn = null; const busy = new Set(), ivs = new Set(), real = [], local = Object.create(null), L = { message: [], storage: [], load: [], DOMContentLoaded: [], hashchange: [], popstate: [] };
    host.__spa = { destroy: () => destroy(), k };   // agrīns — mount() kļūdas gadījumā var iztīrīt
    const vis = () => !dead && !host.hidden && host.isConnected;
    const fixNode = (n) => { if (n && n.tagName === 'STYLE' && /(html|body|:root|\d[dsl]?vh)/.test(n.textContent)) n.textContent = rwCss(n.textContent, base); return n; };
    const isScript = (n) => n && n.tagName === 'SCRIPT';
    /* <head> lietotnei: stili → ēnā (pārrakstīti), skripti → īstajā dokumentā (izpildās kā parasti) */
    ['appendChild', 'insertBefore', 'append', 'prepend'].forEach((f) => {
      headEl[f] = function (n, ...a) { if (isScript(n)) return document.head[f === 'insertBefore' ? 'appendChild' : f](n); fixNode(n); return Element.prototype[f].call(this, n, ...a); };
    });
    const bound = new Map(), bind = (o, v, kk) => { if (typeof v !== 'function' || /^[A-Z]/.test(kk)) return v; const id = o === window ? 'w:' + kk : 'd:' + kk; let b = bound.get(id); if (!b) { b = v.bind(o); bound.set(id, b); } return b; };

    /* ---------- location (hash — lietotnes iekšējais, portāla URL netiek aiztikts) ---------- */
    let hash = url.hash;
    const loc = {
      get href() { return base + hash; }, set href(v) { nav(v); }, get hash() { return hash; },
      set hash(v) { const o = hash; v = String(v); hash = v ? (v[0] === '#' ? v : '#' + v) : ''; if (o !== hash) setTimeout(() => fire('hashchange', new HashChangeEvent('hashchange', { oldURL: base + o, newURL: base + hash }))); },
      get origin() { return url.origin; }, get protocol() { return url.protocol; }, get host() { return url.host; }, get hostname() { return url.hostname; },
      get port() { return url.port; }, get pathname() { return url.pathname; }, get search() { return url.search; },
      reload() { reload(); }, assign(v) { nav(v); }, replace(v) { nav(v); }, toString() { return base + hash; }
    };
    function nav(v) { const u = new URL(v, base); if (u.href.split('#')[0] === base && u.hash) { loc.hash = u.hash; return; } if (/^(blob|data):/.test(u.protocol)) { window.open(u.href, '_blank'); return; } window.location.assign(u.href); }   // blob/data (dokumenta atvēršana) — jaunā cilnē, portāls paliek
    function reload() { window.location.reload(); }   // portāls pēc pārlādes atkal atver to pašu lietotni (#k)
    /* history: īsts (portāla) vēstures steks, ieraksti marķēti {spa:k, st}; lietotnes «Atpakaļ» (popstate) strādā kā iframe. Adrese netiek mainīta (hash — portāla). */
    const ours = () => { const s = history.state; return s && s.spa === k ? s : null; };
    const mkSt = (st) => Object.assign({}, history.state && typeof history.state === 'object' ? history.state : {}, { spa: k, st });
    const hist = { get length() { return history.length; }, get state() { const s = ours(); return s ? s.st : null; }, scrollRestoration: 'auto',
      pushState(st) { if (!dead) history.pushState(mkSt(st), ''); }, replaceState(st) { if (dead) return; if (!ours() && st == null) return; history.replaceState(mkSt(st), ''); },
      back() { history.back(); }, forward() { history.forward(); }, go(n) { history.go(n); } };
    function fire(t, ev) { (L[t] || []).slice().forEach((f) => { try { f.call(win, ev); } catch (e) { setTimeout(() => { throw e; }); } }); }

    /* ---------- localStorage: tas pats, bet izmaiņas paziņo portālam (kā no iframe — storage notikums) ---------- */
    const lsw = {
      getItem: (a) => localStorage.getItem(a), key: (i) => localStorage.key(i), get length() { return localStorage.length; },
      setItem(a, v) { const o = localStorage.getItem(a); localStorage.setItem(a, v); note(a, o, String(v)); },
      removeItem(a) { const o = localStorage.getItem(a); localStorage.removeItem(a); note(a, o, null); },
      clear() { localStorage.clear(); }
    };
    function note(key, oldValue, newValue) { if (oldValue === newValue) return; try { window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, url: base, storageArea: localStorage })); } catch (e) {} }

    /* ---------- taimeri un notikumi (noņem, kad lietotni aizver) ---------- */
    const sI = (f, ms, ...a) => { const id = setInterval(() => { if (!dead) typeof f === 'function' ? f(...a) : 0; }, ms); ivs.add(id); return id; };
    const sT = (f, ms, ...a) => setTimeout(() => { if (!dead && typeof f === 'function') f(...a); }, ms);
    const cI = (id) => { ivs.delete(id); clearInterval(id); };
    const rAF = (f) => requestAnimationFrame((t) => { if (!dead) f(t); });
    function addL(tgt, t, f, o) {
      if (!f) return;
      if (tgt === 'w' && L[t]) { if (L[t].indexOf(f) === -1) L[t].push(f); return; }
      if (tgt === 'd' && (t === 'DOMContentLoaded' || t === 'readystatechange')) { if (L.DOMContentLoaded.indexOf(f) === -1) L.DOMContentLoaded.push(f); return; }
      const cap = o === true || !!(o && o.capture);
      if (real.some((x) => x.tgt === tgt && x.t === t && x.f === f && x.cap === cap)) return;   // kā addEventListener: tas pats (tips, funkcija, capture) netiek reģistrēts divreiz
      let el, g;
      if (tgt === 'w') { el = t === 'scroll' ? htmlEl : window; g = KEYS.test(t) || t === 'resize' ? function (e) { if (vis()) return f.call(win, e); } : function (e) { if (!dead) return f.call(win, e); }; }
      else if (t === 'visibilitychange' || t === 'selectionchange' || KEYS.test(t)) { el = document; g = KEYS.test(t) ? function (e) { if (vis()) return f.call(fdoc, e); } : function (e) { if (!dead) return f.call(fdoc, e); }; }
      else { el = root; g = f; }
      real.push({ tgt, t, f, el, g, o, cap }); el.addEventListener(t, g, o);
    }
    function remL(tgt, t, f, o) {
      if (L[t] && L[t].indexOf(f) !== -1) { L[t].splice(L[t].indexOf(f), 1); return; }
      const i = real.findIndex((x) => x.tgt === tgt && x.t === t && x.f === f); if (i === -1) return; const x = real.splice(i, 1)[0]; x.el.removeEventListener(t, x.g, o);
    }
    { const pop = () => { if (vis()) fire('popstate', new PopStateEvent('popstate', { state: hist.state })); }; window.addEventListener('popstate', pop); real.push({ el: window, t: 'popstate', g: pop }); }
    function destroy() { if (dead) return; dead = true; ro.disconnect(); try { mo2 && mo2.disconnect(); mo3 && mo3.disconnect(); } catch (e) {} if (langFn) langSubs.delete(langFn); ivs.forEach(clearInterval); ivs.clear(); real.forEach((x) => x.el.removeEventListener(x.t, x.g, x.o)); real.length = 0; Object.keys(L).forEach((t) => { L[t].length = 0; }); }

    /* ---------- window ---------- */
    const WIN = {
      document: () => fdoc, window: () => win, self: () => win, globalThis: () => win, frames: () => win, top: () => window, parent: () => window,
      location: () => loc, history: () => hist, localStorage: () => lsw, frameElement: () => null,
      addEventListener: () => (t, f, o) => addL('w', t, f, o), removeEventListener: () => (t, f, o) => remL('w', t, f, o),
      dispatchEvent: () => (e) => { if (L[e.type]) { fire(e.type, e); return true; } return window.dispatchEvent(e); },
      postMessage: () => (data) => setTimeout(() => fire('message', new MessageEvent('message', { data, origin: location.origin, source: win }))),
      scrollTo: () => (...a) => htmlEl.scrollTo(...a), scroll: () => (...a) => htmlEl.scrollTo(...a), scrollBy: () => (...a) => htmlEl.scrollBy(...a),
      scrollX: () => htmlEl.scrollLeft, scrollY: () => htmlEl.scrollTop, pageXOffset: () => htmlEl.scrollLeft, pageYOffset: () => htmlEl.scrollTop,
      innerWidth: () => host.clientWidth || innerWidth, innerHeight: () => host.clientHeight || innerHeight,
      SHEMBED: () => SHEMBED,
      /* print(): iframe drukā tikai savu saturu — te lietotnes kopija pagaidu ēnā, pārējais portāls drukā paslēpts */
      print: () => () => {
        if (!document.getElementById('spa-print-css')) { const c = document.createElement('style'); c.id = 'spa-print-css'; c.textContent = '@media print{html.spa-printing body>*:not(.spa-print){display:none!important}}'; document.head.appendChild(c); }
        const tmp = document.createElement('div'); tmp.className = 'spa-print'; const sr = tmp.attachShadow({ mode: 'open' });
        [].forEach.call(root.childNodes, (n) => sr.appendChild(n.cloneNode(true)));
        const st = document.createElement('style'); st.textContent = '.spa-html{position:static!important;overflow:visible!important}'; sr.appendChild(st);
        document.body.appendChild(tmp); document.documentElement.classList.add('spa-printing');
        const done = () => { document.documentElement.classList.remove('spa-printing'); tmp.remove(); };
        addEventListener('afterprint', done, { once: true }); setTimeout(done, 120000); window.print();
      },
      setInterval: () => sI, clearInterval: () => cI, setTimeout: () => sT, requestAnimationFrame: () => rAF,
      /* Leaflet: L.map('id') meklē document.getElementById — ēnā elements jāatrod pašiem */
      L: () => { const RL = window.L; if (!RL) return local.L; if (!lw || lw.t !== RL) lw = { t: RL, p: new Proxy(RL, { get: (t, q) => q === 'map' ? (el, o) => RL.map(typeof el === 'string' ? root.getElementById(el) : el, o) : t[q] }) }; return lw.p; }
    };
    let lw = null;
    const SHEMBED = { app: k, rect: () => host.getBoundingClientRect() };   // fixed elementiem: getBoundingClientRect ir ekrāna koordinātās, rāmis sākas zem portāla joslas
    const WIN_NAMES = Object.keys(WIN);
    const win = new Proxy(Object.create(null), {
      get(_, p) { if (typeof p === 'symbol') return window[p]; if (WIN[p]) return WIN[p](); if (p in local) return local[p]; if (LOCAL_ONLY.test(p)) return undefined; return bind(window, window[p], p); },
      set(_, p, v) { if (p === 'location') { nav(v); return true; } const m = typeof p === 'string' && /^on(message|storage|load|hashchange|popstate)$/.exec(p);
        if (m) { const t = m[1], old = local[p]; if (typeof old === 'function') remL('w', t, old); if (typeof v === 'function') addL('w', t, v); }   // window.onload = fn → kā addEventListener
        local[p] = v; return true; },
      has(_, p) { return p in WIN || p in local || p in window; },
      deleteProperty(_, p) { delete local[p]; return true; },
      defineProperty(_, p, d) { Object.defineProperty(local, p, d); return true; },
      getOwnPropertyDescriptor(_, p) { return p in local ? Object.getOwnPropertyDescriptor(local, p) : undefined; },
      ownKeys() { return Reflect.ownKeys(local); }
    });

    /* ---------- document ---------- */
    let title = doc.title;
    const gq = (s) => rwSel(String(s));
    const DOC = {
      body: () => bodyEl, documentElement: () => htmlEl, head: () => headEl, scrollingElement: () => htmlEl, defaultView: () => win, location: () => loc,
      currentScript: () => null, activeElement: () => root.activeElement || bodyEl,
      getElementById: () => (id) => root.getElementById(id),
      querySelector: () => (s) => root.querySelector(gq(s)) || (/^\s*(meta|link)\b/i.test(s) ? doc.head.querySelector(s) : null),   // meta/link (theme-color, manifest) — lietotnes parsētā <head>, portāla netiek aiztikts
      querySelectorAll: () => (s) => root.querySelectorAll(gq(s)),
      getElementsByClassName: () => (c) => htmlEl.getElementsByClassName(c), getElementsByTagName: () => (t) => /^(html|body|head)$/i.test(t) ? [{ html: htmlEl, body: bodyEl, head: headEl }[t.toLowerCase()]] : htmlEl.getElementsByTagName(t),
      getElementsByName: () => (n) => root.querySelectorAll('[name="' + CSS.escape(n) + '"]'),
      elementFromPoint: () => (x, y) => root.elementFromPoint(x, y), elementsFromPoint: () => (x, y) => root.elementsFromPoint(x, y),
      addEventListener: () => (t, f, o) => addL('d', t, f, o), removeEventListener: () => (t, f, o) => remL('d', t, f, o),
      write: () => () => { throw new Error('document.write nav atbalstīts'); }
    };
    const fdoc = new Proxy(Object.create(null), {
      get(_, p) { if (p === 'title') return title; if (typeof p === 'symbol') return document[p]; if (DOC[p]) return DOC[p](); return bind(document, document[p], p); },
      set(_, p, v) { if (p === 'title') title = String(v); else if (p === 'cookie') document.cookie = v; return true; },
      has(_, p) { return p in DOC || p in document; }
    });

    /* ---------- skriptu tvērums: brīvie vārdi (document, window, location, scrollTo, …) → lietotnes vide ---------- */
    const scope = new Proxy(Object.create(null), {
      has(_, p) { return typeof p === 'string' && !busy.has(p) && (p in WIN || p in local || LOCAL_ONLY.test(p)); },
      get(_, p) { if (p === Symbol.unscopables) return undefined; return win[p]; },
      set(_, p, v) { win[p] = v; return true; }
    });
    const compile = (body, name) => new Function('__s', '__x', '__exp', 'with(__s){return (function(){' + body + '\n}).call(__s.window)}\n//# sourceURL=spa-' + k + '-' + name + '.js');

    /* ---------- stili ---------- */
    const styleJobs = [];
    doc.querySelectorAll('link[rel~="stylesheet"][href], style').forEach((n) => {
      if (n.tagName === 'STYLE') { n.textContent = rwCss(n.textContent, base); if (n.closest('head')) styleJobs.push(Promise.resolve(n)); return; }   // body stili paliek savā vietā
      const href = new URL(n.getAttribute('href'), base).href;
      if (/fonts\.googleapis\.com/.test(href)) { if (!document.querySelector('link[href="' + CSS.escape(href) + '"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); } n.remove(); return; }
      const job = fetch(href).then((x) => { if (!x.ok) throw new Error('CSS ' + x.status + ' ' + href); return x.text(); }).then((t) => { const s = document.createElement('style'); s.textContent = rwCss(t, href); return s; });
      styleJobs.push(job); n.remove();
    });

    /* ---------- skripti (secībā; iekļautie dala vienu tvērumu, ārējie — katrs savā) ---------- */
    const parts = [];
    doc.querySelectorAll('script').forEach((n) => {
      const ty = (n.getAttribute('type') || '').trim().toLowerCase();
      if (ty && !/^(text|application)\/(x-)?javascript$/.test(ty) && ty !== 'module') { return; }
      if (ty === 'module') throw new Error('module skripti nav atbalstīti');
      if (n.hasAttribute('src')) parts.push({ src: new URL(n.getAttribute('src'), base).href, defer: n.defer || n.async });
      else parts.push({ code: n.textContent, head: !!n.closest('head') });
      n.remove();
    });
    await Promise.all(parts.filter((p) => p.src).map((p) => fetch(p.src).then((x) => { if (!x.ok) throw new Error('JS ' + x.status + ' ' + p.src); return x.text(); }).then((t) => { p.text = t; })));

    /* body saturs: relatīvās saites → absolūtas, iekļautie on…= apstrādātāji → tvērumā */
    doc.body.querySelectorAll('[src],[href],[action]').forEach((n) => ['src', 'href', 'action'].forEach((a) => { const v = n.getAttribute(a); if (v && !/^(#|data:|blob:|javascript:|mailto:|tel:|sms:|https?:)/i.test(v)) n.setAttribute(a, new URL(v, base).href); }));
    const inl = [];
    doc.body.querySelectorAll('*').forEach((n) => [].slice.call(n.attributes).forEach((a) => { if (/^on[a-z]+$/.test(a.name)) { inl.push([n, a.name, a.value]); } }));

    const heads = await Promise.all(styleJobs);
    if (!host.isConnected || dead) { destroy(); return host; }   // aizvērta ielādes laikā (piem. «Mēģināt vēlreiz» nomainīja uz iframe)
    heads.forEach((s) => headEl.appendChild(s));
    [].slice.call(doc.body.childNodes).forEach((n) => bodyEl.appendChild(document.importNode(n, true)));
    root.appendChild(htmlEl);
    /* importNode jau nokopēja on… atribūtus; tos nomaina ar funkcijām tvērumā */
    const map = new Map(); { const a = doc.body.querySelectorAll('*'), b = bodyEl.querySelectorAll('*'); for (let i = 0; i < a.length && i < b.length; i++) map.set(a[i], b[i]); }
    inl.forEach(([n, at, code]) => { const el = map.get(n); if (!el) return; el.removeAttribute(at); const f = new Function('__s', 'return function(event){with(__s){' + code + '\n}}')(scope); el[at] = f; });
    /* dinamiski (innerHTML veidnes): on…="fn()" atribūti jaunos elementos → funkcijas tvērumā (MutationObserver, izpildās pirms nākamā lietotāja notikuma) */
    const ONA = /^on[a-z]+$/;
    const conv = (el) => { if (!el || el.nodeType !== 1) return; [].slice.call(el.attributes).forEach((a) => { if (!ONA.test(a.name)) return; const code = a.value, at = a.name; el.removeAttribute(at); try { el[at] = new Function('__s', 'return function(event){with(__s){' + code + '\n}}')(scope); } catch (e) { console.warn('SPA on-atribūts', at, code, e); } }); };
    const convAll = (n) => { conv(n); if (n.querySelectorAll) n.querySelectorAll('*').forEach(conv); };
    const mo = new MutationObserver((ms) => { if (dead) return; ms.forEach((m) => { if (m.type === 'attributes') conv(m.target); else m.addedNodes.forEach(convAll); }); });
    mo.observe(bodyEl, { childList: true, subtree: true, attributes: true });
    mo2 = mo;

    /* izpilde: iekļautie skripti vienā funkcijā (kopīgi const/let/function kā vienā lapā), ārējie — atsevišķi tajā vietā */
    const ext = [], names = new Set();
    const strict = parts.some((p) => p.code && /^\s*['"]use strict['"]/.test(p.code));
    const run = parts.filter((p) => !p.defer);
    const body = run.map((p) => { if (p.code != null) { const ind = ((p.code.match(/^([ \t]*)\S/m) || [])[1]) || ''; (p.code.match(new RegExp('^' + ind + '(?:(?:async\\s+)?function\\s*\\*?|const|let|var|class)\\s+[A-Za-z_$][\\w$]*', 'gm')) || []).forEach((m) => names.add(m.trim().split(/[\s*]+/).pop())); return p.code.replace(/^\s*['"]use strict['"];?/, ''); }
      ext.push(compile(p.text, p.src.split('/').pop().split('?')[0])); return '__x[' + (ext.length - 1) + '](__s);'; }).join('\n;\n');
    /* lapas augšējā līmeņa vārdi ir globāli arī ārējiem skriptiem (window.toast, SHX konfigurācijā u.c.) — dod tos kā getterus */
    WIN_NAMES.forEach((n) => names.delete(n));
    const exp = '__exp({' + [...names].map((n) => JSON.stringify(n) + ':[()=>' + n + ',(v)=>{' + n + '=v}]').join(',') + '});';
    const main = compile((strict ? "'use strict';" : '') + exp + '\n' + body, 'main');
    const __x = ext.map((f) => (s) => f(s));
    const __exp = (o) => Object.keys(o).forEach((n) => { if (n in local) return; Object.defineProperty(local, n, { configurable: true, enumerable: true,
      get() { if (busy.has(n)) return undefined; busy.add(n); try { return o[n][0](); } catch (e) { if (e instanceof ReferenceError && !/before initialization/.test(e.message)) return undefined; throw e; } finally { busy.delete(n); } },
      set(v) { try { o[n][1](v); } catch (e) {}   // window.fn = wrapper → ar lapas augšējā līmeņa vārdu (function/let/var) saistīto arī lexiski, kā īstā window īpašība
        Object.defineProperty(local, n, { configurable: true, enumerable: true, writable: true, value: v }); } }); });

    host.__spa = { destroy, win, doc: fdoc, root, k };
    /* aizvērts jebkādā veidā (replaceWith, replaceChildren, parent.innerHTML), ne tikai host.remove() — tīra */
    if (host.parentNode) { mo3 = new MutationObserver(() => { if (!host.isConnected) destroy(); }); mo3.observe(host.parentNode, { childList: true }); }
    host.contentWindow = { postMessage: (data) => setTimeout(() => fire('message', new MessageEvent('message', { data, origin: location.origin, source: window }))) };
    /* valoda: portāla SHI.set iframes paziņo ar postMessage — bez iframe paziņo mēs (lietotnes SHI klausās 'message') */
    onLang(); langFn = (l) => { if (dead) return; const a = local.SHI; if (a && a.get && a.get() === l) return; fire('message', new MessageEvent('message', { data: { sh: 'lang', l }, origin: location.origin, source: window })); }; langSubs.add(langFn);
    const rm = host.remove; host.remove = function () { destroy(); return rm.call(this); };
    try { main(scope, __x, __exp); parts.filter((p) => p.defer).forEach((p) => compile(p.text, 'defer')(scope)); }
    catch (e) { destroy(); throw e; }
    setTimeout(() => { fire('DOMContentLoaded', new Event('DOMContentLoaded')); fire('load', new Event('load')); });
    return host;
  }
  window.shSpa = { mount, rwCss };
})();
