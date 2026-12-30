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

function bootMoodAIApp({ fetchImpl } = {}) {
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

  sandbox.Storage.setSession({ access_token: 'jwt-mood-ai-test' }, { id: 'u-1', username: 'maya.s' });
  sandbox.AppAuth.profileStatus = 'ready';
  sandbox.Router.appContainer = appEl;
  sandbox.Router._initialized = true;
  win.addEventListener('hashchange', () => sandbox.Router.navigate());

  return { sandbox, appEl, body, location, toasts, store };
}

function jsonResp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  };
}

const flush = () => new Promise((r) => setImmediate(r));

const DISCLAIMER =
  'MindSpace provides general wellbeing reflections, not medical advice, clinical diagnosis, or treatment.';

test('Default mood insights has unchecked checkboxes, sends limit=30 + false/false, renders local fallback, and never persists consent', async () => {
  const sentBodies = [];
  const { sandbox, appEl, store } = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/moods')) {
        return jsonResp(200, []);
      }
      if (init.method === 'POST' && url.endsWith('/v1/ai/mood-insights')) {
        sentBodies.push(JSON.parse(init.body));
        return jsonResp(200, {
          summary: 'You have not logged any mood check-ins yet.',
          observations: ['No mood history is available right now.'],
          reflection_prompts: ['How are you feeling in this moment?'],
          wellbeing_suggestions: ['Log a quick check-in whenever helpful.'],
          source: 'fallback',
          fallback_reason: 'consent_not_given',
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  const limitSelect = appEl.findOne((el) => el.id === 'mood-insights-limit');
  const notesBox = appEl.findOne((el) => el.id === 'mood-insights-include-notes');
  const extBox = appEl.findOne((el) => el.id === 'mood-insights-allow-external');
  assert.equal(limitSelect.value, '30');
  assert.equal(notesBox.checked, false);
  assert.equal(extBox.checked, false);

  await appEl.findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights').onclick();

  assert.deepEqual(sentBodies, [
    { limit: 30, include_notes: false, allow_external_ai: false },
  ]);
  assert.ok(appEl.textContent.includes('Local Reflection'));
  assert.ok(appEl.textContent.includes('external AI consent not enabled'));
  assert.ok(appEl.textContent.includes('You have not logged any mood check-ins yet.'));
  assert.ok(appEl.textContent.includes(DISCLAIMER));

  // Verify consent is never persisted in localStorage
  for (const key of store.keys()) {
    assert.ok(!key.toLowerCase().includes('consent'));
    assert.ok(!key.toLowerCase().includes('notes'));
  }
});

test('Independent notes and external AI checkboxes + limit selector work without cross-enabling Gemini', async () => {
  const sentBodies = [];
  const { sandbox, appEl } = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          { id: 'm-1', mood: 'calm', intensity: 7, notes: 'Walked outside', recorded_at: '2026-12-28T10:00:00Z' },
        ]);
      }
      const parsed = JSON.parse(init.body);
      sentBodies.push(parsed);
      if (parsed.allow_external_ai) {
        return jsonResp(200, {
          summary: 'Gemini observed calm consistency.',
          observations: ['Calm appeared steadily.'],
          reflection_prompts: ['What helped you stay steady?'],
          wellbeing_suggestions: ['Keep taking brief resets.'],
          source: 'gemini',
          fallback_reason: null,
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      return jsonResp(200, {
        summary: 'Local reflection with notes screened locally.',
        observations: ['1 recent check-in.'],
        reflection_prompts: ['What stood out?'],
        wellbeing_suggestions: ['Take a breath.'],
        source: 'fallback',
        fallback_reason: 'consent_not_given',
        safety_triggered: false,
        disclaimer: DISCLAIMER,
      });
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  const limitSelect = appEl.findOne((el) => el.id === 'mood-insights-limit');
  const notesBox = appEl.findOne((el) => el.id === 'mood-insights-include-notes');
  const extBox = appEl.findOne((el) => el.id === 'mood-insights-allow-external');
  const genBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights');

  // 1. Enabling notes alone MUST NOT enable allow_external_ai
  limitSelect.value = '10';
  notesBox.checked = true;
  assert.equal(extBox.checked, false);
  await genBtn.onclick();
  assert.deepEqual(sentBodies[0], { limit: 10, include_notes: true, allow_external_ai: false });
  assert.ok(appEl.textContent.includes('Local Reflection'));

  // 2. Enabling external AI sends allow_external_ai=true and renders Gemini badge
  limitSelect.value = '50';
  extBox.checked = true;
  await genBtn.onclick();
  assert.deepEqual(sentBodies[1], { limit: 50, include_notes: true, allow_external_ai: true });
  assert.ok(appEl.textContent.includes('Gemini AI Reflection'));
  assert.ok(appEl.textContent.includes('Gemini observed calm consistency.'));
});

test('Provider failure fallback, safety interception, and XSS-safe rendering across all fields', async () => {
  const xss = '<img src=x onerror="alert(1)"><script>steal()</script>';
  let mode = 'fallback';
  const { sandbox, appEl } = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          { id: 'm-1', mood: 'calm', intensity: 6, notes: null, recorded_at: '2026-12-28T10:00:00Z' },
        ]);
      }
      if (mode === 'fallback') {
        return jsonResp(200, {
          summary: xss,
          observations: [xss],
          reflection_prompts: [xss],
          wellbeing_suggestions: [xss],
          source: 'fallback',
          fallback_reason: 'provider_rate_limited',
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      return jsonResp(200, {
        summary: 'Supportive guidance directing to local emergency services.',
        observations: ['External AI generation was skipped.'],
        reflection_prompts: ['Who can support you right now?'],
        wellbeing_suggestions: ['Contact local emergency services if in immediate danger.'],
        source: 'safety',
        fallback_reason: 'safety_intercept',
        safety_triggered: true,
        disclaimer: DISCLAIMER,
      });
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  const genBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights');
  await genBtn.onclick();
  assert.ok(appEl.textContent.includes('External AI rate limit reached'));
  assert.equal(appEl.findOne((el) => el.className.includes('mood-insights-summary')).textContent, xss);
  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);

  mode = 'safety';
  await genBtn.onclick();
  assert.ok(appEl.textContent.includes('Support & Safety Guidance'));
  assert.ok(appEl.textContent.includes('local emergency services'));
});

test('Prevents duplicate requests and handles 401, 422, 429, 5xx, network, and malformed responses without altering mood history', async () => {
  let postCount = 0;
  let resolveSlow;
  let nextResp = 'slow';

  const { sandbox, appEl } = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          { id: 'm-1', mood: 'happy', intensity: 8, notes: 'Kept intact', recorded_at: '2026-12-28T10:00:00Z' },
        ]);
      }
      postCount += 1;
      if (nextResp === 'slow') {
        return new Promise((res) => {
          resolveSlow = () =>
            res(
              jsonResp(200, {
                summary: 'Done.',
                observations: [],
                reflection_prompts: ['Prompt?'],
                wellbeing_suggestions: [],
                source: 'fallback',
                fallback_reason: 'consent_not_given',
                safety_triggered: false,
                disclaimer: DISCLAIMER,
              })
            );
        });
      }
      if (nextResp === 'network') throw new TypeError('offline');
      return nextResp;
    },
  });

  sandbox.Router.navigate('/moods');
  await flush();

  const genBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights');

  // 1. Duplicate request guard
  const p1 = genBtn.onclick();
  const p2 = genBtn.onclick();
  await flush();
  resolveSlow();
  await Promise.all([p1, p2]);
  assert.equal(postCount, 1);

  // 2. 429, 422, 503, network, malformed -> safe error, retryable, mood history untouched
  for (const scenario of [
    jsonResp(429, { detail: 'Too many AI reflection requests.' }),
    jsonResp(422, { detail: [{ msg: 'Invalid limit' }] }),
    jsonResp(503, { detail: 'Service unavailable' }),
    'network',
    jsonResp(200, { invalid: true }),
  ]) {
    nextResp = scenario;
    await genBtn.onclick();
    assert.equal(genBtn.disabled, false);
    assert.ok(appEl.textContent.includes('Kept intact'));
  }

  // 3. 401 clears session and redirects to /login
  const ctx401 = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      return jsonResp(401, { detail: 'Invalid or expired access token.' });
    },
  });
  ctx401.sandbox.Router.navigate('/moods');
  await flush();
  await ctx401.appEl
    .findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights')
    .onclick();
  assert.equal(ctx401.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx401.location.hash, '#/login');
});

