import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../src/index.js';

const BASE_ENV = {
  ANTHROPIC_API_KEY: 'sk-ant-test-secret',
  PROXY_AUTH_TOKEN: 'super-secret-bearer-token-123',
  MAX_TOKENS_CAP: '2048',
  MAX_BODY_BYTES: '512000',
  ALLOWED_MODELS: '',
  ALLOWED_EXTENSION_IDS: '',
  ALLOWED_ORIGINS: ''
};

function makeRequest(path, { method = 'GET', headers = {}, body } = {}) {
  return new Request(`https://voicereply.3fconstruction.net${path}`, {
    method,
    headers,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  });
}

test('GET /health returns 200 without auth', async () => {
  const worker = createWorkerHandler();
  const res = await worker.fetch(makeRequest('/health'), BASE_ENV);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'gmail-voice-reply-proxy');
});

test('OPTIONS returns CORS headers for chrome-extension origin', async () => {
  const worker = createWorkerHandler();
  const res = await worker.fetch(
    makeRequest('/draft', {
      method: 'OPTIONS',
      headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }
    }),
    BASE_ENV
  );
  assert.equal(res.status, 204);
  assert.equal(
    res.headers.get('access-control-allow-origin'),
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
  );
  assert.match(res.headers.get('access-control-allow-headers') || '', /Authorization/);
});

test('GET /me enforces Bearer token and fails closed if PROXY_AUTH_TOKEN is missing', async () => {
  const worker = createWorkerHandler();

  const misconfigured = await worker.fetch(
    makeRequest('/me', { headers: { authorization: 'Bearer anything' } }),
    { ...BASE_ENV, PROXY_AUTH_TOKEN: '' }
  );
  assert.equal(misconfigured.status, 503);

  const missing = await worker.fetch(makeRequest('/me'), BASE_ENV);
  assert.equal(missing.status, 401);

  const wrong = await worker.fetch(
    makeRequest('/me', { headers: { authorization: 'Bearer wrong-token' } }),
    BASE_ENV
  );
  assert.equal(wrong.status, 401);

  const ok = await worker.fetch(
    makeRequest('/me', { headers: { authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}` } }),
    BASE_ENV
  );
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body, { ok: true, user: { id: 'owner', role: 'admin' } });
});

test('ALLOWED_EXTENSION_IDS blocks disallowed origins and allows listed extension ID', async () => {
  const worker = createWorkerHandler();
  const lockedEnv = {
    ...BASE_ENV,
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  };

  const blocked = await worker.fetch(
    makeRequest('/me', {
      headers: {
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`,
        origin: 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      }
    }),
    lockedEnv
  );
  assert.equal(blocked.status, 403);

  const allowed = await worker.fetch(
    makeRequest('/me', {
      headers: {
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`,
        origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      }
    }),
    lockedEnv
  );
  assert.equal(allowed.status, 200);
  assert.equal(
    allowed.headers.get('access-control-allow-origin'),
    'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  );
});

test('POST /draft sanitizes payload, caps max_tokens, forwards secret, and streams SSE back', async () => {
  let capturedUrl = null;
  let capturedInit = null;

  const fakeFetch = async (url, init) => {
    capturedUrl = url;
    capturedInit = init;

    const sse = [
      'event: content_block_delta',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi Alex,"}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      ''
    ].join('\n');

    return new Response(sse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' }
    });
  };

  const worker = createWorkerHandler(fakeFetch);
  const res = await worker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`,
        origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      },
      body: {
        model: 'claude-sonnet-4-6',
        max_tokens: 99999,
        temperature: 5,
        stream: true,
        system: 'You draft replies.',
        messages: [{ role: 'user', content: 'Say thanks and confirm Tuesday.' }],
        tools: [{ name: 'should_be_stripped' }]
      }
    }),
    BASE_ENV
  );

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
  assert.equal(capturedInit.headers['x-api-key'], BASE_ENV.ANTHROPIC_API_KEY);
  assert.equal(capturedInit.headers['anthropic-version'], '2023-06-01');

  const forwardedBody = JSON.parse(capturedInit.body);
  assert.equal(forwardedBody.model, 'claude-sonnet-4-6');
  assert.equal(forwardedBody.max_tokens, 2048);
  assert.equal(forwardedBody.temperature, 1);
  assert.equal(forwardedBody.tools, undefined);
  assert.equal(forwardedBody.stream, true);

  const text = await res.text();
  assert.match(text, /Hi Alex,/);
});

