// Who is counted: From, To and Cc on received mail; To, Cc and Bcc on sent mail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, ME } = require('./harness');

const michael = 'michael@example.com';
const anna = 'anna@example.com';

async function synced(threads, keywords = ['order']) {
  const app = loadApp({ threads, keywords });
  await app.load();
  await app.sync();
  return app;
}

test('someone on Cc of a keyword-subject conversation gets the 10 points and the count', async () => {
  const app = await synced([{ id: 'a', messages: [
    { from: `Anna Sample <${anna}>`, cc: `"Sample, Michael" <${michael}>`, subject: 'Sample 2XP order', body: 'x',
      date: 'Wed, 15 Jul 2026 10:00:00 +0000' },
  ] }]);
  assert.deepEqual(app.figures(michael), [10, 1]);
  assert.equal(app.contact(michael).name, 'Sample, Michael');
  assert.equal(app.contact(michael)['last contact'], '2026-07-15');
});

test('several sent emails to one address all count, including Cc and Bcc', async () => {
  const sent = (id, extra, date) => ({ id, messages: [{ from: ME, to: anna, subject: 'Note ' + id, date, ...extra }] });
  const app = await synced([
    { id: 'r', messages: [{ from: anna, subject: 'First', date: 'Mon, 2 Feb 2026 10:00:00 +0000' }] },
    sent('s1', {}, 'Tue, 3 Mar 2026 10:00:00 +0000'),
    sent('s2', {}, 'Fri, 3 Apr 2026 10:00:00 +0000'),
    sent('s3', { to: 'other@example.com', cc: anna }, 'Sun, 3 May 2026 10:00:00 +0000'),
    sent('s4', { to: 'other@example.com', bcc: anna }, 'Wed, 3 Jun 2026 10:00:00 +0000'),
  ]);
  const c = app.contact(anna);
  assert.equal(c['email count'], 5);
  assert.equal(c['conversation count'], 5);
  assert.equal(c['last contact'], '2026-06-03');
  assert.equal(c['keyword score'], 0);
  assert.equal(app.contact('other@example.com')['email count'], 2);
});

test('a keyword counts once per conversation however many messages', async () => {
  const app = await synced([{ id: 'a', messages: [
    { from: anna, subject: 'order', body: 'order' },
    { from: ME, to: anna, subject: 'Re: order', body: 'order' },
    { from: anna, subject: 'Re: order', body: 'order' },
  ] }]);
  assert.deepEqual(app.figures(anna), [10, 3]);
});

test('your own addresses, drafts and others on Bcc of received mail are not contacts', async () => {
  const app = await synced([
    { id: 'a', messages: [{ from: 'me-alias@example.com', to: anna, subject: 'x', labels: ['SENT'] }] },
    { id: 'b', messages: [{ from: anna, to: 'me-alias@example.com', bcc: 'hidden@example.com', subject: 'y' }] },
    { id: 'c', messages: [{ from: ME, to: 'draftonly@example.com', subject: 'z', labels: ['DRAFT'] }] },
  ]);
  assert.deepEqual(Array.from(app.ctx.allContacts, c => c.email), [anna]);
});
