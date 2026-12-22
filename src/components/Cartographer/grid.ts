/** Grid points along each side of the map. Heights are floats in [0, 1]. */
export const N = 1024;

/** Height span of the grid in metres. */
export const METRES = 5000;

export interface Rect {
  x0: number;
  y0: number;
  /** Exclusive. */
  x1: number;
  /** Exclusive. */
  y1: number;
}

export const FULL: Rect = { x0: 0, y0: 0, x1: N, y1: N };

export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return a ?? b;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** Ground distance between neighbouring points. Corners sit on the map edge. */
export const cellMetres = (mapKm: number) => (mapKm * 1000) / (N - 1);

/** Steepest stable step between neighbours, in height units. */
export const talusFor = (degrees: number, mapKm: number, cells = N) =>
  (Math.tan((degrees * Math.PI) / 180) * mapKm * 1000) / (cells - 1) / METRES;

export interface Sample {
  h: number;
  /** Gradient in height units per cell. */
  gx: number;
  gy: number;
}

/**
 * Catmull-Rom sample at grid coordinates. It passes through every grid point,
 * so readouts, exports and the shader (which uses the same weights) all agree
 * with the stored heights.
 */
export function sampleGrid(
  h: Float32Array,
  x: number,
  y: number,
  w = N,
): Sample {
  const cx = Math.min(w - 1, Math.max(0, x));
  const cy = Math.min(w - 1, Math.max(0, y));
  const ix = Math.min(w - 2, Math.floor(cx));
  const iy = Math.min(w - 2, Math.floor(cy));
  catmull(cx - ix, WX, DX);
  catmull(cy - iy, WY, DY);
  let sum = 0;
  let gx = 0;
  let gy = 0;
  for (let j = 0; j < 4; j++) {
    const row = Math.min(w - 1, Math.max(0, iy + j - 1)) * w;
    let line = 0;
    let slope = 0;
    for (let i = 0; i < 4; i++) {
      const v = h[row + Math.min(w - 1, Math.max(0, ix + i - 1))];
      line += v * WX[i];
      slope += v * DX[i];
    }
    sum += line * WY[j];
    gx += slope * WY[j];
    gy += line * DY[j];
  }
  return { h: sum, gx, gy };
}

const WX = new Float64Array(4);
const WY = new Float64Array(4);
const DX = new Float64Array(4);
const DY = new Float64Array(4);

/** Catmull-Rom weights and their derivatives at fraction `f`. */
function catmull(f: number, w: Float64Array, d: Float64Array) {
  const f2 = f * f;
  const f3 = f2 * f;
  w[0] = (-f3 + 2 * f2 - f) / 2;
  w[1] = (3 * f3 - 5 * f2 + 2) / 2;
  w[2] = (-3 * f3 + 4 * f2 + f) / 2;
  w[3] = (f3 - f2) / 2;
  d[0] = (-3 * f2 + 4 * f - 1) / 2;
  d[1] = (9 * f2 - 10 * f) / 2;
  d[2] = (-9 * f2 + 8 * f + 1) / 2;
  d[3] = (3 * f2 - 2 * f) / 2;
}

/** Resample a square grid to `size` x `size`, corner to corner. */
export function resample(h: Float32Array, size: number, w = N): Float32Array {
  const out = new Float32Array(size * size);
  if (size === w) {
    out.set(h);
    return out;
  }
  const step = (w - 1) / (size - 1);
  // Separable, so do the rows first and then the columns.
  const rows = new Float32Array(size * w);
  const at = (i: number) => Math.min(w - 1, Math.max(0, i));
  for (let x = 0; x < size; x++) {
    const px = x * step;
    const ix = Math.min(w - 2, Math.floor(px));
    catmull(px - ix, WX, DX);
    const a = at(ix - 1);
    const c = ix + 1;
    const d = at(ix + 2);
    for (let y = 0; y < w; y++) {
      const r = y * w;
      rows[y * size + x] =
        h[r + a] * WX[0] +
        h[r + ix] * WX[1] +
        h[r + c] * WX[2] +
        h[r + d] * WX[3];
    }
  }
  for (let y = 0; y < size; y++) {
    const py = y * step;
    const iy = Math.min(w - 2, Math.floor(py));
    catmull(py - iy, WY, DY);
    const a = at(iy - 1) * size;
    const b = iy * size;
    const c = (iy + 1) * size;
    const d = at(iy + 2) * size;
    for (let x = 0; x < size; x++) {
      const v =
        rows[a + x] * WY[0] +
        rows[b + x] * WY[1] +
        rows[c + x] * WY[2] +
        rows[d + x] * WY[3];
      out[y * size + x] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
  }
  return out;
}
