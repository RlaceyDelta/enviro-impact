// Loads the app's own script from index.html with a fake page, Gmail and
// Firestore, so the sync and scoring can be tested without any account.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ME = 'tester@example.com';

function element() {
  const el = { value: '', textContent: '', innerHTML: '', checked: false, style: {},
    classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} };
  return el;
}

function fakeFirestore() {
  const docs = new Map(); // path -> data
  const db = { docs, failWrites: false, writes: 0 };
  const apply = (p, data, opts) => {
    db.writes++;
    docs.set(p, JSON.parse(JSON.stringify(opts && opts.merge ? { ...docs.get(p), ...data } : data)));
  };
  db.fb = {
    db: {},
    auth: { currentUser: null },
    collection: (_, ...p) => p.join('/'),
    doc: (_, ...p) => p.join('/'),
    getDocs: async col => {
      const list = [...docs].filter(([k]) => k.startsWith(col + '/') && !k.slice(col.length + 1).includes('/'));
      return { forEach: f => list.forEach(([k, v]) => f({ id: k.slice(col.length + 1), data: () => structuredClone(v) })) };
    },
    getDoc: async p => ({ exists: () => docs.has(p), data: () => structuredClone(docs.get(p)) }),
    setDoc: async (p, data, opts) => { if (db.failWrites) throw new Error('write refused'); apply(p, data, opts); },
    writeBatch: () => {
      const ops = [];
      return {
        set: (p, data, opts) => ops.push(() => apply(p, data, opts)),
        delete: p => ops.push(() => docs.delete(p)),
        commit: async () => { if (db.failWrites) throw new Error('write refused'); ops.forEach(o => o()); },
      };
    },
    deleteDoc: async p => docs.delete(p),
  };
  return db;
}

// threads: [{ id, messages: [{ from, to, subject, body }] }]
function fakeGmail(threads) {
  const gmail = { threads, fail: null, reads: 0 };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const words = s => ' ' + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  const history = t => String(t.messages.length);
  gmail.fetch = async url => {
    const u = new URL(url);
    if (gmail.fail && gmail.fail(u)) return json({ error: {} }, 400);
    if (u.pathname.endsWith('/profile')) return json({ emailAddress: ME });
    const one = /\/threads\/([^/]+)$/.exec(u.pathname);
    if (one) {
      const t = gmail.threads.find(x => x.id === one[1]);
      if (!t) return json({}, 404);
      gmail.reads++;
      return json({ id: t.id, historyId: history(t), messages: t.messages.map((m, i) => ({
        id: t.id + '-' + i,
        payload: { headers: [
          { name: 'From', value: m.from }, { name: 'To', value: m.to || ME },
          { name: 'Subject', value: m.subject }, { name: 'Date', value: m.date || 'Mon, 7 Dec 2026 10:00:00 +0000' },
        ] },
      })) });
    }
    const q = (u.searchParams.get('q') || '').replace(/"/g, '');
    const hit = t => !q || t.messages.some(m => words(m.subject + ' ' + (m.body || '')).includes(words(q)));
    return json({ threads: gmail.threads.filter(hit).map(t => ({ id: t.id, historyId: history(t) })) });
  };
  return gmail;
}

function loadApp({ threads = [], store = fakeFirestore(), keywords } = {}) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const script = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].pop()[1];
  const gmail = fakeGmail(threads);
  const elements = {};
  const storage = () => {
    const m = new Map();
    return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
      removeItem: k => m.delete(k) };
  };
  const toasts = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    location: { hostname: 'localhost', reload() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    localStorage: storage(), sessionStorage: storage(),
    document: {
      getElementById: id => elements[id] || (elements[id] = element()),
      querySelector: () => element(), querySelectorAll: () => [], createElement: element,
    },
    confirm: () => true, fetch: (u, o) => gmail.fetch(u, o), URL, URLSearchParams, TextDecoder, TextEncoder, atob, btoa,
  };
  ctx.window = ctx;
  ctx.window._firebase = store.fb;
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  const user = { uid: 'u1', email: ME, displayName: 'Tester', getIdToken: async () => 'id-token' };
  store.fb.auth.currentUser = user;
  ctx.showToast = m => toasts.push(m);
  ctx.currentUser = user;
  ctx.sessionStorage.setItem('gcrm_token', 'fake');
  ctx.sessionStorage.setItem('gcrm_token_exp', String(Date.now() + 3600000));
  const settings = 'users/u1/meta/settings';
  if (keywords && !store.docs.has(settings)) store.docs.set(settings, { keywords });
  return {
    ctx, gmail, store, toasts, elements,
    async load() { await ctx.loadFromFirebase(); },
    async sync(full) { await ctx.startBackgroundSync(full); },
    contact: email => ctx.allContacts.find(c => c.email === email),
    figures(email) { const c = this.contact(email); return c ? [c['keyword score'], c['email count']] : null; },
    saved: email => [...store.docs].filter(([k]) => k.includes('/contacts/')).map(([, v]) => v).find(c => c.email === email),
  };
}

module.exports = { loadApp, ME };
