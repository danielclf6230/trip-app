/* global sampleRate */

class MandarinCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(Math.round(sampleRate / 10));
    this.offset = 0;
    this.port.onmessage = () => {
      this.sendSamples();
      this.port.postMessage("flushed");
    };
  }

  sendSamples() {
    if (!this.offset) return;
    const samples = this.samples.slice(0, this.offset);
    this.offset = 0;
    this.port.postMessage(samples, [samples.buffer]);
  }

  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.samples[this.offset++] = sample;
      if (this.offset === this.samples.length) this.sendSamples();
    }
    return true;
  }
}

registerProcessor("mandarin-capture", MandarinCapture);
