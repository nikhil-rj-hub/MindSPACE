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
  home: loadSrc('js/pages/home.js'),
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

function bootFeedApp({ fetchImpl, user = { id: 'u-1', username: 'maya.s', display_name: 'Maya' } } = {}) {
  const { document, appEl, body } = createFakeDOM();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  let currentHash = '#/home';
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

  const wrappedFetch = async (url, init) => {
    const urlStr = String(url || '');
    if (
      urlStr.includes('/v1/moods') ||
      urlStr.includes('/v1/journal') ||
      urlStr.includes('/v1/sessions')
    ) {
      return jsonResp(200, []);
    }
    if (fetchImpl) return fetchImpl(url, init);
    throw new Error('unmocked fetch');
  };

  const sandbox = {
    window: win,
    document,
    CustomEvent: FakeCustomEvent,
    URL,
    URLSearchParams,
    fetch: wrappedFetch,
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
  vm.runInContext(SCRIPTS.home + '\nglobalThis.HomePage = HomePage;', sandbox);
  vm.runInContext(SCRIPTS.app + '\nglobalThis.AppAuth = AppAuth;', sandbox);

  sandbox.Storage.setSession({ access_token: 'jwt-feed-test' }, user);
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

test('Feed loads real posts, shows ownership controls only for own posts, and renders XSS safely', async () => {
  const xssContent = '<img src=x onerror="alert(1)"><script>steal()</script>';
  const xssName = '<b>Evil</b>';
  const { sandbox, appEl } = bootFeedApp({
    fetchImpl: async (url) => {
      assert.ok(url.includes('/v1/posts?limit=20&offset=0'));
      return jsonResp(200, [
        {
          id: 'p-own',
          content: xssContent,
          created_at: '2026-12-28T10:00:00Z',
          updated_at: null,
          author: { id: 'u-1', username: 'maya.s', display_name: xssName, avatar_url: 'javascript:alert(1)' },
          like_count: 3,
          liked_by_me: true,
        },
        {
          id: 'p-other',
          content: 'Someone else posted this.',
          created_at: '2026-12-27T10:00:00Z',
          updated_at: null,
          author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
          like_count: 1,
          liked_by_me: false,
        },
        {
          id: 'p-anon',
          content: 'Missing author fallback',
          created_at: '2026-12-26T10:00:00Z',
          updated_at: null,
          author: null,
          like_count: 0,
          liked_by_me: false,
        },
      ]);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  const cards = appEl.findAll((el) => el.className === 'post-card');
  assert.equal(cards.length, 3);

  // Own post has Edit & Delete, unsafe avatar_url rejected (no <img>), XSS rendered as textContent
  assert.ok(cards[0].findOne((el) => el.getAttribute('data-action') === 'edit'));
  assert.ok(cards[0].findOne((el) => el.getAttribute('data-action') === 'delete'));
  assert.equal(cards[0].findOne((el) => el.tagName === 'IMG'), null);
  assert.equal(cards[0].findOne((el) => el.className === 'post-content').textContent, xssContent);
  assert.equal(cards[0].findOne((el) => el.className === 'post-author-name').textContent, xssName);
  assert.ok(cards[0].textContent.includes('❤️ 3'));

  // Other user's post has NO Edit or Delete controls
  assert.equal(cards[1].findOne((el) => el.getAttribute('data-action') === 'edit'), null);
  assert.equal(cards[1].findOne((el) => el.getAttribute('data-action') === 'delete'), null);
  assert.ok(cards[1].textContent.includes('👍 1'));

  // Missing author displays neutral 'User' fallback
  assert.equal(cards[2].findOne((el) => el.className === 'post-author-name').textContent, 'User');

  // Zero innerHTML writes anywhere in feed
  const totalInnerHTML = appEl.findAll(() => true).reduce((a, e) => a + e.innerHTMLAssignments, 0);
  assert.equal(totalInnerHTML, 0);
});

test('Empty feed displays honest empty state without fabricated mock posts', async () => {
  const { sandbox, appEl } = bootFeedApp({
    fetchImpl: async () => jsonResp(200, []),
  });

  sandbox.Router.navigate('/home');
  await flush();

  assert.ok(appEl.textContent.includes('No community posts yet'));
  assert.ok(!appEl.textContent.includes('Welcome to Epione'));
  assert.ok(!appEl.textContent.includes('Dr. Ananya'));
});

test('Post creation sends exact payload, omits user_id, validates input, and prevents duplicate submit', async () => {
  let postCalls = 0;
  let resolvePost;
  const { sandbox, appEl, body } = bootFeedApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return jsonResp(200, []);
      if (init.method === 'POST' && url.endsWith('/v1/posts')) {
        postCalls += 1;
        const parsed = JSON.parse(init.body);
        assert.deepEqual(parsed, { content: 'Feeling grateful today!' });
        assert.equal(parsed.user_id, undefined);
        return new Promise((res) => {
          resolvePost = () =>
            res(
              jsonResp(201, {
                id: 'p-new',
                content: parsed.content,
                created_at: '2026-12-29T01:00:00Z',
                updated_at: null,
                author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
                like_count: 0,
                liked_by_me: false,
              })
            );
        });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  // Open new post modal
  const openBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Post'));
  openBtn.onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  const form = overlay.findOne((el) => el.tagName === 'FORM');
  const textarea = overlay.findOne((el) => el.id === 'post-content-input');

  // Blank content rejected
  textarea.value = '   ';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(postCalls, 0);

  // > 5000 chars rejected
  textarea.value = 'a'.repeat(5001);
  await form.onsubmit({ preventDefault() {} });
  assert.equal(postCalls, 0);

  // Valid create + concurrent duplicate submit
  textarea.value = 'Feeling grateful today!';
  const p1 = form.onsubmit({ preventDefault() {} });
  const p2 = form.onsubmit({ preventDefault() {} });
  await flush();
  resolvePost();
  await Promise.all([p1, p2]);

  assert.equal(postCalls, 1);
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);
  assert.ok(appEl.textContent.includes('Feeling grateful today!'));
});

test('Post edit sends PATCH with content and post delete sends DELETE (204)', async () => {
  const calls = [];
  const { sandbox, appEl, body } = bootFeedApp({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'p-1',
            content: 'Original post',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: null,
            author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
            like_count: 2,
            liked_by_me: false,
          },
        ]);
      }
      if (init.method === 'PATCH') {
        assert.deepEqual(JSON.parse(init.body), { content: 'Edited post content' });
        return jsonResp(200, {
          id: 'p-1',
          content: 'Edited post content',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-29T01:00:00Z',
          author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
          like_count: 2,
          liked_by_me: false,
        });
      }
      if (init.method === 'DELETE') {
        return jsonResp(204, null);
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  appEl.findOne((el) => el.getAttribute('data-action') === 'edit').onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'post-content-input').value = 'Edited post content';
  await overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  assert.ok(appEl.textContent.includes('Edited post content'));
  assert.ok(appEl.textContent.includes('(edited)'));

  await appEl.findOne((el) => el.getAttribute('data-action') === 'delete').onclick();
  assert.ok(appEl.textContent.includes('No community posts yet'));
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1/posts/p-1')));
});

test('Like and unlike use confirmed responses and prevent duplicate in-flight requests', async () => {
  let likeCalls = 0;
  let unlikeCalls = 0;
  let resolveLike;
  const { sandbox, appEl } = bootFeedApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'p-1',
            content: 'Likeable post',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: null,
            author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
            like_count: 4,
            liked_by_me: false,
          },
        ]);
      }
      if (init.method === 'POST' && url.endsWith('/v1/posts/p-1/like')) {
        likeCalls += 1;
        return new Promise((res) => {
          resolveLike = () => res(jsonResp(201, { post_id: 'p-1', liked: true }));
        });
      }
      if (init.method === 'DELETE' && url.endsWith('/v1/posts/p-1/like')) {
        unlikeCalls += 1;
        return jsonResp(204, null);
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  // Duplicate concurrent like clicks -> only 1 POST; count does NOT change until confirmed
  const likeBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'like');
  const l1 = likeBtn.onclick();
  const l2 = likeBtn.onclick();
  assert.ok(appEl.textContent.includes('👍 4')); // not optimistically incremented
  resolveLike();
  await Promise.all([l1, l2]);

  assert.equal(likeCalls, 1);
  assert.ok(appEl.textContent.includes('❤️ 5'));

  // Unlike -> DELETE /v1/posts/p-1/like (204)
  const unlikeBtn = appEl.findOne((el) => el.getAttribute('data-action') === 'like');
  await unlikeBtn.onclick();
  assert.equal(unlikeCalls, 1);
  assert.ok(appEl.textContent.includes('👍 4'));
});

