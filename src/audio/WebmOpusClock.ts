// Some Android WebViews deliver several 60 ms Opus packets with the same (or
// nearly the same) timestamp. They are NOT duplicate samples. Only separate
// such bursts; do not run a free-running clock over pauses or long recordings.
const PACKET_MS = 60;
const BURST_MS = 10;
const MAX_BURST = 16;
const MAX_TAIL = 512 * 1024;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;

type Element = { id: number; body: number; end: number };
type Packet = { offset: number; time: number; lower: number; upper: number };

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
  readonly stats = { packets: 0, rawDuplicatePts: 0, maxBurst: 0, adjusted: 0, maxShiftMs: 0, bypass: false };
  private tail = new Uint8Array(0);
  private cursor = 0;
  private header = 0;
  private opus = 0;
  private video = 0;
  private cluster = -1;
  private previous = -1;
  private previousAudio = -1;
  private floor = 0;
  private burst: Packet[] = [];

  private settle(bytes: Uint8Array, upper: number) {
    const group = this.burst;
    const n = group.length;
    if (!n) return;
    const last = group[n - 1];
    last.upper = Math.max(last.time, Math.min(last.upper, upper));
    let end = last.time;
    if (n > 1) {
      // Splitting consecutive pairs can leave their two middle timestamps
      // equal. Fit the whole burst inside the original video interleaving.
      // Every i..j needs (j-i) intervals inside [lower_i, upper_j].
      let step = PACKET_MS;
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 1; j < n; j++) {
          step = Math.min(step, Math.floor((group[j].upper - group[i].lower) / (j - i)));
        }
      }
      // No legal room: preserve timestamps rather than moving video or data.
      if (step > 0) {
        for (let i = n - 2; i >= 0; i--) {
          group[i].upper = Math.min(group[i].upper, group[i + 1].upper - step);
        }
        const start = Math.round((group[0].time + last.time - (n - 1) * step) / 2);
        end = -step;
        for (let i = 0; i < n; i++) {
          const p = group[i];
          end = Math.min(p.upper, Math.max(p.lower, end + step, start + i * step));
          this.move(bytes, p, end - p.time);
        }
      }
    }
    this.floor = Math.max(this.floor, end + 1);
    group.length = 0;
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
    requireFormat(block !== undefined && block.end <= item.end && (simple || block.id === 0xa1));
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
    if (this.burst.length && time - this.burst[0].time > BURST_MS) {
      this.settle(bytes, time - 1);
    }
    if (track === this.opus) {
      requireFormat(this.burst.length < MAX_BURST);
      this.stats.packets++;
      if (this.previousAudio === this.cluster + time) this.stats.rawDuplicatePts++;
      this.previousAudio = this.cluster + time;
      this.burst.push({
        offset: pos + 1, time,
        lower: Math.max(time - PACKET_MS / 2, Math.min(this.floor, time)),
        upper: Math.min(time + PACKET_MS / 2, 32767)
      });
      this.stats.maxBurst = Math.max(this.stats.maxBurst, this.burst.length);
    } else {
      const beforeVideo = this.burst[this.burst.length - 1];
      if (beforeVideo) {
        beforeVideo.upper = Math.min(beforeVideo.upper, Math.max(beforeVideo.time, time - 1));
      }
      this.floor = time + 1;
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
      this.floor = 0;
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
      const cut = this.burst[0]?.offset ?? this.cursor;
      requireFormat(bytes.length - cut <= MAX_TAIL);
      this.tail = bytes.slice(cut);
      this.cursor -= cut;
      for (const packet of this.burst) packet.offset -= cut;
      return bytes.subarray(0, cut);
    } catch {
      // Unsupported stream: keep all pending bytes, then pass through unchanged.
      this.stats.bypass = true;
      this.burst.length = 0;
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
