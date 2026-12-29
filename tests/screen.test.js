// Average score, narrow screens and bold text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp } = require('./harness');

test('average score is shown, over the contacts that have one', () => {
  const app = loadApp();
  const contact = (score, extra = {}) => ({ email: score + '@example.com', 'keyword score': score, ...extra });
  app.ctx.allContacts = [contact(10), contact('11'), contact(0), contact(undefined), contact(900, { classification: 'Exclude' })];
  app.ctx.updateStats();
  assert.equal(app.elements.sAvg.textContent, 10.5);
  app.ctx.allContacts = [contact(0)];
  app.ctx.updateStats();
  assert.equal(app.elements.sAvg.textContent, 0);
});

test('small screens keep score, counts and every header button', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\.c-meta,\.c-score\{display:none/);
  assert.match(html, /\.hdr\{height:auto;flex-wrap:wrap/);
});

test('AI answers show bold text, not ** symbols, and no HTML from the answer', () => {
  const { formatAnswer } = loadApp().ctx;
  assert.equal(formatAnswer('**Kim** <img>\n## Summary'), '<strong>Kim</strong> &lt;img&gt;<br><strong>Summary</strong>');
});
