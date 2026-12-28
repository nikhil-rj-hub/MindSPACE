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
  journal: loadSrc('js/pages/journal.js'),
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
    focus() {}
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

function bootJournalApp({ fetchImpl } = {}) {
  const { document, appEl, body } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/journal';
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
  vm.runInContext(
    SCRIPTS.journal +
      '\nglobalThis.JournalPage = JournalPage; globalThis.JOURNAL_MOOD_OPTIONS = JOURNAL_MOOD_OPTIONS;',
    sandbox
  );
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Storage.setSession({ access_token: 'jwt-journal-test' }, { id: 'u-1', username: 'maya.s' });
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

test('JournalPage loads real entries, discloses 50-entry scope, and renders XSS payloads safely', async () => {
  const xssTitle = '<img src=x onerror="alert(1)">';
  const xssContent = '<script>steal()</script> Private reflection';
  const xssTag = '<svg onload=alert(2)>';

  const { sandbox, appEl } = bootJournalApp({
    fetchImpl: async (url) => {
      assert.ok(url.includes('/v1/journal?limit=50&offset=0'));
      return jsonResp(200, [
        {
          id: 'j-1',
          title: xssTitle,
          content: xssContent,
          mood: 'calm',
          tags: [xssTag, 'gratitude'],
          entry_date: '2026-12-28',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-28T10:00:00Z',
        },
        {
          id: 'j-2',
          title: null,
          content: 'Untitled reflection',
          mood: null,
          tags: [],
          entry_date: '2026-11-15',
          created_at: '2026-11-15T10:00:00Z',
          updated_at: '2026-11-15T10:00:00Z',
        },
      ]);
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  assert.ok(appEl.textContent.includes('up to 50'));
  assert.ok(appEl.textContent.includes('Untitled Entry'));
  assert.ok(appEl.textContent.includes('Calm'));

  const titleEl = appEl.findOne((el) => el.className.includes('journal-title'));
  const textEl = appEl.findOne((el) => el.className.includes('journal-text'));
  const tagEl = appEl.findOne((el) => el.className === 'journal-tag');
  assert.equal(titleEl.textContent, xssTitle);
  assert.equal(textEl.textContent, xssContent);
  assert.equal(tagEl.textContent, xssTag);

  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);
});

test('JournalPage handles empty history without fabricating demo entries', async () => {
  const { sandbox, appEl } = bootJournalApp({
    fetchImpl: async () => jsonResp(200, []),
  });

  sandbox.Router.navigate('/journal');
  await flush();

  assert.ok(appEl.textContent.includes('No journal entries yet'));
  assert.ok(!appEl.textContent.includes('A Good Day'));
  assert.ok(!appEl.textContent.includes('Mindfulness Practice'));
});

test('Journal create sends exact payload, omits user_id, and prevents duplicate submit', async () => {
  let postCount = 0;
  let resolvePost;
  const { sandbox, appEl, body } = bootJournalApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      if (init.method === 'POST') {
        postCount += 1;
        const parsed = JSON.parse(init.body);
        assert.deepEqual(parsed, {
          title: 'Evening Reflection',
          content: 'Today felt grounded.\nSecond line.',
          mood: 'loved',
          tags: ['gratitude', 'growth'],
          entry_date: '2026-12-29',
        });
        assert.equal(parsed.user_id, undefined);
        return new Promise((res) => {
          resolvePost = () =>
            res(
              jsonResp(201, {
                id: 'j-new',
                ...parsed,
                created_at: '2026-12-29T01:00:00Z',
                updated_at: '2026-12-29T01:00:00Z',
              })
            );
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  const newBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('New Entry'));
  newBtn.onclick();

  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  assert.ok(overlay);
  overlay.findOne((el) => el.id === 'entry-date').value = '2026-12-29';
  overlay.findOne((el) => el.getAttribute('data-journal-mood') === 'loved').onclick();
  overlay.findOne((el) => el.id === 'entry-title').value = '  Evening Reflection  ';
  overlay.findOne((el) => el.id === 'entry-content').value = 'Today felt grounded.\nSecond line.';
  overlay.findOne((el) => el.id === 'entry-tags').value = ' gratitude, growth ';

  const form = overlay.findOne((el) => el.tagName === 'FORM');
  const p1 = form.onsubmit({ preventDefault() {} });
  const p2 = form.onsubmit({ preventDefault() {} });
  await flush();
  resolvePost();
  await Promise.all([p1, p2]);

  assert.equal(postCount, 1);
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);
  assert.ok(appEl.textContent.includes('Evening Reflection'));
  assert.ok(appEl.textContent.includes('Today felt grounded.'));
});

test('Journal edit sends PATCH with only changed fields including null/empty clears, and delete handles 204', async () => {
  const calls = [];
  const { sandbox, appEl, body } = bootJournalApp({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'j-1',
            title: 'Old Title',
            content: 'Original content',
            mood: 'sad',
            tags: ['old'],
            entry_date: '2026-12-28',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: '2026-12-28T10:00:00Z',
          },
        ]);
      }
      if (init.method === 'PATCH') {
        assert.deepEqual(JSON.parse(init.body), {
          title: null,
          mood: null,
          tags: [],
        });
        return jsonResp(200, {
          id: 'j-1',
          title: null,
          content: 'Original content',
          mood: null,
          tags: [],
          entry_date: '2026-12-28',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-29T01:00:00Z',
        });
      }
      if (init.method === 'DELETE') {
        return jsonResp(204, null);
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  const editBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Edit'));
  editBtn.onclick();

  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'entry-title').value = '   ';
  overlay.findOne((el) => el.getAttribute('data-journal-mood') === '').onclick(); // None
  overlay.findOne((el) => el.id === 'entry-tags').value = '';
  await overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  assert.ok(appEl.textContent.includes('Untitled Entry'));
  assert.ok(!appEl.textContent.includes('Old Title'));

  const deleteBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Delete'));
  await deleteBtn.onclick();
  assert.ok(appEl.textContent.includes('No journal entries yet'));
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1/journal/j-1')));
});

test('Journal validation enforces backend content, title, mood, and tag constraints', async () => {
  let postCalls = 0;
  const { sandbox, appEl, body } = bootJournalApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      postCalls += 1;
      return jsonResp(201, {});
    },
  });

  // Verify canonical 8 moods match backend enum exactly
  assert.deepEqual(
    Array.from(sandbox.JOURNAL_MOOD_OPTIONS, (m) => m.value).sort(),
    ['angry', 'calm', 'content', 'happy', 'loved', 'meh', 'sad', 'tired']
  );

  sandbox.Router.navigate('/journal');
  await flush();

  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('New Entry')).onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  const form = overlay.findOne((el) => el.tagName === 'FORM');
  const titleEl = overlay.findOne((el) => el.id === 'entry-title');
  const contentEl = overlay.findOne((el) => el.id === 'entry-content');
  const tagsEl = overlay.findOne((el) => el.id === 'entry-tags');

  // 1. Blank content rejected
  contentEl.value = '   ';
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('Journal content cannot be blank.'));

  // 2. Title > 200 chars rejected
  contentEl.value = 'Valid content';
  titleEl.value = 'a'.repeat(201);
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('200 characters'));

  // 3. Content > 20,000 chars rejected
  titleEl.value = '';
  contentEl.value = 'x'.repeat(20001);
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('20000 characters'));

  // 4. Case-insensitive duplicate tags rejected
  contentEl.value = 'Valid content';
  tagsEl.value = 'Calm, calm';
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('Duplicate tags'));

  // 5. Blank tag segment rejected (not silently discarded)
  tagsEl.value = 'calm, , growth';
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('Tags cannot be blank'));

  // 6. Tag > 30 chars rejected
  tagsEl.value = 't'.repeat(31);
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('30 characters'));

  // 7. > 20 tags rejected
  tagsEl.value = Array.from({ length: 21 }, (_, i) => `tag${i}`).join(', ');
  await form.onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('20 tags'));

  assert.equal(postCalls, 0);
});

