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
  loginBg: loadSrc('js/login-bg.js'),
  login: loadSrc('js/pages/login.js'),
  signup: loadSrc('js/pages/signup.js'),
};

function createCanvasEnv({
  initialHash = '#/login',
  reducedMotion = false,
  innerWidth = 1440,
  innerHeight = 900,
  devicePixelRatio = 2,
} = {}) {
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
    contains(c) {
      return this._set.has(c);
    }
  }

  class FakeContext2D {
    constructor() {
      this.calls = [];
      this.fillStyle = '';
      this.strokeStyle = '';
      this.lineWidth = 1;
    }
    setTransform(...args) { this.calls.push(['setTransform', args]); }
    fillRect(...args) { this.calls.push(['fillRect', args]); }
    beginPath() { this.calls.push(['beginPath']); }
    moveTo(x, y) { this.calls.push(['moveTo', x, y]); }
    lineTo(x, y) { this.calls.push(['lineTo', x, y]); }
    closePath() { this.calls.push(['closePath']); }
    fill() { this.calls.push(['fill', this.fillStyle]); }
    stroke() { this.calls.push(['stroke', this.strokeStyle]); }
    createRadialGradient(...args) {
      this.calls.push(['createRadialGradient', args]);
      return { addColorStop() {} };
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
      this.id = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.type = '';
      this.width = 0;
      this.height = 0;
      this._textContent = '';
      this._ctx = this.tagName === 'CANVAS' ? new FakeContext2D() : null;
    }
    get firstChild() { return this.children[0] || null; }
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
      this.children.forEach((c) => { c.parentNode = null; });
      this.children = [];
      this._textContent = '';
    }
    getContext(kind) { return kind === '2d' ? this._ctx : null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: innerWidth, height: innerHeight }; }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
    }
    getAttribute(k) { return this.attributes[k]; }
    appendChild(child) {
      if (child && typeof child === 'object') child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(newNode, refNode) {
      if (newNode && typeof newNode === 'object') newNode.parentNode = this;
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      return newNode;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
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

  const listeners = new Map();
  const addWindowListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  const removeWindowListener = (type, fn) => {
    if (listeners.has(type)) listeners.get(type).delete(fn);
  };
  const dispatchWindowEvent = (type, event = {}) => {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn(event);
  };

  let rafSeq = 0;
  const rafQueue = new Map();
  const cancelledRafs = [];
  const requestAnimationFrame = (cb) => {
    const id = ++rafSeq;
    rafQueue.set(id, cb);
    return id;
  };
  const cancelAnimationFrame = (id) => {
    cancelledRafs.push(id);
    rafQueue.delete(id);
  };
  const stepFrame = (timestamp) => {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) cb(timestamp);
  };

  let mqMatches = reducedMotion;
  const mqListeners = new Set();
  const mediaQuery = {
    get matches() { return mqMatches; },
    addEventListener(type, fn) { if (type === 'change') mqListeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'change') mqListeners.delete(fn); },
  };
  const setReducedMotion = (val) => {
    mqMatches = Boolean(val);
    for (const fn of Array.from(mqListeners)) fn({ matches: mqMatches });
  };

  let currentHash = initialHash;
  const windowObj = {
    innerWidth,
    innerHeight,
    devicePixelRatio,
    location: {
      get hash() { return currentHash; },
      set hash(v) {
        const next = String(v).startsWith('#') ? String(v) : '#' + String(v);
        if (next !== currentHash) {
          currentHash = next;
          dispatchWindowEvent('hashchange');
        }
      },
    },
    addEventListener: addWindowListener,
    removeEventListener: removeWindowListener,
    matchMedia: () => mediaQuery,
    requestAnimationFrame,
    cancelAnimationFrame,
  };

  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  const documentObj = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: (sel) => (sel === '#app' ? appEl : null),
    addEventListener: () => {},
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    localStorage,
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    console,
    Math,
    Date,
    Map,
    Set,
    URLSearchParams,
  };

  const ctx = vm.createContext(sandbox);
  for (const code of Object.values(SCRIPTS)) {
    vm.runInContext(code, ctx);
  }
  const exports = vm.runInContext(
    '({ Router, Storage, API, LoginDiamondBackground })',
    ctx
  );
  exports.API.showToast = () => {};

  return {
    ctx: exports,
    appEl,
    windowObj,
    listeners,
    rafQueue,
    cancelledRafs,
    mqListeners,
    dispatchWindowEvent,
    stepFrame,
    setReducedMotion,
  };
}

