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
  app: loadSrc('js/app.js'),
};

function createFakeDOM() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromClassName(cn) {
      this._set = new Set(String(cn || '').split(/\s+/).filter(Boolean));
    }
    add(...cls) { cls.forEach((c) => this._set.add(c)); }
    remove(...cls) { cls.forEach((c) => this._set.delete(c)); }
    toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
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
      this.id = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.type = '';
      this._textContent = '';
      this._innerHTML = '';
      this.innerHTMLAssignments = 0;
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v); this.classList._syncFromClassName(v); }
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
    appendChild(child) { this.children.push(child); return child; }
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

  const document = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: (sel) => (sel === '#app' ? appEl : null),
    addEventListener: () => {},
  };

  return { document, appEl };
}

function createFakeLocalStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    _raw: store,
  };
}

function bootApp({ initialHash = '#/login', fetchImpl } = {}) {
  const { document, appEl } = createFakeDOM();
  const localStorage = createFakeLocalStorage();
  const hashListeners = [];
  const toasts = [];

  let currentHash = initialHash;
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
    addEventListener: (ev, fn) => {
      if (ev === 'hashchange') hashListeners.push(fn);
    },
    dispatchEvent: (ev) => {
      if (ev && ev.type === 'showToast') toasts.push(ev.detail);
    },
  };

  class FakeCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    }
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
      '\nglobalThis.createElement = createElement; globalThis.FormInput = FormInput; globalThis.Loader = Loader; globalThis.Header = Header;',
    sandbox
  );
  vm.runInContext(SCRIPTS.login, sandbox);
  vm.runInContext(SCRIPTS.signup, sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  // Register lightweight protected stub pages for route assertions
  sandbox.Router.register('/home', () => sandbox.createElement('div', 'home-stub', 'Home'));
  sandbox.Router.register('/', () => sandbox.createElement('div', 'home-stub', 'Home'));
  sandbox.Router.register('/journal', () => sandbox.createElement('div', 'journal-stub', 'Journal'));

  return { sandbox, appEl, localStorage, location, toasts };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  };
}

test('Signup with email confirmation required shows notice and does not store fake session', async () => {
  const calls = [];
  const { sandbox, appEl, localStorage, location } = bootApp({
    initialHash: '#/signup',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(201, {
        user: { id: 'u-1', email: 'maya@example.com', display_name: 'Maya', email_confirmed: false },
        session: null,
        email_confirmation_required: true,
        message: 'Signup successful. Please check your email to confirm your account.',
      });
    },
  });

  await sandbox.AppAuth.bootstrap();
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'display-name').value = 'Maya';
  appEl.findOne((el) => el.id === 'email').value = 'Maya@Example.com';
  appEl.findOne((el) => el.id === 'signup-password').value = 'StrongPass123!';
  appEl.findOne((el) => el.id === 'confirm-password').value = 'StrongPass123!';
  appEl.findOne((el) => el.id === 'terms').checked = true;

  await form.onsubmit({ preventDefault() {} });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8000/v1/auth/signup');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    email: 'maya@example.com',
    password: 'StrongPass123!',
    display_name: 'Maya',
  });
  assert.equal(sandbox.Storage.isLoggedIn(), false);
  assert.equal(location.hash, '#/signup');
  assert.equal(appEl.findOne((el) => el.id === 'signup-password').value, '');
  assert.ok(appEl.textContent.includes('check your email'));
  assert.ok(!JSON.stringify([...localStorage._raw.entries()]).includes('StrongPass123!'));
});

test('Signup enforces password >= 8 chars and handles API 409 conflict', async () => {
  const calls = [];
  const { sandbox, appEl } = bootApp({
    initialHash: '#/signup',
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse(409, { detail: 'An account with this email already exists.' });
    },
  });

  await sandbox.AppAuth.bootstrap();
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'display-name').value = 'Maya';
  appEl.findOne((el) => el.id === 'email').value = 'maya@example.com';
  appEl.findOne((el) => el.id === 'signup-password').value = 'short77';
  appEl.findOne((el) => el.id === 'confirm-password').value = 'short77';
  appEl.findOne((el) => el.id === 'terms').checked = true;

  await form.onsubmit({ preventDefault() {} });
  assert.equal(calls.length, 0);

  appEl.findOne((el) => el.id === 'signup-password').value = 'StrongPass123!';
  appEl.findOne((el) => el.id === 'confirm-password').value = 'StrongPass123!';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.ok(appEl.textContent.includes('already exists'));
});

