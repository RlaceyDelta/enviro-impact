const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

test('an existing Google Contact is updated, not duplicated', async () => {
  const app = loadApp();
  await app.load();
  const calls = [];
  const people = [{ resourceName: 'people/c1', etag: 'e1', emailAddresses: [{ value: 'Known@example.com' }],
    biographies: [{ value: 'My own note' }], metadata: {} }];
  app.gmail.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ method: opts.method || 'GET', path: u.pathname, body: opts.body && JSON.parse(opts.body) });
    if (u.pathname.endsWith('/connections')) return Response.json({ connections: people });
    if (u.pathname.endsWith(':createContact')) return Response.json({ resourceName: 'people/c2' });
    if (u.pathname.endsWith('/people/c2')) return Response.json({ ...people[0], resourceName: 'people/c2' });
    return Response.json(people[0]);
  };
  const list = [
    { name: 'Known Person', email: 'known@example.com', classification: 'Client', liUrl: 'https://example.com/k' },
    { name: 'New Person', email: 'new@example.com', classification: 'Lead' },
    { name: 'Hidden', email: 'x@example.com', classification: 'Exclude' },
  ];
  app.ctx.allContacts = list;
  await app.ctx.syncToGoogleContacts();
  assert.equal(calls.filter(c => c.path.endsWith(':createContact')).length, 1);
  const update = calls.find(c => c.method === 'PATCH');
  assert.equal(update.body.biographies, undefined);   // your own note is left alone
  assert.equal(update.body.urls.length, 1);
  const before = calls.length;
  await app.ctx.syncToGoogleContacts();
  assert.equal(calls.length, before);                 // nothing changed, nothing sent
});