test('exact 45-degree rotated 48px diamond geometry and non-AABB hit detection', () => {
  const { ctx } = createCanvasEnv();
  const BG = ctx.LoginDiamondBackground;
  const h = BG.HALF_DIAG;

  assert.equal(BG.SIDE_LENGTH, 48);
  assert.ok(Math.abs(h * Math.SQRT2 - 48) < 1e-9);

  // Center of cell (0, 0) is (0, 0)
  const c00 = BG.cellToCenter(0, 0);
  assert.equal(c00.x, 0);
  assert.equal(c00.y, 0);
  const hitOrigin = BG.pointToCell(0, 0);
  assert.equal(hitOrigin.u, 0);
  assert.equal(hitOrigin.v, 0);
  assert.equal(BG.isPointInCell(0, 0, 0, 0), true);

  // Point at (0.75 * h, 0.75 * h) is INSIDE the square bounding box [-h, h] x [-h, h]
  // of cell (0, 0), but OUTSIDE the rotated diamond (|x| + |y| = 1.5h > h).
  // Exact rotated hit detection must map it to neighbor cell (1, 0), NOT (0, 0).
  const cornerX = 0.75 * h;
  const cornerY = 0.75 * h;
  assert.equal(BG.isPointInCell(cornerX, cornerY, 0, 0), false);
  const hit = BG.pointToCell(cornerX, cornerY);
  assert.equal(hit.u, 1);
  assert.equal(hit.v, 0);
  assert.equal(BG.isPointInCell(cornerX, cornerY, hit.u, hit.v), true);

  // Adjacent edge-sharing cells are exactly 48px apart center-to-center.
  const c10 = BG.cellToCenter(1, 0);
  assert.ok(Math.abs(Math.hypot(c10.x - c00.x, c10.y - c00.y) - 48) < 1e-9);
});

test('login page mounts one canvas behind card, signup has none, and cleanup removes listeners/rAF', () => {
  const env = createCanvasEnv({ initialHash: '#/login' });
  env.ctx.Router.init('#app');

  const loginContainer = env.appEl.findOne((el) => el.classList.contains('auth-page--login'));
  assert.ok(loginContainer, 'login page should have auth-page--login class');

  const canvases = env.appEl.findAll((el) => el.tagName === 'CANVAS');
  assert.equal(canvases.length, 1, 'exactly one canvas should exist on login page');
  assert.equal(canvases[0].className, 'login-diamond-bg');
  assert.equal(canvases[0].getAttribute('aria-hidden'), 'true');

  // Canvas must NOT be inside auth-card
  const card = env.appEl.findOne((el) => el.classList.contains('auth-card'));
  assert.ok(card, 'login auth-card should remain intact');
  assert.equal(card.findAll((el) => el.tagName === 'CANVAS').length, 0);

  // Pointer move triggers glow + schedules rAF
  env.dispatchWindowEvent('pointermove', { clientX: 200, clientY: 200 });
  const active = env.ctx.LoginDiamondBackground.getActiveInstance();
  assert.ok(active && active.activeCells.size >= 1);
  assert.equal(env.rafQueue.size, 1);

  // Navigate to signup -> canvas and listeners cleaned up, signup untouched
  env.ctx.Router.navigate('/signup');
  assert.equal(env.ctx.LoginDiamondBackground.getActiveInstance(), null);
  assert.equal(env.appEl.findAll((el) => el.tagName === 'CANVAS').length, 0);
  assert.equal(env.appEl.findOne((el) => el.classList.contains('auth-page--login')), null);
  assert.ok(env.appEl.findOne((el) => el.classList.contains('auth-page')));
  assert.equal((env.listeners.get('pointermove') || new Set()).size, 0);
  assert.equal((env.listeners.get('pointerdown') || new Set()).size, 0);
  assert.equal((env.listeners.get('resize') || new Set()).size, 0);
  assert.equal(env.mqListeners.size, 0);
  assert.equal(env.rafQueue.size, 0);
  assert.ok(env.cancelledRafs.length >= 1);
});

