import { createPlayer } from './player.js';

const app = document.querySelector('#app');
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
let game = null;
let entries = [];
let teams = [{name:'', color:'#315ed5'}, {name:'', color:'#b86d00'}];
let setupDuration = 4;
let setupMode = 'classic';
let scoringRound = null;
let adjustments = {};
let importFeedback = '';
let notice = '';
let player = null;
let playerKey = null;
let generation = 0;
let ready = false;
let playing = false;
let started = false;
let volume = 80;
let busy = false;
let retrying = false;
let discardReason = '';
let pendingMedia = [];
let sessionInvalid = false;
let statusCheck = false;

const current = () => game?.rounds.find(round => round.id === game.current) || null;
const modeName = mode => mode === 'sample_detective' ? 'Sample Detective' : mode === 'mixed' ? 'Mixed' : 'Classic';
const modesFor = mode => mode === 'mixed' ? ['classic', 'sample_detective'] : [mode];
const missingModes = () => modesFor(setupMode).filter(mode => !entries.some(entry => entry.mode === mode));
const inactive = () => sessionInvalid || game?.status === 'paused' || game?.status === 'abandoned';
const options = value => [2, 4, 6].map(n => `<option value="${n}" ${n === value ? 'selected' : ''}>${n} seconds</option>`).join('');
const message = text => text ? `<div class="notice" role="status">${escape(text)}</div>` : '';

