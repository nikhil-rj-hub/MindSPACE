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
  home: loadSrc('js/pages/home.js'),
};

function createFakeDOM() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(cn) {
      this._set = new Set(String(cn || '').split(/\s+/).filter(Boolean));
    }
    add(...c) { c.forEach((x) => this._set.add(x)); this._el._className = [...this._set].join(' '); }
    remove(...c) { c.forEach((x) => this._set.delete(x)); this._el._className = [...this._set].join(' '); }
    toggle(c) { this._set.has(c) ? this.remove(c) : this.add(c); }
    contains(c) { return this._set.has(c); }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.id = '';
      this.value = '';
      this.disabled = false;
      this.type = '';
      this._textContent = '';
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
    set innerHTML(v) {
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
    remove() {}
    scrollIntoView() {}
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

function jsonResp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  };
}

const flush = () => new Promise((r) => setImmediate(r));

function bootDashboard({
  fetchImpl,
  user = { id: 'u-1', username: 'maya.s', display_name: 'Maya Patel' },
} = {}) {
  const { document, appEl } = createFakeDOM();
  const store = new Map();
  let currentHash = '#/home';
  const hashListeners = [];

  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    },
    location: {
      get hash() { return currentHash; },
      set hash(v) {
        const next = String(v).startsWith('#') ? String(v) : '#' + String(v);
        if (next !== currentHash) {
          currentHash = next;
          [...hashListeners].forEach((fn) => fn());
        }
      },
    },
    addEventListener: (ev, fn) => { if (ev === 'hashchange') hashListeners.push(fn); },
    dispatchEvent: () => {},
  };

  const sandbox = {
    window: win,
    document,
    CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i && i.detail; } },
    URL,
    URLSearchParams,
    fetch: fetchImpl || (async () => jsonResp(200, [])),
    setTimeout: (fn) => { fn(); return 0; },
    console,
    AppAuth: { profileStatus: 'ready', resetState() {} },
  };

  const ctx = vm.createContext(sandbox);
  for (const code of Object.values(SCRIPTS)) {
    vm.runInContext(code, ctx);
  }
  const exports = vm.runInContext('({ Router, Storage, API, createElement })', ctx);
  exports.API.showToast = () => {};
  exports.Storage.setSession({ access_token: 'jwt-dash' }, user);

  for (const r of ['/moods', '/journal', '/events', '/login']) {
    exports.Router.register(r, () => exports.createElement('div', 'other-page', `Route ${r}`));
  }
  exports.Router.appContainer = appEl;
  exports.Router._initialized = true;
  win.addEventListener('hashchange', () => exports.Router.navigate());

  return { exports, appEl, win };
}

