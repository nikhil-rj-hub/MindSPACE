// Router
class Router {
  static routes = {};
  static publicRoutes = new Set(['/login', '/signup']);
  static currentRoute = null;
  static appContainer = null;
  static _initialized = false;
  static _activeCleanup = null;

  static _runCleanup() {
    if (typeof this._activeCleanup === 'function') {
      const fn = this._activeCleanup;
      this._activeCleanup = null;
      try {
        fn();
      } catch (_) {
        // Ignore cleanup errors during route teardown.
      }
    }
  }

  static register(path, component) {
    this.routes[path] = component;
  }

  static init(containerSelector) {
    this.appContainer = document.querySelector(containerSelector);
    if (!this._initialized) {
      this._initialized = true;
      window.addEventListener('hashchange', () => this.navigate());
    }
    this.navigate();
  }

  static normalizeHash(rawHash = null) {
    const source =
      rawHash !== null
        ? rawHash
        : (typeof window !== 'undefined' && window.location && window.location.hash) || '';
    let hash = String(source).replace(/^#/, '') || '/';
    if (!hash.startsWith('/')) hash = '/' + hash;
    return hash;
  }

  static _needsOnboarding() {
    if (typeof AppAuth !== 'undefined' && AppAuth) {
      if (AppAuth.profileStatus === 'missing') return true;
      if (AppAuth.profileStatus === 'ready') return false;
    }
    if (typeof Storage !== 'undefined' && typeof Storage.getUser === 'function') {
      const user = Storage.getUser();
      const hasUsername =
        user && typeof user.username === 'string' && user.username.trim().length >= 3;
      return !hasUsername;
    }
    return false;
  }

  static navigate(path = null) {
    if (path) {
      const target = path.startsWith('/') ? path : '/' + path;
      if (window.location.hash === '#' + target) {
        this._renderRoute(target);
      } else {
        window.location.hash = target;
      }
      return;
    }

    const hash = this.normalizeHash();
    this._renderRoute(hash);
  }

  static _renderRoute(hash) {
    if (!this.appContainer) return;

    const isPublic = this.publicRoutes.has(hash);
    const isLoggedIn =
      typeof Storage !== 'undefined' && typeof Storage.isLoggedIn === 'function'
        ? Storage.isLoggedIn()
        : false;

    if (!isLoggedIn && !isPublic) {
      if (window.location.hash !== '#/login') {
        window.location.hash = '/login';
        return;
      }
      hash = '/login';
    } else if (isLoggedIn) {
      const needsOnboarding = this._needsOnboarding();
      if (isPublic) {
        const target = needsOnboarding ? '/onboarding' : '/home';
        if (window.location.hash !== '#' + target) {
          window.location.hash = target;
          return;
        }
        hash = target;
      } else if (needsOnboarding && hash !== '/onboarding') {
        if (window.location.hash !== '#/onboarding') {
          window.location.hash = '/onboarding';
          return;
        }
        hash = '/onboarding';
      } else if (!needsOnboarding && hash === '/onboarding') {
        if (window.location.hash !== '#/home') {
          window.location.hash = '/home';
          return;
        }
        hash = '/home';
      }
    }

    const component = this.routes[hash];
    if (component) {
      this.currentRoute = hash;
      this.render(component);
    } else {
      const fallback = isLoggedIn
        ? this._needsOnboarding()
          ? '/onboarding'
          : '/home'
        : '/login';
      if (hash !== fallback) {
        this.navigate(fallback);
      }
    }
  }

  static render(component) {
    if (!this.appContainer) return;
    this._runCleanup();
    this.appContainer.innerHTML = '';
    if (typeof component === 'function') {
      const element = component();
      if (element) {
        if (typeof element._cleanup === 'function') {
          this._activeCleanup = element._cleanup;
        }
        this.appContainer.appendChild(element);
      }
    } else if (typeof component === 'string') {
      this.appContainer.textContent = component;
    }
  }

  static go(path) {
    this.navigate(path);
  }

  static current() {
    return this.currentRoute;
  }
}
