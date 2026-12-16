// GCRM — Cloudflare Worker: Anthropic API proxy
//
// Only signed-in GCRM users, calling from the GCRM site, can use it.
// One file, no imports: it can be pasted into the Cloudflare dashboard editor.
//
// Variables (Worker > Settings > Variables and Secrets):
//   ANTHROPIC_KEY   secret, required. Never put the key in this file.
//   ALLOWED_ORIGIN  required. The site address, e.g. https://www.enviro-impact.com
//                   (several, comma separated, are allowed). Nothing works until it is set.
//   ALLOWED_EMAILS  optional, comma separated: only these signed-in addresses may use the relay.
//   ALLOW_LOCALHOST optional, local testing only: "true" also accepts http://localhost pages.
//                   Leave it unset in production.

const PROJECT_ID = 'gcrm-705ea';
const ISSUER = 'https://securetoken.google.com/' + PROJECT_ID;
const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const MODEL = 'claude-haiku-4-5-20251001';
const MAX_TOKENS = 2000;
const MAX_MESSAGES = 40;
const MAX_BODY_CHARS = 200000;
// Per-user limits. Counted in memory, so each Cloudflare instance counts
// separately: this slows abuse down, it is not an exact quota.
const LIMITS = [
  { ms: 60 * 1000, max: 15 },
  { ms: 24 * 60 * 60 * 1000, max: 300 },
];
const CLOCK_SKEW = 60; // seconds

