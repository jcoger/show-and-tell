// AudioWorklet: takes the microphone's first channel, resamples it to 16 kHz mono float,
// and posts it to the offscreen document in blocks of about 100 ms. The first post also
// carries the context frame of the first sample, so the recorder can stamp the real start.

const OUT_RATE = 16000;
const BLOCK = 1600; // 100 ms at 16 kHz

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / OUT_RATE; // input samples per output sample
    this.pos = 0;                       // fractional read position into the carried input
    this.carry = new Float32Array(0);
    this.out = new Float32Array(BLOCK);
    this.fill = 0;
    this.first = null;
    this.stopped = false;
    this.port.onmessage = (e) => { if (e.data === 'flush') this.flush(true); };
  }

  flush(final) {
    if (this.fill > 0) this.port.postMessage({ samples: this.out.slice(0, this.fill) });
    this.fill = 0;
    if (final) { this.stopped = true; this.port.postMessage({ flushed: true }); }
  }

  process(inputs) {
    if (this.stopped) return false;
    const ch = inputs[0] && inputs[0][0];
    if (!ch || ch.length === 0) return true;
    if (this.first === null) {
      this.first = currentFrame;
      this.port.postMessage({ first: currentFrame, rate: sampleRate });
    }
    if (this.ratio === 1) {
      this.push(ch);
      return true;
    }
    // Linear interpolation with a box average over each output step: enough for speech.
    const buf = new Float32Array(this.carry.length + ch.length);
    buf.set(this.carry);
    buf.set(ch, this.carry.length);
    const outs = [];
    let p = this.pos;
    while (p + this.ratio < buf.length) {
      const a = Math.floor(p), b = Math.min(buf.length - 1, Math.floor(p + this.ratio));
      let sum = 0;
      for (let i = a; i <= b; i++) sum += buf[i];
      outs.push(sum / (b - a + 1));
      p += this.ratio;
    }
    const keep = Math.floor(p);
    this.carry = buf.slice(keep);
    this.pos = p - keep;
    this.push(outs);
    return true;
  }

  push(src) {
    for (let i = 0; i < src.length; i++) {
      this.out[this.fill++] = src[i];
      if (this.fill === BLOCK) this.flush(false);
    }
  }
}

registerProcessor('dyno-review-recorder', Recorder);
