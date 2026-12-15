// Exercises the production bundle, not a device: Chromium supplies the camera
// and microphones. The native bridge and PC signaling are simulated locally.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

let browser;
before(async () => {
  browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required']
  });
});
after(() => browser?.close());

async function openApp(t, setup, data) {
  const page = await browser.newPage({ viewport: { width: 960, height: 640 }, hasTouch: true });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('crash', () => errors.push('renderer lost'));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  // Secure origin for getUserMedia without a dev server or external requests.
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'dsk.invalid') return route.abort();
    const path = pathname === '/' ? '/index.html' : pathname;
    return route.fulfill({ path: fileURLToPath(new URL(`../dist${path}`, import.meta.url)) });
  });
  await page.addInitScript(setup, data);
  await page.goto('https://dsk.invalid/');
  const button = name => page.getByRole('button', { name, exact: true }).first();
  return { page, button };
}

function observeMixer() {
  window.captures = [];
  const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async options => {
    const stream = await getMedia(options);
    window.captures.push(stream);
    return stream;
  };
  window.metrics = { reads: 0, buffers: new Set(), gains: [], writes: 0, outputs: [], programs: [], draws: 0 };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...args) {
    if (destination instanceof MediaStreamAudioDestinationNode) {
      window.metrics.outputs.push({ tap: this, stream: destination.stream });
    }
    return connect.call(this, destination, ...args);
  };
  const capture = HTMLCanvasElement.prototype.captureStream;
  HTMLCanvasElement.prototype.captureStream = function (fps) {
    const stream = capture.call(this, fps);
    window.metrics.programs.push({ stream, fps });
    return stream;
  };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) {
    if (this.canvas.id === 'program-canvas') window.metrics.draws++;
    return draw.apply(this, args);
  };
  const read = AnalyserNode.prototype.getFloatTimeDomainData;
  AnalyserNode.prototype.getFloatTimeDomainData = function (samples) {
    window.metrics.reads++;
    window.metrics.buffers.add(samples);
    return read.call(this, samples);
  };
  const target = AudioParam.prototype.setTargetAtTime;
  AudioParam.prototype.setTargetAtTime = function (...args) {
    window.metrics.gains.push(args[0]);
    return target.apply(this, args);
  };
  const save = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key === 'dsk-mv-diagnostics-v1') window.metrics.writes++;
    return save.call(this, key, value);
  };
  window.journal = () => JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
}

async function startMixer(t) {
  const { page, button } = await openApp(t, observeMixer);
  await button('Activer').click();
  await button('Désactiver').waitFor();
  await button('AUDIO').click();
  await button('ACTIVER LE MOTEUR').click();
  await page.getByText(/Moteur actif/).waitFor();
  assert.equal(await page.getByRole('article').count(), 8);
  for (const id of [1, 2]) {
    await page.getByLabel(`Entrée audio du canal ${id}`).selectOption({ index: id });
    await page.getByRole('article').nth(id - 1).getByText('CONNECTER', { exact: true }).click();
    await page.getByText(`CH ${id} connecté`, { exact: true }).waitFor();
  }
  return { page, button };
}

async function makeClip() {
  const context = new AudioContext();
  const tone = context.createOscillator();
  const audio = context.createMediaStreamDestination();
  tone.connect(audio);
  tone.start();
  const camera = window.captures.find(stream => stream.getVideoTracks().length);
  const tracks = [...camera.getVideoTracks(), ...audio.stream.getAudioTracks()];
  const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'video/webm;codecs=vp8,opus' });
  const chunks = [];
  recorder.ondataavailable = event => chunks.push(event.data);
  await new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = reject;
    recorder.start();
    setTimeout(() => recorder.stop(), 1000);
  });
  tone.stop();
  await context.close();
  return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
}

async function swipe(cdp, x, y, dx, dy) {
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [{ x, y }]);
  for (let i = 1; i <= 15; i++) {
    await send('touchMove', [{ x: x + dx * i / 15, y: y + dy * i / 15 }]);
  }
  await send('touchEnd', []);
}

