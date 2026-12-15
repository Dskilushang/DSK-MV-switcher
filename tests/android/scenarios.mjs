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

// Before Chromium standardized CSS zoom, getBoundingClientRect could report
// unscaled coordinates. Check the actual hit target, not just the DOM bounds.
async function touchPoint(locator) {
  return locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    for (const scale of [1, Number(getComputedStyle(element.closest('section')).zoom)]) {
      const x = (rect.x + rect.width / 2) * scale;
      const y = (rect.y + rect.height / 2) * scale;
      if (element.contains(document.elementFromPoint(x, y))) {
        return { x, y, width: rect.width * scale, height: rect.height * scale, axis: getComputedStyle(element).writingMode };
      }
    }
    throw new Error('Touch target is not under the configured coordinates');
  });
}

async function swipe(cdp, x, y, dx, dy, stepMs = 0) {
  for (let i = 0; i <= 12; i++) {
    if (i && stepMs) await delay(stepMs);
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
    // The historical process matrix isolates a muted video decoder. MEDIA
    // now auto-routes; explicitly undo that patch for this control only.
    await page.getByText('CH 8 CONNECTÉ', { exact: true }).waitFor();
    await press(page, 'DÉCONNECTER');
    await press(page, 'ENVOYER MEDIA VERS PVW');
    await page.waitForFunction(() => document.querySelector('#media-player').currentTime > 0);
  }
  if (!scenario.audio) return {};
  await press(page, 'AUDIO');
  if (scenario.camera) {
    await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  } else {
    await press(page, 'ACTIVER LE MOTEUR');
    await page.getByText(/Moteur actif/).waitFor();
    await page.getByLabel('Entrée audio du canal 1').selectOption('default');
    await page.getByRole('article').first().getByText('CONNECTER', { exact: true }).evaluate(b => b.click());
    await page.getByText('CH 1 connecté', { exact: true }).waitFor();
  }
  // The AVD has one virtual microphone. Its speakerphone alias isn't a
  // second source. The Linux comparison has an independent fake input.
  if (!scenario.singleMic) {
    await page.getByLabel('Entrée audio du canal 2').selectOption({ label: 'Fake Audio Input 1' });
    await page.getByRole('article').nth(1).getByText('CONNECTER', { exact: true }).evaluate(b => b.click());
    await page.getByText('CH 2 connecté', { exact: true }).waitFor();
  }
  if (scenario.monitor) {
    await press(page, 'ÉCOUTE LOCALE · OFF');
    await page.getByText(/Écoute locale bloquée/).waitFor();
    await press(page, 'Masquer le message');
    await button(page, 'ÉCOUTE LOCALE · OFF').waitFor();
  }
  await press(page, 'Fermer le mixeur');
  if (scenario.rec) {
    await press(page, 'REC OFF');
    await button(page, 'REC ●').waitFor();
  }
  await press(page, 'AUDIO');
  assert.equal(await page.getByRole('article').count(), 8);
  assert.equal(await page.locator('[aria-label^="Niveau PGM"]').count(), 2);
  if (!scenario.master) return {};
  const cdp = await page.context().newCDPSession(page);
  const strip = page.getByRole('article').nth(3).locator('strong');
  // AUDIO stays mounted when hidden. Establish a known scroll origin after
  // reopening it and let the compositor see a drag over several frames.
  await strip.evaluate(el => el.closest('.overflow-auto').scrollTo(0, 0));
  await delay(400);
  const from = await touchPoint(strip);
  const scroll = () => strip.evaluate(el => el.closest('.overflow-auto').scrollLeft);
  const before = await scroll();
  await swipe(cdp, from.x, from.y, 30 - from.x, 0, 20);
  await delay(800);
  const stripScroll = { before, after: await scroll() };
  const fader = slider(page);
  await fader.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  const { x, y, width, height, axis } = await touchPoint(fader);
  const adjust = async up => {
    await swipe(cdp, x, y, 0, height * (up ? -0.23 : 0.23));
    const vertical = Number(await fader.inputValue());
    if (axis !== 'horizontal-tb') return { vertical };
    // Older engines can ignore writing-mode on a range. Keep the Y result
    // and exercise real gain changes with a separate X-axis control.
    await swipe(cdp, x, y, width * (up ? -0.9 : 0.9), 0);
    return { vertical, horizontal: Number(await fader.inputValue()) };
  };
  return { swipe: adjust, stripScroll };
}

export async function finish(page, scenario) {
  const mode = await page.locator('#program-canvas').getAttribute('data-mode');
  assert.equal(mode, scenario.rec ? 'recording' : scenario.audio ? 'covered' : 'monitor');
  if (scenario.audio) {
    assert.equal(await page.getByRole('article').getByText('DÉCONNECTER', { exact: true }).count(), scenario.singleMic ? 1 : 2);
    await button(page, 'ÉCOUTE LOCALE · OFF').waitFor();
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
    const gestures = byCategory('audio-master-gesture');
    return {
      viewport: [innerWidth, innerHeight, devicePixelRatio],
      build: recent[0].details.buildRun, visible: document.visibilityState,
      cam: cam && [cam.videoWidth, cam.videoHeight, cam.currentTime],
      camFps: cam?.srcObject?.getVideoTracks()[0]?.getSettings().frameRate,
      media: media.hasAttribute('src') && [media.videoWidth, media.videoHeight, media.muted, media.paused, media.loop],
      audio: meter && [meter.contextState, meter.connectedCount, meter.sampleRate],
      lastMaster: meter?.master,
      frame: byCategory('video').map(e => [e.details?.source, e.message, e.details?.reason]),
      marks: gestures.length, cancelled: gestures.filter(e => e.level === 'warning').length,
      scroll: byCategory('audio-mixer-scroll').length,
      rec: rec && [rec.audioTrackCount, rec.bytes ?? rec.blobSize, rec.mimeType],
      errors: recent.filter(e => ['fatal','error'].includes(e.level)).map(e => e.message)
    };
  });
}

export function verify(scenario, state, errors) {
  assert.equal(state.visible, 'visible');
  assert.deepEqual([...errors, ...state.errors], []);
  if (scenario.camera) assert.ok(state.cam?.[2] > 0);
  if (scenario.media) assert.deepEqual(state.media, [576, 1024, true, false, true]);
  if (scenario.audio) assert.deepEqual(state.audio?.slice(0, 2), ['running', scenario.singleMic ? 1 : 2]);
  if (scenario.rec) assert.ok(state.rec?.[0] === 1 && state.rec[1] > 0, 'REC not saved');
}

export function verifyTouch(scenario, state, gains, stripScroll) {
  if (!scenario.master) return;
  assert.equal(state.cancelled, 0, 'Master gesture cancelled');
  const controls = gains.filter(g => g.horizontal !== undefined);
  assert.equal(state.marks, 2 * (gains.length + controls.length));
  if (controls.length) {
    console.warn(`::warning title=P0 ${scenario.id}::Horizontal range on this WebView. Y and X gains are reported separately; vertical behavior not validated.`);
    assert.ok(new Set(controls.map(g => g.horizontal)).size > 1, 'Master X did not move');
  } else {
    assert.ok(new Set(gains.map(g => g.vertical)).size > 1, 'Master Y did not move');
  }
  assert.ok(stripScroll.after > stripScroll.before, 'touch did not scroll the strips');
}
