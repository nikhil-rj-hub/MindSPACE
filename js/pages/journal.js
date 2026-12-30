// Journal Page (#/journal)

const JOURNAL_MOOD_OPTIONS = [
  { value: 'happy', label: 'Happy', emoji: '😊', cssClass: 'mood-happy' },
  { value: 'loved', label: 'Loved', emoji: '😍', cssClass: 'mood-happy' },
  { value: 'calm', label: 'Calm', emoji: '😌', cssClass: 'mood-calm' },
  { value: 'content', label: 'Content', emoji: '🙂', cssClass: 'mood-calm' },
  { value: 'meh', label: 'Meh', emoji: '😐', cssClass: 'mood-sad' },
  { value: 'tired', label: 'Tired', emoji: '😴', cssClass: 'mood-calm' },
  { value: 'sad', label: 'Sad', emoji: '😔', cssClass: 'mood-sad' },
  { value: 'angry', label: 'Angry', emoji: '😤', cssClass: 'mood-angry' },
];

const JOURNAL_MOOD_META = Object.fromEntries(
  JOURNAL_MOOD_OPTIONS.map((m) => [m.value, m])
);

const JOURNAL_MAX_TITLE_LENGTH = 200;
const JOURNAL_MAX_CONTENT_LENGTH = 20000;
const JOURNAL_MAX_TAGS_COUNT = 20;
const JOURNAL_MAX_TAG_LENGTH = 30;
const JOURNAL_LIST_LIMIT = 50;
const DEFAULT_AI_DISCLAIMER =
  'MindSpace provides general wellbeing reflections, not medical advice, clinical diagnosis, or treatment.';

function _formatReflectionFallbackReason(reason) {
  switch (reason) {
    case 'consent_not_given':
      return 'Generated locally without external AI (consent not enabled).';
    case 'not_configured':
      return 'Generated locally (external AI is not currently configured).';
    case 'provider_rate_limited':
      return 'External AI rate limit reached; showing a local reflection instead.';
    case 'provider_timeout':
      return 'External AI timed out; showing a local reflection instead.';
    case 'provider_unavailable':
      return 'External AI is temporarily unavailable; showing a local reflection instead.';
    case 'invalid_provider_response':
      return 'External AI returned an unexpected response; showing a local reflection instead.';
    default:
      return 'Generated locally using deterministic reflection.';
  }
}

function _todayLocalIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function _parseLocalIsoDate(isoDate) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return null;
  }
  const [y, m, d] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  const date = new Date(y, m - 1, d);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== y ||
    date.getMonth() !== m - 1 ||
    date.getDate() !== d
  ) {
    return null;
  }
  return date;
}

