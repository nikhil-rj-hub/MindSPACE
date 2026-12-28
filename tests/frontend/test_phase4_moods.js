const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const loadSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SCRIPTS = {
  router: loadSrc('js/router.js'),
  storage: loadSrc('js/storage.js'),
  api: loadSrc('js/api.js'),
  components: loadSrc('js/components.js'),
  login: loadSrc('js/pages/login.js'),
  signup: loadSrc('js/pages/signup.js'),
  mood: loadSrc('js/pages/mood.js'),
  app: loadSrc('js/app.js'),
};

function createFakeDOM() {
  class FakeClassList {
    constructor() { this._set = new Set(); }
    _sync(cn) { this._set = new Set(String(cn || '').split(/\s+/).filter(Boolean)); }
    add(...c) { c.forEach((x) => this._set.add(x)); }
    remove(...c) { c.forEach((x) => this._set.delete(x)); }
    toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
    contains(c) { return this._set.has(c); }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this._className = '';
      this.classList = new FakeClassList();
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.id = '';
      this.value = '';
      this.disabled = false;
      this.type = '';
      this._textContent = '';
      this._innerHTML = '';
      this.innerHTMLAssignments = 0;
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v); this.classList._sync(v); }
    get textContent() {
      if (this._textContent) return this._textContent;
      return this.children.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this._textContent = String(v);
      this.children = [];
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) {
      this._innerHTML = String(v);
      if (v !== '') this.innerHTMLAssignments += 1;
      this.children = [];
      this._textContent = '';
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
    }
    getAttribute(k) { return this.attributes[k]; }
    appendChild(c) {
      if (c && typeof c === 'object') c.parentNode = this;
      this.children.push(c);
      return c;
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
        this.parentNode = null;
      }
    }
    findAll(pred, acc = []) {
      if (pred(this)) acc.push(this);
      for (const c of this.children) {
        if (c && typeof c.findAll === 'function') c.findAll(pred, acc);
      }
      return acc;
    }
    findOne(pred) { return this.findAll(pred)[0] || null; }
  }

  const appEl = new FakeElement('div');
  appEl.id = 'app';
  const body = new FakeElement('body');
  body.appendChild(appEl);

  return {
    appEl,
    body,
    document: {
      body,
      createElement: (tag) => new FakeElement(tag),
      createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
      querySelector: (sel) => (sel === '#app' ? appEl : null),
      addEventListener: () => {},
    },
  };
}

function bootMoodApp({ fetchImpl } = {}) {
  const { document, appEl, body } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/moods';
  let hashListeners = [];
  const toasts = [];
  const location = {
    get hash() { return currentHash; },
    set hash(v) {
      const next = String(v).startsWith('#') ? String(v) : '#' + String(v);
      if (next !== currentHash) {
        currentHash = next;
        [...hashListeners].forEach((fn) => fn());
      }
    },
  };

  const win = {
    localStorage,
    location,
    addEventListener: (ev, fn) => { if (ev === 'hashchange') hashListeners.push(fn); },
    removeEventListener: (ev, fn) => {
      if (ev === 'hashchange') hashListeners = hashListeners.filter((f) => f !== fn);
    },
    dispatchEvent: (ev) => { if (ev && ev.type === 'showToast') toasts.push(ev.detail); },
  };

  class FakeCustomEvent {
    constructor(type, init) { this.type = type; this.detail = init && init.detail; }
  }

  const sandbox = {
    window: win,
    document,
    CustomEvent: FakeCustomEvent,
    URLSearchParams,
    fetch: fetchImpl || (async () => { throw new Error('unmocked fetch'); }),
    setTimeout: (fn) => { fn(); return 0; },
    console,
  };

  vm.createContext(sandbox);
  vm.runInContext(SCRIPTS.router + '\nglobalThis.Router = Router;', sandbox);
  vm.runInContext(SCRIPTS.storage + '\nglobalThis.Storage = Storage;', sandbox);
  vm.runInContext(SCRIPTS.api + '\nglobalThis.API = API; globalThis.APIError = APIError;', sandbox);
  vm.runInContext(
    SCRIPTS.components +
      '\nglobalThis.createElement = createElement; globalThis.Header = Header; globalThis.Card = Card; globalThis.Loader = Loader; globalThis.Badge = Badge; globalThis.Button = Button; globalThis.PrimaryButton = PrimaryButton; globalThis.SecondaryButton = SecondaryButton; globalThis.FormInput = FormInput;',
    sandbox
  );
  vm.runInContext(SCRIPTS.login, sandbox);
  vm.runInContext(SCRIPTS.signup, sandbox);
  vm.runInContext(SCRIPTS.mood + '\nglobalThis.MoodPage = MoodPage;', sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Storage.setSession({ access_token: 'jwt-mood-test' }, { id: 'u-1', username: 'maya.s' });
  sandbox.AppAuth.profileStatus = 'ready';
  sandbox.Router.appContainer = appEl;
  sandbox.Router._initialized = true;
  win.addEventListener('hashchange', () => sandbox.Router.navigate());

  return { sandbox, appEl, body, location, toasts };
}

function jsonResp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  };
}

