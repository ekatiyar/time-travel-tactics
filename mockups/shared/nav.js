(() => {
  const pages = [
    ['27-touch', 'Touch-first', 'Switch between actions and history in a thumb-sized tray.'],
    ['26-compact', 'Compact HUD', 'Expand the timeline from a single control dock.'],
    ['25-board-first', 'Board-first', 'Choose moves on a full-width map with controls along its edge.'],
    ['24-refined', 'Refined interface', 'Keep the board, action panel and timeline in view together.'],
    ['23-setup', 'Setup and joining', 'Try creating a room, taking a seat and recovering a connection in a simulated lobby.'],
    ['22-field-view', 'Parallax Yard', 'Look across the board from your current body.'],
    ['21-cutaway', 'Architectural cutaway', 'Rotate the board to inspect bodies across layers of time.'],
    ['20-reverse-cut', 'Reverse Cut', 'Step through a proposed combat sequence frame by frame.'],
    ['19-turnstile-table', 'Turnstile Table', 'Plan your next move on a tabletop map.'],
    ['18-return-line', 'Return Line', 'Follow one player through a change of direction.'],
    ['15-replay-review', 'Replay', 'Scrub through match highlights and track who held the key.'],
    ['14-onboarding', 'First match', 'Learn the rules through hints on the board.'],
    ['12-split-present', 'Split presents', 'Compare the world turns different players see after inversion.'],
    ['11-mobile', 'Portrait controls', 'Open drawers around a phone-sized board.'],
    ['05-spacetime-cube', 'Spacetime cube', 'Read world turns along the vertical axis of a cube.'],
    ['04-isometric', 'Isometric time stack', 'Inspect past turns beneath a raised board.']
  ];
  const gallery = document.querySelector('#gallery');
  if (gallery) {
    for (const [slug, title, description] of pages) {
      const number = slug.slice(0, 2);
      const link = document.createElement('a');
      link.href = slug + '.html';
      link.innerHTML = `<img alt="" src="thumbs/${number}.jpg" width="640" height="360">
        <h2><span>${number}</span>${title}</h2><p>${description}</p>`;
      gallery.append(link);
    }
    return;
  }

  const index = pages.findIndex(([slug]) => location.pathname.endsWith('/' + slug + '.html'));
  if (index < 0) return;
  const [slug, title] = pages[index];
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'shared/nav.css';
  document.head.append(css);
  const nav = document.createElement('nav');
  nav.className = 'gallery-nav';
  nav.setAttribute('aria-label', 'Designs');
  nav.innerHTML = `<a href="index.html">Gallery</a><strong>${slug.slice(0,2)} · ${title}</strong>`;
  for (const [page, arrow] of [[pages[index - 1], '←'], [pages[index + 1], '→']]) {
    if (page) nav.insertAdjacentHTML('beforeend', `<a href="${page[0]}.html" aria-label="${page[1]}" title="${page[1]}">${arrow}</a>`);
  }
  if (document.querySelector('link[href="shared/play.css"], script[src="shared/nav.js"][data-theme]')) {
    const toggle = document.createElement('button');
    function theme(light) {
      document.documentElement.dataset.theme = light ? 'light' : 'dark';
      toggle.textContent = light ? 'Dark' : 'Light';
    }
    theme(matchMedia('(prefers-color-scheme: light)').matches);
    toggle.onclick = () => theme(document.documentElement.dataset.theme !== 'light');
    nav.append(toggle);
  }
  document.body.prepend(nav);
})();
