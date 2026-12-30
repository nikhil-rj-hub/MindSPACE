// Resources Page (#/resources) — Curated Wellbeing Reference Library

const CURATED_WELLBEING_GUIDES = [
  {
    id: 'breathing-478',
    category: 'Anxiety & Stress',
    title: '4-7-8 Calming Breath',
    summary: 'A simple paced breathing exercise to help slow your heart rate and ease tension.',
    steps: [
      'Sit comfortably with your shoulders relaxed and exhale completely through your mouth.',
      'Inhale quietly through your nose for 4 seconds.',
      'Hold your breath gently for 7 seconds (shorten to 4 seconds if lightheaded).',
      'Exhale slowly and audibly through your mouth for 8 seconds.',
      'Repeat for 3 to 4 cycles, then return to natural breathing.',
    ],
  },
  {
    id: 'grounding-54321',
    category: 'Grounding',
    title: '5-4-3-2-1 Sensory Grounding',
    summary: 'Reconnect with the present moment when feeling overwhelmed or racing thoughts appear.',
    steps: [
      'Notice 5 things you can see around you.',
      'Notice 4 things you can physically feel (chair, feet on floor, fabric).',
      'Notice 3 things you can hear right now.',
      'Notice 2 things you can smell (or favorite scents you recall).',
      'Notice 1 thing you can taste or one calm thought you can anchor to.',
    ],
  },
  {
    id: 'sleep-wind-down',
    category: 'Sleep & Rest',
    title: 'Evening Wind-Down Routine',
    summary: 'Evidence-based habits that help signal to your nervous system that it is time to rest.',
    steps: [
      'Set a consistent sleep and wake window, even on weekends.',
      'Dim bright overhead lights and step away from stimulating screens 30–60 minutes before bed.',
      'Write down tomorrow’s top tasks in your private Journal so your mind does not have to hold them.',
      'Keep your sleeping space cool, quiet, and dark.',
    ],
  },
  {
    id: 'thought-reframing',
    category: 'Cognitive Care',
    title: 'Gentle Thought Reframing',
    summary: 'Step back from harsh self-criticism and test unhelpful automatic thoughts.',
    steps: [
      'Write down the stressful thought as it occurred.',
      'Ask: What concrete evidence supports this thought, and what evidence points another way?',
      'Ask: What would I say to a close friend experiencing the same situation?',
      'Draft a balanced, realistic alternative thought without forcing toxic positivity.',
    ],
  },
  {
    id: 'micro-breaks',
    category: 'Daily Balance',
    title: 'Five-Minute Reset Break',
    summary: 'Short restorative pauses during demanding work or study blocks.',
    steps: [
      'Step away from your desk or screen for 5 minutes.',
      'Drink a glass of water and stretch your neck, wrists, and back.',
      'Look at a distant object for 20 seconds to relax eye strain.',
      'Check in with how you feel and log a quick mood check-in if helpful.',
    ],
  },
  {
    id: 'mindful-check-in',
    category: 'Mindfulness',
    title: 'Three-Minute Body Scan',
    summary: 'Build awareness of physical tension and emotional state without judgment.',
    steps: [
      'Close or soften your eyes and take two slow breaths.',
      'Bring attention from the top of your head down through your jaw, shoulders, chest, and hands.',
      'Notice areas of tightness or ease without trying to force them away.',
      'Take one final steady breath before continuing your day.',
    ],
  },
];

function ResourcesPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body');

  // Page hero — title left, illustration right
  const pageHero = createElement('div', 'page-hero');
  const titleRow = createElement('div', 'page-title');
  titleRow.appendChild(createElement('span', '', 'Resources'));
  pageHero.appendChild(titleRow);

  const heroIllustration = createElement('img', 'page-hero__illustration', '', {
    src: '../public/singlePersonFlipped.svg',
    alt: 'Wellbeing resources illustration',
  });
  pageHero.appendChild(heroIllustration);
  body.appendChild(pageHero);

  const viewRoot = createElement('div', 'resources-view-root');
  body.appendChild(viewRoot);
  container.appendChild(body);

  const renderLibrary = () => {
    viewRoot.textContent = '';

    const notice = createElement(
      'p',
      'page-subtitle',
      'Curated wellbeing reference guides for everyday practice. Read any guide on-page below.'
    );
    viewRoot.appendChild(notice);

    const grid = createElement('div', 'resources-grid');

    CURATED_WELLBEING_GUIDES.forEach((guide) => {
      const card = createElement('div', 'resource-card', '', {
        role: 'button',
        tabindex: '0',
      });
      card.setAttribute('data-guide-id', guide.id);

      const categoryBadge = Badge(guide.category, 'primary');
      const title = createElement('h3', 'resource-card__title', guide.title);
      const desc = createElement('p', 'resource-card__desc', guide.summary);

      const readBtn = SecondaryButton('Read Guide', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        renderGuideDetail(guide);
      });
      readBtn.type = 'button';
      readBtn.classList.add('btn-small', 'mt-2');

      card.appendChild(categoryBadge);
      card.appendChild(title);
      card.appendChild(desc);
      card.appendChild(readBtn);
      card.onclick = () => renderGuideDetail(guide);
      card.onkeydown = (e) => {
        if (e && (e.key === 'Enter' || e.key === ' ')) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          renderGuideDetail(guide);
        }
      };

      grid.appendChild(card);
    });

    viewRoot.appendChild(grid);

    // Honest support note
    const supportCard = createElement('div', 'resource-support-card');
    supportCard.appendChild(createElement('h3', 'section-heading', 'Need Immediate Support?'));
    supportCard.appendChild(
      createElement(
        'p',
        'text-sm text-secondary mb-0',
        'These guides are curated reference material and are not a substitute for professional medical or mental health care. If you are in immediate distress, please reach out to local emergency services or a crisis helpline in your area.'
      )
    );
    viewRoot.appendChild(supportCard);
  };

  const renderGuideDetail = (guide) => {
    viewRoot.textContent = '';

    const backBtn = createElement('button', 'event-back-btn mb-4', '← Back to Resources', {
      type: 'button',
    });
    backBtn.onclick = () => renderLibrary();
    viewRoot.appendChild(backBtn);

    const card = Card('', 'card resource-reader-card');
    const catBadge = Badge(guide.category, 'primary');
    catBadge.style.marginBottom = '0.75rem';
    card.appendChild(catBadge);
    card.appendChild(createElement('h2', 'mb-2', guide.title));
    card.appendChild(createElement('p', 'text-secondary mb-4', guide.summary));

    const stepsList = createElement('ol', 'resource-steps');
    guide.steps.forEach((stepText) => {
      stepsList.appendChild(createElement('li', '', stepText));
    });
    card.appendChild(stepsList);

    const actionsRow = createElement('div', 'flex flex-wrap gap-3 mt-6');
    const journalBtn = SecondaryButton('Reflect in My Journal', () => Router.navigate('/journal'));
    journalBtn.type = 'button';
    journalBtn.classList.add('btn-small');

    const moodBtn = SecondaryButton('Log a Mood Check-In', () => Router.navigate('/moods'));
    moodBtn.type = 'button';
    moodBtn.classList.add('btn-small');

    actionsRow.appendChild(journalBtn);
    actionsRow.appendChild(moodBtn);
    card.appendChild(actionsRow);

    viewRoot.appendChild(card);
  };

  renderLibrary();
  return container;
}

Router.register('/resources', ResourcesPage);
