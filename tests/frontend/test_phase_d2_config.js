const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_SRC = fs.readFileSync(path.join(ROOT, 'js/config.js'), 'utf8');
const API_SRC = fs.readFileSync(path.join(ROOT, 'js/api.js'), 'utf8');

function loadConfig({ location = { protocol: 'http:', hostname: 'localhost' }, preApiUrl } = {}) {
  const windowObj = { location };
  if (preApiUrl !== undefined) {
    windowObj.MINDSPACE_API_URL = preApiUrl;
  }
  const sandbox = { window: windowObj, URL, URLSearchParams, console };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(CONFIG_SRC, ctx);
  vm.runInContext(API_SRC, ctx);
  const exports = vm.runInContext('({ API })', ctx);
  return { windowObj, API: exports.API };
}

test('local development defaults cleanly to http://127.0.0.1:8000', () => {
  const { windowObj, API } = loadConfig({
    location: { protocol: 'http:', hostname: 'localhost' },
  });
  assert.equal(windowObj.MINDSPACE_API_URL, 'http://127.0.0.1:8000');
  assert.equal(API.getBaseURL(), 'http://127.0.0.1:8000');
});

test('production accepts valid HTTPS URL and strips trailing slash', () => {
  const { windowObj, API } = loadConfig({
    location: { protocol: 'https:', hostname: 'mindspace.pages.dev' },
    preApiUrl: 'https://mindspace-api.onrender.com/',
  });
  assert.equal(windowObj.MINDSPACE_API_URL, 'https://mindspace-api.onrender.com');
  assert.equal(API.getBaseURL(), 'https://mindspace-api.onrender.com');
});

test('production rejects missing, HTTP, malformed, credentialed, or path-suffixed API URLs', () => {
  const prodLoc = { protocol: 'https:', hostname: 'mindspace.pages.dev' };

  assert.throws(
    () => loadConfig({ location: prodLoc }),
    /API URL is not configured for production/
  );
  assert.throws(
    () => loadConfig({ location: prodLoc, preApiUrl: 'http://mindspace-api.onrender.com' }),
    /must use https:\/\//
  );
  assert.throws(
    () => loadConfig({ location: prodLoc, preApiUrl: 'not-a-url' }),
    /Invalid API URL/
  );
  assert.throws(
    () => loadConfig({ location: prodLoc, preApiUrl: 'https://user:pass@mindspace-api.onrender.com' }),
    /embedded credentials/
  );
  assert.throws(
    () => loadConfig({ location: prodLoc, preApiUrl: 'https://mindspace-api.onrender.com/v1' }),
    /without a path suffix/
  );
});

test('all static assets referenced in frontend exist on disk', () => {
  const requiredAssets = [
    'public/favicon.ico',
    'public/Logo.svg',
    'public/SharingPeople.svg',
    'public/threePeople.svg',
    'public/default.jpg',
    'public/singlePersonFlipped.svg',
  ];
  for (const rel of requiredAssets) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing static asset: ${rel}`);
  }
});
