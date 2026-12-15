// Independent recheck. Operate the installed UI, never replace Web Audio,
// getUserMedia, MediaRecorder or MediaStore. Only the disposable AVD has Pulse.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Passive DevTools events, including connections subsequently removed. Check
// the union for cycles, but check the live graph for the two distinct outputs.
async function graphProbe(p, graph) {
  const session = await p.context().newCDPSession(p);
  const { nodes, edges } = graph;
  const current = new Set();
  session.on('WebAudio.audioNodeCreated', ({ node }) => { nodes[node.nodeId] = node.nodeType; });
  session.on('WebAudio.nodesConnected', ({ sourceId, destinationId }) => {
    const edge = [sourceId, destinationId];
    edges.push(edge);
    current.add(edge);
  });
  session.on('WebAudio.nodesDisconnected', ({ sourceId, destinationId }) => {
    for (const e of current) if (e[0] === sourceId && (!destinationId || e[1] === destinationId)) current.delete(e);
  });
  await session.send('WebAudio.enable');
  return () => {
    const visited = new Set();
    function visit(id, path = new Set()) {
      assert.ok(!path.has(id), 'Cycle dans le graphe Web Audio');
      if (visited.has(id)) return;
      visited.add(id);
      for (const [a, b] of edges) if (a === id) visit(b, new Set(path).add(a));
    }
    for (const id in nodes) visit(id);
    const from = id => [...current].filter(([a]) => a === id).map(([, b]) => b);
    const ids = type => Object.keys(nodes).filter(k => nodes[k] === type);
    const incoming = type => [...current].filter(([, b]) => nodes[b] === type).map(([a]) => a);
    const local = incoming('AudioDestination'), pgm = incoming('MediaStreamAudioDestination');
    assert.equal(local.length, 1);
    assert.equal(pgm.length, 1);
    assert.equal(nodes[local[0]], 'Gain');
    assert.equal(nodes[pgm[0]], 'Analyser');
    assert.ok(from(pgm[0]).includes(local[0]));
    assert.equal(ids('MediaStreamAudioSource').length, 1);
    assert.equal(ids('MediaElementAudioSource').length, 1);
    for (const source of [...ids('MediaStreamAudioSource'), ...ids('MediaElementAudioSource')]) {
      const queue = [source];
      for (let i = 0; i < queue.length; i++) queue.push(...from(queue[i]));
      assert.ok(queue.includes(pgm[0]) && queue.includes(local[0]));
    }
    graph.active = [...current];
    return { nodes: Object.keys(nodes).length, connections: edges.length, acyclic: true,
      microphone: 1, media: 1, output: local.length, pgm: pgm.length, separateMonitorGain: true };
  };
}

const pulse = (...args) => execFileSync('pactl', args, { encoding: 'utf8', timeout: 5000 });
const list = kind => JSON.parse(pulse('--format=json', 'list', kind));
function routes(mic) {
  const sinks = list('sinks'), sources = list('sources');
  const id = name => sinks.find(s => s.name === name).index;
  const source = sources.find(s => s.name === 'voix.monitor').index;
  const qemu = s => s.properties['application.process.binary']?.startsWith('qemu-system');
  const describe = s => ({ id: s.index, sink: s.sink, source: s.source, muted: s.mute, corked: s.corked,
    app: s.properties['application.process.binary'], volume: Object.values(s.volume).map(v => v.value_percent) });
  const writers = list('sink-inputs'), readers = list('source-outputs');
  const loop = list('modules').filter(m => m.name === 'module-loopback');
  assert.notEqual(id('voix'), id('regie'));
  assert.equal(loop.length, 0);
  const playback = writers.filter(qemu), input = readers.filter(qemu);
  assert.ok(playback.length && playback.every(s => Number(s.sink) === id('regie') && !s.mute && !s.corked));
  if (mic) assert.ok(input.length && input.every(s => Number(s.source) === source && !s.mute && !s.corked));
  return { referenceSink: id('voix'), measuredSink: id('regie'), micSource: source, loopbacks: loop.length,
    writers: writers.map(describe), readers: readers.map(describe) };
}

