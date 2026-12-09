/**
 * MV3 Service Worker: Anthropic Messages API streaming, retries, timeout, and proxy support.
 */

import { buildSystemPrompt, buildUserMessage } from './prompts.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const RETIRED_MODELS = {
  'claude-sonnet-4-5': 'claude-sonnet-5-5'
};
const STREAM_IDLE_TIMEOUT_MS = 45_000;
const BACKOFF_MS = [1000, 3000];

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === 'TRANSCRIBE') {
    handleTranscribeRequest(msg)
      .then((result) => sendResponse(result))
      .catch((err) =>
        sendResponse({
          ok: false,
          code: err?.code || 'TRANSCRIBE_ERROR',
          message: err?.message || 'Failed to transcribe audio.'
        })
      );
    return true;
  }

  return false;
});

async function handleTranscribeRequest(msg) {
  const settings = await loadSettings();
  if (!settings.proxyUrl) {
    return {
      ok: false,
      code: 'NO_PROXY',
      message: 'Configure a Backend Proxy URL in Options to use cloud voice transcription.'
    };
  }

  const audioBase64 = typeof msg.audioBase64 === 'string' ? msg.audioBase64.trim() : '';
  if (!audioBase64) {
    return { ok: false, code: 'NO_SPEECH', message: "Didn't catch anything." };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);

  try {
    const headers = { 'content-type': 'application/json' };
    if (settings.proxyAuthToken) {
      headers.authorization = `Bearer ${settings.proxyAuthToken}`;
    }

    const response = await fetchWithRetry(
      `${settings.proxyUrl}/transcribe`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audio: audioBase64,
          language: msg.lang || 'en-US'
        })
      },
      controller.signal
    );

    const data = await response.json();
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    return { ok: true, text };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        code: 'TIMEOUT',
        message: 'Timed out waiting for speech transcription (60s).'
      };
    }
    return {
      ok: false,
      code: err?.code || 'TRANSCRIBE_ERROR',
      message: err?.message || 'Failed to transcribe audio.'
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function loadSettings() {
  const [localData, syncData] = await Promise.all([
    chrome.storage.local.get({ apiKey: '', proxyAuthToken: '' }),
    chrome.storage.sync.get({
      proxyUrl: '',
      model: DEFAULT_MODEL,
      tonePreset: 'auto',
      userName: '',
      tokenBudget: 12000,
      nonStreamingDebug: false
    })
  ]);

  const rawModel = (syncData.model || DEFAULT_MODEL).trim();
  const model = RETIRED_MODELS[rawModel] || rawModel;

  return {
    apiKey: (localData.apiKey || '').trim(),
    proxyAuthToken: (localData.proxyAuthToken || '').trim(),
    proxyUrl: (syncData.proxyUrl || '').trim().replace(/\/+$/, ''),
    model,
    tonePreset: syncData.tonePreset || 'auto',
    userName: (syncData.userName || '').trim(),
    tokenBudget: Number(syncData.tokenBudget) || 12000,
    nonStreamingDebug: Boolean(syncData.nonStreamingDebug)
  };
}

function parseRetryAfterMs(headers, attemptIndex) {
  const raw = headers.get('retry-after');
  if (raw) {
    const seconds = Number(raw);
    if (!Number.isNaN(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 30_000);
    }
    const dateMs = Date.parse(raw);
    if (!Number.isNaN(dateMs)) {
      const delta = dateMs - Date.now();
      if (delta > 0) return Math.min(delta, 30_000);
    }
  }
  return BACKOFF_MS[Math.min(attemptIndex, BACKOFF_MS.length - 1)];
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

function safePost(port, payload) {
  try {
    port.postMessage(payload);
  } catch {
    // Port already disconnected
  }
}

async function fetchWithRetry(url, init, signal) {
  const maxRetries = BACKOFF_MS.length;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...init, signal });
    } catch (err) {
      if (signal.aborted) throw err;
      if (attempt < maxRetries) {
        await sleep(BACKOFF_MS[attempt], signal);
        continue;
      }
      throw new Error('Network error contacting Claude API.');
    }

    if (response.ok) {
      return response;
    }

    const status = response.status;
    let errorMessage = `Request failed (${status})`;
    try {
      const body = await response.json();
      if (body?.error?.message) {
        errorMessage = body.error.message;
      }
    } catch {
      // Non-JSON error body
    }

    if (status === 401) {
      const authErr = new Error(errorMessage || 'Invalid or missing Anthropic API key.');
      authErr.code = 'AUTH_ERROR';
      throw authErr;
    }

    const shouldRetry = status === 429 || status === 529 || status >= 500;
    if (shouldRetry && attempt < maxRetries) {
      const waitMs =
        status === 429
          ? parseRetryAfterMs(response.headers, attempt)
          : BACKOFF_MS[attempt];
      await sleep(waitMs, signal);
      continue;
    }

    const apiErr = new Error(errorMessage);
    apiErr.code = status === 429 ? 'RATE_LIMIT' : status === 529 ? 'OVERLOADED' : 'API_ERROR';
    throw apiErr;
  }
  throw new Error('Request failed after retries.');
}

