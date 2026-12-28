// Storage Management
//
// Security note:
// Browser localStorage is accessible to any JavaScript running in the same origin
// and is NOT protected against XSS. Never store passwords here, and always render
// untrusted text with textContent (see js/components.js). Refresh tokens are not
// stored because no refresh endpoint is implemented yet.

class Storage {
  static _isAvailable() {
    try {
      return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
    } catch {
      return false;
    }
  }

  static setItem(key, value) {
    if (!this._isAvailable()) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  static getItem(key) {
    if (!this._isAvailable()) return null;
    try {
      const item = window.localStorage.getItem(key);
      if (item === null) return null;
      try {
        return JSON.parse(item);
      } catch {
        return item;
      }
    } catch {
      return null;
    }
  }

  static removeItem(key) {
    if (!this._isAvailable()) return false;
    try {
      window.localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  static clear() {
    if (!this._isAvailable()) return false;
    try {
      window.localStorage.clear();
      return true;
    } catch {
      return false;
    }
  }

  // User data (defensively strips any accidental password field)
  static getUser() {
    const user = this.getItem('user');
    return user && typeof user === 'object' && !Array.isArray(user) ? user : null;
  }

  static setUser(user) {
    if (!user || typeof user !== 'object' || Array.isArray(user)) {
      this.removeItem('user');
      return false;
    }
    const sanitized = { ...user };
    delete sanitized.password;
    return this.setItem('user', sanitized);
  }

  // Access token helpers
  static getAccessToken() {
    const token = this.getItem('token');
    if (typeof token !== 'string') return null;
    const trimmed = token.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  static getToken() {
    return this.getAccessToken();
  }

  static setToken(token) {
    if (typeof token !== 'string' || !token.trim()) {
      this.removeItem('token');
      return false;
    }
    return this.setItem('token', token.trim());
  }

  // Store verified session access token and optional user profile/metadata.
  // Refresh tokens are intentionally not persisted.
  static setSession(session, user = null) {
    const accessToken =
      typeof session === 'string'
        ? session
        : session && typeof session === 'object'
          ? session.access_token || session.token || null
          : null;

    if (accessToken) {
      this.setToken(accessToken);
    } else {
      this.removeItem('token');
    }

    if (user !== null && user !== undefined) {
      this.setUser(user);
    }
  }

  static isLoggedIn() {
    return Boolean(this.getAccessToken());
  }

  static clearSession() {
    this.removeItem('user');
    this.removeItem('token');
    this.removeItem('id');
  }

  static logout() {
    this.clearSession();
  }
}