export async function continuity({ p, out, android, results, adb, notice, button, press, monitor, load, camera, captureOutput }) {
  const file = leaf => resolve(out, leaf);
  const graph = { nodes: {}, edges: [] };
  const windows = results.windows = {};
  const diagnostics = () => p.evaluate(() => JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1')));
  const rec = recording => button(recording ? 'REC ●' : 'REC OFF');
  const readSystem = () => p.evaluate(async () => {
    const r = await window.Capacitor.nativePromise('DskStreaming', 'getRuntimeDiagnostics', {});
    return { sdk: r.sdkInt, pid: r.pid, ...r.audio };
  });
  const mark = () => p.evaluate(() => {
    const video = document.querySelector('#local-camera');
    const player = document.querySelector('#media-player');
    const log = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
    return { utc: new Date().toISOString(), monotonicMs: performance.now(), lastId: log.at(-1).id,
      camera: video?.srcObject?.getVideoTracks()[0]?.readyState, cameraTime: video?.currentTime,
      mediaTime: player?.currentTime, mediaPaused: player?.paused };
  });
  async function sample(key, strips, recording, listening = true) {
    // Independent acquisitions strictly inside each state, never a tail of REC.
    await rec(recording).waitFor();
    await delay(300);
    const mic = strips.includes(1);
    const system = android && await readSystem();
    const route = android && routes(mic);
    const start = await mark();
    const begin = new Date().toISOString();
    const stops = [];
    if (android) {
      stops.push(captureOutput(key));
      if (mic) stops.push(captureOutput(key + '-feed', 'voix.monitor', 1));
    }
    try {
      await Promise.all([delay(key.startsWith('mix-') ? 4400 : 5700), p.waitForFunction(({ lastId, recording, listening }) => {
        const events = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
        return events.some(e => e.id > lastId && e.category === 'audio-meter' && e.details.recording === recording
          && e.details.output?.enabled === listening);
      }, { lastId: start.lastId, recording, listening }, { polling: 300, timeout: 14000 })]);
    } finally {
      await Promise.all(stops.map(stop => stop()));
    }
    const stop = new Date().toISOString();
    const end = await mark();
    await rec(recording).waitFor();
    const events = (await diagnostics()).filter(e => start.lastId < e.id && e.id <= end.lastId);
    const meters = events.filter(e => e.category === 'audio-meter');
    windows[key] = { start, end, begin, stop, system, route, listening, recording, strips, meterIds: meters.map(e => e.id) };
    assert.ok(meters.length && !events.some(e => ['recording', 'audio-monitor', 'audio-route'].includes(e.category)));
    if (mic) {
      assert.equal(start.camera, 'live');
      assert.equal(end.camera, 'live');
      assert.ok(end.cameraTime > start.cameraTime);
    }
    if (strips.includes(2)) assert.ok(!start.mediaPaused && !end.mediaPaused && end.mediaTime > start.mediaTime + 1);
    if (android) assert.ok(system.recordPermission && !system.micMuted && !system.music.muted && system.sdk === 34);
    for (const { details: m } of meters) {
      assert.equal(m.contextState, 'running');
      assert.equal(m.recording, recording);
      assert.equal(m.masterGain, 1);
      assert.deepEqual(m.channels.map(c => c.id), strips);
      assert.ok(m.channels.every(c => c.gain === 1 && c.pan === 0 && !c.muted));
      assert.equal(m.output.enabled, listening);
      assert.ok(Math.abs(m.output.gain - (listening ? 0.18 : 0)) < 0.0001);
      assert.equal(m.output.limiter, 'worklet');
      assert.equal(m.output.destinationChannels, 2);
      assert.deepEqual(m.output.pgmTrack, { readyState: 'live', enabled: true, muted: false });
    }
    const m = meters.at(-1).details;
    notice('Fenêtre ' + key, { recording, listening, start: start.utc, end: end.utc, strips, cam: end.camera,
      meter: meters.at(-1).id, master: m.master, output: [m.output.left, m.output.right], volume: system?.music });
  }

  async function toggle(on) {
    await press('AUDIO');
    await press(monitor(!on));
    await button(monitor(on)).waitFor();
    await press('Régie vidéo');
  }

  async function take(name, strips, on = true) {
    await press('AUDIO');
    await button(monitor(on)).waitFor();
    await press('Régie vidéo');
    await sample(name + '-before', strips, false, on);
    await press('REC OFF');
    await rec(true).waitFor();
    await sample(name + '-during', strips, true, on);
    if (name === 'mix') {
      await toggle(false); // same take, never stop the camera, mic or player
      await sample('mix-during-off', strips, true, false);
      await toggle(true);
      await sample('mix-during-resumed', strips, true);
    }
    const receiving = !android && p.waitForEvent('download');
    await press('REC ●');
    await rec(false).waitFor();
    if (receiving) await (await receiving).saveAs(file(name + '.webm'));
    const events = await diagnostics();
    const last = s => events.filter(e => e.message === s).at(-1);
    const requested = last('Démarrage REC demandé');
    const started = last('MediaRecorder démarré');
    const saved = last(android ? 'Finalisation REC Android terminée' : 'Enregistrement REC terminé');
    assert.ok(requested.id > windows[name + '-before'].end.lastId && started.id > requested.id && saved.id > started.id);
    assert.equal(requested.details.connectedAudioInputs, strips.length);
    assert.equal(requested.details.selectedAudioTrackCount, 1);
    assert.equal(started.details.audioTrackCount, 1);
    assert.equal(saved.details.audioTrackCount, 1);
    results.recordings[name] = { requested, started, saved };
    // Only sample 'after' once MediaStore has actually closed the file.
    await sample(name + '-after', strips, false, on);
    assert.ok(windows[name + '-after'].start.lastId >= saved.id);
    const { filename, bytes, blobSize } = saved.details;
    if (android) {
      assert.ok(saved.details.saved && /^DSK-MV_[\w.-]+\.webm$/.test(filename));
      adb('pull', '/sdcard/Movies/DSK-MV/' + filename, file(name + '.webm'));
    }
    assert.equal(statSync(file(name + '.webm')).size, bytes ?? blobSize);
    notice('MediaStore ' + name, { started: started.timestamp, closed: saved.timestamp, bytes: bytes ?? blobSize });
  }

  async function remove() {
    await press('MEDIA');
    await press('RETIRER');
    await p.waitForFunction(() => !document.querySelector('#media-player').hasAttribute('src'));
  }

  async function calibrate() {
    await load('audio', true);
    await press('Régie vidéo');
    async function point(label) {
      await sample('tone-' + label, [2], false);
      if (!android) return;
      // Volume in effect on the guest, not the desired ADB setting. Capture
      // audio services only, on this disposable emulator with no personal data.
      const lines = adb('shell', 'dumpsys', 'media.audio_flinger').split('\n');
      const filtered = lines.filter((s, i) => /volume|gain|dB|output device/i.test(s)
        || lines.slice(Math.max(0, i - 8), i).some(x => /tracks of which|[vV]ol.*dB/.test(x)));
      writeFileSync(file('flinger-' + label + '.txt'), filtered.join('\n') + '\n');
      return windows['tone-' + label].system.music.value;
    }
    const level = await point('base');
    if (android) {
      assert.ok(level > 1);
      adb('shell', 'input', 'keyevent', 'KEYCODE_VOLUME_DOWN');
      await delay(1100);
      const lower = await point('low');
      // Restore only the single step just taken; never exceed the starting level.
      if (lower === level - 1) adb('shell', 'input', 'keyevent', 'KEYCODE_VOLUME_UP');
      await delay(1100);
      const restored = await point('back');
      results.volumeSteps = [level, lower, restored];
      assert.equal(restored, level);
    }
    await remove();
  }

  let finish;
  try {
    try {
      finish = await graphProbe(p, graph);
    } catch (error) {
      // An unsupported CDP domain must never be reported as a graph pass.
      graph.unsupported = error.message;
    }
    await load('audio');
    await take('media', [2]);
    await remove();
    await calibrate();
    await camera();
    await take('cam1', [1]);
    if (android) {
      // Negative control: remove only the prerecorded stimulus at the host.
      // CH1, the Android microphone and the monitor remain enabled throughout.
      const r = routes(true);
      const feeds = r.writers.filter(w => Number(w.sink) === r.referenceSink);
      assert.equal(feeds.length, 1);
      const id = String(feeds[0].id);
      pulse('set-sink-input-mute', id, '1');
      try {
        await delay(700);
        await sample('cam1-no-stimulus', [1], false);
      } finally {
        pulse('set-sink-input-mute', id, '0');
      }
    }
    await load('audio');
    await take('mix', [1, 2]);
    await toggle(false);
    await press('MEDIA');
    await press('STOP');
    await press('LECTURE');
    await take('off', [1, 2], false); // no need to align clocks: OFF for the entire file
    await toggle(true);
    await sample('mix-final', [1, 2], false);
    if (finish) {
      results.graph = finish();
      notice('Graphe Web Audio', results.graph);
    }
    const journal = await diagnostics();
    assert.equal(journal.filter(e => e.message === 'Capture microphone obtenue').length, 1);
    assert.ok(!journal.some(e => /^(audio|camera|media|recording)/.test(e.category) &&
      (e.level === 'error' || e.level === 'fatal' || e.message.includes('désactivée manuellement'))));
    assert.deepEqual(results.errors, []);
  } finally {
    writeFileSync(file('web-audio.json'), JSON.stringify(graph, null, 2) + '\n');
    const log = (await diagnostics()).filter(e => /^(audio|recording|camera|media|session|lifecycle)/.test(e.category));
    writeFileSync(file('events.jsonl'), log.map(e => JSON.stringify(e)).join('\n') + '\n');
  }
}