test('camera + CH1/CH2 + routed MEDIA: horizontal scroll, touch Master L/R and release MEDIA', async t => {
  const { page, button } = await startMixer(t);
  await button('Fermer le mixeur').click();
  await button('MEDIA').click();
  const clip = { name: 'test.webm', mimeType: 'video/webm', buffer: Buffer.from(await page.evaluate(makeClip)) };
  const input = page.locator('input[accept="video/*"]');
  await input.setInputFiles(clip);
  await button('ROUTER AUDIO').click();
  await button('BOUCLE OFF').click();
  await button('LECTURE').click();
  await button('ENVOYER MEDIA VERS PVW').click();
  await button('AUDIO').click();
  await page.getByText('MEDIA · PLAYER').waitFor();
  await page.waitForFunction(() => {
    const meters = document.querySelectorAll('[aria-label^="Niveau PGM"]');
    return meters.length === 2 && [...meters].every(m => Number(m.getAttribute('aria-valuenow')) > 0);
  });

  const cdp = await page.context().newCDPSession(page);
  const strip = await page.getByRole('article').nth(5).locator('strong').boundingBox();
  await swipe(cdp, strip.x, strip.y + 5, -370, 0);
  const fader = page.getByLabel('Fader vertical PGM master');
  const rect = await fader.boundingBox();
  assert.ok(rect.x + rect.width <= page.viewportSize().width, 'swiping a strip should reveal the Master');
  await swipe(cdp, rect.x + rect.width / 2, rect.y + rect.height / 2, 0, -rect.height * 0.4);
  const gain = Number(await fader.inputValue());
  assert.ok(gain > 1 && gain <= 2);
  const markers = await page.evaluate(() => window.journal().filter(e => e.category === 'audio-master-gesture'));
  assert.equal(markers.length, 2);
  assert.match(markers[0].message, /Début/);
  assert.match(markers[1].message, /Fin/);
  assert.equal(markers[1].details.value, gain);

  // 100 input events in a single task: apply all gains, never serialize the
  // entire journal for each event. The final value must survive the timer.
  const burst = await fader.evaluate(element => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const metrics = window.metrics;
    metrics.gains.length = 0;
    metrics.writes = 0;
    for (let i = 0; i < 100; i++) {
      setValue.call(element, i / 100);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { gains: metrics.gains, writes: metrics.writes, reads: metrics.reads, buffers: [...metrics.buffers].map(b => b.length) };
  });
  assert.deepEqual(burst.gains, Array.from({ length: 100 }, (_, i) => i / 100));
  assert.equal(burst.writes, 0);
  assert.ok(burst.reads > 36);
  assert.deepEqual(burst.buffers, [2048]);
  await page.waitForFunction(() => window.journal().some(e => e.category === 'audio-mix' && e.details.gain === 0.99));
  await button('Fermer le mixeur').click();
  await button('AUDIO').click();
  assert.equal(await fader.inputValue(), '0.99');
  assert.equal(await page.getByText('DÉCONNECTER', { exact: true }).count(), 2);
  await button('Fermer le mixeur').click();
  await button('MEDIA').click();
  await page.getByText('CH 8 CONNECTÉ').waitFor();
  const player = page.locator('video[preload]');
  const oldSource = await player.evaluate(video => video.currentSrc);
  assert.ok(oldSource && await player.evaluate(video => !video.paused && video.videoWidth > 0));
  await input.setInputFiles({ ...clip, name: 'replacement.webm' });
  await page.waitForFunction(old => {
    const video = document.querySelector('video[preload]');
    return video.currentSrc !== old && video.videoWidth > 0;
  }, oldSource);
  await button('RETIRER').click();
  await page.waitForFunction(() => {
    const video = document.querySelector('video[preload]');
    return !video.hasAttribute('src') && video.readyState === 0 && video.networkState === 0 && video.videoWidth === 0;
  });
  assert.equal(await page.evaluate(() => window.captures.filter(s => s.active).length), 3);
});

test('a lost camera can be retried; a lost input only frees its own channel while the mixer is closed', async t => {
  const { page, button } = await startMixer(t);
  await button('Fermer le mixeur').click();
  await page.evaluate(() => {
    const camera = window.captures.find(s => s.getVideoTracks().length);
    const ch1 = window.captures.find(s => s.active && s.getAudioTracks().length);
    for (const stream of [camera, ch1]) {
      const [track] = stream.getTracks();
      track.stop();
      track.dispatchEvent(new Event('ended'));
    }
  });
  await button('Réessayer').click();
  await button('Désactiver').waitFor();
  await button('AUDIO').click();
  await page.getByRole('article').nth(1).getByText('DÉCONNECTER', { exact: true }).waitFor();
  await page.getByRole('article').first().getByText('CONNECTER', { exact: true }).click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.captures.filter(s => s.active).length), 3);
});