test('Feed handles 401, 404, 409, 422, 5xx/network retry, and API.getPost', async () => {
  // 1. Network error -> Retry recovery
  let getCalls = 0;
  const ctx1 = bootFeedApp({
    fetchImpl: async () => {
      getCalls += 1;
      if (getCalls === 1) throw new TypeError('network down');
      return jsonResp(200, [
        {
          id: 'p-1',
          content: 'Recovered post',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: null,
          author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
          like_count: 0,
          liked_by_me: false,
        },
      ]);
    },
  });
  ctx1.sandbox.Router.navigate('/home');
  await flush();
  assert.ok(ctx1.appEl.textContent.includes('Unable to Load Feed'));
  ctx1.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry').onclick();
  await flush();
  assert.equal(getCalls, 2);
  assert.ok(ctx1.appEl.textContent.includes('Recovered post'));

  // 2. 401 clears session and redirects to /login
  const ctx2 = bootFeedApp({
    fetchImpl: async () => jsonResp(401, { detail: 'Invalid or expired access token.' }),
  });
  ctx2.sandbox.Router.navigate('/home');
  await flush();
  assert.equal(ctx2.sandbox.Storage.isLoggedIn(), false);
  assert.equal(ctx2.location.hash, '#/login');

  // 3. 409 on like, 422 on create, 404 on delete, and API.getPost
  const ctx3 = bootFeedApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.endsWith('/v1/posts/p-1')) {
        return jsonResp(200, {
          id: 'p-1',
          content: 'Single post',
          created_at: '2026-12-28T10:00:00Z',
          updated_at: null,
          author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
          like_count: 1,
          liked_by_me: false,
        });
      }
      if (init.method === 'GET') {
        return jsonResp(200, [
          {
            id: 'p-1',
            content: 'Single post',
            created_at: '2026-12-28T10:00:00Z',
            updated_at: null,
            author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
            like_count: 1,
            liked_by_me: false,
          },
        ]);
      }
      if (init.method === 'POST' && url.endsWith('/like')) {
        return jsonResp(409, { detail: 'You have already liked this post.' });
      }
      if (init.method === 'POST' && url.endsWith('/v1/posts')) {
        return jsonResp(422, { detail: [{ msg: 'Post content cannot be blank.' }] });
      }
      if (init.method === 'DELETE' && url.endsWith('/v1/posts/p-1')) {
        return jsonResp(404, { detail: 'Post not found.' });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  const single = await ctx3.sandbox.API.getPost('p-1');
  assert.equal(single.id, 'p-1');

  ctx3.sandbox.Router.navigate('/home');
  await flush();

  // 409 on like sets liked_by_me true without double-incrementing count
  await ctx3.appEl.findOne((el) => el.getAttribute('data-action') === 'like').onclick();
  assert.ok(ctx3.appEl.textContent.includes('❤️ 1'));

  // 422 on create displays validation message
  ctx3.appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Post')).onclick();
  const overlay = ctx3.body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'post-content-input').value = 'Trigger 422';
  await overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });
  assert.ok(overlay.textContent.includes('Post content cannot be blank.'));
  overlay.findOne((el) => el.className === 'modal-close').onclick();

  // 404 on delete removes stale post
  await ctx3.appEl.findOne((el) => el.getAttribute('data-action') === 'delete').onclick();
  assert.ok(ctx3.appEl.textContent.includes('No community posts yet'));
});