test('POST /draft auto-migrates retired claude-sonnet-4-5 to claude-sonnet-5-5 and omits temperature', async () => {
  let forwarded = null;
  const worker = createWorkerHandler(async (_url, init) => {
    forwarded = JSON.parse(init.body);
    return new Response(JSON.stringify({ content: [{ text: 'Done' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  });

  const res = await worker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        model: 'claude-sonnet-4-5',
        temperature: 0.4,
        stream: false,
        messages: [{ role: 'user', content: 'Hello' }]
      }
    }),
    BASE_ENV
  );

  assert.equal(res.status, 200);
  assert.equal(forwarded.model, 'claude-sonnet-5-5');
  assert.equal(forwarded.temperature, undefined);
});

test('POST /draft rejects disallowed models and oversized payloads', async () => {
  const worker = createWorkerHandler(async () => {
    throw new Error('Upstream should not be called');
  });

  const badModel = await worker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hello' }]
      }
    }),
    BASE_ENV
  );
  assert.equal(badModel.status, 400);

  const pinnedModelEnv = { ...BASE_ENV, ALLOWED_MODELS: 'claude-sonnet-5-5' };
  const notInAllowlist = await worker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        model: 'claude-opus-5-5',
        messages: [{ role: 'user', content: 'hello' }]
      }
    }),
    pinnedModelEnv
  );
  assert.equal(notInAllowlist.status, 400);

  const tooBig = await worker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'x'.repeat(20_000) }]
      })
    }),
    { ...BASE_ENV, MAX_BODY_BYTES: '16384' }
  );
  assert.equal(tooBig.status, 413);
});

test('POST /draft maps upstream 401 to 502 and preserves retry-after on 429', async () => {
  const authFailWorker = createWorkerHandler(
    async () =>
      new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' }
      })
  );

  const authFailRes = await authFailWorker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'hi' }]
      }
    }),
    BASE_ENV
  );
  assert.equal(authFailRes.status, 502);
  const authFailJson = await authFailRes.json();
  assert.equal(authFailJson.error.type, 'UPSTREAM_AUTH_ERROR');

  const rateLimitWorker = createWorkerHandler(
    async () =>
      new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': '7'
        }
      })
  );

  const rlRes = await rateLimitWorker.fetch(
    makeRequest('/draft', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'hi' }]
      }
    }),
    BASE_ENV
  );
  assert.equal(rlRes.status, 429);
  assert.equal(rlRes.headers.get('retry-after'), '7');
});

test('POST /transcribe enforces auth, calls Workers AI Whisper, and normalizes language', async () => {
  let capturedModel = null;
  let capturedInput = null;

  const envWithAi = {
    ...BASE_ENV,
    WHISPER_MODEL: '@cf/openai/whisper-large-v3-turbo',
    MAX_AUDIO_BYTES: '10000000',
    AI: {
      async run(model, input) {
        capturedModel = model;
        capturedInput = input;
        return { text: '  Tell Sarah Tuesday morning works.  ' };
      }
    }
  };

  const worker = createWorkerHandler();

  const unauth = await worker.fetch(
    makeRequest('/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { audio: 'SGVsbG8=' }
    }),
    envWithAi
  );
  assert.equal(unauth.status, 401);

  const noAi = await worker.fetch(
    makeRequest('/transcribe', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: { audio: 'SGVsbG8=' }
    }),
    BASE_ENV
  );
  assert.equal(noAi.status, 503);

  const ok = await worker.fetch(
    makeRequest('/transcribe', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: {
        audio: 'data:audio/webm;base64,SGVsbG8gd29ybGQ=',
        language: 'en-US'
      }
    }),
    envWithAi
  );
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body, { ok: true, text: 'Tell Sarah Tuesday morning works.' });
  assert.equal(capturedModel, '@cf/openai/whisper-large-v3-turbo');
  assert.deepEqual(capturedInput, {
    audio: 'SGVsbG8gd29ybGQ=',
    task: 'transcribe',
    language: 'en'
  });
});

test('POST /transcribe supports raw binary audio and rejects empty payloads', async () => {
  let capturedAudio = '';
  const envWithAi = {
    ...BASE_ENV,
    AI: {
      async run(_model, input) {
        capturedAudio = input.audio;
        return { text: 'Raw audio works.' };
      }
    }
  };

  const worker = createWorkerHandler();

  const empty = await worker.fetch(
    makeRequest('/transcribe', {
      method: 'POST',
      headers: {
        'content-type': 'audio/webm',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: ''
    }),
    envWithAi
  );
  assert.equal(empty.status, 400);

  const rawOk = await worker.fetch(
    makeRequest('/transcribe?lang=es-MX', {
      method: 'POST',
      headers: {
        'content-type': 'audio/webm',
        authorization: `Bearer ${BASE_ENV.PROXY_AUTH_TOKEN}`
      },
      body: 'binary-audio-bytes'
    }),
    envWithAi
  );
  assert.equal(rawOk.status, 200);
  assert.equal(capturedAudio, btoa('binary-audio-bytes'));
  assert.deepEqual(await rawOk.json(), { ok: true, text: 'Raw audio works.' });
});
