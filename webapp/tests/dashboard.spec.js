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

// The YouTube iframe API is the external media boundary. The application and
// HTTP server remain real; tests control duration, failures and playback there.
async function fakeYouTube(page, durations, failures = {}) {
  await page.addInitScript(({ durations, failures }) => {
    window.mediaLog = [];
    window.holdMediaCue = false;
    window.YT = {
      Player: class {
        constructor(element, options) {
          this.events = options.events;
          this.element = element;
          this.id = '';
          this.position = 0;
          this.duration = 0;
          window.mediaFail = () => this.events.onError({ data: 150, target: this });
          setTimeout(() => this.events.onReady({ target: this }), 0);
        }
        cueVideoById(id) {
          this.id = id;
          window.mediaLog.push(['cue', id]);
          if (failures[id] > 0) {
            failures[id]--;
            setTimeout(() => this.events.onError({ data: 150, target: this }), 0);
          } else {
            this.duration = durations[id];
            const cue = () => this.events.onStateChange({ data: 5, target: this });
            if (window.holdMediaCue) window.releaseMediaCue = cue;
            else setTimeout(cue, 0);
          }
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
        playVideo() { window.mediaLog.push(['play', this.id]); this.events.onStateChange({ data: 1, target: this }); }
        pauseVideo() { window.mediaLog.push(['pause', this.id]); this.events.onStateChange({ data: 2, target: this }); }
        setVolume(value) { window.mediaLog.push(['volume', value]); }
        destroy() {}
      },
    };
  }, { durations, failures });
}

let child, directory, origin;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'blindtest-dashboard-'));
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.env.PYTHON || 'python3', ['server.py', '--port', String(port), '--data', join(directory, 'game.json')], { cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.stdout.once('data', resolve);
    child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)));
    child.once('error', reject);
  });
});
test.afterEach(async () => {
  if (child && child.exitCode === null) {
    const stopped = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await stopped;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

function csv(songs) {
  return ['entry_id,artist,title,mode,source_url,youtube_url', ...songs.map(([id, title]) => `${id},Artist,${title},classic,https://www.youtube.com/watch?v=${id},https://www.youtube.com/watch?v=${id}`)].join('\n');
}
async function setup(page, songs, duration = '4') {
  await page.goto(origin);
  await page.getByLabel('Prepared CSV or Excel file').setInputFiles({ name: 'prepared.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(songs)) });
  await expect(page.getByText('Prepared list accepted:')).toBeVisible();
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
  await page.getByRole('combobox', { name: 'Extract duration', exact: true }).selectOption(duration);
  await page.getByRole('button', { name: 'Create Classic game' }).click();
  await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
}

test('Classic public display synchronizes scores and reveals without disclosing hidden songs', async ({ page, context }) => {
  const ids = ['abcdefghijk', 'lmnopqrstuv'];
  const titles = ['First Secret Song', 'Second Secret Song'];
  await fakeYouTube(page, { [ids[0]]: 64, [ids[1]]: 64 });
  await setup(page, ids.map((id, index) => [id, titles[index]]));
  const audience = await context.newPage();
  let artworkRequests = 0;
  await audience.route('**/api/artwork', async route => {
    artworkRequests++;
    const game = (await (await audience.request.get(`${origin}/api/public`)).json()).game;
    await route.fulfill({ json: { artist: game.round.artist, title: game.round.title, artwork_url: `${origin}/cover.svg` } });
  });
  await audience.route('**/cover.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>' }));
  await audience.addInitScript(() => {
    window.publicMessages = [];
    const nativeFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      if (args[0] === '/api/public' && response.ok) window.publicMessages.push(await response.clone().json());
      return response;
    };
  });
  await audience.goto(`${origin}/public.html`);
  await expect(audience.locator('main')).toHaveText('Waiting for the first round…');
  await expect.poll(() => audience.evaluate(() => window.publicMessages.length)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause game' }).click();
  await expect.poll(() => audience.evaluate(() => window.publicMessages.some(message => message.game?.status === 'paused'))).toBe(true);
  await expect(audience.locator('main')).toHaveText('Waiting for the first round…');
  await page.getByRole('button', { name: 'Reopen game' }).click();
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
  const firstAnswer = await page.locator('#round-heading .answer strong').textContent();
  const firstTitle = titles.find(title => firstAnswer.includes(title));
  const nextTitle = titles.find(title => title !== firstTitle);
  await expect(audience.getByRole('heading', { name: 'Leaderboard' })).toBeVisible();
  await expect(audience.locator('li').filter({ hasText: 'Blue' })).toContainText(/Blue\s*0\b/);
  for (const secret of ['Artist', ...titles, ...ids, 'youtube.com']) {
    await expect(audience.locator('body')).not.toContainText(secret);
    expect(JSON.stringify(await audience.evaluate(() => window.publicMessages))).not.toContain(secret);
  }
  await expect(audience.locator('button, input, select, a, img, iframe')).toHaveCount(0);
  expect(artworkRequests).toBe(0);
  await expect(audience.getByText(/history|upcoming/i)).toHaveCount(0);

  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await expect(audience.locator('li').filter({ hasText: 'Blue' })).toContainText(/Blue\s*1\b/);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(audience.getByText(firstAnswer)).toBeVisible();
  await expect(audience.getByRole('img', { name: `Album art for ${firstAnswer}` })).toBeVisible();
  expect(artworkRequests).toBe(1);
  expect(JSON.stringify(await audience.evaluate(() => window.publicMessages))).not.toContain(nextTitle);
  await page.getByLabel('Reason for discarding').fill('Wrong recording');
  const messagesBeforeDiscard = await audience.evaluate(() => window.publicMessages.length);
  await page.getByRole('button', { name: 'Discard song' }).click();
  await expect.poll(() => audience.evaluate(() => window.publicMessages.length)).toBeGreaterThan(messagesBeforeDiscard);
  expect((await (await audience.request.get(`${origin}/api/public`)).json()).game.round).toMatchObject({ revealed: true, title: firstTitle });
  await expect(audience.getByText(firstAnswer)).toBeVisible();
  await page.evaluate(() => { window.holdMediaCue = true; });
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(page.getByRole('heading', { name: 'Checking video' })).toBeVisible();
  await page.waitForFunction(() => typeof window.releaseMediaCue === 'function');
  await expect(audience.getByText(firstAnswer)).toBeVisible();
  expect(JSON.stringify(await audience.evaluate(() => window.publicMessages))).not.toContain(nextTitle);
  await page.evaluate(() => window.releaseMediaCue());
  await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
  await expect(audience.getByText(firstAnswer)).toHaveCount(0);
  await expect(audience.locator('img')).toHaveCount(0);
  await expect(audience.getByRole('heading', { name: 'Answer hidden' })).toBeVisible();
  await expect(audience.locator('body')).not.toContainText(nextTitle);
  expect(JSON.stringify(await audience.evaluate(() => window.publicMessages))).not.toContain(nextTitle);
  const publicState = await (await audience.request.get(`${origin}/api/public`)).text();
  for (const secret of [nextTitle, ...ids, 'youtube.com']) expect(publicState).not.toContain(secret);

  await page.getByLabel('Scoring round').selectOption({ label: `Round 1 · ${firstAnswer} (discarded)` });
  await page.getByRole('button', { name: 'Subtract 1 point from Blue' }).click();
  await expect(audience.locator('li').filter({ hasText: 'Blue' })).toContainText(/Blue\s*0\b/);
  await page.getByRole('button', { name: 'Add 1 point to Gold' }).click();
  await expect(audience.locator('li').first()).toContainText(/Gold\s*1\b/);
  await audience.reload();
  await expect(audience.locator('li').first()).toContainText(/Gold\s*1\b/);
  await expect(audience.locator('body')).not.toContainText(nextTitle);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(audience.getByText(`Artist — ${nextTitle}`)).toBeVisible();
  await expect(audience.getByRole('img', { name: `Album art for Artist — ${nextTitle}` })).toBeVisible();
  await expect(audience.locator('iframe, button, input, select, a')).toHaveCount(0);
});

test('exact duration boundary, fixed replay, manual reveal and next, and reload paused', async ({ page }) => {
  const id = 'abcdefghijk';
  await fakeYouTube(page, { [id]: 64 });
  await setup(page, [[id, 'Boundary']]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  expect(await page.evaluate(() => window.mediaLog.filter(e => e[0] === 'play'))).toHaveLength(0);
  await page.getByRole('button', { name: 'Play extract' }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.getByRole('button', { name: 'Replay from start' }).click();
  expect(await page.evaluate(() => window.mediaLog.filter(e => e[0] === 'extract').map(e => e.slice(2)))).toEqual([[30, 34], [30, 34]]);
  await page.reload();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  expect(await page.evaluate(() => window.mediaLog.filter(e => e[0] === 'play'))).toHaveLength(0);
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText(/no eligible unused classic/i).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
});

test('too-short entry remains unused and becomes eligible after duration change', async ({ page }) => {
  const id = 'lmnopqrstuv';
  await fakeYouTube(page, { [id]: 62 });
  await setup(page, [[id, 'Short']], '4');
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('This video is too short', { exact: false })).toBeVisible();
  await expect(page.getByText('0 of 1 consumed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Select first round' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Future extract duration' }).selectOption('2');
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–32s');
  await expect(page.getByText('1 of 1 consumed')).toBeVisible();
});

test('blocked video can be retried or discarded without reselecting its entry', async ({ page }) => {
  const id = 'wxyzABCDEFG';
  await fakeYouTube(page, { [id]: 64 }, { [id]: 1 });
  await setup(page, [[id, 'Unavailable']]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await expect(page.getByText('1 of 1 consumed')).toBeVisible();
  await page.getByRole('button', { name: 'Retry video' }).click();
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await expect(page.getByRole('button', { name: 'Play extract' })).toBeEnabled();
  expect(await page.evaluate(() => window.mediaLog.filter(e => e[0] === 'play'))).toHaveLength(0);
  await page.getByRole('button', { name: 'Play extract' }).click();
  await page.evaluate(() => window.mediaFail());
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Retry video' }).click();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toHaveCount(0);
  await expect(page.getByText('Fixed extract:', { exact: false })).toContainText('30s–34s');
  await page.getByLabel('Reason for discarding').fill('Audio unavailable');
  await page.getByRole('button', { name: 'Discard song' }).click();
  await expect(page.getByText('Discarded: Audio unavailable', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText(/no eligible unused classic/i).first()).toBeVisible();
  await expect(page.getByText('Discarded: Audio unavailable', { exact: false }).first()).toBeVisible();
});

for (const failed of [false, true]) {
  test(`new Classic round is selected for scoring after ${failed ? 'a playback error' : 'duration verification'}`, async ({ page }) => {
    const ids = ['abcdefghijk', 'lmnopqrstuv'];
    await fakeYouTube(page, { [ids[0]]: 64, [ids[1]]: 64 }, failed ? { [ids[0]]: 1, [ids[1]]: 1 } : {});
    await setup(page, [[ids[0], 'First song'], [ids[1], 'Second song']]);
    await page.getByRole('button', { name: 'Select first round' }).click();
    await expect(page.getByRole('button', { name: 'Reveal answer' })).toBeVisible();
    await page.getByRole('button', { name: 'Reveal answer' }).click();
    await page.getByRole('button', { name: 'Select next round' }).click();
    await expect(page.getByLabel('Scoring round').locator('option:checked')).toContainText('Round 2');
    await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
    const history = page.getByRole('heading', { name: 'Round history' }).locator('..');
    await expect(history.getByRole('row').nth(1)).toContainText('Blue: 0');
    await expect(history.getByRole('row').nth(2)).toContainText('Blue: 1');
  });
}

for (const rejected of [false, true]) {
  test(`a video duration arriving during ${rejected ? 'a rejected' : 'a successful'} score correction is processed`, async ({ page }) => {
    const ids = ['abcdefghijk', 'lmnopqrstuv'];
    await fakeYouTube(page, { [ids[0]]: 64, [ids[1]]: 64 });
    await setup(page, [[ids[0], 'First song'], [ids[1], 'Second song']]);
    await page.getByRole('button', { name: 'Select first round' }).click();
    await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
    if (rejected) {
      await page.getByLabel('Custom adjustment for Blue').fill('9007199254740991');
      await page.getByRole('button', { name: 'Apply adjustment for Blue' }).click();
      await expect(page.getByRole('row').nth(1)).toContainText('Blue: 9007199254740991');
    }
    await page.getByRole('button', { name: 'Reveal answer' }).click();
    await page.evaluate(() => { window.holdMediaCue = true; });
    await page.getByRole('button', { name: 'Select next round' }).click();
    await expect(page.getByRole('heading', { name: 'Checking video' })).toBeVisible();
    await page.waitForFunction(() => typeof window.releaseMediaCue === 'function');
    let releaseScore, scoreStarted;
    const scoreArrived = new Promise(resolve => { scoreStarted = resolve; });
    const scoreGate = new Promise(resolve => { releaseScore = resolve; });
    await page.route('**/api/action', async route => {
      if (route.request().postDataJSON().type === 'score') { scoreStarted(); await scoreGate; }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
    await scoreArrived;
    await page.evaluate(() => window.releaseMediaCue());
    releaseScore();
    await expect(page.getByText('Fixed extract:', { exact: false })).toBeVisible();
    await expect(page.getByLabel('Scoring round').locator('option:checked')).toContainText('Round 2');
    await expect(page.getByRole('row').nth(1)).toContainText(`Blue: ${rejected ? '9007199254740991' : '1'}`);
    if (rejected) await expect(page.getByText('The resulting score is outside the safe integer range.')).toBeVisible();
  });
}

test('scoring a failed Classic round survives a retry that finds the video too short', async ({ page }) => {
  const id = 'wxyzABCDEFG';
  await fakeYouTube(page, { [id]: 62 }, { [id]: 1 });
  await setup(page, [[id, 'Unavailable']]);
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('Playback unavailable or interrupted.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Add 1 point to Blue' }).click();
  await page.getByRole('button', { name: 'Subtract 1 point from Blue' }).click();
  await page.getByRole('button', { name: 'Retry video' }).click();
  await expect(page.getByText('Discarded: Video too short for the extract duration.', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('1 of 1 consumed')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Unavailable' })).toContainText('Blue: 0');
});
