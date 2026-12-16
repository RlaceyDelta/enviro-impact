const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const head = /<script>\n([\s\S]*?)<\/script>/.exec(html)[1];

function visit(url, site) {
  const u = new URL(url);
  let sentTo = null;
  const ctx = { URL, location: { hostname: u.hostname, protocol: u.protocol, pathname: u.pathname,
    search: u.search, hash: u.hash, replace: to => { sentTo = to; } } };
  vm.runInNewContext(site ? head.replace(/PRODUCTION_SITE = '[^']+'/, `PRODUCTION_SITE = '${site}'`) : head, ctx);
  return sentTo;
}

test('the live address is named in one constant', () => {
  assert.equal(head.match(/https?:\/\/[^'"\s]*enviro-impact[^'"\s]*/g).length, 1);
  assert.equal(html.split('enviro-impact').length - 1, 1);   // nowhere else in index.html
});

test('http and non-www visits are sent to the live address', () => {
  const live = 'https://www.enviro-impact.com';
  assert.equal(visit('http://www.enviro-impact.com/'), live + '/');
  assert.equal(visit('http://enviro-impact.com/a?b=1#c'), live + '/a?b=1#c');
  assert.equal(visit('https://enviro-impact.com/'), live + '/');
  assert.equal(visit('https://www.enviro-impact.com/'), null);
});

test('localhost and other hosts are left alone', () => {
  for (const u of ['http://localhost:5000/', 'http://127.0.0.1:5000/', 'http://[::1]:5000/', 'https://example.org/']) {
    assert.equal(visit(u), null, u);
  }
});

test('changing the constant moves the redirect to a new domain', () => {
  assert.equal(visit('http://launch.example/', 'https://launch.example'), 'https://launch.example/');
  assert.equal(visit('https://www.launch.example/x', 'https://launch.example'), 'https://launch.example/x');
  assert.equal(visit('http://www.enviro-impact.com/', 'https://launch.example'), null);
});
