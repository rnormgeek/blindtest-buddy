const { test, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const net = require('node:net');

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

// Keep the application and server real while controlling the external media boundary.
async function fakeYouTube(page, durations) {
  await page.addInitScript(durations => {
    window.mediaLog = [];
    window.YT = {
      Player: class {
        constructor(element, options) {
          this.element = element;
          this.events = options.events;
          this.position = 0;
          setTimeout(() => this.events.onReady({ target: this }), 0);
        }
        cueVideoById(id) {
          this.id = id;
          this.duration = durations[id];
          window.mediaLog.push(['cue', id]);
          setTimeout(() => this.events.onStateChange({ data: 5, target: this }), 0);
        }
        getIframe() { return this.element; }
        getDuration() { return this.duration; }
        getCurrentTime() { return this.position; }
        loadVideoById({ videoId, startSeconds, endSeconds }) {
          this.position = startSeconds;
          window.mediaLog.push(['extract', videoId, startSeconds, endSeconds]);
          this.events.onStateChange({ data: 1, target: this });
        }
        playVideo() { this.events.onStateChange({ data: 1, target: this }); }
        pauseVideo() { this.events.onStateChange({ data: 2, target: this }); }
        setVolume() {}
        destroy() {}
      },
    };
  }, durations);
}

let child, directory, origin;
async function startServer(modeOrder = 'classic,sample_detective') {
  // Control randomness at the server's selection boundary, not game state or HTTP responses.
  const runner = `import os, runpy, secrets, sys
modes = iter(os.environ['TEST_MODE_ORDER'].split(','))
def choose(options):
    if isinstance(options[0], str):
        mode = next(modes, options[0])
        if mode not in options:
            raise RuntimeError('Requested test mode is not available')
        return mode
    return options[0]
secrets.choice = choose
sys.argv[0] = 'server.py'
runpy.run_path('server.py', run_name='__main__')`;
  child = spawn(process.env.PYTHON || 'python3', ['-c', runner, '--port', new URL(origin).port, '--data', join(directory, 'game.json')], {
    cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TEST_MODE_ORDER: modeOrder },
  });
  await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.stdout.once('data', resolve);
    child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)));
    child.once('error', reject);
  });
}
async function stopServer() {
  if (child && child.exitCode === null) {
    const stopped = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await stopped;
  }
}
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'blindtest-mixed-'));
  origin = `http://127.0.0.1:${await freePort()}`;
  await startServer();
});
test.afterEach(async () => {
  await stopServer();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const header = 'entry_id,artist,title,mode,source_url,youtube_url';
const videoId = 'abcdefghijk';
const video = `https://www.youtube.com/watch?v=${videoId}`;
const sources = [
  'https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/',
  'https://www.whosampled.com/Daft-Punk/Around-the-World/',
];
const classic = `${videoId},Secret Classic Artist,Secret Classic Song,classic,${video},${video}`;
const secondVideoId = 'lmnopqrstuv';
const secondVideo = `https://www.youtube.com/watch?v=${secondVideoId}`;
const secondClassic = `${secondVideoId},Secret Classic Artist,Secret Classic Song 2,classic,${secondVideo},${secondVideo}`;
const sample = index => `sample-${index},Secret Sample Artist,Secret Sample Song ${index},sample_detective,${sources[index - 1]},`;

async function importRows(page, rows) {
  await page.getByLabel('Prepared CSV or Excel file').setInputFiles({
    name: 'prepared.csv', mimeType: 'text/csv', buffer: Buffer.from([header, ...rows].join('\n')),
  });
  await expect(page.getByText('Prepared list accepted:')).toBeVisible();
}
async function prepare(page, rows) {
  await page.goto(origin);
  await importRows(page, rows);
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
}
async function createMixed(page, rows) {
  await prepare(page, rows);
  await page.getByLabel('Game mode').selectOption('mixed');
  await page.getByRole('combobox', { name: 'Extract duration', exact: true }).selectOption('4');
  await page.getByRole('button', { name: 'Create Mixed game' }).click();
  await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
}
async function state(page, path = '/api/state') {
  const response = await page.request.get(`${origin}${path}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).game;
}
async function selectRound(page, mode, first) {
  const previousRounds = (await state(page)).rounds.length;
  const select = page.getByRole('button', { name: first ? 'Select first round' : 'Select next round' });
  await expect(select).toBeEnabled();
  if (mode === 'sample_detective') {
    const [popup] = await Promise.all([page.waitForEvent('popup'), select.click()]);
    await expect.poll(async () => (await state(page)).rounds.length).toBe(previousRounds + 1);
    await expect(page.getByRole('heading', { name: 'Current round' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open WhoSampled' })).toBeVisible();
    const url = await page.getByRole('link', { name: 'Open WhoSampled' }).getAttribute('href');
    expect(sources).toContain(url);
    await popup.waitForURL(url);
    await expect(popup.getByRole('heading', { name: 'External song' })).toBeVisible();
    await popup.close();
  } else {
    await select.click();
    await expect.poll(async () => (await state(page)).rounds.length).toBe(previousRounds + 1);
    await expect(page.getByRole('heading', { name: 'Current round' })).toBeVisible();
    await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
  }
}
async function expectNoSpoilers(audience) {
  const projection = await state(audience, '/api/public');
  expect(projection).not.toHaveProperty('upcoming_mode');
  expect(projection).not.toHaveProperty('available_modes');
  const publicText = JSON.stringify(projection);
  for (const secret of ['Secret Classic', 'Secret Sample', 'whosampled.com', videoId]) {
    expect(publicText).not.toContain(secret);
    await expect(audience.locator('body')).not.toContainText(secret);
  }
  await expect(audience.getByText('Upcoming mode', { exact: false })).toHaveCount(0);
  await expect(audience.getByRole('link', { name: 'Open WhoSampled' })).toHaveCount(0);
}

for (const [onlyRow, missingMode] of [[classic, 'Sample Detective'], [sample(1), 'Classic']]) {
  test(`setup rejects missing ${missingMode} entries for single and mixed games`, async ({ page }) => {
    await prepare(page, [onlyRow]);
    for (const mode of [missingMode === 'Classic' ? 'classic' : 'sample_detective', 'mixed']) {
      await page.getByLabel('Game mode').selectOption(mode);
      const create = page.getByRole('button', { name: `Create ${mode === 'mixed' ? 'Mixed' : missingMode} game` });
      if (await create.isEnabled()) await create.click();
      await expect(page.getByRole('heading', { name: 'Set up your game' })).toBeVisible();
      await expect(page.getByText(new RegExp(`no eligible.*${missingMode}|${missingMode}.*no eligible`, 'i')).first()).toBeVisible();
      await expect(page.getByText(/(?:choose|change).*(?:mode)|import.*(?:list)/i).first()).toBeVisible();
      expect(await state(page, '/api/public')).toBeNull();
    }
    await importRows(page, [classic, sample(1)]);
    await page.getByLabel('Game mode').selectOption('mixed');
    await expect(page.getByRole('button', { name: 'Create Mixed game' })).toBeEnabled();
    await page.getByRole('button', { name: 'Create Mixed game' }).click();
    await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
  });
}

test('mixed rounds deplete each mode without ending and persist the next choice and scores', async ({ page, context }) => {
  await fakeYouTube(page, { [videoId]: 64 });
  await context.route('https://www.whosampled.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>External song</h1>' }));
  await createMixed(page, [classic, sample(1), sample(2)]);
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);
  await expectNoSpoilers(audience);

  let game = await state(page);
  expect(game.mode).toBe('mixed');
  expect(game.available_modes.sort()).toEqual(['classic', 'sample_detective']);
  expect(game.available_modes).toContain(game.upcoming_mode);
  await expect(page.getByText('Upcoming mode', { exact: false })).toBeVisible();
  const originalUpcoming = game.upcoming_mode;
  await page.reload();
  expect((await state(page)).upcoming_mode).toBe(originalUpcoming);
  await stopServer();
  await startServer();
  await page.reload();
  expect((await state(page)).upcoming_mode).toBe(originalUpcoming);

  for (let round = 1; round <= 3; round++) {
    game = await state(page);
    const upcoming = game.upcoming_mode;
    expect(game.available_modes).toContain(upcoming);
    await expect(page.getByText('Upcoming mode', { exact: false })).toContainText(upcoming === 'classic' ? 'Classic' : 'Sample Detective');
    await selectRound(page, upcoming, round === 1);
    await expectNoSpoilers(audience);
    await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
    const history = page.getByRole('heading', { name: 'Round history' }).locator('..');
    await expect(history.getByRole('row').filter({ has: page.getByRole('cell') })).toHaveCount(round);
    await page.getByRole('button', { name: 'Reveal answer' }).click();
    await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
    game = await state(page);
    if (game.available_modes.length === 1) {
      const exhausted = game.available_modes[0] === 'classic' ? 'Sample Detective' : 'Classic';
      await expect(page.getByText(new RegExp(`no eligible.*${exhausted}|${exhausted}.*(?:exhausted|no eligible)`, 'i')).first()).toBeVisible();
      expect(game.upcoming_mode).toBe(game.available_modes[0]);
      await expect(page.getByRole('button', { name: 'Select next round' })).toBeEnabled();
    }
  }
  game = await state(page);
  expect(game.available_modes).toEqual([]);
  expect(game.upcoming_mode).toBeNull();
  expect(game.status).toBe('live');
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText(/no eligible|exhausted/i).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Leaderboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Round history' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Game flow' })).toBeVisible();
  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await expect.poll(async () => (await state(page)).teams[0].score).toBe(4);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  game = await state(page);
  expect(game.status).toBe('live');
  expect(game.upcoming_mode).toBeNull();
  expect(game.rounds).toHaveLength(3);
  expect(game.teams[0].score).toBe(4);
});

test('a short unused Classic song becomes eligible when duration changes, without changing its current extract', async ({ page, context }) => {
  await fakeYouTube(page, { [videoId]: 62 });
  await context.route('https://www.whosampled.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>External song</h1>' }));
  await createMixed(page, [classic, sample(1)]);

  // An unknown duration is checked only after selecting the Classic entry.
  let game = await state(page);
  if (game.upcoming_mode === 'sample_detective') {
    await selectRound(page, 'sample_detective', true);
    await page.getByRole('button', { name: 'Reveal answer' }).click();
    await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
  }
  game = await state(page);
  expect(game.upcoming_mode).toBe('classic');
  await page.getByRole('button', { name: game.rounds.length ? 'Select next round' : 'Select first round' }).click();
  await expect(page.getByText('This video is too short', { exact: false })).toBeVisible();
  game = await state(page);
  expect(game.used).not.toContain(videoId);
  expect(game.lengths[videoId]).toBe(62);

  if (game.upcoming_mode === 'sample_detective') {
    await selectRound(page, 'sample_detective', true);
    await page.getByRole('button', { name: 'Reveal answer' }).click();
    await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
  }
  game = await state(page);
  expect(game.available_modes).toEqual([]);
  expect(game.upcoming_mode).toBeNull();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Future extract duration' }).selectOption('2');
  await expect.poll(async () => (await state(page)).upcoming_mode).toBe('classic');
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeEnabled();
  await page.reload();
  game = await state(page);
  expect(game.available_modes).toEqual(['classic']);
  expect(game.upcoming_mode).toBe('classic');
  await selectRound(page, 'classic', false);
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–32s');
  await page.getByRole('combobox', { name: 'Future extract duration' }).selectOption('6');
  await expect.poll(async () => (await state(page)).duration).toBe(6);
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–32s');
  await page.getByRole('button', { name: 'Play extract' }).click();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'extract'))).toEqual([['extract', videoId, 30, 32]]);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  expect((await state(page)).status).toBe('live');
});

test('mixed selection can repeat a mode before depletion and continues after Sample Detective runs out', async ({ page, context }) => {
  await stopServer();
  await startServer('sample_detective,sample_detective');
  await fakeYouTube(page, { [videoId]: 64, [secondVideoId]: 64 });
  await context.route('https://www.whosampled.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>External song</h1>' }));
  await createMixed(page, [classic, secondClassic, sample(1), sample(2)]);
  for (let round = 1; round <= 2; round++) {
    const game = await state(page);
    expect(game.available_modes).toEqual(['classic', 'sample_detective']);
    expect(game.upcoming_mode).toBe('sample_detective');
    await selectRound(page, 'sample_detective', round === 1);
    await page.getByRole('button', { name: 'Reveal answer' }).click();
  }
  await expect(page.getByText(/no eligible unused sample detective songs remain/i)).toBeVisible();
  expect((await state(page)).upcoming_mode).toBe('classic');
  await selectRound(page, 'classic', false);
  expect((await state(page)).status).toBe('live');
});

test('a stale dashboard refreshes before selecting the new upcoming mode', async ({ page, context }) => {
  await fakeYouTube(page, { [videoId]: 64, [secondVideoId]: 64 });
  await context.route('https://www.whosampled.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>External song</h1>' }));
  await createMixed(page, [classic, secondClassic, sample(1)]);
  const stale = await context.newPage();
  await fakeYouTube(stale, { [videoId]: 64, [secondVideoId]: 64 });
  await stale.goto(origin);
  await expect(stale.getByText('Upcoming mode', { exact: false })).toContainText('Classic');
  await selectRound(page, 'classic', true);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  expect((await state(page)).upcoming_mode).toBe('sample_detective');
  await stale.getByRole('button', { name: 'Select first round' }).click();
  await expect(stale.getByText('The game changed in another dashboard', { exact: false })).toBeVisible();
  await expect(stale.locator('#flow-panel').getByText('Upcoming mode', { exact: false })).toContainText('Sample Detective');
  expect((await state(stale)).rounds).toHaveLength(1);
  await selectRound(stale, 'sample_detective', false);
});
