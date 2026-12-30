// Central API Client & Configuration
//
// Backend URL configuration:
//   Default (local development): http://127.0.0.1:8000
//   Deployment override: define `window.MINDSPACE_API_URL = 'https://api.example.com'`
//   before loading `js/api.js` (or set `API.baseURL` at startup).
//   Never place Supabase keys, service-role keys, or other backend secrets here.

class APIError extends Error {
  constructor(message, { status = 0, detail = null, isNetworkError = false } = {}) {
    super(message);
    this.name = 'APIError';
    this.status = status;
    this.detail = detail;
    this.isNetworkError = isNetworkError;
  }
}

class API {
  static baseURL =
    (typeof window !== 'undefined' &&
      typeof window.MINDSPACE_API_URL === 'string' &&
      window.MINDSPACE_API_URL.trim()) ||
    'http://127.0.0.1:8000';

  static _isHandlingUnauthorized = false;

  static getBaseURL() {
    return String(this.baseURL || '').trim().replace(/\/+$/, '');
  }

  static buildUrl(path, query = null) {
    const base = this.getBaseURL();
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    let url = `${base}${normalizedPath}`;

    if (query && typeof query === 'object') {
      const params = new URLSearchParams();
      Object.entries(query).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          params.append(key, String(value));
        }
      });
      const qs = params.toString();
      if (qs) {
        url += (url.includes('?') ? '&' : '?') + qs;
      }
    }

    return url;
  }

  static _extractErrorMessage(payload, status) {
    if (payload && typeof payload === 'object') {
      if (typeof payload.detail === 'string' && payload.detail.trim()) {
        return payload.detail.trim();
      }
      if (Array.isArray(payload.detail) && payload.detail.length > 0) {
        const first = payload.detail[0];
        if (first && typeof first.msg === 'string' && first.msg.trim()) {
          return first.msg.trim();
        }
      }
      if (typeof payload.message === 'string' && payload.message.trim()) {
        return payload.message.trim();
      }
    }

    if (status === 401) return 'Your session has expired. Please sign in again.';
    if (status === 403) return 'You do not have permission to perform this action.';
    if (status === 404) return 'The requested resource was not found.';
    if (status >= 500) return 'Server error. Please try again later.';
    return `Request failed with status ${status}.`;
  }

  static _isAuthEntryPath(path) {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    return (
      normalized.startsWith('/v1/auth/login') ||
      normalized.startsWith('/v1/auth/signup')
    );
  }

  static handleUnauthorized() {
    if (this._isHandlingUnauthorized) return;
    this._isHandlingUnauthorized = true;

    try {
      if (typeof Storage !== 'undefined' && typeof Storage.clearSession === 'function') {
        Storage.clearSession();
      }

      const currentHash =
        (typeof window !== 'undefined' && window.location && window.location.hash) || '';
      const onAuthPage =
        currentHash === '#/login' || currentHash === '#/signup';

      if (!onAuthPage) {
        this.showToast('Session expired. Please sign in again.', 'error');
        if (typeof Router !== 'undefined' && typeof Router.navigate === 'function') {
          Router.navigate('/login');
        } else if (typeof window !== 'undefined' && window.location) {
          window.location.hash = '/login';
        }
      }
    } finally {
      setTimeout(() => {
        this._isHandlingUnauthorized = false;
      }, 0);
    }
  }

  static async request(path, options = {}) {
    const {
      method = 'GET',
      body = undefined,
      headers = {},
      query = null,
      auth = true,
      skipAuthRedirect = false,
      signal = undefined,
    } = options;

    const url = this.buildUrl(path, query);
    const requestHeaders = {
      Accept: 'application/json',
      ...headers,
    };

    if (auth && typeof Storage !== 'undefined' && typeof Storage.getAccessToken === 'function') {
      const token = Storage.getAccessToken();
      if (token && !requestHeaders.Authorization && !requestHeaders.authorization) {
        requestHeaders.Authorization = `Bearer ${token}`;
      }
    }

    let requestBody = body;
    if (
      body !== undefined &&
      body !== null &&
      typeof body === 'object' &&
      !(typeof FormData !== 'undefined' && body instanceof FormData) &&
      !(typeof Blob !== 'undefined' && body instanceof Blob)
    ) {
      requestBody = JSON.stringify(body);
      if (!requestHeaders['Content-Type'] && !requestHeaders['content-type']) {
        requestHeaders['Content-Type'] = 'application/json';
      }
    }

    let response;
    try {
      response = await fetch(url, {
        method: method.toUpperCase(),
        headers: requestHeaders,
        body: requestBody,
        signal,
      });
    } catch {
      throw new APIError(
        'Unable to reach the server. Please check your connection.',
        { status: 0, isNetworkError: true }
      );
    }

    if (response.status === 204) {
      return null;
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch {
      rawText = '';
    }

    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const detail =
        parsed && typeof parsed === 'object' && 'detail' in parsed
          ? parsed.detail
          : null;
      const message = this._extractErrorMessage(parsed, response.status);

      if (
        response.status === 401 &&
        !skipAuthRedirect &&
        !this._isAuthEntryPath(path)
      ) {
        this.handleUnauthorized();
      }

      throw new APIError(message, {
        status: response.status,
        detail,
      });
    }

    if (!rawText) {
      return null;
    }

    return parsed;
  }

  static get(path, options = {}) {
    return this.request(path, { ...options, method: 'GET' });
  }

  static post(path, body = undefined, options = {}) {
    return this.request(path, { ...options, method: 'POST', body });
  }

  static patch(path, body = undefined, options = {}) {
    return this.request(path, { ...options, method: 'PATCH', body });
  }

  static delete(path, options = {}) {
    return this.request(path, { ...options, method: 'DELETE' });
  }

  static showToast(message, type = 'info') {
    if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
    const event = new CustomEvent('showToast', {
      detail: { message: String(message ?? ''), type },
    });
    window.dispatchEvent(event);
  }

  // -------------------------------------------------------------------------
  // Auth & Profile API methods (Phase 2)
  // -------------------------------------------------------------------------
  static signup({ email, password, display_name }) {
    return this.post(
      '/v1/auth/signup',
      { email, password, display_name },
      { auth: false, skipAuthRedirect: true }
    );
  }

  static login(email, password) {
    return this.post(
      '/v1/auth/login',
      { email, password },
      { auth: false, skipAuthRedirect: true }
    );
  }

  static getMe(options = {}) {
    return this.get('/v1/auth/me', options);
  }

  static getMyProfile(options = {}) {
    return this.get('/v1/profile/me', options);
  }

  static createProfile({ username, display_name }) {
    return this.post('/v1/profile', { username, display_name });
  }

  // -------------------------------------------------------------------------
  // Mood Tracking API methods (Phase 4)
  // -------------------------------------------------------------------------
  static createMood({ mood, intensity = undefined, notes = undefined, recorded_at = undefined }) {
    const payload = { mood };
    if (intensity !== undefined) payload.intensity = intensity;
    if (notes !== undefined) payload.notes = notes;
    if (recorded_at !== undefined) payload.recorded_at = recorded_at;
    return this.post('/v1/moods', payload);
  }

  static listMoods({ limit = 50, offset = 0 } = {}) {
    return this.get('/v1/moods', { query: { limit, offset } });
  }

  static getMood(moodId) {
    return this.get(`/v1/moods/${encodeURIComponent(moodId)}`);
  }

  static updateMood(moodId, changes) {
    return this.patch(`/v1/moods/${encodeURIComponent(moodId)}`, changes);
  }

  static deleteMood(moodId) {
    return this.delete(`/v1/moods/${encodeURIComponent(moodId)}`);
  }

  // -------------------------------------------------------------------------
  // Journal API methods (Phase 5)
  // -------------------------------------------------------------------------
  static createJournalEntry({
    content,
    title = undefined,
    mood = undefined,
    tags = undefined,
    entry_date = undefined,
  }) {
    const payload = { content };
    if (title !== undefined) payload.title = title;
    if (mood !== undefined) payload.mood = mood;
    if (tags !== undefined) payload.tags = tags;
    if (entry_date !== undefined) payload.entry_date = entry_date;
    return this.post('/v1/journal', payload);
  }

  static listJournalEntries({ limit = 50, offset = 0 } = {}) {
    return this.get('/v1/journal', { query: { limit, offset } });
  }

  static getJournalEntry(entryId) {
    return this.get(`/v1/journal/${encodeURIComponent(entryId)}`);
  }

  static updateJournalEntry(entryId, changes) {
    return this.patch(`/v1/journal/${encodeURIComponent(entryId)}`, changes);
  }

  static deleteJournalEntry(entryId) {
    return this.delete(`/v1/journal/${encodeURIComponent(entryId)}`);
  }

  // -------------------------------------------------------------------------
  // Social Feed & Likes API methods (Phase 6)
  // -------------------------------------------------------------------------
  static createPost({ content }) {
    return this.post('/v1/posts', { content });
  }

  static listPosts({ limit = 20, offset = 0 } = {}) {
    return this.get('/v1/posts', { query: { limit, offset } });
  }

  static getPost(postId) {
    return this.get(`/v1/posts/${encodeURIComponent(postId)}`);
  }

  static updatePost(postId, { content }) {
    return this.patch(`/v1/posts/${encodeURIComponent(postId)}`, { content });
  }

  static deletePost(postId) {
    return this.delete(`/v1/posts/${encodeURIComponent(postId)}`);
  }

  static likePost(postId) {
    return this.post(`/v1/posts/${encodeURIComponent(postId)}/like`);
  }

  static unlikePost(postId) {
    return this.delete(`/v1/posts/${encodeURIComponent(postId)}/like`);
  }

  // -------------------------------------------------------------------------
  // Sessions & Registrations API methods (Phase 7)
  // -------------------------------------------------------------------------
  static listSessions({
    limit = 20,
    offset = 0,
    category = undefined,
    upcoming_only = false,
  } = {}) {
    const query = { limit, offset, upcoming_only: Boolean(upcoming_only) };
    if (typeof category === 'string' && category.trim()) {
      query.category = category.trim();
    }
    return this.get('/v1/sessions', { query });
  }

  static getSession(sessionId) {
    return this.get(`/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  static listMyRegistrations({ limit = 50, offset = 0 } = {}) {
    return this.get('/v1/sessions/registrations/me', { query: { limit, offset } });
  }

  static registerForSession(sessionId) {
    return this.post(`/v1/sessions/${encodeURIComponent(sessionId)}/register`);
  }

  static unregisterFromSession(sessionId) {
    return this.delete(`/v1/sessions/${encodeURIComponent(sessionId)}/register`);
  }

  // -------------------------------------------------------------------------
  // Wellbeing AI API methods (Phase 10)
  // -------------------------------------------------------------------------
  static getAIStatus() {
    return this.get('/v1/ai/status');
  }

  static getMoodInsights({
    limit = 30,
    include_notes = false,
    allow_external_ai = false,
  } = {}) {
    return this.post('/v1/ai/mood-insights', {
      limit,
      include_notes: Boolean(include_notes),
      allow_external_ai: Boolean(allow_external_ai),
    });
  }

  static getJournalReflection({ entry_id, consent_external_ai = false }) {
    return this.post('/v1/ai/journal-reflection', {
      entry_id,
      consent_external_ai: Boolean(consent_external_ai),
    });
  }
}
