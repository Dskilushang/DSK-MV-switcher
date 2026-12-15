// Exercises the production bundle, not a device: Chromium supplies the camera
// and microphones. The native bridge and PC signaling are simulated locally.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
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
  const mediaSource = AudioContext.prototype.createMediaElementSource;
  window.metrics.players = 0;
  AudioContext.prototype.createMediaElementSource = function (element) {
    window.metrics.players++;
    return mediaSource.call(this, element);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...args) {
    if (destination instanceof AudioDestinationNode) window.metrics.monitor = this;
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

async function startMixer(t, beforeCamera) {
  const { page, button } = await openApp(t, observeMixer);
  if (beforeCamera) await page.evaluate(beforeCamera);
  await button('Activer').click();
  await button('Désactiver').waitFor();
  await button('AUDIO').click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  assert.equal(await page.getByRole('article').count(), 8);
  assert.equal(await page.evaluate(() => window.captures.length), 2, 'only one video stream and CAM 1 microphone');
  await button('ÉCOUTE LOCALE · OFF').waitFor();
  await page.getByLabel('Entrée audio du canal 2').selectOption({ label: 'Fake Audio Input 1' });
  await page.getByRole('article').nth(1).getByText('CONNECTER', { exact: true }).click();
  await page.getByText('CH 2 connecté', { exact: true }).waitFor();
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

test('denied CAM 1 mic leaves video playing; a manually reconnected mic is not owned by the camera', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async options => {
      if (!options.audio) return get(options);
      navigator.mediaDevices.getUserMedia = get;
      throw new DOMException('denied', 'NotAllowedError');
    };
  });
  await button('Activer').click();
  await page.getByText(/vidéo seule.*Micro refusé/).waitFor();
  await page.waitForFunction(() => document.getElementById('local-camera')?.currentTime > 0);
  assert.equal(await page.evaluate(() => window.captures.length), 1);
  await button('AUDIO').click();
  await button('ÉCOUTE LOCALE · OFF').waitFor();
  await page.getByLabel('Entrée audio du canal 1').selectOption('default');
  await page.getByRole('article').first().getByText('CONNECTER', { exact: true }).click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  await button('Fermer le mixeur').click();
  await button('Désactiver').click();
  await button('Activer').click();
  await button('Désactiver').click();
  assert.deepEqual(await page.evaluate(() => window.captures.map(s => s.active)), [false, true, false]);
});

test('a late mic grant is released after CAM 1 stop and cannot replace the next capture', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async options => {
      const stream = await get(options);
      if (options.audio) {
        navigator.mediaDevices.getUserMedia = get;
        await new Promise(resolve => { window.grant = resolve; });
      }
      return stream;
    };
  });
  await button('Activer').click();
  await page.waitForFunction(() => !!window.grant);
  await button('Désactiver').click();
  await button('Activer').click();
  await button('Désactiver').waitFor();
  await page.evaluate(() => window.grant());
  await button('AUDIO').click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.captures.map(s => s.active)), [false, false, true, true]);
  assert.equal(await page.evaluate(() => window.metrics.outputs.length), 1);
  await button('Fermer le mixeur').click();
  await button('Désactiver').click();
  assert.equal(await page.evaluate(() => window.captures.some(s => s.active)), false);
});

