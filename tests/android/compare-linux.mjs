// Local comparison ONLY. These PIDs and PSS values belong to Chromium/Linux,
// never to Android. Use the same UI steps as the opt-in emulator campaign.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { configure, finish, scenarios, verify, verifyTouch } from './scenarios.mjs';

const [, , file, ...ids] = process.argv;
if (process.platform !== 'linux' || !file || ids.some(id => !scenarios.some(s => s.id === id))) {
  throw new Error('Linux: node tests/android/compare-linux.mjs /path/to/portrait.webm [scenario ...]');
}
const clip = readFileSync(file);
const fallback = process.env.DSK_TEST_NO_VIDEO_FRAME === '1';

// Include the GPU, zygotes and utility processes in totals. Never pick a
// renderer from an unrelated browser, or silently aggregate two renderers.
function memory(root) {
  const pids = new Set([root]);
  const processes = [];
  for (const pid of pids) {
    const read = path => readFileSync(`/proc/${pid}/${path}`, 'utf8');
    const type = read('cmdline').match(/--type=([^\0 ]+)/)?.[1] ?? 'browser';
    const pssKb = Number(read('smaps_rollup').match(/^Pss:\s+(\d+)/m)?.[1]);
    assert.ok(pssKb > 0);
    processes.push({ type, pid, pssKb });
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      try {
        for (const child of read(`task/${tid}/children`).match(/\d+/g) ?? []) pids.add(Number(child));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error; // thread exited
      }
    }
  }
  const renderers = processes.filter(p => p.type === 'renderer');
  assert.equal(renderers.length, 1);
  return { browser: processes[0], renderer: renderers[0], totalPssKb: processes.reduce((n, p) => n + p.pssKb, 0) };
}

for (const scenario of scenarios.filter(s => !ids.length || ids.includes(s.id))) {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    args: ['--use-fake-device-for-media-stream=fps=30', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required']
  });
  try {
    const page = await browser.newPage({ viewport: { width: 719, height: 327 }, hasTouch: true, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('crash', () => errors.push('renderer crash'));
    await page.route('**/*', route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== 'dsk.invalid') return route.abort();
      const path = pathname === '/' ? '/index.html' : pathname;
      return route.fulfill({ path: fileURLToPath(new URL(`../../dist${path}`, import.meta.url)) });
    });
    if (fallback) await page.addInitScript(() => Object.defineProperty(window, 'VideoFrame', { value: undefined }));
    await page.goto('https://dsk.invalid/');
    const { swipe, stripScroll } = await configure(page, scenario, clip);
    await delay(2000);
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const pid = processInfo.find(p => p.type === 'browser').id;
    const rows = [];
    const start = performance.now();
    for (let t = 0; t <= 65; t += 5) {
      await delay(Math.max(0, start + t * 1000 - performance.now()));
      const gain = swipe && t % 10 === 0 ? await swipe(t % 20 === 0) : undefined;
      const row = { id: scenario.id, fallback, t, at: new Date().toISOString(), gain, ...memory(pid) };
      console.log(JSON.stringify(row));
      rows.push(row);
      assert.equal(row.renderer.pid, rows[0].renderer.pid);
    }
    const state = await finish(page, scenario);
    console.log(JSON.stringify({ id: scenario.id, fallback, stripScroll, state, errors }));
    verify(scenario, state, errors);
    verifyTouch(scenario, state, rows.map(r => r.gain).filter(Boolean), stripScroll);
  } finally {
    await browser.close();
  }
}
