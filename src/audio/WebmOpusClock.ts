// Some Android WebViews deliver two 60 ms Opus packets with the same (or
// nearly the same) timestamp. They are NOT duplicate samples. Only separate
// such pairs; do not run a free-running clock over pauses or long recordings.
const PACKET_MS = 60;
const BURST_MS = 10;
const MAX_TAIL = 512 * 1024;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;

type Element = { id: number; body: number; end: number };
type Packet = { offset: number; time: number; lower: number };

function requireFormat(ok: boolean): asserts ok {
  if (!ok) throw new Error('Unsupported WebM layout');
}

function uint(bytes: Uint8Array, start: number, end: number) {
  let value = 0;
  for (let i = start; i < end; i++) value = value * 256 + bytes[i];
  return value;
}

// Read EBML IDs and sizes at element boundaries, never scan encoded data for
// marker bytes. Only Chrome's live Segment and Cluster have unknown lengths.
function vintWidth(first: number) {
  return 1 + (Math.clz32(first) - 24); // one plus leading zero bits in a byte
}

function element(bytes: Uint8Array, start: number): Element | undefined {
  const size = start + vintWidth(bytes[start]);
  requireFormat(size - start <= 4);
  if (size >= bytes.length) return;
  const id = uint(bytes, start, size);
  const width = vintWidth(bytes[size]);
  const body = size + width;
  if (body > bytes.length) return;
  if (id === SEGMENT || id === CLUSTER) {
    requireFormat(width === 8 && bytes[size] === 1 && bytes.subarray(size + 1, body).every(b => b === 255));
    return { id, body, end: body };
  }
  requireFormat(width <= 4);
  const length = uint(bytes, size, body) - 2 ** (7 * width);
  requireFormat(length >= 0 && length < 2 ** (7 * width) - 1);
  if (body + length > bytes.length) return;
  return { id, body, end: body + length };
}

function children(bytes: Uint8Array, parent: Element, id: number) {
  const found: Element[] = [];
  for (let pos = parent.body; pos < parent.end;) {
    const child = element(bytes, pos);
    requireFormat(!!child && child.end <= parent.end);
    if (child.id === id) found.push(child);
    pos = child.end;
  }
  return found;
}

function field(bytes: Uint8Array, parent: Element, id: number) {
  const values = children(bytes, parent, id);
  requireFormat(values.length === 1);
  return bytes.subarray(values[0].body, values[0].end);
}

const text = new TextDecoder();

/** One instance per native REC. Consumes owned, incremental MediaRecorder bytes. */
export class WebmOpusClock {
  readonly stats = { packets: 0, rawDuplicatePts: 0, adjusted: 0, maxShiftMs: 0, bypass: false };
  private tail = new Uint8Array(0);
  private cursor = 0;
  private header = 0;
  private opus = 0;
  private video = 0;
  private cluster = -1;
  private previous = -1;
  private previousAudio = -1;
  private pair: Packet[] = [];

  private settle(bytes: Uint8Array, upper: number) {
    if (this.pair.length === 2) {
      const [a, b] = this.pair;
      const half = Math.floor((PACKET_MS - (b.time - a.time)) / 2);
      // Keep the original interleaving and cluster. Never move a block across
      // a neighbouring timestamp, even if that leaves less than 60 ms.
      this.move(bytes, a, -Math.max(0, Math.min(half, a.time - a.lower)));
      const later = Math.max(0, Math.min(half, upper - b.time));
      this.move(bytes, b, later);
      this.previous = b.time + later;
    }
    this.pair.length = 0;
  }

  private move(bytes: Uint8Array, packet: Packet, shift: number) {
    if (!shift) return;
    const time = packet.time + shift;
    bytes[packet.offset] = time >> 8;
    bytes[packet.offset + 1] = time & 255;
    this.stats.adjusted++;
    this.stats.maxShiftMs = Math.max(this.stats.maxShiftMs, Math.abs(shift));
  }

