// MindSpace Runtime Frontend Configuration
//
// How to configure production after deploying the FastAPI backend on Render:
//   Set `PRODUCTION_API_URL` below to your exact Render HTTPS service URL
//   (for example: 'https://mindspace-api.onrender.com', with no trailing slash).
//   Never place Supabase keys, service-role keys, or other secrets in this file.

(function initMindSpaceConfig(globalScope) {
  const LOCAL_API_URL = 'http://127.0.0.1:8000';

  // Enter your deployed Render backend HTTPS URL here before deploying to Cloudflare Pages.
  // Example: const PRODUCTION_API_URL = 'https://mindspace-api.onrender.com';
  const PRODUCTION_API_URL = '';

  const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);

  function isLocalEnvironment(loc) {
    if (!loc) return true;
    if (loc.protocol === 'file:') return true;
    const host = String(loc.hostname || '').trim().toLowerCase();
    return LOCAL_HOSTNAMES.has(host);
  }

  function validateApiUrl(rawUrl, { requireHttps = false } = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      throw new Error(
        'MindSpace configuration error: API URL is not configured for production. ' +
          'Set PRODUCTION_API_URL in js/config.js (or window.MINDSPACE_API_URL) to your Render HTTPS URL.'
      );
    }

    const trimmed = rawUrl.trim().replace(/\/+$/, '');
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      throw new Error(`MindSpace configuration error: Invalid API URL "${trimmed}".`);
    }

    if (parsed.username || parsed.password) {
      throw new Error('MindSpace configuration error: API URL must not contain embedded credentials.');
    }

    if (requireHttps && parsed.protocol !== 'https:') {
      throw new Error(
        `MindSpace configuration error: Production API URL must use https:// (received "${parsed.protocol}").`
      );
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(
        `MindSpace configuration error: Unsupported API URL protocol "${parsed.protocol}".`
      );
    }

    if (parsed.pathname && parsed.pathname !== '/') {
      throw new Error(
        'MindSpace configuration error: API URL must be an origin without a path suffix.'
      );
    }

    if (parsed.search || parsed.hash) {
      throw new Error(
        'MindSpace configuration error: API URL must not include query parameters or hash fragments.'
      );
    }

    return parsed.origin;
  }

  function resolveApiUrl({ locationObj, explicitUrl, productionUrl } = {}) {
    const loc =
      locationObj !== undefined
        ? locationObj
        : globalScope && globalScope.location
          ? globalScope.location
          : null;
    const local = isLocalEnvironment(loc);

    const preconfigured =
      explicitUrl !== undefined
        ? explicitUrl
        : globalScope && typeof globalScope.MINDSPACE_API_URL === 'string'
          ? globalScope.MINDSPACE_API_URL
          : '';

    if (preconfigured && preconfigured.trim()) {
      return validateApiUrl(preconfigured, { requireHttps: !local });
    }

    if (local) {
      return LOCAL_API_URL;
    }

    const prodCandidate = productionUrl !== undefined ? productionUrl : PRODUCTION_API_URL;
    return validateApiUrl(prodCandidate, { requireHttps: true });
  }

  const configApi = {
    LOCAL_API_URL,
    PRODUCTION_API_URL,
    isLocalEnvironment,
    validateApiUrl,
    resolveApiUrl,
  };

  if (globalScope) {
    globalScope.MindSpaceConfig = configApi;
    globalScope.MINDSPACE_API_URL = resolveApiUrl();
  }
})(typeof window !== 'undefined' ? window : globalThis);
