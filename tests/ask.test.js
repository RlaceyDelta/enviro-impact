// "Who discussed X?" searches message bodies through Gmail, not just saved subjects.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, ME } = require('./harness');

const lee = 'lee@example.com';
const kim = 'kim@example.com';
const threads = () => [
  { id: 'a', messages: [{ from: `Lee Sample <${lee}>`, subject: 'Site notes', body: 'The pilot in Chile looks <good>.', date: 'Tue, 10 Feb 2026 10:00:00 +0000' }] },
  { id: 'b', messages: [{ from: ME, to: kim, subject: 'Travel', body: 'Are you going to Chile in May?', date: 'Tue, 3 Mar 2026 10:00:00 +0000' }] },
  { id: 'c', messages: [{ from: 'news@example.com', subject: 'Deals', body: 'Fly to Chile', headers: { 'List-Unsubscribe': 'x' } }] },
  { id: 'd', messages: [{ from: 'other@example.com', subject: 'Lunch', body: 'No topic here' }] },
];

test('recognises who-discussed questions', () => {
  const { searchTopic } = loadApp().ctx;
  for (const [question, topic] of [
    ['Who discussed Chile?', 'Chile'],
    ['who has talked about the water treatment pilot with me?', 'water treatment pilot'],
    ['Which contacts mentioned "in situ" recently?', 'in situ'],
    ['Has anyone emailed me about Argentina?', 'Argentina'],
    ['find emails about BioLogix', 'BioLogix'],
    ['draft a follow-up to my top clients', ''],
    ['who mentioned it?', ''],
  ]) assert.equal(searchTopic(question), topic, question);
});

async function ask(question, { aiFails = false } = {}) {
  const app = loadApp({ threads: threads(), keywords: ['pilot'] });
  await app.load();
  const asked = [];
  app.ctx.aiPost = async payload => {
    asked.push(payload);
    if (aiFails) throw new Error('relay down');
    return { content: [{ text: 'Kim in March, Lee in February.' }] };
  };
  app.elements.aiCmdInput = { value: question };
  await app.ctx.runAiCmd();
  return { app, asked, reply: app.ctx.aiChatHistory.at(-1) };
}

test('finds people from message bodies and gives the AI who and when', async () => {
  const { app, asked, reply } = await ask('Who discussed Chile?');
  assert.equal(reply.content, 'Kim in March, Lee in February.');
  assert.match(asked[0].system, /kim@example\.com> \| 3 March 2026 \| subject: Travel/);
  assert.match(asked[0].system, /Lee Sample <lee@example\.com> \| 10 February 2026/);
  assert.doesNotMatch(asked[0].system, /news@example\.com|other@example\.com/);
  assert.ok(reply.results.indexOf(kim) < reply.results.indexOf(lee), 'newest first');
  assert.match(reply.results, /looks &lt;good&gt;/);
  assert.equal(Object.values(app.ctx.aiSelectedContacts).filter(Boolean).length, 0);
});

test('the list still shows when the AI is unavailable, and nothing found says so', async () => {
  const down = await ask('Who discussed Chile?', { aiFails: true });
  assert.match(down.reply.content, /AI summary is not available/);
  assert.match(down.reply.results, /kim@example\.com/);
  const none = await ask('Who discussed Patagonia?');
  assert.match(none.reply.content, /found no email/);
  assert.equal(none.asked.length, 0);
});