test('two inputs: channel gain/pan do not resample meters; AUDIO covers only an unused monitor', async t => {
  const { page, button } = await startMixer(t);
  await button('Fermer le mixeur').click();
  await button('MEDIA').click();
  await page.locator('input[accept="video/*"]').setInputFiles({
    name: 'muted.webm', mimeType: 'video/webm', buffer: Buffer.from(await page.evaluate(makeClip))
  });
  await button('BOUCLE OFF').click();
  await button('LECTURE').click();
  await button('ENVOYER MEDIA VERS PVW').click();
  await button('AUDIO').click();
  await page.getByLabel('Fader vertical PGM master').press('End');
  const ch1 = page.getByRole('article').first();
  const knob = ch1.getByRole('slider', { name: 'GAIN' });
  const result = await ch1.evaluate(strip => {
    const [gain, pan] = strip.querySelectorAll('[role="slider"]');
    const key = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const m = window.metrics;
    m.gains.length = 0;
    const before = m.reads;
    for (let i = 0; i < 96; i++) key(gain, 'ArrowUp');
    key(pan, 'Home');
    key(pan, 'End');
    return { reads: m.reads - before, gains: m.gains, draws: m.draws, before };
  });
  assert.deepEqual(result.gains, [...Array.from({ length: 96 }, (_, i) => (101 + i) / 100), -1, 1]);
  assert.equal(result.reads, 0);
  await page.waitForFunction(n => window.metrics.reads >= n + 18, result.before);
  assert.equal(await knob.getAttribute('aria-valuenow'), '1.96');
  assert.equal(await page.evaluate(() => window.metrics.draws), result.draws);
  assert.ok(await page.locator('#media-player').evaluate(v => v.muted && !v.paused && v.currentTime > 0));
  assert.equal(await page.evaluate(() => window.metrics.programs.length), 0);
  const mute = ch1.getByText('MUTE', { exact: true });
  assert.equal(await mute.evaluate(element => {
    const start = window.metrics.reads;
    element.click();
    return window.metrics.reads - start;
  }), 6, 'only pre/post on two inputs plus Master L/R');
  await button('Fermer le mixeur').click();
  await page.waitForFunction(n => window.metrics.draws > n, result.draws);
  await button('AUDIO').click();
  assert.equal(await knob.getAttribute('aria-valuenow'), '1.96');
  assert.equal(await ch1.getByRole('slider', { name: 'PAN' }).getAttribute('aria-valuenow'), '1');
});

test('PGM, FREEZE and DIRECT use the same canvas; REC alone captures and keeps rendering under AUDIO', async t => {
  const { page, button } = await startMixer(t);
  await page.evaluate(() => {
    const copy = VideoFrame.prototype.copyTo;
    const close = VideoFrame.prototype.close;
    const m = window.metrics;
    Object.assign(m, { copied: 0, closed: 0, pixels: new Set() });
    VideoFrame.prototype.copyTo = function (buffer, options) {
      m.copied++;
      m.pixels.add(buffer);
      return copy.call(this, buffer, options);
    };
    VideoFrame.prototype.close = function () { m.closed++; return close.call(this); };
    window.pgm = document.getElementById('program-canvas');
  });
  await button('Fermer le mixeur').click();
  await page.waitForFunction(() => window.metrics.copied > 8);
  await button('FREEZE').click();
  await page.waitForFunction(() => window.metrics.closed === window.metrics.copied);
  const frozen = await page.evaluate(() => window.pgm.toDataURL());
  await button('DIRECT').click();
  assert.deepEqual(await page.evaluate(() => {
    const c = document.getElementById('program-canvas');
    return [c === window.pgm, c.width, c.height, c.clientWidth > innerWidth * 0.9,
      window.metrics.programs.length, window.metrics.pixels.size];
  }), [true, 1280, 720, true, 0, 1]);
  await button('Fermer DIRECT').click();
  assert.equal(await page.evaluate(() => window.pgm.toDataURL()), frozen);
  await button('FREEZE').click();
  await button('REC OFF').click();
  await button('REC ●').waitFor();
  await button('DIRECT').click();
  await button('Fermer DIRECT').click();
  await button('AUDIO').click();
  const before = await page.evaluate(() => window.metrics.draws);
  await page.waitForFunction(n => window.metrics.draws >= n + 12, before);
  assert.deepEqual(await page.evaluate(() => window.metrics.programs.map(({ stream, fps }) => {
    const { width, height } = stream.getVideoTracks()[0].getSettings();
    return [stream.active, width, height, fps];
  })), [[true, 1280, 720, 30]]);
  await button('Fermer le mixeur').click();
  await button('REC ●').click();
  await button('REC OFF').waitFor();
  const saved = await page.evaluate(() => window.journal().find(e => e.message === 'Enregistrement REC terminé'));
  assert.ok(saved.details.blobSize > 0);
  assert.equal(saved.details.audioTrackCount, 1);
  assert.deepEqual(await page.evaluate(() => [window.metrics.programs[0].stream.active,
    window.metrics.outputs[0].stream.active, window.captures.filter(s => s.active).length]), [false, true, 3]);
});