// A quiet mono reference makes the encoded WebM test independent of VU animation.
function toneWav(hz = 1000, amplitude = 0.0625) {
  const rate = 44100;
  const bytes = rate * 2 * 4;
  const data = Buffer.alloc(44 + bytes);
  data.write('RIFF');
  data.writeUInt32LE(bytes + 36, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(bytes, 40);
  for (let n = 0; n < bytes / 2; n++) {
    data.writeInt16LE(Math.round(32767 * amplitude * Math.sin(2 * Math.PI * hz * n / rate)), 44 + 2 * n);
  }
  return { name: 'tone.wav', mimeType: 'audio/wav', buffer: data };
}

async function decodeRecording(page, button) {
  const download = page.waitForEvent('download');
  await button('REC ●').click();
  const bytes = await readFile(await (await download).path());
  return page.evaluate(async base64 => {
    const decoder = new OfflineAudioContext(2, 1, 48000);
    const buffer = await decoder.decodeAudioData(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer);
    return Array.from({ length: buffer.numberOfChannels }, (_, i) => {
      const samples = buffer.getChannelData(i);
      // Last stable 1/2 second, excluding the codec tail.
      const stable = samples.subarray(-28800, -4800);
      const tone = hz => {
        let re = 0, im = 0;
        for (let j = 0; j < stable.length; j++) {
          const phase = 2 * Math.PI * hz * j / buffer.sampleRate;
          re += stable[j] * Math.cos(phase);
          im += stable[j] * Math.sin(phase);
        }
        return Math.SQRT2 * Math.hypot(re, im) / stable.length;
      };
      const peak = input => input.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
      return { initial: peak(samples.subarray(0, 4800)), peak: peak(samples), tone: tone(1000), harmonic: tone(3000) };
    });
  }, bytes.toString('base64'));
}

test('REC started before MEDIA records the later file on both channels of the same PGM without asking for a mic', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('REC OFF').click();
  await button('REC ●').waitFor();
  await button('MEDIA').click();
  await page.locator('input[accept="audio/*"]').setInputFiles(toneWav());
  await page.waitForTimeout(300);
  await button('LECTURE').click();
  await page.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
  await page.waitForFunction(() => document.getElementById('media-player').currentTime > 1.2);
  const channels = await decodeRecording(page, button);
  assert.equal(channels.length, 2);
  for (const channel of channels) {
    assert.ok(channel.initial < 0.0001, 'silent before the source');
    assert.ok(channel.tone > 0.026 && channel.tone < 0.036, `expected 1 kHz at -30 dBFS: ${JSON.stringify(channel)}`);
    assert.ok(channel.harmonic < 0.001);
  }
  assert.deepEqual(await page.evaluate(() => [window.captures.length, window.metrics.outputs.length, window.metrics.players]), [0, 1, 1]);
});

test('video with sound routes on play; failed moves preserve the original patch and a single decoder', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('Activer').click();
  await page.waitForFunction(() => window.captures.some(s => s.getAudioTracks().length));
  await button('MEDIA').click();
  await page.locator('input[accept="video/*"]').setInputFiles({
    name: 'sound.webm', mimeType: 'video/webm', buffer: Buffer.from(await page.evaluate(makeClip))
  });
  await button('BOUCLE OFF').click();
  await button('LECTURE').click();
  const routed = page.getByText('CH 8 CONNECTÉ', { exact: true });
  await routed.waitFor();
  const select = page.getByLabel('Canal audio Media');
  await select.selectOption('1');
  await button('ROUTER AUDIO').click();
  await page.getByText(/déjà occupé.*CH 8 conservé/).waitFor();
  await routed.waitFor();
  await select.selectOption('7');
  await page.evaluate(() => {
    MediaElementAudioSourceNode.prototype.connect = function () {
      delete MediaElementAudioSourceNode.prototype.connect;
      throw new Error('source connection interrupted');
    };
  });
  await button('ROUTER AUDIO').click();
  await page.getByText(/source connection interrupted.*CH 8 conservé/).waitFor();
  await routed.waitFor();
  await button('AUDIO').click();
  await page.waitForFunction(() => Number(document.querySelector('[aria-label^="Niveau audio CH 8"]').getAttribute('aria-valuenow')) > 0);
  await button('MEDIA').click();
  await button('ROUTER AUDIO').click();
  await page.getByText('CH 7 CONNECTÉ', { exact: true }).waitFor();
  assert.equal(await page.locator('#media-player').evaluate(m => m.muted), false);
  // makeClip also constructed an isolated oscillator → destination for the fixture.
  assert.deepEqual(await page.evaluate(() => [window.metrics.players, window.metrics.outputs.map(o => o.tap.constructor.name),
    window.captures.length]), [1, ['AnalyserNode', 'OscillatorNode'], 2]);
});

