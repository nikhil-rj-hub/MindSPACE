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
  profile: loadSrc('js/pages/profile.js'),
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
    appendChild(c) { this.children.push(c); return c; }
    remove() {}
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
    document: {
      body,
      createElement: (tag) => new FakeElement(tag),
      createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
      querySelector: (sel) => (sel === '#app' ? appEl : null),
      addEventListener: () => {},
    },
  };
}

function bootProfileApp({ fetchImpl, loggedIn = true } = {}) {
  const { document, appEl } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/profile';
  const hashListeners = [];
  const toasts = [];
  const location = {
    get hash() { return currentHash; },
    set hash(v) {
      const next = String(v).startsWith('#') ? String(v) : '#' + String(v);
      if (next !== currentHash) {
        currentHash = next;
        hashListeners.forEach((fn) => fn());
      }
    },
  };

  const win = {
    localStorage,
    location,
    addEventListener: (ev, fn) => { if (ev === 'hashchange') hashListeners.push(fn); },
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
      '\nglobalThis.createElement = createElement; globalThis.Header = Header; globalThis.Card = Card; globalThis.Loader = Loader; globalThis.Avatar = Avatar; globalThis.Tag = Tag; globalThis.Button = Button; globalThis.PrimaryButton = PrimaryButton; globalThis.FormInput = FormInput;',
    sandbox
  );
  vm.runInContext(SCRIPTS.login, sandbox);
  vm.runInContext(SCRIPTS.signup, sandbox);
  vm.runInContext(SCRIPTS.profile + '\nglobalThis.ProfilePage = ProfilePage;', sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  if (loggedIn) {
    sandbox.Storage.setSession({ access_token: 'jwt-profile-test' }, { id: 'u-1', username: 'maya.s' });
    sandbox.AppAuth.profileStatus = 'ready';
  }
  sandbox.Router.appContainer = appEl;
  sandbox.Router._initialized = true;
  win.addEventListener('hashchange', () => sandbox.Router.navigate());

  return { sandbox, appEl, location, toasts };
}

function jsonResp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  };
}

const flush = () => new Promise((r) => setImmediate(r));

test('ProfilePage renders loading state then real backend profile without mock stats', async () => {
  let resolveFetch;
  const { sandbox, appEl } = bootProfileApp({
    fetchImpl: () =>
      new Promise((res) => {
        resolveFetch = () =>
          res(
            jsonResp(200, {
              id: 'u-1',
              username: 'maya.sharma',
              display_name: 'Maya Sharma',
              avatar_url: 'https://cdn.example.com/maya.png',
              bio: 'Practicing daily mindfulness.',
              tags: ['calm', 'gratitude'],
              created_at: '2026-12-24T12:00:00Z',
              updated_at: '2026-12-24T12:00:00Z',
            })
          );
      }),
  });

  sandbox.Router.navigate('/profile');
  assert.ok(appEl.textContent.includes('Loading your profile'));

  resolveFetch();
  await flush();

  assert.equal(appEl.findOne((el) => el.className === 'profile-name').textContent, 'Maya Sharma');
  assert.equal(appEl.findOne((el) => el.className === 'profile-username').textContent, '@maya.sharma');
  assert.equal(appEl.findOne((el) => el.className === 'profile-bio').textContent, 'Practicing daily mindfulness.');
  assert.equal(
    appEl.findOne((el) => el.tagName === 'IMG' && el.className.includes('avatar-lg')).getAttribute('src'),
    'https://cdn.example.com/maya.png'
  );
  // Fabricated stats removed
  assert.ok(!appEl.textContent.includes('342'));
  assert.ok(!appEl.textContent.includes('Followers'));
  assert.ok(appEl.textContent.includes('not yet available'));
});

test('ProfilePage rejects unsafe avatar_url and renders XSS payloads safely via textContent', async () => {
  const xss = '<img src=x onerror="alert(1)"><script>steal()</script>';
  const { sandbox, appEl } = bootProfileApp({
    fetchImpl: async () =>
      jsonResp(200, {
        id: 'u-1',
        username: 'safe_user',
        display_name: xss,
        avatar_url: 'javascript:alert(1)',
        bio: xss,
        tags: [xss],
        created_at: '2026-12-24T12:00:00Z',
      }),
  });

  sandbox.Router.navigate('/profile');
  await flush();

  const totalInnerHTML = appEl
    .findAll(() => true)
    .reduce((acc, el) => acc + el.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);
  assert.equal(appEl.findOne((el) => el.className === 'profile-name').textContent, xss);
  assert.equal(appEl.findOne((el) => el.className === 'profile-bio').textContent, xss);
  assert.equal(
    appEl.findOne((el) => el.tagName === 'IMG' && el.className.includes('avatar-lg')).getAttribute('src'),
    '../public/default.jpg'
  );
});

test('ProfilePage 404 redirects to /onboarding', async () => {
  const { sandbox, location } = bootProfileApp({
    fetchImpl: async () => jsonResp(404, { detail: 'Profile not found.' }),
  });

  sandbox.Router.navigate('/profile');
  await flush();

  assert.equal(sandbox.AppAuth.profileStatus, 'missing');
  assert.equal(location.hash, '#/onboarding');
});

test('ProfilePage 401 clears session and redirects to /login', async () => {
  const { sandbox, location } = bootProfileApp({
    fetchImpl: async () => jsonResp(401, { detail: 'Invalid or expired access token.' }),
  });

  sandbox.Router.navigate('/profile');
  await flush();

  assert.equal(sandbox.Storage.isLoggedIn(), false);
  assert.equal(location.hash, '#/login');
});

test('ProfilePage 503/network error shows Retry button and recovers on retry', async () => {
  let calls = 0;
  const { sandbox, appEl } = bootProfileApp({
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Network failure');
      return jsonResp(200, {
        id: 'u-1',
        username: 'recovered_u',
        display_name: 'Recovered User',
        avatar_url: null,
        bio: null,
        tags: [],
        created_at: '2026-12-24T12:00:00Z',
      });
    },
  });

  sandbox.Router.navigate('/profile');
  await flush();

  assert.ok(appEl.textContent.includes('Unable to Load Profile'));
  const retryBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry');
  assert.ok(retryBtn);

  retryBtn.onclick();
  await flush();

  assert.equal(calls, 2);
  assert.equal(appEl.findOne((el) => el.className === 'profile-name').textContent, 'Recovered User');
  assert.equal(appEl.findOne((el) => el.className === 'profile-bio').textContent, 'No bio yet.');
});
