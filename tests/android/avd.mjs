// Disposable Android emulator only. Drive the existing debug APK's WebView;
// there is no mock of Capacitor, getUserMedia, the Web Audio graph or REC.
import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { _android } from 'playwright-core';
import { app, hostPid, observe, shell } from './observe.mjs';
import { configure, finish, scenarios, verify, verifyTouch } from './scenarios.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
assert.equal(shell('getprop ro.kernel.qemu'), '1');
const out = `${process.env.RUNNER_TEMP}/p0`;
const clip = readFileSync(`${process.env.RUNNER_TEMP}/portrait.webm`);
const log = entry => appendFileSync(`${out}/matrix.ndjson`, JSON.stringify(entry) + '\n');
const devices = await _android.devices({ omitDriverInstall: true });
const device = devices.find(d => d.serial() === process.env.ANDROID_SERIAL);
assert.ok(device);

async function launch(id) {
  console.log(`Configuring scenario ${id}`);
  // Explicit cold starts are OUTSIDE the measurements. No retry after a loss.
  log({ id, coldStart: new Date().toISOString() });
  shell(`am start -W -S -n ${app}/.MainActivity`);
  const pid = hostPid();
  assert.ok(pid);
  const view = await device.webView({ socketName: `webview_devtools_remote_${pid}` }, { timeout: 30_000 });
  return { pid, page: await view.page() };
}

async function run(scenario) {
  const { id } = scenario;
  const { pid, page } = await launch(id);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('crash', () => errors.push('renderer crash'));
  const { swipe, stripScroll } = await configure(page, scenario, clip).catch(async error => {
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
    assert.equal(row.resumed, true, 'cannot confirm resumed DSK Activity');
    assert.ok(row.memAvailableKb > 0, 'missing MemAvailable');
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
    available: series(r => r.memAvailableKb), minAvailable: Math.min(...rows.map(r => r.memAvailableKb)),
    resumedCount: rows.filter(r => r.resumed).length, maxSampleMs: Math.max(...rows.map(r => r.sampleMs)),
    stripScroll, gains, state, errors
  };
  log(summary);
  console.log(`::notice title=P0 ${id} (KiB first/max/last)::${JSON.stringify(summary)}`);
  assert.equal(state.build, process.env.GITHUB_RUN_ID);
  verify(scenario, state, errors);
  // A missed gesture is a failed UI check, not a lost process. Keep measuring
  // the remaining cases and check REC before failing the job for this reason.
  try {
    verifyTouch(scenario, state, gains, stripScroll);
  } catch (error) {
    console.error(`::error title=P0 ${id} touch::${error.message}`);
    appendFileSync(`${out}/touch-errors.txt`, `${id}: ${error.message}\n`);
  }
}

// Separate opt-in negative control, never mixed with spontaneous exits. The
// last action deliberately crashes THIS disposable emulator's WebView renderer.
async function control() {
  const { pid, page } = await launch('control');
  await page.locator('#program-canvas').waitFor();
  let renderer;
  async function check(id, resumed) {
    await delay(2000);
    await observe(id, 0, row => {
      log(row);
      console.log(`::notice title=Control ${id}::${JSON.stringify(row)}`);
      assert.equal(row.host?.pid, pid);
      assert.equal(row.resumed, resumed);
      assert.equal(row.renderers.length, 1);
      renderer ??= row.renderers[0].pid;
      assert.equal(row.renderers[0].pid, renderer);
    });
  }
  const button = name => page.getByRole('button', { name, exact: true }).first();
  await check('initial', true);
  await button('AUDIO').evaluate(b => b.click());
  await button('Fermer le mixeur').evaluate(b => b.click());
  await button('Fermer le mixeur').waitFor({ state: 'hidden' });
  await check('panel-closed', true);
  shell('input keyevent HOME');
  await check('home', false);
  // Bring back only the still-live task after the requested Home action.
  shell(`am start -W -n ${app}/.MainActivity`);
  await check('foreground', true);

  const session = await page.context().newCDPSession(page);
  const planned = { id: 'injected-renderer-crash', pid, renderer, at: shell('date -u +%Y-%m-%dT%H:%M:%S.%3NZ') };
  log(planned);
  console.log(`::notice title=Deliberate control::${JSON.stringify(planned)}`);
  // The DevTools channel itself can close without a command response. Check
  // the Android-side callback instead, without any restart or second attempt.
  await Promise.race([session.send('Page.crash').catch(e => log({ devtools: e.message })), delay(5000)]);
  await delay(5000);
  await observe('after-injection', 0, row => {
    log(row);
    console.log(`::notice title=After injection::${JSON.stringify(row)}`);
  });
  const native = shell(`run-as ${app} cat files/dsk-native-diagnostics.log`);
  const events = native.split('\n').filter(s => s.includes(`pid=${pid} `));
  console.log(`::notice title=Control native::${JSON.stringify(events)}`);
  const trace = readFileSync(`${out}/logcat.txt`, 'utf8').split('\n')
    .filter(s => /proc_died|am_kill|wm_finish_activity|Fatal signal|am_crash|Render process/.test(s) &&
      (s.includes(String(pid)) || s.includes(String(renderer)))).slice(-12);
  console.log(`::notice title=Control Logcat::${JSON.stringify(trace).slice(0, 4000)}`);
  assert.ok(events.some(s => s.includes('WebView.onRenderProcessGone didCrash=true')), 'callback not observed');
}

try {
  if (process.env.P0_MODE === 'renderer-control') {
    await control();
  } else {
    assert.equal(process.env.P0_MODE, 'matrix');
    for (const scenario of scenarios) await run({ ...scenario, singleMic: true });
  }
} catch (error) {
  // Include enough emulator-only context to diagnose incomplete trials.
  const trace = readFileSync(`${out}/logcat.txt`, 'utf8').split('\n')
    .filter(line => /dskmv|sandboxed_process|FATAL EXCEPTION|Fatal signal/.test(line)).slice(-10);
  const failure = { error: error.message, trace };
  log(failure);
  console.log(`::error title=Android P0::${JSON.stringify(failure).slice(0, 3000)}`);
  throw error;
} finally {
  await Promise.all(devices.map(d => d.close()));
}
