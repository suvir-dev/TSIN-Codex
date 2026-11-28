const CHUNK_SIZE = 1024;

class ChirpPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pending = new Float32Array(CHUNK_SIZE);
    this.offset = 0;
  }

  process(inputs, outputs) {
    const channels = inputs[0];
    const output = outputs[0];
    if (output) {
      for (const channel of output) channel.fill(0);
    }
    if (!channels || channels.length === 0) return true;

    const frameCount = channels[0].length;
    for (let frame = 0; frame < frameCount; frame += 1) {
      let sample = 0;
      for (const channel of channels) sample += channel[frame] / channels.length;
      this.pending[this.offset] = sample;
      this.offset += 1;
      if (this.offset === CHUNK_SIZE) {
        const chunk = this.pending;
        this.port.postMessage(chunk, [chunk.buffer]);
        this.pending = new Float32Array(CHUNK_SIZE);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("chirp-pcm-capture", ChirpPcmCaptureProcessor);
