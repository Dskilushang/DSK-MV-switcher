// AudioWorklet: a single gain for L/R, no make-up gain. Hold one render
// quantum so an attack can finish *before* the first offending sample.
class ProgramPeakLimiter extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.ceiling = processorOptions.ceiling;
    this.gain = 1;
    this.previousLimit = 1;
    this.nextReport = 0;
    this.left = new Float32Array(128);
    this.right = new Float32Array(128);
  }

  process(inputs, outputs) {
    const left = inputs[0][0];
    const right = inputs[0][1] || left;
    const outL = outputs[0][0];
    const outR = outputs[0][1];
    const frames = outL.length;
    if (frames !== this.left.length) {
      this.left = new Float32Array(frames);
      this.right = new Float32Array(frames);
    }

    let peak = 0;
    if (left) {
      for (let i = 0; i < frames; i++) {
        peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
      }
    }
    const limit = peak > this.ceiling ? this.ceiling / peak : 1;
    // Both endpoints of the ramp must be safe for the delayed block.
    const target = Math.min(this.previousLimit, limit);
    const gain = this.gain;
    const end = target <= gain ? target : target + (gain - target) * Math.exp(-frames / (0.1 * sampleRate));
    const step = (end - gain) / frames;
    for (let i = 0; i < frames; i++) {
      const scale = gain + step * (i + 1);
      outL[i] = this.left[i] * scale;
      outR[i] = this.right[i] * scale;
      this.left[i] = left ? left[i] : 0;
      this.right[i] = right ? right[i] : 0;
    }
    this.gain = end;
    this.previousLimit = limit;
    if (limit < 1 && currentFrame >= this.nextReport) {
      this.port.postMessage({ peak, limit, frames });
      this.nextReport = currentFrame + 5 * sampleRate;
    }
    return true;
  }
}

registerProcessor('dsk-program-peak', ProgramPeakLimiter);
