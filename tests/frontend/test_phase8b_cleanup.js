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
  resources: loadSrc('js/pages/resources.js'),
  groups: loadSrc('js/pages/groups.js'),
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

function bootApp({ fetchImpl, loggedIn = true } = {}) {
  const { document, appEl, body } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/resources';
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
      '\nglobalThis.createElement = createElement; globalThis.Header = Header; globalThis.Card = Card; globalThis.Loader = Loader; globalThis.Avatar = Avatar; globalThis.Badge = Badge; globalThis.Tag = Tag; globalThis.Button = Button; globalThis.PrimaryButton = PrimaryButton; globalThis.SecondaryButton = SecondaryButton; globalThis.FormInput = FormInput;',
    sandbox
  );
  vm.runInContext(SCRIPTS.login, sandbox);
  vm.runInContext(SCRIPTS.signup, sandbox);
  vm.runInContext(SCRIPTS.profile, sandbox);
  vm.runInContext(SCRIPTS.resources, sandbox);
  vm.runInContext(SCRIPTS.groups, sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Router.register('/home', () => sandbox.createElement('div', 'home-marker', 'Home Screen'));

  if (loggedIn) {
    sandbox.Storage.setSession({ access_token: 'jwt-8b-test' }, { id: 'u-1', username: 'maya.s' });
    sandbox.AppAuth.profileStatus = 'ready';
  }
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

test('index.html has MindSpace title and no Chart.js CDN script', () => {
  const html = loadSrc('index.html');
  assert.ok(html.includes('<title>MindSpace — Mental Wellbeing Platform</title>'));
  assert.ok(!html.includes('chart.js'));
  assert.ok(!html.includes('Ambujs'));
});

test('Header Sign Out resets AppAuth state and clears Storage; logo navigates to #/home with MindSpace branding', () => {
  const { sandbox, appEl, location } = bootApp();
  sandbox.Router.navigate('/resources');

  const logoLink = appEl.findOne((el) => el.className === 'header__logo');
  assert.ok(logoLink);
  assert.equal(logoLink.getAttribute('href'), '#/home');
  assert.equal(logoLink.getAttribute('aria-label'), 'MindSpace Home');
  assert.ok(logoLink.textContent.includes('MindSpace'));
  assert.ok(!logoLink.textContent.toUpperCase().includes('EPIONE'));

  // Clicking logo navigates to /home
  logoLink.onclick({ preventDefault() {} });
  assert.equal(location.hash, '#/home');

  // Re-open /resources and click Sign Out
  sandbox.Router.navigate('/resources');
  assert.equal(sandbox.AppAuth.profileStatus, 'ready');
  const signOutBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Sign Out');
  assert.ok(signOutBtn);
  signOutBtn.onclick();

  assert.equal(sandbox.Storage.isLoggedIn(), false);
  assert.equal(sandbox.AppAuth.profileStatus, 'unknown');
  assert.equal(location.hash, '#/login');
});

test('ProfilePage suppresses delayed /v1/profile/me responses after navigation or logout', async () => {
  // 1. Navigation away while /v1/profile/me is pending
  let resolveProfile;
  const ctxNav = bootApp({
    fetchImpl: async () =>
      new Promise((res) => {
        resolveProfile = () =>
          res(
            jsonResp(200, {
              id: 'u-1',
              username: 'maya.s',
              display_name: 'Maya Stale',
              avatar_url: null,
              bio: 'Should not render',
              tags: [],
              created_at: '2026-12-01T00:00:00Z',
              updated_at: '2026-12-01T00:00:00Z',
            })
          );
      }),
  });

  ctxNav.sandbox.Router.navigate('/profile');
  ctxNav.sandbox.Router.navigate('/home');
  resolveProfile();
  await flush();

  assert.ok(ctxNav.appEl.textContent.includes('Home Screen'));
  assert.ok(!ctxNav.appEl.textContent.includes('Maya Stale'));

  // 2. Logout while /v1/profile/me is pending suppresses error toast too
  let rejectProfile;
  const ctxLogout = bootApp({
    fetchImpl: async () =>
      new Promise((_, rej) => {
        rejectProfile = () => rej(new TypeError('network down'));
      }),
  });
  ctxLogout.sandbox.Router.navigate('/profile');
  ctxLogout.toasts.length = 0;
  ctxLogout.sandbox.Storage.logout();
  rejectProfile();
  await flush();
  assert.equal(ctxLogout.toasts.length, 0);
});

test('ResourcesPage renders curated guides without fake counts or upload modals, and opens on-page reader', () => {
  const { sandbox, appEl, body } = bootApp();
  sandbox.Router.navigate('/resources');

  assert.ok(appEl.textContent.includes('Curated wellbeing reference guides'));
  assert.ok(appEl.textContent.includes('4-7-8 Calming Breath'));
  assert.ok(!appEl.textContent.includes('Files'));
  assert.equal(appEl.findOne((el) => el.className === 'resource-add-btn'), null);

  // Clicking a guide opens on-page reader without spawning a fake upload modal
  const firstGuide = appEl.findOne((el) => el.getAttribute('data-guide-id') === 'breathing-478');
  assert.ok(firstGuide);
  firstGuide.onclick();
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);
  assert.ok(appEl.textContent.includes('Inhale quietly through your nose for 4 seconds.'));

  // Back returns to curated library
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Back to Resources')).onclick();
  assert.ok(appEl.textContent.includes('5-4-3-2-1 Sensory Grounding'));
});

test('GroupsPage renders honest Coming Soon placeholder with zero fabricated groups or join actions', () => {
  const { sandbox, appEl, location } = bootApp();
  sandbox.Router.navigate('/groups');

  assert.ok(appEl.textContent.includes('Groups & Communities — Coming Soon'));
  assert.ok(!appEl.textContent.includes('Mindfulness Circle'));
  assert.ok(!appEl.textContent.includes('156 members'));
  assert.ok(!appEl.textContent.includes('Join Group'));

  // Action button routes to real Community Feed
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Go to Community Feed').onclick();
  assert.equal(location.hash, '#/home');
});

test('Login, Signup, and Onboarding pages use MindSpace branding with zero obsolete EPIONE text', () => {
  const { sandbox, appEl } = bootApp({ loggedIn: false });
  sandbox.Router.navigate('/login');
  assert.ok(appEl.textContent.includes('MindSpace'));
  assert.ok(!appEl.textContent.toUpperCase().includes('EPIONE'));

  sandbox.Router.navigate('/signup');
  assert.ok(appEl.textContent.includes('MindSpace'));
  assert.ok(!appEl.textContent.toUpperCase().includes('EPIONE'));
});
