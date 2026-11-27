// Captura do microfone: converte para 16 kHz mono PCM16 em blocos de 40 ms
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.buf = new Int16Array(640);
    this.n = 0;
    this.pos = 0;
    this.level = 0;
    this.frames = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let peak = 0;
    // reamostragem por média (antialias simples) de sampleRate → 16 kHz
    while (this.pos < ch.length) {
      const start = Math.floor(this.pos), end = Math.min(ch.length, Math.floor(this.pos + this.ratio));
      let s = 0, c = 0;
      for (let i = start; i < Math.max(end, start + 1); i++) { s += ch[i] || 0; c++; }
      const v = Math.max(-1, Math.min(1, s / c));
      if (Math.abs(v) > peak) peak = Math.abs(v);
      this.buf[this.n++] = v < 0 ? v * 32768 : v * 32767;
      if (this.n === this.buf.length) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(640);
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    this.level = Math.max(peak, this.level * 0.85);
    if (++this.frames % 6 === 0) this.port.postMessage({ level: this.level });
    return true;
  }
}
registerProcessor("mic-processor", MicProcessor);