test('one mic cannot be summed twice; refresh does not open a probe and a simulated two-channel USB split still works', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('Activer').click();
  await button('AUDIO').click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  await button('ACTUALISER ENTRÉES').click();
  await page.getByText(/Moteur actif/).waitFor();
  const ch2 = page.getByRole('article').nth(1);
  const input = ch2.getByRole('combobox');
  await input.selectOption('default');
  await ch2.getByText('CONNECTER', { exact: true }).click();
  await page.getByText(/Pas de double capture/).waitFor();
  assert.equal(await page.evaluate(() => window.captures.length), 2);
  await button('Masquer le message').click();
  // Different IDs and groups but the Android alias seen in the device log.
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async options => {
      navigator.mediaDevices.getUserMedia = get;
      const stream = await get(options);
      Object.defineProperty(stream.getAudioTracks()[0], 'label', { value: 'Speakerphone' });
      return stream;
    };
  });
  await input.selectOption({ label: 'Fake Audio Input 1' });
  await ch2.getByText('CONNECTER', { exact: true }).click();
  await page.getByText(/Pas de double capture/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.captures.map(s => s.active)), [true, true, false]);
  await button('Masquer le message').click();
  const usb = page.locator('details').filter({ hasText: 'Entrée USB multicanale' });
  await usb.locator('summary').click();
  await usb.getByRole('combobox').first().selectOption({ label: 'Fake Audio Input 1' });
  await usb.getByRole('combobox').nth(1).selectOption('2');
  await usb.getByRole('combobox').last().selectOption('2');
  await button('CONNECTER USB').click();
  await button('DÉCONNECTER USB').waitFor();
  await button('Tranches').click();
  await ch2.getByText('USB · CH 1', { exact: true }).waitFor();
  await page.getByRole('article').nth(2).getByText('USB · CH 2', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.captures.filter(s => s.active).length), 3);
  await usb.locator('summary').click();
  await button('DÉCONNECTER USB').click();
  assert.equal(await page.evaluate(() => window.captures.filter(s => s.active).length), 2);
});

// Independent, passive PCM reads on the actual nodes connected to the device
// and PGM. An enabled button, a gain value or a moving VU is not a sound test.
function observeOutput() {
  const { monitor, outputs } = window.metrics;
  const probe = node => {
    const split = node.context.createChannelSplitter(2);
    node.connect(split);
    const analysers = [0, 1].map(i => {
      const analyser = node.context.createAnalyser();
      split.connect(analyser, i);
      return analyser;
    });
    const buffer = new Float32Array(2048);
    return () => analysers.map(a => {
      a.getFloatTimeDomainData(buffer);
      return Math.max(...buffer.map(Math.abs));
    });
  };
  window.localPeaks = probe(monitor);
  window.pgmPeaks = probe(outputs[0].tap);
}

