// Disposable Android emulator only. Probe the very first CAM1 activation of a
// freshly installed build and preserve every trace when the app process dies.
// No retry, no permission grant: this reproduces a first launch on a phone.
import { appendFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { _android } from 'playwright-core';
import { app, hostPid, shell } from './observe.mjs';

const phase = process.argv[2] ?? 'A';
const out = `${process.env.RUNNER_TEMP}/cam1`;
const log = entry => appendFileSync(`${out}/probe-${phase}.ndjson`, JSON.stringify(entry) + '\n');

const devices = await _android.devices({ omitDriverInstall: true });
const device = devices.find(d => d.serial() === process.env.ANDROID_SERIAL);
if (!device) throw new Error(`Émulateur ${process.env.ANDROID_SERIAL} introuvable`);

shell(`am force-stop ${app}`);
shell(`am start -W -S -n ${app}/.MainActivity`);
await delay(4000);
const pid = hostPid();
log({ phase, coldStart: new Date().toISOString(), pid });

let page;
try {
  const view = await device.webView({ socketName: `webview_devtools_remote_${pid}` }, { timeout: 30_000 });
  page = await view.page();
} catch (error) {
  log({ phase, error: `webView: ${error.message}` });
  writeFileSync(`${out}/state-${phase}.json`, JSON.stringify({ phase, pid, error: String(error) }, null, 2));
  process.exit(2);
}

const errors = [];
page.on('pageerror', error => errors.push(String(error?.message ?? error)));
page.on('crash', () => errors.push('renderer crash'));
await page.locator('#program-canvas').waitFor({ timeout: 20_000 });
const button = await page.getByRole('button', { name: 'Activer', exact: true }).first().evaluate(b => b.click())
  .then(() => 'Activer').catch(async () => {
    const all = await page.getByRole('button').allTextContents();
    log({ phase, buttons: all });
    return null;
  });
log({ phase, ready: true, clicked: button, title: await page.title() });

// Watch the next 25 s without touching anything else: a process death here is
// the regression itself, not a missing UI check.
let deaths = [];
for (let t = 0; t < 25; t += 1) {
  await delay(1000);
  let web = true;
  try { await page.evaluate(() => document.title); } catch { web = false; }
  let host = null;
  try { host = hostPid(); } catch (error) { deaths.push(`hostPid: ${error.message}`); }
  log({ phase, t, web, host, hostMatches: host === pid, errors: [...errors] });
  if (host === null || (host !== pid && host !== null)) {
    deaths.push(`t=${t} host ${pid} -> ${host}`);
    break;
  }
}
writeFileSync(`${out}/state-${phase}.json`, JSON.stringify(
  { phase, pid, clicked: button, errors, deaths }, null, 2
));
console.log(`::notice title=Sonde CAM1 phase ${phase}::pid=${pid} clic=${button} erreurs=${errors.length} fins=${deaths.length}`);