test('repeated login renders never leak duplicate canvases or listeners', () => {
  const env = createCanvasEnv({ initialHash: '#/login' });
  env.ctx.Router.init('#app');
  env.ctx.Router.navigate('/login');
  env.ctx.Router.navigate('/login');

  assert.equal(env.appEl.findAll((el) => el.tagName === 'CANVAS').length, 1);
  assert.equal((env.listeners.get('pointermove') || new Set()).size, 1);
  assert.equal((env.listeners.get('resize') || new Set()).size, 1);
});

test('glow fades out over ~600ms and stops rAF loop at rest', () => {
  const env = createCanvasEnv({ initialHash: '#/login' });
  env.ctx.Router.init('#app');

  env.dispatchWindowEvent('pointermove', { clientX: 300, clientY: 300 });
  const bg = env.ctx.LoginDiamondBackground.getActiveInstance();
  assert.ok(bg.activeCells.size > 1, 'hovered diamond and neighbors should illuminate');

  // Step 8 frames of 90ms each (720ms total > 600ms fade duration)
  let t = 0;
  for (let i = 0; i < 8; i++) {
    t += 90;
    env.stepFrame(t);
  }

  assert.equal(bg.activeCells.size, 0, 'all glowing cells should fade out after >600ms');
  assert.equal(env.rafQueue.size, 0, 'animation loop must stop when idle');
});

test('prefers-reduced-motion disables pointer trails and animation loop', () => {
  const env = createCanvasEnv({ initialHash: '#/login', reducedMotion: true });
  env.ctx.Router.init('#app');

  const bg = env.ctx.LoginDiamondBackground.getActiveInstance();
  assert.equal(bg.reducedMotion, true);
  env.dispatchWindowEvent('pointermove', { clientX: 250, clientY: 250 });
  assert.equal(bg.activeCells.size, 0);
  assert.equal(env.rafQueue.size, 0);

  // Runtime toggle from normal -> reduced motion clears active trails
  const env2 = createCanvasEnv({ initialHash: '#/login', reducedMotion: false });
  env2.ctx.Router.init('#app');
  env2.dispatchWindowEvent('pointermove', { clientX: 250, clientY: 250 });
  const bg2 = env2.ctx.LoginDiamondBackground.getActiveInstance();
  assert.ok(bg2.activeCells.size > 0);

  env2.setReducedMotion(true);
  assert.equal(bg2.activeCells.size, 0);
  assert.equal(env2.rafQueue.size, 0);
});

test('resize and DPR updates work across desktop and mobile viewports and login form stays interactive', () => {
  const env = createCanvasEnv({
    initialHash: '#/login',
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
  });
  env.ctx.Router.init('#app');

  const bg = env.ctx.LoginDiamondBackground.getActiveInstance();
  assert.equal(bg.canvas.width, 2880);
  assert.equal(bg.canvas.height, 1800);

  // Simulate mobile viewport resize
  env.windowObj.innerWidth = 390;
  env.windowObj.innerHeight = 844;
  env.windowObj.devicePixelRatio = 2;
  env.dispatchWindowEvent('resize');
  assert.equal(bg.canvas.width, 780);
  assert.equal(bg.canvas.height, 1688);

  // Verify login password toggle and form controls remain intact
  const passwordInput = env.appEl.findOne((el) => el.id === 'password');
  const toggleBtn = env.appEl.findOne(
    (el) => el.tagName === 'BUTTON' && el.type === 'button'
  );
  assert.ok(passwordInput && toggleBtn);
  assert.equal(passwordInput.type, 'password');
  toggleBtn.onclick();
  assert.equal(passwordInput.type, 'text');
});
