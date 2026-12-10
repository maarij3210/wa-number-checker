// WA Number Checker: background service worker.
// Takes one-click check requests from pages, enforces the safety limits
// (one check at a time and a daily cap), forwards
// the number to your open WhatsApp Web tab, and saves the result.

const DEFAULTS = { dailyLimit: 100 };
const WA_URL = 'https://web.whatsapp.com/*';
const QUERY_TIMEOUT_MS = 3500; // safety net only; the page side gives up after ~1.5 s

let queue = Promise.resolve(); // runs checks strictly one after another

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

async function getSettings() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  return {
    dailyLimit: Math.max(1, Number(s.dailyLimit) || DEFAULTS.dailyLimit),
  };
}

async function getUsage() {
  const { usage } = await chrome.storage.local.get({ usage: null });
  if (!usage || usage.date !== today()) return { date: today(), count: 0 };
  return usage;
}

async function findWaTab() {
  const tabs = await chrome.tabs.query({ url: WA_URL });
  return tabs[0] || null;
}

function sendToTab(tabId, msg, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ error: 'WhatsApp Web did not answer in time. Reload the WhatsApp tab and try again.' }), timeoutMs);
    chrome.tabs.sendMessage(tabId, msg, (resp) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        resolve({ noBridge: true, error: 'Reload the WhatsApp Web tab once (it was open before the extension was loaded).' });
      } else {
        resolve(resp || { error: 'No answer from WhatsApp Web.' });
      }
    });
  });
}

// When each WhatsApp tab started "connecting", so the popup can tell
// "still connecting" from "connection failed".
const connectingSince = new Map();
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') connectingSince.delete(tabId); // reloaded: start the clock again
});
chrome.tabs.onRemoved.addListener((tabId) => connectingSince.delete(tabId));

async function waStatus() {
  const tab = await findWaTab();
  if (!tab) return { open: false };
  const s = await sendToTab(tab.id, { type: 'WA_STATUS' }, 2000);
  const connected = !s.error && s.library && s.ready && s.loginState !== 'no';
  let connectingMs = 0;
  if (connected || s.loginState === 'no') {
    connectingSince.delete(tab.id);
  } else {
    if (!connectingSince.has(tab.id)) connectingSince.set(tab.id, Date.now());
    connectingMs = Date.now() - connectingSince.get(tab.id);
  }
  return { open: true, tabId: tab.id, connectingMs, ...s };
}

async function doCheck(digits, display, page, force, business) {
  if (!/^\d{7,15}$/.test(digits)) return { error: 'Not a valid international number.' };

  // 1. Saved result? Then no WhatsApp lookup is needed (unless the result is clicked again).
  const { results } = await chrome.storage.local.get({ results: {} });
  if (!force && results[digits]) {
    // Already checked: just fill in the business name if it was missing.
    if (business && !results[digits].business) {
      results[digits].business = business;
      await chrome.storage.local.set({ results });
    }
    return { ...results[digits], cached: true };
  }

  // 2. Daily cap.
  const settings = await getSettings();
  const usage = await getUsage();
  if (usage.count >= settings.dailyLimit) {
    return { error: `Daily limit reached (${settings.dailyLimit}). Change it in the extension popup, or try tomorrow.` };
  }

  // 3. WhatsApp Web tab must be open.
  const tab = await findWaTab();
  if (!tab) return { error: 'Open web.whatsapp.com in a tab and log in with your spare number.' };

  // 4. Ask WhatsApp right away (no waiting between clicks).
  const resp = await sendToTab(tab.id, { type: 'WA_QUERY', digits }, QUERY_TIMEOUT_MS);
  if (resp.reachedWhatsApp) {
    usage.count += 1;
    await chrome.storage.local.set({ usage });
  }
  if (resp.error) return { error: resp.error };

  const result = {
    exists: !!resp.exists,
    biz: !!resp.biz,
    name: resp.name || '',
    waId: resp.waId || '',
    display: display || '+' + digits,
    business: business || '',
    page: page || '',
    checkedAt: Date.now(),
  };
  const latest = (await chrome.storage.local.get({ results: {} })).results;
  latest[digits] = result;
  await chrome.storage.local.set({ results: latest });
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'WA_CHECK') {
    // Chain onto the queue so only one lookup ever runs at a time.
    const job = queue.then(() => doCheck(String(msg.digits || ''), msg.display, msg.page, !!msg.force, String(msg.business || '').slice(0, 150)));
    queue = job.catch(() => {});
    job.then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === 'WA_NAME') {
    // Add a business name to an already-saved result that has none.
    // Runs through the same queue as checks, so two saves never overwrite each other.
    queue = queue.then(async () => {
      const digits = String(msg.digits || '');
      const business = String(msg.business || '').slice(0, 150);
      const { results } = await chrome.storage.local.get({ results: {} });
      if (business && results[digits] && !results[digits].business) {
        results[digits].business = business;
        await chrome.storage.local.set({ results });
      }
    }).catch(() => {});
    return false;
  }
  if (msg?.type === 'RESET_USAGE') {
    // Set today's used checks back to 0 (lets you go past the daily cap).
    queue = queue.then(() => chrome.storage.local.set({ usage: { date: today(), count: 0 } })).catch(() => {});
    queue.then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'WA_RELOAD' || msg?.type === 'WA_SHOW') {
    (async () => {
      const tab = await findWaTab();
      if (!tab) {
        await chrome.tabs.create({ url: 'https://web.whatsapp.com/', pinned: true });
      } else if (msg.type === 'WA_RELOAD') {
        connectingSince.delete(tab.id);
        await chrome.tabs.reload(tab.id);
      } else {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg?.type === 'POPUP_STATUS') {
    (async () => {
      const [status, settings, usage] = await Promise.all([waStatus(), getSettings(), getUsage()]);
      sendResponse({ status, settings, usage });
    })();
    return true;
  }
  return false;
});

// After an update, drop saved "❌ No" results: older versions could save a false
// "No" when WhatsApp Web's lookup was broken. "✅" results are kept.
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== 'update' || !/^1\.0\./.test(details.previousVersion || '')) return;
  const { results } = await chrome.storage.local.get({ results: {} });
  let removed = 0;
  for (const [digits, r] of Object.entries(results)) {
    if (!r.exists) {
      delete results[digits];
      removed++;
    }
  }
  if (removed) await chrome.storage.local.set({ results });
});

// Show "OFF" on the toolbar icon while the extension is switched off.
async function updateOnOffBadge() {
  const { enabled } = await chrome.storage.sync.get({ enabled: true });
  await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
  await chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
}
chrome.runtime.onStartup.addListener(updateOnOffBadge);
chrome.runtime.onInstalled.addListener(updateOnOffBadge);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.enabled) updateOnOffBadge();
});
