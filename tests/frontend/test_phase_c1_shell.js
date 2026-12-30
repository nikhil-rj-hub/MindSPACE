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
};

function createShellEnv() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(cn) {
      this._set = new Set(String(cn || '').split(/\s+/).filter(Boolean));
    }
    add(...cls) {
      cls.forEach((c) => this._set.add(c));
      this._el._className = Array.from(this._set).join(' ');
    }
    remove(...cls) {
      cls.forEach((c) => this._set.delete(c));
      this._el._className = Array.from(this._set).join(' ');
    }
    toggle(c) {
      this._set.has(c) ? this.remove(c) : this.add(c);
    }
    contains(c) {
      return this._set.has(c);
    }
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
      this.focused = false;
      this._textContent = '';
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
      this.children = [];
      this._textContent = '';
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    focus() { this.focused = true; }
    contains(node) {
      if (node === this) return true;
      return this.children.some((c) => c && typeof c.contains === 'function' && c.contains(node));
    }
    appendChild(c) {
      if (c && typeof c === 'object') c.parentNode = this;
      this.children.push(c);
      return c;
    }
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
  const body = new FakeElement('body');
  body.appendChild(appEl);

  const docListeners = new Map();
  const document = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: (sel) => (sel === '#app' ? appEl : null),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };
  const dispatchDocEvent = (type, event = {}) => {
    for (const fn of docListeners.get(type) || []) fn(event);
  };

  let currentHash = '#/home';
  const hashListeners = [];
  const store = new Map();
  const windowObj = {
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
    window: windowObj,
    document,
    CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i && i.detail; } },
    URLSearchParams,
    setTimeout: (fn) => { fn(); return 0; },
    console,
    AppAuth: {
      resetCalled: 0,
      profileStatus: 'ready',
      resetState() { this.resetCalled += 1; this.profileStatus = 'unknown'; },
    },
  };

  const ctx = vm.createContext(sandbox);
  for (const code of Object.values(SCRIPTS)) {
    vm.runInContext(code, ctx);
  }
  const exports = vm.runInContext('({ Router, Storage, API, Header, createElement })', ctx);
  exports.API.showToast = () => {};
  exports.Storage.setSession({ access_token: 'jwt-c1' }, { id: 'u1', username: 'maya.s' });

  for (const r of ['/home', '/moods', '/events', '/resources', '/journal', '/profile', '/login']) {
    exports.Router.register(r, () => {
      const w = exports.createElement('div', 'page-wrapper');
      if (r !== '/login') w.appendChild(exports.Header());
      return w;
    });
  }
  exports.Router.init('#app');

  return { exports, appEl, docListeners, dispatchDocEvent, sandbox, windowObj };
}

test('Header marks active route with active class and aria-current and provides keyboard-accessible hrefs', () => {
  const { exports, appEl } = createShellEnv();

  const routes = [
    ['/home', 'Feed', '#/home'],
    ['/moods', 'Moods', '#/moods'],
    ['/events', 'Events', '#/events'],
    ['/resources', 'Resources', '#/resources'],
    ['/journal', 'My Journal', '#/journal'],
    ['/profile', 'My Profile', '#/profile'],
  ];

  for (const [route, expectedLabel, expectedHref] of routes) {
    exports.Router.navigate(route);
    const nav = appEl.findOne((el) => el.tagName === 'NAV');
    assert.ok(nav, 'primary nav should be a semantic <nav> element');
    assert.equal(nav.getAttribute('aria-label'), 'Primary navigation');

    const activeLinks = appEl.findAll((el) => el.tagName === 'A' && el.classList.contains('active'));
    assert.equal(activeLinks.length, 1, `exactly one active link for ${route}`);
    assert.equal(activeLinks[0].textContent, expectedLabel);
    assert.equal(activeLinks[0].getAttribute('href'), expectedHref);
    assert.equal(activeLinks[0].getAttribute('aria-current'), 'page');
  }
});

test('Header dropdown toggles aria-expanded, closes on outside click and Escape, and never leaks listeners', () => {
  const { exports, appEl, docListeners, dispatchDocEvent, sandbox } = createShellEnv();

  // Mount Header repeatedly across routes
  exports.Router.navigate('/home');
  exports.Router.navigate('/moods');
  exports.Router.navigate('/journal');

  // Singleton document listeners must be bound at most once
  assert.equal((docListeners.get('click') || []).length, 1);
  assert.equal((docListeners.get('keydown') || []).length, 1);

  const hamburger = appEl.findOne((el) => el.classList.contains('header__hamburger'));
  const dropdown = appEl.findOne((el) => el.classList.contains('dropdown-menu'));
  assert.ok(hamburger && dropdown);
  assert.equal(hamburger.getAttribute('aria-expanded'), 'false');
  assert.equal(dropdown.classList.contains('hidden'), true);

  // Open via hamburger
  hamburger.onclick({ stopPropagation() {} });
  assert.equal(hamburger.getAttribute('aria-expanded'), 'true');
  assert.equal(dropdown.classList.contains('hidden'), false);

  // Close via outside click
  dispatchDocEvent('click', { target: appEl });
  assert.equal(hamburger.getAttribute('aria-expanded'), 'false');
  assert.equal(dropdown.classList.contains('hidden'), true);

  // Reopen and close via Escape (focus returns to hamburger)
  hamburger.onclick({ stopPropagation() {} });
  dispatchDocEvent('keydown', { key: 'Escape' });
  assert.equal(hamburger.getAttribute('aria-expanded'), 'false');
  assert.equal(dropdown.classList.contains('hidden'), true);
  assert.equal(hamburger.focused, true);

  // Sign Out resets AppAuth, logs out, and routes to /login
  hamburger.onclick({ stopPropagation() {} });
  const signOutBtn = dropdown.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Sign Out');
  signOutBtn.onclick();
  assert.equal(sandbox.AppAuth.resetCalled, 1);
  assert.equal(exports.Storage.isLoggedIn(), false);
  assert.equal(exports.Router.current(), '/login');
});
