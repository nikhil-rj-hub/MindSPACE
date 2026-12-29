// Signup Page
function SignupPage() {
  const container = createElement('div', 'auth-page');

  const decorTR = createElement('div', 'auth-decoration-tr');
  const decorBL = createElement('div', 'auth-decoration-bl');
  container.appendChild(decorTR);
  container.appendChild(decorBL);

  const card = createElement('div', 'auth-card');

  const logoRow = createElement('div', '');
  logoRow.style.cssText = 'display:flex;align-items:center;gap:0.5rem;margin-bottom:1.5rem;';
  logoRow.appendChild(createElement('span', 'header__brand-text', 'MindSpace'));

  const heading = createElement('h1', '', 'Create Account');
  const subtitle = createElement('p', 'auth-subtitle', 'Join our wellness community today');

  const form = createElement('form', '');
  form.noValidate = true;

  const nameField = FormInput('Display Name', 'text', 'Enter your display name', 'display-name');
  nameField.input.autocomplete = 'name';
  const emailField = FormInput('Email', 'email', 'Enter your email', 'email');
  emailField.input.autocomplete = 'email';
  const passwordField = FormInput(
    'Password',
    'password',
    'At least 8 characters',
    'signup-password'
  );
  passwordField.input.autocomplete = 'new-password';
  const confirmField = FormInput(
    'Confirm Password',
    'password',
    'Confirm your password',
    'confirm-password'
  );
  confirmField.input.autocomplete = 'new-password';

  const termsCheck = createElement('div', 'flex items-center gap-2 mb-4');
  termsCheck.style.marginBottom = '1rem';
  const checkbox = createElement('input', 'form-checkbox', '', { type: 'checkbox', id: 'terms' });
  const termsLabel = createElement('label', '', 'I agree to the Terms of Service');
  termsLabel.setAttribute('for', 'terms');
  termsLabel.style.cssText = 'font-size:0.875rem;color:var(--text-secondary);cursor:pointer;';
  termsCheck.appendChild(checkbox);
  termsCheck.appendChild(termsLabel);

  const statusBanner = createElement('div', 'hidden');
  statusBanner.style.cssText =
    'font-size:0.875rem;padding:0.75rem 1rem;border-radius:var(--radius-sm);margin-bottom:1rem;';

  const submitBtn = createElement('button', 'btn btn-primary w-full', 'Create Account');
  submitBtn.type = 'submit';
  submitBtn.style.cssText = 'justify-content:center;padding:0.65rem;';

  let isSubmitting = false;

  const setLoading = (loading) => {
    isSubmitting = loading;
    submitBtn.disabled = loading;
    submitBtn.textContent = '';
    if (loading) {
      const spinner = createElement('span', 'loader');
      spinner.style.cssText = 'width:1rem;height:1rem;border-width:2px;margin-right:0.5rem;';
      submitBtn.appendChild(spinner);
      submitBtn.appendChild(document.createTextNode('Creating account...'));
    } else {
      submitBtn.textContent = 'Create Account';
    }
  };

  const showBanner = (message, isError = true) => {
    statusBanner.textContent = message;
    statusBanner.style.background = isError ? '#fef2f2' : 'var(--primary-soft)';
    statusBanner.style.color = isError ? 'var(--danger)' : 'var(--primary-dark)';
    statusBanner.style.border = isError
      ? '1px solid #fecaca'
      : '1px solid #bfdbfe';
    statusBanner.classList.remove('hidden');
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const displayName = nameField.input.value.trim();
    const email = emailField.input.value.trim().toLowerCase();
    const password = passwordField.input.value;
    const confirm = confirmField.input.value;

    statusBanner.classList.add('hidden');

    if (!displayName || !email || !password || !confirm) {
      const msg = 'Please fill in all fields.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      const msg = 'Please enter a valid email address.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }
    if (displayName.length > 100) {
      const msg = 'Display name must be at most 100 characters.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }
    if (password.length < 8) {
      const msg = 'Password must be at least 8 characters.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }
    if (password !== confirm) {
      const msg = 'Passwords do not match.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }
    if (!checkbox.checked) {
      const msg = 'Please accept the Terms of Service.';
      showBanner(msg, true);
      API.showToast(msg, 'error');
      return;
    }

    setLoading(true);
    try {
      const response = await API.signup({
        email,
        password,
        display_name: displayName,
      });

      const confirmationRequired =
        Boolean(response?.email_confirmation_required) ||
        !response?.session?.access_token;

      if (confirmationRequired) {
        Storage.clearSession();
        const msg =
          (typeof response?.message === 'string' && response.message) ||
          'Account created! Please verify your email address before signing in.';
        showBanner(msg, false);
        API.showToast('Please verify your email before signing in.', 'success');
        passwordField.input.value = '';
        confirmField.input.value = '';
        setLoading(false);
        return;
      }

      const authUser = response.user || {};
      Storage.setSession(response.session, {
        id: authUser.id,
        email: authUser.email || email,
        name: authUser.display_name || displayName,
        display_name: authUser.display_name || displayName,
        email_confirmed: Boolean(authUser.email_confirmed),
      });

      API.showToast('Account created!', 'success');
      await AppAuth.completePostAuthNavigation(authUser, '/home');
    } catch (err) {
      const message =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to create account. Please try again.';
      showBanner(message, true);
      API.showToast(message, 'error');
      setLoading(false);
    }
  };

  const loginLink = createElement('p', 'text-center mt-4');
  loginLink.style.cssText = 'font-size:0.875rem;color:var(--text-secondary);';
  loginLink.appendChild(document.createTextNode('Already have an account? '));
  const loginAnchor = createElement('a', '', 'Sign In', { href: '#/login' });
  loginAnchor.style.cssText = 'color:var(--primary);font-weight:600;';
  loginLink.appendChild(loginAnchor);

  form.appendChild(nameField.container);
  form.appendChild(emailField.container);
  form.appendChild(passwordField.container);
  form.appendChild(confirmField.container);
  form.appendChild(termsCheck);
  form.appendChild(statusBanner);
  form.appendChild(submitBtn);

  card.appendChild(logoRow);
  card.appendChild(heading);
  card.appendChild(subtitle);
  card.appendChild(form);
  card.appendChild(loginLink);

  container.appendChild(card);
  return container;
}

Router.register('/signup', SignupPage);
