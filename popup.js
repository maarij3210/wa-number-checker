const $ = (id) => document.getElementById(id);

// Every country libphonenumber knows (about 245), with English names and calling codes.
function allCountries() {
  const LPN = window.libphonenumber;
  let names = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch (_) {}
  return LPN.getCountries()
    .map((code) => {
      let name = code;
      try {
        name = (names && names.of(code)) || code;
      } catch (_) {}
      return { code, name, dial: LPN.getCountryCallingCode(code) };
    })
    .sort((x, y) => x.name.localeCompare(y.name));
}

let COUNTRIES = [];

// Several countries share a dial code (+44: UK, Guernsey, Jersey...): pick the main one.
function mainCountryForDial(dial) {
  if (!/^\d{1,4}$/.test(dial)) return null;
  try {
    const main = new window.libphonenumber.Metadata().getCountryCodesForCallingCode(dial)?.[0];
    return (main && COUNTRIES.find((c) => c.code === main)) || null;
  } catch (_) {
    return null;
  }
}

// Best match for a search: exact code, then exact dial code, then name start, then name contains.
function matchCountry(query) {
  const q = (query || '').trim().toLowerCase().replace(/^\+/, '');
  if (!q) return null;
  return (
    COUNTRIES.find((c) => c.code.toLowerCase() === q) ||
    mainCountryForDial(q) ||
    COUNTRIES.find((c) => c.dial === q) ||
    COUNTRIES.find((c) => c.name.toLowerCase().startsWith(q)) ||
    COUNTRIES.find((c) => c.name.toLowerCase().includes(q)) ||
    null
  );
}

