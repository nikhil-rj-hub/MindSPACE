// Profile Page
function ProfilePage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const main = createElement('main', 'page-body');
  main.style.maxWidth = '1200px';
  main.style.margin = '0 auto';
  main.style.paddingTop = '2rem';
  main.style.paddingBottom = '4rem';
  main.style.display = 'block';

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
    const card = Card('', 'card');
    card.style.maxWidth = '520px';
    card.style.margin = '2rem auto';
    card.style.padding = '2rem';
    card.style.textAlign = 'center';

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

    // Profile Header Section
    const profileHeader = createElement('div', 'profile-header');
    profileHeader.style.display = 'grid';
    profileHeader.style.gridTemplateColumns = '150px 1fr';
    profileHeader.style.gap = '2rem';
    profileHeader.style.alignItems = 'start';
    profileHeader.style.marginBottom = '3rem';
    profileHeader.style.paddingBottom = '2rem';
    profileHeader.style.borderBottom = '1px solid var(--border)';

    // Avatar (https-only URL with local fallback)
    const avatarDiv = createElement('div');
    const avatarSrc = isSafeAvatarUrl(profile.avatar_url)
      ? profile.avatar_url.trim()
      : '../public/default.jpg';
    const avatar = Avatar(avatarSrc, 'Profile Picture', 'avatar avatar-lg');
    avatar.style.width = '150px';
    avatar.style.height = '150px';
    avatar.style.borderRadius = '12px';
    avatar.onerror = () => {
      avatar.onerror = null;
      avatar.setAttribute('src', '../public/default.jpg');
    };
    avatarDiv.appendChild(avatar);

    // Profile Info
    const infoDiv = createElement('div');
    infoDiv.style.display = 'flex';
    infoDiv.style.flexDirection = 'column';
    infoDiv.style.gap = '0.75rem';

    const nameH = createElement(
      'div',
      'profile-name',
      profile.display_name || 'Member'
    );
    nameH.style.fontSize = '2rem';
    nameH.style.fontWeight = '600';
    nameH.style.color = 'var(--text-primary)';

    const usernameP = createElement(
      'div',
      'profile-username',
      `@${profile.username}`
    );
    usernameP.style.fontSize = '1rem';
    usernameP.style.color = 'var(--text-secondary)';

    const bioP = createElement(
      'div',
      'profile-bio',
      profile.bio && profile.bio.trim() ? profile.bio : 'No bio yet.'
    );
    bioP.style.fontSize = '1rem';
    bioP.style.color = 'var(--text-primary)';
    bioP.style.lineHeight = '1.6';
    bioP.style.marginTop = '0.5rem';

    const tagsDiv = createElement('div', 'profile-tags');
    tagsDiv.style.display = 'flex';
    tagsDiv.style.gap = '0.5rem';
    tagsDiv.style.flexWrap = 'wrap';
    tagsDiv.style.marginTop = '0.75rem';

    const tags = Array.isArray(profile.tags) ? profile.tags : [];
    if (tags.length > 0) {
      tags.forEach((tag) => {
        tagsDiv.appendChild(Tag(tag));
      });
    } else {
      const emptyTags = createElement('span', 'text-secondary text-sm', 'No interests added yet.');
      tagsDiv.appendChild(emptyTags);
    }

    infoDiv.appendChild(nameH);
    infoDiv.appendChild(usernameP);
    infoDiv.appendChild(bioP);
    infoDiv.appendChild(tagsDiv);

    // Lower Cards Section (honest metadata + clearly marked unavailable analytics)
    const detailsSection = createElement('div', 'profile-charts');
    detailsSection.style.display = 'grid';
    detailsSection.style.gridTemplateColumns = '1fr 280px';
    detailsSection.style.gap = '1.5rem';
    detailsSection.style.marginTop = '2rem';

    const activityCard = Card('', 'card');
    activityCard.style.padding = '1.5rem';
    const activityTitle = createElement('h3', 'text-lg font-semibold mb-2', 'Activity Overview');
    activityTitle.style.fontSize = '1.05rem';
    activityTitle.style.color = 'var(--text-primary)';
    const activityNote = createElement(
      'p',
      'text-secondary text-sm',
      'Activity analytics and social stats are not yet available.'
    );
    activityCard.appendChild(activityTitle);
    activityCard.appendChild(activityNote);

    const summaryCard = Card('', 'card');
    summaryCard.style.padding = '1.5rem';
    const summaryTitle = createElement('h3', 'text-lg font-semibold mb-4', 'Profile Details');
    summaryTitle.style.fontSize = '1.05rem';
    summaryTitle.style.color = 'var(--text-primary)';

    const summaryList = createElement('div', 'flex flex-col gap-3');
    const summaryRows = [
      { label: 'Member since', value: formatMemberSince(profile.created_at) },
      { label: 'Interests', value: String(tags.length) },
    ];

    summaryRows.forEach((row) => {
      const rowEl = createElement('div', 'flex justify-between items-center');
      const labelEl = createElement('span', 'text-secondary text-sm', row.label);
      const valueEl = createElement('span', 'font-semibold text-sm', row.value);
      valueEl.style.color = 'var(--text-primary)';
      rowEl.appendChild(labelEl);
      rowEl.appendChild(valueEl);
      summaryList.appendChild(rowEl);
    });

    const editNote = createElement(
      'p',
      'text-gray-400 text-xs mt-4',
      'Profile editing is not yet available.'
    );

    summaryCard.appendChild(summaryTitle);
    summaryCard.appendChild(summaryList);
    summaryCard.appendChild(editNote);

    detailsSection.appendChild(activityCard);
    detailsSection.appendChild(summaryCard);

    infoDiv.appendChild(detailsSection);

    profileHeader.appendChild(avatarDiv);
    profileHeader.appendChild(infoDiv);
    main.appendChild(profileHeader);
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
