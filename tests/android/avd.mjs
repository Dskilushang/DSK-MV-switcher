// Disposable Android emulator only. Drive the existing debug APK's WebView;
// there is no mock of Capacitor, getUserMedia, the Web Audio graph or REC.
import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { _android } from 'playwright-core';
import { app, hostPid, observe, shell } from './observe.mjs';
import { configure, finish, scenarios } from './scenarios.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
assert.equal(shell('getprop ro.kernel.qemu'), '1');
const out = `${process.env.RUNNER_TEMP}/p0`;
const clip = readFileSync(`${process.env.RUNNER_TEMP}/portrait.webm`);
const log = entry => appendFileSync(`${out}/matrix.ndjson`, JSON.stringify(entry) + '\n');
const devices = await _android.devices({ omitDriverInstall: true });
const device = devices.find(d => d.serial() === process.env.ANDROID_SERIAL);
assert.ok(device);

async function run(scenario) {
  const { id } = scenario;
  console.log(`Configuring scenario ${id}`);
  // Explicit cold starts are OUTSIDE the measurements. No retry after a loss.
  log({ id, coldStart: new Date().toISOString() });
  shell(`am start -W -S -n ${app}/.MainActivity`);
  const pid = hostPid();
  assert.ok(pid);
  const view = await device.webView({ socketName: `webview_devtools_remote_${pid}` }, { timeout: 30_000 });
  const page = await view.page();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('crash', () => errors.push('renderer crash'));
  const swipe = await configure(page, scenario, clip).catch(async error => {
    // Only on the disposable AVD; don't publish the mixed diagnostic journal.
    const alert = await page.locator('[role=alert]').allTextContents().catch(() => []);
    throw new Error(`${id} setup: ${error.message} ${alert.join(' ')}`);
  });
  await delay(2000);
  const rows = [];
  const gains = [];
  await observe(id, 65, row => {
    log(row);
    assert.equal(row.host?.pid, pid, 'host lost or replaced');
    assert.notEqual(row.resumed, false, 'DSK no longer resumed');
    assert.equal(row.renderers.length, 1, 'expected one DSK-bound renderer');
    if (rows.length) assert.equal(row.renderers[0].pid, rows[0].renderers[0].pid, 'renderer replaced');
    for (const p of [row.host, ...row.renderers]) {
      if (!(p.pssKb > 0 && p.rssKb > 0)) {
        const dump = shell(`dumpsys meminfo --local -s ${p.pid}`);
        throw new Error(`Missing sample: ${JSON.stringify(row)}; Android: ${dump.slice(0, 1400)}`);
      }
    }
    rows.push(row);
  }, async t => {
    if (swipe && t % 10 === 0) gains.push(await swipe(gains.length % 2 === 0));
  });
  const state = await finish(page, scenario);
  const series = fn => [fn(rows[0]), Math.max(...rows.map(fn)), fn(rows.at(-1))];
  const summary = {
    id, from: rows[0].deviceTime, to: rows.at(-1).deviceTime,
    host: pid, renderer: rows[0].renderers[0].pid,
    hostPss: series(r => r.host.pssKb), rendererPss: series(r => r.renderers[0].pssKb),
    hostRss: series(r => r.host.rssKb), rendererRss: series(r => r.renderers[0].rssKb),
    available: series(r => r.memAvailableKb), gains, state, errors
  };
  log(summary);
  console.log(`::notice title=P0 ${id} (KiB, first/max/last)::${JSON.stringify(summary)}`);
  assert.equal(state.build, process.env.GITHUB_RUN_ID);
  assert.equal(state.visible, 'visible');
  assert.deepEqual([...errors, ...state.errors], []);
  if (scenario.camera) assert.ok(state.cam?.[2] > 0);
  if (scenario.media) assert.deepEqual(state.media, [576, 1024, true, false, true]);
  if (scenario.audio) assert.deepEqual(state.audio?.slice(0, 2), ['running', 2]);
  if (scenario.master) {
    assert.ok(state.scroll > 0 && state.marks === 14);
    assert.ok(new Set(gains).size > 1, 'Master did not move');
  }
  if (scenario.rec) assert.ok(state.rec?.[0] === 1 && state.rec[1] > 0, 'REC not saved');
}

try {
  for (const scenario of scenarios) await run(scenario);
} catch (error) {
  // Include enough emulator-only context to diagnose incomplete trials.
  const detail = shell('dumpsys activity services').split('\n')
    .filter(line => /sandboxed_process|SandboxedProcessService|com\.dskmv\.app/.test(line)).slice(0, 12);
  const failure = { error: error.message, detail };
  log(failure);
  console.log(`::error title=Android P0::${JSON.stringify(failure).slice(0, 3000)}`);
  throw error;
} finally {
  await Promise.all(devices.map(d => d.close()));
}
