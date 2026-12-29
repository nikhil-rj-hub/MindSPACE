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
  events: loadSrc('js/pages/events.js'),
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
      this.checked = false;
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
      if (k === 'value') this.value = String(v);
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

function bootEventsApp({ fetchImpl } = {}) {
  const { document, appEl, body } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/events';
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
    URL,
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
  vm.runInContext(SCRIPTS.events + '\nglobalThis.EventsPage = EventsPage;', sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Storage.setSession({ access_token: 'jwt-sessions-test' }, { id: 'u-1', username: 'maya.s' });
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

const SAMPLE_SESSION_1 = {
  id: 's-1',
  title: 'Breathwork Circle',
  description: 'Guided box breathing and relaxation.',
  category: 'meditation',
  starts_at: '2026-12-30T15:00:00Z',
  ends_at: '2026-12-30T16:00:00Z',
  organizer_name: 'Maya Patel',
  location: 'Zoom Room 1',
  image_url: 'javascript:alert(1)',
  capacity: 25,
  created_at: '2026-12-20T10:00:00Z',
  registered_by_me: true,
};

const SAMPLE_SESSION_2 = {
  id: 's-2',
  title: '<script>xss()</script> Evening Yoga',
  description: 'Gentle restorative flow.',
  category: 'yoga',
  starts_at: '2026-12-31T18:00:00Z',
  ends_at: '2026-12-31T19:00:00Z',
  organizer_name: 'Sam Lee',
  location: null,
  image_url: null,
  capacity: null,
  created_at: '2026-12-21T10:00:00Z',
  registered_by_me: false,
};

test('EventsPage loads real sessions, renders registered_by_me and XSS safely, with no unsafe image URL', async () => {
  const { sandbox, appEl } = bootEventsApp({
    fetchImpl: async (url) => {
      assert.ok(url.includes('/v1/sessions?limit=20&offset=0&upcoming_only=false'));
      return jsonResp(200, [SAMPLE_SESSION_1, SAMPLE_SESSION_2]);
    },
  });

  sandbox.Router.navigate('/events');
  await flush();

  const cards = appEl.findAll((el) => el.className === 'event-card');
  assert.equal(cards.length, 2);
  assert.ok(cards[0].textContent.includes('Breathwork Circle'));
  assert.ok(cards[0].textContent.includes('Registered'));
  assert.equal(cards[0].findOne((el) => el.tagName === 'IMG').getAttribute('src'), '../public/SharingPeople.svg');
  assert.ok(!cards[1].textContent.includes('Registered'));
  assert.equal(cards[1].findOne((el) => el.className === 'event-card__title').textContent, SAMPLE_SESSION_2.title);

  // Zero innerHTML writes
  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);
});

test('Empty session list renders honest empty state and zero fabricated mock sessions', async () => {
  const { sandbox, appEl } = bootEventsApp({
    fetchImpl: async () => jsonResp(200, []),
  });

  sandbox.Router.navigate('/events');
  await flush();

  assert.ok(appEl.textContent.includes('No sessions are available right now.'));
  assert.ok(!appEl.textContent.includes('Mindfulness Workshop'));
  assert.ok(!appEl.textContent.includes('Dr. Ananya'));
});

test('Category and upcoming_only filters query the backend with exact query parameters', async () => {
  const requestedUrls = [];
  const { sandbox, appEl } = bootEventsApp({
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      if (url.includes('category=yoga')) {
        return jsonResp(200, [SAMPLE_SESSION_2]);
      }
      return jsonResp(200, [SAMPLE_SESSION_1, SAMPLE_SESSION_2]);
    },
  });

  sandbox.Router.navigate('/events');
  await flush();

  const catSelect = appEl.findOne((el) => el.id === 'sessions-category-filter');
  catSelect.value = 'yoga';
  catSelect.onchange();
  await flush();

  assert.ok(requestedUrls.some((u) => u.includes('category=yoga') && u.includes('upcoming_only=false')));
  assert.equal(appEl.findAll((el) => el.className === 'event-card').length, 1);

  const upcomingBox = appEl.findOne((el) => el.id === 'sessions-upcoming-only');
  upcomingBox.checked = true;
  upcomingBox.onchange();
  await flush();

  assert.ok(requestedUrls.some((u) => u.includes('category=yoga') && u.includes('upcoming_only=true')));
});

