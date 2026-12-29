// Main App Entry Point, Startup Auth Validation & Profile Onboarding

const AppAuth = {
  _bootstrapPromise: null,
  _profileCheckPromise: null,
  // 'unknown' | 'missing' | 'ready'
  profileStatus: 'unknown',

  resetState() {
    this.profileStatus = 'unknown';
  },

  mapProfileToUser(profile, authUser = null) {
    const existing = Storage.getUser() || {};
    const displayName =
      (profile && profile.display_name) ||
      (authUser && authUser.display_name) ||
      existing.display_name ||
      '';
    return {
      id: (profile && profile.id) || (authUser && authUser.id) || existing.id || '',
      username: (profile && profile.username) || '',
      display_name: displayName,
      name: displayName,
      avatar_url: (profile && profile.avatar_url) || null,
      profilePic: (profile && profile.avatar_url) || 'default.jpg',
      bio: (profile && profile.bio) || '',
      tags: Array.isArray(profile && profile.tags) ? profile.tags : [],
      email: (authUser && authUser.email) || existing.email || null,
      email_confirmed:
        authUser && typeof authUser.email_confirmed === 'boolean'
          ? authUser.email_confirmed
          : Boolean(existing.email_confirmed),
      created_at: (profile && profile.created_at) || null,
      updated_at: (profile && profile.updated_at) || null,
    };
  },

  renderRetryState({ title, message, onRetry }) {
    const appEl = document.querySelector('#app');
    if (!appEl) return;

    appEl.innerHTML = '';

    const container = createElement('div', 'auth-page');
    container.appendChild(createElement('div', 'auth-decoration-tr'));
    container.appendChild(createElement('div', 'auth-decoration-bl'));

    const card = createElement('div', 'auth-card');
    const logoRow = createElement('div', '');
    logoRow.style.cssText = 'display:flex;align-items:center;gap:0.5rem;margin-bottom:1.5rem;';
    logoRow.appendChild(createElement('span', 'header__brand-text', 'MindSpace'));

    const heading = createElement('h1', '', title || 'Connection Issue');
    const subtitle = createElement(
      'p',
      'auth-subtitle',
      message || 'We could not reach the server. Please try again.'
    );

    let isRetrying = false;
    const retryBtn = createElement('button', 'btn btn-primary w-full', 'Retry');
    retryBtn.type = 'button';
    retryBtn.style.cssText = 'justify-content:center;padding:0.65rem;';
    retryBtn.onclick = async () => {
      if (isRetrying) return;
      isRetrying = true;
      retryBtn.disabled = true;
      retryBtn.textContent = 'Retrying...';
      try {
        await onRetry();
      } finally {
        isRetrying = false;
        retryBtn.disabled = false;
        retryBtn.textContent = 'Retry';
      }
    };

    const signOutBtn = createElement('button', 'btn btn-ghost w-full mt-2', 'Sign Out');
    signOutBtn.type = 'button';
    signOutBtn.style.cssText = 'justify-content:center;';
    signOutBtn.onclick = () => {
      this.resetState();
      Storage.logout();
      Router.init('#app');
      Router.navigate('/login');
    };

    card.appendChild(logoRow);
    card.appendChild(heading);
    card.appendChild(subtitle);
    card.appendChild(retryBtn);
    card.appendChild(signOutBtn);
    container.appendChild(card);
    appEl.appendChild(container);
  },

  async completePostAuthNavigation(authUser = null, targetRoute = '/home') {
    if (this._profileCheckPromise) return this._profileCheckPromise;

    const destination =
      targetRoute &&
      !Router.publicRoutes.has(targetRoute) &&
      targetRoute !== '/onboarding'
        ? targetRoute
        : '/home';

    this._profileCheckPromise = (async () => {
      try {
        const profile = await API.getMyProfile();
        if (profile && profile.id && profile.username) {
          this.profileStatus = 'ready';
          Storage.setUser(this.mapProfileToUser(profile, authUser));
          Router.navigate(destination);
          return { status: 'ready', profile };
        }
        throw new APIError('Unexpected profile response from server.', { status: 502 });
      } catch (err) {
        if (err && err.status === 404) {
          this.profileStatus = 'missing';
          Router.navigate('/onboarding');
          return { status: 'onboarding' };
        }
        if (err && err.status === 401) {
          this.resetState();
          return { status: 'unauthorized' };
        }

        // Transient network/5xx error: preserve session, do NOT route to onboarding.
        const message =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to load your profile right now. Please try again.';
        API.showToast(message, 'error');
        this.renderRetryState({
          title: 'Unable to Load Profile',
          message,
          onRetry: () => this.completePostAuthNavigation(authUser, destination),
        });
        return { status: 'error', error: err };
      } finally {
        this._profileCheckPromise = null;
      }
    })();

    return this._profileCheckPromise;
  },

  async bootstrap() {
    if (this._bootstrapPromise) return this._bootstrapPromise;

    this._bootstrapPromise = (async () => {
      const requestedRoute = Router.normalizeHash();

      if (!Storage.isLoggedIn()) {
        this.resetState();
        Router.init('#app');
        if (!Router.publicRoutes.has(requestedRoute)) {
          Router.navigate('/login');
        }
        return { status: 'unauthenticated' };
      }

      // Mount loader while validating stored token against /v1/auth/me
      const appEl = document.querySelector('#app');
      if (appEl) {
        appEl.innerHTML = '';
        appEl.appendChild(Loader());
      }

      try {
        const authUser = await API.getMe();
        if (!authUser || !authUser.id) {
          throw new APIError('Invalid session response.', { status: 502 });
        }

        Storage.setUser({
          ...(Storage.getUser() || {}),
          id: authUser.id,
          email: authUser.email || null,
          name: authUser.display_name || '',
          display_name: authUser.display_name || '',
          email_confirmed: Boolean(authUser.email_confirmed),
        });

        Router.appContainer = document.querySelector('#app');
        if (!Router._initialized) {
          Router._initialized = true;
          window.addEventListener('hashchange', () => Router.navigate());
        }

        const preferred =
          requestedRoute === '/' || Router.publicRoutes.has(requestedRoute)
            ? '/home'
            : requestedRoute;

        return await this.completePostAuthNavigation(authUser, preferred);
      } catch (err) {
        if (err && err.status === 401) {
          this.resetState();
          Router.init('#app');
          return { status: 'unauthorized' };
        }

        // Transient network/5xx error: preserve session and do NOT render protected routes.
        const message =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to verify your session right now. Please try again.';
        API.showToast(message, 'error');
        this.renderRetryState({
          title: 'Unable to Verify Session',
          message,
          onRetry: () => this.bootstrap(),
        });
        return { status: 'error', error: err };
      } finally {
        this._bootstrapPromise = null;
      }
    })();

    return this._bootstrapPromise;
  },
};