test('an unsupported frame conversion falls back once; failed REC releases video and can retry', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.evaluate(() => {
    window.metrics.attempts = 0;
    VideoFrame.prototype.copyTo = async () => { window.metrics.attempts++; throw new Error('unsupported'); };
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function () {
      MediaRecorder.prototype.start = start;
      throw new Error('start failed');
    };
  });
  await button('Activer').click();
  await page.waitForFunction(() => window.metrics.draws >= 8);
  assert.equal(await page.evaluate(() => window.metrics.attempts), 1);
  await button('REC OFF').click();
  await page.getByText('start failed', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.metrics.programs[0].stream.active), false);
  await button('REC OFF').click();
  await button('REC ●').waitFor();
  await page.waitForFunction(() => window.metrics.draws >= 25);
  await page.evaluate(() => {
    const track = window.metrics.programs[1].stream.getVideoTracks()[0];
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  await button('REC OFF').waitFor();
  assert.deepEqual(await page.evaluate(() => window.metrics.programs.map(x => x.stream.active)), [false, false]);
});

test('Android: a pending REC cannot start twice, and a frozen PGM still supplies video', async t => {
  const { page, button } = await openApp(t, () => {
    window.androidBridge = {};
    window.begins = 0;
    window.bytes = 0;
    const methods = ['getRuntimeDiagnostics', 'beginVideoRecording', 'appendVideoRecordingChunk', 'finishVideoRecording'];
    window.Capacitor = {
      PluginHeaders: [{ name: 'DskStreaming', methods: methods.map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_, name, options) => {
        if (name === 'getRuntimeDiagnostics') return {};
        if (name === 'beginVideoRecording') {
          window.begins++;
          return new Promise(resolve => { window.begin = () => resolve({ started: true, filename: options.filename }); });
        }
        if (name === 'appendVideoRecordingChunk') window.bytes += atob(options.base64).length;
        if (name === 'finishVideoRecording') return { saved: true, filename: 'frozen.webm', bytes: window.bytes };
      }
    };
  });
  await button('Activer').click();
  await page.waitForFunction(() => document.getElementById('local-camera')?.readyState >= 2);
  await button('FREEZE').click();
  const canvas = page.locator('#program-canvas');
  const before = await canvas.evaluate(c => c.toDataURL());
  await button('REC OFF').dblclick();
  assert.equal(await page.evaluate(() => window.begins), 1);
  await page.evaluate(() => window.begin());
  await page.waitForFunction(() => window.bytes > 0);
  await button('REC ●').click();
  await button('REC OFF').waitFor();
  await page.getByText(/REC sauvegardé .*frozen.webm/).waitFor();
  assert.equal(await canvas.evaluate(c => c.toDataURL()), before);
});

test('719×327: CAM 1 is local, CAM 2–8 register independently and MEDIA is a ninth source', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.setViewportSize({ width: 719, height: 327 });
  const cameras = ['CAM 1', 'CAM 2', 'CAM 3', 'CAM 4', 'CAM 5', 'CAM 6', 'CAM 7', 'CAM 8'];
  const sources = [...cameras, 'MEDIA'];
  const bank = page.getByRole('region', { name: 'Sources vidéo' });
  const tile = name => bank.getByRole('group', { name, exact: true });
  assert.deepEqual(await bank.locator('b').allTextContents(), sources);
  for (const name of sources) {
    const bounds = await tile(name).boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 719 &&
      bounds.y + bounds.height <= 327, `${name} must be on screen without scrolling`);
  }

  await tile('CAM 1').getByRole('button', { name: 'Activer' }).tap();
  await page.waitForFunction(() => document.getElementById('local-camera')?.videoWidth > 0);
  // Leave the seven real WebRTC receivers waiting for senders without opening any network sockets.
  await page.evaluate(() => {
    window.registrations = [];
    window.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      constructor(url) {
        this.params = new URL(url).searchParams;
        queueMicrotask(() => this.onopen());
      }
      send(data) {
        const { type, role, stream } = JSON.parse(data);
        if (type === 'register' && role === 'receiver' && role === this.params.get('role') && stream === this.params.get('stream')) {
          window.registrations.push(stream);
        }
      }
      close() { this.readyState = 3; }
    };
  });
  await tile('CAM 8').getByRole('button', { name: 'Configurer' }).tap();
  await page.getByLabel('IP du PC DSK Receiver').fill('dsk.invalid');
  await page.getByLabel('Code d’association', { exact: true }).fill('test-pairing-code');
  await button('CONNECTER CAM 2–8').tap();
  const states = page.getByRole('list', { name: 'État des caméras distantes' });
  await states.getByText('En attente', { exact: true }).nth(6).waitFor();
  assert.deepEqual(await page.evaluate(() => window.registrations.splice(0).sort()),
    ['cam-2', 'cam-3', 'cam-4', 'cam-5', 'cam-6', 'cam-7', 'cam-8']);

  await button('Régie vidéo').tap();
  await tile('CAM 8').getByRole('button', { name: 'Annuler' }).tap();
  assert.equal(await bank.getByRole('button', { name: 'Annuler' }).count(), 6);
  await tile('CAM 8').getByRole('button', { name: 'Activer' }).tap();
  await tile('CAM 8').getByRole('button', { name: 'Annuler' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.registrations), ['cam-8']);
  for (const name of cameras) {
    await button(`${name} vers Preview`).tap();
    assert.equal(await page.locator('.preview .monitor-source').innerText(), name);
    await button('CUT').tap();
    assert.equal(await page.locator('.program .monitor-source').innerText(), name);
  }
  assert.deepEqual(await page.evaluate(() => [window.captures.length, window.captures[0].active,
    window.captures[0] === document.getElementById('local-camera').srcObject]), [1, true, true]);
  await button('Charger').tap();
  await page.locator('input[accept="video/*"]').setInputFiles({
    name: 'ninth.webm', mimeType: 'video/webm', buffer: Buffer.from(await page.evaluate(makeClip))
  });
  await page.waitForFunction(() => document.getElementById('media-player').videoWidth > 0);
  await button('Régie vidéo').tap();
  await button('MEDIA vers Preview').tap();
  assert.equal(await page.locator('.preview .monitor-source').innerText(), 'MEDIA');
  assert.equal(await page.locator('.program .monitor-source').innerText(), 'CAM 8');
  await button('Overlays & effets').tap();
  await button('PIP').tap();
  assert.deepEqual(await page.getByLabel('Source secondaire').locator('option').allTextContents(), sources);
});