test('Pagination Load More fetches next page, deduplicates, and indicates end of feed', async () => {
  const page1 = Array.from({ length: 20 }, (_, i) => ({
    id: `p-${i}`,
    content: `Post number ${i}`,
    created_at: '2026-12-28T10:00:00Z',
    updated_at: null,
    author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
    like_count: 0,
    liked_by_me: false,
  }));
  const page2 = [
    page1[19], // duplicate to verify dedup
    {
      id: 'p-20',
      content: 'Post number 20',
      created_at: '2026-12-27T10:00:00Z',
      updated_at: null,
      author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
      like_count: 0,
      liked_by_me: false,
    },
  ];

  const { sandbox, appEl } = bootFeedApp({
    fetchImpl: async (url) => {
      if (url.includes('offset=0')) return jsonResp(200, page1);
      if (url.includes('offset=20')) return jsonResp(200, page2);
      throw new Error('unexpected ' + url);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  assert.equal(appEl.findAll((el) => el.className === 'post-card').length, 20);
  const loadMoreBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Load More');
  assert.ok(loadMoreBtn);
  await loadMoreBtn.onclick();

  assert.equal(appEl.findAll((el) => el.className === 'post-card').length, 21);
  assert.equal(appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Load More'), null);
  assert.ok(appEl.textContent.includes('Showing all 21 loaded posts.'));
});

test('Navigation and logout close modal and prevent stale in-flight feed/edit updates', async () => {
  let resolveInitialGet;
  const { sandbox, appEl, body, toasts } = bootFeedApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') {
        return new Promise((res) => {
          resolveInitialGet = () =>
            res(
              jsonResp(200, [
                {
                  id: 'p-stale',
                  content: 'Stale feed post',
                  created_at: '2026-12-28T10:00:00Z',
                  updated_at: null,
                  author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
                  like_count: 0,
                  liked_by_me: false,
                },
              ])
            );
        });
      }
      throw new Error('unexpected ' + init.method);
    },
  });

  sandbox.Router.register('/moods', () => sandbox.createElement('div', 'moods-marker', 'Moods Screen'));

  sandbox.Router.navigate('/home');
  // Open post modal then navigate away -> modal closed and stale GET ignored
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Post')).onclick();
  assert.ok(body.findOne((el) => el.className === 'modal-overlay'));

  toasts.length = 0;
  sandbox.Router.navigate('/moods');
  assert.equal(body.findOne((el) => el.className === 'modal-overlay'), null);

  resolveInitialGet();
  await flush();
  assert.ok(appEl.textContent.includes('Moods Screen'));
  assert.ok(!appEl.textContent.includes('Stale feed post'));
  assert.equal(toasts.length, 0);

  // Logout during in-flight GET suppresses rendering
  let resolveLogoutGet;
  const ctxLogout = bootFeedApp({
    fetchImpl: async () =>
      new Promise((res) => {
        resolveLogoutGet = () =>
          res(
            jsonResp(200, [
              {
                id: 'p-after-logout',
                content: 'Should not render after logout',
                created_at: '2026-12-28T10:00:00Z',
                updated_at: null,
                author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
                like_count: 0,
                liked_by_me: false,
              },
            ])
          );
      }),
  });
  ctxLogout.sandbox.Router.navigate('/home');
  ctxLogout.sandbox.Storage.logout();
  resolveLogoutGet();
  await flush();
  assert.ok(!ctxLogout.appEl.textContent.includes('Should not render after logout'));
});

