// Groups Page (#/groups) — Placeholder until backend Groups API exists

function GroupsPage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body');
  body.style.maxWidth = '720px';

  const titleRow = createElement('div', 'page-title');
  titleRow.appendChild(createElement('span', '', 'Groups & Communities'));
  body.appendChild(titleRow);

  const card = Card('', 'card text-center');
  card.style.padding = '2.5rem 2rem';

  card.appendChild(createElement('h2', 'mb-3', 'Groups & Communities — Coming Soon'));
  card.appendChild(
    createElement(
      'p',
      'text-secondary mb-6',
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
