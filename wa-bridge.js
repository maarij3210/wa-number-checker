// WA Number Checker: bridge on web.whatsapp.com (extension side).
// Content scripts cannot reach WhatsApp Web's internal code, so this passes
// requests from the background worker to wa-main.js (page side) and back.

(() => {
  const pending = new Map();
  let nextId = 1;

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__wanc !== 'res') return;
    const cb = pending.get(e.data.id);
    if (!cb) return;
    pending.delete(e.data.id);
    cb(e.data.payload);
  });

  function ask(action, digits, timeoutMs) {
    return new Promise((resolve) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ error: 'WhatsApp Web is still loading. Wait until your chats appear, then try again.' });
      }, timeoutMs);
      pending.set(id, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      window.postMessage({ __wanc: 'req', id, action, digits }, location.origin);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'WA_STATUS') {
      ask('status', null, 1500).then(sendResponse);
      return true;
    }
    if (msg?.type === 'WA_QUERY') {
      ask('query', msg.digits, 3000).then(sendResponse);
      return true;
    }
    return false;
  });
})();
