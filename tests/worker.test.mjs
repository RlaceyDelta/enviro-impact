// Run: node --test tests/   (Node 20+, needs the openssl command)
// Uses a throwaway key made at test time; no real keys or accounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSign } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'gcrm-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test',
  '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
const key = readFileSync(join(dir, 'key.pem'), 'utf8');
const cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
writeFileSync(join(dir, 'worker.mjs'), readFileSync(new URL('../worker/gcrm-proxy.js', import.meta.url)));
const worker = (await import(join(dir, 'worker.mjs'))).default;
rmSync(dir, { recursive: true });

let sent = [];
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('x509')) {
    return new Response(JSON.stringify({ k1: cert }), { headers: { 'Cache-Control': 'max-age=60' } });
  }
  sent.push(JSON.parse(opts.body));
  return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }));
};

const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(over = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  const data = enc({ alg: 'RS256', kid: 'k1', ...header }) + '.' + enc({
    aud: 'gcrm-705ea', iss: 'https://securetoken.google.com/gcrm-705ea', sub: 'user1',
    iat: now - 10, auth_time: now - 10, exp: now + 600, ...over });
  return data + '.' + createSign('RSA-SHA256').update(data).sign(key).toString('base64url');
}

const SITE = 'https://www.enviro-impact.com';
const GOOD = { model: 'claude-haiku-4-5-20251001', max_tokens: 99999, tools: [{}], messages: [{ role: 'user', content: 'hi' }] };
function call({ origin = SITE, auth = token(), body = GOOD, method = 'POST', env = {} } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (auth) headers.Authorization = 'Bearer ' + auth;
  return worker.fetch(new Request('https://relay.test/', {
    method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined,
  }), { ANTHROPIC_KEY: 'test-only', ALLOWED_ORIGIN: SITE, ...env });
}

test('valid sign-in is forwarded with capped, filtered fields', async () => {
  sent = [];
  const res = await call();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), SITE);
  assert.equal(sent[0].max_tokens, 2000);
  assert.equal(sent[0].tools, undefined);
});

test('only the site is allowed; localhost only when switched on', async () => {
  const local = { origin: 'http://localhost:5000', auth: token({ sub: 'u2' }) };
  assert.equal((await call(local)).status, 403);
  assert.equal((await call({ ...local, method: 'OPTIONS' })).status, 403);
  assert.equal((await call({ ...local, env: { ALLOW_LOCALHOST: 'true' } })).status, 200);
  assert.equal((await call({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await call({ origin: null })).status, 403);
  assert.equal((await call({ method: 'OPTIONS' })).status, 204);
});

test('the allowed site comes from ALLOWED_ORIGIN, several may be listed, none set means refuse', async () => {
  const other = 'https://www.new-launch.example';
  assert.equal((await call({ origin: other, auth: token({ sub: 'u4' }) })).status, 403);
  const env = { ALLOWED_ORIGIN: SITE + ' , ' + other + '/' };
  assert.equal((await call({ origin: other, auth: token({ sub: 'u4' }), env })).status, 200);
  assert.equal((await call({ origin: SITE, auth: token({ sub: 'u4' }), env })).status, 200);
  assert.equal((await call({ origin: 'http://www.new-launch.example', env })).status, 403);
  const none = await call({ env: { ALLOWED_ORIGIN: '' } });
  assert.equal(none.status, 500);
  assert.equal(none.headers.get('Access-Control-Allow-Origin'), null);
});

test('missing or wrong tokens are refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const auth of [null, 'junk', token({ aud: 'other' }), token({ iss: 'x' }), token({ sub: '' }),
    token({ exp: now - 1 }), token({}, { kid: 'unknown' }), token({}, { alg: 'none' }),
    token().slice(0, -6) + 'AAAAAA']) {
    assert.equal((await call({ auth })).status, 401);
  }
});

test('other models are refused', async () => {
  const res = await call({ auth: token({ sub: 'u3' }), body: { ...GOOD, model: 'claude-opus-5-5' } });
  assert.equal(res.status, 400);
});

test('per-user rate limit', async () => {
  const auth = token({ sub: 'busy' });
  const codes = [];
  for (let i = 0; i < 16; i++) codes.push((await call({ auth })).status);
  assert.deepEqual(codes.slice(0, 15), Array(15).fill(200));
  assert.equal(codes[15], 429);
});
