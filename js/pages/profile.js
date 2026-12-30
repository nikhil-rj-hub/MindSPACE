// Profile Page
function ProfilePage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const main = createElement('div', 'page-body profile-page-body');

  container.appendChild(main);

  let isLoading = false;
  const isOnProfileRoute = () => Storage.isLoggedIn() && Router.current() === '/profile';

  const isSafeAvatarUrl = (url) =>
    typeof url === 'string' && /^https:\/\/[^\s]+$/.test(url.trim());

  const formatMemberSince = (isoString) => {
    if (typeof isoString !== 'string' || !isoString.trim()) return 'Unavailable';
    const parsed = new Date(isoString);
    if (Number.isNaN(parsed.getTime())) return 'Unavailable';
    return parsed.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  };

  const renderLoading = () => {
    main.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.appendChild(Loader());
    const label = createElement('p', 'text-secondary', 'Loading your profile...');
    wrapper.appendChild(label);
    main.appendChild(wrapper);
  };

  const renderError = (message) => {
    main.textContent = '';
    const card = Card('', 'card profile-error-card');

    const title = createElement('h2', '', 'Unable to Load Profile');
    const desc = createElement(
      'p',
      'text-secondary mb-6',
      message || 'We could not load your profile right now. Please try again.'
    );
    const retryBtn = PrimaryButton('Retry', () => loadProfile());
    retryBtn.type = 'button';

    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(retryBtn);
    main.appendChild(card);
  };

  const renderProfile = (profile) => {
    main.textContent = '';

    const titleRow = createElement('div', 'page-title');
    titleRow.appendChild(createElement('span', '', 'My Profile'));
    main.appendChild(titleRow);
    main.appendChild(
      createElement(
        'p',
        'page-subtitle',
        'Your personal MindSpace identity and account details.'
      )
    );

    // Profile Header Card
    const profileHeader = createElement('section', 'profile-header-card', '', {
      'aria-label': 'Profile header',
    });

    // Avatar (https-only URL with local fallback)
    const avatarDiv = createElement('div', 'profile-avatar-wrap');
    const avatarSrc = isSafeAvatarUrl(profile.avatar_url)
      ? profile.avatar_url.trim()
      : '../public/default.jpg';
    const avatar = Avatar(avatarSrc, 'Profile Picture', 'avatar avatar-lg profile-avatar-img');
    avatar.onerror = () => {
      avatar.onerror = null;
      avatar.setAttribute('src', '../public/default.jpg');
    };
    avatarDiv.appendChild(avatar);

    // Profile Identity
    const infoDiv = createElement('div', 'profile-identity');

    const nameH = createElement(
      'div',
      'profile-name',
      profile.display_name || 'Member'
    );
    const usernameP = createElement(
      'div',
      'profile-username',
      `@${profile.username}`
    );
    const bioP = createElement(
      'div',
      'profile-bio',
      profile.bio && profile.bio.trim() ? profile.bio : 'No bio yet.'
    );

    const tagsDiv = createElement('div', 'profile-tags');
    const tags = Array.isArray(profile.tags) ? profile.tags : [];
    if (tags.length > 0) {
      tags.forEach((tag) => {
        tagsDiv.appendChild(Tag(tag));
      });
    } else {
      tagsDiv.appendChild(createElement('span', 'text-secondary text-sm', 'No interests added yet.'));
    }

    infoDiv.appendChild(nameH);
    infoDiv.appendChild(usernameP);
    infoDiv.appendChild(bioP);
    infoDiv.appendChild(tagsDiv);

    profileHeader.appendChild(avatarDiv);
    profileHeader.appendChild(infoDiv);
    main.appendChild(profileHeader);

    // Lower 2-column grid: Personal Information + Honest Activity Status
    const detailsSection = createElement('div', 'profile-details-grid');

    const summaryCard = Card('', 'card');
    summaryCard.appendChild(createElement('h3', 'section-heading', 'Profile Details'));

    const summaryList = createElement('div', 'profile-detail-list');
    const summaryRows = [
      { label: 'Display name', value: profile.display_name || 'Member' },
      { label: 'Username', value: `@${profile.username}` },
      { label: 'Member since', value: formatMemberSince(profile.created_at) },
      { label: 'Interests', value: String(tags.length) },
    ];

    summaryRows.forEach((row) => {
      const rowEl = createElement('div', 'profile-detail-row');
      rowEl.appendChild(createElement('span', 'profile-detail-label', row.label));
      rowEl.appendChild(createElement('span', 'profile-detail-value', row.value));
      summaryList.appendChild(rowEl);
    });

    const editNote = createElement(
      'div',
      'profile-notice-box',
      'Profile editing is not yet available.'
    );

    summaryCard.appendChild(summaryList);
    summaryCard.appendChild(editNote);

    const activityCard = Card('', 'card');
    activityCard.appendChild(createElement('h3', 'section-heading', 'Activity Overview'));
    activityCard.appendChild(
      createElement(
        'p',
        'text-secondary text-sm mb-4',
        'Activity analytics and social stats are not yet available.'
      )
    );

    const shortcuts = createElement('div', 'flex flex-wrap gap-2');
    const moodsBtn = SecondaryButton('Mood Tracker', () => Router.navigate('/moods'));
    moodsBtn.type = 'button';
    moodsBtn.className = 'btn btn-secondary btn-small';
    const journalBtn = SecondaryButton('My Journal', () => Router.navigate('/journal'));
    journalBtn.type = 'button';
    journalBtn.className = 'btn btn-secondary btn-small';
    const sessionsBtn = SecondaryButton('Wellbeing Sessions', () => Router.navigate('/events'));
    sessionsBtn.type = 'button';
    sessionsBtn.className = 'btn btn-secondary btn-small';

    shortcuts.appendChild(moodsBtn);
    shortcuts.appendChild(journalBtn);
    shortcuts.appendChild(sessionsBtn);
    activityCard.appendChild(shortcuts);

    detailsSection.appendChild(summaryCard);
    detailsSection.appendChild(activityCard);
    main.appendChild(detailsSection);
  };

  const loadProfile = async () => {
    if (isLoading) return;
    isLoading = true;
    renderLoading();

    try {
      const profile = await API.getMyProfile();
      if (!isOnProfileRoute()) return;
      if (!profile || !profile.id || !profile.username) {
        throw new APIError('Unexpected profile response from server.', { status: 502 });
      }

      if (typeof AppAuth !== 'undefined' && AppAuth) {
        AppAuth.profileStatus = 'ready';
        Storage.setUser(AppAuth.mapProfileToUser(profile));
      } else {
        Storage.setUser({
          ...profile,
          name: profile.display_name,
          profilePic: profile.avatar_url || 'default.jpg',
        });
      }

      renderProfile(profile);
    } catch (err) {
      if (err && err.status === 401) {
        if (typeof AppAuth !== 'undefined' && AppAuth) {
          AppAuth.resetState();
        }
        return;
      }
      if (!isOnProfileRoute()) return;
      if (err && err.status === 404) {
        if (typeof AppAuth !== 'undefined' && AppAuth) {
          AppAuth.profileStatus = 'missing';
        }
        API.showToast('Please complete your profile to continue.', 'info');
        Router.navigate('/onboarding');
        return;
      }

      const message =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load your profile. Please try again.';
      API.showToast(message, 'error');
      renderError(message);
    } finally {
      isLoading = false;
    }
  };

  loadProfile();
  return container;
}

// Register the page
Router.register('/profile', ProfilePage);