function fillCountries(selected, filter) {
  const sel = $('defaultCountry');
  const q = (filter || '').trim().toLowerCase().replace(/^\+/, '');
  sel.innerHTML = '';
  let list = COUNTRIES.filter(
    (c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q || c.dial.startsWith(q)
  );
  // Keep the current choice visible even when it doesn't match the search.
  if (!list.some((c) => c.code === selected)) {
    const cur = COUNTRIES.find((c) => c.code === selected);
    if (cur) list = [cur, ...list];
  }
  for (const c of list) {
    const o = document.createElement('option');
    o.value = c.code;
    o.textContent = `${c.name} (+${c.dial})`;
    sel.appendChild(o);
  }
  sel.value = selected;
}

function renderAuto(on) {
  $('autoCheck').checked = on;
  $('autoBox').classList.toggle('on', on);
}

function renderOnOff(on) {
  $('onoff').checked = on;
  $('onoffText').textContent = on ? 'On' : 'Off';
  document.body.classList.toggle('off', !on);
}

// How long WhatsApp Web may stay on "connecting" before we call it failed.
// It usually connects in 2-5 s; a fresh start with many chats can take ~8 s.
const CONNECT_TIMEOUT_MS = 10000;

// One light: Connected (green), Connecting (amber, blinking), Not connected / failed (red).
// Under a red light, a short fix with the right button.
function renderStatus(s) {
  let state, label, hint = '', buttons = [];
  if (!s || !s.open) {
    state = 'bad';
    label = 'WhatsApp not connected';
    hint = 'Open WhatsApp Web in a separate tab and log in with your spare number.';
    buttons = ['openWa'];
  } else if (s.loginState === 'no') {
    state = 'bad';
    label = 'WhatsApp logged out';
    hint = 'Scan the QR code in the WhatsApp tab with your spare phone.';
    buttons = ['showWa'];
  } else if (s.noBridge) {
    state = 'bad';
    label = 'WhatsApp connection failed';
    hint = 'The WhatsApp tab was opened before the extension was loaded. Reload it once.';
    buttons = ['reloadWa'];
  } else if (s.error || !s.library || !s.ready) {
    if ((s.connectingMs || 0) >= CONNECT_TIMEOUT_MS) {
      state = 'bad';
      label = 'WhatsApp connection failed';
      hint = "WhatsApp Web didn't finish connecting. Reload it, or open the WhatsApp tab and check it's logged in.";
      buttons = ['reloadWa', 'showWa'];
    } else {
      state = 'warn';
      label = 'WhatsApp connecting…';
    }
  } else {
    state = 'ok';
    label = 'WhatsApp connected';
  }
  $('pill').className = 'pill ' + state;
  $('statusText').textContent = label;
  $('waHelp').hidden = !hint;
  $('waHint').textContent = hint;
  for (const id of ['openWa', 'reloadWa', 'showWa']) $(id).hidden = !buttons.includes(id);
  return state;
}

function renderUsage(usage, settings) {
  $('usageText').textContent = `${usage.count} of ${settings.dailyLimit} checks used`;
  $('usageBar').style.width = Math.min(100, (usage.count / settings.dailyLimit) * 100) + '%';
}

function resultText(r) {
  if (!r.exists) return ['Not on WA', 'no'];
  return [r.biz ? 'WA Business' : 'On WA', 'yes'];
}

async function renderHistory() {
  const { results } = await chrome.storage.local.get({ results: {} });
  const rows = Object.entries(results).sort((a, b) => b[1].checkedAt - a[1].checkedAt);
  $('count').textContent = rows.length;
  const box = $('history');
  box.innerHTML = '';
  if (!rows.length) {
    box.innerHTML = '<div class="muted">No numbers checked yet. Click “Check WA” next to a number on any page.</div>';
    return;
  }
  const table = document.createElement('table');
  for (const [digits, r] of rows) {
    const tr = document.createElement('tr');
    const [label, cls] = resultText(r);
    const td1 = document.createElement('td');
    const biz = document.createElement('div');
    biz.className = 'bizname';
    biz.textContent = r.business || r.name || '(no business name)';
    const num = document.createElement('div');
    num.className = 'muted';
    num.textContent = r.display || '+' + digits;
    td1.append(biz, num);
    const td2 = document.createElement('td');
    td2.className = cls;
    td2.textContent = label;
    const td3 = document.createElement('td');
    td3.className = 'r muted';
    td3.textContent = new Date(r.checkedAt).toLocaleDateString();
    tr.append(td1, td2, td3);
    table.appendChild(tr);
  }
  box.appendChild(table);
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function exportCsv() {
  const { results } = await chrome.storage.local.get({ results: {} });
  const lines = [['Business name', 'Number', 'WhatsApp', 'WhatsApp Business account', 'WhatsApp verified name', 'wa.me link', 'Found on', 'Checked at'].join(',')];
  for (const [digits, r] of Object.entries(results)) {
    lines.push([
      r.business || '',
      r.display || '+' + digits,
      r.exists ? 'Yes' : 'No',
      r.biz ? 'Yes' : 'No',
      r.name || '',
      'https://wa.me/' + digits,
      r.page || '',
      new Date(r.checkedAt).toISOString(),
    ].map(csvCell).join(','));
  }
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'whatsapp-checks-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
}

async function init() {
  const sync = await chrome.storage.sync.get({ defaultCountry: 'BN', autoCountry: true, dailyLimit: 100 });
  COUNTRIES = allCountries();
  fillCountries(sync.defaultCountry);
  $('autoCountry').checked = !!sync.autoCountry;
  $('countrySearch').oninput = () => {
    const q = $('countrySearch').value;
    fillCountries($('defaultCountry').value, q);
    // Typing a search selects the best match, so you can press Save straight away.
    const match = matchCountry(q);
    if (match) $('defaultCountry').value = match.code;
  };
  $('dailyLimit').value = sync.dailyLimit;

  // Keep the light up to date while the popup is open (e.g. Connecting -> Connected).
  const refreshStatus = () =>
    chrome.runtime.sendMessage({ type: 'POPUP_STATUS' }, (resp) => {
      if (chrome.runtime.lastError || !resp) return renderStatus(null);
      renderStatus(resp.status);
      renderUsage(resp.usage, resp.settings);
    });
  refreshStatus();
  setInterval(refreshStatus, 2000);

  $('resetUsage').onclick = () =>
    chrome.runtime.sendMessage({ type: 'RESET_USAGE' }, () => {
      $('resetUsage').textContent = 'Done';
      setTimeout(() => ($('resetUsage').textContent = 'Reset'), 1200);
      refreshStatus();
    });
  renderHistory();

  $('openWa').onclick = () => chrome.runtime.sendMessage({ type: 'WA_SHOW' }, refreshStatus);
  $('showWa').onclick = () => chrome.runtime.sendMessage({ type: 'WA_SHOW' });
  $('reloadWa').onclick = () => {
    $('reloadWa').textContent = 'Reloading…';
    chrome.runtime.sendMessage({ type: 'WA_RELOAD' }, () => {
      $('reloadWa').textContent = 'Reload WhatsApp';
      refreshStatus();
    });
  };

  $('save').onclick = async () => {
    const dailyLimit = Math.max(1, Number($('dailyLimit').value) || 100);
    await chrome.storage.sync.set({ defaultCountry: $('defaultCountry').value, autoCountry: $('autoCountry').checked, dailyLimit });
    $('dailyLimit').value = dailyLimit;
    $('saved').textContent = 'Saved';
    setTimeout(() => ($('saved').textContent = ''), 1500);
    chrome.runtime.sendMessage({ type: 'POPUP_STATUS' }, (resp) => resp && renderUsage(resp.usage, resp.settings));
  };

  $('export').onclick = exportCsv;

  // Auto check switch (red, with ban-risk warning): takes effect at once.
  const { autoCheck } = await chrome.storage.sync.get({ autoCheck: false });
  renderAuto(autoCheck === true);
  $('autoCheck').onchange = async () => {
    await chrome.storage.sync.set({ autoCheck: $('autoCheck').checked });
    renderAuto($('autoCheck').checked);
  };

  // On/Off switch: takes effect at once on every open page.
  const { enabled } = await chrome.storage.sync.get({ enabled: true });
  renderOnOff(enabled !== false);
  $('onoff').onchange = async () => {
    await chrome.storage.sync.set({ enabled: $('onoff').checked });
    renderOnOff($('onoff').checked);
  };
  $('clear').onclick = async () => {
    if (!confirm('Delete all saved check results? Numbers will need to be checked again.')) return;
    await chrome.storage.local.set({ results: {} });
    renderHistory();
  };
}

init();
