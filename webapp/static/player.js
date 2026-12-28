const LOAD_TIMEOUT = 15000;
const STALL_TIMEOUT = 15000;
const POLL_INTERVAL = 100;

let youtubeAPI;

function loadYouTubeAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeAPI) return youtubeAPI;

  youtubeAPI = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (previous) previous();
      resolve(window.YT);
    };
    let script = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(script);
    }
    script.addEventListener('error', () => {
      script.remove();
      reject(new Error('The YouTube player could not be loaded.'));
    }, { once: true });
  }).catch((error) => {
    youtubeAPI = null;
    throw error;
  });
  return youtubeAPI;
}

// The adapter follows the YouTube player API. Its create method resolves only
// when the player is ready, and reports state, error and blocked events.
const youtubeAdapter = {
  async create(container, events) {
    const YT = await loadYouTubeAPI();
    if (!events.active()) return null;
    const mount = document.createElement('div');
    container.replaceChildren(mount);
    return new Promise((resolve) => {
      const player = new YT.Player(mount, {
        playerVars: { autoplay: 0, controls: 0, playsinline: 1, rel: 0 },
        events: {
          onReady: () => {
            player.getIframe().style.pointerEvents = 'none';
            resolve(player);
          },
          onStateChange: (event) => events.state(event.data),
          onError: (event) => events.error(event.data),
          onAutoplayBlocked: () => events.blocked(),
        },
      });
    });
  },
};

function videoId(youtubeUrl) {
  const url = new URL(youtubeUrl);
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'www.youtu.be') return url.pathname.split('/')[1];
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[0] === 'watch' ? url.searchParams.get('v') : parts[1];
}

function mediaError(code) {
  switch (code) {
    case 2: return 'This YouTube video reference is invalid. Retry or discard this song.';
    case 5: return 'The YouTube player could not play this video. Retry or discard this song.';
    case 100: return 'This YouTube video was removed or is unavailable. Retry or discard this song.';
    case 101:
    case 150: return 'This YouTube video cannot be embedded. Retry or discard this song.';
    case 153: return 'YouTube could not verify this player. Retry or discard this song.';
    default: return 'The video is unavailable or playback failed. Retry or discard this song.';
  }
}

