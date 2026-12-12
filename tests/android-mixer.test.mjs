// Exercises the production bundle, not a device: Chromium supplies the camera
// and microphones. Only the Android bridge is simulated in the export tests.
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
  window.metrics = { reads: 0, buffers: new Set(), gains: [], writes: 0 };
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

const host = 'com.dskmv.app';
const previous = { pid: 41, processName: host, reason: 'NATIVE_CRASH', status: 11, timestamp: 3000 };
for (const scenario of ['match', 'unrelated', 'unavailable']) {
  test(`Android export: ${scenario} process exit, no fake fatal event from the native journal`, async t => {
    const native = {
      pid: 77, processName: host, previousPid: 41, previousObservedAt: 1000, processObservedAt: 5000,
      historicalProcessExitInfoAvailable: true, historicalProcessExitReadFailed: scenario === 'unavailable',
      historicalProcessExits: [
        { ...previous, pid: 42 }, { ...previous, processName: host + ':renderer' },
        { ...previous, timestamp: 5001 }, { ...previous, timestamp: 900 },
        ...(scenario === 'unrelated' ? [] : [previous])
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
    assert.deepEqual(report.androidProcess.previousExit, scenario === 'match' ? previous : null);
    assert.equal(report.androidProcess.historyAvailable, scenario !== 'unavailable');
    assert.match(report.nativeAndroidLog, /\[INFO\]/);
    assert.equal(report.entries.some(e => e.level === 'fatal' || e.details?.nativeLog), false);
  });
}