// Profile Onboarding Page (#/onboarding)
function OnboardingPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const storedUser = Storage.getUser() || {};

  const container = createElement('div', 'auth-page');
  container.appendChild(createElement('div', 'auth-decoration-tr'));
  container.appendChild(createElement('div', 'auth-decoration-bl'));

  const card = createElement('div', 'auth-card');

  const logoRow = createElement('div', '');
  logoRow.style.cssText = 'display:flex;align-items:center;gap:0.5rem;margin-bottom:1.5rem;';
  logoRow.appendChild(createElement('span', 'header__brand-text', 'MindSpace'));

  const heading = createElement('h1', '', 'Complete Your Profile');
  const subtitle = createElement(
    'p',
    'auth-subtitle',
    'Choose a username and display name to get started'
  );

  const form = createElement('form', '');
  form.noValidate = true;

  const usernameField = FormInput(
    'Username',
    'text',
    '3-30 chars (letters, numbers, _ or .)',
    'onboarding-username'
  );
  const displayNameField = FormInput(
    'Display Name',
    'text',
    'How should we address you?',
    'onboarding-display-name'
  );
  displayNameField.input.value = storedUser.display_name || storedUser.name || '';

  const errorBanner = createElement('p', 'hidden', '');
  errorBanner.style.cssText = 'color:var(--danger);font-size:0.85rem;margin-bottom:0.75rem;';

  const submitBtn = createElement('button', 'btn btn-primary w-full', 'Continue');
  submitBtn.type = 'submit';
  submitBtn.style.cssText = 'justify-content:center;padding:0.65rem;';

  const signOutBtn = createElement('button', 'btn btn-ghost w-full mt-2', 'Sign Out');
  signOutBtn.type = 'button';
  signOutBtn.style.cssText = 'justify-content:center;';
  signOutBtn.onclick = () => {
    AppAuth.resetState();
    Storage.logout();
    Router.navigate('/login');
  };

  let isSubmitting = false;

  const setLoading = (loading) => {
    isSubmitting = loading;
    submitBtn.disabled = loading;
    submitBtn.textContent = '';
    if (loading) {
      const spinner = createElement('span', 'loader');
      spinner.style.cssText = 'width:1rem;height:1rem;border-width:2px;margin-right:0.5rem;';
      submitBtn.appendChild(spinner);
      submitBtn.appendChild(document.createTextNode('Saving profile...'));
    } else {
      submitBtn.textContent = 'Continue';
    }
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const username = usernameField.input.value.trim();
    const displayName = displayNameField.input.value.trim();

    errorBanner.classList.add('hidden');
    errorBanner.textContent = '';

    if (!/^[A-Za-z0-9_.]{3,30}$/.test(username)) {
      const msg =
        'Username must be 3-30 characters using only letters, numbers, underscores, or periods.';
      errorBanner.textContent = msg;
      errorBanner.classList.remove('hidden');
      API.showToast(msg, 'error');
      return;
    }

    if (!displayName || displayName.length > 100) {
      const msg = 'Display name must be between 1 and 100 characters.';
      errorBanner.textContent = msg;
      errorBanner.classList.remove('hidden');
      API.showToast(msg, 'error');
      return;
    }

    setLoading(true);
    try {
      const profile = await API.createProfile({
        username,
        display_name: displayName,
      });

      if (!profile || !profile.id || !profile.username) {
        throw new APIError('Unexpected response while creating profile.', { status: 502 });
      }

      AppAuth.profileStatus = 'ready';
      Storage.setUser(AppAuth.mapProfileToUser(profile, storedUser));
      API.showToast('Profile created!', 'success');
      Router.navigate('/home');
    } catch (err) {
      const normalizedMsg =
        err && typeof err.message === 'string' ? err.message.trim().toLowerCase() : '';
      if (err && err.status === 409 && normalizedMsg.includes('profile already exists')) {
        // Backend confirmed this user already has a profile; recover by fetching it.
        await AppAuth.completePostAuthNavigation(storedUser, '/home');
        return;
      }
      const message =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to save profile. Please try again.';
      errorBanner.textContent = message;
      errorBanner.classList.remove('hidden');
      API.showToast(message, 'error');
      setLoading(false);
    }
  };

  form.appendChild(usernameField.container);
  form.appendChild(displayNameField.container);
  form.appendChild(errorBanner);
  form.appendChild(submitBtn);
  form.appendChild(signOutBtn);

  card.appendChild(logoRow);
  card.appendChild(heading);
  card.appendChild(subtitle);
  card.appendChild(form);

  container.appendChild(card);
  return container;
}

Router.register('/onboarding', OnboardingPage);

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    AppAuth.bootstrap();
  });
}
