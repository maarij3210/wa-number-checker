// WA Number Checker: content script for normal web pages (Google Maps, websites, search).
// Finds phone numbers in the page text and adds a small badge after each one:
//   [Mobile/Landline] [chat] [copy] [Check WA]
// It never checks numbers by itself: "Check WA" only runs when you click it.

(() => {
  if (window.__wancLoaded) return;
  window.__wancLoaded = true;

  const LPN = window.libphonenumber;
  if (!LPN) return;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'CANVAS', 'IFRAME', 'TITLE', 'HEAD']);
  const HAS_DIGITS = /\d[\d\s().\-\/]{5,}\d/; // quick filter before running the full parser

  let defaultCountry = 'BN';   // what the parser uses on this page
  let fallbackCountry = 'BN';  // the country picked in the popup
  let autoCountry = true;

  // Country-code domains that are mostly used as generic (.io, .co, .ai, .me ...) are ignored.
  const GENERIC_TLDS = new Set(['io', 'co', 'ai', 'me', 'tv', 'ly', 'fm', 'cc', 'ws', 'to', 'gg', 'sh', 'ac', 'la', 'so', 'st', 'vc', 'nu', 'tk', 'ml', 'ga', 'cf', 'gq', 'is', 'im', 'gl', 'ps', 'cx', 'af', 'sx', 'bz']);

  // Guess the country from the website: the Google "gl" setting, then the domain ending.
  function countryFromPage() {
    const known = new Set(LPN.getCountries());
    try {
      const gl = new URLSearchParams(location.search).get('gl');
      if (gl && known.has(gl.toUpperCase())) return gl.toUpperCase();
    } catch (_) {}
    let tld = location.hostname.split('.').pop().toLowerCase();
    if (tld === 'uk') tld = 'gb';
    if (tld.length === 2 && !GENERIC_TLDS.has(tld) && known.has(tld.toUpperCase())) return tld.toUpperCase();
    return null;
  }

  function applyCountry() {
    defaultCountry = (autoCountry && countryFromPage()) || fallbackCountry || 'BN';
  }
  let results = {}; // digits -> saved check result (from chrome.storage.local)

  // textNode -> { text, badges: [] }
  const tracked = new Map();

  // ---------- helpers ----------

  function typeLabel(phone) {
    let t;
    try { t = phone.getType(); } catch (_) { t = undefined; }
    switch (t) {
      case 'MOBILE': return { text: 'Mobile', icon: 'mobile', title: 'Mobile number: likely to be on WhatsApp', cls: 'mobile' };
      case 'FIXED_LINE': return { text: 'Landline', icon: 'phone', title: 'Landline: rarely on WhatsApp', cls: 'landline' };
      case 'FIXED_LINE_OR_MOBILE': return { text: 'Mob/Land', icon: 'phone', title: 'Could be mobile or landline (e.g. US/Canada)', cls: 'unknown', either: true };
      case 'TOLL_FREE': return { text: 'Toll-free', icon: 'phone', title: 'Toll-free number', cls: 'landline' };
      case 'VOIP': return { text: 'VoIP', icon: 'phone', title: 'VoIP number', cls: 'unknown' };
      default: return { text: 'Phone', icon: 'phone', title: 'Number type unknown', cls: 'unknown' };
    }
  }

  // Small line icons (drawn for this extension), 24x24 grid.
  const ICONS = {
    mobile: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/>',
    phone: '<path d="M5 3.5h3.2l1.6 4.2-2 1.3a11 11 0 0 0 5.2 5.2l1.3-2 4.2 1.6V17a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 3 5.7 2 2 0 0 1 5 3.5z"/>',
    chat: '<path d="M20.5 11.6a8.4 8.4 0 0 1-12.3 7.5L3.5 20.5l1.4-4.5a8.4 8.4 0 1 1 15.6-4.4z"/>',
    copy: '<rect x="9" y="9" width="11.5" height="11.5" rx="2.2"/><path d="M15 5.5V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h.5"/>',
    done: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    cross: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
    spin: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  };

  // Fill a control with an icon and optional label (both from fixed text above).
  function setContent(node, icon, label, short) {
    node.textContent = '';
    const holder = document.createElement('span');
    holder.className = 'wanc-ico' + (icon === 'spin' ? ' wanc-spin' : '');
    holder.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[icon] + '</svg>';
    node.appendChild(holder);
    if (label) {
      const t = document.createElement('span');
      t.className = 'wanc-label';
      t.textContent = label;
      node.appendChild(t);
    }
    if (short) {
      const t2 = document.createElement('span');
      t2.className = 'wanc-label wanc-short';
      t2.textContent = short;
      node.appendChild(t2);
    }
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Our controls live inside other sites' buttons/links (e.g. Google Maps' phone row),
  // so stop the click from reaching the page.
  function guard(node, handler) {
    ['pointerdown', 'mousedown', 'mouseup', 'touchstart'].forEach((ev) =>
      node.addEventListener(ev, (e) => e.stopPropagation(), true)
    );
    node.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handler(e);
    }, true);
  }

  // Small message box fixed to the corner of the screen, so it is never cut off by the page.
  let toastBox = null;
  let toastTimer = null;
  function toast(msg, kind) {
    if (!toastBox) {
      toastBox = el('div', 'wanc-toast');
      document.documentElement.appendChild(toastBox);
    }
    toastBox.textContent = msg;
    toastBox.className = 'wanc-toast wanc-show' + (kind ? ' wanc-toast-' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastBox.classList.remove('wanc-show'), 6000);
  }

  // The check button doubles as the result: Check WA -> On WhatsApp / Business / Not on WA.
  function showResult(check, r) {
    check.className = 'wanc-btn wanc-check';
    if (!r) {
      setContent(check, 'search', 'Check WA', 'Check');
      check.title = 'Check this number on your open WhatsApp Web tab';
      return;
    }
    if (r.error) {
      check.classList.add('wanc-err');
      setContent(check, 'alert', 'Retry', 'Retry');
      check.title = r.error + ' (click to try again)';
      return;
    }
    const when = r.checkedAt ? new Date(r.checkedAt).toLocaleString() : '';
    if (r.exists) {
      check.classList.add('wanc-yes');
      setContent(check, 'done', r.biz ? 'WA Business' : 'On WhatsApp', r.biz ? 'Biz' : 'On WA');
      check.title = (r.biz ? 'WhatsApp Business' : 'On WhatsApp') + (r.name ? ' · ' + r.name : '') +
        ' · checked ' + when + ' (click to recheck)';
    } else {
      check.classList.add('wanc-no');
      setContent(check, 'cross', 'Not on WA', 'No WA');
      check.title = 'Not on WhatsApp · checked ' + when + ' (click to recheck)';
    }
  }

  // ---------- business name ----------
  function cleanName(v) {
    return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  }

  // Containers around the number, from closest outwards, stopping before one that
  // also holds another number's badge (that would be a different listing).
  function ownContainers(badge, max) {
    const out = [];
    for (let p = badge.parentElement, i = 0; p && p !== document.body && i < max; p = p.parentElement, i++) {
      const others = [...p.querySelectorAll('.wanc-badge')].some((b) => b !== badge && b.dataset.wancDigits !== badge.dataset.wancDigits);
      if (others) break;
      out.push(p);
    }
    return out;
  }

  const PLACE_LINK = 'a[href*="/maps/place/"]';

  // Find the business a number belongs to.
  function businessName(badge) {
    const onGoogle = /(^|\.)google\.[a-z.]+$/.test(location.hostname);
    if (onGoogle) {
      // Google Maps business panel (one business open): the panel is labelled with the name.
      const main = badge.closest('[role="main"][aria-label]');
      if (main) return cleanName(main.getAttribute('aria-label') || main.querySelector('h1')?.textContent);
      // Results list: climb to the listing card, the smallest box holding exactly one
      // link to a place; that link is labelled with the business name.
      const boxes = ownContainers(badge, 20);
      for (const p of boxes) {
        const links = p.querySelectorAll(PLACE_LINK);
        if (links.length === 1) {
          const a = links[0];
          const name = cleanName(a.getAttribute('aria-label') || a.textContent);
          if (name) return name;
        }
        if (links.length > 1) break; // reached the whole list: stop
      }
      // Older layouts: a card labelled with the name.
      const card = badge.closest('[role="article"][aria-label]');
      if (card) return cleanName(card.getAttribute('aria-label'));
      // Google Search results: the listing's heading.
      for (const p of boxes.slice(0, 8)) {
        const h = p.querySelector('[role="heading"], h1, h2, h3, .fontHeadlineSmall');
        if (h && cleanName(h.textContent)) return cleanName(h.textContent);
      }
      return ''; // on Google the page title ("Google Maps") is not a business name
    }
    // Any other website: its own site name, else the page title.
    const og = document.querySelector('meta[property="og:site_name"]')?.content;
    if (og) return cleanName(og);
    return cleanName(document.title.split(/\s[|–—·-]\s/)[0]);
  }

  // A number checked before without a business name: save the name now (no WhatsApp lookup).
  function fillMissingName(badge) {
    const r = results[badge.dataset.wancDigits];
    if (!r || r.business) return;
    const business = businessName(badge);
    if (!business) return;
    r.business = business;
    try {
      chrome.runtime.sendMessage({ type: 'WA_NAME', digits: badge.dataset.wancDigits, business });
    } catch (_) {}
  }

  function makeBadge(phone, showNumber) {
    const digits = phone.number.replace(/\D/g, ''); // e.g. 6733340106
    const intl = phone.formatInternational();     // e.g. +673 334 0106
    const type = typeLabel(phone);

    const badge = el('span', 'wanc-badge');
    badge.dataset.wancDigits = digits;
    badge.dataset.wancType = type.either ? 'either' : type.cls; // mobile / either / landline / unknown
    badge.title = intl;

    if (showNumber) badge.appendChild(el('span', 'wanc-num', intl));
    const typeChip = el('span', 'wanc-type wanc-' + type.cls);
    setContent(typeChip, type.icon, type.text);
    typeChip.title = type.title + ' · ' + intl;
    badge.appendChild(typeChip);

    const chat = el('span', 'wanc-btn wanc-icon wanc-chat');
    setContent(chat, 'chat');
    chat.title = 'Open WhatsApp chat (wa.me/' + digits + ')';
    guard(chat, () => window.open('https://wa.me/' + digits, '_blank', 'noopener'));
    badge.appendChild(chat);

    const copy = el('span', 'wanc-btn wanc-icon wanc-copy');
    setContent(copy, 'copy');
    copy.title = 'Copy ' + intl;
    guard(copy, async () => {
      let ok = true;
      try {
        await navigator.clipboard.writeText(intl);
      } catch (_) {
        ok = false;
      }
      setContent(copy, ok ? 'done' : 'cross');
      copy.classList.add(ok ? 'wanc-copied' : 'wanc-copyfail');
      setTimeout(() => {
        setContent(copy, 'copy');
        copy.classList.remove('wanc-copied', 'wanc-copyfail');
      }, 1200);
    });
    badge.appendChild(copy);

    const check = el('span', 'wanc-btn wanc-check');
    badge.appendChild(check);
    showResult(check, results[digits]);

    // Runs one check. Returns a promise with the answer (used by Auto check too).
    function runCheck(auto) {
      if (check.dataset.busy) return Promise.resolve(null);
      check.dataset.busy = '1';
      check.className = 'wanc-btn wanc-check wanc-busy';
      setContent(check, 'spin', 'Checking', '');
      check.title = 'Checking…';
      return new Promise((done) => {
        chrome.runtime.sendMessage(
          { type: 'WA_CHECK', digits, display: intl, business: businessName(badge), page: location.hostname, force: !auto && !!results[digits] },
          (resp) => {
            delete check.dataset.busy;
            if (chrome.runtime.lastError) resp = { error: 'The extension was reloaded. Refresh this page.' };
            resp = resp || { error: 'No answer from the extension.' };
            if (!resp.error) results[digits] = resp;
            showResult(check, resp);
            fitBadge(badge);
            // Same number shown elsewhere on the page: show the answer there too.
            if (!resp.error) {
              document.querySelectorAll('.wanc-badge').forEach((b) => {
                if (b === badge || b.dataset.wancDigits !== digits) return;
                const c = b.querySelector('.wanc-check');
                if (c && !c.dataset.busy) {
                  showResult(c, resp);
                  fitBadge(b);
                }
              });
            }
            if (resp.error && !auto) toast('WA Number Checker: ' + resp.error, 'err');
            done(resp);
          }
        );
      });
    }
    badge.__wancRun = runCheck;
    guard(check, () => runCheck(false));

    return badge;
  }

  // ---------- scanning ----------

  function shouldSkip(node) {
    for (let p = node.parentElement; p; p = p.parentElement) {
      if (SKIP_TAGS.has(p.tagName)) return true;
      if (p.isContentEditable) return true;
      if (p.classList && p.classList.contains('wanc-badge')) return true;
    }
    return false;
  }

  function removeBadges(textNode) {
    const t = tracked.get(textNode);
    if (!t) return;
    t.badges.forEach((b) => b.remove());
    tracked.delete(textNode);
  }

  function processTextNode(node) {
    const text = node.data;
    const prev = tracked.get(node);
    if (prev) {
      if (prev.text === text) return; // unchanged
      removeBadges(node);             // text changed (e.g. Maps switched business)
    }
    if (!HAS_DIGITS.test(text)) return;
    if (shouldSkip(node)) return;

    let found = [];
    try {
      found = LPN.findNumbers(text, { defaultCountry, v2: true })
        .map((m) => m.number)
        .filter((p) => p && p.isValid());
    } catch (_) {
      return;
    }
    if (!found.length) {
      tracked.set(node, { text, badges: [] });
      return;
    }

    // Insert badges right after the text node, without changing the site's own text.
    const badges = [];
    let ref = node;
    const seen = new Set();
    for (const phone of found) {
      if (seen.has(phone.number)) continue;
      seen.add(phone.number);
      const badge = makeBadge(phone, found.length > 1);
      ref.parentNode.insertBefore(badge, ref.nextSibling);
      ref = badge;
      badges.push(badge);
    }
    tracked.set(node, { text, badges });
    badges.forEach(fitBadge);
    badges.forEach(fillMissingName);
    if (autoCheck) badges.forEach(queueAuto);
  }

  // Keep every badge on ONE row of buttons. Steps, until it fits:
  //   1. next to the number   2. on its own line below   3. icon-only type label   4. short result words
  function clipRight(badge) {
    let right = document.documentElement.clientWidth;
    let p = badge.parentElement;
    for (let i = 0; p && i < 8; i++, p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflow === 'hidden') {
        right = Math.min(right, p.getBoundingClientRect().right);
        break;
      }
    }
    return right;
  }

  function fits(badge) {
    const r = badge.getBoundingClientRect();
    if (!r.width) return true; // hidden; nothing to do
    if (badge.scrollWidth > badge.clientWidth + 1) return false; // squeezed by its container
    return r.right <= clipRight(badge) + 0.5;
  }

  function fitBadge(badge) {
    requestAnimationFrame(() => {
      if (!badge.isConnected) return;
      badge.classList.remove('wanc-block', 'wanc-compact', 'wanc-tiny');
      if (fits(badge)) return;
      badge.classList.add('wanc-block');
      if (fits(badge)) return;
      badge.classList.add('wanc-compact');
      if (fits(badge)) return;
      badge.classList.add('wanc-tiny');
    });
  }

  function scan(root) {
    if (!root || !document.body) return;
    applyCountry(); // pages like Google Maps change their URL without reloading
    // Drop badges whose number text has left the page.
    for (const [node, t] of tracked) {
      if (!node.isConnected) {
        t.badges.forEach((b) => b.remove());
        tracked.delete(node);
      }
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    nodes.forEach(processTextNode);
  }

  // Pages like Google Maps change constantly, so rescan shortly after changes settle.
  let timer = null;
  function scheduleScan() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      scan(document.body);
    }, 600);
  }

  let observer = null;
  let enabled = true;

  // ---------- Auto check (optional, off by default) ----------
  // Checks every new MOBILE number on the page by itself, one at a time with a short pause.
  // Also checks "Mob/Land" numbers (US/Canada can't be told apart). Landlines are left for a manual click.
  // Stops for this page at the first problem (daily limit, WhatsApp tab closed...).
  let autoCheck = false;
  let autoPaused = false;
  const autoQueue = [];
  let autoRunning = false;
  const AUTO_GAP_MS = 1000;

  function queueAuto(badge) {
    if (!autoCheck || autoPaused || !enabled) return;
    // Landlines are rarely on WhatsApp: skip them. "Mob/Land" numbers (US, Canada...) can be either, so check them.
    const kind = badge.dataset.wancType;
    if (kind !== 'mobile' && kind !== 'either') return;
    if (results[badge.dataset.wancDigits] || badge.dataset.wancQueued) return;
    badge.dataset.wancQueued = '1';
    autoQueue.push(badge);
    runAuto();
  }

  async function runAuto() {
    if (autoRunning) return;
    autoRunning = true;
    while (autoQueue.length && autoCheck && !autoPaused && enabled) {
      const badge = autoQueue.shift();
      delete badge.dataset.wancQueued;
      if (!badge.isConnected || results[badge.dataset.wancDigits] || !badge.__wancRun) continue;
      const resp = await badge.__wancRun(true);
      if (resp && resp.error) {
        autoPaused = true;
        toast('Auto check paused: ' + resp.error, 'err');
        break;
      }
      if (resp && !resp.cached) await new Promise((r) => setTimeout(r, AUTO_GAP_MS));
    }
    autoQueue.length = 0;
    document.querySelectorAll('.wanc-badge[data-wanc-queued]').forEach((b) => delete b.dataset.wancQueued);
    autoRunning = false;
  }

  function autoAll() {
    document.querySelectorAll('.wanc-badge').forEach(queueAuto);
  }

  function start() {
    if (observer) return;
    scan(document.body);
    observer = new MutationObserver((muts) => {
      for (const m of muts) {
        const t = m.target;
        const inBadge = (t.nodeType === 1 ? t : t.parentElement)?.closest?.('.wanc-badge');
        if (!inBadge) { scheduleScan(); return; }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  // Extension switched off: remove every badge and stop watching the page.
  function stop() {
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = null;
    for (const node of [...tracked.keys()]) removeBadges(node);
    document.querySelectorAll('.wanc-badge').forEach((b) => b.remove());
  }

  // ---------- settings / saved results ----------

  chrome.storage.sync.get({ defaultCountry: 'BN', autoCountry: true, enabled: true, autoCheck: false }, (s) => {
    fallbackCountry = s.defaultCountry || 'BN';
    autoCountry = s.autoCountry !== false;
    enabled = s.enabled !== false;
    autoCheck = s.autoCheck === true;
    applyCountry();
    chrome.storage.local.get({ results: {} }, (l) => {
      results = l.results || {};
      if (enabled) start();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.results) {
      results = changes.results.newValue || {};
      document.querySelectorAll('.wanc-badge').forEach((b) => {
        const check = b.querySelector('.wanc-check');
        if (check && !check.dataset.busy) {
          showResult(check, results[b.dataset.wancDigits]);
          fitBadge(b);
        }
      });
    }
    if (area === 'sync' && changes.autoCheck) {
      autoCheck = changes.autoCheck.newValue === true;
      autoPaused = false;
      if (autoCheck && enabled) autoAll();
    }
    if (area === 'sync' && changes.enabled) {
      enabled = changes.enabled.newValue !== false;
      if (enabled) start();
      else stop();
      return;
    }
    if (area === 'sync' && (changes.defaultCountry || changes.autoCountry) && enabled) {
      if (changes.defaultCountry) fallbackCountry = changes.defaultCountry.newValue || 'BN';
      if (changes.autoCountry) autoCountry = changes.autoCountry.newValue !== false;
      applyCountry();
      for (const node of [...tracked.keys()]) removeBadges(node);
      scan(document.body);
    }
  });
})();