async function consumeSseStream(response, port, controller) {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Response stream unavailable.');
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = '';
  let timedOut = false;

  let idleTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, STREAM_IDLE_TIMEOUT_MS);

  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, STREAM_IDLE_TIMEOUT_MS);
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      resetIdleTimer();
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const rawData = line.slice(5).trim();
          if (!rawData || rawData === '[DONE]') continue;

          let parsed;
          try {
            parsed = JSON.parse(rawData);
          } catch {
            continue;
          }

          if (currentEvent === 'error' || parsed.type === 'error') {
            const msg = parsed?.error?.message || parsed?.error?.type || 'Stream error from Claude.';
            const err = new Error(msg);
            err.code = parsed?.error?.type === 'overloaded_error' ? 'OVERLOADED' : 'API_ERROR';
            throw err;
          }

          if (
            (currentEvent === 'content_block_delta' || parsed.type === 'content_block_delta') &&
            parsed?.delta?.type === 'text_delta' &&
            typeof parsed.delta.text === 'string'
          ) {
            safePost(port, { type: 'DELTA', text: parsed.delta.text });
          }

          if (currentEvent === 'message_stop' || parsed.type === 'message_stop') {
            safePost(port, { type: 'DONE' });
            return;
          }
        } else if (line === '') {
          currentEvent = '';
        }
      }
    }

    safePost(port, { type: 'DONE' });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error('Timed out waiting for Claude response (45s).');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(idleTimer);
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release error
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'draft') return;

  let activeController = null;

  port.onDisconnect.addListener(() => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'CANCEL') {
      activeController?.abort();
      activeController = null;
      return;
    }

    if (msg?.type !== 'GENERATE') return;

    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;

    try {
      const settings = await loadSettings();
      const useProxy = Boolean(settings.proxyUrl);

      if (!useProxy && !settings.apiKey) {
        safePost(port, {
          type: 'ERROR',
          code: 'AUTH_ERROR',
          message: 'Add your Anthropic API key in Options to generate drafts.'
        });
        return;
      }

      const effectiveUserName = settings.userName || msg.userName || 'the user';
      const systemPrompt = buildSystemPrompt(effectiveUserName, settings.tonePreset);
      const userContent = buildUserMessage({
        threadText: msg.threadText,
        replyType: msg.replyType,
        userName: effectiveUserName,
        spokenIntent: msg.spokenIntent
      });

      const stream = !settings.nonStreamingDebug;
      const requestBody = {
        model: settings.model || DEFAULT_MODEL,
        max_tokens: 2048,
        stream,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }]
      };

      const targetUrl = useProxy ? `${settings.proxyUrl}/draft` : ANTHROPIC_URL;
      const headers = {
        'content-type': 'application/json'
      };

      if (useProxy) {
        if (settings.proxyAuthToken) {
          headers.authorization = `Bearer ${settings.proxyAuthToken}`;
        }
      } else {
        headers['x-api-key'] = settings.apiKey;
        headers['anthropic-version'] = ANTHROPIC_VERSION;
        headers['anthropic-dangerous-direct-browser-access'] = 'true';
      }

      const response = await fetchWithRetry(
        targetUrl,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody)
        },
        controller.signal
      );

      if (!stream) {
        const data = await response.json();
        const text = data?.content?.[0]?.text ?? '';
        if (text) {
          safePost(port, { type: 'DELTA', text });
        }
        safePost(port, { type: 'DONE' });
      } else {
        await consumeSseStream(response, port, controller);
      }
    } catch (err) {
      if (err?.name === 'AbortError' && err?.code !== 'TIMEOUT') {
        return;
      }
      safePost(port, {
        type: 'ERROR',
        code: err?.code || 'API_ERROR',
        message: err?.message || 'Failed to generate draft.'
      });
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  });
});
