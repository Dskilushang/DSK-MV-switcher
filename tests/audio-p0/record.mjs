// Same UI actions on the Vite build and on the installed APK. Neither mode
// replaces getUserMedia, MediaRecorder or the Capacitor persistence methods.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _android, chromium } from 'playwright-core';

const [, , mode, inputs, out] = process.argv;
assert.ok(['browser', 'emulator'].includes(mode) && inputs && out);
const android = mode === 'emulator';
const app = 'com.dskmv.app.audiop0v04';
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 30000 }).trim();
const log = (title, entry) => console.log(`${title} ${JSON.stringify(entry)}`);
const notice = (title, entry) => console.log(`::notice title=${title}::${JSON.stringify(entry)}`);
const results = { mode, microphone: 'virtual', recordings: {}, errors: [] };
mkdirSync(out, { recursive: true });

// Browser only: passively sample the final return gain and check the identity
// of the track entering REC. No extra output and no probes on the Android APK.
function observe() {
  const connect = AudioNode.prototype.connect;
  const nodes = new Map();
  let monitor, program, targets = 0;
  AudioNode.prototype.connect = function (dest, ...args) {
    const result = connect.call(this, dest, ...args);
    if (!nodes.has(this)) nodes.set(this, new Set());
    nodes.get(this).add(dest);
    if (dest instanceof MediaStreamAudioDestinationNode) program = dest.stream.getAudioTracks()[0];
    if (dest instanceof AudioDestinationNode) {
      targets++;
      monitor = this.context.createAnalyser();
      connect.call(this, monitor);
    }
    return result;
  };
  const start = MediaRecorder.prototype.start;
  MediaRecorder.prototype.start = function (...args) {
    window.sameTrack = this.stream.getAudioTracks()[0] === program;
    return start.apply(this, args);
  };
  window.readReturn = () => {
    const seen = new Set();
    // Even the union of all routes ever connected in this session must be acyclic.
    function visit(node, path) {
      if (path.has(node)) throw new Error('Audio cycle');
      if (seen.has(node)) return;
      seen.add(node);
      for (const next of nodes.get(node) ?? []) visit(next, new Set(path).add(node));
    }
    for (const node of nodes.keys()) visit(node, new Set());
    const samples = new Float32Array(monitor.fftSize);
    monitor.getFloatTimeDomainData(samples);
    return { targets, sameTrack: window.sameTrack, peak: Math.max(...samples.map(Math.abs)) };
  };
}

