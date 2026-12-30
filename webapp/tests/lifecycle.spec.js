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

// Keep the application and server real; only replace the external YouTube API.
async function fakeYouTube(page, durations) {
  await page.addInitScript(durations => {
    window.mediaLog = [];
    window.holdMediaCue = false;
    window.YT = {
      Player: class {
        constructor(element, options) {
          this.element = element;
          this.events = options.events;
          this.id = '';
          this.position = 0;
          this.duration = 0;
          setTimeout(() => this.events.onReady({ target: this }), 0);
        }
        cueVideoById(id) {
          this.id = id;
          this.duration = durations[id];
          window.mediaLog.push(['cue', id]);
          const cue = () => this.events.onStateChange({ data: 5, target: this });
          if (window.failNextCue) { window.failNextCue = false; setTimeout(() => this.events.onError({ data: 150, target: this }), 0); }
          else if (window.holdMediaCue) window.releaseMediaCue = cue;
          else setTimeout(cue, 0);
        }
        getIframe() { return this.element; }
        getDuration() { return this.duration; }
        loadVideoById({ videoId, startSeconds, endSeconds }) {
          this.position = startSeconds;
          window.mediaLog.push(['extract', videoId, startSeconds, endSeconds]);
          window.mediaLog.push(['play', videoId]);
          this.events.onStateChange({ data: 1, target: this });
        }
        getCurrentTime() { return this.position; }
        playVideo() {
          window.mediaLog.push(['play', this.id]);
          this.events.onStateChange({ data: 1, target: this });
        }
        pauseVideo() {
          window.mediaLog.push(['pause', this.id]);
          this.events.onStateChange({ data: 2, target: this });
        }
        setVolume() {}
        destroy() { window.mediaLog.push(['destroy', this.id]); }
      },
    };
  }, durations);
}

let child, directory, origin;
async function startServer() {
  child = spawn(process.env.PYTHON || 'python3', [
    'server.py', '--port', new URL(origin).port, '--data', join(directory, 'game.json'),
  ], { cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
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

async function restartServer() {
  await stopServer();
  await startServer();
}

test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'blindtest-lifecycle-'));
  origin = `http://127.0.0.1:${await freePort()}`;
  await startServer();
});