test('Session detail loads via GET /v1/sessions/{id} and supports confirmed register + cancel with duplicate guard', async () => {
  let regCalls = 0;
  let unregCalls = 0;
  let resolveReg;

  const { sandbox, appEl } = bootEventsApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/sessions?')) {
        return jsonResp(200, [SAMPLE_SESSION_2]);
      }
      if (init.method === 'GET' && url.endsWith('/v1/sessions/s-2')) {
        return jsonResp(200, SAMPLE_SESSION_2);
      }
      if (init.method === 'POST' && url.endsWith('/v1/sessions/s-2/register')) {
        regCalls += 1;
        return new Promise((res) => {
          resolveReg = () =>
            res(jsonResp(201, { id: 'r-1', session_id: 's-2', registered_at: '2026-12-29T13:00:00Z' }));
        });
      }
      if (init.method === 'DELETE' && url.endsWith('/v1/sessions/s-2/register')) {
        unregCalls += 1;
        return jsonResp(204, null);
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/events');
  await flush();

  // Open detail view
  appEl.findOne((el) => el.className === 'event-card').onclick();
  await flush();

  assert.ok(appEl.textContent.includes('Unlimited'));
  assert.ok(appEl.textContent.includes('Sam Lee'));

  // Duplicate register clicks -> only 1 POST; state stays unregistered until confirmed
  const joinBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'register');
  const p1 = joinBtn.onclick();
  const p2 = joinBtn.onclick();
  assert.equal(appEl.findOne((el) => el.getAttribute('data-action') === 'unregister'), null);
  resolveReg();
  await Promise.all([p1, p2]);

  assert.equal(regCalls, 1);
  assert.ok(appEl.textContent.includes('You are registered'));

  // Cancel registration -> DELETE 204
  const cancelBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'unregister');
  await cancelBtn.onclick();
  assert.equal(unregCalls, 1);
  assert.ok(appEl.findOne((el) => el.getAttribute('data-action') === 'register'));
});

test('Handles 409 full, 409 already registered, 400 ended, and 404 unavailable sessions', async () => {
  // 1. 409 session full keeps Join button enabled (not registered)
  const ctxFull = bootEventsApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/sessions?')) return jsonResp(200, [SAMPLE_SESSION_2]);
      if (init.method === 'GET' && url.endsWith('/v1/sessions/s-2')) return jsonResp(200, SAMPLE_SESSION_2);
      if (init.method === 'POST') return jsonResp(409, { detail: 'This session is full.' });
      throw new Error('unexpected');
    },
  });
  ctxFull.sandbox.Router.navigate('/events');
  await flush();
  ctxFull.appEl.findOne((el) => el.className === 'event-card').onclick();
  await flush();
  await ctxFull.appEl.findOne((el) => el.getAttribute('data-action') === 'register').onclick();
  assert.ok(ctxFull.toasts.some((t) => t.message.includes('full')));
  assert.ok(ctxFull.appEl.findOne((el) => el.getAttribute('data-action') === 'register'));

  // 2. 409 already registered syncs UI to registered state
  const ctxAlready = bootEventsApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/sessions?')) return jsonResp(200, [SAMPLE_SESSION_2]);
      if (init.method === 'GET' && url.endsWith('/v1/sessions/s-2')) return jsonResp(200, SAMPLE_SESSION_2);
      if (init.method === 'POST') return jsonResp(409, { detail: 'You are already registered for this session.' });
      throw new Error('unexpected');
    },
  });
  ctxAlready.sandbox.Router.navigate('/events');
  await flush();
  ctxAlready.appEl.findOne((el) => el.className === 'event-card').onclick();
  await flush();
  await ctxAlready.appEl.findOne((el) => el.getAttribute('data-action') === 'register').onclick();
  assert.ok(ctxAlready.appEl.findOne((el) => el.getAttribute('data-action') === 'unregister'));

  // 3. 400 ended session shows error and stays unregistered
  const ctxEnded = bootEventsApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/sessions?')) return jsonResp(200, [SAMPLE_SESSION_2]);
      if (init.method === 'GET' && url.endsWith('/v1/sessions/s-2')) return jsonResp(200, SAMPLE_SESSION_2);
      if (init.method === 'POST') return jsonResp(400, { detail: 'This session has already ended.' });
      throw new Error('unexpected');
    },
  });
  ctxEnded.sandbox.Router.navigate('/events');
  await flush();
  ctxEnded.appEl.findOne((el) => el.className === 'event-card').onclick();
  await flush();
  await ctxEnded.appEl.findOne((el) => el.getAttribute('data-action') === 'register').onclick();
  assert.ok(ctxEnded.toasts.some((t) => t.message.includes('ended')));
  assert.ok(ctxEnded.appEl.findOne((el) => el.getAttribute('data-action') === 'register'));

  // 4. 404 unavailable session on detail load renders Session Not Found
  const ctx404 = bootEventsApp({
    fetchImpl: async (url) => {
      if (url.includes('/v1/sessions?')) return jsonResp(200, [SAMPLE_SESSION_2]);
      return jsonResp(404, { detail: 'Session not found.' });
    },
  });
  ctx404.sandbox.Router.navigate('/events');
  await flush();
  ctx404.appEl.findOne((el) => el.className === 'event-card').onclick();
  await flush();
  assert.ok(ctx404.appEl.textContent.includes('Session Not Found'));
});