test('MEDIA opens the return, respects OFF and never auto-monitors a mic; explicit ON plays CAM 1', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('MEDIA').click();
  await page.locator('input[accept="audio/*"]').setInputFiles(toneWav());
  await button('BOUCLE OFF').click();
  await button('LECTURE').click();
  await page.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
  await page.evaluate(observeOutput);
  await button('AUDIO').click();
  const off = button('ÉCOUTE LOCALE · OFF');
  const on = button('ÉCOUTE LOCALE · ON');
  const silent = () => page.waitForFunction(() => localPeaks().every(x => x === 0) && pgmPeaks().every(x => x > 0.001));
  const audible = () => page.waitForFunction(() => localPeaks().every(x => x > 0.0001) && pgmPeaks().every(x => x > 0.001));
  await on.waitFor();
  await audible();
  // Quiet mono WAV, centre pan, no gain changes: two equal sides, -14.89 dB return.
  const { local, pgm } = await page.evaluate(() => ({ local: localPeaks(), pgm: pgmPeaks() }));
  assert.ok(local.every((x, i) => Math.abs(x / pgm[i] - 0.18) < 0.002));
  await on.click();
  await silent();
  await button('MEDIA').click();
  await button('STOP').click();
  await button('LECTURE').click();
  await page.waitForFunction(() => document.querySelector('#media-player').currentTime > 0.3);
  await button('AUDIO').click();
  await silent();
  await off.click();
  await audible();
  await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
  await silent();
  await off.click();
  await audible();
  await button('Fermer le mixeur').click();
  await button('Activer').click();
  await button('AUDIO').click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  await silent();
  await button('MEDIA').click();
  await button('STOP').click();
  await button('LECTURE').click();
  await page.waitForFunction(() => document.querySelector('#media-player').currentTime > 0.3);
  await button('AUDIO').click();
  await off.waitFor();
  await silent();
  await off.click();
  await on.waitFor();
  await audible();
  // No MEDIA left to hide a missing CAM 1 track, then mute both strips.
  await page.getByRole('article').last().getByText('MUTE', { exact: true }).click();
  await page.waitForTimeout(350);
  await audible();
  await page.getByRole('article').first().getByText('MUTE', { exact: true }).click();
  await page.waitForFunction(() => [...localPeaks(), ...pgmPeaks()].every(x => x < 1e-7));
  await page.evaluate(() => metrics.monitor.context.dispatchEvent(new Event('sinkchange')));
  await off.waitFor();
  assert.deepEqual(await page.evaluate(() => window.metrics.outputs.map(o => o.stream.active)), [true]);
});

test('a suspended context resumes on foreground without reopening the microphone return', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('Activer').click();
  await button('AUDIO').click();
  await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  await page.evaluate(observeOutput);
  await button('ÉCOUTE LOCALE · OFF').click();
  await page.waitForFunction(() => localPeaks().every(x => x > 0.0001));
  await page.evaluate(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await metrics.monitor.context.suspend();
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => metrics.monitor.context.state === 'running' && localPeaks().every(x => x === 0)
    && pgmPeaks().every(x => x > 0.001));
  await button('ÉCOUTE LOCALE · OFF').click();
  await page.waitForFunction(() => localPeaks().every(x => x > 0.0001));
});

test('replacing a pending picker stream cancels it; only the new file reaches CH2 and the output', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.evaluate(() => {
    const stream = File.prototype.stream;
    File.prototype.stream = function () {
      if (this.name !== 'slow.wav') return stream.call(this);
      return new ReadableStream({ cancel() { window.cancelled = true; } });
    };
  });
  await button('MEDIA').click();
  const input = page.locator('input[accept="audio/*"]');
  await input.setInputFiles({ ...toneWav(500), name: 'slow.wav' });
  await input.setInputFiles(toneWav());
  await page.getByLabel('Canal audio Media').selectOption('2');
  await button('ROUTER AUDIO').click();
  await page.getByText('CH 2 CONNECTÉ', { exact: true }).waitFor();
  await page.evaluate(observeOutput);
  await button('LECTURE').click();
  await page.waitForFunction(() => window.cancelled && localPeaks().every(x => x > 0.002));
  assert.deepEqual(await page.evaluate(() => journal().filter(e => e.category === 'media' && e.details?.snapshot).map(e => e.details.type)), ['audio/wav']);
  assert.equal(await page.evaluate(() => metrics.players), 1);
});

test('the linked peak limiter protects actual encoded audio under overload, with no monitoring or global trim', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await button('MEDIA').click();
  await page.locator('input[accept="audio/*"]').setInputFiles(toneWav(1000, 0.5));
  await button('BOUCLE OFF').click();
  await button('LECTURE').click();
  await page.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
  await button('AUDIO').click();
  await button('ÉCOUTE LOCALE · ON').click();
  await button('ÉCOUTE LOCALE · OFF').waitFor();
  await page.getByRole('article').last().getByRole('slider', { name: 'GAIN' }).press('End');
  await page.getByLabel('Fader vertical PGM master').fill('2');
  await page.waitForFunction(() => window.journal().some(e => e.category === 'audio-peak' && e.details.inputPeakDb > 0));
  assert.equal(await page.evaluate(() => window.metrics.monitor.gain.value), 0);
  await button('REC OFF').click();
  await button('REC ●').waitFor();
  await page.waitForTimeout(1300);
  const channels = await decodeRecording(page, button);
  assert.equal(channels.length, 2);
  for (const channel of channels) {
    assert.ok(channel.tone > 0.52 && channel.tone < 0.66, JSON.stringify(channel));
    assert.ok(channel.peak < 1, JSON.stringify(channel));
    assert.ok(channel.harmonic < 0.001, JSON.stringify(channel));
  }
});

