/**
 * Iterative radix-2 FFT, in place. ~50 lines beats pulling in a dependency for
 * the one thing we need it for: magnitudes of a windowed block.
 */

const reverseBits = (x: number, bits: number) => {
  let r = 0;
  for (let i = 0; i < bits; i++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  return r;
};

export class FFT {
  readonly n: number;
  private bits: number;
  private cos: Float32Array;
  private sin: Float32Array;
  private rev: Uint32Array;
  private im: Float32Array;
  private window: Float32Array;

  constructor(n: number) {
    if ((n & (n - 1)) !== 0) throw new Error("FFT size must be a power of two");
    this.n = n;
    this.bits = Math.log2(n);
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.rev[i] = reverseBits(i, this.bits);
    this.im = new Float32Array(n);
    // Hann window — without it every block edge reads as a broadband transient.
    this.window = new Float32Array(n);
    for (let i = 0; i < n; i++) this.window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  }

  /**
   * Windowed magnitude spectrum of `input` (length n) into `out` (length n/2).
   * `input` is not modified.
   */
  magnitudes(input: Float32Array, out: Float32Array): void {
    const { n, re } = { n: this.n, re: this.scratch };
    const im = this.im;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      re[i] = input[j] * this.window[j];
      im[i] = 0;
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const c = this.cos[k];
          const s = this.sin[k];
          const tre = re[j + half] * c - im[j + half] * s;
          const tim = re[j + half] * s + im[j + half] * c;
          re[j + half] = re[j] - tre;
          im[j + half] = im[j] - tim;
          re[j] += tre;
          im[j] += tim;
        }
      }
    }
    const scale = 2 / n;
    for (let i = 0; i < n / 2; i++) out[i] = Math.hypot(re[i], im[i]) * scale;
  }

  private scratch = new Float32Array(0);
  init() {
    this.scratch = new Float32Array(this.n);
    return this;
  }
}

export const makeFFT = (n: number) => new FFT(n).init();
