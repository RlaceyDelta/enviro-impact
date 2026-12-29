// Reconnect drafts get the real last-contact date and recent subjects.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

const dana = 'dana@example.com';

test('the AI is given the real date and subjects, and told not to invent', async () => {
  const app = loadApp({ threads: [{ id: 'a', messages: [
    { from: dana, subject: 'Sample drilling schedule', body: 'Notes.', date: 'Thu, 12 Feb 2026 10:00:00 +0000' },
  ] }], keywords: ['biologix'] });
  await app.load();
  await app.sync();
  let prompt = '';
  app.ctx.aiPost = async p => { prompt = p.messages[0].content; throw new Error('stop here'); };
  app.ctx.activeContact = app.contact(dana);
  await app.ctx.generateReconnect();
  assert.match(prompt, /Last contact: 12 February 2026 \(about \d+ months ago\)/);
  assert.match(prompt, /12 February 2026 THEM → YOU\] Subject: "Sample drilling schedule"/);
  assert.match(prompt, /Never invent timeframes or topics/);
  assert.doesNotMatch(prompt, /biologix/i);   // a keyword you search for is not a shared topic
  const fallback = app.ctx._rcOpts.map(o => o.body).join(' ');
  assert.doesNotMatch(fallback, /recently|been a while|biologix/i);
});
