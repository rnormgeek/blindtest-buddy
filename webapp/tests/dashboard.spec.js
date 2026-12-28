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
            setTimeout(() => this.events.onStateChange({ data: 5, target: this }), 0);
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
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeVisible();
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(page.getByText('No eligible unused Classic songs remain.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Answer revealed' })).toBeVisible();
});

test('too-short entry remains unused and becomes eligible after duration change', async ({ page }) => {
  const id = 'lmnopqrstuv';
  await fakeYouTube(page, { [id]: 62 });
  await setup(page, [[id, 'Short']], '4');
  await page.getByRole('button', { name: 'Select first round' }).click();
  await expect(page.getByText('This video is too short', { exact: false })).toBeVisible();
  await expect(page.getByText('0 of 1 consumed')).toBeVisible();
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
  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(page.getByText('No eligible unused Classic songs remain.', { exact: false })).toBeVisible();
  await expect(page.getByText('Discarded: Audio unavailable', { exact: false }).first()).toBeVisible();
});