test('Dashboard renders real mood, overview, private journal (no raw content), upcoming sessions, and quick actions safely', async () => {
  const privateBody = 'VERY_PRIVATE_JOURNAL_CONTENT_MUST_NOT_APPEAR_ON_DASHBOARD';
  const xssTitle = '<script>alert(1)</script>Evening Reflection';

  const { exports, appEl, win } = bootDashboard({
    fetchImpl: async (url) => {
      if (url.includes('/v1/moods')) {
        return jsonResp(200, [
          { id: 'm1', mood: 'calm', intensity: 8, notes: 'Walked outside', recorded_at: '2026-12-30T10:00:00Z' },
          { id: 'm2', mood: 'happy', intensity: 6, notes: null, recorded_at: '2026-12-29T10:00:00Z' },
        ]);
      }
      if (url.includes('/v1/journal')) {
        return jsonResp(200, [
          { id: 'j1', title: xssTitle, content: privateBody, mood: 'calm', entry_date: '2026-12-30', created_at: '2026-12-30T09:00:00Z' },
        ]);
      }
      if (url.includes('/v1/sessions')) {
        return jsonResp(200, [
          {
            id: 's1',
            title: 'Mindful Breathing Circle',
            category: 'meditation',
            starts_at: '2026-12-31T16:00:00Z',
            ends_at: '2026-12-31T17:00:00Z',
            location: 'Virtual Studio',
            registered_by_me: true,
          },
        ]);
      }
      if (url.includes('/v1/posts')) {
        return jsonResp(200, []);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  exports.Router.navigate('/home');
  await flush();

  const text = appEl.textContent;
  // A. Welcome section uses real user display_name
  assert.ok(text.includes('Maya Patel'));

  // B. Mood check-in shows latest mood & intensity
  assert.ok(text.includes('😌 Calm'));
  assert.ok(text.includes('Intensity 8/10'));

  // C. Wellbeing overview shows grounded count, tie-aware most frequent, avg intensity
  assert.ok(text.includes('Recent Check-Ins'));
  assert.ok(text.includes('7.0 / 10'));
  assert.ok(text.includes('up to 10'));

  // D. Private journal shows title/date/mood but NEVER raw journal content
  assert.ok(text.includes(xssTitle));
  assert.ok(!text.includes(privateBody), 'Dashboard must never expose raw journal content');

  // E. Upcoming sessions shows grounded details + Registered badge
  assert.ok(text.includes('Mindful Breathing Circle'));
  assert.ok(text.includes('meditation'));
  assert.ok(text.includes('Virtual Studio'));
  assert.ok(text.includes('Registered'));

  // Zero innerHTML writes
  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);

  // F. Quick action routes to /moods
  const recordMoodBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Record Mood');
  assert.ok(recordMoodBtn);
  recordMoodBtn.onclick();
  assert.equal(win.location.hash, '#/moods');
});

test('Dashboard renders honest empty states when APIs return empty arrays', async () => {
  const { exports, appEl } = bootDashboard({
    fetchImpl: async () => jsonResp(200, []),
  });

  exports.Router.navigate('/home');
  await flush();

  const text = appEl.textContent;
  assert.ok(text.includes('No mood check-ins recorded yet'));
  assert.ok(text.includes('once you record your first check-in'));
  assert.ok(text.includes('No journal entries yet'));
  assert.ok(text.includes('No upcoming wellbeing sessions are scheduled right now'));
});

test('Dashboard handles card-level errors with Retry recovery without breaking other sections', async () => {
  let moodAttempts = 0;
  const { exports, appEl } = bootDashboard({
    fetchImpl: async (url) => {
      if (url.includes('/v1/moods')) {
        moodAttempts += 1;
        if (moodAttempts === 1) return jsonResp(503, { detail: 'Service unavailable' });
        return jsonResp(200, [
          { id: 'm1', mood: 'content', intensity: 7, recorded_at: '2026-12-30T10:00:00Z' },
        ]);
      }
      if (url.includes('/v1/sessions')) {
        return jsonResp(200, [
          { id: 's1', title: 'Gentle Yoga', category: 'yoga', starts_at: '2026-12-31T10:00:00Z', registered_by_me: false },
        ]);
      }
      return jsonResp(200, []);
    },
  });

  exports.Router.navigate('/home');
  await flush();

  // Mood card failed while sessions succeeded independently
  assert.ok(appEl.textContent.includes('Unable to load mood check-ins right now.'));
  assert.ok(appEl.textContent.includes('Gentle Yoga'));

  // Retry recovers mood card
  const moodCard = appEl.findOne((el) => el.classList.contains('dashboard-card--mood'));
  const retryBtn = moodCard.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry');
  assert.ok(retryBtn);
  retryBtn.onclick();
  await flush();

  assert.ok(appEl.textContent.includes('🙂 Content'));
  assert.equal(moodAttempts, 2);
});

test('Dashboard suppresses stale in-flight responses after route change or logout', async () => {
  let resolveMoods;
  const { exports, appEl } = bootDashboard({
    fetchImpl: async (url) => {
      if (url.includes('/v1/moods')) {
        return new Promise((res) => {
          resolveMoods = () =>
            res(jsonResp(200, [{ id: 'm-stale', mood: 'happy', intensity: 9, recorded_at: '2026-12-30T10:00:00Z' }]));
        });
      }
      return jsonResp(200, []);
    },
  });

  exports.Router.navigate('/home');
  exports.Router.navigate('/journal');
  resolveMoods();
  await flush();

  assert.ok(appEl.textContent.includes('Route /journal'));
  assert.ok(!appEl.textContent.includes('Intensity 9/10'));
});
