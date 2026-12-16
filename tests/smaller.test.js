const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

const { ctx, elements } = loadApp();

test('role addresses are kept, automated senders are not', () => {
  for (const ok of ['info@example.com', 'team@example.com', 'hello@example.com', 'jo@marketing-partners.example']) {
    assert.equal(ctx.isSpamEmail(ok), false, ok);
  }
  for (const junk of ['noreply@example.com', 'x-no-reply@example.com', 'newsletter@example.com', 'support@example.com']) {
    assert.equal(ctx.isSpamEmail(junk), true, junk);
  }
});

test('CSV values cannot run as formulas; HTML is escaped', () => {
  assert.equal(ctx.csvCell('=1+1'), `"'=1+1"`);
  assert.equal(ctx.csvCell('a "b"'), '"a ""b"""');
  assert.equal(ctx.esc(`<img x="y" o='z'>`), '&lt;img x=&quot;y&quot; o=&#39;z&#39;&gt;');
  assert.equal(ctx.safeUrl('javascript:alert(1)'), '');
});

test('all-time date filter shows old contacts; filters apply to search hits', () => {
  const old = { email: 'a@example.com', 'last contact': '2009-01-01', 'email count': 1 };
  elements.filterShow = { value: 'visible' };
  assert.equal(ctx.passesFilters(old), true);
  assert.equal(ctx.passesFilters({ ...old, classification: 'Exclude' }), false);
});