test('JournalPage handles 401, 404, 422, 5xx/network retry, and API.getJournalEntry', async () => {
  // 1. Network failure -> Retry recovery
  let getCalls = 0;
  const ctx1 = bootJournalApp({
    fetchImpl: async () => {
      getCalls += 1;
      if (getCalls === 1) throw new TypeError('network down');
      return jsonResp(200, [
        {
          id: 'j-1',
          title: 'Recovered Entry',
          content: 'Back online',
          mood: 'happy',
          tags: [],
          entry_date: '2026-12-28',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-28T10:00:00Z',
        },
      ]);
    },
  });
  ctx1.sandbox.Router.navigate('/journal');
  await flush();
  assert.ok(ctx1.appEl.textContent.includes('Unable to Load Journal'));
  ctx1.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry').onclick();
  await flush();
  assert.equal(getCalls, 2);
  assert.ok(ctx1.appEl.textContent.includes('Recovered Entry'));

  // 2. 401 clears session and redirects to /login
  const ctx2 = bootJournalApp({
    fetchImpl: async () => jsonResp(401, { detail: 'Invalid or expired access token.' }),
  });
  ctx2.sandbox.Router.navigate('/journal');
  await flush();
  assert.equal(ctx2.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx2.location.hash, '#/login');

  // 3. 422 on create, 404 on delete, and API.getJournalEntry helper
  const ctx3 = bootJournalApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.endsWith('/v1/journal/j-1')) {
        return jsonResp(200, {
          id: 'j-1',
          title: 'Single',
          content: 'Detail',
          mood: 'calm',
          tags: [],
          entry_date: '2026-12-28',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-28T10:00:00Z',
        });
      }
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'j-1',
            title: 'Single',
            content: 'Detail',
            mood: 'calm',
            tags: [],
            entry_date: '2026-12-28',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: '2026-12-28T10:00:00Z',
          },
        ]);
      }
      if (init.method === 'POST') return jsonResp(422, { detail: [{ msg: 'Content cannot be blank.' }] });
      if (init.method === 'DELETE') return jsonResp(404, { detail: 'Journal entry not found.' });
      throw new Error('unexpected ' + init.method);
    },
  });

  const single = await ctx3.sandbox.API.getJournalEntry('j-1');
  assert.equal(single.id, 'j-1');

  ctx3.sandbox.Router.navigate('/journal');
  await flush();

  ctx3.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('New Entry')).onclick();
  const overlay = ctx3.body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'entry-content').value = 'Trigger 422';
  await overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('Content cannot be blank.'));
  overlay.findOne((el) => el.className === 'modal-close').onclick();

  await ctx3.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Delete')).onclick();
  assert.ok(ctx3.appEl.textContent.includes('No journal entries yet'));
});