test('Login succeeds, verifies /v1/auth/me, finds profile, persists no password, routes to /home', async () => {
  const { sandbox, appEl, localStorage, location } = bootApp({
    initialHash: '#/login',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/auth/login')) {
        return jsonResponse(200, {
          user: { id: 'u-1', email: 'maya@example.com', display_name: 'Maya', email_confirmed: true },
          session: { access_token: 'jwt-valid', token_type: 'bearer', expires_in: 3600 },
        });
      }
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, {
          id: 'u-1',
          email: 'maya@example.com',
          display_name: 'Maya',
          email_confirmed: true,
        });
      }
      if (url.endsWith('/v1/profile/me')) {
        return jsonResponse(200, {
          id: 'u-1',
          username: 'maya.s',
          display_name: 'Maya Sharma',
          avatar_url: null,
          bio: '<img src=x onerror=alert(1)>',
          tags: ['calm'],
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  await sandbox.AppAuth.bootstrap();
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'email').value = 'maya@example.com';
  appEl.findOne((el) => el.id === 'password').value = 'SecretPass123!';

  await form.onsubmit({ preventDefault() {} });

  assert.equal(location.hash, '#/home');
  assert.equal(sandbox.Storage.getAccessToken(), 'jwt-valid');
  assert.equal(sandbox.Storage.getUser().username, 'maya.s');
  assert.equal(sandbox.Storage.getUser().name, 'Maya Sharma');
  assert.ok(!JSON.stringify([...localStorage._raw.entries()]).includes('SecretPass123!'));

  // XSS-safe rendering check on backend-supplied bio
  const bioEl = sandbox.createElement('div', 'profile-bio', sandbox.Storage.getUser().bio);
  assert.equal(bioEl.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(bioEl.innerHTMLAssignments, 0);
});

test('Login invalid credentials and network failure do not persist session', async () => {
  let mode = '401';
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/login',
    fetchImpl: async () => {
      if (mode === '401') return jsonResponse(401, { detail: 'Invalid email or password.' });
      throw new TypeError('network down');
    },
  });

  await sandbox.AppAuth.bootstrap();
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'email').value = 'maya@example.com';
  appEl.findOne((el) => el.id === 'password').value = 'wrong';

  await form.onsubmit({ preventDefault() {} });
  assert.equal(sandbox.Storage.isLoggedIn(), false);
  assert.equal(location.hash, '#/login');
  assert.ok(appEl.textContent.includes('Invalid email or password.'));

  mode = 'net';
  await form.onsubmit({ preventDefault() {} });
  assert.ok(appEl.textContent.includes('Unable to reach the server'));
});

