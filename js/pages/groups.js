// Groups Page (#/groups) — Placeholder until backend Groups API exists

function GroupsPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body groups-page-body');

  const titleRow = createElement('div', 'page-title');
  titleRow.appendChild(createElement('span', '', 'Groups & Communities'));
  body.appendChild(titleRow);
  body.appendChild(
    createElement(
      'p',
      'page-subtitle',
      'Small, supportive peer circles tailored around shared wellbeing topics.'
    )
  );

  const card = createElement('section', 'groups-coming-soon-card', '', {
    'aria-label': 'Groups coming soon',
  });
  const pillWrap = createElement('div', 'mb-3');
  pillWrap.appendChild(Badge('Coming Soon', 'purple'));
  card.appendChild(pillWrap);

  card.appendChild(createElement('h2', 'mb-2', 'Groups & Communities — Coming Soon'));
  card.appendChild(
    createElement(
      'p',
      'groups-coming-soon-card__desc',
      'Dedicated peer groups are not yet available. In the meantime, you can connect through the Community Feed or join live Wellbeing Sessions.'
    )
  );

  const actions = createElement('div', 'flex flex-wrap justify-center gap-3');
  const feedBtn = PrimaryButton('Go to Community Feed', () => Router.navigate('/home'));
  feedBtn.type = 'button';
  const sessionsBtn = SecondaryButton('Browse Sessions', () => Router.navigate('/events'));
  sessionsBtn.type = 'button';

  actions.appendChild(feedBtn);
  actions.appendChild(sessionsBtn);
  card.appendChild(actions);

  body.appendChild(card);
  container.appendChild(body);
  return container;
}

Router.register('/groups', GroupsPage);
