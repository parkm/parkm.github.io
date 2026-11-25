export type Noise2D = (x: number, y: number) => number;

/** Small seeded PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRAD_X = [1, -1, 1, -1, 1, -1, 0, 0];
const GRAD_Y = [1, 1, -1, -1, 0, 0, 1, -1];

/** Seeded 2D gradient (Perlin) noise, roughly in [-1, 1]. */
export function createNoise(seed: number): Noise2D {
  const rand = mulberry32(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = perm[perm[X] + Y] & 7;
    const ab = perm[perm[X] + Y + 1] & 7;
    const ba = perm[perm[X + 1] + Y] & 7;
    const bb = perm[perm[X + 1] + Y + 1] & 7;
    const n00 = GRAD_X[aa] * xf + GRAD_Y[aa] * yf;
    const n10 = GRAD_X[ba] * (xf - 1) + GRAD_Y[ba] * yf;
    const n01 = GRAD_X[ab] * xf + GRAD_Y[ab] * (yf - 1);
    const n11 = GRAD_X[bb] * (xf - 1) + GRAD_Y[bb] * (yf - 1);
    const a = n00 + (n10 - n00) * u;
    const b = n01 + (n11 - n01) * u;
    return a + (b - a) * v;
  };
}

/** Fractal Brownian motion: layered noise, roughly in [-1, 1]. */
export function fbm(noise: Noise2D, x: number, y: number, octaves: number) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += noise(x * f + o * 17.3, y * f + o * 9.1) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return (sum / norm) * 1.6;
}

/**
 * Ridged multifractal in [0, 1]. Each octave is folded into sharp crests and
 * weighted by the octave before it, so detail gathers on ridges and valleys
 * stay smooth. This is what makes noise read as mountains instead of blobs.
 */
export function ridged(noise: Noise2D, x: number, y: number, octaves: number) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  let prev = 1;
  for (let o = 0; o < octaves; o++) {
    const raw = noise(x * f + o * 31.7, y * f + o * 11.3) * 1.5;
    let n = 1 - Math.min(1, Math.abs(raw));
    n *= n;
    sum += n * amp * prev;
    norm += amp;
    prev = n;
    amp *= 0.5;
    f *= 2.1;
  }
  return sum / norm;
}

export function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
