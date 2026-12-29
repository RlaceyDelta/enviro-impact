// Run: node --test tests/*.test.*
// The six sample emails from the test plan (invented sender addresses).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

const A = 'sender-a@example.com';
const B = 'sender-b@example.com';
const filler = 'Hello, this is a sample message written only for testing. Please read on for the short note below. ';
const msg = (from, subject, body) => ({ from: `Sample Person <${from}>`, subject, body });
const sample = () => [
  { id: 't1', messages: [msg(A, 'kestrelbay site visit', 'Sample note. See you soon.'),
                         msg(A, 'Re: kestrelbay site visit', 'Sample follow up.')] },      // emails 1 and 2
  { id: 't3', messages: [msg(A, 'Monthly update', filler + 'The torvane item is ready.')] },
  { id: 't4', messages: [msg(B, 'torvane torvane budget', 'Sample numbers attached later.')] },
  { id: 't5', messages: [msg(B, 'Lunch on Friday', filler + 'quillmoor quillmoor quillmoor')] },
  { id: 't6', messages: [msg(B, 'quillmoor schedule', filler + 'Notes on kestrelbay and quillmoor.')] },
];
const KEYWORDS = ['kestrelbay', 'torvane', 'quillmoor'];

async function synced(keywords = KEYWORDS) {
  const app = loadApp({ threads: sample(), keywords });
  await app.load();
  await app.sync();
  return app;
}

test('scores follow the rule: A 11, B 22', async () => {
  const app = await synced();
  assert.deepEqual(app.figures(A), [11, 3]);
  assert.deepEqual(app.figures(B), [22, 3]);
  assert.equal(app.saved(A)['keyword score'], 11);
});

test('syncing again changes nothing and re-reads nothing', async () => {
  const app = await synced();
  const reads = app.gmail.reads;
  await app.sync();
  await app.sync(true);   // full rescan re-reads, but still does not add
  assert.deepEqual(app.figures(A), [11, 3]);
  assert.deepEqual(app.figures(B), [22, 3]);
  assert.equal(app.gmail.reads, reads + 5);
});

test('a reply is added once and the keyword is not counted twice', async () => {
  const app = await synced();
  app.gmail.threads[0].messages.push(msg(A, 'Re: kestrelbay site visit', 'kestrelbay again'));
  await app.sync();
  assert.deepEqual(app.figures(A), [11, 4]);
});

test('keyword only in the body scores 1; a word in no email scores nothing', async () => {
  const app = await synced(['torvane']);
  // every conversation is counted; only the torvane ones score
  assert.deepEqual(app.figures(A), [1, 3]);
  assert.deepEqual(app.figures(B), [10, 3]);
  app.ctx.keywords = ['torvane', 'vellumcrag'];
  await app.sync(true);
  assert.deepEqual(app.figures(A), [1, 3]);
  assert.deepEqual(app.figures(B), [10, 3]);
});

test('subject matching uses whole words', async () => {
  const { threadPoints } = (await synced()).ctx;
  assert.equal(threadPoints(['Re: In-Situ pilot'], ['in situ'], ['in situ']), 10);
  assert.equal(threadPoints(['Projects list'], [], ['project']), 0);
  assert.equal(threadPoints(['Hello'], ['project'], ['project']), 1);
});

test('a Gmail failure saves no scores and keeps the old sync date', async () => {
  const app = await synced();
  app.store.docs.set('users/u1/meta/settings', { keywords: KEYWORDS });
  app.gmail.threads[0].messages.push(msg(A, 'Re: kestrelbay site visit', 'x'));
  app.gmail.fail = u => u.pathname.endsWith('/threads/t1');
  delete app.store.docs.get('users/u1/meta/settings').lastSync;
  await app.sync();
  assert.equal(app.saved(A)['email count'], 3);
  assert.equal(app.store.docs.get('users/u1/meta/settings').lastSync, undefined);
  assert.match(app.toasts.at(-1), /Sync stopped/);
});

test('a database write failure records no sync', async () => {
  const app = loadApp({ threads: sample(), keywords: KEYWORDS });
  await app.load();
  app.store.failWrites = true;
  await app.sync();
  assert.equal(app.saved(A), undefined);
  assert.equal(app.store.docs.get('users/u1/meta/settings').lastSync, undefined);
});

test('after a failed load nothing is overwritten', async () => {
  const app = loadApp({ threads: sample(), keywords: KEYWORDS });
  app.store.docs.set('users/u1/contacts/old', { email: A, notes: 'keep me', 'keyword score': 5 });
  const getDocs = app.store.fb.getDocs;
  app.store.fb.getDocs = async () => { throw new Error('quota'); };
  await app.load();
  app.store.fb.getDocs = getDocs;
  await app.sync();
  assert.equal(app.saved(A).notes, 'keep me');
  assert.equal(app.saved(A)['keyword score'], 5);
  assert.equal(app.store.writes, 0);
});

test('saved notes and categories survive a sync', async () => {
  const app = loadApp({ threads: sample(), keywords: KEYWORDS });
  app.store.docs.set('users/u1/contacts/old', { email: A, name: 'Sample', notes: 'keep me', classification: 'Client' });
  await app.load();
  await app.sync();
  const doc = app.store.docs.get('users/u1/contacts/old');
  assert.equal(doc.notes, 'keep me');
  assert.equal(doc.classification, 'Client');
  assert.equal(doc['keyword score'], 11);
});

test('reopening the page reads contacts from the browser copy until something changes', async () => {
  const app = await synced();
  let collectionReads = 0;
  const getDocs = app.store.fb.getDocs;
  app.store.fb.getDocs = col => { collectionReads++; return getDocs(col); };
  await app.load();
  assert.equal(collectionReads, 0);
  assert.deepEqual(app.figures(A), [11, 3]);
  app.store.docs.set('users/u1/meta/state', { version: 'changed-elsewhere' });
  await app.load();
  assert.equal(collectionReads, 1);
});

test('a tag shows for every keyword that scored, in the subject or the body', async () => {
  const app = await synced();
  const card = email => app.elements.cGrid.innerHTML.split('class="c-card').find(c => c.includes(email));
  const tags = email => [...card(email).matchAll(/c-kw-pill">([^<]+)</g)].map(m => m[1]);
  assert.deepEqual(tags(A), ['kestrelbay', 'torvane']);          // torvane is only in a body
  assert.deepEqual(tags(B), ['kestrelbay', 'torvane', 'quillmoor']);
  app.ctx.keywords = ['torvane'];
  await app.sync();
  assert.deepEqual(tags(A), ['torvane']);
});