async function scenarios(p) {
  p.setDefaultTimeout(24000);
  p.on('pageerror', error => results.errors.push(error.message));
  p.on('crash', () => results.errors.push('renderer lost'));
  const button = name => p.getByRole('button', { name, exact: true }).first();
  const press = name => button(name).evaluate(node => node.click());
  const monitor = enabled => `ÉCOUTE LOCALE · ${enabled ? 'ON' : 'OFF'}`;
  const master = p.getByLabel('Fader vertical PGM master');
  await p.locator('#program-canvas').waitFor();
  results.build = await p.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
    const { buildRun, buildCommit } = log.filter(e => e.category === 'session').at(-1).details;
    return { buildRun, buildCommit };
  });
  assert.equal(results.build.buildCommit, process.env.GITHUB_SHA || null);
  assert.equal(results.build.buildRun, process.env.GITHUB_RUN_ID || null);
  notice('Session', results.build);

  function virtualMic() {
    // Only on the disposable emulator and while its guest microphone is open.
    // Never move the monitor probe, or feed the app's output into its input.
    const pulse = (...args) => execFileSync('pactl', args, { encoding: 'utf8', timeout: 5000 });
    const list = type => JSON.parse(pulse('--format=json', 'list', type));
    const mic = list('sources').find(s => s.name === 'voix.monitor');
    const sink = list('sinks').find(s => s.name === 'regie');
    const qemu = stream => stream.properties['application.process.binary']?.startsWith('qemu-system');
    const hostMic = adb('emu', 'avd', 'hostmicon');
    for (const stream of list('source-outputs').filter(qemu)) {
      const id = String(stream.index);
      if (Number(stream.source) !== mic.index) pulse('move-source-output', id, mic.name);
      pulse('set-source-output-mute', id, '0');
      pulse('set-source-output-volume', id, '100%');
    }
    const inputs = list('source-outputs').filter(qemu);
    const outputs = list('sink-inputs').filter(qemu);
    const state = {
      hostMic, mic: mic.index, returnSink: sink.index,
      input: inputs.map(s => [s.source, s.mute, s.corked]),
      output: outputs.map(s => [s.sink, s.mute, s.corked])
    };
    notice('Liaisons PulseAudio de l’émulateur', state);
    (results.routes ??= []).push(state);
    assert.ok(inputs.length && inputs.every(s => Number(s.source) === mic.index && !s.mute && !s.corked));
    assert.ok(outputs.length && outputs.every(s => Number(s.sink) === sink.index && !s.mute && !s.corked));
  }

  async function camera() {
    await press('Régie vidéo');
    await press('Activer');
    await p.waitForFunction(() => document.querySelector('#local-camera')?.currentTime > 0);
    await press('AUDIO');
    await p.getByText('CH 1 connecté', { exact: true }).waitFor();
    if (android) virtualMic();
    await button(monitor(false)).waitFor();
    await press(monitor(false));
    await p.getByText(/Écoute locale bloquée/).waitFor();
    await press('Masquer le message');
    await button(monitor(false)).waitFor();
    const track = await p.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
      const t = log.filter(e => e.message === 'Capture microphone obtenue').at(-1).details.tracks[0];
      return { state: t.readyState, enabled: t.enabled, rate: t.settings.sampleRate, channels: t.settings.channelCount };
    });
    assert.ok(track.enabled && track.state === 'live');
    results.camera = track;
    notice('CH1 live · retour bloqué', track);
  }

  async function load(kind) {
    const video = kind === 'video';
    const name = video ? 'friday.mp4' : 'strings.ogg';
    await press('MEDIA');
    await p.locator(`input[accept="${kind}/*"]`).setInputFiles({
      name, mimeType: video ? 'video/mp4' : 'audio/ogg', buffer: readFileSync(resolve(inputs, name))
    });
    await p.waitForFunction(isVideo => {
      const el = document.querySelector('#media-player');
      return el.readyState >= 1 && Boolean(el.videoWidth) === isVideo;
    }, video);
    await press('LECTURE');
    await p.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
    await p.waitForFunction(() => {
      const m = document.querySelector('#media-player');
      return m.currentTime > 0.45 && !m.paused && !m.muted;
    });
    const media = await p.locator('#media-player').evaluate(m => ({
      width: m.videoWidth, height: m.videoHeight, decodedAudioBytes: m.webkitAudioDecodedByteCount
    }));
    results[kind] = media;
    log(`MEDIA ${kind} CH8`, media);
    if (video) {
      await press('ENVOYER MEDIA VERS PVW');
      await press('CUT');
      await p.waitForFunction(() => document.querySelector('.program .monitor-source')?.textContent === 'MEDIA');
    }
  }

  async function record(name, strips, gain = 1, listening = false) {
    await press('AUDIO');
    await button(monitor(listening)).waitFor();
    if (strips.includes(8)) {
      // Compare the same passage at each gain. In particular, the 6 s film
      // must not have ended during the PVW/CUT and workspace changes.
      await press('MEDIA');
      await press('STOP');
      await press('LECTURE');
      await p.waitForFunction(() => {
        const m = document.querySelector('#media-player');
        return m.currentTime > 0.1 && !m.paused && !m.muted;
      });
    }
    await press('Régie vidéo'); // request a fresh diagnostic even when AUDIO is closed
    await delay(300);
    const path = resolve(out, `${name}.webm`);
    const sink = android && spawn('parec', ['--device=regie.monitor', '--rate=48000', '--channels=2',
      '--format=s16le', '--latency-msec=40', '--raw', resolve(out, `${name}.raw`)]);
    const clock = () => p.locator('#media-player').evaluate(m => Number(m.currentTime.toFixed(3)));
    const mediaStart = strips.includes(8) ? await clock() : null;
    let tap, mediaEnd;
    try {
      await press('REC OFF');
      await button('REC ●').waitFor();
      await delay(1500);
      if (!android) tap = await p.evaluate(() => window.readReturn());
      await delay(1500);
      if (strips.includes(8)) mediaEnd = await clock();
      const download = !android && p.waitForEvent('download');
      await press('REC ●');
      await button('REC OFF').waitFor();
      if (download) await (await download).saveAs(path);
    } finally {
      if (sink) sink.kill('SIGTERM');
    }
    const data = await p.evaluate(({ native, film }) => {
      const entries = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
      const last = msg => entries.filter(e => e.message === msg).at(-1)?.details;
      const start = last('Démarrage REC demandé');
      const saved = last(native ? 'Finalisation REC Android terminée' : 'Enregistrement REC terminé');
      const meters = entries.filter(e => e.category === 'audio-meter' && e.details.recording).at(-1).details;
      const render = entries.filter(e => e.category === 'video' && e.details?.source === 'media-player').at(-1);
      return {
        count: start.connectedAudioInputs, audio: start.selectedAudioTrackCount, tracks: saved.audioTrackCount,
        signalAtStart: start.masterSignalAtStart, master: [meters.master.left.rmsDb, meters.master.right.rmsDb],
        gain: meters.masterGain, strips: meters.channels.map(c => [c.id, c.pan, c.input.rmsDb, c.postFader.rmsDb, c.gain]),
        render: film && render ? { path: render.message, ...render.details } : undefined,
        bytes: saved.bytes ?? saved.blobSize, file: saved.filename, saved: saved.saved, opusClock: saved.opusClock,
        linkedLimiter: Boolean(last('Limiteur stéréo lié actif'))
      };
    }, { native: android, film: name === 'video' });
    if (android) {
      assert.ok(data.saved && /^DSK-MV_[\w.-]+\.webm$/.test(data.file));
      adb('pull', `/sdcard/Movies/DSK-MV/${data.file}`, path);
    }
    assert.ok(data.bytes > 0 && data.bytes === statSync(path).size);
    assert.ok(data.audio === 1 && data.tracks === 1 && data.linkedLimiter);
    assert.equal(data.count, strips.length);
    assert.deepEqual(data.strips.map(s => s[0]), strips);
    assert.equal(data.gain, gain);
    if (tap) {
      assert.ok(tap.sameTrack && tap.targets === 1);
      assert.equal(tap.peak > 0.00001, listening);
    }
    results.recordings[name] = { ...data, listening, tap, mediaStart, mediaEnd };
    log(`REC ${name}`, results.recordings[name]);
    if (strips.includes(8)) assert.ok(mediaEnd > mediaStart + 1, `${name}: lecture interrompue`);
  }

  await camera();
  await record('cam1', [1]);
  await press('Désactiver');
  await load('video');
  await record('video', [8]);
  await press('CUT');
  await press('MEDIA');
  await press('RETIRER');
  await p.waitForFunction(() => !document.querySelector('#media-player').hasAttribute('src'));
  await load('audio');
  await record('audio', [8]);
  await press('AUDIO');
  await press(monitor(false));
  await record('monitor-on', [8], 1, true);
  await press('AUDIO');
  await press(monitor(true));
  await record('monitor-off', [8]);
  await press('AUDIO');
  await master.fill('0.5');
  await record('master50', [8], 0.5);
  await press('AUDIO');
  await master.fill('1');
  await press(monitor(false));
  await button(monitor(true)).waitFor();
  await camera(); // must cut the already enabled local return
  // Balance the recordings with the real strip controls. The QEMU input was
  // ~6 dB hotter than the browser for the same reference in run 49445700616.
  const trims = android ? [1, 8] : [8];
  const trim = id => p.getByRole('article').nth(id - 1).getByRole('slider', { name: 'GAIN' });
  for (const id of trims) {
    await trim(id).evaluate(knob => {
      for (let i = 0; i < 50; i++) knob.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(await trim(id).getAttribute('aria-valuenow'), '0.5');
  }
  await record('mix', [1, 8]);
  assert.deepEqual(results.recordings.mix.strips.map(s => s[4]), [android ? 0.5 : 1, 0.5]);
  await press('AUDIO');
  for (const id of trims) {
    await trim(id).dispatchEvent('dblclick');
    assert.equal(await trim(id).getAttribute('aria-valuenow'), '1');
  }
  for (const [id, key] of [[1, 'Home'], [8, 'End']]) {
    await p.getByRole('article').nth(id - 1).getByRole('slider', { name: 'PAN' }).dispatchEvent('keydown', { key });
  }
  await master.fill('0.5');
  await record('stereo', [1, 8], 0.5);
  assert.deepEqual(results.recordings.stereo.strips.map(s => s[1]), [-1, 1]);
  assert.deepEqual(results.errors, []);
  notice('Tranches et Master L/R des prises', Object.fromEntries(Object.entries(results.recordings)
    .map(([key, r]) => [key, { inputs: r.strips, leftRight: r.master, seconds: [r.mediaStart, r.mediaEnd] }])));
}

async function run() {
  if (android) {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
    assert.equal(adb('shell', 'getprop ro.kernel.qemu'), '1');
    const devices = await _android.devices({ omitDriverInstall: true });
    try {
      const device = devices.find(d => d.serial() === process.env.ANDROID_SERIAL);
      adb('shell', 'am', 'start', '-W', '-n', `${app}/.MainActivity`);
      const pid = adb('shell', 'pidof', app);
      const view = await device.webView({ socketName: `webview_devtools_remote_${pid}` }, { timeout: 40000 });
      await scenarios(await view.page());
      assert.equal(adb('shell', 'pidof', app), pid);
    } finally {
      await Promise.all(devices.map(d => d.close()));
    }
  } else {
    const browser = await chromium.launch({
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
      args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        `--use-file-for-fake-audio-capture=${resolve(inputs, 'speech.wav')}`]
    });
    try {
      results.browser = browser.version();
      const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
      const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://dsk.invalid') return route.abort();
        return route.fulfill({ path: dist + (url.pathname === '/' ? 'index.html' : url.pathname.slice(1)) });
      });
      await page.addInitScript(observe);
      await page.goto('https://dsk.invalid/');
      await scenarios(page);
    } finally {
      await browser.close();
    }
  }
}

try {
  await run();
} finally {
  writeFileSync(resolve(out, 'session.json'), JSON.stringify(results, null, 2) + '\n');
}
