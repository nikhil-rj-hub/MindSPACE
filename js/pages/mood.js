// Mood Tracking Page (#/moods)

const MOOD_OPTIONS = [
  { value: 'happy', label: 'Happy', emoji: '😊' },
  { value: 'loved', label: 'Loved', emoji: '😍' },
  { value: 'calm', label: 'Calm', emoji: '😌' },
  { value: 'content', label: 'Content', emoji: '🙂' },
  { value: 'meh', label: 'Meh', emoji: '😐' },
  { value: 'tired', label: 'Tired', emoji: '😴' },
  { value: 'sad', label: 'Sad', emoji: '😔' },
  { value: 'angry', label: 'Angry', emoji: '😤' },
];

const MOOD_META = Object.fromEntries(MOOD_OPTIONS.map((m) => [m.value, m]));
const MAX_MOOD_NOTES_LENGTH = 2000;
const MOOD_LIST_LIMIT = 50;
const MOOD_INSIGHTS_LIMIT_OPTIONS = [10, 20, 30, 50];
const DEFAULT_MOOD_INSIGHTS_LIMIT = 30;
const DEFAULT_MOOD_AI_DISCLAIMER =
  'MindSpace provides general wellbeing reflections, not medical advice, clinical diagnosis, or treatment.';

function _formatMoodInsightsFallbackReason(reason) {
  switch (reason) {
    case 'consent_not_given':
      return 'Generated locally without external AI (external AI consent not enabled).';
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

function _formatMoodTimestamp(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) return 'Unknown time';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return 'Unknown time';
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function _parseOptionalIntensity(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) return { valid: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error: 'Intensity must be a whole number from 1 to 10.' };
  }
  const num = Number.parseInt(trimmed, 10);
  if (num < 1 || num > 10) {
    return { valid: false, error: 'Intensity must be between 1 and 10.' };
  }
  return { valid: true, value: num };
}

function _computeMoodSummary(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const counts = {};
  let intensitySum = 0;
  let intensityCount = 0;

  entries.forEach((entry) => {
    if (entry && typeof entry.mood === 'string') {
      counts[entry.mood] = (counts[entry.mood] || 0) + 1;
    }
    if (entry && typeof entry.intensity === 'number' && Number.isInteger(entry.intensity)) {
      intensitySum += entry.intensity;
      intensityCount += 1;
    }
  });

  let topCount = 0;
  Object.values(counts).forEach((count) => {
    if (count > topCount) {
      topCount = count;
    }
  });

  const topMoods =
    topCount > 0
      ? Object.entries(counts)
          .filter(([, count]) => count === topCount)
          .map(([mood]) => mood)
      : [];

  return {
    total: entries.length,
    topMood: topMoods.length === 1 ? topMoods[0] : null,
    topMoods,
    topCount,
    avgIntensity:
      intensityCount > 0 ? (intensitySum / intensityCount).toFixed(1) : null,
    latestMood: entries[0]?.mood || null,
  };
}

function MoodPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body mood-page-body');

  const titleRow = createElement('div', 'page-title');
  titleRow.appendChild(createElement('span', '', 'Mood Tracker'));
  body.appendChild(titleRow);
  body.appendChild(
    createElement(
      'p',
      'page-subtitle',
      'Pause for a moment to log how you feel, notice patterns over time, and generate optional reflections.'
    )
  );

  // State
  let entries = [];
  let isLoadingList = false;
  let isCreating = false;
  const deletingIds = new Set();

  // --- Create Mood Form Card ---
  const createCard = Card('', 'card mood-checkin-card mb-6');
  const formHeading = createElement('h3', 'mb-4', 'How are you feeling right now?');
  const form = createElement('form', '');
  form.noValidate = true;

  let selectedMood = '';
  const moodGroup = createElement('div', 'form-group');
  const moodLabel = createElement('label', 'form-label', 'Mood *');
  const moodGrid = createElement('div', 'mood-selector-grid', '', {
    role: 'group',
    'aria-label': 'Select your mood',
  });
  const moodButtons = [];

  const updateMoodSelection = (value) => {
    selectedMood = value;
    moodButtons.forEach(({ val, btn }) => {
      const active = val === selectedMood;
      btn.className = active ? 'mood-option mood-option--selected' : 'mood-option';
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  MOOD_OPTIONS.forEach((opt) => {
    const btn = createElement(
      'button',
      'mood-option',
      `${opt.emoji} ${opt.label}`,
      { type: 'button', 'data-mood': opt.value, 'aria-pressed': 'false' }
    );
    btn.onclick = () => updateMoodSelection(opt.value);
    moodButtons.push({ val: opt.value, btn });
    moodGrid.appendChild(btn);
  });

  moodGroup.appendChild(moodLabel);
  moodGroup.appendChild(moodGrid);

  const detailsRow = createElement('div', 'mood-form-row');
  const intensityField = FormInput(
    'Intensity (1–10, optional)',
    'number',
    'Leave blank or enter 1–10',
    'mood-intensity'
  );
  intensityField.input.setAttribute('min', '1');
  intensityField.input.setAttribute('max', '10');
  intensityField.input.setAttribute('step', '1');

  const notesGroup = createElement('div', 'form-group');
  const notesLabel = createElement(
    'label',
    'form-label',
    `Notes (optional, 0/${MAX_MOOD_NOTES_LENGTH})`,
    { for: 'mood-notes' }
  );
  const notesInput = createElement('textarea', 'form-textarea', '', {
    id: 'mood-notes',
    placeholder: 'Add any context or thoughts...',
    rows: '3',
  });
  notesInput.style.minHeight = '84px';
  notesInput.oninput = () => {
    notesLabel.textContent = `Notes (optional, ${notesInput.value.length}/${MAX_MOOD_NOTES_LENGTH})`;
  };
  notesGroup.appendChild(notesLabel);
  notesGroup.appendChild(notesInput);
  detailsRow.appendChild(intensityField.container);
  detailsRow.appendChild(notesGroup);

  const formError = createElement('p', 'mood-form-error hidden', '', { role: 'alert' });

  const submitBtn = createElement('button', 'btn btn-primary', 'Log Mood', {
    type: 'submit',
  });

  const setCreateError = (msg) => {
    if (!msg) {
      formError.classList.add('hidden');
      formError.textContent = '';
      return;
    }
    formError.textContent = msg;
    formError.classList.remove('hidden');
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (isCreating) return;

    setCreateError('');

    if (!selectedMood || !MOOD_META[selectedMood]) {
      const msg = 'Please select a mood.';
      setCreateError(msg);
      API.showToast(msg, 'error');
      return;
    }

    const parsedIntensity = _parseOptionalIntensity(intensityField.input.value);
    if (!parsedIntensity.valid) {
      setCreateError(parsedIntensity.error);
      API.showToast(parsedIntensity.error, 'error');
      return;
    }

    const rawNotes = notesInput.value.trim();
    if (rawNotes.length > MAX_MOOD_NOTES_LENGTH) {
      const msg = `Notes must be at most ${MAX_MOOD_NOTES_LENGTH} characters.`;
      setCreateError(msg);
      API.showToast(msg, 'error');
      return;
    }

    isCreating = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';

    try {
      const payload = { mood: selectedMood };
      if (parsedIntensity.value !== null) payload.intensity = parsedIntensity.value;
      if (rawNotes) payload.notes = rawNotes;

      const created = await API.createMood(payload);
      if (!Storage.isLoggedIn() || Router.current() !== '/moods') return;

      if (!created || !created.id) {
        throw new APIError('Unexpected response while saving mood.', { status: 502 });
      }

      entries = [created, ...entries].slice(0, MOOD_LIST_LIMIT);
      updateMoodSelection('');
      intensityField.input.value = '';
      notesInput.value = '';
      notesLabel.textContent = `Notes (optional, 0/${MAX_MOOD_NOTES_LENGTH})`;
      API.showToast('Mood logged!', 'success');
      renderSummary();
      renderHistory();
    } catch (err) {
      if (err && err.status === 401) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to save mood entry.';
      setCreateError(msg);
      API.showToast(msg, 'error');
    } finally {
      isCreating = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Log Mood';
    }
  };

  form.appendChild(moodGroup);
  form.appendChild(detailsRow);
  form.appendChild(formError);
  form.appendChild(submitBtn);
  createCard.appendChild(formHeading);
  createCard.appendChild(form);
  body.appendChild(createCard);

  // --- Summary / Analytics Container (derived strictly from real backend data) ---
  const summarySection = createElement('div', 'mb-6');
  body.appendChild(summarySection);

  // --- Wellbeing Insights Card (Phase 11.2) ---
  const insightsSection = createElement('div', 'mb-6');
  body.appendChild(insightsSection);

  // --- History Container ---
  const historyHeading = createElement('h3', 'mb-4', 'Mood History');
  const historyContainer = createElement('div', 'mood-history flex flex-col gap-3');
  body.appendChild(historyHeading);
  body.appendChild(historyContainer);

  container.appendChild(body);

  // --- Wellbeing Insights Controls & Lifecycle ---
  let isGeneratingInsights = false;
  let insightsRequestSeq = 0;

  const isOnMoodsRoute = () => Storage.isLoggedIn() && Router.current() === '/moods';

  const buildInsightsCard = () => {
    insightsSection.textContent = '';
    const card = Card('', 'card mood-insights-card');
    card.appendChild(createElement('h3', 'mb-2', 'Wellbeing Insights'));
    card.appendChild(
      createElement(
        'p',
        'text-sm text-secondary mb-4',
        'Generate a reflection from your recent mood check-ins. Local reflections work without external AI.'
      )
    );

    // Recent check-ins limit selector
    const limitGroup = createElement('div', 'form-group mb-3');
    limitGroup.appendChild(
      createElement('label', 'form-label', 'Recent check-ins to include', {
        for: 'mood-insights-limit',
      })
    );
    const limitSelect = createElement('select', 'form-input', '', {
      id: 'mood-insights-limit',
    });
    limitSelect.style.width = 'auto';
    limitSelect.style.minWidth = '180px';
    MOOD_INSIGHTS_LIMIT_OPTIONS.forEach((optVal) => {
      const opt = createElement('option', '', `Latest ${optVal} check-ins`, {
        value: String(optVal),
      });
      limitSelect.appendChild(opt);
    });
    limitSelect.value = String(DEFAULT_MOOD_INSIGHTS_LIMIT);
    limitGroup.appendChild(limitSelect);
    card.appendChild(limitGroup);

    const consentBox = createElement('div', 'mood-consent-box');

    // Independent include_notes checkbox (unchecked by default, never persisted)
    const notesConsentRow = createElement('div', 'mood-consent-row');
    const includeNotesCheckbox = createElement('input', 'form-checkbox', '', {
      type: 'checkbox',
      id: 'mood-insights-include-notes',
    });
    includeNotesCheckbox.checked = false;
    const includeNotesLabel = createElement(
      'label',
      'text-sm text-secondary',
      'Include my mood notes in this reflection (excluded unless checked).',
      { for: 'mood-insights-include-notes' }
    );
    includeNotesLabel.style.cursor = 'pointer';
    notesConsentRow.appendChild(includeNotesCheckbox);
    notesConsentRow.appendChild(includeNotesLabel);
    consentBox.appendChild(notesConsentRow);

    // Independent allow_external_ai checkbox (unchecked by default, never persisted)
    const externalConsentRow = createElement('div', 'mood-consent-row');
    const allowExternalCheckbox = createElement('input', 'form-checkbox', '', {
      type: 'checkbox',
      id: 'mood-insights-allow-external',
    });
    allowExternalCheckbox.checked = false;
    const allowExternalLabel = createElement(
      'label',
      'text-sm text-secondary',
      'Allow the backend to send my recent mood summary (and mood notes only if checked above) to Gemini AI. Leave unchecked for a local reflection without external AI.',
      { for: 'mood-insights-allow-external' }
    );
    allowExternalLabel.style.cursor = 'pointer';
    externalConsentRow.appendChild(allowExternalCheckbox);
    externalConsentRow.appendChild(allowExternalLabel);
    consentBox.appendChild(externalConsentRow);
    card.appendChild(consentBox);

    const insightsError = createElement('p', 'mood-form-error hidden', '', { role: 'alert' });
    card.appendChild(insightsError);

    const setInsightsError = (msg) => {
      if (!msg) {
        insightsError.classList.add('hidden');
        insightsError.textContent = '';
        return;
      }
      insightsError.textContent = msg;
      insightsError.classList.remove('hidden');
    };

    const generateBtn = createElement('button', 'btn btn-primary btn-small', 'Generate Insights', {
      type: 'button',
      'data-action': 'generate-mood-insights',
    });
    card.appendChild(generateBtn);

    const resultPanel = createElement('div', 'mood-insights-result mt-4');
    card.appendChild(resultPanel);

    const renderList = (parent, heading, items) => {
      if (!Array.isArray(items) || items.length === 0) return;
      parent.appendChild(createElement('h4', 'text-sm font-semibold mt-3 mb-1', heading));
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

    const renderInsightsResult = (result) => {
      resultPanel.textContent = '';
      const isSafety = result.source === 'safety' || result.safety_triggered === true;
      const box = Card(
        '',
        isSafety ? 'mood-insights-output mood-insights-output--safety' : 'mood-insights-output'
      );

      const badgeText = isSafety
        ? 'Support & Safety Guidance'
        : result.source === 'gemini'
          ? 'Gemini AI Reflection'
          : 'Local Reflection';
      const badge = Badge(badgeText, isSafety ? 'secondary' : 'primary');
      badge.style.marginBottom = '0.5rem';
      box.appendChild(badge);

      if (!isSafety && result.source === 'fallback') {
        box.appendChild(
          createElement(
            'p',
            'text-xs text-secondary mb-2',
            _formatMoodInsightsFallbackReason(result.fallback_reason)
          )
        );
      }

      box.appendChild(createElement('p', 'text-sm mb-2 mood-insights-summary', result.summary));

      renderList(box, 'Observations', result.observations);
      renderList(box, 'Reflection Prompts', result.reflection_prompts);
      renderList(box, 'Wellbeing Suggestions', result.wellbeing_suggestions);

      const disclaimerText =
        typeof result.disclaimer === 'string' && result.disclaimer.trim()
          ? result.disclaimer.trim()
          : DEFAULT_MOOD_AI_DISCLAIMER;
      box.appendChild(
        createElement('p', 'text-xs text-secondary mt-4 mood-insights-disclaimer', disclaimerText)
      );

      resultPanel.appendChild(box);
    };

    generateBtn.onclick = async () => {
      if (isGeneratingInsights) return;
      isGeneratingInsights = true;
      const reqSeq = ++insightsRequestSeq;
      setInsightsError('');

      generateBtn.disabled = true;
      limitSelect.disabled = true;
      includeNotesCheckbox.disabled = true;
      allowExternalCheckbox.disabled = true;
      generateBtn.textContent = 'Generating...';

      resultPanel.textContent = '';
      const loadingWrap = createElement('div', 'loader-container flex-col gap-2');
      loadingWrap.appendChild(Loader());
      loadingWrap.appendChild(
        createElement('p', 'text-secondary text-sm', 'Generating wellbeing insights...')
      );
      resultPanel.appendChild(loadingWrap);

      const parsedLimit = Number.parseInt(limitSelect.value, 10);
      const limit = MOOD_INSIGHTS_LIMIT_OPTIONS.includes(parsedLimit)
        ? parsedLimit
        : DEFAULT_MOOD_INSIGHTS_LIMIT;

      try {
        const result = await API.getMoodInsights({
          limit,
          include_notes: Boolean(includeNotesCheckbox.checked),
          allow_external_ai: Boolean(allowExternalCheckbox.checked),
        });

        if (!isOnMoodsRoute() || reqSeq !== insightsRequestSeq) return;

        if (
          !result ||
          typeof result !== 'object' ||
          typeof result.summary !== 'string' ||
          !result.summary.trim() ||
          !['gemini', 'fallback', 'safety'].includes(result.source)
        ) {
          throw new APIError('Unexpected insights response from server.', { status: 502 });
        }

        renderInsightsResult(result);
      } catch (err) {
        if (err && err.status === 401) return;
        if (!isOnMoodsRoute() || reqSeq !== insightsRequestSeq) return;

        resultPanel.textContent = '';
        const msg =
          err && err.status === 429
            ? (typeof err.message === 'string' && err.message) ||
              'Too many insight requests. Please wait a moment and try again.'
            : (err && typeof err.message === 'string' && err.message) ||
              'Unable to generate wellbeing insights right now.';
        setInsightsError(msg);
        API.showToast(msg, 'error');
      } finally {
        if (reqSeq === insightsRequestSeq) {
          isGeneratingInsights = false;
          generateBtn.disabled = false;
          limitSelect.disabled = false;
          includeNotesCheckbox.disabled = false;
          allowExternalCheckbox.disabled = false;
          generateBtn.textContent = 'Generate Insights';
        }
      }
    };

    insightsSection.appendChild(card);
  };

  buildInsightsCard();

  const renderSummary = () => {
    summarySection.textContent = '';
    const card = Card('', 'card');
    const title = createElement('h3', 'mb-2', 'Mood Summary');
    card.appendChild(title);

    const summary = _computeMoodSummary(entries);
    if (!summary) {
      card.appendChild(
        createElement(
          'p',
          'text-secondary text-sm',
          'No mood data yet. Log a check-in to see your real summary.'
        )
      );
      summarySection.appendChild(card);
      return;
    }

    const subtitle = createElement(
      'p',
      'text-xs text-secondary mb-3',
      `Based on your latest loaded check-ins (up to ${MOOD_LIST_LIMIT}).`
    );
    card.appendChild(subtitle);

    const statsRow = createElement('div', 'mood-summary-grid');

    const addStat = (label, value) => {
      const box = createElement('div', 'dashboard-stat');
      const lblEl = createElement('div', 'dashboard-stat__label', label);
      const valEl = createElement('div', 'dashboard-stat__value', value);
      box.appendChild(lblEl);
      box.appendChild(valEl);
      statsRow.appendChild(box);
    };

    let mostFrequentDisplay = 'N/A';
    if (summary.topMoods.length === 1) {
      const topMeta = MOOD_META[summary.topMoods[0]];
      mostFrequentDisplay = topMeta
        ? `${topMeta.emoji} ${topMeta.label}`
        : summary.topMoods[0];
    } else if (summary.topMoods.length > 1) {
      const tiedLabels = summary.topMoods.map((mood) => {
        const meta = MOOD_META[mood];
        return meta ? meta.label : mood;
      });
      mostFrequentDisplay = `Tie: ${tiedLabels.join(', ')}`;
    }

    addStat('Loaded Entries', String(summary.total));
    addStat('Most Frequent', mostFrequentDisplay);
    addStat(
      'Avg Intensity',
      summary.avgIntensity !== null ? `${summary.avgIntensity} / 10` : 'Not logged'
    );

    card.appendChild(statsRow);
    summarySection.appendChild(card);
  };

  const openEditModal = (entry) => {
    const overlay = createElement('div', 'modal-overlay');
    const modal = createElement('div', 'modal');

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
    header.appendChild(createElement('h2', 'modal-title', 'Edit Mood Entry'));
    const closeBtn = createElement('button', 'modal-close', '×', {
      type: 'button',
      'aria-label': 'Close edit modal',
    });
    closeBtn.onclick = () => closeModal();
    header.appendChild(closeBtn);

    const modalBody = createElement('div', 'modal-body');
    const editForm = createElement('form', '');
    editForm.noValidate = true;

    let editMood = entry.mood;
    const editMoodGroup = createElement('div', 'form-group');
    editMoodGroup.appendChild(createElement('label', 'form-label', 'Mood *'));
    const editMoodGrid = createElement('div', 'flex flex-wrap gap-2 mt-2');
    const editMoodBtns = [];

    const syncEditMood = (val) => {
      editMood = val;
      editMoodBtns.forEach(({ v, b }) => {
        b.className = v === editMood ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small';
      });
    };

    MOOD_OPTIONS.forEach((opt) => {
      const b = createElement(
        'button',
        opt.value === editMood ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small',
        `${opt.emoji} ${opt.label}`,
        { type: 'button', 'data-edit-mood': opt.value }
      );
      b.onclick = () => syncEditMood(opt.value);
      editMoodBtns.push({ v: opt.value, b });
      editMoodGrid.appendChild(b);
    });
    editMoodGroup.appendChild(editMoodGrid);

    const editIntensity = FormInput(
      'Intensity (1–10, blank to clear)',
      'number',
      '1–10',
      'edit-mood-intensity'
    );
    editIntensity.input.value =
      entry.intensity !== null && entry.intensity !== undefined ? String(entry.intensity) : '';

    const editNotesGroup = createElement('div', 'form-group');
    editNotesGroup.appendChild(
      createElement('label', 'form-label', 'Notes (blank to clear)', { for: 'edit-mood-notes' })
    );
    const editNotes = createElement('textarea', 'form-textarea', '', {
      id: 'edit-mood-notes',
      rows: '4',
    });
    editNotes.value = entry.notes || '';
    editNotesGroup.appendChild(editNotes);

    const editError = createElement('p', 'hidden', '');
    editError.style.cssText = 'color:var(--danger);font-size:0.85rem;margin-bottom:0.75rem;';

    const actionsRow = createElement('div', 'flex justify-end gap-2 mt-4');
    const cancelBtn = SecondaryButton('Cancel', () => closeModal());
    cancelBtn.type = 'button';
    const saveBtn = createElement('button', 'btn btn-primary', 'Save Changes', { type: 'submit' });
    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(saveBtn);

    let isSaving = false;

    editForm.onsubmit = async (e) => {
      e.preventDefault();
      if (isSaving) return;

      editError.classList.add('hidden');
      editError.textContent = '';

      if (!editMood || !MOOD_META[editMood]) {
        editError.textContent = 'Please select a valid mood.';
        editError.classList.remove('hidden');
        return;
      }

      const parsedInt = _parseOptionalIntensity(editIntensity.input.value);
      if (!parsedInt.valid) {
        editError.textContent = parsedInt.error;
        editError.classList.remove('hidden');
        return;
      }

      const trimmedNotes = editNotes.value.trim();
      if (trimmedNotes.length > MAX_MOOD_NOTES_LENGTH) {
        editError.textContent = `Notes must be at most ${MAX_MOOD_NOTES_LENGTH} characters.`;
        editError.classList.remove('hidden');
        return;
      }
      const nextNotes = trimmedNotes ? trimmedNotes : null;

      const changes = {};
      if (editMood !== entry.mood) changes.mood = editMood;
      const prevIntensity =
        entry.intensity !== undefined ? entry.intensity : null;
      if (parsedInt.value !== prevIntensity) changes.intensity = parsedInt.value;
      const prevNotes = entry.notes ? entry.notes : null;
      if (nextNotes !== prevNotes) changes.notes = nextNotes;

      if (Object.keys(changes).length === 0) {
        API.showToast('No changes to save.', 'info');
        closeModal();
        return;
      }

      isSaving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';

      try {
        const updated = await API.updateMood(entry.id, changes);
        if (!Storage.isLoggedIn() || Router.current() !== '/moods') {
          closeModal();
          return;
        }
        if (!updated || !updated.id) {
          throw new APIError('Unexpected response while updating mood.', { status: 502 });
        }
        entries = entries.map((item) => (item.id === updated.id ? updated : item));
        API.showToast('Mood updated!', 'success');
        closeModal();
        renderSummary();
        renderHistory();
      } catch (err) {
        if (err && err.status === 401) {
          closeModal();
          return;
        }
        if (!Storage.isLoggedIn() || Router.current() !== '/moods') {
          closeModal();
          return;
        }
        if (err && err.status === 404) {
          entries = entries.filter((item) => item.id !== entry.id);
          API.showToast('This mood entry no longer exists.', 'error');
          closeModal();
          renderSummary();
          renderHistory();
          return;
        }
        const msg =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to update mood entry.';
        editError.textContent = msg;
        editError.classList.remove('hidden');
        API.showToast(msg, 'error');
        isSaving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    };

    editForm.appendChild(editMoodGroup);
    editForm.appendChild(editIntensity.container);
    editForm.appendChild(editNotesGroup);
    editForm.appendChild(editError);
    editForm.appendChild(actionsRow);
    modalBody.appendChild(editForm);

    modal.appendChild(header);
    modal.appendChild(modalBody);
    overlay.appendChild(modal);
    overlay.onclick = (e) => {
      if (e.target === overlay) closeModal();
    };
    document.body.appendChild(overlay);
  };

  const handleDelete = async (entry, deleteBtn) => {
    if (deletingIds.has(entry.id)) return;
    deletingIds.add(entry.id);
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Deleting...';

    try {
      await API.deleteMood(entry.id);
      if (!Storage.isLoggedIn() || Router.current() !== '/moods') return;
      entries = entries.filter((item) => item.id !== entry.id);
      API.showToast('Mood entry deleted.', 'success');
      renderSummary();
      renderHistory();
    } catch (err) {
      if (err && err.status === 401) return;
      if (err && err.status === 404) {
        entries = entries.filter((item) => item.id !== entry.id);
        API.showToast('Mood entry was already deleted.', 'info');
        renderSummary();
        renderHistory();
        return;
      }
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to delete mood entry.';
      API.showToast(msg, 'error');
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Delete';
    } finally {
      deletingIds.delete(entry.id);
    }
  };

  const renderHistory = () => {
    historyContainer.textContent = '';

    if (entries.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.appendChild(
        createElement('p', 'text-secondary', 'No mood entries recorded yet.')
      );
      historyContainer.appendChild(emptyCard);
      return;
    }

    entries.forEach((entry) => {
      const card = Card('', 'card mood-entry-card');
      const topRow = createElement('div', 'mood-entry-header');

      const meta = MOOD_META[entry.mood] || { emoji: '•', label: entry.mood };
      const leftInfo = createElement('div', 'flex items-center gap-3');
      const moodTitle = createElement(
        'span',
        'font-semibold text-base mood-entry-label',
        `${meta.emoji} ${meta.label}`
      );
      leftInfo.appendChild(moodTitle);

      if (entry.intensity !== null && entry.intensity !== undefined) {
        leftInfo.appendChild(Badge(`Intensity ${entry.intensity}/10`, 'primary'));
      }

      const timeEl = createElement(
        'span',
        'text-xs text-secondary',
        _formatMoodTimestamp(entry.recorded_at)
      );

      topRow.appendChild(leftInfo);
      topRow.appendChild(timeEl);
      card.appendChild(topRow);

      if (entry.notes) {
        const isLongNote = entry.notes.length > 240;
        const notesP = createElement(
          'p',
          isLongNote ? 'mood-entry-notes mood-entry-notes--clamped' : 'mood-entry-notes',
          entry.notes
        );
        card.appendChild(notesP);
        if (isLongNote) {
          let expanded = false;
          const toggleNoteBtn = createElement('button', 'expand-btn', 'Show more', {
            type: 'button',
          });
          toggleNoteBtn.onclick = () => {
            expanded = !expanded;
            notesP.className = expanded
              ? 'mood-entry-notes'
              : 'mood-entry-notes mood-entry-notes--clamped';
            toggleNoteBtn.textContent = expanded ? 'Show less' : 'Show more';
          };
          card.appendChild(toggleNoteBtn);
        }
      }

      const actions = createElement('div', 'flex gap-2 mt-4');
      const editBtn = SecondaryButton('Edit', () => openEditModal(entry));
      editBtn.type = 'button';
      editBtn.classList.add('btn-small');

      const deleteBtn = createElement('button', 'btn btn-ghost btn-small', 'Delete', {
        type: 'button',
      });
      deleteBtn.style.color = 'var(--danger)';
      deleteBtn.onclick = () => handleDelete(entry, deleteBtn);

      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
      card.appendChild(actions);

      historyContainer.appendChild(card);
    });
  };

  const renderListLoading = () => {
    summarySection.textContent = '';
    historyContainer.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.appendChild(Loader());
    wrapper.appendChild(createElement('p', 'text-secondary', 'Loading your mood history...'));
    historyContainer.appendChild(wrapper);
  };

  const renderListError = (message) => {
    summarySection.textContent = '';
    historyContainer.textContent = '';
    const errCard = Card('', 'card text-center');
    errCard.appendChild(createElement('h3', 'mb-2', 'Unable to Load Mood History'));
    errCard.appendChild(
      createElement(
        'p',
        'text-secondary mb-4',
        message || 'We could not load your mood history. Please try again.'
      )
    );
    const retryBtn = PrimaryButton('Retry', () => loadMoods());
    retryBtn.type = 'button';
    errCard.appendChild(retryBtn);
    historyContainer.appendChild(errCard);
  };

  const loadMoods = async () => {
    if (isLoadingList) return;
    isLoadingList = true;
    renderListLoading();

    try {
      const data = await API.listMoods({ limit: MOOD_LIST_LIMIT, offset: 0 });
      if (!Storage.isLoggedIn() || Router.current() !== '/moods') return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected mood history response.', { status: 502 });
      }
      entries = data;
      renderSummary();
      renderHistory();
    } catch (err) {
      if (err && err.status === 401) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load your mood history.';
      API.showToast(msg, 'error');
      renderListError(msg);
    } finally {
      isLoadingList = false;
    }
  };

  loadMoods();
  return container;
}

Router.register('/moods', MoodPage);
