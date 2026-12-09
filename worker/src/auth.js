/**
 * Authentication & origin validation for the Gmail Voice Reply proxy.
 *
 * Single-user mode (current):
 *   Validates `Authorization: Bearer <token>` against `env.PROXY_AUTH_TOKEN`
 *   using SHA-256 + constant-time comparison.
 *
 * Multi-user upgrade path (future):
 *   Replace or extend `resolveTokenUser(token, env)` to hash the presented
 *   token (SHA-256) and look it up in Cloudflare KV (`env.USERS_KV`) or D1
 *   (`env.DB`), checking `active`, `role`, and per-user rate/quota limits.
 *   `index.js` only consumes the returned `{ ok, user, status, message }` shape.
 */

const textEncoder = new TextEncoder();

async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return new Uint8Array(digest);
}

function timingSafeEqualBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  if (typeof crypto.subtle?.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function extractBearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function parseCsvList(raw) {
  return (raw || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Returns the list of explicitly configured allowed origins, or null if open to
 * any `chrome-extension://` origin (when neither allowlist env var is set).
 */
export function getConfiguredAllowedOrigins(env) {
  const extensionIds = parseCsvList(env.ALLOWED_EXTENSION_IDS);
  const explicitOrigins = parseCsvList(env.ALLOWED_ORIGINS);

  if (extensionIds.length === 0 && explicitOrigins.length === 0) {
    return null;
  }

  const origins = new Set(explicitOrigins);
  for (const id of extensionIds) {
    origins.add(id.startsWith('chrome-extension://') ? id : `chrome-extension://${id}`);
  }
  return origins;
}

export function isOriginAllowed(origin, env) {
  const configured = getConfiguredAllowedOrigins(env);
  if (configured !== null) {
    return Boolean(origin && configured.has(origin));
  }
  // When no explicit allowlist is configured, allow Chrome/Edge extension origins
  // and requests without an Origin header (e.g. CLI health/smoke tests).
  if (!origin) return true;
  return origin.startsWith('chrome-extension://');
}

export function buildCorsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  const headers = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization',
    'access-control-max-age': '86400',
    vary: 'Origin'
  };

  if (origin && isOriginAllowed(origin, env)) {
    headers['access-control-allow-origin'] = origin;
  }

  return headers;
}

/**
 * Resolve a Bearer token to a user identity.
 * Currently checks the single-user `PROXY_AUTH_TOKEN` secret.
 */
async function resolveTokenUser(token, env) {
  const expectedToken = (env.PROXY_AUTH_TOKEN || '').trim();
  if (!expectedToken) {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_MISCONFIGURED',
      message: 'Proxy authentication is not configured on the server.'
    };
  }

  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_ERROR',
      message: 'Missing proxy auth token. Add your Proxy Auth Token in Options.'
    };
  }

  const [presentedHash, expectedHash] = await Promise.all([
    sha256Bytes(token),
    sha256Bytes(expectedToken)
  ]);

  if (!timingSafeEqualBytes(presentedHash, expectedHash)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_ERROR',
      message: 'Invalid proxy auth token. Check your Proxy Auth Token in Options.'
    };
  }

  return {
    ok: true,
    user: {
      id: 'owner',
      role: 'admin'
    }
  };
}

/**
 * Full request authentication & origin check.
 */
export async function authenticateRequest(request, env) {
  const origin = request.headers.get('origin') || '';
  const configured = getConfiguredAllowedOrigins(env);
  if (configured !== null && !isOriginAllowed(origin, env)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_ORIGIN',
      message: 'Request origin is not allowed.'
    };
  }

  const token = extractBearerToken(request);
  return resolveTokenUser(token, env);
}