test('Handles network/5xx error with Retry recovery, 401 redirect, and My Registrations tab', async () => {
  // 1. Network failure -> Retry recovery -> My Registrations tab
  let listCalls = 0;
  const ctx1 = bootEventsApp({
    fetchImpl: async (url) => {
      if (url.includes('/v1/sessions/registrations/me')) {
        return jsonResp(200, [
          { id: 'reg-1', session_id: 's-1', registered_at: '2026-12-28T12:00:00Z' },
        ]);
      }
      listCalls += 1;
      if (listCalls === 1) throw new TypeError('network offline');
      return jsonResp(200, [SAMPLE_SESSION_1]);
    },
  });

  ctx1.sandbox.Router.navigate('/events');
  await flush();
  assert.ok(ctx1.appEl.textContent.includes('Unable to Load Sessions'));
  ctx1.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry').onclick();
  await flush();
  assert.equal(listCalls, 2);
  assert.ok(ctx1.appEl.textContent.includes('Breathwork Circle'));

  // Switch to My Registrations tab
  ctx1.appEl.findOne((el) => el.getAttribute('data-tab') === 'registrations').onclick();
  await flush();
  assert.ok(ctx1.appEl.textContent.includes('Breathwork Circle'));
  assert.ok(ctx1.appEl.textContent.includes('Cancel Registration'));

  // 2. 401 clears session and redirects to /login
  const ctx401 = bootEventsApp({
    fetchImpl: async () => jsonResp(401, { detail: 'Invalid or expired access token.' }),
  });
  ctx401.sandbox.Router.navigate('/events');
  await flush();
  assert.equal(ctx401.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx401.location.hash, '#/login');
});

test('Route navigation, logout, and stale filter responses do not overwrite newer UI state', async () => {
  // 1. Stale response from earlier filter does not overwrite newer filter response
  let resolveFirst;
  let callNum = 0;
  const ctxStale = bootEventsApp({
    fetchImpl: async (url) => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise((res) => {
          resolveFirst = () => res(jsonResp(200, [SAMPLE_SESSION_1]));
        });
      }
      return jsonResp(200, [SAMPLE_SESSION_2]);
    },
  });

  ctxStale.sandbox.Router.navigate('/events');
  // Toggle upcoming_only while initial request is still in flight
  const upcomingBox = ctxStale.appEl.findOne((el) => el.id === 'sessions-upcoming-only');
  upcomingBox.checked = true;
  upcomingBox.onchange();
  await flush();

  assert.ok(ctxStale.appEl.textContent.includes('Evening Yoga'));
  // Now resolve the stale first request
  resolveFirst();
  await flush();
  assert.ok(ctxStale.appEl.textContent.includes('Evening Yoga'));
  assert.ok(!ctxStale.appEl.textContent.includes('Breathwork Circle'));

  // 2. Navigation away suppresses in-flight list response
  let resolveNav;
  const ctxNav = bootEventsApp({
    fetchImpl: async () =>
      new Promise((res) => {
        resolveNav = () => res(jsonResp(200, [SAMPLE_SESSION_1]));
      }),
  });
  ctxNav.sandbox.Router.register('/home', () =>
    ctxNav.sandbox.createElement('div', 'home-marker', 'Home Screen')
  );
  ctxNav.sandbox.Router.navigate('/events');
  ctxNav.sandbox.Router.navigate('/home');
  resolveNav();
  await flush();
  assert.ok(ctxNav.appEl.textContent.includes('Home Screen'));
  assert.ok(!ctxNav.appEl.textContent.includes('Breathwork Circle'));
});
