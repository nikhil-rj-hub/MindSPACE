// Home / Social Feed Page (#/home, #/)

const MAX_POST_CONTENT_LENGTH = 5000;
const FEED_PAGE_SIZE = 20;
const DASHBOARD_MOOD_LIMIT = 10;
const DASHBOARD_JOURNAL_LIMIT = 5;
const DASHBOARD_SESSION_LIMIT = 4;

const DASHBOARD_MOOD_LABELS = {
  angry: '😠 Angry',
  sad: '😔 Sad',
  meh: '😐 Meh',
  content: '🙂 Content',
  calm: '😌 Calm',
  tired: '😴 Tired',
  happy: '😊 Happy',
  loved: '🥰 Loved',
};

function _getGreetingPrefix() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function _formatDashboardMood(moodValue) {
  if (typeof moodValue !== 'string' || !moodValue.trim()) return 'Check-in';
  const key = moodValue.trim().toLowerCase();
  return DASHBOARD_MOOD_LABELS[key] || moodValue.trim();
}

function _formatSessionShortDate(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) return 'Upcoming';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return 'Upcoming';
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function _formatJournalEntryDate(entry) {
  const raw = (entry && (entry.entry_date || entry.created_at)) || '';
  if (typeof raw !== 'string' || !raw.trim()) return 'Recent';
  const parsed = new Date(raw.includes('T') ? raw : `${raw}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function _computeDashboardMoodSummary(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { count: 0, topMoodLabel: null, avgIntensity: null };
  }
  const counts = {};
  let maxCount = 0;
  let intensitySum = 0;
  let intensityCount = 0;

  entries.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (typeof entry.mood === 'string' && entry.mood.trim()) {
      const m = entry.mood.trim().toLowerCase();
      counts[m] = (counts[m] || 0) + 1;
      if (counts[m] > maxCount) maxCount = counts[m];
    }
    if (typeof entry.intensity === 'number' && Number.isFinite(entry.intensity)) {
      intensitySum += entry.intensity;
      intensityCount += 1;
    }
  });

  const winners = Object.keys(counts).filter((m) => counts[m] === maxCount);
  const topMoodLabel =
    winners.length > 0
      ? winners.map((m) => _formatDashboardMood(m)).join(', ')
      : null;

  return {
    count: entries.length,
    topMoodLabel,
    avgIntensity: intensityCount > 0 ? (intensitySum / intensityCount).toFixed(1) : null,
  };
}

function _formatPostDate(dateString) {
  if (typeof dateString !== 'string' || !dateString.trim()) return 'Unknown time';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 'Unknown time';

  const diff = Date.now() - date.getTime();
  if (diff < 0) return 'just now';

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return 'a few seconds ago';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function _isSafeFeedAvatarUrl(url) {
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

function _isOnFeedRoute() {
  if (!Storage.isLoggedIn()) return false;
  const route = Router.current();
  return route === '/home' || route === '/';
}

function HomePage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body');

  // -------------------------------------------------------------------------
  // Dashboard Overview (Phase C.2)
  // -------------------------------------------------------------------------
  const dashboardShell = createElement('section', 'dashboard-shell');
  dashboardShell.setAttribute('aria-label', 'Wellbeing dashboard');

  const storedUser = Storage.getUser() || {};
  const rawName =
    (typeof storedUser.display_name === 'string' && storedUser.display_name.trim()) ||
    (typeof storedUser.name === 'string' && storedUser.name.trim()) ||
    (typeof storedUser.username === 'string' && storedUser.username.trim()) ||
    '';

  // A. Welcome section + F. Quick actions
  const welcomeCard = createElement('div', 'dashboard-welcome');
  welcomeCard.appendChild(createElement('div', 'dashboard-welcome__eyebrow', 'Your Wellbeing Space'));
  welcomeCard.appendChild(
    createElement(
      'h1',
      'dashboard-welcome__title',
      rawName ? `${_getGreetingPrefix()}, ${rawName}` : `${_getGreetingPrefix()}`
    )
  );
  welcomeCard.appendChild(
    createElement(
      'p',
      'dashboard-welcome__subtitle',
      'Take a quiet moment to check in with yourself, reflect privately, and see what is coming up.'
    )
  );

  const quickActions = createElement('div', 'dashboard-quick-actions');
  const qaMood = PrimaryButton('Record Mood', () => Router.navigate('/moods'));
  qaMood.type = 'button';
  const qaJournal = SecondaryButton('Write in Journal', () => Router.navigate('/journal'));
  qaJournal.type = 'button';
  const qaSessions = Button('Explore Sessions', () => Router.navigate('/events'), 'btn btn-outline');
  qaSessions.type = 'button';
  const qaFeed = Button(
    'Community Feed',
    () => {
      if (typeof feedSection.scrollIntoView === 'function') {
        feedSection.scrollIntoView({ behavior: 'smooth' });
      }
    },
    'btn btn-outline'
  );
  qaFeed.type = 'button';

  quickActions.appendChild(qaMood);
  quickActions.appendChild(qaJournal);
  quickActions.appendChild(qaSessions);
  quickActions.appendChild(qaFeed);
  welcomeCard.appendChild(quickActions);
  dashboardShell.appendChild(welcomeCard);

  // Dashboard 2x2 grid: B (Mood Check-In), C (Wellbeing Overview), D (Journal), E (Upcoming Sessions)
  const dashboardGrid = createElement('div', 'dashboard-grid');

  const createDashboardCard = (title, actionLabel, onAction, extraClass = '') => {
    const card = createElement('div', `dashboard-card ${extraClass}`.trim());
    const header = createElement('div', 'dashboard-card__header');
    header.appendChild(createElement('h2', 'dashboard-card__title', title));
    if (actionLabel && onAction) {
      const actionBtn = createElement('button', 'dashboard-card__action', actionLabel, {
        type: 'button',
      });
      actionBtn.onclick = onAction;
      header.appendChild(actionBtn);
    }
    const cardBody = createElement('div', 'dashboard-card__body');
    card.appendChild(header);
    card.appendChild(cardBody);
    return { card, body: cardBody };
  };

  const moodCard = createDashboardCard(
    'Mood Check-In',
    'Open Moods →',
    () => Router.navigate('/moods'),
    'dashboard-card--mood'
  );
  const overviewCard = createDashboardCard(
    'Wellbeing Overview',
    'Mood History →',
    () => Router.navigate('/moods'),
    'dashboard-card--overview'
  );
  const journalCard = createDashboardCard(
    'Private Journal',
    'Open Journal →',
    () => Router.navigate('/journal'),
    'dashboard-card--journal'
  );
  const sessionsCard = createDashboardCard(
    'Upcoming Sessions',
    'Browse Sessions →',
    () => Router.navigate('/events'),
    'dashboard-card--sessions'
  );

  dashboardGrid.appendChild(moodCard.card);
  dashboardGrid.appendChild(overviewCard.card);
  dashboardGrid.appendChild(journalCard.card);
  dashboardGrid.appendChild(sessionsCard.card);
  dashboardShell.appendChild(dashboardGrid);
  body.appendChild(dashboardShell);

  let moodSeq = 0;
  let journalSeq = 0;
  let sessionSeq = 0;

  const renderCardLoading = (target, label) => {
    target.textContent = '';
    const row = createElement('div', 'flex items-center gap-2 text-sm text-secondary');
    row.appendChild(Loader());
    row.appendChild(createElement('span', '', label));
    target.appendChild(row);
  };

  const renderCardError = (target, message, onRetry) => {
    target.textContent = '';
    const box = createElement('div', 'dashboard-empty');
    box.appendChild(createElement('p', '', message));
    const retryBtn = SecondaryButton('Retry', onRetry);
    retryBtn.type = 'button';
    retryBtn.className = 'btn btn-secondary btn-small';
    box.appendChild(retryBtn);
    target.appendChild(box);
  };

  const renderMoodAndOverview = (moods) => {
    // Section B: Latest Mood Check-In
    moodCard.body.textContent = '';
    if (moods.length === 0) {
      const empty = createElement('div', 'dashboard-empty');
      empty.appendChild(
        createElement(
          'p',
          '',
          'No mood check-ins recorded yet. Log how you are feeling today in a few seconds.'
        )
      );
      const cta = PrimaryButton("Record Today's Mood", () => Router.navigate('/moods'));
      cta.type = 'button';
      cta.className = 'btn btn-primary btn-small';
      empty.appendChild(cta);
      moodCard.body.appendChild(empty);
    } else {
      const latest = moods[0];
      const highlight = createElement('div', 'dashboard-mood-highlight');
      const topRow = createElement('div', 'dashboard-mood-highlight__top');
      topRow.appendChild(
        createElement('span', 'dashboard-mood-highlight__label', _formatDashboardMood(latest.mood))
      );
      if (typeof latest.intensity === 'number' && Number.isFinite(latest.intensity)) {
        topRow.appendChild(Badge(`Intensity ${latest.intensity}/10`, 'primary'));
      }
      highlight.appendChild(topRow);
      highlight.appendChild(
        createElement(
          'div',
          'dashboard-mood-highlight__meta',
          `Recorded ${_formatPostDate(latest.recorded_at)}`
        )
      );
      moodCard.body.appendChild(highlight);

      const ctaRow = createElement('div', 'flex gap-2');
      const logBtn = PrimaryButton('Log New Mood', () => Router.navigate('/moods'));
      logBtn.type = 'button';
      logBtn.className = 'btn btn-primary btn-small';
      ctaRow.appendChild(logBtn);
      moodCard.body.appendChild(ctaRow);
    }

    // Section C: Wellbeing Overview (strictly grounded in actual API data)
    overviewCard.body.textContent = '';
    const summary = _computeDashboardMoodSummary(moods);
    if (summary.count === 0) {
      const empty = createElement('div', 'dashboard-empty');
      empty.appendChild(
        createElement(
          'p',
          '',
          'Your recent mood summary will appear here once you record your first check-in.'
        )
      );
      overviewCard.body.appendChild(empty);
    } else {
      const statsRow = createElement('div', 'dashboard-stats-row');
      const addStat = (label, value) => {
        const stat = createElement('div', 'dashboard-stat');
        stat.appendChild(createElement('div', 'dashboard-stat__label', label));
        stat.appendChild(createElement('div', 'dashboard-stat__value', value));
        statsRow.appendChild(stat);
      };
      addStat('Recent Check-Ins', String(summary.count));
      addStat('Most Frequent', summary.topMoodLabel || 'Unavailable');
      addStat('Avg. Intensity', summary.avgIntensity ? `${summary.avgIntensity} / 10` : 'Not rated');
      overviewCard.body.appendChild(statsRow);
      overviewCard.body.appendChild(
        createElement(
          'p',
          'dashboard-privacy-note',
          `Based on your latest loaded check-ins (up to ${DASHBOARD_MOOD_LIMIT}).`
        )
      );
    }
  };

  const renderJournalActivity = (entries) => {
    journalCard.body.textContent = '';
    if (entries.length === 0) {
      const empty = createElement('div', 'dashboard-empty');
      empty.appendChild(
        createElement(
          'p',
          '',
          'No journal entries yet. Your private reflections stay visible only to you.'
        )
      );
      const cta = SecondaryButton('Write in Journal', () => Router.navigate('/journal'));
      cta.type = 'button';
      cta.className = 'btn btn-secondary btn-small';
      empty.appendChild(cta);
      journalCard.body.appendChild(empty);
      return;
    }

    const list = createElement('div', 'dashboard-list');
    entries.slice(0, 3).forEach((entry) => {
      const item = createElement('div', 'dashboard-list-item');
      const main = createElement('div', 'dashboard-list-item__main');
      const safeTitle =
        typeof entry.title === 'string' && entry.title.trim()
          ? entry.title.trim()
          : 'Untitled Reflection';
      main.appendChild(createElement('div', 'dashboard-list-item__title', safeTitle));
      main.appendChild(
        createElement('div', 'dashboard-list-item__meta', _formatJournalEntryDate(entry))
      );
      item.appendChild(main);
      if (typeof entry.mood === 'string' && entry.mood.trim()) {
        item.appendChild(Badge(_formatDashboardMood(entry.mood), 'teal'));
      }
      list.appendChild(item);
    });

    journalCard.body.appendChild(list);
    journalCard.body.appendChild(
      createElement(
        'p',
        'dashboard-privacy-note',
        `${entries.length} recent private ${entries.length === 1 ? 'entry' : 'entries'}. Full text stays private in your Journal.`
      )
    );
  };

  const renderUpcomingSessions = (sessions) => {
    sessionsCard.body.textContent = '';
    if (sessions.length === 0) {
      const empty = createElement('div', 'dashboard-empty');
      empty.appendChild(
        createElement('p', '', 'No upcoming wellbeing sessions are scheduled right now.')
      );
      const cta = SecondaryButton('Explore Sessions', () => Router.navigate('/events'));
      cta.type = 'button';
      cta.className = 'btn btn-secondary btn-small';
      empty.appendChild(cta);
      sessionsCard.body.appendChild(empty);
      return;
    }

    const list = createElement('div', 'dashboard-list');
    sessions.slice(0, 3).forEach((session) => {
      const item = createElement('div', 'dashboard-list-item');
      const main = createElement('div', 'dashboard-list-item__main');
      main.appendChild(
        createElement('div', 'dashboard-list-item__title', session.title || 'Wellbeing Session')
      );
      const metaParts = [_formatSessionShortDate(session.starts_at)];
      if (typeof session.category === 'string' && session.category.trim()) {
        metaParts.push(session.category.trim());
      }
      if (typeof session.location === 'string' && session.location.trim()) {
        metaParts.push(session.location.trim());
      }
      main.appendChild(createElement('div', 'dashboard-list-item__meta', metaParts.join(' · ')));
      item.appendChild(main);

      const actionWrap = createElement('div', 'flex items-center gap-2');
      if (session.registered_by_me === true) {
        actionWrap.appendChild(Badge('Registered', 'primary'));
      }
      const viewBtn = SecondaryButton('View', () => Router.navigate('/events'));
      viewBtn.type = 'button';
      viewBtn.className = 'btn btn-secondary btn-small';
      actionWrap.appendChild(viewBtn);
      item.appendChild(actionWrap);
      list.appendChild(item);
    });

    sessionsCard.body.appendChild(list);
  };

  const loadDashboardMoods = async () => {
    const seq = ++moodSeq;
    renderCardLoading(moodCard.body, 'Loading latest mood...');
    renderCardLoading(overviewCard.body, 'Loading mood summary...');
    try {
      const data = await API.listMoods({ limit: DASHBOARD_MOOD_LIMIT, offset: 0 });
      if (!_isOnFeedRoute() || seq !== moodSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected mood response.', { status: 502 });
      }
      renderMoodAndOverview(data);
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || seq !== moodSeq) return;
      renderCardError(moodCard.body, 'Unable to load mood check-ins right now.', loadDashboardMoods);
      renderCardError(overviewCard.body, 'Mood summary is currently unavailable.', loadDashboardMoods);
    }
  };

  const loadDashboardJournal = async () => {
    const seq = ++journalSeq;
    renderCardLoading(journalCard.body, 'Loading recent journal activity...');
    try {
      const data = await API.listJournalEntries({ limit: DASHBOARD_JOURNAL_LIMIT, offset: 0 });
      if (!_isOnFeedRoute() || seq !== journalSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected journal response.', { status: 502 });
      }
      renderJournalActivity(data);
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || seq !== journalSeq) return;
      renderCardError(
        journalCard.body,
        'Unable to load journal activity right now.',
        loadDashboardJournal
      );
    }
  };

  const loadDashboardSessions = async () => {
    const seq = ++sessionSeq;
    renderCardLoading(sessionsCard.body, 'Loading upcoming sessions...');
    try {
      const data = await API.listSessions({
        limit: DASHBOARD_SESSION_LIMIT,
        offset: 0,
        upcoming_only: true,
      });
      if (!_isOnFeedRoute() || seq !== sessionSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected sessions response.', { status: 502 });
      }
      renderUpcomingSessions(data);
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || seq !== sessionSeq) return;
      renderCardError(
        sessionsCard.body,
        'Unable to load upcoming sessions right now.',
        loadDashboardSessions
      );
    }
  };

  // -------------------------------------------------------------------------
  // Community Feed Section (existing Phase 6 functionality preserved)
  // -------------------------------------------------------------------------
  const feedSection = createElement('section', 'dashboard-feed-section');
  feedSection.id = 'community-feed-section';

  // State (scoped per mount so account switching never leaks prior feed data)
  let posts = [];
  let offset = 0;
  let hasMore = false;
  let isLoadingFeed = false;
  let isLoadingMore = false;
  let feedRequestSeq = 0;
  const likingIds = new Set();
  const deletingIds = new Set();

  // Title row
  const titleRow = createElement('div', 'page-title');
  const titleText = createElement('span', '', 'Community Feed');
  const titleActions = createElement('div', 'page-title-actions');

  const postBtn = createElement('button', 'btn btn-primary', 'New Post', {
    type: 'button',
    'aria-label': 'Create a new community post',
  });
  postBtn.onclick = () => openPostModal(null);

  titleActions.appendChild(postBtn);
  titleRow.appendChild(titleText);
  titleRow.appendChild(titleActions);
  feedSection.appendChild(titleRow);

  feedSection.appendChild(
    createElement(
      'p',
      'page-subtitle',
      'Share gentle encouragement, small wins, or reflections with the MindSpace community.'
    )
  );

  // Composer prompt bar (opens the full composer modal)
  const composerPrompt = createElement('div', 'feed-composer-prompt', '', {
    role: 'button',
    tabindex: '0',
    'aria-label': 'Write a supportive update for the community',
  });
  composerPrompt.appendChild(
    createElement(
      'p',
      'feed-composer-prompt__text',
      'Share a supportive thought, reflection, or small win...'
    )
  );
  const composerCta = SecondaryButton('Write', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    openPostModal(null);
  });
  composerCta.type = 'button';
  composerCta.className = 'btn btn-secondary btn-small';
  composerPrompt.appendChild(composerCta);
  composerPrompt.onclick = () => openPostModal(null);
  composerPrompt.onkeydown = (e) => {
    if (e && (e.key === 'Enter' || e.key === ' ')) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      openPostModal(null);
    }
  };
  feedSection.appendChild(composerPrompt);

  // 2-column feed grid
  const feedGrid = createElement('div', 'feed-grid');
  feedGrid.id = 'posts-container';
  feedSection.appendChild(feedGrid);

  // Pagination / status footer
  const feedFooter = createElement('div', 'feed-footer text-center mt-6');
  feedSection.appendChild(feedFooter);

  body.appendChild(feedSection);

  container.appendChild(body);

  const getCurrentUserId = () => {
    const user = Storage.getUser();
    return user && typeof user.id === 'string' && user.id ? user.id : null;
  };

  const handleToggleLike = async (post, likeBtn) => {
    if (likingIds.has(post.id)) return;
    likingIds.add(post.id);
    likeBtn.disabled = true;

    const wasLiked = Boolean(post.liked_by_me);

    try {
      if (wasLiked) {
        await API.unlikePost(post.id);
        if (!_isOnFeedRoute()) return;
        posts = posts.map((item) =>
          item.id === post.id
            ? {
                ...item,
                liked_by_me: false,
                like_count: Math.max(0, (item.like_count || 0) - 1),
              }
            : item
        );
      } else {
        const res = await API.likePost(post.id);
        if (!_isOnFeedRoute()) return;
        if (!res || res.liked !== true) {
          throw new APIError('Unexpected response while liking post.', { status: 502 });
        }
        posts = posts.map((item) =>
          item.id === post.id
            ? {
                ...item,
                liked_by_me: true,
                like_count: (item.like_count || 0) + 1,
              }
            : item
        );
      }
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute()) return;

      if (!wasLiked && err && err.status === 409) {
        posts = posts.map((item) =>
          item.id === post.id ? { ...item, liked_by_me: true } : item
        );
        API.showToast('You have already liked this post.', 'info');
        renderFeed();
        return;
      }

      if (wasLiked && err && err.status === 404) {
        posts = posts.map((item) =>
          item.id === post.id ? { ...item, liked_by_me: false } : item
        );
        API.showToast('Like was already removed.', 'info');
        renderFeed();
        return;
      }

      if (!wasLiked && err && err.status === 404) {
        posts = posts.filter((item) => item.id !== post.id);
        offset = Math.max(0, offset - 1);
        API.showToast('This post no longer exists.', 'error');
        renderFeed();
        return;
      }

      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to update like right now.';
      API.showToast(msg, 'error');
      likeBtn.disabled = false;
    } finally {
      likingIds.delete(post.id);
    }
  };

  const handleDeletePost = async (post, deleteBtn) => {
    if (deletingIds.has(post.id)) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('Delete this post? This action cannot be undone.')) {
        return;
      }
    }
    deletingIds.add(post.id);
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Deleting...';

    try {
      await API.deletePost(post.id);
      if (!_isOnFeedRoute()) return;
      posts = posts.filter((item) => item.id !== post.id);
      offset = Math.max(0, offset - 1);
      API.showToast('Post deleted.', 'success');
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute()) return;
      if (err && err.status === 404) {
        posts = posts.filter((item) => item.id !== post.id);
        offset = Math.max(0, offset - 1);
        API.showToast('This post was already deleted.', 'info');
        renderFeed();
        return;
      }
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to delete post.';
      API.showToast(msg, 'error');
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Delete';
    } finally {
      deletingIds.delete(post.id);
    }
  };

  const createPostCard = (post) => {
    const card = createElement('div', 'post-card');

    const author = post.author && typeof post.author === 'object' ? post.author : null;
    const authorName =
      author && typeof author.display_name === 'string' && author.display_name.trim()
        ? author.display_name.trim()
        : 'User';
    const authorUsername =
      author && typeof author.username === 'string' && author.username.trim()
        ? author.username.trim()
        : '';

    // Header: avatar + name/handle + timestamp
    const header = createElement('div', 'post-header');
    const avatarEl = createElement('div', 'post-avatar');

    if (author && _isSafeFeedAvatarUrl(author.avatar_url)) {
      const img = createElement('img', 'post-avatar-img', '', {
        src: author.avatar_url.trim(),
        alt: authorName,
      });
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:50%;';
      img.onerror = () => {
        img.onerror = null;
        avatarEl.textContent = authorName[0].toUpperCase();
      };
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = authorName[0].toUpperCase();
    }

    const currentUserId = getCurrentUserId();
    const isOwn = Boolean(currentUserId && author && author.id === currentUserId);
    if (isOwn) {
      card.setAttribute('data-own', 'true');
    }

    const meta = createElement('div', 'post-meta');
    const metaTop = createElement('div', 'post-meta-top');

    metaTop.appendChild(createElement('span', 'post-author-name', authorName));
    if (authorUsername) {
      metaTop.appendChild(createElement('span', 'post-author-handle', `@${authorUsername}`));
    }
    if (isOwn) {
      metaTop.appendChild(Badge('You', 'primary'));
    }

    const timeLabel =
      post.updated_at && post.updated_at !== post.created_at
        ? `${_formatPostDate(post.created_at)} (edited)`
        : _formatPostDate(post.created_at);
    metaTop.appendChild(createElement('span', 'post-timestamp', timeLabel));

    meta.appendChild(metaTop);
    header.appendChild(avatarEl);
    header.appendChild(meta);

    // Content (rendered strictly via textContent)
    const content = createElement('p', 'post-content', post.content);

    // Actions
    const actions = createElement('div', 'post-actions');
    const likeCount = typeof post.like_count === 'number' ? post.like_count : 0;
    const isLiked = Boolean(post.liked_by_me);

    const likeBtn = createElement(
      'button',
      isLiked ? 'post-action post-action--liked' : 'post-action',
      `${isLiked ? '❤️' : '👍'} ${likeCount}`,
      {
        type: 'button',
        'data-action': 'like',
        'aria-pressed': isLiked ? 'true' : 'false',
        'aria-label': isLiked
          ? `Unlike post (${likeCount} ${likeCount === 1 ? 'like' : 'likes'})`
          : `Like post (${likeCount} ${likeCount === 1 ? 'like' : 'likes'})`,
      }
    );
    likeBtn.onclick = () => handleToggleLike(post, likeBtn);
    actions.appendChild(likeBtn);

    // Ownership controls (presentation only; backend RLS enforces authorization)
    if (isOwn) {
      const editBtn = createElement('button', 'post-action', 'Edit', {
        type: 'button',
        'data-action': 'edit',
      });
      editBtn.onclick = () => openPostModal(post);

      const deleteBtn = createElement('button', 'post-action post-action--danger', 'Delete', {
        type: 'button',
        'data-action': 'delete',
      });
      deleteBtn.onclick = () => handleDeletePost(post, deleteBtn);

      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
    }

    card.appendChild(header);
    card.appendChild(content);
    card.appendChild(actions);

    return card;
  };

  const renderFooter = () => {
    feedFooter.textContent = '';
    if (posts.length === 0) return;

    if (hasMore) {
      feedFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary mb-2',
          `Showing ${posts.length} loaded posts.`
        )
      );
      const loadMoreBtn = SecondaryButton(
        isLoadingMore ? 'Loading...' : 'Load More',
        () => loadMore()
      );
      loadMoreBtn.type = 'button';
      loadMoreBtn.disabled = isLoadingMore;
      feedFooter.appendChild(loadMoreBtn);
    } else {
      feedFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary',
          `Showing all ${posts.length} loaded ${posts.length === 1 ? 'post' : 'posts'}.`
        )
      );
    }
  };

  const renderFeed = () => {
    feedGrid.textContent = '';

    if (posts.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.style.gridColumn = '1 / -1';
      emptyCard.appendChild(
        createElement(
          'p',
          'text-secondary mb-3',
          'No community posts yet. Start a conversation!'
        )
      );
      const firstPostBtn = PrimaryButton('Create First Post', () => openPostModal(null));
      firstPostBtn.type = 'button';
      emptyCard.appendChild(firstPostBtn);
      feedGrid.appendChild(emptyCard);
      feedFooter.textContent = '';
      return;
    }

    posts.forEach((post) => {
      feedGrid.appendChild(createPostCard(post));
    });

    renderFooter();
  };

  const renderLoading = () => {
    feedGrid.textContent = '';
    feedFooter.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.style.gridColumn = '1 / -1';
    wrapper.appendChild(Loader());
    wrapper.appendChild(createElement('p', 'text-secondary', 'Loading community feed...'));
    feedGrid.appendChild(wrapper);
  };

  const renderError = (message) => {
    feedGrid.textContent = '';
    feedFooter.textContent = '';
    const errCard = Card('', 'card text-center');
    errCard.style.gridColumn = '1 / -1';
    errCard.appendChild(createElement('h3', 'mb-2', 'Unable to Load Feed'));
    errCard.appendChild(
      createElement(
        'p',
        'text-secondary mb-4',
        message || 'We could not load the community feed. Please try again.'
      )
    );
    const retryBtn = PrimaryButton('Retry', () => loadFeed());
    retryBtn.type = 'button';
    errCard.appendChild(retryBtn);
    feedGrid.appendChild(errCard);
  };

  const openPostModal = (post = null) => {
    const isEdit = Boolean(post && post.id);
    const overlay = createElement('div', 'modal-overlay');
    const modal = createElement('div', 'modal feed-composer-modal');

    const handleRouteChange = () => {
      closeModal();
    };

    const closeModal = () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('hashchange', handleRouteChange);
      }
      overlay.remove();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', handleRouteChange);
    }

    const user = Storage.getUser();
    const handleText =
      user && typeof user.username === 'string' && user.username.trim()
        ? `@${user.username.trim()}`
        : 'You';

    const modalHeader = createElement('div', 'modal-header');
    const headerLeft = createElement('div', 'flex items-center gap-2');
    headerLeft.appendChild(
      createElement('h2', 'modal-title', isEdit ? 'Edit Post' : 'Share with Community')
    );
    headerLeft.appendChild(createElement('span', 'modal-header-user', handleText));
    modalHeader.appendChild(headerLeft);
    const closeBtn = createElement('button', 'modal-close', '×', {
      type: 'button',
      'aria-label': 'Close post modal',
    });
    closeBtn.onclick = () => closeModal();
    modalHeader.appendChild(closeBtn);

    const modalBody = createElement('div', 'modal-body');
    const form = createElement('form', '');
    form.noValidate = true;

    const initialContent = isEdit && typeof post.content === 'string' ? post.content : '';
    const counterLabel = createElement(
      'label',
      'form-label',
      `Post (${initialContent.length}/${MAX_POST_CONTENT_LENGTH})`,
      { for: 'post-content-input' }
    );
    const textarea = createElement('textarea', 'form-textarea feed-composer-textarea w-full', '', {
      id: 'post-content-input',
      placeholder: 'Share something supportive, a reflection, or a small win...',
      rows: '6',
    });
    textarea.value = initialContent;
    textarea.oninput = () => {
      counterLabel.textContent = `Post (${textarea.value.length}/${MAX_POST_CONTENT_LENGTH})`;
    };

    const errorEl = createElement('p', 'mood-form-error hidden', '', { role: 'alert' });

    const setError = (msg) => {
      if (!msg) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
        return;
      }
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    };

    const actionsRow = createElement('div', 'flex justify-end gap-2 mt-4');
    const cancelBtn = SecondaryButton('Cancel', () => closeModal());
    cancelBtn.type = 'button';
    const submitBtn = createElement(
      'button',
      'btn btn-primary',
      isEdit ? 'Save Changes' : 'Post',
      { type: 'submit' }
    );
    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(submitBtn);

    let isSaving = false;

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (isSaving) return;

      setError('');

      const rawContent = textarea.value;
      if (!rawContent.trim()) {
        const msg = 'Post content cannot be blank.';
        setError(msg);
        API.showToast(msg, 'error');
        return;
      }
      if (rawContent.length > MAX_POST_CONTENT_LENGTH) {
        const msg = `Post content must be at most ${MAX_POST_CONTENT_LENGTH} characters.`;
        setError(msg);
        API.showToast(msg, 'error');
        return;
      }

      if (isEdit) {
        if (rawContent === post.content) {
          API.showToast('No changes to save.', 'info');
          closeModal();
          return;
        }

        isSaving = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';

        try {
          const updated = await API.updatePost(post.id, { content: rawContent });
          if (!_isOnFeedRoute()) {
            closeModal();
            return;
          }
          if (!updated || !updated.id) {
            throw new APIError('Unexpected response while updating post.', { status: 502 });
          }
          feedRequestSeq += 1;
          posts = posts.map((item) => (item.id === updated.id ? updated : item));
          API.showToast('Post updated!', 'success');
          closeModal();
          renderFeed();
        } catch (err) {
          if (err && err.status === 401) {
            closeModal();
            return;
          }
          if (!_isOnFeedRoute()) {
            closeModal();
            return;
          }
          if (err && err.status === 404) {
            posts = posts.filter((item) => item.id !== post.id);
            offset = Math.max(0, offset - 1);
            API.showToast('This post no longer exists.', 'error');
            closeModal();
            renderFeed();
            return;
          }
          const msg =
            err && typeof err.message === 'string' && err.message
              ? err.message
              : 'Unable to update post.';
          setError(msg);
          API.showToast(msg, 'error');
          isSaving = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Save Changes';
        }
        return;
      }

      // Create post
      isSaving = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Posting...';

      try {
        const created = await API.createPost({ content: rawContent });
        if (!_isOnFeedRoute()) {
          closeModal();
          return;
        }
        if (!created || !created.id) {
          throw new APIError('Unexpected response while creating post.', { status: 502 });
        }
        feedRequestSeq += 1;
        posts = [created, ...posts.filter((item) => item.id !== created.id)];
        offset += 1;
        API.showToast('Posted!', 'success');
        closeModal();
        renderFeed();
      } catch (err) {
        if (err && err.status === 401) {
          closeModal();
          return;
        }
        if (!_isOnFeedRoute()) {
          closeModal();
          return;
        }
        const msg =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to publish post.';
        setError(msg);
        API.showToast(msg, 'error');
        isSaving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Post';
      }
    };

    form.appendChild(counterLabel);
    form.appendChild(textarea);
    form.appendChild(errorEl);
    form.appendChild(actionsRow);
    modalBody.appendChild(form);

    modal.appendChild(modalHeader);
    modal.appendChild(modalBody);
    overlay.appendChild(modal);
    overlay.onclick = (e) => {
      if (e.target === overlay) closeModal();
    };
    document.body.appendChild(overlay);

    if (typeof textarea.focus === 'function') {
      textarea.focus();
    }
  };

  const loadFeed = async () => {
    if (isLoadingFeed) return;
    isLoadingFeed = true;
    const reqSeq = ++feedRequestSeq;
    renderLoading();

    try {
      const data = await API.listPosts({ limit: FEED_PAGE_SIZE, offset: 0 });
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected feed response.', { status: 502 });
      }
      posts = data;
      offset = data.length;
      hasMore = data.length === FEED_PAGE_SIZE;
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load community feed.';
      API.showToast(msg, 'error');
      renderError(msg);
    } finally {
      isLoadingFeed = false;
    }
  };

  const loadMore = async () => {
    if (isLoadingMore || isLoadingFeed || !hasMore) return;
    isLoadingMore = true;
    const reqSeq = ++feedRequestSeq;
    renderFooter();

    try {
      const data = await API.listPosts({ limit: FEED_PAGE_SIZE, offset });
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected feed response.', { status: 502 });
      }
      const existingIds = new Set(posts.map((p) => p.id));
      const uniqueNew = data.filter((p) => p && p.id && !existingIds.has(p.id));
      posts = [...posts, ...uniqueNew];
      offset += data.length;
      hasMore = data.length === FEED_PAGE_SIZE;
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load more posts.';
      API.showToast(msg, 'error');
      renderFooter();
    } finally {
      isLoadingMore = false;
      if (_isOnFeedRoute() && !isLoadingFeed) {
        renderFooter();
      }
    }
  };

  loadDashboardMoods();
  loadDashboardJournal();
  loadDashboardSessions();
  loadFeed();
  return container;
}

Router.register('/', HomePage);
Router.register('/home', HomePage);
