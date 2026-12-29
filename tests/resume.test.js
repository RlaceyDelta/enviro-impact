// A full sync saves its place and continues; later syncs only read changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, ME } = require('./harness');

const person = i => `person${i}@example.com`;
const mailbox = n => Array.from({ length: n }, (_, i) => ({ id: 'c' + i, messages: [
  { from: person(i % 40), subject: 'kestrelbay note ' + i, body: 'Sample.' },
  ...(i % 3 === 0 ? [{ from: ME, to: person(i % 40), subject: 'Re: kestrelbay note ' + i }] : []),
] }));
const state = app => app.store.docs.get('users/u1/meta/sync');
const conversationReads = app => app.gmail.calls.filter(c => /^\/(threads|messages)\/./.test(c)).length;

async function start(n, keywords = ['kestrelbay']) {
  const app = loadApp({ threads: mailbox(n), keywords });
  app.gmail.pageSize = 100;
  await app.load();
  return app;
}

test('a stopped sync continues where it left off, also after reopening the page', async () => {
  const app = await start(350);
  let fetched = 0;
  app.gmail.fail = u => /\/(threads|messages)\/c/.test(u.pathname) && ++fetched > 230 && 400;
  await app.sync();
  assert.equal(state(app).status, 'running');
  assert.equal(state(app).total, 350);
  assert.equal(state(app).pageToken, '200');
  assert.match(app.toasts.at(-1), /progress is saved/);
  assert.equal(app.elements.syncBarTxt.textContent.startsWith('Sync paused at '), true);
  const savedSoFar = Object.keys(app.ctx.recordStore.at).length;
  assert.ok(savedSoFar >= 200, savedSoFar);

  const again = loadApp({ threads: mailbox(350), store: app.store });
  again.gmail.pageSize = 100;
  await again.load();   // no click needed: Gmail is already connected
  assert.equal(conversationReads(again), 350 - savedSoFar);
  assert.equal(state(again).status, 'done');
  assert.equal(state(again).done, 350);
  assert.match(again.elements.syncBarTxt.textContent, /Sync complete/);
  assert.equal(again.ctx.allContacts.length, 40);
  assert.equal(again.ctx.allContacts.reduce((n, c) => n + c['keyword score'], 0), 3500);
});

test('the next sync reads only what changed', async () => {
  const app = await start(120);
  await app.sync();
  const reads = conversationReads(app);
  app.gmail.threads.push({ id: 'new', messages: [{ from: 'fresh@example.com', subject: 'hello', body: 'x' }] });
  app.gmail.threads[5].messages.push({ from: person(5), subject: 'Re: kestrelbay note 5' });
  await app.sync();
  assert.equal(conversationReads(app), reads + 2);
  assert.equal(app.contact('fresh@example.com')['email count'], 1);
  assert.equal(app.contact(person(5))['email count'], 5);
});

test('when Gmail no longer keeps the history, everything is read again', async () => {
  const app = await start(120);
  await app.sync();
  const reads = conversationReads(app);
  app.gmail.threads.splice(0, 1);
  app.gmail.historyFloor = 1e9;
  app.gmail.fail = u => { if (u.pathname.endsWith('/messages')) app.gmail.historyFloor = 0; };
  await app.sync();
  assert.equal(conversationReads(app), reads + 119);
  assert.equal(state(app).status, 'done');
});

test('5,000 conversations cost few database writes', async () => {
  const app = await start(5000);
  app.gmail.pageSize = 500;
  await app.sync();
  const contactWrites = 40;
  assert.ok(app.store.writes - contactWrites < 200, 'writes: ' + app.store.writes);
  assert.equal([...app.store.docs.keys()].filter(k => k.includes('/threadpages/')).length, 50);
});

test('throttling is retried', async () => {
  const app = await start(30);
  let refusals = 3;
  app.gmail.fail = u => /\/(threads|messages)\/c/.test(u.pathname) && refusals-- > 0 && 429;
  await app.sync();
  assert.equal(state(app).status, 'done');
});

test('a Full Rescan that fails part way never loses contacts', async () => {
  const app = await start(120);
  await app.sync();
  app.gmail.fail = u => u.pathname.endsWith('/threads') && u.searchParams.get('q') === '"kestrelbay"';
  await app.sync(true);
  assert.equal(state(app).status, 'running');
  app.gmail.fail = null;
  await app.sync();
  assert.equal(state(app).status, 'done');
  assert.equal(app.ctx.allContacts.length, 40);
  assert.equal([...app.store.docs.keys()].filter(k => k.includes('/contacts/')).length, 40);
});

test('a page left open picks up a sync done elsewhere instead of overwriting it', async () => {
  const first = await start(60);
  await first.sync();
  const second = loadApp({ threads: mailbox(60), store: first.store });
  await second.load();
  second.gmail.threads.push({ id: 'later', messages: [{ from: 'late@example.com', subject: 'hi' }] });
  await second.sync();
  first.gmail.threads = second.gmail.threads;
  await first.sync();
  assert.ok(first.contact('late@example.com'));
  assert.equal(Object.keys(first.ctx.recordStore.at).length, 61);
});

test('missing records mean a full read, not removed contacts', async () => {
  const app = await start(60);
  await app.sync();
  for (const key of app.store.docs.keys()) if (key.includes('/threadpages/')) app.store.docs.delete(key);
  app.ctx.recordStore = null;
  await app.sync();
  assert.equal(app.ctx.allContacts.length, 40);
});