test('stereo lookahead preserves quiet PCM and L/R balance on an isolated impulse at 44.1 and 48 kHz', async t => {
  const { page } = await openApp(t, observeMixer);
  const source = await readFile(new URL('../src/audio/peakLimiter.js', import.meta.url), 'utf8');
  for (const rate of [44100, 48000]) {
    const stats = await page.evaluate(async ({ source, rate }) => {
      const context = new OfflineAudioContext(2, rate + 128, rate);
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const node = new AudioWorkletNode(context, 'dsk-program-peak', {
        channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
        processorOptions: { ceiling: 10 ** (-1.5 / 20) }
      });
      const src = context.createBufferSource();
      src.buffer = context.createBuffer(2, rate, rate);
      const left = src.buffer.getChannelData(0);
      const right = src.buffer.getChannelData(1);
      for (let i = 0; i < rate; i++) {
        left[i] = i === 1024 ? 8 : 0.125;
        right[i] = -left[i] / 4;
      }
      src.connect(node).connect(context.destination);
      src.start();
      const rendered = await context.startRendering();
      const l = rendered.getChannelData(0);
      const r = rendered.getChannelData(1);
      return { delay: l.findIndex(v => v !== 0), quiet: l[256], peak: l[1024 + 128],
        linked: l.every((v, i) => r[i] === -v / 4), recovered: l.at(-1) };
    }, { source, rate });
    assert.equal(stats.delay, 128);
    assert.equal(stats.quiet, 0.125);
    assert.equal(stats.linked, true);
    assert.ok(Math.abs(stats.peak - 10 ** (-1.5 / 20)) < 1e-6);
    assert.ok(Math.abs(stats.recovered - 0.125) < 0.0001);
  }
});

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
  await page.getByRole('article').first().getByText('DÉCONNECTER', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.captures.filter(s => s.active).length), 3);
  // Losing only the new microphone must leave the video and CH 2 intact.
  await button('Fermer le mixeur').click();
  await page.evaluate(() => {
    const [mic] = window.captures.at(-1).getAudioTracks();
    mic.stop();
    mic.dispatchEvent(new Event('ended'));
  });
  await page.getByText(/Micro CAM 1 interrompu/).waitFor();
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
  await page.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
  await button('DÉCONNECTER').click(); // keep this a two-input control
  await button('PAUSE').click();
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
  const { page, button } = await startMixer(t, () => {
    // Independently distinguish engines that convert YUV to RGBA (16 bytes)
    // from those that ignore the format option and keep I420 (6 bytes).
    const frame = new VideoFrame(new Uint8Array(6), { format: 'I420', timestamp: 0, codedWidth: 2, codedHeight: 2 });
    const rgbaBytes = frame.allocationSize({ format: 'RGBA' });
    frame.close();
    const copy = VideoFrame.prototype.copyTo;
    const close = VideoFrame.prototype.close;
    const m = window.metrics;
    Object.assign(m, { rgbaBytes, copied: 0, closed: 0, pixels: new Set() });
    VideoFrame.prototype.copyTo = function (buffer, options) {
      m.copied++;
      m.pixels.add(buffer);
      return copy.call(this, buffer, options);
    };
    VideoFrame.prototype.close = function () { m.closed++; return close.call(this); };
    window.pgm = document.getElementById('program-canvas');
  });
  const covered = await page.evaluate(() => window.metrics.draws);
  await button('Fermer le mixeur').click();
  await page.waitForFunction(n => window.metrics.draws > n + 8, covered);
  await button('FREEZE').click();
  await page.waitForFunction(() => window.metrics.closed === window.metrics.copied);
  const [rgbaBytes, copies] = await page.evaluate(() => [window.metrics.rgbaBytes, window.metrics.copied]);
  if (rgbaBytes === 16) assert.ok(copies > 8, 'reusable conversion stays active');
  else {
    assert.equal(rgbaBytes, 6);
    assert.equal(copies, 1, 'native drawing after one unsupported copy');
  }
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

