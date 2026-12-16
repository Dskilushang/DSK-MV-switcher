import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// CI still runs Node 20. Compile the actual, standalone TS module in memory.
const source = readFileSync(new URL('../../src/audio/WebmOpusClock.ts', import.meta.url), 'utf8');
const js = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 });
const { WebmOpusClock } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const hex = s => Buffer.from(s, 'hex');
const join = (...parts) => Buffer.concat(parts);
const tag = (id, body) => {
  assert.ok(body.length < 127);
  return join(hex(id), Buffer.from([128 + body.length]), body);
};
const track = (n, codec) => tag('ae', join(tag('d7', Buffer.of(n)), tag('86', Buffer.from(codec))));
const cluster = time => join(hex('1f43b67501ffffffffffffff'), tag('e7', Buffer.of(time >> 8, time)));
function head(audio = 1, scale = '0f4240') {
  return join(tag('1a45dfa3', tag('4282', Buffer.from('webm'))), hex('1853806701ffffffffffffff'),
    tag('1549a966', join(tag('2ad7b1', hex(scale)), tag('5741', Buffer.from('Chrome')))),
    tag('1654ae6b', join(track(1, audio === 1 ? 'A_OPUS' : 'V_VP9'), track(2, audio === 2 ? 'A_OPUS' : 'V_VP9'))),
    cluster(0));
}
const opus = (time, track = 1, toc = 'ff03', flags = 128) =>
  tag('a3', join(Buffer.of(track + 128, time >> 8, time, flags), hex(toc), hex('1f43b675a38881005880ff83')));
const video = time => tag('a0', tag('a1', join(Buffer.of(130, time >> 8, time, 0), opus(88))));

function run(input, size = input.length) {
  const clock = new WebmOpusClock();
  const parts = [];
  for (let i = 0; i < input.length; i += size) {
    parts.push(clock.push(new Uint8Array(input.subarray(i, i + size))));
  }
  parts.push(clock.finish());
  return { bytes: Buffer.concat(parts), ...clock.stats };
}

test('separates bursts by Opus duration even across arbitrary REC chunk boundaries', () => {
  const recording = (a, b, c, d) => join(head(), opus(0), video(57), opus(a), opus(b), opus(180), video(241), opus(c), opus(d));
  const input = recording(88, 90, 283, 283);
  // The final pair crosses a byte boundary and is pending until finish().
  const expected = recording(59, 119, 253, 313);
  for (let size = 1; size <= input.length; size++) {
    assert.deepEqual(run(input, size), { bytes: expected, packets: 6, rawDuplicatePts: 1, maxBurst: 2,
      adjusted: 4, maxShiftMs: 30, bypass: false });
  }
});

test('respects video on either side and between a pair; never runs a clock over a gap', () => {
  const recording = (a, b) => join(head(), video(84), opus(a), video(88), opus(b), video(96), opus(3000));
  assert.deepEqual(run(recording(88, 88), 7).bytes, recording(85, 95));
  const close = (b, c, d) => join(head(), opus(0), opus(b), opus(c), opus(d), opus(222));
  assert.deepEqual(run(close(0, 20, 20), 4).bytes, close(19, 20, 50));
});

test('a burst of four cannot leave the middle two packets at 726 ms', () => {
  // Regression for Android 14: REC with the orchestra only, run 49448757229.
  const rec = times => join(head(), video(689), ...times.map(t => opus(t)), video(760));
  const burst = rec([726, 726, 726, 726]);
  for (const size of [1, 3, 33, burst.length]) {
    const result = run(burst, size);
    assert.equal(result.maxBurst, 4);
    assert.equal(result.rawDuplicatePts, 3);
    assert.deepEqual(result.bytes, rec([696, 716, 736, 756]));
  }
  const split = (a, b, c) => join(head(), opus(a), video(100), opus(b), opus(c), video(140));
  assert.deepEqual(run(split(100, 100, 100)).bytes, split(70, 100, 130));
  const blocked = join(head(), video(100), opus(100), opus(100), video(100));
  assert.deepEqual(run(blocked).bytes, blocked);
});

test('track number comes from Tracks; do not shift past a cluster boundary or signed timecode range', () => {
  const recording = (a, b, c, d) => join(head(2), opus(a, 2), opus(b, 2), cluster(400), opus(c, 2), opus(d, 2));
  assert.deepEqual(run(recording(322, 322, 32750, 32750), 3).bytes, recording(292, 322, 32720, 32767));
});

test('leaves ordinary packets, pauses, marker-like payloads and video bytes untouched', () => {
  const clean = join(head(), opus(0), video(27), opus(49), opus(120), opus(912), cluster(3330), opus(0));
  assert.deepEqual(run(clean, 1), { bytes: clean, packets: 5, rawDuplicatePts: 0, maxBurst: 1,
    adjusted: 0, maxShiftMs: 0, bypass: false });
});

test('unknown formats, lacing, partial blocks and excessive tails fall back without losing bytes', () => {
  for (const input of [
    join(Buffer.from('not webm'), head(), opus(1), opus(1)),
    join(head(1, '0f4241'), opus(55), opus(55)),
    join(head(), opus(33), opus(33, 1, 'ff02')),
    join(head(), opus(33), opus(33, 1, 'ff03', 130)),
    join(head(), opus(33), opus(33).subarray(0, 8)),
    join(head(), ...Array(17).fill(opus(65))),
    join(head(), opus(33), hex('a32ffffe'), Buffer.alloc(524289))
  ]) {
    const result = run(input, 16000);
    assert.equal(result.bypass, true);
    assert.deepEqual(result.bytes, input);
  }
});
