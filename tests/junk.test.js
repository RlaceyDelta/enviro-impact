// Junk and automated senders never become contacts, unless you have written to them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, ME } = require('./harness');

const real = 'real@example.com';
const junk = 'promo@example.com';
const from = (address, extra = {}) => ({ from: address, subject: 'order offer', body: 'x', ...extra });
const threads = (list) => [{ id: 'keep', messages: [from(real)] }, ...list.map((m, i) => ({ id: 'j' + i, messages: [m] }))];
const emails = app => Array.from(app.ctx.allContacts, c => c.email).sort();

async function synced(list, store) {
  const app = loadApp({ threads: threads(list), keywords: ['order'], store });
  await app.load();
  await app.sync();
  return app;
}

const RULES = {
  'Spam': from(junk, { labels: ['SPAM'] }),
  'Trash': from(junk, { labels: ['TRASH'] }),
  'Promotions category': from(junk, { labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
  'Social category': from(junk, { labels: ['INBOX', 'CATEGORY_SOCIAL'] }),
  'List-Unsubscribe header': from(junk, { headers: { 'List-Unsubscribe': '<mailto:u@example.com>' } }),
  'List-Id header': from(junk, { headers: { 'List-Id': '<list.example.com>' } }),
  'Precedence: bulk': from(junk, { headers: { Precedence: 'bulk' } }),
  'Precedence: list': from(junk, { headers: { Precedence: 'list' } }),
};

for (const [rule, message] of Object.entries(RULES)) {
  test(`${rule}: no contact, no count, no score`, async () => {
    assert.deepEqual(emails(await synced([message])), [real]);
  });
}

for (const local of ['no-reply', 'noreply', 'donotreply', 'do-not-reply', 'notifications', 'mailer-daemon', 'bounce']) {
  test(`automated address ${local}@ is not a contact`, async () => {
    assert.deepEqual(emails(await synced([from(local + '@example.com')])), [real]);
  });
}

test('safety rule: someone you have written to stays, whatever else matches', async () => {
  const app = await synced([
    from(junk, { headers: { 'List-Unsubscribe': '<mailto:u@example.com>', Precedence: 'bulk' } }),
    from('no-reply@example.com'),
    { from: ME, to: `${junk}, no-reply@example.com`, subject: 'hello' },
  ]);
  assert.deepEqual(emails(app), ['no-reply@example.com', junk, real]);
  assert.deepEqual(app.figures(junk), [10, 2]);
});

test('someone you have written to stays even if their other mail is in Promotions', async () => {
  const app = await synced([from(junk, { labels: ['CATEGORY_PROMOTIONS'] }),
    { from: ME, to: junk, subject: 'hello' }]);
  assert.deepEqual(app.figures(junk), [0, 1]);
});

test('stored junk is removed; notes, categories and hand-added contacts stay', async () => {
  const first = loadApp({ keywords: ['order'] });
  const put = (id, data) => first.store.docs.set('users/u1/contacts/' + id, { 'email count': 3, 'keyword score': 3, ...data });
  put('a', { email: junk });
  put('b', { email: 'noted@example.com', notes: 'keep me' });
  put('c', { email: 'sorted@example.com', classification: 'Client' });
  put('d', { email: 'byhand@example.com', manual: true });
  put('e', { email: real, notes: 'real note' });
  const app = await synced([from(junk, { headers: { 'List-Id': 'x' } })], first.store);
  assert.deepEqual(emails(app), ['byhand@example.com', 'noted@example.com', real, 'sorted@example.com']);
  assert.equal(app.store.docs.has('users/u1/contacts/a'), false);
  assert.equal(app.store.docs.get('users/u1/contacts/b').notes, 'keep me');
  assert.equal(app.store.docs.get('users/u1/contacts/c').classification, 'Client');
  assert.equal(app.store.docs.get('users/u1/contacts/e').notes, 'real note');
  assert.match(app.toasts.join(' '), /Removed 1 /);
});

test('a stopped sync removes nothing', async () => {
  const app = loadApp({ threads: threads([from('other@example.com')]), keywords: ['order'] });
  app.store.docs.set('users/u1/contacts/a', { email: junk });
  app.gmail.fail = u => u.pathname.endsWith('/messages/j0-0');
  await app.load();
  await app.sync();
  assert.equal(app.store.docs.has('users/u1/contacts/a'), true);
});

test('a quick update and a full rescan give the same figures for Promotions mail', async () => {
  const app = await synced([{ from: ME, to: junk, subject: 'hello' }]);
  app.gmail.threads.push({ id: 'late', messages: [from(junk, { labels: ['CATEGORY_PROMOTIONS'] })] });
  await app.sync();
  const quick = app.figures(junk);
  await app.sync(true);
  assert.deepEqual(app.figures(junk), quick);
});