async function request(url, options = {}) {
  const response = await fetch(url, options);
  let data;
  try { data = await response.json(); } catch { throw new Error('The server returned an unreadable response. Please try again.'); }
  if (!response.ok || data.error) throw new Error(data.error || 'The request failed. Please try again.');
  return data;
}
async function post(url, body) {
  return request(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
}
function saveDraft() {
  const names = app.querySelectorAll('.team-name');
  const colors = app.querySelectorAll('.team-color');
  if (names.length) teams = Array.from(names, (input, i) => ({name:input.value, color:colors[i].value}));
  const duration = app.querySelector('#setup-duration');
  if (duration) setupDuration = Number(duration.value);
  const mode = app.querySelector('#setup-mode');
  if (mode) setupMode = mode.value;
}
function setup() {
  app.innerHTML = `<div class="title-row"><div><div class="badge">Before the room arrives</div><h1>Set up your game</h1><p>Import a prepared list and name your teams.</p></div></div>
  <div class="setup-grid"><section class="panel"><h2>1. Prepared list</h2><p class="muted">Import a CSV or Excel list created by the preparation helper. Every entry is validated before it is accepted.</p>
  <label class="field"><span>Prepared CSV or Excel file</span><input id="file" type="file" accept=".csv,.xlsx"></label><div id="import-feedback" aria-live="polite">${importFeedback}</div></section>
  <section class="panel"><h2>2. Game settings</h2><label class="field" for="setup-mode">Game mode<select id="setup-mode"><option value="classic" ${setupMode === 'classic' ? 'selected' : ''}>Classic</option><option value="sample_detective" ${setupMode === 'sample_detective' ? 'selected' : ''}>Sample Detective</option><option value="mixed" ${setupMode === 'mixed' ? 'selected' : ''}>Mixed</option></select></label>${setupMode !== 'sample_detective' ? `<label class="field" for="setup-duration">Extract duration<select id="setup-duration">${options(setupDuration)}</select></label><p class="muted small">Unknown video lengths are checked when a song is selected.</p>` : '<p class="muted small">The game master handles playback and progression on WhoSampled.</p>'}${entries.length && missingModes().length ? `<p class="notice warning">No eligible ${missingModes().map(modeName).join(' or ')} entries. Choose another mode or import another prepared list.</p>` : ''}</section>
  <section class="panel teams-setup"><h2>3. Teams</h2><p class="muted">Add at least two named teams. All scores start at zero.</p>
  ${teams.map((team, i) => `<div class="team-input"><label>Team ${i + 1} name<input class="team-name" value="${escape(team.name)}" maxlength="100" required></label><label>Color<input class="team-color" type="color" value="${escape(team.color)}"></label><button type="button" data-action="remove-team" data-index="${i}" ${teams.length <= 2 ? 'disabled' : ''} aria-label="Remove team ${i + 1}">Remove</button></div>`).join('')}
  <div class="actions"><button type="button" data-action="add-team">Add team</button><button class="primary" type="button" data-action="create">Create ${modeName(setupMode)} game</button></div>${message(notice)}</section></div>`;
}
function mountDashboard() {
  app.innerHTML = `<div class="title-row dashboard-title"><div class="dashboard-title-main"><div class="badge status-pill" id="game-badge"></div><h1>Game master dashboard</h1></div><div class="dashboard-title-actions"><div class="shortcut-hints" aria-hidden="true"><span><kbd>Space</kbd> Play/Pause</span><span><kbd>R</kbd> Replay</span><span><kbd>V</kbd> Reveal</span><span><kbd>N</kbd> Next</span><span><kbd>1–9</kbd> +1</span></div><a class="public-link" href="/public.html" target="_blank" rel="noopener noreferrer">Open public display ↗</a></div></div><div class="dashboard" id="dashboard-grid"><section class="panel round-panel"><div id="round-heading"></div><div id="round-controls"></div></section><section class="panel" id="scoring-panel"></section><section class="panel secondary-panel" id="secondary-panel"><div id="player-wrap"><div id="player"></div></div><div id="discard-controls"></div></section><aside class="side stack"><section class="panel" id="teams-panel"></section><section class="panel" id="flow-panel"></section></aside><section class="panel history-panel" id="history-panel"></section></div>`;
}
function dashboard() {
  if (!app.querySelector('#round-heading')) mountDashboard();
  const round = current();
  const candidate = game.candidate;
  const classic = round?.entry.mode === 'classic';
  const includesClassic = game.mode !== 'sample_detective';
  const canSelect = !candidate && (!round || round.revealed || round.discarded);
  const active = !candidate && round && !round.discarded;
  const mediaError = classic && round?.error;
  const selectedMode = modeName(game.mode);
  const suspended = inactive();
  const available = game.available_modes;
  const totalEligible = game.entries.filter(e => modesFor(game.mode).includes(e.mode)).length;
  const progressPct = totalEligible ? Math.min(100, Math.round((game.used.length / totalEligible) * 100)) : 0;
  let depletion = '';
  if (!candidate && !available.length) {
    depletion = game.mode === 'classic' ? 'No eligible unused Classic songs remain. Change the extract duration or prepare another game.' : game.mode === 'sample_detective' ? 'No eligible unused Sample Detective songs remain. Prepare another game.' : 'No eligible unused songs remain. Change the Classic duration or prepare another game.';
    depletion += ' The game stays live; scores and history remain available.';
  } else if (!candidate && game.mode === 'mixed' && available.length === 1) {
    const missing = available[0] === 'classic' ? 'sample_detective' : 'classic';
    depletion = `No eligible unused ${modeName(missing)} songs remain. Continue with ${modeName(available[0])}${missing === 'classic' ? ', or change the Classic duration' : ''}.`;
  }
  const grid = app.querySelector('#dashboard-grid');
  grid.classList.toggle('is-suspended', suspended);
  const badge = app.querySelector('#game-badge');
  badge.textContent = `${sessionInvalid ? 'Connection lost' : suspended ? (game.status === 'paused' ? 'Paused' : 'Abandoned') : 'Live'} · ${selectedMode}`;
  badge.className = `badge status-pill ${sessionInvalid ? 'is-offline' : suspended ? (game.status === 'paused' ? 'is-paused' : 'is-abandoned') : 'is-live'}`;
  const stateChipClass = round ? (round.discarded ? 'state-discarded' : round.revealed ? 'state-revealed' : 'state-hidden') : '';
  const answerClass = round ? (round.discarded ? 'is-discarded' : round.revealed ? 'is-revealed' : '') : '';
  app.querySelector('#round-heading').innerHTML = `<div class="round-panel-top"><div class="badge">Round control</div><div class="statline"><span class="chip">${candidate ? modeName(candidate.mode) : round ? modeName(round.entry.mode) : selectedMode}</span>${round && !candidate ? `<span class="chip">Round ${game.rounds.findIndex(r => r.id === round.id) + 1}</span><span class="chip ${stateChipClass}">${round.discarded ? 'Discarded' : round.revealed ? 'Revealed' : 'Answer hidden from audience'}</span>` : ''}</div></div><h2>${candidate ? 'Checking video' : !round ? 'Ready for the first round' : round.discarded ? 'Round discarded' : round.revealed ? 'Answer revealed' : 'Current round'}</h2>${candidate ? '<p class="muted">Checking the selected video length. Playback will not start automatically.</p>' : round ? `<div class="answer ${answerClass}"><div class="badge">Game master only · answer</div><strong>${escape(round.entry.artist)} — ${escape(round.entry.title)}</strong><div class="muted small">${escape(round.entry.source_url)}</div>${round.start != null ? `<div class="extract-pill">Fixed extract: <b>${escape(round.start)}s–${escape(round.start + round.duration)}s</b> · ${escape(round.duration)}s</div>` : ''}${round.entry.mode === 'sample_detective' ? `<div><a class="whosampled-btn" href="${escape(round.entry.source_url)}" target="_blank" rel="noopener noreferrer">Open WhoSampled</a></div>` : ''}</div>` : '<p class="muted">Nothing plays automatically. Select a round when you are ready.</p>'}`;
  app.querySelector('#player-wrap').hidden = !candidate && !(classic && active);
  app.querySelector('#round-controls').innerHTML = `${message(notice || game.message)}${mediaError && !round.discarded ? `<div class="notice error" role="alert"><strong>Playback unavailable or interrupted.</strong> ${escape(mediaError)} Retry loading the video manually, or discard this song with a reason.</div>` : ''}${round?.discarded ? `<div class="notice warning">Discarded: ${escape(round.reason)}. This entry remains consumed.</div>` : ''}
  ${canSelect ? `<button type="button" class="primary cta-hero" data-action="select" ${busy || !game.upcoming_mode ? 'disabled' : ''}>${round ? 'Select next round' : 'Select first round'} <kbd aria-hidden="true">N</kbd></button>` : ''}
  ${active ? `${classic ? `<div class="playback-deck"><button type="button" class="${round.revealed ? '' : 'primary'}" data-action="play" ${!ready || round.start == null || playing || busy ? 'disabled' : ''}>${started ? 'Resume' : 'Play extract'} <kbd aria-hidden="true">Space</kbd></button><button type="button" class="${playing ? 'btn-pause-live' : ''}" data-action="pause" ${!playing || busy ? 'disabled' : ''}>Pause <kbd aria-hidden="true">Space</kbd></button><button type="button" data-action="replay" ${!ready || round.start == null || busy ? 'disabled' : ''}>Replay from start <kbd aria-hidden="true">R</kbd></button></div>` : '<p class="muted small">Handle playback and sample progression manually on WhoSampled.</p>'}${!round.revealed ? `<button type="button" class="cta-hero btn-reveal" data-action="reveal" ${busy ? 'disabled' : ''}>Reveal answer <kbd aria-hidden="true">V</kbd></button>` : ''}${classic ? `<div class="playback-utility"><p class="playback-status ${playing ? 'is-playing' : ''}">Playback: ${playing ? 'playing' : ready ? 'paused' : 'video not ready'}</p><label class="volume-inline" for="volume">Volume <span>${volume}%</span><input id="volume" type="range" min="0" max="100" value="${volume}"></label><button type="button" class="btn-retry ${mediaError ? 'is-error' : ''}" data-action="retry" ${busy ? 'disabled' : ''}>Retry video</button></div>` : ''}` : ''}
  `;
  app.querySelector('#secondary-panel').hidden = !candidate && !active;
  app.querySelector('#discard-controls').innerHTML = active ? `<form id="discard-form"><label class="field" for="discard-reason">Reason for discarding<input id="discard-reason" name="reason" value="${escape(discardReason)}" placeholder="e.g. Wrong version, audio blocked" required></label><button type="submit" class="danger" ${busy ? 'disabled' : ''}>Discard song</button></form>` : '';
  const ranking = [...game.teams].sort((a, b) => b.score - a.score);
  app.querySelector('#teams-panel').innerHTML = `<h2>Leaderboard</h2><div class="teams">${ranking.map((team, idx) => `<div class="team leaderboard-row"><div><span class="leaderboard-rank ${idx === 0 ? 'rank-1' : ''}">#${idx + 1}</span><span class="dot" style="background:${escape(team.color)}"></span><strong>${escape(team.name)}</strong></div><strong class="leaderboard-score">${escape(team.score)}</strong></div>`).join('')}</div>`;
  app.querySelector('#flow-panel').innerHTML = `<h2>Game flow</h2><div class="statline"><span class="chip">${selectedMode}</span><span class="chip">${game.used.length} of ${totalEligible} consumed</span></div><div class="progress-track" aria-hidden="true"><div class="progress-fill" style="width:${progressPct}%"></div></div><p>Upcoming mode: <strong>${game.upcoming_mode ? modeName(game.upcoming_mode) : 'None available'}</strong></p>${depletion ? `<p class="notice warning">${escape(depletion)}</p>` : ''}${includesClassic ? `<p class="muted small">Selection and playback are always manual. Changing the duration affects future rounds only.</p><label class="field" for="game-duration">Future extract duration<select id="game-duration" ${busy || suspended ? 'disabled' : ''}>${options(game.duration)}</select></label>` : '<p class="muted small">Select rounds manually; playback stays on the external site.</p>'}<div class="actions">${suspended ? `<button type="button" class="primary btn-reopen" data-action="resume-game" ${busy ? 'disabled' : ''}>Reopen game</button>${game.status === 'abandoned' ? `<button type="button" class="danger" data-action="new-game" ${busy ? 'disabled' : ''}>Start new game</button>` : ''}` : `<button type="button" data-action="pause-game" ${busy ? 'disabled' : ''}>Pause game</button><button type="button" class="danger" data-action="abandon-game" ${busy ? 'disabled' : ''}>Abandon game</button>`}</div>${suspended ? `<p class="notice">Game ${game.status}. Reopen it to continue; playback will not start automatically.</p>` : ''}`;
  if (!game.rounds.some(r => r.id === scoringRound)) scoringRound = round?.id ?? game.rounds.at(-1)?.id ?? null;
  const scoredRound = game.rounds.find(r => r.id === scoringRound);
  const scoringPast = scoredRound && round && scoredRound.id !== round.id;
  app.querySelector('#scoring-panel').innerHTML = `<div class="scoring-header"><h2>Scoring</h2>${scoringPast ? '<span class="chip state-hidden">Editing past round</span>' : ''}</div>${scoredRound ? `<label class="field ${scoringPast ? 'is-past-round' : ''}" for="scoring-round">Scoring round<select id="scoring-round" ${busy ? 'disabled' : ''}>${game.rounds.map((r, i) => `<option value="${r.id}" ${r.id === scoringRound ? 'selected' : ''}>Round ${i + 1} · ${escape(r.entry.artist)} — ${escape(r.entry.title)}${r.discarded ? ' (discarded)' : ''}</option>`).join('')}</select></label><div class="teams">${game.teams.map((team, i) => `<div class="team" style="border-left-color:${escape(team.color)}"><div class="team-main-row"><div class="team-identity"><div class="team-name-line"><span class="dot" style="background:${escape(team.color)}"></span><strong>${escape(team.name)}</strong>${i < 9 ? `<kbd aria-hidden="true">${i + 1}</kbd>` : ''}</div><div class="team-score-line"><strong class="team-total">${escape(team.score)}</strong><span class="team-round-pts">total · ${escape(scoredRound.points?.[i] ?? 0)} this round</span></div></div><div class="quick-score-btns"><button type="button" class="btn-plus" data-action="score-plus" data-index="${i}" aria-label="Add 1 point to ${escape(team.name)}" ${busy ? 'disabled' : ''}>+1</button><button type="button" class="btn-minus" data-action="score-minus" data-index="${i}" aria-label="Subtract 1 point from ${escape(team.name)}" ${busy ? 'disabled' : ''}>−1</button></div></div><div class="team-custom-row"><label><span class="visually-hidden">Custom adjustment for ${escape(team.name)}</span><input type="number" step="1" class="score-adjustment" data-index="${i}" value="${escape(adjustments[i] ?? '')}" placeholder="± points"></label><button type="button" class="btn-apply-custom" data-action="score-custom" data-index="${i}" aria-label="Apply adjustment for ${escape(team.name)}" ${busy ? 'disabled' : ''}>Apply</button></div></div>`).join('')}</div>` : '<p class="muted">Select a round to score.</p>'}`;
  app.querySelector('#history-panel').innerHTML = `<h2>Round history</h2><p class="muted small">Game-master only · songs, references and discarded rounds.</p>${game.rounds.length ? `<div class="table-wrap"><table><thead><tr><th>Round</th><th>Song &amp; references</th><th>Outcome</th><th>Points</th></tr></thead><tbody>${game.rounds.map((r, i) => `<tr><td>${i + 1}<br>${modeName(r.entry.mode)}</td><td><strong>${escape(r.entry.artist)} — ${escape(r.entry.title)}</strong><br><a href="${escape(r.entry.source_url)}" target="_blank" rel="noopener noreferrer">${escape(r.entry.source_url)}</a>${r.entry.youtube_url && r.entry.youtube_url !== r.entry.source_url ? `<br>${escape(r.entry.youtube_url)}` : ''}${r.start != null ? `<br>Extract: ${escape(r.start)}–${escape(r.start + r.duration)}s` : ''}</td><td>${r.discarded ? `Discarded: ${escape(r.reason)}` : r.revealed ? 'Revealed' : r.error ? `Playback error: ${escape(r.error)}` : 'In progress'}</td><td>${game.teams.map((team, index) => `${escape(team.name)}: ${escape(r.points?.[index] ?? 0)}`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No rounds yet.</p>'}`;
  if (suspended) app.querySelectorAll('#round-controls button, #round-controls input, #discard-controls button, #discard-controls input, #scoring-panel button, #scoring-panel input, #scoring-panel select').forEach(control => { control.disabled = true; });
  if (sessionInvalid) {
    app.querySelector('[data-action="resume-game"]').disabled = true;
    const newGame = app.querySelector('[data-action="new-game"]');
    if (newGame) newGame.disabled = true;
    app.querySelector('#flow-panel .notice').textContent = 'Connection lost. Reload the dashboard before continuing.';
  }
}
function render() {
  const active = document.activeElement;
  const id = active?.id;
  const action = active?.dataset?.action;
  const index = active?.dataset?.index;
  if (game) dashboard(); else setup();
  const target = id ? document.getElementById(id) : action ? Array.from(app.querySelectorAll('[data-action]')).find(el => el.dataset.action === action && el.dataset.index === index && !el.disabled) : null;
  if (target && target !== active && !target.disabled) target.focus({preventScroll:true});
}
function destroyPlayer() {
  generation++;
  if (player) player.destroy();
  player = null; playerKey = null; ready = false; playing = false; started = false; retrying = false;
  const wrap = app.querySelector('#player-wrap');
  if (wrap) {
    wrap.replaceChildren();
    const target = document.createElement('div');
    target.id = 'player';
    wrap.append(target);
  }
}
function syncPlayer() {
  if (!game) return;
  if (inactive()) { if (player) destroyPlayer(); return; }
  const round = current();
  if (!game.candidate && round?.error && !retrying) { if (player) destroyPlayer(); return; }
  const entry = game.candidate || (round && !round.discarded && round.entry.mode === 'classic' ? round.entry : null);
  // A candidate becomes a round for the same video; retain its player and fixed extract.
  if (entry && player && playerKey?.entryId === entry.entry_id && (playerKey.candidate || playerKey.roundId === round?.id)) {
    playerKey = {entryId:entry.entry_id, candidate:!!game.candidate, roundId:round?.id};
    return;
  }
  if (!entry) { if (player) destroyPlayer(); return; }
  if (player) destroyPlayer();
  const token = ++generation;
  playerKey = {entryId:entry.entry_id, candidate:!!game.candidate, roundId:round?.id};
  ready = false; playing = false; started = false;
  player = createPlayer(app.querySelector('#player'), {
    ready(seconds) {
      if (token !== generation) return;
      ready = true;
      player.volume(volume);
      if (game.candidate?.entry_id === entry.entry_id || (current()?.entry.entry_id === entry.entry_id && current().start == null)) {
        action('resolve', {seconds}, null, token);
      } else if (retrying && current()?.entry.entry_id === entry.entry_id) {
        action('media-ready', {}, null, token);
      } else render();
    },
    error(text) {
      if (token !== generation) return;
      ready = false; playing = false; started = false; retrying = false;
      action('media-error', {message:text || 'The video could not be played. Retry or discard it.'}, null, token);
    },
    ended() { if (token !== generation) return; playing = false; started = false; render(); }
  });
  player.load(entry.youtube_url);
}
async function action(type, fields = {}, externalWindow = null, mediaGeneration = null) {
  if (busy) {
    if (mediaGeneration !== null) pendingMedia.push({type, fields, mediaGeneration});
    return;
  }
  busy = true;
  if (mediaGeneration === null) notice = '';
  render();
  try {
    const previousRound = game.current;
    const data = await post('/api/action', {type, ...fields, ...(mediaGeneration !== null ? {interruption:game.interruption || 0} : {})});
    if (!data.game) {
      if (player && playing) player.pause();
      if (player) destroyPlayer();
      pendingMedia = [];
      game = null;
      scoringRound = null;
      adjustments = {};
      discardReason = '';
      busy = false;
      render();
      return;
    }
    if ((data.game.interruption || 0) < (game.interruption || 0)) {
      game = (await request('/api/state')).game;
      if (externalWindow) externalWindow.close();
      syncPlayer();
      return;
    }
    if ((data.game.interruption || 0) !== (game.interruption || 0)) {
      if (player && playing) player.pause();
      if (player) destroyPlayer();
      pendingMedia = [];
    }
    game = data.game;
    if (mediaGeneration !== null) retrying = false;
    if (externalWindow) {
      const selected = current();
      if (selected && selected.id !== previousRound && selected.entry.mode === 'sample_detective') externalWindow.location.replace(selected.entry.source_url);
      else externalWindow.close();
    }
    if ((type === 'select' || type === 'resolve' || type === 'media-error') && game.current !== previousRound) scoringRound = game.current;
    if (type === 'select' || type === 'discard' || type === 'reveal') {
      if (player && playing) player.pause();
      playing = false;
      if (type === 'select' || type === 'discard') discardReason = '';
    }
    busy = false;
    render(); syncPlayer(); render();
  } catch (error) {
    if (externalWindow) externalWindow.close();
    notice = error.message;
    if (type === 'select' || type === 'pause-game' || type === 'abandon-game' || type === 'resume-game' || type === 'new-game') {
      try { game = (await request('/api/state')).game; sessionInvalid = false; }
      catch { sessionInvalid = true; notice += ' Reload the dashboard before continuing.'; }
    }
    syncPlayer();
  }
  finally {
    busy = false; render();
    while (pendingMedia.length) {
      const next = pendingMedia.shift();
      if (next.mediaGeneration === generation) { action(next.type, next.fields, null, next.mediaGeneration); break; }
    }
  }
}
app.addEventListener('change', async event => {
  if (event.target.id === 'file') {
    saveDraft(); const file = event.target.files[0]; if (!file) return;
    entries = []; importFeedback = '<p>Checking prepared list…</p>'; render();
    try {
      const result = await request(`/api/import?filename=${encodeURIComponent(file.name)}`, {method:'POST', body:file});
      entries = result.errors.length ? [] : result.entries;
      importFeedback = result.errors.length ? `<div class="notice error" role="alert"><strong>Import rejected in full.</strong><ul>${result.errors.map(error => `<li>${escape(error)}</li>`).join('')}</ul>Fix the list and import it again.</div>` : `<div class="notice"><strong>Prepared list accepted:</strong> ${entries.filter(e => e.mode === 'classic').length} Classic and ${entries.filter(e => e.mode === 'sample_detective').length} Sample Detective entries.</div>`;
    } catch (error) { importFeedback = `<div class="notice error" role="alert">${escape(error.message)}</div>`; }
    render();
  } else if (event.target.id === 'setup-mode') { saveDraft(); notice = ''; render(); }
  else if (event.target.id === 'scoring-round') { scoringRound = Number(event.target.value); render(); }
  else if (event.target.id === 'game-duration') action('duration', {value:Number(event.target.value)});
});
app.addEventListener('input', event => {
  if (event.target.id === 'volume') { volume = Number(event.target.value); player?.volume(volume); event.target.previousElementSibling.textContent = `${volume}%`; }
  else if (event.target.id === 'discard-reason') discardReason = event.target.value;
  else if (event.target.classList.contains('score-adjustment')) adjustments[event.target.dataset.index] = event.target.value;
});
app.addEventListener('submit', event => {
  if (event.target.id !== 'discard-form') return;
  event.preventDefault();
  const reason = event.target.elements.reason.value.trim();
  if (!reason) { event.target.elements.reason.focus(); return; }
  action('discard', {reason});
});
app.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]'); if (!button || button.disabled) return;
  const type = button.dataset.action;
  if (type === 'add-team' || type === 'remove-team') {
    saveDraft(); if (type === 'add-team') teams.push({name:'', color:'#9a3d79'}); else teams.splice(Number(button.dataset.index), 1); render();
  } else if (type === 'create') {
    saveDraft();
    if (missingModes().length) { notice = `No eligible ${missingModes().map(modeName).join(' or ')} entries. Choose another mode or import another prepared list.`; render(); return; }
    if (teams.some(team => !team.name.trim())) { notice = 'Give every team a name.'; render(); return; }
    try { const data = await post('/api/game', {entries, teams, duration:setupDuration, mode:setupMode}); game = data.game; notice = ''; render(); syncPlayer(); render(); }
    catch (error) { notice = error.message; render(); }
  } else if (type === 'pause-game' || type === 'abandon-game') {
    if (type === 'abandon-game' && !window.confirm('Abandon this game? You can reopen it later.')) return;
    if (player && playing) player.pause();
    if (player) destroyPlayer();
    pendingMedia = [];
    action(type);
  } else if (type === 'resume-game') action(type);
  else if (type === 'new-game') {
    if (!window.confirm('Start a new game? This clears the abandoned game and returns to setup.')) return;
    if (player && playing) player.pause();
    if (player) destroyPlayer();
    pendingMedia = [];
    action(type);
  }
  else if (type === 'select') {
    const externalWindow = game.upcoming_mode === 'sample_detective' ? window.open('about:blank', '_blank') : null;
    if (externalWindow) externalWindow.opener = null;
    action(type, {expected_mode:game.upcoming_mode, expected_current:game.current}, externalWindow);
  } else if (type === 'reveal') action(type);
  else if (type === 'score-plus' || type === 'score-minus' || type === 'score-custom') {
    const index = Number(button.dataset.index);
    const value = type === 'score-plus' ? 1 : type === 'score-minus' ? -1 : Number(adjustments[index]);
    if (type === 'score-custom' && (adjustments[index] == null || adjustments[index].trim() === '' || !Number.isSafeInteger(value))) { notice = 'Enter a signed whole-number adjustment.'; render(); return; }
    action('score', {round_id:scoringRound, team_index:index, delta:value});
  }
  else if (type === 'retry') {
    ready = false; playing = false; started = false; retrying = true;
    notice = '';
    if (player) player.load(current().entry.youtube_url);
    else syncPlayer();
    render();
  }
  else if (type === 'play') { const round = current(); if (started) player.resume(); else { player.play(round.start, round.duration); started = true; } playing = true; render(); }
  else if (type === 'pause') { player.pause(); playing = false; render(); }
  else if (type === 'replay') { const round = current(); player.replay(round.start, round.duration); playing = true; started = true; render(); }
});
window.addEventListener('keydown', event => {
  if (!game || inactive() || busy || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (event.target.closest('input, textarea, select, [contenteditable]')) return;
  let selector = null;
  if (event.code === 'Space') {
    if (event.target.closest('button:not(:disabled), a')) return;
    selector = playing ? '[data-action="pause"]:not(:disabled)' : '[data-action="play"]:not(:disabled)';
  } else if (event.code === 'KeyR') selector = '[data-action="replay"]:not(:disabled)';
  else if (event.code === 'KeyV') selector = '[data-action="reveal"]:not(:disabled)';
  else if (event.code === 'KeyN') selector = '[data-action="select"]:not(:disabled)';
  else if (/^Digit[1-9]$/.test(event.code)) {
    const idx = Number(event.code.slice(5)) - 1;
    selector = `[data-action="score-plus"][data-index="${idx}"]:not(:disabled)`;
  }
  if (!selector) return;
  const target = app.querySelector(selector);
  if (!target) return;
  event.preventDefault();
  target.click();
});
try { const data = await request('/api/state'); game = data.game; render(); syncPlayer(); render(); }
catch (error) { app.innerHTML = `<div class="notice error" role="alert">${escape(error.message)} <button type="button" onclick="location.reload()">Retry</button></div>`; }

// A second dashboard can interrupt the same game while this tab is playing.
setInterval(async () => {
  if (!game || sessionInvalid || statusCheck) return;
  statusCheck = true;
  try {
    const data = await request('/api/public');
    if (!data.game || (data.game.interruption || 0) < (game.interruption || 0) || ((data.game.interruption || 0) === (game.interruption || 0) && (data.game.status || 'live') === game.status)) return;
    if (player && playing) player.pause();
    destroyPlayer();
    pendingMedia = [];
    game.status = data.game.status || 'live';
    game.interruption = data.game.interruption || 0;
    if (!busy) {
      try { game = (await request('/api/state')).game; }
      catch { sessionInvalid = true; notice = 'The game was interrupted. Reload the dashboard to continue.'; }
      syncPlayer();
    }
    render();
  } catch (error) { console.error('Unable to synchronize game status:', error); }
  finally { statusCheck = false; }
}, 1000);
