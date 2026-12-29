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

// threads: [{ id, messages: [{ from, to, subject, cc, bcc, subject, body, date, labels, headers }] }]
// The fake keeps a change log like Gmail's history: whenever a test edits a
// conversation, the next request notices and records it.
function fakeGmail(threads, me = ME) {
  const gmail = { threads, fail: null, reads: 0, calls: [], pageSize: 500, historyFloor: 0, sent: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const words = s => ' ' + String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  let historyId = 100;
  const seen = new Map(), changes = [];
  const notice = () => {
    const now = new Map(gmail.threads.map(t => [t.id, JSON.stringify(t.messages)]));
    for (const id of new Set([...now.keys(), ...seen.keys()])) {
      if (now.get(id) !== seen.get(id)) changes.push({ id: ++historyId, threadId: id });
    }
    seen.clear();
    now.forEach((v, k) => seen.set(k, v));
  };
  notice();
  const labels = m => m.labels || (String(m.from).includes(me) ? ['SENT'] : ['INBOX']);
  const listed = m => !labels(m).some(l => l === 'SPAM' || l === 'TRASH');
  const message = (t, m, i) => ({
    id: t.id + '-' + i, threadId: t.id, labelIds: labels(m),
    snippet: String(m.body || '').slice(0, 100),
    internalDate: String(Date.parse(m.date || '2026-12-07T10:00:00Z')),
    payload: { headers: [
      ['From', m.from], ['To', m.to === undefined ? me : m.to], ['Cc', m.cc], ['Bcc', m.bcc],
      ['Subject', m.subject], ['Date', m.date || 'Mon, 7 Dec 2026 10:00:00 +0000'],
      ...Object.entries(m.headers || {}),
    ].filter(h => h[1]).map(([name, value]) => ({ name, value })) },
  });
  // enough of Gmail's search: words or a quoted phrase, and -category: exclusions
  const matches = (m, q) => {
    const excluded = [...q.matchAll(/-category:(\w+)/g)].map(x => 'CATEGORY_' + x[1].toUpperCase());
    if (labels(m).some(l => excluded.includes(l))) return false;
    const text = q.replace(/-category:\w+/g, '').replace(/"/g, '').trim();
    const people = [...text.matchAll(/(from|to|cc):(\S+)/g)];
    if (people.length) {
      return people.some(([, field, address]) => String(field === 'to' && m.to === undefined ? me : m[field] || '').includes(address));
    }
    return !text || words(m.subject + ' ' + (m.body || '')).includes(words(text));
  };
  const page = (all, u, field) => {
    const from = Number(u.searchParams.get('pageToken') || 0);
    const size = Math.min(gmail.pageSize, Number(u.searchParams.get('maxResults') || 100));
    return json({ [field]: all.slice(from, from + size),
      nextPageToken: from + size < all.length ? String(from + size) : undefined });
  };
  gmail.fetch = async (url, opts) => {
    const u = new URL(url);
    if (/\/(profile|history)$/.test(u.pathname)) notice();
    gmail.calls.push(u.pathname.split('/users/me')[1] || u.pathname);
    if (gmail.fail) {
      const f = gmail.fail(u);
      if (f) return json({ error: {} }, f === true ? 400 : f);
    }
    if (u.pathname.endsWith('/profile')) return json({ emailAddress: me, historyId: String(historyId) });
    if (u.pathname.endsWith('/messages/send')) {
      gmail.sent.push(Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString('utf8'));
      return json({ id: 'sent' + gmail.sent.length });
    }
    if (u.pathname.endsWith('/history')) {
      const start = Number(u.searchParams.get('startHistoryId'));
      if (start < gmail.historyFloor) return json({}, 404);
      return json({ historyId: String(historyId), history: changes.filter(c => c.id > start)
        .map(c => ({ id: String(c.id), messagesAdded: [{ message: { id: c.threadId + '-0', threadId: c.threadId } }] })) });
    }
    const one = /\/(threads|messages)\/([^/]+)$/.exec(u.pathname);
    if (one) {
      const [tid, i] = one[1] === 'messages' ? one[2].split(/-(?=\d+$)/) : [one[2]];
      const t = gmail.threads.find(x => x.id === tid);
      if (!t || (i !== undefined && !t.messages[i])) return json({}, 404);
      gmail.reads++;
      return json(i !== undefined ? message(t, t.messages[i], Number(i))
        : { id: t.id, messages: t.messages.map((m, n) => message(t, m, n)) });
    }
    const q = u.searchParams.get('q') || '';
    if (u.pathname.endsWith('/messages')) {
      return page(gmail.threads.flatMap(t => t.messages.map((m, i) => ({ m, id: t.id + '-' + i, threadId: t.id })))
        .filter(x => listed(x.m) && matches(x.m, q)).map(({ id, threadId }) => ({ id, threadId })), u, 'messages');
    }
    return page(gmail.threads.filter(t => t.messages.some(m => listed(m) && matches(m, q))).map(t => ({ id: t.id })), u, 'threads');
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
    Blob, Response, Buffer,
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
  // no waiting in tests
  ctx.gmailPace = async () => {};
  ctx.sleep = async () => {};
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
    // loading may continue an unfinished sync by itself; wait for that too
    async load() {
      await ctx.loadFromFirebase();
      while (ctx.bgSyncing) await new Promise(setImmediate);
    },
    async sync(full) { await ctx.startBackgroundSync(full); },
    contact: email => ctx.allContacts.find(c => c.email === email),
    figures(email) { const c = this.contact(email); return c ? [c['keyword score'], c['email count']] : null; },
    saved: email => [...store.docs].filter(([k]) => k.includes('/contacts/')).map(([, v]) => v).find(c => c.email === email),
  };
}

module.exports = { loadApp, ME };