test('Route navigation and logout during pending mood insights suppress stale UI updates and toasts', async () => {
  // 1. Navigation away
  let resolveNav;
  const ctxNav = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      return new Promise((res) => {
        resolveNav = () =>
          res(
            jsonResp(200, {
              summary: 'Stale insight after nav',
              observations: [],
              reflection_prompts: ['Stale'],
              wellbeing_suggestions: [],
              source: 'fallback',
              fallback_reason: 'consent_not_given',
              safety_triggered: false,
              disclaimer: DISCLAIMER,
            })
          );
      });
    },
  });
  ctxNav.sandbox.Router.register('/home', () =>
    ctxNav.sandbox.createElement('div', 'home-marker', 'Home Screen')
  );
  ctxNav.sandbox.Router.navigate('/moods');
  await flush();

  const pNav = ctxNav.appEl
    .findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights')
    .onclick();
  ctxNav.toasts.length = 0;
  ctxNav.sandbox.Router.navigate('/home');
  resolveNav();
  await pNav;
  assert.ok(ctxNav.appEl.textContent.includes('Home Screen'));
  assert.ok(!ctxNav.appEl.textContent.includes('Stale insight after nav'));
  assert.equal(ctxNav.toasts.length, 0);

  // 2. Logout during pending insights error suppresses error toast
  let rejectLogout;
  const ctxLogout = bootMoodAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      return new Promise((_, rej) => {
        rejectLogout = () => rej(new TypeError('network down'));
      });
    },
  });
  ctxLogout.sandbox.Router.navigate('/moods');
  await flush();
  const pLogout = ctxLogout.appEl
    .findOne((el) => el.getAttribute('data-action') === 'generate-mood-insights')
    .onclick();
  ctxLogout.toasts.length = 0;
  ctxLogout.sandbox.Storage.logout();
  rejectLogout();
  await pLogout;
  assert.equal(ctxLogout.toasts.length, 0);
});
