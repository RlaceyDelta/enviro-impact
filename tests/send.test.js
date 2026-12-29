// Nothing is sent without Confirm; one email per person; any language survives.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp } = require('./harness');

function setup({ grant = true } = {}) {
  const app = loadApp();
  const asked = [];
  app.ctx.google = { accounts: { oauth2: { initTokenClient: config => ({
    requestAccessToken: () => {
      asked.push(config);
      config.callback(grant ? { access_token: 't', scope: 'https://www.googleapis.com/auth/gmail.send', expires_in: 3600 }
        : { error: 'access_denied' });
    } }) } } };
  app.ctx.signature = 'Zoë\nExample Ltd';
  return { app, asked, el: id => app.elements[id] };
}
const people = [{ email: 'a@example.com', name: 'A' }, { email: 'b@example.com', name: 'B' }];
const subject = 'Réunion à Santiago — 智利 🌎 ' + 'ñ'.repeat(80);
const decode = message => {
  const [head, body] = message.split('\r\n\r\n');
  const value = /Subject: ((?:.|\r\n )*?)\r\nMIME/.exec(head)[1];
  return { head, subject: value.split('\r\n ').map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join(''),
    body: Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8') };
};

function write(app, el, text) {
  app.ctx.openCompose(people, subject, text);
  app.ctx.reviewCompose();
  // the fake page does not copy innerHTML/textContent between steps for us
}

test('writing and reviewing sends nothing and asks for no permission', () => {
  const { app, asked, el } = setup();
  write(app, el, 'Hola');
  assert.equal(app.gmail.sent.length, 0);
  assert.equal(asked.length, 0);
  assert.equal(el('cnfSubject').textContent, subject);
  assert.equal(el('cnfBody').textContent, 'Hola\n\nZoë\nExample Ltd');
  assert.match(el('cnfCount').textContent, /2 separate emails/);
});

test('Confirm sends one separate email per person, with text intact', async () => {
  const { app, asked, el } = setup();
  write(app, el, 'Ça va? 智利\n\nZoë\nExample Ltd');
  await app.ctx.confirmSend();
  assert.equal(app.gmail.sent.length, 2);
  const [first, second] = app.gmail.sent.map(decode);
  assert.match(first.head, /^To: a@example\.com\r\n/);
  assert.match(second.head, /^To: b@example\.com\r\n/);
  assert.doesNotMatch(first.head, /b@example\.com|^Cc:|^Bcc:/m);
  assert.equal(first.subject, subject);
  assert.equal(first.body, 'Ça va? 智利\r\n\r\nZoë\r\nExample Ltd');   // signature not doubled
  assert.ok(first.head.split('\r\n').every(line => line.length <= 78));
  assert.equal(asked[0].scope, 'https://www.googleapis.com/auth/gmail.send');
  assert.equal(asked[0].include_granted_scopes, true);
});

test('refusing the permission sends nothing', async () => {
  const { app, el } = setup({ grant: false });
  write(app, el, 'Hi');
  await app.ctx.confirmSend();
  assert.equal(app.gmail.sent.length, 0);
  assert.match(app.toasts.at(-1), /Nothing was sent/);
});

test('failures are listed with their reason', async () => {
  const { app, el } = setup();
  write(app, el, 'Hi');
  const fetch = app.gmail.fetch;
  app.gmail.fetch = async (url, opts) => Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString().startsWith('To: b@')
    ? new Response(JSON.stringify({ error: { message: 'Mail sending limit' } }), { status: 429 }) : fetch(url, opts);
  await app.ctx.confirmSend();
  assert.match(el('cmpResults').innerHTML, /✓ Sent to a@example\.com/);
  assert.match(el('cmpResults').innerHTML, /✗ Not sent to b@example\.com<div>Mail sending limit \(429\)/);
});

test('a header cannot be injected and Open in Gmail is gone', () => {
  const { app } = setup();
  assert.throws(() => app.ctx.buildRawMessage('a@example.com\r\nBcc: x@example.com', 's', 'b'));
  assert.equal(app.ctx.encodeHeader('hi\r\nBcc: x@example.com'), 'hi Bcc: x@example.com');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /mail\.google\.com\/mail\/\?view=cm|Open in Gmail/);
});
