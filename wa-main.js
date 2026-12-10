// WA Number Checker: page side of web.whatsapp.com.
// Runs next to WhatsApp Web's own code, where the wa-js library (window.WPP)
// can ask WhatsApp whether a number is registered. It sends no messages and
// does not add the number to your contacts.

(() => {
  const reply = (id, payload) => window.postMessage({ __wanc: 'res', id, payload }, location.origin);

  function wpp() {
    return window.WPP;
  }

  function isReady() {
    const W = wpp();
    return !!(W && (W.isFullReady || W.isReady));
  }

  function waitReady(timeoutMs) {
    return new Promise((resolve) => {
      if (isReady()) return resolve(true);
      const start = Date.now();
      const t = setInterval(() => {
        if (isReady()) {
          clearInterval(t);
          resolve(true);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(t);
          resolve(false);
        }
      }, 250);
    });
  }

  // Login state from the page itself. wa-js's WPP.conn.isAuthenticated() breaks
  // when WhatsApp Web changes ("Module isAuthenticated was not found"), so it is not used.
  // Returns 'yes', 'no' (QR code showing) or 'unknown'.
  function loginState() {
    if (document.querySelector('#pane-side, #side, [data-testid="chat-list"]')) return 'yes';
    if (document.querySelector('canvas[aria-label*="QR" i], [data-ref] canvas, [data-testid="qrcode"]')) return 'no';
    try {
      if (localStorage.getItem('last-wid-md') || localStorage.getItem('last-wid')) return 'yes';
    } catch (_) {}
    return 'unknown';
  }

  function widToString(w) {
    if (!w) return '';
    if (typeof w === 'string') return w;
    if (typeof w.toString === 'function') {
      const s = w.toString();
      if (s && s !== '[object Object]') return s;
    }
    return w._serialized || w.user || '';
  }

  // ---------- Direct lookup through WhatsApp Web's own modules ----------
  // wa-js breaks whenever WhatsApp renames its internals, and when it breaks its
  // lookup quietly answers "not found". So we first look for WhatsApp's own
  // lookup function ourselves, by what it exports rather than by module name.

  let lastError = '';
  const found = {}; // cache: key -> { name, exp }

  function modulesMap() {
    try {
      return window.require('__debug').modulesMap || null;
    } catch (_) {
      return null;
    }
  }

  // Search only modules WhatsApp has already started (no side effects).
  function findModule(key, test, hint) {
    if (found[key]) return found[key];
    const mm = modulesMap();
    if (!mm) return null;
    const names = Object.keys(mm);
    const ordered = names.filter((n) => hint.test(n)).concat(names.filter((n) => !hint.test(n)));
    for (const n of ordered) {
      const m = mm[n];
      if (!m || !m.factoryFinished) continue;
      let exp;
      try {
        exp = window.require(n);
      } catch (_) {
        continue;
      }
      try {
        if (exp && test(exp)) return (found[key] = { name: n, exp });
      } catch (_) {}
    }
    return null;
  }

  function lookupModule() {
    return findModule('lookup', (e) => typeof e.queryWidExists === 'function', /exist|usync|contact|query/i);
  }

  function widFactory() {
    return findModule('wid', (e) => typeof e.createWid === 'function', /widfactory|wid/i);
  }

  function waBuild() {
    try {
      if (window.Debug?.VERSION) return String(window.Debug.VERSION);
    } catch (_) {}
    const b = findModule('build', (e) => typeof (e.VERSION_STR || e.VERSION_BASE) === 'string', /buildconstants|version/i);
    return b ? String(b.exp.VERSION_STR || b.exp.VERSION_BASE) : '';
  }

  // A normal lookup answers in about half a second. If it takes longer than this,
  // something is wrong, so give up quickly instead of spinning.
  const LOOKUP_MS = 1500;
  const LOAD_WAIT_MS = 1000;

  function failText(e) {
    return /timed out/.test(String(e?.message || e))
      ? "WhatsApp didn't answer in time. Click Retry."
      : 'WhatsApp lookup failed: ' + lastError;
  }

  function withTimeout(promise, ms, what) {
    return Promise.race([
      promise,
      new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out')), ms)),
    ]);
  }

  function shape(r) {
    return {
      reachedWhatsApp: true,
      exists: true,
      biz: !!r.biz,
      name: r.bizInfo?.verifiedName?.name || '',
      waId: widToString(r.wid),
    };
  }

  async function directQuery(digits) {
    const L = lookupModule();
    const W = widFactory();
    if (!L || !W) return null; // not available, try the next method
    const wid = W.exp.createWid(digits + '@c.us');
    const r = await withTimeout(L.exp.queryWidExists(wid), LOOKUP_MS, 'WhatsApp lookup');
    if (!r) return { reachedWhatsApp: true, exists: false, via: 'direct' };
    return { ...shape(r), via: 'direct' };
  }

  async function wajsQuery(digits) {
    if (!wpp() || !isReady()) return null;
    const contact = wpp().contact;
    const fn = contact && (contact.queryWidExists || contact.queryExists);
    if (typeof fn !== 'function') return null;
    const r = await withTimeout(fn.call(contact, digits + '@c.us'), LOOKUP_MS, 'wa-js lookup');
    if (r) return { ...shape(r), via: 'wa-js' };
    // wa-js also answers "null" when its lookup is broken, so a "no" from it can't be trusted.
    return {
      reachedWhatsApp: true,
      error: "Couldn't confirm. Possibly not on WhatsApp, but WhatsApp Web's lookup isn't fully available. Use 💬 to check by hand.",
    };
  }

  async function status() {
    const L = lookupModule();
    const W = widFactory();
    return {
      library: !!wpp(),
      ready: isReady() || !!(L && W),
      loggedIn: loginState() === 'yes',
      loginState: loginState(),
      waVersion: waBuild(),
      wajsVersion: wpp()?.version || '',
      lookup: L && W ? 'direct (' + L.name + ')' : isReady() ? 'wa-js only' : 'none',
      lastError,
    };
  }

  async function query(digits) {
    if (!/^\d{7,15}$/.test(String(digits || ''))) return { error: 'Not a valid number.' };
    if (loginState() === 'no') return { error: 'WhatsApp Web is not logged in. Scan the QR code with your spare phone.' };

    // WhatsApp Web loads its parts gradually; give it a moment right after opening.
    const start = Date.now();
    while (!(lookupModule() && widFactory()) && !isReady() && Date.now() - start < LOAD_WAIT_MS) {
      await new Promise((r) => setTimeout(r, 200));
    }

    try {
      const d = await directQuery(digits);
      if (d) {
        lastError = '';
        return d;
      }
    } catch (e) {
      lastError = 'direct: ' + String(e?.message || e).slice(0, 150);
      return { reachedWhatsApp: true, error: failText(e) };
    }

    try {
      const w = await wajsQuery(digits);
      if (w) {
        if (w.error) lastError = 'wa-js: no confirmed result';
        return w;
      }
    } catch (e) {
      lastError = 'wa-js: ' + String(e?.message || e).slice(0, 150);
      return { reachedWhatsApp: true, error: failText(e) };
    }

    lastError = 'no lookup method found';
    return {
      error: "WhatsApp Web's lookup function wasn't found. Wait until your chats load fully, open any chat once, then try again.",
    };
  }

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.__wanc !== 'req') return;
    const { id, action, digits } = e.data;
    let payload;
    try {
      payload = action === 'status' ? await status() : action === 'query' ? await query(digits) : { error: 'Unknown action' };
    } catch (err) {
      payload = { error: String(err?.message || err) };
    }
    reply(id, payload);
  });
})();