test('Route change and logout close open modal and prevent stale in-flight UI updates', async () => {
  let resolvePatch;
  const { sandbox, appEl, body, toasts } = bootJournalApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'j-1',
            title: 'Entry 1',
            content: 'Content 1',
            mood: 'calm',
            tags: [],
            entry_date: '2026-12-28',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: '2026-12-28T10:00:00Z',
          },
        ]);
      }
      if (init.method === 'PATCH') {
        return new Promise((res) => {
          resolvePatch = () =>
            res(
              jsonResp(200, {
                id: 'j-1',
                title: 'Updated Entry',
                content: 'Content 1',
                mood: 'calm',
                tags: [],
                entry_date: '2026-12-28',
                created_at: '2026-12-28T10:00:00Z',
                updated_at: '2026-12-29T01:00:00Z',
              })
            );
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.register('/home', () => sandbox.createElement('div', 'home-marker', 'Home Screen'));

  sandbox.Router.navigate('/journal');
  await flush();

  // 1. Navigating away closes open modal
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Edit')).onclick();
  assert.ok(body.findOne((el) => el.className === 'modal-overlay'));
  sandbox.Router.navigate('/home');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  // 2. Navigating away during in-flight PATCH suppresses toast and stale DOM update
  sandbox.Router.navigate('/journal');
  await flush();
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Edit')).onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'entry-title').value = 'Updated Entry';
  const patchPromise = overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  toasts.length = 0;
  sandbox.Router.navigate('/home');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  resolvePatch();
  await patchPromise;
  assert.equal(toasts.length, 0);
  assert.ok(appEl.textContent.includes('Home Screen'));

  // 3. Logout prevents in-flight load from rendering journal entries
  let resolveGet;
  const ctxLogout = bootJournalApp({
    fetchImpl: async () =>
      new Promise((res) => {
        resolveGet = () =>
          res(
            jsonResp(200, [
              {
                id: 'j-secret',
                title: 'Private Secret',
                content: 'Should not render after logout',
                mood: 'calm',
                tags: [],
                entry_date: '2026-12-28',
                created_at: '2026-12-28T10:00:00Z',
                updated_at: '2026-12-28T10:00:00Z',
              },
            ])
          );
      }),
  });
  ctxLogout.sandbox.Router.navigate('/journal');
  ctxLogout.sandbox.Storage.logout();
  resolveGet();
  await flush();
  assert.ok(!ctxLogout.appEl.textContent.includes('Private Secret'));
});
