const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('node:child_process');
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

let child, directory, origin;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'blindtest-sample-scoring-'));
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

const header = 'entry_id,artist,title,mode,source_url,youtube_url';
const video = 'https://www.youtube.com/watch?v=abcdefghijk';
const sources = [
  'https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/',
  'https://www.whosampled.com/Daft-Punk/Around-the-World/',
];

async function importRows(page, rows) {
  await page.getByLabel('Prepared CSV or Excel file').setInputFiles({
    name: 'prepared.csv', mimeType: 'text/csv', buffer: Buffer.from([header, ...rows].join('\n')),
  });
}

async function importExcel(page, rows) {
  const script = `import io, json, sys\nfrom openpyxl import Workbook\nw = Workbook()\nfor row in json.loads(sys.argv[1]): w.active.append(row)\nb = io.BytesIO()\nw.save(b)\nsys.stdout.buffer.write(b.getvalue())`;
  const buffer = execFileSync(process.env.PYTHON || 'python3', ['-c', script, JSON.stringify([header.split(','), ...rows])]);
  await page.getByLabel('Prepared CSV or Excel file').setInputFiles({ name: 'prepared.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
}

async function publicState(page, round, scores) {
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/public`);
    return response.json();
  }).toEqual({
    game: {
      round,
      teams: scores.map(([name, score]) => ({ name, color: expect.stringMatching(/^#[0-9a-f]{6}$/i), score })),
    },
  });
}

async function chooseScoringRound(page, number) {
  const select = page.getByLabel('Scoring round');
  const option = select.locator('option').filter({ hasText: new RegExp(`\\b(?:Round\\s*)?${number}\\b`, 'i') });
  await expect(option).toHaveCount(1);
  await select.selectOption(await option.getAttribute('value'));
}

async function adjust(page, team, adjustment) {
  if (adjustment === 1) {
    await page.getByRole('button', { name: `Add 1 point to ${team}`, exact: true }).click();
  } else if (adjustment === -1) {
    await page.getByRole('button', { name: `Subtract 1 point from ${team}`, exact: true }).click();
  } else {
    await page.getByLabel(`Custom adjustment for ${team}`, { exact: true }).fill(String(adjustment));
    await page.getByRole('button', { name: `Apply adjustment for ${team}`, exact: true }).click();
  }
}

test('selection and the GM reopen link open the selected external song page', async ({ page, context }) => {
  await context.route('https://www.whosampled.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>External song</title><h1>External song</h1>' }));
  await page.goto(origin);
  await importRows(page, [`sample-1,Artist,Song,sample_detective,${sources[0]},`]);
  await expect(page.getByText('Prepared list accepted:')).toBeVisible();
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
  await page.getByLabel('Game mode').selectOption('sample_detective');
  await page.getByRole('button', { name: 'Create Sample Detective game' }).click();
  const [opened] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Select first round' }).click()]);
  await opened.waitForURL(sources[0]);
  await expect(opened.getByRole('heading', { name: 'External song' })).toBeVisible();
  await opened.close();
  const [reopened] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Open WhoSampled' }).click()]);
  await reopened.waitForURL(sources[0]);
  await expect(reopened.getByRole('heading', { name: 'External song' })).toBeVisible();
});

test('import reports all located errors and enforces explicit mode-specific fields', async ({ page }) => {
  await page.goto(origin);
  await importRows(page, [
    `1,Valid,Song,classic,${video},${video}`,
    `1,,Song,classic,${sources[0]},${video}`,
    `3,Artist,,sample_detective,${sources[0]},${video}`,
    `4,Artist,Song,unknown,${video},${video}`,
    `5,Artist,Song,classic,${video},`,
    `6,Artist,Song,sample_detective,${video},`,
    `7,Artist,Song,,${sources[0]},`,
  ]);
  const errors = page.getByRole('alert');
  await expect(errors).toContainText('Import rejected in full');
  for (const location of ['Row 3, entry_id', 'Row 3, artist', 'Row 3, source_url', 'Row 4, title', 'Row 4, youtube_url', 'Row 5, mode', 'Row 6, youtube_url', 'Row 7, source_url', 'Row 8, mode']) {
    await expect(errors).toContainText(location);
  }
  await expect(page.getByText('Prepared list accepted:')).toHaveCount(0);

  await importRows(page, [`classic-1,Artist,Classic Song,classic,${video},${video}`]);
  await expect(page.locator('#import-feedback')).toContainText('1 Classic');
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
  await page.getByLabel('Game mode').selectOption('sample_detective');
  const create = page.getByRole('button', { name: 'Create Sample Detective game' });
  if (await create.isEnabled()) await create.click();
  await expect(page.getByText(/no eligible.*sample detective|no sample detective.*(?:available|entries|songs)/i).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Set up your game' })).toBeVisible();
  await expect.poll(async () => (await (await page.request.get(`${origin}/api/public`)).json()).game).toBeNull();

  await importRows(page, [
    `classic-1,Artist,Classic Song,classic,${video},${video}`,
    `sample-1,Artist,Sample Song,sample_detective,${sources[0]},`,
  ]);
  await expect(page.locator('#import-feedback')).toContainText('1 Classic and 1 Sample Detective');
  await page.getByLabel('Game mode').selectOption('sample_detective');
  await expect(page.getByRole('button', { name: 'Create Sample Detective game' })).toBeEnabled();
});

test('Excel import rejects all located errors and accepts independent duplicate songs', async ({ page }) => {
  await page.goto(origin);
  await importExcel(page, [
    ['1', '', 'Song', 'sample_detective', sources[0], ''],
    ['2', 'Artist', 'Song', 'classic', video, ''],
    ['3', 'Artist', 'Song', 'sample_detective', video, video],
  ]);
  const errors = page.getByRole('alert');
  for (const location of ['Row 2, artist', 'Row 3, youtube_url', 'Row 4, source_url', 'Row 4, youtube_url']) await expect(errors).toContainText(location);
  await importExcel(page, [
    ['1', 'Artist', 'Song', 'sample_detective', sources[0], ''],
    ['2', 'Artist', 'Song', 'sample_detective', sources[0], ''],
  ]);
  await expect(page.locator('#import-feedback')).toContainText('2 Sample Detective entries');
});

test('duplicate sample entries, discarded history, scoring corrections and public reveal persist', async ({ page, context }) => {
  // Stand in for a blocked popup. This records the GM gesture without opening a live site.
  await page.addInitScript(() => {
    window.popupAttempts = [];
    window.open = (url, target) => {
      window.popupAttempts.push({ url: String(url || ''), target: String(target || ''), activated: navigator.userActivation.isActive });
      return null;
    };
  });
  await page.goto(origin);
  await importRows(page, [
    `sample-1,Secret Artist,Secret Song,sample_detective,${sources[0]},`,
    `sample-2,Secret Artist,Secret Song,sample_detective,${sources[1]},`,
  ]);
  await expect(page.locator('#import-feedback')).toContainText('2 Sample Detective');
  await page.getByLabel('Team 1 name').fill('Blue');
  await page.getByLabel('Team 2 name').fill('Gold');
  await page.getByRole('button', { name: 'Add team' }).click();
  await page.getByLabel('Team 3 name').fill('Green');
  await page.getByLabel('Game mode').selectOption('sample_detective');
  await page.getByRole('button', { name: 'Create Sample Detective game' }).click();
  await expect(page.getByRole('heading', { name: 'Game master dashboard' })).toBeVisible();
  const zero = [['Blue', 0], ['Gold', 0], ['Green', 0]];
  await publicState(page, null, zero);
  const audience = await context.newPage();
  await audience.goto(`${origin}/public.html`);
  await expect(audience.getByText('Waiting for the first round…')).toBeVisible();
  await expect(audience.getByText('Blue', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Select first round' }).click();
  const fallback = page.getByRole('link', { name: 'Open WhoSampled' });
  await expect(fallback).toHaveAttribute('target', '_blank');
  const firstSource = await fallback.getAttribute('href');
  expect(sources).toContain(firstSource);
  await expect.poll(() => page.evaluate(() => window.popupAttempts.length)).toBe(1);
  expect((await page.evaluate(() => window.popupAttempts))[0].activated).toBe(true);
  await publicState(page, { mode: 'sample_detective', revealed: false }, zero);
  await expect(audience.locator('body')).not.toContainText('Secret Artist');
  await expect(audience.locator('body')).not.toContainText('Secret Song');
  await expect(audience.locator('body')).not.toContainText('whosampled.com');
  await expect(audience.getByRole('link', { name: 'Open WhoSampled' })).toHaveCount(0);
  await expect(audience.getByText('Blue', { exact: true })).toBeVisible();

  // Scoring does not depend on starting playback, which is entirely external.
  await chooseScoringRound(page, 1);
  await adjust(page, 'Blue', 1);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', 0], ['Green', 0]]);
  await adjust(page, 'Gold', -1);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', -1], ['Green', 0]]);
  await adjust(page, 'Green', 3);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', -1], ['Green', 3]]);
  await page.getByLabel('Reason for discarding').fill('Wrong recording');
  await page.getByRole('button', { name: 'Discard song' }).click();
  await expect(page.getByText('Discarded: Wrong recording', { exact: false }).first()).toBeVisible();
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', -1], ['Green', 3]]);
  await expect(audience.locator('body')).not.toContainText('Secret Song');

  await page.getByRole('button', { name: 'Select next round' }).click();
  await expect(fallback).not.toHaveAttribute('href', firstSource);
  await expect(fallback).toHaveAttribute('target', '_blank');
  const secondSource = await fallback.getAttribute('href');
  expect(sources).toContain(secondSource);
  expect(secondSource).not.toBe(firstSource);
  await expect.poll(() => page.evaluate(() => window.popupAttempts.length)).toBe(2);
  expect((await page.evaluate(() => window.popupAttempts))[1].activated).toBe(true);
  await expect(page.getByText('2 of 2 consumed')).toBeVisible();
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', -1], ['Green', 3]]);
  await chooseScoringRound(page, 2);
  await adjust(page, 'Blue', 1);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 2], ['Gold', -1], ['Green', 3]]);
  await adjust(page, 'Gold', -2);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 2], ['Gold', -3], ['Green', 3]]);
  await chooseScoringRound(page, 1);
  await adjust(page, 'Blue', -1);
  await publicState(page, { mode: 'sample_detective', revealed: false }, [['Blue', 1], ['Gold', -3], ['Green', 3]]);
  await adjust(page, 'Green', -1);
  const totals = [['Blue', 1], ['Gold', -3], ['Green', 2]];
  await publicState(page, { mode: 'sample_detective', revealed: false }, totals);
  for (const [team, score] of totals) {
    await expect(audience.locator('li').filter({ hasText: team })).toContainText(new RegExp(`${team}\\s*${score}\\b`));
  }
  const leaderboard = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Leaderboard', exact: true }) });
  for (const [team, score] of totals) {
    await expect(leaderboard.locator('.team').filter({ hasText: team })).toContainText(new RegExp(`${team}\\s*${score}\\b`));
  }
  await audience.reload();
  await expect(audience.locator('body')).not.toContainText('Secret Artist');
  await expect(audience.locator('body')).not.toContainText('Secret Song');
  await expect(audience.locator('body')).not.toContainText('whosampled.com');
  await page.getByRole('button', { name: 'Reveal answer' }).click();
  const revealed = { mode: 'sample_detective', revealed: true, artist: 'Secret Artist', title: 'Secret Song' };
  await publicState(page, revealed, totals);
  await expect(audience.getByText(/Secret Artist/)).toBeVisible();
  await expect(audience.getByText(/Secret Song/)).toBeVisible();
  await expect(audience.locator('body')).not.toContainText('whosampled.com');

  const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Round history' }) });
  const rows = history.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Secret Artist');
  await expect(rows.nth(0)).toContainText('Secret Song');
  await expect(rows.nth(0)).toContainText(/sample detective/i);
  await expect(rows.nth(0)).toContainText(firstSource);
  await expect(rows.nth(0)).toContainText('Wrong recording');
  await expect(rows.nth(0)).toContainText(/discarded/i);
  await expect(rows.nth(1)).toContainText('Secret Song');
  await expect(rows.nth(1)).toContainText(/sample detective/i);
  await expect(rows.nth(1)).toContainText(secondSource);
  for (const [row, points] of [[rows.nth(0), [['Blue', 0], ['Gold', -1], ['Green', 2]]], [rows.nth(1), [['Blue', 1], ['Gold', -2], ['Green', 0]]]]) {
    for (const [team, pointsForTeam] of points) {
      await expect(row).toContainText(`${team}: ${pointsForTeam}`);
    }
  }
  await expect(page.getByRole('button', { name: 'Select next round' })).toBeDisabled();
  await expect(page.getByText(/no eligible unused sample detective songs remain/i)).toBeVisible();
  await page.reload();
  await audience.reload();
  await publicState(page, revealed, totals);
  await expect(audience.getByText(/Secret Song/)).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Wrong recording');
  await expect(rows.nth(0)).toContainText(firstSource);
  await expect(rows.nth(1)).toContainText(secondSource);
  for (const [row, points] of [[rows.nth(0), [['Blue', 0], ['Gold', -1], ['Green', 2]]], [rows.nth(1), [['Blue', 1], ['Gold', -2], ['Green', 0]]]]) {
    for (const [team, pointsForTeam] of points) {
      await expect(row).toContainText(`${team}: ${pointsForTeam}`);
    }
  }
  for (const [team, score] of totals) {
    await expect(leaderboard.locator('.team').filter({ hasText: team })).toContainText(new RegExp(`${team}\\s*${score}\\b`));
  }
  const stopped = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await stopped;
  child = spawn(process.env.PYTHON || 'python3', ['server.py', '--port', new URL(origin).port, '--data', join(directory, 'game.json')], { cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.stdout.once('data', resolve);
    child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)));
    child.once('error', reject);
  });
  await page.reload();
  await audience.reload();
  await publicState(page, revealed, totals);
  await expect(audience.getByText(/Secret Song/)).toBeVisible();
  await expect(rows.nth(0)).toContainText('Wrong recording');
  await expect(rows.nth(1)).toContainText(secondSource);
});
