// Reusable Components (XSS-safe by default)

// Safe helper to create DOM elements.
// User-controlled strings are ALWAYS rendered via textContent so HTML/JS cannot execute.
function createElement(tag, className = '', text = '', attributes = {}) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined && text !== '') {
    el.textContent = String(text);
  }
  Object.keys(attributes).forEach((key) => {
    el.setAttribute(key, attributes[key]);
  });
  return el;
}

// Explicit helper ONLY for trusted, static developer-authored markup (e.g. icons).
// NEVER pass user-generated or backend-supplied strings to this function.
function setTrustedStaticHTML(element, staticHtml) {
  element.innerHTML = staticHtml;
  return element;
}

// Shared singleton outside-click / Escape handler for the header dropdown
// so mounting Header() across route navigations never leaks document listeners.
let _activeHeaderMenu = null;
let _headerMenuListenersBound = false;

function _closeActiveHeaderMenu() {
  if (!_activeHeaderMenu) return;
  const { dropdown, hamburger } = _activeHeaderMenu;
  if (dropdown && dropdown.classList) dropdown.classList.add('hidden');
  if (hamburger && typeof hamburger.setAttribute === 'function') {
    hamburger.setAttribute('aria-expanded', 'false');
  }
  _activeHeaderMenu = null;
}

function _ensureHeaderMenuListeners() {
  if (_headerMenuListenersBound || typeof document === 'undefined') return;
  if (typeof document.addEventListener !== 'function') return;
  _headerMenuListenersBound = true;

  document.addEventListener('click', (e) => {
    if (!_activeHeaderMenu) return;
    const target = e && e.target;
    const { container } = _activeHeaderMenu;
    if (container && typeof container.contains === 'function' && target && container.contains(target)) {
      return;
    }
    _closeActiveHeaderMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (!_activeHeaderMenu) return;
    if (e && e.key === 'Escape') {
      const { hamburger } = _activeHeaderMenu;
      _closeActiveHeaderMenu();
      if (hamburger && typeof hamburger.focus === 'function') {
        hamburger.focus();
      }
    }
  });
}

function _getHeaderCurrentRoute() {
  if (typeof Router !== 'undefined' && Router) {
    if (typeof Router.current === 'function' && Router.current()) {
      return Router.current();
    }
    if (typeof Router.normalizeHash === 'function') {
      return Router.normalizeHash();
    }
  }
  return '/home';
}

function _createNavLink(label, route, className, isActive) {
  const link = createElement('a', isActive ? `${className} active` : className, label, {
    href: `#${route}`,
  });
  if (isActive) {
    link.setAttribute('aria-current', 'page');
  }
  link.onclick = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    _closeActiveHeaderMenu();
    Router.navigate(route);
  };
  return link;
}

// Header Component
function Header() {
  _closeActiveHeaderMenu();
  _ensureHeaderMenuListeners();

  const currentRoute = _getHeaderCurrentRoute();
  const header = createElement('header', 'header');

  // inner wrapper to center header content
  const inner = createElement('div', 'header__inner');

  // Left: Logo (image + brand text, accessible link to #/home)
  const logoLink = createElement('a', 'header__logo', '', {
    href: '#/home',
    'aria-label': 'MindSpace Home',
  });
  logoLink.onclick = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    _closeActiveHeaderMenu();
    Router.navigate('/home');
  };
  const logoImg = createElement('img', 'header__logo-img', '', {
    src: '../public/Logo.svg',
    alt: 'MindSpace',
  });
  const logoText = createElement('span', 'header__brand-text', 'MindSpace');
  logoLink.appendChild(logoImg);
  logoLink.appendChild(logoText);

  // Center: Primary navigation
  const nav = createElement('nav', 'header__nav', '', {
    'aria-label': 'Primary navigation',
  });

  const feedLink = _createNavLink(
    'Feed',
    '/home',
    'header__link',
    currentRoute === '/home' || currentRoute === '/'
  );
  const moodsLink = _createNavLink(
    'Moods',
    '/moods',
    'header__link',
    currentRoute === '/moods'
  );
  const eventsLink = _createNavLink(
    'Events',
    '/events',
    'header__link',
    currentRoute === '/events' || currentRoute.startsWith('/events/')
  );
  const resourcesLink = _createNavLink(
    'Resources',
    '/resources',
    'header__link',
    currentRoute === '/resources'
  );

  nav.appendChild(feedLink);
  nav.appendChild(moodsLink);
  nav.appendChild(eventsLink);
  nav.appendChild(resourcesLink);

  // Right: Journal link + Profile link + hamburger/menu button
  const right = createElement('div', 'header__right');
  right.style.position = 'relative';

  const isJournalActive = currentRoute === '/journal';
  const journalLink = createElement(
    'a',
    isJournalActive ? 'header__journal-link active' : 'header__journal-link',
    '',
    { href: '#/journal' }
  );
  if (isJournalActive) journalLink.setAttribute('aria-current', 'page');
  journalLink.onclick = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    _closeActiveHeaderMenu();
    Router.navigate('/journal');
  };
  const journalText = createElement('span', '', 'My Journal');
  journalLink.appendChild(journalText);

  const profileLink = _createNavLink(
    'My Profile',
    '/profile',
    'header__profile-link',
    currentRoute === '/profile'
  );

  const hamburger = createElement('button', 'header__hamburger', '', {
    'aria-label': 'Open menu',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
  });
  hamburger.type = 'button';
  hamburger.appendChild(createElement('span', 'hamburger-icon', '☰'));

  const dropdown = createElement('div', 'dropdown-menu hidden', '', {
    role: 'menu',
  });
  const logoutBtn = createElement('button', '', 'Sign Out', {
    role: 'menuitem',
  });
  logoutBtn.type = 'button';
  logoutBtn.onclick = () => {
    _closeActiveHeaderMenu();
    dropdown.classList.add('hidden');
    if (typeof AppAuth !== 'undefined' && AppAuth && typeof AppAuth.resetState === 'function') {
      AppAuth.resetState();
    }
    if (typeof Storage !== 'undefined' && typeof Storage.logout === 'function') {
      Storage.logout();
    }
    API.showToast('Signed out', 'info');
    Router.navigate('/login');
  };
  dropdown.appendChild(logoutBtn);

  hamburger.onclick = (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    const willOpen = dropdown.classList.contains('hidden');
    if (willOpen) {
      dropdown.classList.remove('hidden');
      hamburger.setAttribute('aria-expanded', 'true');
      _activeHeaderMenu = { container: right, dropdown, hamburger };
    } else {
      _closeActiveHeaderMenu();
    }
  };

  right.appendChild(journalLink);
  right.appendChild(profileLink);
  right.appendChild(hamburger);
  right.appendChild(dropdown);

  // assemble
  inner.appendChild(logoLink);
  inner.appendChild(nav);
  inner.appendChild(right);

  header.appendChild(inner);

  return header;
}

