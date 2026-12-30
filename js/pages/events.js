// Sessions / Events Page (#/events)

const SESSIONS_PAGE_SIZE = 20;
const DEFAULT_SESSION_IMAGE = '../public/SharingPeople.svg';

function _isSafeSessionImageUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function _parseSessionDate(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) return null;
  const parsed = new Date(isoString);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function _formatSessionDateParts(isoString) {
  const date = _parseSessionDate(isoString);
  if (!date) {
    return {
      month: 'TBA',
      day: '--',
      weekday: 'Unknown date',
      monthLong: '',
      time: 'Unknown time',
      full: 'Unknown date',
    };
  }
  return {
    month: date.toLocaleDateString('en-US', { month: 'short' }).toUpperCase(),
    day: String(date.getDate()),
    weekday: date.toLocaleDateString('en-US', { weekday: 'long' }),
    monthLong: date.toLocaleDateString('en-US', { month: 'long' }),
    time: date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
    full: date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }),
  };
}

function _isOnEventsRoute() {
  return Storage.isLoggedIn() && Router.current() === '/events';
}

function EventsPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  // Root area swapped between list view and detail view without touching #app directly
  const viewRoot = createElement('div', 'events-view-root');
  container.appendChild(viewRoot);

  // State (scoped per mount so account switching never leaks prior data)
  let sessions = [];
  let registrations = [];
  let knownCategories = [];
  let selectedCategory = '';
  let upcomingOnly = false;
  let activeTab = 'browse'; // 'browse' | 'registrations'
  let offset = 0;
  let hasMore = false;
  let isLoadingList = false;
  let isLoadingMore = false;
  let isLoadingRegistrations = false;
  let listRequestSeq = 0;
  let detailRequestSeq = 0;
  let registrationsRequestSeq = 0;
  let currentDetailSession = null;
  const registeringIds = new Set();

  // --- Shared List View Elements ---
  const listBody = createElement('div', 'page-body');

  const pageHero = createElement('div', 'page-hero');
  const titleRow = createElement('div', 'page-title');
  titleRow.appendChild(createElement('span', '', 'Wellbeing Sessions'));
  pageHero.appendChild(titleRow);

  const heroIllustration = createElement('img', 'page-hero__illustration', '', {
    src: '../public/threePeople.svg',
    alt: 'Wellbeing sessions illustration',
  });
  pageHero.appendChild(heroIllustration);
  listBody.appendChild(pageHero);
  listBody.appendChild(
    createElement(
      'p',
      'page-subtitle',
      'Discover guided workshops, mindfulness circles, and restorative community sessions.'
    )
  );

  // Controls row: Browse / My Registrations tabs + Category & Upcoming filters
  const controlsBar = createElement('div', 'sessions-controls');

  const tabsGroup = createElement('div', 'flex gap-2', '', { role: 'tablist' });
  const browseTabBtn = createElement('button', 'btn btn-primary btn-small', 'All Sessions', {
    type: 'button',
    role: 'tab',
    'aria-selected': 'true',
    'data-tab': 'browse',
  });
  const myRegsTabBtn = createElement('button', 'btn btn-secondary btn-small', 'My Registrations', {
    type: 'button',
    role: 'tab',
    'aria-selected': 'false',
    'data-tab': 'registrations',
  });
  tabsGroup.appendChild(browseTabBtn);
  tabsGroup.appendChild(myRegsTabBtn);

  const filtersGroup = createElement('div', 'flex flex-wrap items-center gap-3');

  const categorySelect = createElement('select', 'form-input', '', {
    id: 'sessions-category-filter',
    'aria-label': 'Filter by category',
  });
  categorySelect.style.width = 'auto';
  categorySelect.style.minWidth = '160px';

  const upcomingLabel = createElement('label', 'flex items-center gap-2 text-sm', '');
  upcomingLabel.style.cursor = 'pointer';
  const upcomingCheckbox = createElement('input', 'form-checkbox', '', {
    type: 'checkbox',
    id: 'sessions-upcoming-only',
  });
  upcomingLabel.appendChild(upcomingCheckbox);
  upcomingLabel.appendChild(document.createTextNode('Upcoming only'));

  filtersGroup.appendChild(categorySelect);
  filtersGroup.appendChild(upcomingLabel);

  controlsBar.appendChild(tabsGroup);
  controlsBar.appendChild(filtersGroup);
  listBody.appendChild(controlsBar);

  const contentArea = createElement('div', 'events-content-area');
  const listFooter = createElement('div', 'events-footer text-center mt-6');
  listBody.appendChild(contentArea);
  listBody.appendChild(listFooter);

  const syncTabsUI = () => {
    const isBrowse = activeTab === 'browse';
    browseTabBtn.className = isBrowse ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small';
    browseTabBtn.setAttribute('aria-selected', isBrowse ? 'true' : 'false');
    myRegsTabBtn.className = !isBrowse ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small';
    myRegsTabBtn.setAttribute('aria-selected', !isBrowse ? 'true' : 'false');
    filtersGroup.style.display = isBrowse ? 'flex' : 'none';
  };

  const renderCategoryOptions = () => {
    categorySelect.textContent = '';
    const allOpt = createElement('option', '', 'All Categories', { value: '' });
    categorySelect.appendChild(allOpt);

    knownCategories.forEach((cat) => {
      const opt = createElement('option', '', cat, { value: cat });
      categorySelect.appendChild(opt);
    });
    categorySelect.value = selectedCategory;
  };

  const mergeCategories = (list) => {
    const set = new Set(knownCategories);
    list.forEach((s) => {
      if (s && typeof s.category === 'string' && s.category.trim()) {
        set.add(s.category.trim());
      }
    });
    if (selectedCategory) set.add(selectedCategory);
    knownCategories = Array.from(set).sort((a, b) => a.localeCompare(b));
    renderCategoryOptions();
  };

  const showListView = () => {
    currentDetailSession = null;
    detailRequestSeq += 1;
    viewRoot.textContent = '';
    viewRoot.appendChild(listBody);
    syncTabsUI();
    if (activeTab === 'browse') {
      renderSessionsList();
    } else {
      renderRegistrationsList();
    }
  };

  const updateSessionRegistrationState = (sessionId, isRegistered) => {
    sessions = sessions.map((s) =>
      s.id === sessionId ? { ...s, registered_by_me: isRegistered } : s
    );
    if (currentDetailSession && currentDetailSession.id === sessionId) {
      currentDetailSession = { ...currentDetailSession, registered_by_me: isRegistered };
    }
    if (!isRegistered) {
      registrations = registrations.filter((r) => r.session_id !== sessionId);
    }
  };

  const handleRegisterToggle = async (session, actionBtn, { onUpdated = null } = {}) => {
    if (!session || !session.id) return;
    if (registeringIds.has(session.id)) return;
    registeringIds.add(session.id);

    const wasRegistered = Boolean(session.registered_by_me);
    if (actionBtn) {
      actionBtn.disabled = true;
      actionBtn.textContent = wasRegistered ? 'Cancelling...' : 'Registering...';
    }

    try {
      if (wasRegistered) {
        await API.unregisterFromSession(session.id);
        if (!_isOnEventsRoute()) return;
        updateSessionRegistrationState(session.id, false);
        API.showToast('Registration cancelled.', 'success');
      } else {
        const reg = await API.registerForSession(session.id);
        if (!_isOnEventsRoute()) return;
        if (!reg || !reg.session_id) {
          throw new APIError('Unexpected registration response.', { status: 502 });
        }
        updateSessionRegistrationState(session.id, true);
        API.showToast(`Registered for: ${session.title || 'session'}`, 'success');
      }

      if (onUpdated) {
        onUpdated();
      } else if (currentDetailSession && currentDetailSession.id === session.id) {
        renderSessionDetail(currentDetailSession);
      } else if (activeTab === 'registrations') {
        renderRegistrationsList();
      } else {
        renderSessionsList();
      }
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnEventsRoute()) return;

      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : wasRegistered
            ? 'Unable to cancel registration.'
            : 'Unable to register for this session.';
      const lower = msg.toLowerCase();

      if (!wasRegistered && err && err.status === 409) {
        if (lower.includes('already registered')) {
          updateSessionRegistrationState(session.id, true);
          API.showToast(msg, 'info');
          if (currentDetailSession && currentDetailSession.id === session.id) {
            renderSessionDetail(currentDetailSession);
          } else {
            renderSessionsList();
          }
          return;
        }
        // Session full
        API.showToast(msg, 'error');
        if (actionBtn) {
          actionBtn.disabled = false;
          actionBtn.textContent = 'Join the Event';
        }
        return;
      }

      if (!wasRegistered && err && err.status === 400) {
        // Session already ended or invalid
        API.showToast(msg, 'error');
        if (actionBtn) {
          actionBtn.disabled = false;
          actionBtn.textContent = 'Join the Event';
        }
        return;
      }

      if (err && err.status === 404) {
        if (wasRegistered) {
          updateSessionRegistrationState(session.id, false);
          API.showToast('Registration was already cancelled.', 'info');
          if (currentDetailSession && currentDetailSession.id === session.id) {
            renderSessionDetail(currentDetailSession);
          } else if (activeTab === 'registrations') {
            renderRegistrationsList();
          } else {
            renderSessionsList();
          }
          return;
        }
        // Session itself unavailable
        sessions = sessions.filter((s) => s.id !== session.id);
        offset = Math.max(0, offset - 1);
        API.showToast(msg, 'error');
        showListView();
        return;
      }

      API.showToast(msg, 'error');
      if (actionBtn) {
        actionBtn.disabled = false;
        actionBtn.textContent = wasRegistered ? 'Cancel Registration' : 'Join the Event';
      }
    } finally {
      registeringIds.delete(session.id);
    }
  };

  const renderSessionsFooter = () => {
    listFooter.textContent = '';
    if (activeTab !== 'browse' || sessions.length === 0) return;

    if (hasMore) {
      listFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary mb-2',
          `Showing ${sessions.length} loaded sessions.`
        )
      );
      const loadMoreBtn = SecondaryButton(
        isLoadingMore ? 'Loading...' : 'Load More',
        () => loadMoreSessions()
      );
      loadMoreBtn.type = 'button';
      loadMoreBtn.disabled = isLoadingMore;
      listFooter.appendChild(loadMoreBtn);
    } else {
      listFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary',
          `Showing all ${sessions.length} loaded ${sessions.length === 1 ? 'session' : 'sessions'}.`
        )
      );
    }
  };

  const renderSessionsList = () => {
    contentArea.textContent = '';

    if (sessions.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.appendChild(
        createElement(
          'p',
          'text-secondary',
          selectedCategory || upcomingOnly
            ? 'No sessions match your current filters.'
            : 'No sessions are available right now.'
        )
      );
      contentArea.appendChild(emptyCard);
      listFooter.textContent = '';
      return;
    }

    const grid = createElement('div', 'events-grid');

    sessions.forEach((session) => {
      const dateParts = _formatSessionDateParts(session.starts_at);
      const card = createElement('div', 'event-card', '', {
        role: 'button',
        tabindex: '0',
      });
      card.setAttribute('data-session-id', session.id);
      if (session.registered_by_me) {
        card.setAttribute('data-registered', 'true');
      }
      card.onclick = () => openSessionDetail(session.id);
      card.onkeydown = (e) => {
        if (e && (e.key === 'Enter' || e.key === ' ')) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          openSessionDetail(session.id);
        }
      };

      const imageArea = createElement('div', 'event-card__image');
      const imgSrc = _isSafeSessionImageUrl(session.image_url)
        ? session.image_url.trim()
        : DEFAULT_SESSION_IMAGE;
      const img = createElement('img', 'event-image', '', {
        src: imgSrc,
        alt: session.title || 'Session',
      });
      img.onerror = () => {
        img.onerror = null;
        img.setAttribute('src', DEFAULT_SESSION_IMAGE);
      };
      imageArea.appendChild(img);

      if (session.registered_by_me) {
        const regBadge = Badge('Registered', 'primary');
        regBadge.style.cssText = 'position:absolute;top:0.75rem;right:0.75rem;';
        imageArea.appendChild(regBadge);
      }

      const cardBody = createElement('div', 'event-card__body');

      const topMeta = createElement('div', 'event-card__top-meta');
      topMeta.appendChild(
        createElement(
          'span',
          'event-card__date-pill',
          `${dateParts.month} ${dateParts.day} · ${dateParts.time}`
        )
      );
      if (session.category) {
        topMeta.appendChild(Badge(session.category, 'teal'));
      }

      const titleEl = createElement('div', 'event-card__title', session.title);

      cardBody.appendChild(topMeta);
      cardBody.appendChild(titleEl);

      if (typeof session.description === 'string' && session.description.trim()) {
        cardBody.appendChild(createElement('p', 'event-card__desc', session.description.trim()));
      }

      const metaEl = createElement('div', 'event-card__meta');
      const metaParts = [];
      if (session.organizer_name) metaParts.push(`Hosted by ${session.organizer_name}`);
      if (typeof session.location === 'string' && session.location.trim()) {
        metaParts.push(session.location.trim());
      }
      if (typeof session.capacity === 'number') {
        metaParts.push(`Capacity: ${session.capacity}`);
      }
      metaEl.textContent = metaParts.join(' · ');

      cardBody.appendChild(metaEl);

      card.appendChild(imageArea);
      card.appendChild(cardBody);
      grid.appendChild(card);
    });

    contentArea.appendChild(grid);
    renderSessionsFooter();
  };

  const renderRegistrationsList = () => {
    contentArea.textContent = '';
    listFooter.textContent = '';

    if (registrations.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.appendChild(
        createElement('p', 'text-secondary', 'You have not registered for any sessions yet.')
      );
      contentArea.appendChild(emptyCard);
      return;
    }

    const listWrap = createElement('div', 'flex flex-col gap-3');
    registrations.forEach((reg) => {
      const matched = sessions.find((s) => s.id === reg.session_id);
      const card = Card('', 'card registration-card');
      const row = createElement('div', 'flex flex-wrap justify-between items-center gap-3');

      const info = createElement('div', '');
      info.appendChild(
        createElement(
          'div',
          'font-semibold',
          matched ? matched.title : `Session ${reg.session_id}`
        )
      );
      const regParts = _formatSessionDateParts(reg.registered_at);
      const detailParts = [`Registered on ${regParts.full}`];
      if (matched && matched.starts_at) {
        detailParts.unshift(`Starts ${_formatSessionDateParts(matched.starts_at).full}`);
      }
      if (matched && typeof matched.location === 'string' && matched.location.trim()) {
        detailParts.push(matched.location.trim());
      }
      info.appendChild(createElement('div', 'text-xs text-secondary mt-1', detailParts.join(' · ')));

      const actions = createElement('div', 'flex gap-2');
      const viewBtn = SecondaryButton('View Details', () => openSessionDetail(reg.session_id));
      viewBtn.type = 'button';
      viewBtn.classList.add('btn-small');

      const cancelBtn = createElement('button', 'btn btn-ghost btn-small', 'Cancel Registration', {
        type: 'button',
        'data-action': 'unregister',
      });
      cancelBtn.style.color = 'var(--danger)';
      cancelBtn.onclick = () =>
        handleRegisterToggle(
          { id: reg.session_id, title: matched ? matched.title : '', registered_by_me: true },
          cancelBtn
        );

      actions.appendChild(viewBtn);
      actions.appendChild(cancelBtn);
      row.appendChild(info);
      row.appendChild(actions);
      card.appendChild(row);
      listWrap.appendChild(card);
    });

    contentArea.appendChild(listWrap);
  };

  const renderAreaLoading = (label) => {
    contentArea.textContent = '';
    listFooter.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.appendChild(Loader());
    wrapper.appendChild(createElement('p', 'text-secondary', label));
    contentArea.appendChild(wrapper);
  };

  const renderAreaError = (title, message, onRetry) => {
    contentArea.textContent = '';
    listFooter.textContent = '';
    const errCard = Card('', 'card text-center');
    errCard.appendChild(createElement('h3', 'mb-2', title));
    errCard.appendChild(createElement('p', 'text-secondary mb-4', message));
    const retryBtn = PrimaryButton('Retry', onRetry);
    retryBtn.type = 'button';
    errCard.appendChild(retryBtn);
    contentArea.appendChild(errCard);
  };

  const renderSessionDetail = (session) => {
    currentDetailSession = session;
    viewRoot.textContent = '';

    const backBar = createElement('div', 'event-detail-back');
    const backBtn = createElement('button', 'event-back-btn', '← Back to Events', {
      type: 'button',
    });
    backBtn.onclick = () => showListView();
    backBar.appendChild(backBtn);
    viewRoot.appendChild(backBar);

    const detail = createElement('div', 'event-detail');

    // Left col
    const left = createElement('div', 'event-detail__left');

    const illustration = createElement('div', 'event-detail__illustration');
    const imgSrc = _isSafeSessionImageUrl(session.image_url)
      ? session.image_url.trim()
      : DEFAULT_SESSION_IMAGE;
    const illImg = createElement('img', '', '', {
      src: imgSrc,
      alt: session.title || 'Session',
    });
    illImg.onerror = () => {
      illImg.onerror = null;
      illImg.setAttribute('src', DEFAULT_SESSION_IMAGE);
    };
    illustration.appendChild(illImg);

    const hostedLabel = createElement('div', 'event-detail__hosted-label', 'HOSTED BY');
    const hostRow = createElement('div', 'event-detail__host');
    const organizer =
      typeof session.organizer_name === 'string' && session.organizer_name.trim()
        ? session.organizer_name.trim()
        : 'Organizer';
    const hostAvatar = createElement('div', 'avatar avatar-sm', organizer[0].toUpperCase());
    const hostName = createElement('span', '', organizer);
    hostRow.appendChild(hostAvatar);
    hostRow.appendChild(hostName);

    const isRegistered = Boolean(session.registered_by_me);
    const actionBtn = createElement(
      'button',
      isRegistered ? 'btn btn-secondary w-full' : 'btn-join',
      isRegistered ? 'Cancel Registration' : 'Join the Event',
      {
        type: 'button',
        'data-action': isRegistered ? 'unregister' : 'register',
      }
    );
    actionBtn.onclick = () => handleRegisterToggle(session, actionBtn);

    left.appendChild(illustration);
    left.appendChild(hostedLabel);
    left.appendChild(hostRow);
    if (isRegistered) {
      const statusBadge = Badge('You are registered', 'primary');
      statusBadge.style.marginBottom = '0.75rem';
      left.appendChild(statusBadge);
    }
    left.appendChild(actionBtn);

    // Right col
    const right = createElement('div', 'event-detail__right');
    right.appendChild(createElement('h1', 'event-detail__title', session.title));

    if (session.category) {
      const catWrap = createElement('div', 'mb-3');
      catWrap.appendChild(Badge(session.category, 'secondary'));
      right.appendChild(catWrap);
    }

    const startParts = _formatSessionDateParts(session.starts_at);
    const endParts = _formatSessionDateParts(session.ends_at);

    const buildDateCol = (labelText, parts) => {
      const col = createElement('div', 'event-detail__date-col');
      col.appendChild(createElement('div', 'event-detail__date-label', labelText));
      const badge = createElement('div', 'event-detail__date-badge');
      const block = createElement('div', 'event-detail__date-block');
      block.appendChild(createElement('span', 'month', parts.month));
      block.appendChild(createElement('span', 'day', parts.day));
      const info = createElement('div', 'event-detail__date-info');
      info.appendChild(createElement('strong', '', parts.weekday));
      info.appendChild(
        createElement('span', '', `${parts.time}, ${parts.day} ${parts.monthLong}`.trim())
      );
      badge.appendChild(block);
      badge.appendChild(info);
      col.appendChild(badge);
      return col;
    };

    const dates = createElement('div', 'event-detail__dates');
    dates.appendChild(buildDateCol('FROM', startParts));
    dates.appendChild(buildDateCol('TO', endParts));
    right.appendChild(dates);

    if (typeof session.location === 'string' && session.location.trim()) {
      right.appendChild(createElement('div', 'event-detail__section-label', 'LOCATION'));
      right.appendChild(
        createElement('div', 'event-detail__location', `📍 ${session.location.trim()}`)
      );
    }

    right.appendChild(createElement('div', 'event-detail__section-label', 'CAPACITY'));
    right.appendChild(
      createElement(
        'div',
        'event-detail__location',
        typeof session.capacity === 'number' ? `${session.capacity} seats` : 'Unlimited'
      )
    );

    right.appendChild(createElement('div', 'event-detail__section-label', 'ABOUT THE EVENT'));
    right.appendChild(createElement('div', 'event-detail__about', session.description));

    detail.appendChild(left);
    detail.appendChild(right);
    viewRoot.appendChild(detail);
  };

  const openSessionDetail = async (sessionId) => {
    const reqSeq = ++detailRequestSeq;
    viewRoot.textContent = '';

    const backBar = createElement('div', 'event-detail-back');
    const backBtn = createElement('button', 'event-back-btn', '← Back to Events', {
      type: 'button',
    });
    backBtn.onclick = () => showListView();
    backBar.appendChild(backBtn);
    viewRoot.appendChild(backBar);

    const loaderWrap = createElement('div', 'loader-container flex-col gap-3');
    loaderWrap.appendChild(Loader());
    loaderWrap.appendChild(createElement('p', 'text-secondary', 'Loading session details...'));
    viewRoot.appendChild(loaderWrap);

    try {
      const detail = await API.getSession(sessionId);
      if (!_isOnEventsRoute() || reqSeq !== detailRequestSeq) return;
      if (!detail || !detail.id) {
        throw new APIError('Unexpected session detail response.', { status: 502 });
      }
      // Keep list cache in sync
      sessions = sessions.map((s) => (s.id === detail.id ? detail : s));
      renderSessionDetail(detail);
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnEventsRoute() || reqSeq !== detailRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load session details.';
      API.showToast(msg, 'error');

      viewRoot.textContent = '';
      viewRoot.appendChild(backBar);
      const errCard = Card('', 'card text-center');
      errCard.appendChild(
        createElement(
          'h3',
          'mb-2',
          err && err.status === 404 ? 'Session Not Found' : 'Unable to Load Session'
        )
      );
      errCard.appendChild(createElement('p', 'text-secondary mb-4', msg));
      if (!err || err.status !== 404) {
        const retryBtn = PrimaryButton('Retry', () => openSessionDetail(sessionId));
        retryBtn.type = 'button';
        errCard.appendChild(retryBtn);
      }
      viewRoot.appendChild(errCard);
    }
  };

  const loadSessions = async () => {
    const reqSeq = ++listRequestSeq;
    isLoadingList = true;
    isLoadingMore = false;
    renderAreaLoading('Loading sessions...');

    try {
      const data = await API.listSessions({
        limit: SESSIONS_PAGE_SIZE,
        offset: 0,
        category: selectedCategory || undefined,
        upcoming_only: upcomingOnly,
      });
      if (!_isOnEventsRoute() || reqSeq !== listRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected sessions response.', { status: 502 });
      }
      sessions = data;
      offset = data.length;
      hasMore = data.length === SESSIONS_PAGE_SIZE;
      mergeCategories(data);
      if (activeTab === 'browse' && !currentDetailSession) {
        renderSessionsList();
      }
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnEventsRoute() || reqSeq !== listRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load sessions.';
      API.showToast(msg, 'error');
      if (activeTab === 'browse' && !currentDetailSession) {
        renderAreaError('Unable to Load Sessions', msg, () => loadSessions());
      }
    } finally {
      if (reqSeq === listRequestSeq) {
        isLoadingList = false;
      }
    }
  };

  const loadMoreSessions = async () => {
    if (isLoadingMore || isLoadingList || !hasMore) return;
    isLoadingMore = true;
    const reqSeq = ++listRequestSeq;
    renderSessionsFooter();

    try {
      const data = await API.listSessions({
        limit: SESSIONS_PAGE_SIZE,
        offset,
        category: selectedCategory || undefined,
        upcoming_only: upcomingOnly,
      });
      if (!_isOnEventsRoute() || reqSeq !== listRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected sessions response.', { status: 502 });
      }
      const existingIds = new Set(sessions.map((s) => s.id));
      const uniqueNew = data.filter((s) => s && s.id && !existingIds.has(s.id));
      sessions = [...sessions, ...uniqueNew];
      offset += data.length;
      hasMore = data.length === SESSIONS_PAGE_SIZE;
      mergeCategories(uniqueNew);
      if (activeTab === 'browse' && !currentDetailSession) {
        renderSessionsList();
      }
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnEventsRoute() || reqSeq !== listRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load more sessions.';
      API.showToast(msg, 'error');
    } finally {
      isLoadingMore = false;
      if (_isOnEventsRoute() && !isLoadingList && activeTab === 'browse' && !currentDetailSession) {
        renderSessionsFooter();
      }
    }
  };

  const loadMyRegistrations = async () => {
    const reqSeq = ++registrationsRequestSeq;
    isLoadingRegistrations = true;
    renderAreaLoading('Loading your registrations...');

    try {
      const data = await API.listMyRegistrations({ limit: 50, offset: 0 });
      if (!_isOnEventsRoute() || reqSeq !== registrationsRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected registrations response.', { status: 502 });
      }
      registrations = data;
      if (activeTab === 'registrations' && !currentDetailSession) {
        renderRegistrationsList();
      }
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnEventsRoute() || reqSeq !== registrationsRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load your registrations.';
      API.showToast(msg, 'error');
      if (activeTab === 'registrations' && !currentDetailSession) {
        renderAreaError('Unable to Load Registrations', msg, () => loadMyRegistrations());
      }
    } finally {
      if (reqSeq === registrationsRequestSeq) {
        isLoadingRegistrations = false;
      }
    }
  };

  // Wire controls
  browseTabBtn.onclick = () => {
    if (activeTab === 'browse') return;
    activeTab = 'browse';
    syncTabsUI();
    renderSessionsList();
  };

  myRegsTabBtn.onclick = () => {
    if (activeTab === 'registrations' && !isLoadingRegistrations) {
      loadMyRegistrations();
      return;
    }
    activeTab = 'registrations';
    syncTabsUI();
    loadMyRegistrations();
  };

  categorySelect.onchange = () => {
    selectedCategory = categorySelect.value || '';
    loadSessions();
  };

  upcomingCheckbox.onchange = () => {
    upcomingOnly = Boolean(upcomingCheckbox.checked);
    loadSessions();
  };

  // Initial mount
  renderCategoryOptions();
  syncTabsUI();
  viewRoot.appendChild(listBody);
  loadSessions();

  return container;
}

Router.register('/events', EventsPage);