export function createPlayer(container, callbacks, adapter = youtubeAdapter) {
  const clock = adapter.clock || globalThis;
  const now = () => clock.now ? clock.now() : Date.now();
  let player = null;
  let generation = 0;
  let phase = 'empty';
  let level = 100;
  let currentVideo = null;
  let start = 0;
  let end = 0;
  let waitingForStart = false;
  let lastPosition = 0;
  let lastProgress = 0;
  let hasPlayed = false;
  let loadTimer = null;
  let durationTimer = null;
  let playbackTimer = null;

  function clearTimers() {
    if (loadTimer !== null) clock.clearTimeout(loadTimer);
    if (durationTimer !== null) clock.clearInterval(durationTimer);
    if (playbackTimer !== null) clock.clearInterval(playbackTimer);
    loadTimer = durationTimer = playbackTimer = null;
  }

  function fail(message) {
    if (phase === 'error' || phase === 'destroyed') return;
    const wasPlaying = phase === 'playing';
    phase = 'error';
    clearTimers();
    if (wasPlaying && player) player.pauseVideo();
    callbacks.error(message);
  }

  function finish() {
    if (phase !== 'playing') return;
    phase = 'ended';
    if (playbackTimer !== null) clock.clearInterval(playbackTimer);
    playbackTimer = null;
    player.pauseVideo();
    callbacks.ended();
  }

  function checkDuration() {
    if (phase !== 'loading' || !player) return;
    const duration = player.getDuration();
    if (Number.isFinite(duration) && duration > 0) {
      phase = 'ready';
      clearTimers();
      callbacks.ready(duration);
    }
  }

  function checkPlayback() {
    if (phase !== 'playing' || !player) return;
    const position = player.getCurrentTime();
    if (waitingForStart) {
      if (hasPlayed && position >= start - 0.05 && position < end) {
        waitingForStart = false;
        lastPosition = position;
        lastProgress = now();
      } else if (now() - lastProgress >= STALL_TIMEOUT) {
        fail('Playback was blocked or interrupted. Retry or discard this song.');
      }
    } else if (position >= end) {
      finish();
    } else if (position > lastPosition) {
      lastPosition = position;
      lastProgress = now();
    } else if (now() - lastProgress >= STALL_TIMEOUT) {
      fail('Playback was blocked or interrupted. Retry or discard this song.');
    }
  }

  function startMonitoring() {
    lastPosition = player.getCurrentTime();
    lastProgress = now();
    hasPlayed = false;
    if (playbackTimer !== null) clock.clearInterval(playbackTimer);
    playbackTimer = clock.setInterval(checkPlayback, POLL_INTERVAL);
  }

  function stateChanged(state) {
    if (phase === 'loading' && state === 5) {
      checkDuration();
      if (phase === 'loading' && durationTimer === null) {
        durationTimer = clock.setInterval(checkDuration, POLL_INTERVAL);
      }
    } else if (phase === 'playing') {
      if (state === 1) hasPlayed = true;
      else if ((state === 2 || state === -1) && hasPlayed) {
        fail('Playback was interrupted. Retry or discard this song.');
      } else if (state === 0 && hasPlayed) {
        if (player.getCurrentTime() >= end - 0.15) finish();
        else fail('The video ended before the extract finished. Retry or discard this song.');
      }
    }
  }

  function load(youtubeUrl) {
    const request = ++generation;
    clearTimers();
    if (player) player.destroy();
    player = null;
    phase = 'loading';
    let id;
    try {
      id = videoId(youtubeUrl);
    } catch {
      fail('This YouTube video reference is invalid. Retry or discard this song.');
      return;
    }
    if (!id) {
      fail('This YouTube video reference is invalid. Retry or discard this song.');
      return;
    }
    currentVideo = id;
    const events = {
      active: () => request === generation && phase === 'loading',
      state: (state) => { if (request === generation) stateChanged(state); },
      error: (code) => { if (request === generation) fail(mediaError(code)); },
      blocked: () => { if (request === generation) fail('Playback was blocked. Retry or discard this song.'); },
    };
    loadTimer = clock.setTimeout(() => fail('The video could not be loaded. Retry or discard this song.'), LOAD_TIMEOUT);
    Promise.resolve().then(() => adapter.create(container, events)).then((created) => {
      if (!created) return;
      if (request !== generation || phase !== 'loading') {
        created.destroy();
        return;
      }
      player = created;
      player.setVolume(level);
      player.cueVideoById(id);
    }).catch(() => {
      if (request === generation) fail('The YouTube player could not be loaded. Retry or discard this song.');
    });
  }

  function play(startSeconds, lengthSeconds) {
    if (!player || !['ready', 'playing', 'paused', 'ended'].includes(phase)) return;
    start = startSeconds;
    end = startSeconds + lengthSeconds;
    waitingForStart = true;
    phase = 'playing';
    startMonitoring();
    // The iframe enforces endSeconds itself, even between polling ticks.
    player.loadVideoById({ videoId: currentVideo, startSeconds: start, endSeconds: end });
  }

  return {
    load,
    play,
    pause() {
      if (phase !== 'playing') return;
      phase = 'paused';
      if (playbackTimer !== null) clock.clearInterval(playbackTimer);
      playbackTimer = null;
      player.pauseVideo();
    },
    resume() {
      if (phase !== 'paused') return;
      phase = 'playing';
      startMonitoring();
      player.playVideo();
    },
    replay: play,
    volume(value) {
      level = Math.max(0, Math.min(100, Number(value)));
      if (player) player.setVolume(level);
    },
    destroy() {
      ++generation;
      phase = 'destroyed';
      clearTimers();
      if (player) player.destroy();
      player = null;
    },
  };
}