const flush = () => new Promise((r) => setImmediate(r));

test('MoodPage loads real mood history, computes accurate summary, and renders notes XSS-safely', async () => {
  const xss = '<img src=x onerror="alert(1)"><script>steal()</script>';
  const { sandbox, appEl } = bootMoodApp({
    fetchImpl: async (url) => {
      assert.ok(url.includes('/v1/moods?limit=50&offset=0'));
      return jsonResp(200, [
        { id: 'm-1', mood: 'calm', intensity: 8, notes: xss, recorded_at: '2026-12-28T10:00:00Z' },
        { id: 'm-2', mood: 'calm', intensity: 6, notes: null, recorded_at: '2026-12-27T10:00:00Z' },
        { id: 'm-3', mood: 'happy', intensity: null, notes: 'Walked outside', recorded_at: '2026-12-26T10:00:00Z' },
      ]);
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  assert.ok(appEl.textContent.includes('7.0 / 10')); // avg of 8 and 6
  assert.ok(appEl.textContent.includes('Calm'));
  const noteEl = appEl.findOne((el) => el.className.includes('mood-entry-notes'));
  assert.equal(noteEl.textContent, xss);
  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);
});

test('MoodPage handles empty history honestly without fabricated analytics', async () => {
  const { sandbox, appEl } = bootMoodApp({
    fetchImpl: async () => jsonResp(200, []),
  });

  sandbox.Router.navigate('/moods');
  await flush();

  assert.ok(appEl.textContent.includes('No mood data yet'));
  assert.ok(appEl.textContent.includes('No mood entries recorded yet.'));
});

test('Mood creation validates inputs, prevents duplicate submit, and prepends created entry', async () => {
  let postCount = 0;
  let resolvePost;
  const { sandbox, appEl } = bootMoodApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      if (init.method === 'POST') {
        postCount += 1;
        const body = JSON.parse(init.body);
        assert.deepEqual(body, { mood: 'loved', intensity: 9, notes: 'Great day' });
        assert.equal(body.user_id, undefined);
        return new Promise((res) => {
          resolvePost = () =>
            res(
              jsonResp(201, {
                id: 'm-new',
                mood: 'loved',
                intensity: 9,
                notes: 'Great day',
                recorded_at: '2026-12-29T01:00:00Z',
              })
            );
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  const form = appEl.findOne((el) => el.tagName === 'FORM');

  // Invalid: missing mood
  await form.onsubmit({ preventDefault() {} });
  assert.equal(postCount, 0);

  // Select mood, invalid intensity 11
  appEl.findOne((el) => el.getAttribute('data-mood') === 'loved').onclick();
  appEl.findOne((el) => el.id === 'mood-intensity').value = '11';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(postCount, 0);

  // Valid create + concurrent duplicate submit
  appEl.findOne((el) => el.id === 'mood-intensity').value = '9';
  appEl.findOne((el) => el.id === 'mood-notes').value = '  Great day  ';
  const p1 = form.onsubmit({ preventDefault() {} });
  const p2 = form.onsubmit({ preventDefault() {} });
  await flush();
  resolvePost();
  await Promise.all([p1, p2]);

  assert.equal(postCount, 1);
  assert.ok(appEl.textContent.includes('Loved'));
  assert.ok(appEl.textContent.includes('9.0 / 10'));
});

test('Mood edit sends PATCH with only changed fields and delete calls DELETE (204)', async () => {
  const calls = [];
  const { sandbox, appEl, body } = bootMoodApp({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (init.method === 'GET') {
        return jsonResp(200, [
          { id: 'm-1', mood: 'sad', intensity: 4, notes: 'Old note', recorded_at: '2026-12-28T10:00:00Z' },
        ]);
      }
      if (init.method === 'PATCH') {
        assert.deepEqual(JSON.parse(init.body), { mood: 'calm', intensity: null, notes: null });
        return jsonResp(200, {
          id: 'm-1',
          mood: 'calm',
          intensity: null,
          notes: null,
          recorded_at: '2026-12-28T10:00:00Z',
        });
      }
      if (init.method === 'DELETE') {
        return jsonResp(204, null);
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  // Open edit modal
  const editBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit');
  editBtn.onclick();

  const modalOverlay = body.findOne((el) => el.className === 'modal-overlay');
  assert.ok(modalOverlay);
  modalOverlay.findOne((el) => el.getAttribute('data-edit-mood') === 'calm').onclick();
  modalOverlay.findOne((el) => el.id === 'edit-mood-intensity').value = '';
  modalOverlay.findOne((el) => el.id === 'edit-mood-notes').value = '   ';
  await modalOverlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  assert.ok(appEl.textContent.includes('Calm'));
  assert.ok(appEl.textContent.includes('Not logged'));

  // Delete entry
  const deleteBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Delete');
  await deleteBtn.onclick();
  assert.ok(appEl.textContent.includes('No mood entries recorded yet.'));
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1/moods/m-1')));
});

test('MoodPage handles 401, 404 on delete, 422 on create, and 5xx/network retry', async () => {
  // 1. Network error -> Retry recovery
  let getCalls = 0;
  const ctx1 = bootMoodApp({
    fetchImpl: async () => {
      getCalls += 1;
      if (getCalls === 1) throw new TypeError('network down');
      return jsonResp(200, [{ id: 'm-1', mood: 'happy', intensity: 7, notes: null, recorded_at: '2026-12-28T10:00:00Z' }]);
    },
  });
  ctx1.sandbox.Router.navigate('/moods');
  await flush();
  assert.ok(ctx1.appEl.textContent.includes('Unable to Load Mood History'));
  ctx1.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry').onclick();
  await flush();
  assert.equal(getCalls, 2);
  assert.ok(ctx1.appEl.textContent.includes('Happy'));

  // 2. 401 redirects to /login
  const ctx2 = bootMoodApp({
    fetchImpl: async () => jsonResp(401, { detail: 'Invalid or expired access token.' }),
  });
  ctx2.sandbox.Router.navigate('/moods');
  await flush();
  assert.equal(ctx2.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx2.location.hash, '#/login');

  // 3. 422 on create and 404 on delete + API.getMood helper
  const ctx3 = bootMoodApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.endsWith('/v1/moods/m-1')) {
        return jsonResp(200, { id: 'm-1', mood: 'calm', intensity: 5, notes: null, recorded_at: '2026-12-28T10:00:00Z' });
      }
      if (init.method === 'GET') {
        return jsonResp(200, [{ id: 'm-1', mood: 'calm', intensity: 5, notes: null, recorded_at: '2026-12-28T10:00:00Z' }]);
      }
      if (init.method === 'POST') return jsonResp(422, { detail: [{ msg: 'Invalid mood value' }] });
      if (init.method === 'DELETE') return jsonResp(404, { detail: 'Mood entry not found.' });
      throw new Error('unexpected');
    },
  });
  const single = await ctx3.sandbox.API.getMood('m-1');
  assert.equal(single.id, 'm-1');

  ctx3.sandbox.Router.navigate('/moods');
  await flush();

  ctx3.appEl.findOne((el) => el.getAttribute('data-mood') === 'calm').onclick();
  await ctx3.appEl.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });
  assert.ok(ctx3.appEl.textContent.includes('Invalid mood value'));

  await ctx3.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Delete').onclick();
  assert.ok(ctx3.appEl.textContent.includes('No mood entries recorded yet.'));
});

test('Mood summary communicates 50-entry limit and handles 50+ entries accurately', async () => {
  const fiftyEntries = Array.from({ length: 50 }, (_, idx) => ({
    id: `m-${idx}`,
    mood: idx % 3 === 0 ? 'happy' : 'calm',
    intensity: 6,
    notes: null,
    recorded_at: '2026-12-28T10:00:00Z',
  }));

  const { sandbox, appEl } = bootMoodApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, fiftyEntries);
      if (init.method === 'POST') {
        return jsonResp(201, {
          id: 'm-new-51',
          mood: 'loved',
          intensity: 10,
          notes: null,
          recorded_at: '2026-12-29T01:00:00Z',
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  assert.ok(appEl.textContent.includes('Based on your latest loaded check-ins (up to 50).'));
  assert.ok(appEl.textContent.includes('Loaded Entries'));
  assert.ok(appEl.textContent.includes('50'));

  // Creating a 51st entry keeps loaded summary capped at 50
  appEl.findOne((el) => el.getAttribute('data-mood') === 'loved').onclick();
  await appEl.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });
  assert.ok(appEl.textContent.includes('50'));
  assert.ok(!appEl.textContent.includes('51'));
});

test('Mood summary handles two-way and three-way most-frequent mood ties', async () => {
  // Two-way tie: happy (2), calm (2), sad (1)
  const ctx2 = bootMoodApp({
    fetchImpl: async () =>
      jsonResp(200, [
        { id: '1', mood: 'happy', intensity: 8, notes: null, recorded_at: '2026-12-28T10:00:00Z' },
        { id: '2', mood: 'calm', intensity: 6, notes: null, recorded_at: '2026-12-27T10:00:00Z' },
        { id: '3', mood: 'happy', intensity: 7, notes: null, recorded_at: '2026-12-26T10:00:00Z' },
        { id: '4', mood: 'calm', intensity: 5, notes: null, recorded_at: '2026-12-25T10:00:00Z' },
        { id: '5', mood: 'sad', intensity: 3, notes: null, recorded_at: '2026-12-24T10:00:00Z' },
      ]),
  });
  ctx2.sandbox.Router.navigate('/moods');
  await flush();
  assert.ok(ctx2.appEl.textContent.includes('Tie: Happy, Calm'));

  // Three-way tie: happy (1), calm (1), sad (1)
  const ctx3 = bootMoodApp({
    fetchImpl: async () =>
      jsonResp(200, [
        { id: '1', mood: 'happy', intensity: 8, notes: null, recorded_at: '2026-12-28T10:00:00Z' },
        { id: '2', mood: 'calm', intensity: 6, notes: null, recorded_at: '2026-12-27T10:00:00Z' },
        { id: '3', mood: 'sad', intensity: 4, notes: null, recorded_at: '2026-12-26T10:00:00Z' },
      ]),
  });
  ctx3.sandbox.Router.navigate('/moods');
  await flush();
  assert.ok(ctx3.appEl.textContent.includes('Tie: Happy, Calm, Sad'));
});

test('Navigating away closes open edit modal and suppresses in-flight PATCH updates', async () => {
  let resolvePatch;
  const { sandbox, appEl, body, toasts } = bootMoodApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          { id: 'm-1', mood: 'sad', intensity: 4, notes: 'Old', recorded_at: '2026-12-28T10:00:00Z' },
        ]);
      }
      if (init.method === 'PATCH') {
        return new Promise((res) => {
          resolvePatch = () =>
            res(
              jsonResp(200, {
                id: 'm-1',
                mood: 'happy',
                intensity: 9,
                notes: 'Updated',
                recorded_at: '2026-12-28T10:00:00Z',
              })
            );
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  // Register a dummy /home route so navigation away renders another page cleanly
  sandbox.Router.register('/home', () => sandbox.createElement('div', 'home-marker', 'Home Screen'));

  sandbox.Router.navigate('/moods');
  await flush();

  // 1. Navigating away while edit modal is open closes it
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit').onclick();
  assert.ok(body.findOne((el) => el.className === 'modal-overlay'));
  sandbox.Router.navigate('/home');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);
  assert.ok(appEl.textContent.includes('Home Screen'));

  // 2. Navigating away while PATCH is in flight removes modal and emits no success toast
  sandbox.Router.navigate('/moods');
  await flush();
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit').onclick();
  const modalOverlay = body.findOne((el) => el.className === 'modal-overlay');
  modalOverlay.findOne((el) => el.getAttribute('data-edit-mood') === 'happy').onclick();
  const savePromise = modalOverlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  // Navigate away before PATCH resolves
  toasts.length = 0;
  sandbox.Router.navigate('/home');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  resolvePatch();
  await savePromise;

  assert.equal(toasts.length, 0);
  assert.ok(appEl.textContent.includes('Home Screen'));
});
