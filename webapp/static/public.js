const app = document.querySelector('#app');
const artworkRequests = new Map();

function artworkFor(artist, title) {
  const key = JSON.stringify([artist, title]);
  if (!artworkRequests.has(key)) {
    const request = fetch('/api/artwork', {cache: 'no-store'})
      .then(response => response.ok ? response.json() : null)
      .then(result => result?.artist === artist && result?.title === title ? result.artwork_url : null)
      .catch(() => null)
      .then(url => {
        if (!url) artworkRequests.delete(key);
        return url;
      });
    artworkRequests.set(key, request);
  }
  return artworkRequests.get(key);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function render(game) {
  if (!game?.round) {
    app.replaceChildren(element('p', 'Waiting for the first round…', 'waiting'));
    return;
  }

  const round = game.round;
  const heading = element('header');
  heading.append(
    element('p', 'Blindtest Buddy', 'brand'),
    element('h1', round.mode === 'sample_detective' ? 'Sample Detective' : 'Classic'),
  );
  if (game.status === 'paused' || game.status === 'abandoned') {
    heading.append(element('p', game.status === 'paused' ? 'Game paused' : 'Game abandoned'));
  }
  const answer = element('section', null, 'answer');
  if (round.revealed && round.artist != null && round.title != null) {
    answer.append(element('h2', 'Answer revealed'), element('p', `${round.artist} — ${round.title}`));
    artworkFor(round.artist, round.title).then(url => {
      if (!url || !answer.isConnected) return;
      const image = element('img', null, 'album-art');
      image.alt = `Album art for ${round.artist} — ${round.title}`;
      image.addEventListener('error', () => image.remove(), {once: true});
      image.src = url;
      answer.append(image);
    });
  } else {
    answer.append(element('h2', 'Answer hidden'), element('p', 'Listen and make your guess.'));
  }

  const leaderboard = element('section', null, 'leaderboard');
  leaderboard.append(element('h2', 'Leaderboard'));
  const list = element('ol');
  const teams = [...game.teams].sort((a, b) => b.score - a.score);
  for (const team of teams) {
    const row = element('li');
    const name = element('span', team.name, 'team-name');
    const dot = element('span', null, 'dot');
    if (/^#[0-9a-f]{6}$/i.test(team.color)) dot.style.backgroundColor = team.color;
    name.prepend(dot);
    row.append(name, element('strong', String(team.score)));
    list.append(row);
  }
  leaderboard.append(list);
  app.replaceChildren(heading, answer, leaderboard);
}

let lastState = null;
async function poll() {
  try {
    const response = await fetch('/api/public', {cache: 'no-store'});
    if (!response.ok) throw new Error('Public display unavailable');
    const state = await response.text();
    if (state !== lastState) {
      render(JSON.parse(state).game);
      lastState = state;
    }
  } catch {
    lastState = null;
    app.replaceChildren(element('p', 'Unable to connect. Retrying…', 'waiting'));
  } finally {
    setTimeout(poll, 250);
  }
}

poll();
