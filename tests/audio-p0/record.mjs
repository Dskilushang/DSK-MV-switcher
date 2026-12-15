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
const log = (title, entry) => console.log(`::notice title=${title}::${JSON.stringify(entry)}`);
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
  log('Session', results.build);

  async function camera() {
    await press('Régie vidéo');
    await press('Activer');
    await p.waitForFunction(() => document.querySelector('#local-camera')?.currentTime > 0);
    await press('AUDIO');
    await p.getByText('CH 1 connecté', { exact: true }).waitFor();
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
    log('CH1 live · retour bloqué', track);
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
    }
  }

  async function record(name, strips, gain = 1, listening = false) {
    await press('AUDIO');
    await button(monitor(listening)).waitFor();
    await press('Régie vidéo'); // request a fresh diagnostic even when AUDIO is closed
    await delay(300);
    const path = resolve(out, `${name}.webm`);
    const sink = android && spawn('parec', ['--device=regie.monitor', '--rate=48000', '--channels=2',
      '--format=s16le', '--raw', resolve(out, `${name}.raw`)]);
    let tap;
    try {
      await press('REC OFF');
      await button('REC ●').waitFor();
      await delay(1500);
      if (!android) tap = await p.evaluate(() => window.readReturn());
      await delay(1500);
      const download = !android && p.waitForEvent('download');
      await press('REC ●');
      await button('REC OFF').waitFor();
      if (download) await (await download).saveAs(path);
    } finally {
      if (sink) sink.kill('SIGTERM');
    }
    const data = await p.evaluate(native => {
      const entries = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
      const last = msg => entries.filter(e => e.message === msg).at(-1)?.details;
      const start = last('Démarrage REC demandé');
      const saved = last(native ? 'Finalisation REC Android terminée' : 'Enregistrement REC terminé');
      const meters = entries.filter(e => e.category === 'audio-meter' && e.details.recording).at(-1).details;
      return {
        count: start.connectedAudioInputs, audio: start.selectedAudioTrackCount, tracks: saved.audioTrackCount,
        signalAtStart: start.masterSignalAtStart, master: [meters.master.left.rmsDb, meters.master.right.rmsDb],
        gain: meters.masterGain, strips: meters.channels.map(c => [c.id, c.pan, c.input.rmsDb, c.postFader.rmsDb, c.gain]),
        bytes: saved.bytes ?? saved.blobSize, file: saved.filename, saved: saved.saved,
        linkedLimiter: Boolean(last('Limiteur stéréo lié actif'))
      };
    }, android);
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
    results.recordings[name] = { ...data, listening, tap };
    log(`REC ${name}`, results.recordings[name]);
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
  const backing = p.getByRole('article').last().getByRole('slider', { name: 'GAIN' });
  // Leave room for the spoken voice without changing the microphone level.
  await backing.evaluate(knob => {
    for (let i = 0; i < 50; i++) knob.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  assert.equal(await backing.getAttribute('aria-valuenow'), '0.5');
  await record('mix', [1, 8]);
  await press('AUDIO');
  await backing.dispatchEvent('dblclick');
  assert.equal(await backing.getAttribute('aria-valuenow'), '1');
  for (const [id, key] of [[1, 'Home'], [8, 'End']]) {
    await p.getByRole('article').nth(id - 1).getByRole('slider', { name: 'PAN' }).dispatchEvent('keydown', { key });
  }
  await master.fill('0.5');
  await record('stereo', [1, 8], 0.5);
  assert.deepEqual(results.recordings.stereo.strips.map(s => s[1]), [-1, 1]);
  assert.deepEqual(results.errors, []);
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