test.afterEach(async () => {
  await stopServer();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const header = 'entry_id,artist,title,mode,source_url,youtube_url';
const sources = [
  'https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/',
  'https://www.whosampled.com/Daft-Punk/Around-the-World/',
];

async function setup(page, mode, rows) {
  await page.goto(origin);
  await page.getByLabel('Prepared CSV or Excel file').setInputFiles({
    name: 'prepared.csv', mimeType: 'text/csv', buffer: Buffer.from([header, ...rows].join('\n')),
  });
  await expect(page.getByText('Prepared list accepted:')).toBeVisible();
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
  if (mode === 'sample_detective') await page.getByLabel('Game mode').selectOption(mode);
  else await page.getByRole('combobox', { name: 'Extract duration', exact: true }).selectOption('4');
  await page.getByRole('button', { name: `Create ${mode === 'classic' ? 'Classic' : 'Sample Detective'} game` }).click();
  await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
}

function history(page) {
  return page.getByRole('heading', { name: 'Round history' }).locator('..').getByRole('row').filter({ has: page.getByRole('cell') });
}

async function unavailable(control) {
  await expect.poll(async () => {
    if (await control.count() === 0 || !await control.isVisible()) return true;
    return control.isDisabled();
  }).toBe(true);
}

async function chooseScoringRound(page, number) {
  const select = page.getByLabel('Scoring round');
  const option = select.locator('option').filter({ hasText: new RegExp(`\\bRound\\s*${number}\\b`, 'i') });
  await expect(option).toHaveCount(1);
  await select.selectOption(await option.getAttribute('value'));
}

async function answerConfirm(page, accept) {
  const waiting = page.waitForEvent('dialog');
  const click = page.getByRole('button', { name: 'Abandon game' }).click();
  const dialog = await waiting;
  expect(dialog.type()).toBe('confirm');
  if (accept) await dialog.accept();
  else await dialog.dismiss();
  await click;
}

async function publicGame(page) {
  const response = await page.request.get(`${origin}/api/public`);
  expect(response.ok()).toBe(true);
  return (await response.json()).game;
}

async function expectPublicStatus(page, status) {
  await expect.poll(async () => (await publicGame(page))?.status || 'live').toBe(status);
  if (status === 'live') expect(await publicGame(page)).not.toHaveProperty('status');
}

async function expectPublicScores(page, scores) {
  await expect.poll(async () => (await publicGame(page)).teams.map(({ name, score }) => ({ name, score })))
    .toEqual(scores.map(([name, score]) => ({ name, score })));
}

async function expectSecretHidden(audience) {
  await expect.poll(async () => (await publicGame(audience))?.round).toEqual({ mode: 'sample_detective', revealed: false });
  await expect(audience.locator('body')).not.toContainText('Secret Artist');
  await expect(audience.locator('body')).not.toContainText('Secret Song');
  await expect(audience.locator('body')).not.toContainText('whosampled.com');
  await expect(audience.getByRole('link', { name: 'Open WhoSampled' })).toHaveCount(0);
  const projection = JSON.stringify(await publicGame(audience));
  expect(projection).not.toContain('Secret Artist');
  expect(projection).not.toContain('Secret Song');
  expect(projection).not.toContain('whosampled.com');
}

test('pausing Classic preserves a fixed extract and history across restart without automatic playback', async ({ page, context }) => {
  const ids = ['abcdefghijk', 'lmnopqrstuv'];
  await fakeYouTube(page, { [ids[0]]: 64, [ids[1]]: 64 });
  await setup(page, 'classic', ids.map((id, i) => `${id},Artist,Classic ${i + 1},classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`));
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);

  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await page.getByRole('button', { name: 'Add 1 point to Gold' }).click();
  await expect(history(page)).toHaveCount(2);
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await expect(history(page).nth(0)).toContainText('Classic');
  await expect(history(page).nth(1)).toContainText('Gold: 1');
  await expect(history(page).nth(1)).toContainText('Classic');
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  const priorHistory = await history(page).allTextContents();

  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play'))).toEqual([]);
  await page.getByRole('button', { name: 'Play extract' }).click();
  const originalExtract = (await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'extract'))).at(-1);
  expect(originalExtract.slice(2)).toEqual([30, 34]);
  const destroysBeforePause = await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy').length);
  await page.getByRole('button', { name: 'Pause game' }).click();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expectPublicStatus(audience, 'paused');
  await expect(audience.getByText('Game paused', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy').length)).toBeGreaterThan(destroysBeforePause);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy'))).toContainEqual(['destroy', originalExtract[1]]);
  await expect(page.getByLabel('Prepared CSV or Excel file')).toHaveCount(0);
  await unavailable(page.getByRole('button', { name: 'Reveal answer' }));
  await unavailable(page.getByRole('button', { name: 'Add 1 point to Gold' }));
  await unavailable(page.getByRole('button', { name: 'Play extract' }));
  await unavailable(page.getByRole('button', { name: 'Replay from start' }));
  await unavailable(page.getByRole('combobox', { name: 'Future extract duration' }));

  await page.reload();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play' || entry[0] === 'cue'))).toEqual([]);
  await restartServer();
  await page.reload();
  await audience.reload();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expect(audience.getByText('Game paused', { exact: false })).toBeVisible();
  await expectPublicStatus(audience, 'paused');
  await expect(history(page)).toHaveText(priorHistory);
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  await expectPublicScores(audience, [['Blue', 1], ['Gold', 1]]);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play'))).toEqual([]);

  await page.getByRole('button', { name: 'Reopen game' }).click();
  await expectPublicStatus(audience, 'live');
  await expect(audience.getByText('Game paused', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await expect(audience.locator('li').filter({ hasText: 'Blue' })).toContainText(/Blue\s*1\b/);
  await expect(audience.locator('li').filter({ hasText: 'Gold' })).toContainText(/Gold\s*1\b/);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play'))).toEqual([]);
  await page.getByRole('button', { name: 'Play extract' }).click();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'extract'))).toEqual([originalExtract]);
  await expect(history(page)).toHaveText(priorHistory);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText('No eligible unused Classic songs remain.', { exact: false })).toBeVisible();
});