test('PC/OBS allocates only the eight selected ISO taps, then releases them without touching PGM', async t => {
  const { page, button } = await startMixer(t);
  await page.evaluate(() => {
    // No receiver needed: leave signaling pending and observe real WebRTC senders.
    window.sockets = [];
    window.WebSocket = class {
      static CONNECTING = 0;
      static CLOSED = 3;
      readyState = 0;
      constructor() { window.sockets.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
    };
    window.sent = [];
    const add = RTCPeerConnection.prototype.addTrack;
    RTCPeerConnection.prototype.addTrack = function (track, stream) {
      window.sent.push(track.id);
      return add.call(this, track, stream);
    };
  });
  const live = () => page.evaluate(() => window.metrics.outputs.filter(o => o.stream.active).map(o => o.stream.id));
  const program = await live();
  assert.equal(program.length, 1);
  const pc = page.locator('details').filter({ hasText: 'LIAISON PC / OBS' });
  await pc.locator('summary').first().click();
  await pc.getByPlaceholder('192.168.1.100').fill('dsk.invalid');
  await pc.getByPlaceholder('Code affiché sur le PC').fill('test-pairing-code');
  for (const tap of ['Post-fader', 'Pré-fader']) {
    await pc.getByLabel(tap).check();
    await pc.getByRole('button', { name: 'CONNECTER' }).click();
    await button('ARRÊTER').waitFor();
    assert.equal((await live()).length, 9);
    assert.equal(await page.evaluate(() => new Set(window.sent.splice(0)).size), 9);
    await button('ARRÊTER').click();
    assert.deepEqual(await live(), program);
  }
  assert.equal(await page.evaluate(() => new Set(window.metrics.outputs.map(o => o.tap)).size), 17);
  await pc.getByRole('button', { name: 'CONNECTER' }).click();
  await button('ARRÊTER').waitFor();
  await page.evaluate(() => window.sockets.slice(-9).forEach(socket => socket.close()));
  await pc.getByText(/Transport audio interrompu/).waitFor();
  assert.deepEqual(await live(), program);
  await pc.getByLabel('PORT', { exact: true }).fill('0');
  await pc.getByRole('button', { name: 'CONNECTER' }).click();
  await pc.getByText(/Le port du Receiver/).waitFor();
  assert.deepEqual(await live(), program);
});

const host = 'com.dskmv.app';
const previous = { pid: 41, processName: host, reason: 'NATIVE_CRASH', status: 11, timestamp: 3000 };
for (const scenario of ['match', 'low memory', 'unrelated', 'unavailable']) {
  test(`Android export: ${scenario} process exit, no fake fatal event from the native journal`, async t => {
    const exit = scenario === 'low memory' ? { ...previous, reason: 'LOW_MEMORY', reasonCode: 3, status: 0 } : previous;
    const native = {
      pid: 77, processName: host, previousPid: 41, previousObservedAt: 1000, processObservedAt: 5000,
      historicalProcessExitInfoAvailable: true, historicalProcessExitReadFailed: scenario === 'unavailable',
      historicalProcessExits: [
        { ...previous, pid: 42 }, { ...previous, processName: host + ':renderer' },
        { ...previous, timestamp: 5001 }, { ...previous, timestamp: 900 },
        ...(scenario === 'unrelated' ? [] : [exit])
      ]
    };
    const { page, button } = await openApp(t, snapshot => {
      window.androidBridge = {};
      const methods = ['getRuntimeDiagnostics', 'getNativeCrashLog', 'saveDiagnosticsReport'];
      window.Capacitor = {
        PluginHeaders: [{ name: 'DskStreaming', methods: methods.map(name => ({ name, rtype: 'promise' })) }],
        nativePromise: async (_, name, options) => {
          if (name === 'getRuntimeDiagnostics') return snapshot;
          if (name === 'getNativeCrashLog') return { content: '[INFO] pid=77 Plugin natif DSK-MV chargé' };
          if (name === 'saveDiagnosticsReport') {
            window.report = JSON.parse(options.content);
            return { saved: true, filename: options.filename, uri: 'content://test' };
          }
        }
      };
    }, native);
    await button('SYSTEM').click();
    await button('JOURNAL LOGS').click();
    await page.getByText('ANDROID · PID 77').waitFor();
    await button('EXPORTER JSON').click();
    await page.waitForFunction(() => !!window.report);
    const report = await page.evaluate(() => window.report);
    assert.deepEqual(report.androidProcess.previousExit, ['match', 'low memory'].includes(scenario) ? exit : null);
    if (scenario === 'low memory') await page.getByText(/PID précédent 41 · LOW_MEMORY/).waitFor();
    const snapshot = report.entries.find(e => e.category === 'runtime-snapshot');
    assert.deepEqual(snapshot.details.programCanvas, { width: 1280, height: 720, mode: 'monitor' });
    assert.equal(report.buildRun, report.entries.find(e => e.category === 'session').details.buildRun);
    assert.equal(report.androidProcess.historyAvailable, scenario !== 'unavailable');
    assert.match(report.nativeAndroidLog, /\[INFO\]/);
    assert.equal(report.entries.some(e => e.level === 'fatal' || e.details?.nativeLog), false);
  });
}
