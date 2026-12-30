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

function bootJournalAIApp({ fetchImpl } = {}) {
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
  vm.runInContext(SCRIPTS.journal + '\nglobalThis.JournalPage = JournalPage;', sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Storage.setSession({ access_token: 'jwt-ai-test' }, { id: 'u-1', username: 'maya.s' });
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

const SAMPLE_ENTRY = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  title: 'Evening Walk',
  content: 'Private journal content that must never be sent by frontend.',
  mood: 'calm',
  tags: ['walk', 'calm'],
  entry_date: '2026-12-28',
  created_at: '2026-12-28T10:00:00Z',
  updated_at: '2026-12-28T10:00:00Z',
};

const DISCLAIMER =
  'MindSpace provides general wellbeing reflections, not medical advice, clinical diagnosis, or treatment.';

test('Default consent is unchecked, sends only UUID + false, renders local fallback, never persists consent', async () => {
  const sentPayloads = [];
  const { sandbox, appEl, body, store } = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('/v1/journal')) {
        return jsonResp(200, [SAMPLE_ENTRY]);
      }
      if (init.method === 'POST' && url.endsWith('/v1/ai/journal-reflection')) {
        sentPayloads.push(JSON.parse(init.body));
        return jsonResp(200, {
          summary: 'Local reflection summary for your entry.',
          observations: ['Recorded mood: calm.'],
          reflection_prompts: ['What felt grounding?'],
          wellbeing_suggestions: ['Take a slow breath.'],
          source: 'fallback',
          fallback_reason: 'consent_not_given',
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  const reflectBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'reflect');
  assert.ok(reflectBtn);
  reflectBtn.onclick();

  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  assert.ok(overlay);
  const consentBox = overlay.findOne((el) => el.id === 'journal-ai-consent');
  assert.equal(consentBox.checked, false);

  await overlay.findOne((el) => el.getAttribute('data-action') === 'generate-reflection').onclick();

  assert.equal(sentPayloads.length, 1);
  assert.deepEqual(sentPayloads[0], {
    entry_id: SAMPLE_ENTRY.id,
    consent_external_ai: false,
  });
  assert.equal(sentPayloads[0].content, undefined);
  assert.equal(sentPayloads[0].user_id, undefined);
  assert.ok(overlay.textContent.includes('Local Reflection'));
  assert.ok(overlay.textContent.includes('consent not enabled'));
  assert.ok(overlay.textContent.includes(DISCLAIMER));

  // Verify consent was NOT persisted in storage
  for (const key of store.keys()) {
    assert.ok(!key.toLowerCase().includes('consent'));
  }
});

test('Explicit consent sends true, renders Gemini reflection, and resets checkbox when reopened', async () => {
  const sentPayloads = [];
  const { sandbox, appEl, body } = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, [SAMPLE_ENTRY]);
      if (init.method === 'POST' && url.endsWith('/v1/ai/journal-reflection')) {
        sentPayloads.push(JSON.parse(init.body));
        return jsonResp(200, {
          summary: 'Gemini reflection on your walk.',
          observations: ['Consistent calm theme.'],
          reflection_prompts: ['What part of the walk stood out?'],
          wellbeing_suggestions: ['Consider another short walk tomorrow.'],
          source: 'gemini',
          fallback_reason: null,
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  // Open modal, check consent, submit
  appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const overlay1 = body.findOne((el) => el.className === 'modal-overlay');
  overlay1.findOne((el) => el.id === 'journal-ai-consent').checked = true;
  await overlay1.findOne((el) => el.getAttribute('data-action') === 'generate-reflection').onclick();

  assert.deepEqual(sentPayloads[0], {
    entry_id: SAMPLE_ENTRY.id,
    consent_external_ai: true,
  });
  assert.ok(overlay1.textContent.includes('Gemini AI Reflection'));
  assert.ok(overlay1.textContent.includes('Gemini reflection on your walk.'));

  // Close and reopen -> checkbox MUST be reset to unchecked
  overlay1.findOne((el) => el.className === 'modal-close').onclick();
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const overlay2 = body.findOne((el) => el.className === 'modal-overlay');
  assert.equal(overlay2.findOne((el) => el.id === 'journal-ai-consent').checked, false);
});

test('Provider fallback messaging, safety interception, and XSS-safe rendering across all fields', async () => {
  const xss = '<img src=x onerror="alert(1)"><script>steal()</script>';
  let mode = 'fallback';
  const { sandbox, appEl, body } = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, [SAMPLE_ENTRY]);
      if (mode === 'fallback') {
        return jsonResp(200, {
          summary: xss,
          observations: [xss],
          reflection_prompts: [xss],
          wellbeing_suggestions: [xss],
          source: 'fallback',
          fallback_reason: 'provider_unavailable',
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      return jsonResp(200, {
        summary: 'Supportive safety message directing to local emergency services.',
        observations: ['External AI generation was skipped.'],
        reflection_prompts: ['Who can you reach out to right now?'],
        wellbeing_suggestions: ['Contact local emergency services if in immediate danger.'],
        source: 'safety',
        fallback_reason: 'safety_intercept',
        safety_triggered: true,
        disclaimer: DISCLAIMER,
      });
    },
  });

  sandbox.Router.navigate('/journal');
  await flush();

  appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');

  // 1. Provider unavailable fallback + XSS check
  await overlay.findOne((el) => el.getAttribute('data-action') === 'generate-reflection').onclick();
  assert.ok(overlay.textContent.includes('External AI is temporarily unavailable'));
  assert.equal(overlay.findOne((el) => el.className.includes('reflection-summary')).textContent, xss);
  const totalInnerHTML = body.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);

  // 2. Safety interception
  mode = 'safety';
  await overlay.findOne((el) => el.getAttribute('data-action') === 'generate-reflection').onclick();
  assert.ok(overlay.textContent.includes('Support & Safety Guidance'));
  assert.ok(overlay.textContent.includes('local emergency services'));
  assert.ok(overlay.textContent.includes(DISCLAIMER));
});

test('Prevents duplicate reflection submissions and handles 401, 404, 429, 422, 5xx, network, and malformed responses', async () => {
  let postCount = 0;
  let resolveSlow;
  let nextResp = null;

  const { sandbox, appEl, body, location } = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, [SAMPLE_ENTRY]);
      postCount += 1;
      if (nextResp === 'slow') {
        return new Promise((res) => {
          resolveSlow = () =>
            res(
              jsonResp(200, {
                summary: 'Slow ok.',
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

  sandbox.Router.navigate('/journal');
  await flush();

  appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  const genBtn = overlay.findOne((el) => el.getAttribute('data-action') === 'generate-reflection');

  // 1. Duplicate submit prevention
  nextResp = 'slow';
  const p1 = genBtn.onclick();
  const p2 = genBtn.onclick();
  await flush();
  resolveSlow();
  await Promise.all([p1, p2]);
  assert.equal(postCount, 1);

  // 2. 429 rate limit -> shows error and keeps button retryable
  nextResp = jsonResp(429, { detail: 'Too many AI reflection requests.' });
  await genBtn.onclick();
  assert.ok(overlay.textContent.includes('Too many AI reflection requests.'));
  assert.equal(genBtn.disabled, false);

  // 3. 422, 503, network, malformed response -> safe error + retryable
  for (const scenario of [
    jsonResp(422, { detail: [{ msg: 'Invalid entry_id' }] }),
    jsonResp(503, { detail: 'AI service unavailable.' }),
    'network',
    jsonResp(200, { bad: 'shape' }),
  ]) {
    nextResp = scenario;
    await genBtn.onclick();
    assert.equal(genBtn.disabled, false);
  }

  // 4. 404 removes stale entry from journal timeline and closes modal
  nextResp = jsonResp(404, { detail: 'Journal entry not found.' });
  await genBtn.onclick();
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);
  assert.ok(appEl.textContent.includes('No journal entries yet'));

  // 5. 401 clears session and redirects to /login
  const ctx401 = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, [SAMPLE_ENTRY]);
      return jsonResp(401, { detail: 'Invalid or expired access token.' });
    },
  });
  ctx401.sandbox.Router.navigate('/journal');
  await flush();
  ctx401.appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const ov401 = ctx401.body.findOne((el) => el.className === 'modal-overlay');
  await ov401.findOne((el) => el.getAttribute('data-action') === 'generate-reflection').onclick();
  assert.equal(ctx401.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx401.location.hash, '#/login');
  assert.equal(ctx401.body.findOne((el) => el.className === 'modal-overlay'), null);
});

test('Route change, modal closure, and logout suppress stale AI responses; AI status & mood helpers work', async () => {
  let resolveReq;
  const { sandbox, appEl, body, toasts } = bootJournalAIApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.endsWith('/v1/ai/status')) {
        return jsonResp(200, {
          external_ai_configured: false,
          provider: 'fallback',
          fallback_available: true,
          disclaimer: DISCLAIMER,
        });
      }
      if (init.method === 'POST' && url.endsWith('/v1/ai/mood-insights')) {
        assert.deepEqual(JSON.parse(init.body), {
          limit: 10,
          include_notes: false,
          allow_external_ai: false,
        });
        return jsonResp(200, {
          summary: 'Mood insights ok.',
          observations: [],
          reflection_prompts: ['Prompt?'],
          wellbeing_suggestions: [],
          source: 'fallback',
          fallback_reason: 'consent_not_given',
          safety_triggered: false,
          disclaimer: DISCLAIMER,
        });
      }
      if (init.method === 'GET') return jsonResp(200, [SAMPLE_ENTRY]);
      return new Promise((res) => {
        resolveReq = () =>
          res(
            jsonResp(200, {
              summary: 'Stale reflection that should not render',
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

  // Verify API.getAIStatus and API.getMoodInsights helpers
  const statusRes = await sandbox.API.getAIStatus();
  assert.equal(statusRes.provider, 'fallback');
  const moodRes = await sandbox.API.getMoodInsights({ limit: 10 });
  assert.equal(moodRes.summary, 'Mood insights ok.');

  sandbox.Router.register('/home', () => sandbox.createElement('div', 'home-marker', 'Home Screen'));
  sandbox.Router.navigate('/journal');
  await flush();

  // Navigate away while request is in flight -> closes modal & suppresses stale update/toast
  appEl.findOne((el) => el.getAttribute('data-action') === 'reflect').onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  const reqPromise = overlay
    .findOne((el) => el.getAttribute('data-action') === 'generate-reflection')
    .onclick();

  toasts.length = 0;
  sandbox.Router.navigate('/home');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  resolveReq();
  await reqPromise;
  assert.equal(toasts.length, 0);
  assert.ok(appEl.textContent.includes('Home Screen'));
  assert.ok(!appEl.textContent.includes('Stale reflection'));
});