test('Profile 404 routes to /onboarding, handles 409 retry and duplicate submit guard, then routes to /home', async () => {
  let profileAttempts = 0;
  let resolvePost;
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/login',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/v1/auth/login')) {
        return jsonResponse(200, {
          user: { id: 'u-2', email: 'new@example.com', display_name: 'New User', email_confirmed: true },
          session: { access_token: 'jwt-new', token_type: 'bearer' },
        });
      }
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-2', email: 'new@example.com', display_name: 'New User', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        return jsonResponse(404, { detail: 'Profile not found.' });
      }
      if (url.endsWith('/v1/profile') && init.method === 'POST') {
        profileAttempts += 1;
        if (profileAttempts === 1) {
          return jsonResponse(409, { detail: 'Username is already taken.' });
        }
        return new Promise((res) => {
          resolvePost = () =>
            res(
              jsonResponse(201, {
                id: 'u-2',
                username: 'new_user_2',
                display_name: 'New User',
                avatar_url: null,
                bio: null,
                tags: [],
              })
            );
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  await sandbox.AppAuth.bootstrap();
  appEl.findOne((el) => el.id === 'email').value = 'new@example.com';
  appEl.findOne((el) => el.id === 'password').value = 'StrongPass123!';
  await appEl.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  assert.equal(location.hash, '#/onboarding');
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  assert.equal(appEl.findOne((el) => el.id === 'onboarding-display-name').value, 'New User');

  // Attempt 1: 409 username taken
  appEl.findOne((el) => el.id === 'onboarding-username').value = 'taken_name';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(location.hash, '#/onboarding');
  assert.ok(appEl.textContent.includes('Username is already taken.'));

  // Attempt 2: retry + duplicate submission while in-flight
  appEl.findOne((el) => el.id === 'onboarding-username').value = 'new_user_2';
  const p1 = form.onsubmit({ preventDefault() {} });
  const p2 = form.onsubmit({ preventDefault() {} }); // should be ignored while in-flight
  await new Promise((r) => setImmediate(r));
  resolvePost();
  await Promise.all([p1, p2]);

  assert.equal(profileAttempts, 2); // second concurrent submit did NOT fire a 3rd request
  assert.equal(location.hash, '#/home');
  assert.equal(sandbox.Storage.getUser().username, 'new_user_2');
});

test('Startup with no token blocks protected route and redirects to /login', async () => {
  const { sandbox, location } = bootApp({ initialHash: '#/journal' });
  await sandbox.AppAuth.bootstrap();
  assert.equal(location.hash, '#/login');

  // Direct hash navigation to protected route while logged out is blocked
  location.hash = '#/home';
  assert.equal(location.hash, '#/login');
});

test('Startup with valid token preserves requested protected route', async () => {
  const { sandbox, location } = bootApp({
    initialHash: '#/journal',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-1', email: 'a@b.com', display_name: 'A', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        return jsonResponse(200, { id: 'u-1', username: 'user_a', display_name: 'A', avatar_url: null, bio: null, tags: [] });
      }
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-ok' });
  await sandbox.AppAuth.bootstrap();
  assert.equal(location.hash, '#/journal');
});

test('Startup with invalid token triggers 401 cleanup and redirects to /login', async () => {
  const { sandbox, location } = bootApp({
    initialHash: '#/journal',
    fetchImpl: async () => jsonResponse(401, { detail: 'Invalid or expired access token.' }),
  });

  sandbox.Storage.setSession({ access_token: 'jwt-expired' }, { id: 'u-1' });
  await sandbox.AppAuth.bootstrap();
  assert.equal(sandbox.Storage.isLoggedIn(), false);
  assert.equal(location.hash, '#/login');
});

// ---------------------------------------------------------------------------
// Task 8.3B Reliability Regression Tests
// ---------------------------------------------------------------------------

test('Startup with stored token and /auth/me 503 preserves session, shows retry, does not render protected route', async () => {
  let attempts = 0;
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/journal',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/auth/me')) {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse(503, { detail: 'Authentication service is currently unavailable.' });
        }
        return jsonResponse(200, { id: 'u-1', email: 'a@b.com', display_name: 'A', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        return jsonResponse(200, { id: 'u-1', username: 'user_a', display_name: 'A', avatar_url: null, bio: null, tags: [] });
      }
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-valid' });
  const r1 = await sandbox.AppAuth.bootstrap();

  assert.equal(r1.status, 'error');
  assert.equal(sandbox.Storage.isLoggedIn(), true);
  assert.equal(appEl.findOne((el) => el.className === 'journal-stub'), null);
  assert.ok(appEl.textContent.includes('Unable to Verify Session'));

  // Clicking Retry succeeds and restores requested protected route
  const retryBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry');
  assert.ok(retryBtn);
  await retryBtn.onclick();

  assert.equal(attempts, 2);
  assert.equal(location.hash, '#/journal');
  assert.ok(appEl.findOne((el) => el.className === 'journal-stub'));
});

test('Startup with /auth/me network failure preserves session and does not render protected route', async () => {
  const { sandbox, appEl } = bootApp({
    initialHash: '#/home',
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-valid' });
  const result = await sandbox.AppAuth.bootstrap();

  assert.equal(result.status, 'error');
  assert.equal(sandbox.Storage.isLoggedIn(), true);
  assert.equal(appEl.findOne((el) => el.className === 'home-stub'), null);
  assert.ok(appEl.textContent.includes('Unable to Verify Session'));
});

test('Profile lookup 503 preserves session, shows retry, and does NOT navigate to onboarding', async () => {
  let profileCalls = 0;
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/home',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-1', email: 'a@b.com', display_name: 'A', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        profileCalls += 1;
        if (profileCalls === 1) {
          return jsonResponse(503, { detail: 'Profile service is currently unavailable.' });
        }
        return jsonResponse(200, { id: 'u-1', username: 'user_a', display_name: 'A', avatar_url: null, bio: null, tags: [] });
      }
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-valid' });
  const r1 = await sandbox.AppAuth.bootstrap();

  assert.equal(r1.status, 'error');
  assert.equal(sandbox.Storage.isLoggedIn(), true);
  assert.notEqual(location.hash, '#/onboarding');
  assert.ok(appEl.textContent.includes('Unable to Load Profile'));

  // Retry rechecks profile without creating one and navigates to /home
  const retryBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry');
  await retryBtn.onclick();
  assert.equal(profileCalls, 2);
  assert.equal(location.hash, '#/home');
});

test('Profile lookup network failure preserves session and does NOT navigate to onboarding', async () => {
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/home',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-1', email: 'a@b.com', display_name: 'A', email_confirmed: true });
      }
      throw new TypeError('Network failure');
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-valid' });
  const result = await sandbox.AppAuth.bootstrap();

  assert.equal(result.status, 'error');
  assert.equal(sandbox.Storage.isLoggedIn(), true);
  assert.notEqual(location.hash, '#/onboarding');
  assert.ok(appEl.textContent.includes('Unable to Load Profile'));
});