let certCache = { expires: 0, certs: null };
const keyCache = new Map(); // kid -> CryptoKey
const hits = new Map();     // uid -> request timestamps

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function siteOrigins(env) {
  return (env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

function isAllowedOrigin(origin, env) {
  if (origin && siteOrigins(env).includes(origin)) return true;
  return env.ALLOW_LOCALHOST === 'true' && /^http:\/\/localhost(:\d+)?$/.test(origin || '');
}

function reply(env, status, body, origin, extra) {
  const headers = { 'Content-Type': 'application/json', 'Vary': 'Origin', ...extra };
  if (isAllowedOrigin(origin, env)) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

// ── Firebase ID token verification ─────────────────────────────────

function b64urlToBytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

// Reads one DER element at `pos`: returns where its content starts and ends.
function der(buf, pos) {
  let len = buf[pos + 1];
  let start = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  return { tag: buf[pos], start, end: start + len };
}

// Web Crypto cannot import an X.509 certificate, so take the public key
// (SubjectPublicKeyInfo) out of it.
function spkiFromPem(pem) {
  const buf = b64urlToBytes(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  const cert = der(buf, 0);
  const tbs = der(buf, cert.start);
  let pos = tbs.start;
  if (der(buf, pos).tag === 0xa0) pos = der(buf, pos).end; // version
  // serialNumber, signature, issuer, validity, subject
  for (let i = 0; i < 5; i++) pos = der(buf, pos).end;
  return buf.slice(pos, der(buf, pos).end);
}

async function publicKey(kid) {
  if (!certCache.certs || Date.now() >= certCache.expires) {
    const res = await fetch(CERTS_URL);
    if (!res.ok) throw new HttpError(503, 'Could not load sign-in keys. Try again.');
    const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
    certCache = { certs: await res.json(), expires: Date.now() + (maxAge ? +maxAge[1] : 3600) * 1000 };
    keyCache.clear();
  }
  if (!Object.hasOwn(certCache.certs, kid)) return null;
  if (!keyCache.has(kid)) {
    keyCache.set(kid, await crypto.subtle.importKey(
      'spki', spkiFromPem(certCache.certs[kid]),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
  }
  return keyCache.get(kid);
}

async function verifyIdToken(token) {
  const bad = new HttpError(401, 'Sign-in not accepted. Sign out, sign in again and retry.');
  const parts = (token || '').split('.');
  if (parts.length !== 3) throw bad;
  let header, claims, signature;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
    signature = b64urlToBytes(parts[2]);
  } catch (e) { throw bad; }
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !claims) throw bad;
  const key = await publicKey(header.kid);
  if (!key) throw bad;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature,
    new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw bad;
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== PROJECT_ID || claims.iss !== ISSUER) throw bad;
  if (typeof claims.sub !== 'string' || !claims.sub) throw bad;
  if (!(claims.exp > now)) throw bad;
  if (!(claims.iat <= now + CLOCK_SKEW) || !(claims.auth_time <= now + CLOCK_SKEW)) throw bad;
  return claims;
}

// ── Limits and request checks ──────────────────────────────────────

function checkRateLimit(uid) {
  const now = Date.now();
  const longest = Math.max(...LIMITS.map(l => l.ms));
  const times = (hits.get(uid) || []).filter(t => now - t < longest);
  for (const limit of LIMITS) {
    const inWindow = times.filter(t => now - t < limit.ms);
    if (inWindow.length >= limit.max) {
      const err = new HttpError(429, 'Too many AI requests. Wait a little and try again.');
      err.retryAfter = Math.ceil((inWindow[0] + limit.ms - now) / 1000);
      throw err;
    }
  }
  times.push(now);
  hits.set(uid, times);
}

// Builds the request sent to Anthropic from the allowed fields only.
function cleanRequest(body) {
  const fail = msg => { throw new HttpError(400, msg); };
  if (!body || typeof body !== 'object') fail('Request body must be a JSON object.');
  if (body.model !== MODEL) fail('That AI model is not allowed.');
  const { messages, system } = body;
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
    fail('messages must contain 1 to ' + MAX_MESSAGES + ' entries.');
  }
  const clean = messages.map(m => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      fail('Each message needs a role (user or assistant) and text content.');
    }
    return { role: m.role, content: m.content };
  });
  if (system !== undefined && typeof system !== 'string') fail('system must be text.');
  const asked = Number.isInteger(body.max_tokens) && body.max_tokens > 0 ? body.max_tokens : MAX_TOKENS;
  const out = { model: MODEL, max_tokens: Math.min(asked, MAX_TOKENS), messages: clean };
  if (system !== undefined) out.system = system;
  return out;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!siteOrigins(env).length) {
      console.error('ALLOWED_ORIGIN is not set');
      return reply(env, 500, { error: { message: 'The AI relay is not configured.' } }, origin);
    }
    if (!isAllowedOrigin(origin, env)) {
      return reply(env, 403, { error: { message: 'This origin is not allowed.' } }, origin);
    }
    if (request.method === 'OPTIONS') {
      return reply(env, 204, null, origin, {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
      });
    }
    try {
      if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      if (!env.ANTHROPIC_KEY) throw new HttpError(500, 'The AI service is not configured.');

      const auth = /^Bearer (.+)$/.exec(request.headers.get('Authorization') || '');
      if (!auth) throw new HttpError(401, 'Sign in to use the AI features.');
      const claims = await verifyIdToken(auth[1]);

      const allowed = (env.ALLOWED_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (allowed.length && !(claims.email_verified && allowed.includes(String(claims.email).toLowerCase()))) {
        throw new HttpError(403, 'This account is not approved to use the AI features.');
      }
      checkRateLimit(claims.sub);

      const tooBig = new HttpError(413, 'Request is too large.');
      if (Number(request.headers.get('Content-Length')) > MAX_BODY_CHARS * 4) throw tooBig;
      const text = await request.text();
      if (text.length > MAX_BODY_CHARS) throw tooBig;
      let body;
      try { body = JSON.parse(text); } catch (e) { throw new HttpError(400, 'Request body is not valid JSON.'); }

      const upstream = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(cleanRequest(body)),
      });
      if (!upstream.ok) {
        console.warn('Anthropic error', upstream.status);
        throw new HttpError(502, 'The AI service returned an error (' + upstream.status + '). Try again later.');
      }
      return reply(env, 200, await upstream.json(), origin);
    } catch (err) {
      if (!(err instanceof HttpError)) {
        console.error(err);
        return reply(env, 500, { error: { message: 'The AI relay had a problem. Try again.' } }, origin);
      }
      return reply(env, err.status, { error: { message: err.message } }, origin,
        err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : undefined);
    }
  },
};