test('Creating a post while Load More is in flight preserves new post and re-enables Load More', async () => {
  const page1 = Array.from({ length: 20 }, (_, i) => ({
    id: `p-${i}`,
    content: `Page 1 post ${i}`,
    created_at: '2026-12-28T10:00:00Z',
    updated_at: null,
    author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
    like_count: 0,
    liked_by_me: false,
  }));

  let resolveLoadMore;
  const { sandbox, appEl, body } = bootFeedApp({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET' && url.includes('offset=0')) {
        return jsonResp(200, page1);
      }
      if (init.method === 'GET' && url.includes('offset=20')) {
        return new Promise((res) => {
          resolveLoadMore = () =>
            res(
              jsonResp(200, [
                {
                  id: 'p-stale-page2',
                  content: 'Stale page 2 post',
                  created_at: '2026-12-27T10:00:00Z',
                  updated_at: null,
                  author: { id: 'u-2', username: 'alex', display_name: 'Alex', avatar_url: null },
                  like_count: 0,
                  liked_by_me: false,
                },
              ])
            );
        });
      }
      if (init.method === 'POST' && url.endsWith('/v1/posts')) {
        return jsonResp(201, {
          id: 'p-fresh',
          content: 'Brand new post during Load More',
          created_at: '2026-12-29T02:00:00Z',
          updated_at: null,
          author: { id: 'u-1', username: 'maya.s', display_name: 'Maya', avatar_url: null },
          like_count: 0,
          liked_by_me: false,
        });
      }
      throw new Error('unexpected ' + init.method + ' ' + url);
    },
  });

  sandbox.Router.navigate('/home');
  await flush();

  // Start Load More (now in flight)
  const loadMoreBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Load More');
  assert.ok(loadMoreBtn);
  const loadMorePromise = loadMoreBtn.onclick();

  // Create a new post while Load More is pending
  appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent.includes('Post')).onclick();
  const overlay = body.findOne((el) => el.className === 'modal-overlay');
  overlay.findOne((el) => el.id === 'post-content-input').value = 'Brand new post during Load More';
  await overlay.findOne((el) => el.tagName === 'FORM').onsubmit({ preventDefault() {} });

  // Now resolve the stale Load More request
  resolveLoadMore();
  await loadMorePromise;

  // Newer post is preserved, stale page 2 was not merged, and Load More button is re-enabled
  assert.ok(appEl.textContent.includes('Brand new post during Load More'));
  assert.ok(!appEl.textContent.includes('Stale page 2 post'));
  const restoredBtn = appEl.findOne((el) => el.tagName === 'BUTTON' && el.textContent === 'Load More');
  assert.ok(restoredBtn);
  assert.equal(restoredBtn.disabled, false);
});
