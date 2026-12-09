/**
 * Options page logic: stores secrets (API key & proxy auth token) in chrome.storage.local
 * and non-secret prefs in chrome.storage.sync.
 */

const DEFAULTS = {
  proxyUrl: '',
  model: 'claude-sonnet-5-5',
  userName: '',
  tonePreset: 'auto',
  speechLang: 'en-US',
  tokenBudget: 12000,
  nonStreamingDebug: false
};
const RETIRED_MODELS = {
  'claude-sonnet-4-5': 'claude-sonnet-5-5'
};

const form = document.getElementById('options-form');
const apiKeyInput = document.getElementById('apiKey');
const toggleKeyBtn = document.getElementById('toggleKey');
const proxyUrlInput = document.getElementById('proxyUrl');
const testProxyBtn = document.getElementById('testProxy');
const proxyAuthTokenInput = document.getElementById('proxyAuthToken');
const toggleProxyTokenBtn = document.getElementById('toggleProxyToken');
const modelInput = document.getElementById('model');
const userNameInput = document.getElementById('userName');
const tonePresetSelect = document.getElementById('tonePreset');
const speechLangSelect = document.getElementById('speechLang');
const tokenBudgetInput = document.getElementById('tokenBudget');
const nonStreamingCheckbox = document.getElementById('nonStreamingDebug');
const statusEl = document.getElementById('status');

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle('error', isError);
}

function wireSecretToggle(inputEl, btnEl) {
  btnEl.addEventListener('click', () => {
    const revealing = inputEl.type === 'password';
    inputEl.type = revealing ? 'text' : 'password';
    btnEl.textContent = revealing ? 'Hide' : 'Show';
  });
}

async function ensureProxyOriginPermission(rawProxyUrl) {
  const normalized = rawProxyUrl.trim().replace(/\/+$/, '');
  if (!normalized) return { ok: true, url: '' };

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      error: 'Please enter a valid proxy URL (e.g., https://voicereply.3fconstruction.net).'
    };
  }

  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return {
      ok: false,
      error: 'Proxy URL must use HTTPS (except localhost / 127.0.0.1).'
    };
  }

  const originPattern = `${parsed.origin}/*`;
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) {
    return { ok: false, error: 'Host permission for the proxy domain was denied.' };
  }

  return { ok: true, url: normalized };
}

async function loadOptions() {
  const [localData, syncData] = await Promise.all([
    chrome.storage.local.get({ apiKey: '', proxyAuthToken: '' }),
    chrome.storage.sync.get(DEFAULTS)
  ]);

  apiKeyInput.value = localData.apiKey || '';
  proxyAuthTokenInput.value = localData.proxyAuthToken || '';
  proxyUrlInput.value = syncData.proxyUrl || '';
  const rawModel = (syncData.model || DEFAULTS.model).trim();
  modelInput.value = RETIRED_MODELS[rawModel] || rawModel;
  userNameInput.value = syncData.userName || '';
  tonePresetSelect.value = syncData.tonePreset || DEFAULTS.tonePreset;
  speechLangSelect.value = syncData.speechLang || DEFAULTS.speechLang;
  tokenBudgetInput.value = String(syncData.tokenBudget || DEFAULTS.tokenBudget);
  nonStreamingCheckbox.checked = Boolean(syncData.nonStreamingDebug);
}

wireSecretToggle(apiKeyInput, toggleKeyBtn);
wireSecretToggle(proxyAuthTokenInput, toggleProxyTokenBtn);

testProxyBtn.addEventListener('click', async () => {
  setStatus('');
  const rawUrl = proxyUrlInput.value.trim();
  if (!rawUrl) {
    setStatus('Enter a Backend Proxy URL first.', true);
    return;
  }

  const perm = await ensureProxyOriginPermission(rawUrl);
  if (!perm.ok) {
    setStatus(perm.error, true);
    return;
  }

  testProxyBtn.disabled = true;
  setStatus('Testing proxy connection…');

  try {
    const token = proxyAuthTokenInput.value.trim();
    const headers = {};
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${perm.url}/me`, { method: 'GET', headers });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Non-JSON response
    }

    if (res.ok && data?.ok) {
      const userId = data.user?.id || 'authenticated';
      setStatus(`Connected to proxy (${userId}).`);
    } else {
      const msg = data?.error?.message || `Proxy returned HTTP ${res.status}.`;
      setStatus(msg, true);
    }
  } catch {
    setStatus('Could not reach proxy URL. Check the domain and network.', true);
  } finally {
    testProxyBtn.disabled = false;
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setStatus('');

  const perm = await ensureProxyOriginPermission(proxyUrlInput.value);
  if (!perm.ok) {
    setStatus(perm.error, true);
    return;
  }

  const tokenBudget = Math.max(1000, Math.min(100000, Number(tokenBudgetInput.value) || 12000));

  await Promise.all([
    chrome.storage.local.set({
      apiKey: apiKeyInput.value.trim(),
      proxyAuthToken: proxyAuthTokenInput.value.trim()
    }),
    chrome.storage.sync.set({
      proxyUrl: perm.url,
      model: modelInput.value.trim() || DEFAULTS.model,
      userName: userNameInput.value.trim(),
      tonePreset: tonePresetSelect.value,
      speechLang: speechLangSelect.value,
      tokenBudget,
      nonStreamingDebug: nonStreamingCheckbox.checked
    })
  ]);

  setStatus('Settings saved.');
  setTimeout(() => {
    if (statusEl.textContent === 'Settings saved.') {
      setStatus('');
    }
  }, 2500);
});

loadOptions();