function _formatJournalDate(isoDate) {
  const date = _parseLocalIsoDate(isoDate);
  if (!date) return isoDate || 'Unknown date';
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function _getMonthLabel(isoDate) {
  const date = _parseLocalIsoDate(isoDate);
  if (!date) return null;
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function _parseJournalTags(rawInput) {
  const raw = String(rawInput ?? '');
  if (!raw.trim()) {
    return { valid: true, value: [] };
  }

  const parts = raw.split(',');
  if (parts.length > JOURNAL_MAX_TAGS_COUNT) {
    return {
      valid: false,
      error: `At most ${JOURNAL_MAX_TAGS_COUNT} tags are allowed.`,
    };
  }

  const cleaned = [];
  const seenLower = new Set();

  for (const part of parts) {
    const tag = part.trim();
    if (!tag) {
      return {
        valid: false,
        error: 'Tags cannot be blank. Remove extra commas.',
      };
    }
    if (tag.length > JOURNAL_MAX_TAG_LENGTH) {
      return {
        valid: false,
        error: `Each tag must be at most ${JOURNAL_MAX_TAG_LENGTH} characters.`,
      };
    }
    const lower = tag.toLowerCase();
    if (seenLower.has(lower)) {
      return {
        valid: false,
        error: 'Duplicate tags are not allowed (case-insensitive).',
      };
    }
    seenLower.add(lower);
    cleaned.push(tag);
  }

  return { valid: true, value: cleaned };
}

function _tagsEqual(a, b) {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

function _sortJournalEntries(list) {
  return [...list].sort((a, b) => {
    const dateCmp = String(b.entry_date || '').localeCompare(String(a.entry_date || ''));
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = String(b.created_at || '').localeCompare(String(a.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

function JournalPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  // Main Content (centered, stacked) — use a div instead of <main> to avoid global `main { display:flex }` conflict
  const main = createElement('div', 'page-body');
  main.style.display = 'block';
  main.style.maxWidth = '700px';
  main.style.margin = '0 auto';
  main.style.padding = '2rem';
  main.style.paddingTop = '3rem';

  // State
  let entries = [];
  let selectedMonth = 'All';
  let isLoadingList = false;
  const deletingIds = new Set();

  // Title row
  const titleRow = createElement('div', 'page-title');
  const titleText = createElement('span', '', '📖 My Journal');
  const actions = createElement('div', 'page-title-actions');
  const newEntryBtn = PrimaryButton('✏️ New Entry', () => openJournalModal(null));
  newEntryBtn.type = 'button';
  newEntryBtn.classList.add('btn-small');
  actions.appendChild(newEntryBtn);
  titleRow.appendChild(titleText);
  titleRow.appendChild(actions);
  main.appendChild(titleRow);

  // Scope notice (honest about 50-entry page limit)
  const scopeNote = createElement(
    'p',
    'text-xs text-secondary mb-3',
    `Private to your account. Showing your latest loaded entries (up to ${JOURNAL_LIST_LIMIT}).`
  );
  main.appendChild(scopeNote);

  // Month filter row (derived strictly from loaded entries)
  const monthSelector = createElement('div', 'month-selector');
  monthSelector.style.display = 'flex';
  monthSelector.style.gap = '0.5rem';
  monthSelector.style.marginTop = '0.25rem';
  monthSelector.style.marginBottom = '1rem';
  monthSelector.style.flexWrap = 'wrap';
  main.appendChild(monthSelector);

  // Timeline wrapper
  const timeline = createElement('div', 'journal-timeline');
  main.appendChild(timeline);

  container.appendChild(main);

  const renderMonthFilters = () => {
    monthSelector.textContent = '';
    if (entries.length === 0) return;

    const monthLabels = ['All'];
    entries.forEach((entry) => {
      const label = _getMonthLabel(entry.entry_date);
      if (label && !monthLabels.includes(label)) {
        monthLabels.push(label);
      }
    });

    if (!monthLabels.includes(selectedMonth)) {
      selectedMonth = 'All';
    }

    monthLabels.forEach((month) => {
      const isActive = month === selectedMonth;
      const pill = createElement('button', `month-pill ${isActive ? 'active' : ''}`, month, {
        type: 'button',
      });
      pill.style.padding = '0.32rem 0.9rem';
      pill.style.borderRadius = '999px';
      pill.style.minWidth = '70px';
      pill.style.height = '34px';
      pill.style.border = isActive ? 'none' : '1px solid var(--border)';
      pill.style.background = isActive ? 'var(--primary)' : 'var(--bg-light)';
      pill.style.color = isActive ? '#fff' : 'var(--text-primary)';
      pill.style.cursor = 'pointer';
      pill.onclick = () => {
        selectedMonth = month;
        renderMonthFilters();
        renderTimeline();
      };
      monthSelector.appendChild(pill);
    });
  };

  const handleDelete = async (entry, deleteBtn) => {
    if (deletingIds.has(entry.id)) return;
    deletingIds.add(entry.id);
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Deleting...';

    try {
      await API.deleteJournalEntry(entry.id);
      if (!Storage.isLoggedIn() || Router.current() !== '/journal') return;
      entries = entries.filter((item) => item.id !== entry.id);
      API.showToast('Entry deleted.', 'success');
      renderMonthFilters();
      renderTimeline();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!Storage.isLoggedIn() || Router.current() !== '/journal') return;
      if (err && err.status === 404) {
        entries = entries.filter((item) => item.id !== entry.id);
        API.showToast('This journal entry was already deleted.', 'info');
        renderMonthFilters();
        renderTimeline();
        return;
      }
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to delete journal entry.';
      API.showToast(msg, 'error');
      deleteBtn.disabled = false;
      deleteBtn.textContent = '🗑️ Delete';
    } finally {
      deletingIds.delete(entry.id);
    }
  };

  const renderTimeline = () => {
    timeline.textContent = '';

    const visibleEntries =
      selectedMonth === 'All'
        ? entries
        : entries.filter((entry) => _getMonthLabel(entry.entry_date) === selectedMonth);

    if (entries.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.appendChild(
        createElement(
          'p',
          'text-secondary mb-3',
          'No journal entries yet. Write your first private reflection.'
        )
      );
      const startBtn = PrimaryButton('✏️ Write First Entry', () => openJournalModal(null));
      startBtn.type = 'button';
      emptyCard.appendChild(startBtn);
      timeline.appendChild(emptyCard);
      return;
    }

    if (visibleEntries.length === 0) {
      const emptyFilter = Card('', 'card text-center');
      emptyFilter.appendChild(
        createElement('p', 'text-secondary', `No loaded journal entries for ${selectedMonth}.`)
      );
      timeline.appendChild(emptyFilter);
      return;
    }

    visibleEntries.forEach((entry) => {
      const moodMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : null;
      const moodClass = moodMeta ? moodMeta.cssClass : 'mood-calm';
      const entryWrapper = createElement('div', `journal-entry ${moodClass}`);

      const card = createElement('div', 'journal-card');

      // Date + optional mood badge
      const metaRow = createElement('div', 'flex justify-between items-center gap-2');
      const dateEl = createElement('div', 'journal-date', _formatJournalDate(entry.entry_date));
      metaRow.appendChild(dateEl);

      if (moodMeta) {
        metaRow.appendChild(Badge(`${moodMeta.emoji} ${moodMeta.label}`, 'primary'));
      }
      card.appendChild(metaRow);

      // Title (optional in backend)
      const titleEl = createElement(
        'div',
        'journal-title',
        entry.title ? entry.title : 'Untitled Entry'
      );
      card.appendChild(titleEl);

      // Content (collapsed by default, rendered via textContent)
      const textEl = createElement('div', 'journal-text collapsed', entry.content);
      card.appendChild(textEl);

      // Expand button
      const expandBtn = createElement('button', 'expand-btn', 'Read more', { type: 'button' });
      expandBtn.onclick = () => {
        textEl.classList.toggle('collapsed');
        expandBtn.textContent = textEl.classList.contains('collapsed') ? 'Read more' : 'Show less';
      };
      card.appendChild(expandBtn);

      // Tags
      if (Array.isArray(entry.tags) && entry.tags.length > 0) {
        const tagsEl = createElement('div', 'journal-tags');
        entry.tags.forEach((tag) => {
          tagsEl.appendChild(createElement('span', 'journal-tag', tag));
        });
        card.appendChild(tagsEl);
      }

      // Actions
      const actionsEl = createElement('div', 'journal-actions');
      const reflectBtn = createElement('button', '', '✨ Reflect', {
        type: 'button',
        'data-action': 'reflect',
      });
      reflectBtn.onclick = () => openReflectionModal(entry);

      const editBtn = createElement('button', '', '✏️ Edit', { type: 'button' });
      editBtn.onclick = () => openJournalModal(entry);

      const deleteBtn = createElement('button', '', '🗑️ Delete', { type: 'button' });
      deleteBtn.onclick = () => handleDelete(entry, deleteBtn);

      actionsEl.appendChild(reflectBtn);
      actionsEl.appendChild(editBtn);
      actionsEl.appendChild(deleteBtn);
      card.appendChild(actionsEl);

      entryWrapper.appendChild(card);
      timeline.appendChild(entryWrapper);
    });
  };

  const renderLoading = () => {
    monthSelector.textContent = '';
    timeline.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.appendChild(Loader());
    wrapper.appendChild(createElement('p', 'text-secondary', 'Loading your journal...'));
    timeline.appendChild(wrapper);
  };

  const renderError = (message) => {
    monthSelector.textContent = '';
    timeline.textContent = '';
    const errCard = Card('', 'card text-center');
    errCard.appendChild(createElement('h3', 'mb-2', 'Unable to Load Journal'));
    errCard.appendChild(
      createElement(
        'p',
        'text-secondary mb-4',
        message || 'We could not load your journal entries. Please try again.'
      )
    );
    const retryBtn = PrimaryButton('Retry', () => loadEntries());
    retryBtn.type = 'button';
    errCard.appendChild(retryBtn);
    timeline.appendChild(errCard);
  };

  const openReflectionModal = (entry) => {
    if (!entry || !entry.id) return;

    const overlay = createElement('div', 'modal-overlay');
    const modal = createElement('div', 'modal');
    modal.style.maxWidth = '620px';

    let isClosed = false;
    let isGenerating = false;

    const handleRouteChange = () => {
      closeModal();
    };

    const closeModal = () => {
      if (isClosed) return;
      isClosed = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('hashchange', handleRouteChange);
      }
      overlay.remove();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', handleRouteChange);
    }

    const header = createElement('div', 'modal-header');
    header.appendChild(createElement('h2', 'modal-title', 'Journal Reflection'));
    const closeBtn = createElement('button', 'modal-close', '×', {
      type: 'button',
      'aria-label': 'Close reflection modal',
    });
    closeBtn.onclick = () => closeModal();
    header.appendChild(closeBtn);

    const modalBody = createElement('div', 'modal-body');

    // Entry context (read-only)
    const contextBox = createElement('div', 'mb-4');
    contextBox.appendChild(
      createElement('div', 'font-semibold', entry.title ? entry.title : 'Untitled Entry')
    );
    contextBox.appendChild(
      createElement('div', 'text-xs text-secondary', _formatJournalDate(entry.entry_date))
    );
    modalBody.appendChild(contextBox);

    // Per-request consent checkbox (ALWAYS unchecked initially, never persisted)
    const consentRow = createElement('div', 'flex items-start gap-2 mb-4');
    const consentCheckbox = createElement('input', 'form-checkbox', '', {
      type: 'checkbox',
      id: 'journal-ai-consent',
    });
    consentCheckbox.checked = false;
    const consentLabel = createElement(
      'label',
      'text-sm text-secondary',
      'Allow the backend to send an excerpt of this journal entry to Gemini AI for reflection. Leave unchecked to generate a local reflection without external AI.',
      { for: 'journal-ai-consent' }
    );
    consentLabel.style.cursor = 'pointer';
    consentRow.appendChild(consentCheckbox);
    consentRow.appendChild(consentLabel);
    modalBody.appendChild(consentRow);

    const errorEl = createElement('p', 'hidden', '');
    errorEl.style.cssText = 'color:var(--danger);font-size:0.85rem;margin-bottom:0.75rem;';
    modalBody.appendChild(errorEl);

    const setReflectionError = (msg) => {
      if (!msg) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
        return;
      }
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    };

    const actionsRow = createElement('div', 'flex justify-end gap-2 mb-4');
    const footerCloseBtn = SecondaryButton('Close', () => closeModal());
    footerCloseBtn.type = 'button';
    const generateBtn = createElement('button', 'btn btn-primary', 'Generate Reflection', {
      type: 'button',
      'data-action': 'generate-reflection',
    });
    actionsRow.appendChild(footerCloseBtn);
    actionsRow.appendChild(generateBtn);
    modalBody.appendChild(actionsRow);

    const resultPanel = createElement('div', 'reflection-result-panel');
    modalBody.appendChild(resultPanel);

    const renderSectionList = (parent, headingText, items) => {
      if (!Array.isArray(items) || items.length === 0) return;
      parent.appendChild(createElement('h4', 'text-sm font-semibold mt-3 mb-1', headingText));
      const ul = createElement('ul', 'flex flex-col gap-1');
      ul.style.paddingLeft = '1.25rem';
      items.forEach((item) => {
        if (typeof item === 'string' && item.trim()) {
          ul.appendChild(createElement('li', 'text-sm', item));
        }
      });
      if (ul.children.length > 0) {
        parent.appendChild(ul);
      }
    };

    const renderReflectionResult = (result) => {
      resultPanel.textContent = '';
      const isSafety = result.source === 'safety' || result.safety_triggered === true;
      const card = Card('', 'card');
      if (isSafety) {
        card.style.border = '1px solid var(--danger)';
      }

      const badgeText = isSafety
        ? 'Support & Safety Guidance'
        : result.source === 'gemini'
          ? 'Gemini AI Reflection'
          : 'Local Reflection';
      const sourceBadge = Badge(badgeText, isSafety ? 'secondary' : 'primary');
      sourceBadge.style.marginBottom = '0.5rem';
      card.appendChild(sourceBadge);

      if (!isSafety && result.source === 'fallback') {
        card.appendChild(
          createElement(
            'p',
            'text-xs text-secondary mb-2',
            _formatReflectionFallbackReason(result.fallback_reason)
          )
        );
      }

      card.appendChild(createElement('p', 'text-sm mb-2 reflection-summary', result.summary));

      renderSectionList(card, 'Observations', result.observations);
      renderSectionList(card, 'Reflection Prompts', result.reflection_prompts);
      renderSectionList(card, 'Wellbeing Suggestions', result.wellbeing_suggestions);

      const disclaimerText =
        typeof result.disclaimer === 'string' && result.disclaimer.trim()
          ? result.disclaimer.trim()
          : DEFAULT_AI_DISCLAIMER;
      card.appendChild(
        createElement('p', 'text-xs text-secondary mt-4 reflection-disclaimer', disclaimerText)
      );

      resultPanel.appendChild(card);
    };

    generateBtn.onclick = async () => {
      if (isGenerating || isClosed) return;
      isGenerating = true;
      setReflectionError('');
      generateBtn.disabled = true;
      consentCheckbox.disabled = true;
      generateBtn.textContent = 'Generating...';

      resultPanel.textContent = '';
      const loadingWrap = createElement('div', 'loader-container flex-col gap-2');
      loadingWrap.appendChild(Loader());
      loadingWrap.appendChild(
        createElement('p', 'text-secondary text-sm', 'Generating reflection...')
      );
      resultPanel.appendChild(loadingWrap);

      try {
        const result = await API.getJournalReflection({
          entry_id: entry.id,
          consent_external_ai: Boolean(consentCheckbox.checked),
        });

        if (isClosed || !Storage.isLoggedIn() || Router.current() !== '/journal') {
          closeModal();
          return;
        }

        if (
          !result ||
          typeof result !== 'object' ||
          typeof result.summary !== 'string' ||
          !result.summary.trim() ||
          !['gemini', 'fallback', 'safety'].includes(result.source)
        ) {
          throw new APIError('Unexpected reflection response from server.', { status: 502 });
        }

        renderReflectionResult(result);
      } catch (err) {
        if (err && err.status === 401) {
          closeModal();
          return;
        }
        if (isClosed || !Storage.isLoggedIn() || Router.current() !== '/journal') {
          closeModal();
          return;
        }
        if (err && err.status === 404) {
          entries = entries.filter((item) => item.id !== entry.id);
          API.showToast('This journal entry no longer exists.', 'error');
          closeModal();
          renderMonthFilters();
          renderTimeline();
          return;
        }

        resultPanel.textContent = '';
        const msg =
          err && err.status === 429
            ? (typeof err.message === 'string' && err.message) ||
              'Too many reflection requests. Please wait a moment and try again.'
            : (err && typeof err.message === 'string' && err.message) ||
              'Unable to generate reflection right now.';
        setReflectionError(msg);
        API.showToast(msg, 'error');
      } finally {
        isGenerating = false;
        if (!isClosed) {
          generateBtn.disabled = false;
          consentCheckbox.disabled = false;
          generateBtn.textContent = 'Generate Reflection';
        }
      }
    };

    modal.appendChild(header);
    modal.appendChild(modalBody);
    overlay.appendChild(modal);
    overlay.onclick = (e) => {
      if (e.target === overlay) closeModal();
    };
    document.body.appendChild(overlay);
  };

  const openJournalModal = (entry = null) => {
    const isEdit = Boolean(entry && entry.id);
    const overlay = createElement('div', 'modal-overlay');
    const modal = createElement('div', 'modal');
    modal.style.maxWidth = '620px';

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

    const header = createElement('div', 'modal-header');
    header.appendChild(
      createElement('h2', 'modal-title', isEdit ? 'Edit Entry' : 'New Journal Entry')
    );
    const closeBtn = createElement('button', 'modal-close', '×', {
      type: 'button',
      'aria-label': 'Close journal modal',
    });
    closeBtn.onclick = () => closeModal();
    header.appendChild(closeBtn);

    const modalBody = createElement('div', 'modal-body');
    const form = createElement('form', '');
    form.noValidate = true;

    // Date input
    const dateGroup = FormInput('Entry Date *', 'date', '', 'entry-date');
    dateGroup.input.value = isEdit && entry.entry_date ? entry.entry_date : _todayLocalIsoDate();

    // Mood selector (all 8 canonical backend moods + optional clear)
    const moodGroup = createElement('div', 'form-group');
    const moodLabel = createElement('label', 'form-label', 'Mood (optional)');
    const moodGrid = createElement('div', 'flex flex-wrap gap-2 mt-2');
    let selectedMood = isEdit ? entry.mood || null : null;
    const moodButtons = [];

    const syncMoodButtons = () => {
      moodButtons.forEach(({ val, btn }) => {
        const active = val === selectedMood;
        btn.className = active ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small';
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };

    const noneBtn = createElement('button', 'btn btn-secondary btn-small', 'None', {
      type: 'button',
      'data-journal-mood': '',
      'aria-pressed': selectedMood === null ? 'true' : 'false',
    });
    noneBtn.onclick = () => {
      selectedMood = null;
      syncMoodButtons();
    };
    moodButtons.push({ val: null, btn: noneBtn });
    moodGrid.appendChild(noneBtn);

    JOURNAL_MOOD_OPTIONS.forEach((opt) => {
      const btn = createElement(
        'button',
        'btn btn-secondary btn-small',
        `${opt.emoji} ${opt.label}`,
        {
          type: 'button',
          'data-journal-mood': opt.value,
          'aria-pressed': selectedMood === opt.value ? 'true' : 'false',
        }
      );
      btn.onclick = () => {
        selectedMood = selectedMood === opt.value ? null : opt.value;
        syncMoodButtons();
      };
      moodButtons.push({ val: opt.value, btn });
      moodGrid.appendChild(btn);
    });
    syncMoodButtons();

    moodGroup.appendChild(moodLabel);
    moodGroup.appendChild(moodGrid);

    // Title (optional, max 200 chars)
    const titleField = FormInput(
      `Title (optional, max ${JOURNAL_MAX_TITLE_LENGTH} chars)`,
      'text',
      'Give your entry a title',
      'entry-title'
    );
    titleField.input.value = isEdit && entry.title ? entry.title : '';

    // Content (required, max 20,000 chars)
    const initialContent = isEdit && entry.content ? entry.content : '';
    const contentGroup = createElement('div', 'form-group');
    const contentLabel = createElement(
      'label',
      'form-label',
      `What's on your mind? * (${initialContent.length}/${JOURNAL_MAX_CONTENT_LENGTH})`,
      { for: 'entry-content' }
    );
    const textarea = createElement('textarea', 'form-textarea w-full', '', {
      id: 'entry-content',
      placeholder: 'Write freely. This is your private space...',
      rows: '7',
    });
    textarea.value = initialContent;
    textarea.oninput = () => {
      contentLabel.textContent = `What's on your mind? * (${textarea.value.length}/${JOURNAL_MAX_CONTENT_LENGTH})`;
    };
    contentGroup.appendChild(contentLabel);
    contentGroup.appendChild(textarea);

    // Tags (comma-separated, up to 20 tags, 1-30 chars each, unique case-insensitively)
    const tagsGroup = FormInput(
      'Tags (optional, comma-separated, max 20)',
      'text',
      'e.g., gratitude, growth, mindfulness',
      'entry-tags'
    );
    tagsGroup.input.value =
      isEdit && Array.isArray(entry.tags) && entry.tags.length > 0 ? entry.tags.join(', ') : '';

    const formError = createElement('p', 'hidden', '');
    formError.style.cssText = 'color:var(--danger);font-size:0.85rem;margin-bottom:0.75rem;';

    const setModalError = (msg) => {
      if (!msg) {
        formError.classList.add('hidden');
        formError.textContent = '';
        return;
      }
      formError.textContent = msg;
      formError.classList.remove('hidden');
    };

    const actionsRow = createElement('div', 'flex justify-end gap-2 mt-4');
    const cancelBtn = SecondaryButton('Cancel', () => closeModal());
    cancelBtn.type = 'button';
    const saveBtn = createElement(
      'button',
      'btn btn-primary',
      isEdit ? 'Save Changes' : '💾 Save Entry',
      { type: 'submit' }
    );
    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(saveBtn);

    let isSaving = false;

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (isSaving) return;

      setModalError('');

      // Validate entry_date
      const rawDate = dateGroup.input.value.trim();
      if (!_parseLocalIsoDate(rawDate)) {
        const msg = 'Please select a valid entry date.';
        setModalError(msg);
        API.showToast(msg, 'error');
        return;
      }

      // Validate mood
      if (selectedMood !== null && !JOURNAL_MOOD_META[selectedMood]) {
        const msg = 'Please select a valid mood.';
        setModalError(msg);
        API.showToast(msg, 'error');
        return;
      }

      // Validate title (optional)
      const trimmedTitle = titleField.input.value.trim();
      if (trimmedTitle.length > JOURNAL_MAX_TITLE_LENGTH) {
        const msg = `Title must be at most ${JOURNAL_MAX_TITLE_LENGTH} characters.`;
        setModalError(msg);
        API.showToast(msg, 'error');
        return;
      }
      const nextTitle = trimmedTitle ? trimmedTitle : null;

      // Validate content (required, nonblank, preserve formatting, <= 20,000 chars)
      const rawContent = textarea.value;
      if (!rawContent.trim()) {
        const msg = 'Journal content cannot be blank.';
        setModalError(msg);
        API.showToast(msg, 'error');
        return;
      }
      if (rawContent.length > JOURNAL_MAX_CONTENT_LENGTH) {
        const msg = `Content must be at most ${JOURNAL_MAX_CONTENT_LENGTH} characters.`;
        setModalError(msg);
        API.showToast(msg, 'error');
        return;
      }

      // Validate tags
      const parsedTags = _parseJournalTags(tagsGroup.input.value);
      if (!parsedTags.valid) {
        setModalError(parsedTags.error);
        API.showToast(parsedTags.error, 'error');
        return;
      }

      if (isEdit) {
        const changes = {};
        const prevTitle = entry.title ? entry.title : null;
        if (nextTitle !== prevTitle) changes.title = nextTitle;
        if (rawContent !== entry.content) changes.content = rawContent;
        const prevMood = entry.mood ? entry.mood : null;
        if (selectedMood !== prevMood) changes.mood = selectedMood;
        if (!_tagsEqual(parsedTags.value, entry.tags || [])) changes.tags = parsedTags.value;
        if (rawDate !== entry.entry_date) changes.entry_date = rawDate;

        if (Object.keys(changes).length === 0) {
          API.showToast('No changes to save.', 'info');
          closeModal();
          return;
        }

        isSaving = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        try {
          const updated = await API.updateJournalEntry(entry.id, changes);
          if (!Storage.isLoggedIn() || Router.current() !== '/journal') {
            closeModal();
            return;
          }
          if (!updated || !updated.id) {
            throw new APIError('Unexpected response while updating journal entry.', {
              status: 502,
            });
          }
          entries = _sortJournalEntries(
            entries.map((item) => (item.id === updated.id ? updated : item))
          );
          API.showToast('Journal entry updated!', 'success');
          closeModal();
          renderMonthFilters();
          renderTimeline();
        } catch (err) {
          if (err && err.status === 401) {
            closeModal();
            return;
          }
          if (!Storage.isLoggedIn() || Router.current() !== '/journal') {
            closeModal();
            return;
          }
          if (err && err.status === 404) {
            entries = entries.filter((item) => item.id !== entry.id);
            API.showToast('This journal entry no longer exists.', 'error');
            closeModal();
            renderMonthFilters();
            renderTimeline();
            return;
          }
          const msg =
            err && typeof err.message === 'string' && err.message
              ? err.message
              : 'Unable to update journal entry.';
          setModalError(msg);
          API.showToast(msg, 'error');
          isSaving = false;
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Changes';
        }
        return;
      }

      // Create new entry
      const payload = {
        content: rawContent,
        tags: parsedTags.value,
        entry_date: rawDate,
      };
      if (nextTitle !== null) payload.title = nextTitle;
      if (selectedMood !== null) payload.mood = selectedMood;

      isSaving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';

      try {
        const created = await API.createJournalEntry(payload);
        if (!Storage.isLoggedIn() || Router.current() !== '/journal') {
          closeModal();
          return;
        }
        if (!created || !created.id) {
          throw new APIError('Unexpected response while saving journal entry.', { status: 502 });
        }
        entries = _sortJournalEntries([created, ...entries]).slice(0, JOURNAL_LIST_LIMIT);
        API.showToast('Journal entry saved!', 'success');
        closeModal();
        renderMonthFilters();
        renderTimeline();
      } catch (err) {
        if (err && err.status === 401) {
          closeModal();
          return;
        }
        if (!Storage.isLoggedIn() || Router.current() !== '/journal') {
          closeModal();
          return;
        }
        const msg =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to save journal entry.';
        setModalError(msg);
        API.showToast(msg, 'error');
        isSaving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Save Entry';
      }
    };

    form.appendChild(dateGroup.container);
    form.appendChild(moodGroup);
    form.appendChild(titleField.container);
    form.appendChild(contentGroup);
    form.appendChild(tagsGroup.container);
    form.appendChild(formError);
    form.appendChild(actionsRow);
    modalBody.appendChild(form);

    modal.appendChild(header);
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

  const loadEntries = async () => {
    if (isLoadingList) return;
    isLoadingList = true;
    renderLoading();

    try {
      const data = await API.listJournalEntries({ limit: JOURNAL_LIST_LIMIT, offset: 0 });
      if (!Storage.isLoggedIn() || Router.current() !== '/journal') return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected journal history response.', { status: 502 });
      }
      entries = data;
      renderMonthFilters();
      renderTimeline();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!Storage.isLoggedIn() || Router.current() !== '/journal') return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load your journal entries.';
      API.showToast(msg, 'error');
      renderError(msg);
    } finally {
      isLoadingList = false;
    }
  };

  loadEntries();
  return container;
}

Router.register('/journal', JournalPage);