// Toast Component
let toastContainer = null;
let toastListenerBound = false;

function initToasts() {
  if (typeof document === 'undefined' || !document.body) return;

  if (!toastContainer) {
    toastContainer = createElement('div', 'toast-container');
    toastContainer.style.position = 'fixed';
    toastContainer.style.bottom = '2rem';
    toastContainer.style.right = '2rem';
    toastContainer.style.zIndex = '3000';
    toastContainer.style.maxWidth = '400px';
    document.body.appendChild(toastContainer);
  }

  if (!toastListenerBound && typeof window !== 'undefined') {
    toastListenerBound = true;
    window.addEventListener('showToast', (e) => {
      const detail = (e && e.detail) || {};
      const { message = '', type = 'info' } = detail;
      showToast(message, type);
    });
  }
}

function showToast(message, type = 'info') {
  if (!toastContainer) initToasts();
  if (!toastContainer) return;

  const toast = createElement('div', `toast toast-${type}`, message);
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'fadeOut 0.3s ease forwards';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// Button Components
function Button(text, onClick = null, className = 'btn btn-primary') {
  const btn = createElement('button', className, text);
  if (onClick) btn.onclick = onClick;
  return btn;
}

function PrimaryButton(text, onClick = null) {
  return Button(text, onClick, 'btn btn-primary');
}

function SecondaryButton(text, onClick = null) {
  return Button(text, onClick, 'btn btn-secondary');
}

function DangerButton(text, onClick = null) {
  return Button(text, onClick, 'btn btn-danger');
}

// Form Input
function FormInput(label, type = 'text', placeholder = '', id = '') {
  const group = createElement('div', 'form-group');

  if (label) {
    const labelEl = createElement('label', 'form-label', label);
    if (id) labelEl.setAttribute('for', id);
    group.appendChild(labelEl);
  }

  const input = createElement('input', 'form-input', '', {
    type,
    placeholder,
  });
  if (id) input.id = id;

  group.appendChild(input);
  return { container: group, input };
}

// Card Component (text strings are rendered safely via textContent)
function Card(content, className = 'card') {
  const card = createElement('div', className);
  if (typeof content === 'string') {
    card.textContent = content;
  } else if (content) {
    card.appendChild(content);
  }
  return card;
}

// Loading Spinner
function Loader() {
  const container = createElement('div', 'page-loader');
  const loader = createElement('div', 'loader');
  container.appendChild(loader);
  return container;
}

// Avatar
function Avatar(src, alt = '', className = 'avatar') {
  return createElement('img', className, '', {
    src,
    alt,
  });
}

// Badge
function Badge(text, type = 'primary') {
  return createElement('span', `badge badge-${type}`, text);
}

// Tag
function Tag(text) {
  return createElement('span', 'tag', text);
}

// Initialize toasts on load
initToasts();