test('Onboarding 409 username-already-exists variant stays error; exact profile-already-exists recovers', async () => {
  let postMode = 'username_conflict';
  let getProfileCalls = 0;

  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/home',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-3', email: 'c@d.com', display_name: 'C', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        getProfileCalls += 1;
        if (getProfileCalls === 1) {
          return jsonResponse(404, { detail: 'Profile not found.' });
        }
        return jsonResponse(200, { id: 'u-3', username: 'existing_c', display_name: 'C', avatar_url: null, bio: null, tags: [] });
      }
      if (url.endsWith('/v1/profile') && init.method === 'POST') {
        if (postMode === 'username_conflict') {
          return jsonResponse(409, { detail: 'Username already exists.' });
        }
        return jsonResponse(409, { detail: 'Profile already exists for this user.' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-c' });
  await sandbox.AppAuth.bootstrap();
  assert.equal(location.hash, '#/onboarding');

  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'onboarding-username').value = 'taken_user';
  appEl.findOne((el) => el.id === 'onboarding-display-name').value = 'C';

  // Even a hypothetical "Username already exists." 409 must NOT trigger duplicate-profile recovery
  await form.onsubmit({ preventDefault() {} });
  assert.equal(location.hash, '#/onboarding');
  assert.equal(getProfileCalls, 1);

  // Actual backend "Profile already exists for this user." triggers recovery
  postMode = 'profile_exists';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(getProfileCalls, 2);
  assert.equal(location.hash, '#/home');
  assert.equal(sandbox.Storage.getUser().username, 'existing_c');
});

test('Incomplete onboarding cannot be bypassed via protected hash; completing onboarding restores navigation', async () => {
  const { sandbox, appEl, location } = bootApp({
    initialHash: '#/home',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/v1/auth/me')) {
        return jsonResponse(200, { id: 'u-4', email: 'd@e.com', display_name: 'D', email_confirmed: true });
      }
      if (url.endsWith('/v1/profile/me')) {
        return jsonResponse(404, { detail: 'Profile not found.' });
      }
      if (url.endsWith('/v1/profile') && init.method === 'POST') {
        return jsonResponse(201, { id: 'u-4', username: 'user_d', display_name: 'D', avatar_url: null, bio: null, tags: [] });
      }
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Storage.setSession({ access_token: 'jwt-d' });
  await sandbox.AppAuth.bootstrap();
  assert.equal(location.hash, '#/onboarding');

  // Attempt to bypass onboarding by manually changing hash to protected routes
  location.hash = '#/home';
  assert.equal(location.hash, '#/onboarding');
  location.hash = '#/journal';
  assert.equal(location.hash, '#/onboarding');

  // Complete onboarding -> protected navigation works normally
  const form = appEl.findOne((el) => el.tagName === 'FORM');
  appEl.findOne((el) => el.id === 'onboarding-username').value = 'user_d';
  appEl.findOne((el) => el.id === 'onboarding-display-name').value = 'D';
  await form.onsubmit({ preventDefault() {} });

  assert.equal(location.hash, '#/home');
  location.hash = '#/journal';
  assert.equal(location.hash, '#/journal');
});
