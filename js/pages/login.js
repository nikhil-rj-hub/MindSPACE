// Login Page
function LoginPage() {
  const container = createElement('div', 'auth-page auth-page--login');

  const decorTR = createElement('div', 'auth-decoration-tr');
  const decorBL = createElement('div', 'auth-decoration-bl');
  container.appendChild(decorTR);
  container.appendChild(decorBL);

  let diamondBg = null;
  if (typeof LoginDiamondBackground !== 'undefined') {
    diamondBg = new LoginDiamondBackground(container);
    container._cleanup = () => {
      diamondBg.destroy();
    };
  }

  const card = createElement('div', 'auth-card');

  // Logo
  const logoRow = createElement('div', '');
  logoRow.style.cssText = 'display:flex;align-items:center;gap:0.5rem;margin-bottom:1.5rem;';
  const logoText = createElement('span', 'header__brand-text', 'MindSpace');
  logoRow.appendChild(logoText);

  const heading = createElement('h1', '', 'Welcome Back!');
  const subtitle = createElement('p', 'auth-subtitle', 'Sign in to continue to MindSpace');

  const form = createElement('form', '');
  form.noValidate = true;

  const emailField = FormInput('Email', 'email', 'Enter your email', 'email');
  emailField.input.autocomplete = 'email';
  const passwordField = FormInput('Password', 'password', 'Enter your password', 'password');
  passwordField.input.autocomplete = 'current-password';

  // Toggle visibility
  const toggleBtn = createElement('button', 'btn btn-ghost btn-small', '👁 Show Password');
  toggleBtn.type = 'button';
  toggleBtn.style.marginBottom = '0.75rem';
  toggleBtn.onclick = () => {
    const input = passwordField.input;
    if (input.type === 'password') {
      input.type = 'text';
      toggleBtn.textContent = '👁 Hide Password';
    } else {
      input.type = 'password';
      toggleBtn.textContent = '👁 Show Password';
    }
  };

  const errorBanner = createElement('p', 'hidden', '');
  errorBanner.style.cssText = 'color:var(--danger);font-size:0.85rem;margin-bottom:0.75rem;';

  const submitBtn = createElement('button', 'btn btn-primary w-full', 'Sign In');
  submitBtn.type = 'submit';
  submitBtn.style.justifyContent = 'center';
  submitBtn.style.padding = '0.65rem';

  let isSubmitting = false;

  const setLoading = (loading) => {
    isSubmitting = loading;
    submitBtn.disabled = loading;
    submitBtn.textContent = '';
    if (loading) {
      const spinner = createElement('span', 'loader');
      spinner.style.cssText = 'width:1rem;height:1rem;border-width:2px;margin-right:0.5rem;';
      submitBtn.appendChild(spinner);
      submitBtn.appendChild(document.createTextNode('Signing in...'));
    } else {
      submitBtn.textContent = 'Sign In';
    }
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const email = emailField.input.value.trim().toLowerCase();
    const password = passwordField.input.value;

    errorBanner.classList.add('hidden');
    errorBanner.textContent = '';

    if (!email || !password) {
      const msg = 'Please enter your email and password.';
      errorBanner.textContent = msg;
      errorBanner.classList.remove('hidden');
      API.showToast(msg, 'error');
      return;
    }

    setLoading(true);
    try {
      const response = await API.login(email, password);
      const accessToken = response?.session?.access_token;
      const authUser = response?.user;

      if (!accessToken || !authUser || !authUser.id) {
        throw new APIError('Unexpected response from authentication server.', { status: 502 });
      }

      Storage.setSession(response.session, {
        id: authUser.id,
        email: authUser.email || email,
        name: authUser.display_name || '',
        display_name: authUser.display_name || '',
        email_confirmed: Boolean(authUser.email_confirmed),
      });

      const verifiedUser = await API.getMe({ skipAuthRedirect: true });
      if (verifiedUser && verifiedUser.id) {
        Storage.setUser({
          ...Storage.getUser(),
          id: verifiedUser.id,
          email: verifiedUser.email || email,
          name: verifiedUser.display_name || '',
          display_name: verifiedUser.display_name || '',
          email_confirmed: Boolean(verifiedUser.email_confirmed),
        });
      }

      API.showToast('Welcome back!', 'success');
      await AppAuth.completePostAuthNavigation(verifiedUser || authUser, '/home');
    } catch (err) {
      Storage.clearSession();
      const message =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to sign in. Please try again.';
      errorBanner.textContent = message;
      errorBanner.classList.remove('hidden');
      API.showToast(message, 'error');
      setLoading(false);
    }
  };

  const signupLink = createElement('p', 'text-center mt-4');
  signupLink.style.fontSize = '0.875rem';
  signupLink.style.color = 'var(--text-secondary)';
  signupLink.appendChild(document.createTextNode("Don't have an account? "));
  const signupAnchor = createElement('a', '', 'Sign Up', { href: '#/signup' });
  signupAnchor.style.cssText = 'color:var(--primary);font-weight:600;';
  signupLink.appendChild(signupAnchor);

  form.appendChild(emailField.container);
  form.appendChild(passwordField.container);
  form.appendChild(toggleBtn);
  form.appendChild(errorBanner);
  form.appendChild(submitBtn);

  card.appendChild(logoRow);
  card.appendChild(heading);
  card.appendChild(subtitle);
  card.appendChild(form);
  card.appendChild(signupLink);

  container.appendChild(card);
  return container;
}

Router.register('/login', LoginPage);
