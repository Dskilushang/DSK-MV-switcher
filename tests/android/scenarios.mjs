import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// 7M is the missing control between 7 (no MEDIA) and 8 (MEDIA and REC).
export const scenarios = [
  { id: '1' },
  { id: '2', camera: true },
  { id: '3', media: true },
  { id: '4', audio: true },
  { id: '5', camera: true, media: true },
  { id: '6', camera: true, audio: true, master: true },
  { id: '7', camera: true, audio: true, master: true, monitor: true },
  { id: '7M', camera: true, media: true, audio: true, master: true, monitor: true },
  { id: '8', camera: true, media: true, audio: true, master: true, monitor: true, rec: true }
];

const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const press = (page, name) => button(page, name).evaluate(b => b.click());
const slider = page => page.getByLabel('Fader vertical PGM master');

async function swipe(cdp, x, y, dx, dy) {
  for (let i = 0; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: x + dx * i / 12, y: y + dy * i / 12 }]
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

export async function configure(page, scenario, clip) {
  page.setDefaultTimeout(20000);
  await page.locator('#program-canvas').waitFor();
  if (scenario.camera) {
    await press(page, 'Activer');
    await page.waitForFunction(() => document.querySelector('#local-camera')?.readyState >= 2);
  }
  if (scenario.media) {
    await press(page, 'MEDIA');
    await page.locator('input[accept="video/*"]').setInputFiles({ name: 'portrait.webm', mimeType: 'video/webm', buffer: clip });
    await press(page, 'BOUCLE OFF');
    await press(page, 'LECTURE');
    await press(page, 'ENVOYER MEDIA VERS PVW');
    await page.waitForFunction(() => document.querySelector('#media-player').currentTime > 0);
  }
  if (!scenario.audio) return;
  await press(page, 'AUDIO');
  await press(page, 'ACTIVER LE MOTEUR');
  await page.getByText(/Moteur actif/).waitFor();
  for (const id of [1, 2]) {
    const input = page.getByLabel(`Entrée audio du canal ${id}`);
    const count = await input.locator('option').count() - 1;
    assert.ok(count > 0, 'no audio input');
    await input.selectOption({ index: Math.min(count, id) });
    await page.getByRole('article').nth(id - 1).getByText('CONNECTER', { exact: true }).evaluate(b => b.click());
    await page.getByText(`CH ${id} connecté`, { exact: true }).waitFor();
  }
  if (scenario.monitor) {
    await press(page, 'ÉCOUTE LOCALE · OFF');
    await button(page, 'ÉCOUTE LOCALE · ON').waitFor();
  }
  await press(page, 'Fermer le mixeur');
  if (scenario.rec) {
    await press(page, 'REC OFF');
    await button(page, 'REC ●').waitFor();
  }
  await press(page, 'AUDIO');
  assert.equal(await page.getByRole('article').count(), 8);
  assert.equal(await page.locator('[aria-label^="Niveau PGM"]').count(), 2);
  if (!scenario.master) return;
  const cdp = await page.context().newCDPSession(page);
  const strip = await page.getByRole('article').nth(3).locator('strong').boundingBox();
  await swipe(cdp, strip.x + 10, strip.y + 5, -strip.x + 20, 0);
  await delay(600);
  const fader = slider(page);
  await fader.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  const { x, y, width, height } = await fader.boundingBox();
  return async up => {
    await swipe(cdp, x + width / 2, y + height / 2, 0, height * (up ? -0.23 : 0.23));
    return Number(await fader.inputValue());
  };
}

export async function finish(page, scenario) {
  const mode = await page.locator('#program-canvas').getAttribute('data-mode');
  assert.equal(mode, scenario.rec ? 'recording' : scenario.audio ? 'covered' : 'monitor');
  if (scenario.audio) {
    assert.equal(await page.getByRole('article').getByText('DÉCONNECTER', { exact: true }).count(), 2);
    await button(page, `ÉCOUTE LOCALE · ${scenario.monitor ? 'ON' : 'OFF'}`).waitFor();
    await press(page, 'Fermer le mixeur');
  }
  if (scenario.rec) {
    await press(page, 'REC ●');
    await button(page, 'REC OFF').waitFor();
  }
  return page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('dsk-mv-diagnostics-v1'));
    const recent = all.slice(all.findLastIndex(e => e.category === 'session'));
    const byCategory = name => recent.filter(e => e.category === name);
    const cam = document.querySelector('#local-camera');
    const media = document.querySelector('#media-player');
    const rec = byCategory('recording').at(-1)?.details;
    const meter = byCategory('audio-meter').at(-1)?.details;
    return {
      build: recent[0].details.buildRun, visible: document.visibilityState,
      cam: cam && [cam.videoWidth, cam.videoHeight, cam.currentTime],
      media: media.hasAttribute('src') && [media.videoWidth, media.videoHeight, media.muted, media.paused, media.loop],
      audio: meter && [meter.contextState, meter.connectedCount, meter.sampleRate],
      frame: byCategory('video').map(e => e.message),
      marks: byCategory('audio-master-gesture').length,
      scroll: byCategory('audio-mixer-scroll').length,
      rec: rec && [rec.audioTrackCount, rec.bytes ?? rec.blobSize, rec.mimeType],
      errors: recent.filter(e => ['fatal','error'].includes(e.level)).map(e => e.message)
    };
  });
}
