/**
 * Cloudflare Worker proxy for Gmail Voice Reply.
 *
 * Holds `ANTHROPIC_API_KEY` server-side, authenticates callers via Bearer token,
 * validates/sanitizes the payload, and pipes Anthropic SSE streams or JSON back.
 */

import { authenticateRequest, buildCorsHeaders } from './auth.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-sonnet-4-5';
const DEFAULT_MAX_TOKENS_CAP = 2048;
const DEFAULT_MAX_BODY_BYTES = 512_000; // 512 KB

function jsonResponse(payload, status, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders
    }
  });
}

function errorResponse(status, type, message, corsHeaders = {}) {
  return jsonResponse({ error: { type, message } }, status, corsHeaders);
}

function isModelAllowed(model, env) {
  if (typeof model !== 'string' || !model.trim()) return false;
  const trimmed = model.trim();

  const rawAllowlist = (env.ALLOWED_MODELS || '').trim();
  if (rawAllowlist) {
    const allowed = new Set(
      rawAllowlist
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean)
    );
    return allowed.has(trimmed);
  }

  // By default allow Anthropic Claude model IDs (alphanumeric, hyphens, dots)
  return /^claude-[a-z0-9.-]+$/i.test(trimmed);
}

function validateAndSanitizePayload(body, env) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }

  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : DEFAULT_MODEL;
  if (!isModelAllowed(model, env)) {
    return { ok: false, message: `Model "${model}" is not allowed by this proxy.` };
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return { ok: false, message: '`messages` must be a non-empty array.' };
  }

  for (const msg of body.messages) {
    if (!msg || typeof msg !== 'object' || (msg.role !== 'user' && msg.role !== 'assistant')) {
      return { ok: false, message: 'Each message must have role "user" or "assistant".' };
    }
    if (typeof msg.content !== 'string' || !msg.content.trim()) {
      return { ok: false, message: 'Each message must have non-empty string content.' };
    }
  }

  const maxTokensCap = Math.max(256, Number(env.MAX_TOKENS_CAP) || DEFAULT_MAX_TOKENS_CAP);
  const requestedMaxTokens = Number(body.max_tokens);
  const maxTokens =
    Number.isFinite(requestedMaxTokens) && requestedMaxTokens > 0
      ? Math.min(Math.floor(requestedMaxTokens), maxTokensCap)
      : 1024;

  const requestedTemp = Number(body.temperature);
  const temperature = Number.isFinite(requestedTemp)
    ? Math.max(0, Math.min(1, requestedTemp))
    : 0.4;

  const sanitized = {
    model,
    max_tokens: maxTokens,
    temperature,
    stream: body.stream !== false,
    messages: body.messages.map((m) => ({ role: m.role, content: m.content }))
  };

  if (typeof body.system === 'string' && body.system.trim()) {
    sanitized.system = body.system;
  }

  return { ok: true, payload: sanitized };
}

async function readJsonWithSizeLimit(request, maxBytes) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, status: 413, message: 'Request payload too large.' };
  }

  const rawText = await request.text();
  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength > maxBytes) {
    return { ok: false, status: 413, message: 'Request payload too large.' };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, message: 'Invalid JSON request body.' };
  }
}

async function handleDraft(request, env, corsHeaders, fetchImpl) {
  const auth = await authenticateRequest(request, env);
  if (!auth.ok) {
    return errorResponse(auth.status, auth.code, auth.message, corsHeaders);
  }

  const anthropicKey = (env.ANTHROPIC_API_KEY || '').trim();
  if (!anthropicKey) {
    return errorResponse(
      503,
      'SERVER_MISCONFIGURED',
      'Anthropic API key is not configured on the proxy.',
      corsHeaders
    );
  }

  const maxBodyBytes = Math.max(16_384, Number(env.MAX_BODY_BYTES) || DEFAULT_MAX_BODY_BYTES);
  const parsed = await readJsonWithSizeLimit(request, maxBodyBytes);
  if (!parsed.ok) {
    return errorResponse(parsed.status, 'INVALID_REQUEST', parsed.message, corsHeaders);
  }

  const validated = validateAndSanitizePayload(parsed.data, env);
  if (!validated.ok) {
    return errorResponse(400, 'INVALID_REQUEST', validated.message, corsHeaders);
  }

  let upstream;
  try {
    upstream = await fetchImpl(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': anthropicKey,
        'anthropic-version': ANTHROPIC_VERSION
      },
      body: JSON.stringify(validated.payload),
      signal: request.signal
    });
  } catch (err) {
    if (request.signal?.aborted) {
      return errorResponse(499, 'ABORTED', 'Client cancelled request.', corsHeaders);
    }
    return errorResponse(502, 'UPSTREAM_ERROR', 'Failed to reach Anthropic API.', corsHeaders);
  }

  // Distinguish an invalid server-side Anthropic key from a client proxy-token 401
  if (upstream.status === 401) {
    return errorResponse(
      502,
      'UPSTREAM_AUTH_ERROR',
      'Proxy Anthropic API key was rejected by Anthropic. Check the Worker secret ANTHROPIC_API_KEY.',
      corsHeaders
    );
  }

  const responseHeaders = new Headers(corsHeaders);
  responseHeaders.set('cache-control', 'no-store');

  const contentType = upstream.headers.get('content-type');
  if (contentType) {
    responseHeaders.set('content-type', contentType);
  }

  const retryAfter = upstream.headers.get('retry-after');
  if (retryAfter) {
    responseHeaders.set('retry-after', retryAfter);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders
  });
}

export function createWorkerHandler(fetchImpl = fetch) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const corsHeaders = buildCorsHeaders(request, env);

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (request.method === 'GET' && url.pathname === '/health') {
        return jsonResponse({ ok: true, service: 'gmail-voice-reply-proxy' }, 200, corsHeaders);
      }

      if (request.method === 'GET' && url.pathname === '/me') {
        const auth = await authenticateRequest(request, env);
        if (!auth.ok) {
          return errorResponse(auth.status, auth.code, auth.message, corsHeaders);
        }
        return jsonResponse({ ok: true, user: auth.user }, 200, corsHeaders);
      }

      if (request.method === 'POST' && url.pathname === '/draft') {
        return handleDraft(request, env, corsHeaders, fetchImpl);
      }

      return errorResponse(404, 'NOT_FOUND', 'Route not found.', corsHeaders);
    }
  };
}

export default createWorkerHandler();