test('a WebView ignoring the RGBA option cannot send a plausible but corrupt plane to PGM', async t => {
  const { page, button } = await openApp(t, observeMixer);
  await page.evaluate(() => {
    const m = window.metrics;
    Object.assign(m, { attempts: 0, nativeDraws: 0, badDraws: 0 });
    VideoFrame.prototype.copyTo = async function (buffer) {
      m.attempts++;
      buffer.fill(255); // layout alone says nothing about the image
      return [{ stride: this.visibleRect.width * 4, offset: 0 }];
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (this.canvas.id === 'program-canvas') {
        if (source === document.getElementById('local-camera')) m.nativeDraws++;
        else m.badDraws++;
      }
      return draw.call(this, source, ...args);
    };
  });
  await button('Activer').click();
  await page.waitForFunction(() => window.metrics.draws >= 8);
  const counts = await page.evaluate(() => [window.metrics.attempts, window.metrics.nativeDraws, window.metrics.badDraws]);
  assert.equal(counts[0], 1);
  assert.ok(counts[1] >= 8);
  assert.equal(counts[2], 0);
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
    window.raw = [];
    window.native = [];
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      this.addEventListener('dataavailable', event => window.raw.push(event.data));
      return start.apply(this, args);
    };
    const methods = ['getRuntimeDiagnostics', 'beginVideoRecording', 'appendVideoRecordingChunk', 'finishVideoRecording'];
    window.Capacitor = {
      PluginHeaders: [{ name: 'DskStreaming', methods: methods.map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_, name, options) => {
        if (name === 'getRuntimeDiagnostics') return {};
        if (name === 'beginVideoRecording') {
          window.begins++;
          return new Promise(resolve => { window.begin = () => resolve({ started: true, filename: options.filename }); });
        }
        if (name === 'appendVideoRecordingChunk') {
          const data = atob(options.base64);
          window.native.push(Uint8Array.from(data, c => c.charCodeAt(0)));
          window.bytes += data.length;
        }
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
  const saved = await page.evaluate(async () => {
    const log = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
    const { opusClock } = log.find(e => e.message === 'Finalisation REC Android terminée').details;
    const raw = new Uint8Array(await new Blob(window.raw).arrayBuffer());
    const native = new Uint8Array(await new Blob(window.native).arrayBuffer());
    return { opusClock, bytes: native.length, rawBytes: raw.length, identical: raw.every((b, i) => b === native[i]) };
  });
  assert.equal(saved.bytes, saved.rawBytes, 'pending tail flushed before native finish');
  assert.ok(saved.opusClock.packets > 0 && !saved.opusClock.bypass);
  if (!saved.opusClock.adjusted) assert.ok(saved.identical);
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
  assert.deepEqual(await page.evaluate(() => [window.captures.map(s => s.getTracks().map(t => t.kind)),
    window.captures.every(s => s.active), window.captures[0] === document.getElementById('local-camera').srcObject]),
    [[['video'], ['audio']], true, true]);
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
    const session = report.entries.find(e => e.category === 'session').details;
    assert.equal(report.buildRun, session.buildRun);
    assert.equal(report.buildCommit, process.env.GITHUB_SHA || null);
    assert.equal(report.buildCommit, session.buildCommit);
    if (report.buildCommit) await page.getByText(`COMMIT · ${report.buildCommit.slice(0, 12)}`, { exact: true }).waitFor();
    assert.equal(report.androidProcess.historyAvailable, scenario !== 'unavailable');
    assert.match(report.nativeAndroidLog, /\[INFO\]/);
    assert.equal(report.entries.some(e => e.level === 'fatal' || e.details?.nativeLog), false);
  });
}