test('abandoning Sample Detective retains duplicate rounds and the GM source without reopening a popup', async ({ page, context }) => {
  await page.addInitScript(() => {
    window.popupAttempts = [];
    window.open = (url, target) => {
      window.popupAttempts.push({ url: String(url || ''), target: String(target || ''), activated: navigator.userActivation.isActive });
      return null;
    };
  });
  await setup(page, 'sample_detective', sources.map((source, i) => `sample-${i + 1},Secret Artist,Secret Song,sample_detective,${source},`));
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);

  await page.getByRole('button', { name: 'Select first round' }).click();
  const link = page.getByRole('link', { name: 'Open WhoSampled' });
  await expect(link).toBeVisible();
  const firstSource = await link.getAttribute('href');
  expect(sources).toContain(firstSource);
  await expect.poll(() => page.evaluate(() => window.popupAttempts.length)).toBe(1);
  expect((await page.evaluate(() => window.popupAttempts))[0].activated).toBe(true);
  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await page.getByLabel('Reason for discarding').fill('Wrong recording');
  await page.getByRole('button', { name: 'Discard song' }).click();
  await expect(page.getByText('Discarded: Wrong recording', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(link).not.toHaveAttribute('href', firstSource);
  const secondSource = await link.getAttribute('href');
  expect(sources).toContain(secondSource);
  await expect.poll(() => page.evaluate(() => window.popupAttempts.length)).toBe(2);
  expect((await page.evaluate(() => window.popupAttempts))[1].activated).toBe(true);
  await page.getByRole('button', { name: 'Add 1 point to Gold' }).click();
  await expect(history(page).nth(1)).toContainText('Gold: 1');
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  await expect(history(page).nth(0)).toContainText('Wrong recording');
  await expect(history(page).nth(0)).toContainText(firstSource);
  await expect(history(page).nth(0)).toContainText(/sample detective/i);
  await expect(history(page).nth(1)).toContainText(secondSource);
  await expect(history(page).nth(1)).toContainText(/sample detective/i);
  const priorHistory = await history(page).allTextContents();
  await expectSecretHidden(audience);

  await answerConfirm(page, false);
  await expectPublicStatus(audience, 'live');
  await expect(page.getByRole('button', { name: 'Abandon game' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal answer' })).toBeEnabled();
  await expect(link).toHaveAttribute('href', secondSource);
  await expect(history(page)).toHaveText(priorHistory);
  expect(await page.evaluate(() => window.popupAttempts.length)).toBe(2);

  await answerConfirm(page, true);
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expectPublicStatus(audience, 'abandoned');
  await expect(audience.getByText('Game abandoned', { exact: false })).toBeVisible();
  await expect(link).toHaveAttribute('href', secondSource);
  await expect(page.getByLabel('Prepared CSV or Excel file')).toHaveCount(0);
  await unavailable(page.getByRole('button', { name: 'Reveal answer' }));
  await unavailable(page.getByRole('button', { name: 'Add 1 point to Gold' }));
  await expectSecretHidden(audience);
  expect(await page.evaluate(() => window.popupAttempts.length)).toBe(2);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expect(link).toHaveAttribute('href', secondSource);
  expect(await page.evaluate(() => window.popupAttempts)).toEqual([]);
  await restartServer();
  await page.reload();
  await audience.reload();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expect(audience.getByText('Game abandoned', { exact: false })).toBeVisible();
  await expectPublicStatus(audience, 'abandoned');
  await expectSecretHidden(audience);
  await expect(history(page)).toHaveText(priorHistory);
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  await expect(link).toHaveAttribute('href', secondSource);
  await expectPublicScores(audience, [['Blue', 1], ['Gold', 1]]);
  expect(await page.evaluate(() => window.popupAttempts)).toEqual([]);

  await page.getByRole('button', { name: 'Reopen game' }).click();
  await expectPublicStatus(audience, 'live');
  await expect(audience.getByText('Game abandoned', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reveal answer' })).toBeEnabled();
  await expect(link).toHaveAttribute('href', secondSource);
  await expectSecretHidden(audience);
  expect(await page.evaluate(() => window.popupAttempts)).toEqual([]);
  await chooseScoringRound(page, 1);
  await page.getByRole('button', { name: 'Subtract 1 point from Blue' }).click();
  await expect(history(page).nth(0)).toContainText('Blue: 0');
  await chooseScoringRound(page, 2);
  await page.getByRole('button', { name: 'Add 1 point to Gold' }).click();
  await expect(history(page).nth(1)).toContainText('Gold: 2');
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(audience.getByText(/Secret Artist/)).toBeVisible();
  await expect(audience.getByText(/Secret Song/)).toBeVisible();
  await expect(audience.locator('body')).not.toContainText('whosampled.com');
  await expect(audience.locator('li').filter({ hasText: 'Blue' })).toContainText(/Blue\s*0\b/);
  await expect(audience.locator('li').filter({ hasText: 'Gold' })).toContainText(/Gold\s*2\b/);
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText(/no eligible unused sample detective songs remain/i)).toBeVisible();
  await expect(history(page)).toHaveCount(2);
});

test('reopening a failed Classic round preserves it until explicit retry', async ({ page }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 62 });
  await setup(page, 'classic', [`${id},Artist,Failed Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.evaluate(() => { window.failNextCue = true; });
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await page.getByRole('button', { name: 'Pause game' }).click();
  await page.getByRole('button', { name: 'Reopen game' }).click();
  await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await expect(history(page)).toHaveCount(1);
  await expect(page.getByText('1 of 1 consumed')).toBeVisible();
  expect(await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'cue'))).toEqual([['cue', id]]);
  await page.getByRole('button', { name: 'Retry video' }).click();
  await expect(page.getByText('This video is too short', { exact: false })).toBeVisible();
});

test('a pause from another dashboard stops Classic playback and permits reopening', async ({ page, context }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  const second = await context.newPage();
  await fakeYouTube(second, { [id]: 64 });
  await second.goto(origin);
  await expect(second.getByRole('button', { name: 'Pause game' })).toBeVisible();
  await page.getByRole('button', { name: 'Play extract' }).click();
  await second.getByRole('button', { name: 'Pause game' }).click();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  expect(await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'pause'))).toContainEqual(['pause', id]);
  await unavailable(page.getByRole('button', { name: 'Play extract' }));
  await second.getByRole('button', { name: 'Reopen game' }).click();
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  expect(await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'play'))).toHaveLength(1);
});

test('a retry continues while a score is adjusted', async ({ page }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.evaluate(() => { window.failNextCue = true; });
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await page.evaluate(() => { window.holdMediaCue = true; });
  await page.getByRole('button', { name: 'Retry video' }).click();
  await page.waitForFunction(() => typeof window.releaseMediaCue === 'function');
  let releaseScore, scoreStarted = false;
  const gate = new Promise(resolve => { releaseScore = resolve; });
  await page.route('**/api/action', async route => {
    if (route.request().postDataJSON().type === 'score') { scoreStarted = true; await gate; }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
    await expect.poll(() => scoreStarted, { timeout: 5000 }).toBe(true);
    await page.evaluate(() => window.releaseMediaCue());
  } finally { releaseScore(); }
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
});

test('an interruption completed between polls resets another playing dashboard', async ({ page, context }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  const second = await context.newPage();
  await fakeYouTube(second, { [id]: 64 });
  await second.goto(origin);
  await expect(second.getByRole('button', { name: 'Pause game' })).toBeVisible();
  await page.route('**/api/public', route => route.abort());
  await page.getByRole('button', { name: 'Play extract' }).click();
  await second.getByRole('button', { name: 'Pause game' }).click();
  await second.getByRole('button', { name: 'Reopen game' }).click();
  await expect(second.getByRole('button', { name: 'Pause game' })).toBeVisible();
  await page.unroute('**/api/public');
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  expect(await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'pause'))).toContainEqual(['pause', id]);
  await page.getByRole('button', { name: 'Play extract' }).click();
  const extracts = await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'extract'));
  expect(extracts).toHaveLength(2);
  expect(extracts[1]).toEqual(extracts[0]);
});

test('another dashboard interrupts playback while a score request is delayed', async ({ page, context }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  const second = await context.newPage();
  await fakeYouTube(second, { [id]: 64 });
  await second.goto(origin);
  await expect(second.getByRole('button', { name: 'Pause game' })).toBeVisible();
  await page.getByRole('button', { name: 'Play extract' }).click();
  let releaseScore;
  let scoreStarted = false;
  const gate = new Promise(resolve => { releaseScore = resolve; });
  await page.route('**/api/action', async route => {
    if (route.request().postDataJSON().type === 'score') { scoreStarted = true; await gate; }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
    await expect.poll(() => scoreStarted, { timeout: 5000 }).toBe(true);
    await second.getByRole('button', { name: 'Pause game' }).click();
    await expect.poll(() => page.evaluate(() => window.mediaLog.filter(event => event[0] === 'pause').length)).toBe(1);
  } finally { releaseScore(); }
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeEnabled();
  await unavailable(page.getByRole('button', { name: 'Play extract' }));
});

test('a lost pause response restores authoritative interrupted state', async ({ page }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  await page.route('**/api/action', async route => {
    if (route.request().postDataJSON().type === 'pause-game') { await route.fetch(); await route.abort(); }
    else await route.continue();
  });
  await page.getByRole('button', { name: 'Pause game' }).click();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeEnabled();
  await unavailable(page.getByRole('button', { name: 'Play extract' }));
  expect(await page.evaluate(() => window.mediaLog.filter(event => event[0] === 'play'))).toEqual([]);
});

test('pausing while a Classic candidate is checked retains it and ignores its interrupted callback', async ({ page, context }) => {
  const ids = ['abcdefghijk', 'lmnopqrstuv'];
  await fakeYouTube(page, { [ids[0]]: 64, [ids[1]]: 64 });
  await setup(page, 'classic', ids.map((id, i) => `${id},Artist,Candidate ${i + 1},classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`));
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await page.evaluate(() => { window.holdMediaCue = true; });
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(page.getByRole('heading', { name: 'Checking video' })).toBeVisible();
  await page.waitForFunction(() => typeof window.releaseMediaCue === 'function');
  const candidate = (await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'cue'))).at(-1)[1];
  const destroysBeforePause = await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy').length);
  await page.getByRole('button', { name: 'Pause game' }).click();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expect(audience.getByText('Game paused', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy').length)).toBeGreaterThan(destroysBeforePause);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'destroy'))).toContainEqual(['destroy', candidate]);
  await page.evaluate(() => window.releaseMediaCue());
  await expect(page.getByText('1 of 2 consumed')).toBeVisible();
  await expect(history(page)).toHaveCount(1);
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await restartServer();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Reopen game' })).toBeVisible();
  await expect(page.getByText('1 of 2 consumed')).toBeVisible();
  await expect(history(page)).toHaveCount(1);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play' || entry[0] === 'cue'))).toEqual([]);
  await page.getByRole('button', { name: 'Reopen game' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  await expect(history(page)).toHaveCount(2);
  await expect(history(page).nth(0)).toContainText('Blue: 1');
  await expect(history(page).nth(1)).toContainText(candidate);
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'cue'))).toEqual([['cue', candidate]]);
  expect(await page.evaluate(() => window.mediaLog.filter(entry => entry[0] === 'play'))).toEqual([]);
});

test('starting a new game after abandonment clears state and returns to setup', async ({ page, context }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, 'classic', [`${id},Artist,Old Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);

  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start new game' })).toHaveCount(0);

  // Paused games do not expose Start new game.
  await page.getByRole('button', { name: 'Pause game' }).click();
  await expect(page.getByRole('button', { name: 'Start new game' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reopen game' }).click();

  await answerConfirm(page, true);
  await expect(page.getByRole('button', { name: 'Start new game' })).toBeVisible();

  // Dismissing confirmation keeps the abandoned game.
  const dismissDialog = page.waitForEvent('dialog');
  const dismissClick = page.getByRole('button', { name: 'Start new game' }).click();
  await (await dismissDialog).dismiss();
  await dismissClick;
  await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
  await expectPublicStatus(audience, 'abandoned');

  // Accepting confirmation clears the game, resets public display, and persists across restart.
  const acceptDialog = page.waitForEvent('dialog');
  const acceptClick = page.getByRole('button', { name: 'Start new game' }).click();
  await (await acceptDialog).accept();
  await acceptClick;
  await expect(page.getByRole('heading', { name: 'Set up your game' })).toBeVisible();
  await expect(audience.locator('main')).toHaveText('Waiting for the first round…');

  await restartServer();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Set up your game' })).toBeVisible();
  await setup(page, 'classic', [`${id},Artist,Fresh Song,classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`]);
  await expect(page.getByText('0 of 1 consumed')).toBeVisible();
});
