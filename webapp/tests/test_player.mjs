import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Load the browser ES module without imposing a package type on the webapp.
const source = await readFile(new URL('../static/player.js', import.meta.url), 'utf8');
const { createPlayer } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

class Clock {
  time = 0;
  next = 0;
  timers = new Map();
  now = () => this.time;
  setTimeout = (fn, delay) => this.add(fn, delay, false);
  setInterval = (fn, delay) => this.add(fn, delay, true);
  clearTimeout = (id) => this.timers.delete(id);
  clearInterval = (id) => this.timers.delete(id);
  add(fn, delay, repeat) {
    const id = ++this.next;
    this.timers.set(id, { fn, at: this.time + delay, delay, repeat });
    return id;
  }
  advance(ms) {
    const target = this.time + ms;
    while (true) {
      const next = [...this.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > target) break;
      const [id, timer] = next;
      this.time = timer.at;
      if (timer.repeat) timer.at += timer.delay;
      else this.timers.delete(id);
      timer.fn();
    }
    this.time = target;
  }
}

function setup() {
  const clock = new Clock();
  const players = [];
  const notices = [];
  const adapter = {
    clock,
    create(_container, events) {
      const video = {
        events, duration: 0, position: 0, playing: false, destroyed: false,
        seeks: [], volumes: [], cues: [],
        cueVideoById(id) { this.cues.push(id); },
        getDuration() { return this.duration; },
        getCurrentTime() { return this.position; },
        loadVideoById({ startSeconds, endSeconds }) {
          this.position = startSeconds;
          this.seeks.push(startSeconds);
          this.end = endSeconds;
          this.playing = true;
          this.events.state(1);
        },
        playVideo() { this.playing = true; this.events.state(1); },
        pauseVideo() { this.playing = false; },
        setVolume(value) { this.volumes.push(value); },
        destroy() { this.destroyed = true; this.playing = false; },
      };
      players.push(video);
      return video;
    },
  };
  const player = createPlayer({}, {
    ready: (duration) => notices.push(['ready', duration]),
    error: (message) => notices.push(['error', message]),
    ended: () => notices.push(['ended']),
  }, adapter);
  return { player, players, notices, clock };
}

async function load(env, url = 'https://www.youtube.com/watch?v=abcdefghijk', duration = 120) {
  env.player.load(url);
  await new Promise((resolve) => setImmediate(resolve));
  const video = env.players.at(-1);
  video.duration = duration;
  video.events.state(5);
  return video;
}

test('loading cues silently and waits until duration is available', async () => {
  const env = setup();
  const video = await load(env, 'https://youtu.be/abcdefghijk', 0);
  assert.deepEqual(video.cues, ['abcdefghijk']);
  assert.equal(video.playing, false);
  assert.deepEqual(env.notices, []);
  video.duration = 62;
  env.clock.advance(100);
  assert.deepEqual(env.notices, [['ready', 62]]);
  assert.equal(video.playing, false);
  env.player.destroy();
});

test('pause resumes without seeking and every replay uses the same extract', async () => {
  const env = setup();
  const video = await load(env);
  env.player.volume(35);
  assert.equal(video.volumes.at(-1), 35);
  env.player.play(30, 4);
  assert.equal(video.playing, true);
  assert.equal(video.end, 34);
  env.clock.advance(100);
  video.position = 31.5;
  env.player.pause();
  assert.equal(video.playing, false);
  env.clock.advance(10000);
  assert.deepEqual(env.notices, [['ready', 120]]);
  env.player.resume();
  assert.equal(video.playing, true);
  assert.deepEqual(video.seeks, [30]);
  video.position = 34;
  env.clock.advance(100);
  assert.equal(video.playing, false);
  assert.deepEqual(env.notices, [['ready', 120], ['ended']]);
  env.player.replay(30, 4);
  assert.deepEqual(video.seeks, [30, 30]);
  assert.equal(video.playing, true);
  env.clock.advance(100);
  video.position = 34;
  env.clock.advance(100);
  assert.equal(video.playing, false);
  assert.deepEqual(env.notices, [['ready', 120], ['ended'], ['ended']]);
  env.player.destroy();
});

test('media failures require a fresh load and explicit play, preserving volume', async () => {
  const env = setup();
  const first = await load(env);
  env.player.volume(25);
  env.player.play(32, 2);
  first.events.error(100);
  assert.equal(first.playing, false);
  assert.match(env.notices.at(-1)[1], /removed|unavailable/i);
  env.player.play(32, 2);
  assert.equal(first.playing, false);
  const retry = await load(env);
  assert.equal(first.destroyed, true);
  assert.equal(retry.playing, false);
  assert.equal(retry.volumes.at(-1), 25);
  env.player.play(32, 2);
  assert.equal(retry.playing, true);
  assert.deepEqual(retry.seeks, [32]);
  env.player.destroy();
});

test('blocked, interrupted and stalled playback are explained without resuming', async () => {
  const env = setup();
  let video = await load(env);
  env.player.play(30, 4);
  video.events.blocked();
  assert.equal(video.playing, false);
  assert.match(env.notices.at(-1)[1], /blocked/i);
  video = await load(env);
  env.player.play(30, 4);
  video.events.state(1);
  video.events.state(2);
  assert.equal(video.playing, false);
  assert.match(env.notices.at(-1)[1], /interrupted/i);
  video = await load(env);
  env.player.play(30, 4);
  env.clock.advance(15100);
  assert.equal(video.playing, false);
  assert.match(env.notices.at(-1)[1], /blocked|interrupted/i);
  env.player.destroy();
});

test('the player reports the bounded extract end and rejects premature video endings', async () => {
  const env = setup();
  let video = await load(env);
  env.player.play(30, 2);
  video.position = 32;
  video.events.state(0);
  assert.deepEqual(env.notices.at(-1), ['ended']);
  assert.equal(video.playing, false);
  video = await load(env);
  env.player.play(30, 4);
  video.position = 31;
  video.events.state(0);
  assert.match(env.notices.at(-1)[1], /ended before/i);
  assert.equal(video.playing, false);
  env.player.destroy();
});

test('stale media events and destroyed loads cannot affect the current song', async () => {
  const env = setup();
  const old = await load(env);
  const current = await load(env, 'https://www.youtube.com/watch?v=lmnopqrstuv');
  const before = env.notices.length;
  old.events.error(100);
  old.events.state(0);
  assert.equal(env.notices.length, before);
  env.player.destroy();
  current.events.error(100);
  env.clock.advance(20000);
  assert.equal(env.notices.length, before);
  assert.equal(current.destroyed, true);
});

test('a video that never becomes ready reports a manual retry', async () => {
  const env = setup();
  env.player.load('https://www.youtube.com/watch?v=abcdefghijk');
  await new Promise((resolve) => setImmediate(resolve));
  env.clock.advance(15000);
  assert.match(env.notices.at(-1)[1], /retry/i);
  assert.equal(env.players[0].playing, false);
  env.player.destroy();
});