  private block(bytes: Uint8Array, item: Element) {
    const simple = item.id === 0xa3;
    const block = simple ? item : element(bytes, item.body);
    requireFormat(!!block && block.end <= item.end && (simple || block.id === 0xa1));
    const pos = block.body;
    requireFormat(block.end >= pos + 5 && this.cluster >= 0);
    const track = bytes[pos] - 0x80;
    const time = uint(bytes, pos + 1, pos + 3);
    requireFormat(time <= 32767 && time >= this.previous && (track === this.video || track === this.opus));
    if (track === this.opus) {
      // Unlaced SimpleBlock, stereo Opus TOC 0xff, three 20 ms frames.
      requireFormat(simple && !(bytes[pos + 3] & 6) && block.end >= pos + 6 &&
        bytes[pos + 4] === 0xff && (bytes[pos + 5] & 63) === 3);
    }
    if (this.pair.length === 2 || (this.pair.length && time - this.pair[0].time > BURST_MS)) {
      this.settle(bytes, time - 1);
    }
    if (track === this.opus) {
      this.stats.packets++;
      if (this.previousAudio === this.cluster + time) this.stats.rawDuplicatePts++;
      this.previousAudio = this.cluster + time;
      this.pair.push({ offset: pos + 1, time, lower: this.previous + 1 });
    }
    this.previous = time;
  }

  private accept(bytes: Uint8Array, item: Element) {
    if (this.header < 4) {
      requireFormat(item.id === [0x1a45dfa3, SEGMENT, 0x1549a966, 0x1654ae6b][this.header++]);
      if (item.id === 0x1a45dfa3) requireFormat(text.decode(field(bytes, item, 0x4282)) === 'webm');
      if (item.id === 0x1549a966) {
        const scale = field(bytes, item, 0x2ad7b1);
        requireFormat(uint(scale, 0, scale.length) === 1_000_000 && text.decode(field(bytes, item, 0x5741)) === 'Chrome');
      }
      if (item.id === 0x1654ae6b) {
        const tracks = children(bytes, item, 0xae);
        requireFormat(tracks.length === 2);
        for (const track of tracks) {
          const number = field(bytes, track, 0xd7);
          requireFormat(number.length === 1 && number[0] > 0 && number[0] < 127);
          const codec = text.decode(field(bytes, track, 0x86));
          if (codec === 'A_OPUS') this.opus = number[0];
          if (codec === 'V_VP8' || codec === 'V_VP9') this.video = number[0];
        }
        requireFormat(!!this.opus && !!this.video && this.opus !== this.video);
      }
    } else if (item.id === CLUSTER) {
      this.settle(bytes, this.previous); // do not extend into the next cluster
      this.cluster = this.previous = -1;
    } else if (item.id === 0xe7) {
      requireFormat(this.cluster < 0 && item.end > item.body && item.end - item.body <= 6);
      this.cluster = uint(bytes, item.body, item.end);
    } else {
      requireFormat(item.id === 0xa3 || item.id === 0xa0);
      this.block(bytes, item);
    }
  }

  push(chunk: Uint8Array): Uint8Array {
    if (this.stats.bypass) return chunk;
    let bytes = chunk;
    if (this.tail.length) {
      bytes = new Uint8Array(this.tail.length + chunk.length);
      bytes.set(this.tail);
      bytes.set(chunk, this.tail.length);
    }
    try {
      while (this.cursor < bytes.length) {
        const next = element(bytes, this.cursor);
        if (!next) break; // a dataavailable event can cut even an EBML header
        this.accept(bytes, next);
        this.cursor = next.end;
      }
      const cut = this.pair[0]?.offset ?? this.cursor;
      requireFormat(bytes.length - cut <= MAX_TAIL);
      this.tail = bytes.slice(cut);
      this.cursor -= cut;
      for (const packet of this.pair) packet.offset -= cut;
      return bytes.subarray(0, cut);
    } catch {
      // Unsupported stream: keep all pending bytes, then pass through unchanged.
      this.stats.bypass = true;
      this.pair.length = 0;
      this.tail = new Uint8Array(0);
      return bytes;
    }
  }

  finish(): Uint8Array {
    if (this.header !== 4 || this.cursor !== this.tail.length) this.stats.bypass = true;
    if (!this.stats.bypass) this.settle(this.tail, 32767);
    const bytes = this.tail;
    this.tail = new Uint8Array(0);
    return bytes;
  }
}
