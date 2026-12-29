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

// Header Component
function Header() {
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
    Router.navigate('/home');
  };
  const logoImg = createElement('img', 'header__logo-img', '', {
    src: '../public/Logo.svg',
    alt: 'MindSpace',
  });
  const logoText = createElement('span', 'header__brand-text', 'MindSpace');
  logoLink.appendChild(logoImg);
  logoLink.appendChild(logoText);

  // Center: Navigation (kept minimal and centered like the screenshot)
  const nav = createElement('div', 'header__nav');

  const feedLink = createElement('a', 'header__link', 'Feed');
  feedLink.onclick = () => Router.navigate('/home');
  const moodsLink = createElement('a', 'header__link', 'Moods');
  moodsLink.onclick = () => Router.navigate('/moods');
  const eventsLink = createElement('a', 'header__link', 'Events');
  eventsLink.onclick = () => Router.navigate('/events');
  const resourcesLink = createElement('a', 'header__link', 'Resources');
  resourcesLink.onclick = () => Router.navigate('/resources');

  nav.appendChild(feedLink);
  nav.appendChild(moodsLink);
  nav.appendChild(eventsLink);
  nav.appendChild(resourcesLink);

  // Right: Journal link + Profile link + hamburger/menu button
  const right = createElement('div', 'header__right');
  right.style.position = 'relative';

  const journalLink = createElement('a', 'header__journal-link', '');
  journalLink.onclick = () => Router.navigate('/journal');
  const journalText = createElement('span', '', 'My Journal');
  journalLink.appendChild(journalText);

  const profileLink = createElement('a', 'header__profile-link', 'My Profile');
  profileLink.onclick = () => Router.navigate('/profile');

  const hamburger = createElement('button', 'header__hamburger', '');
  hamburger.type = 'button';
  hamburger.setAttribute('aria-label', 'Open menu');
  hamburger.appendChild(createElement('span', 'hamburger-icon', '☰'));

  const dropdown = createElement('div', 'dropdown-menu hidden');
  const logoutBtn = createElement('button', '', 'Sign Out');
  logoutBtn.type = 'button';
  logoutBtn.onclick = () => {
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
    e.stopPropagation();
    dropdown.classList.toggle('hidden');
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
