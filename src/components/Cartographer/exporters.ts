import { smoothstep } from "./noise";
import { encodePng, decodePngGrey } from "./png";
import { N } from "./terrain";

/** Vertical exaggeration used for slope rules. Matches the renderer. */
const RELIEF = 80;

/**
 * Resample the grid to `size` x `size` with a bicubic B-spline, the same
 * filter the renderer uses. Corners map to corners, which is what engines
 * expect from power-of-two-plus-one heightmaps.
 */
export function resample(h: Float32Array, size: number): Float32Array {
  const out = new Float32Array(size * size);
  const step = (N - 1) / (size - 1);
  const wx = new Float32Array(4);
  const wy = new Float32Array(4);
  const weights = (f: number, w: Float32Array) => {
    const g = 1 - f;
    w[0] = (g * g * g) / 6;
    w[1] = (3 * f * f * f - 6 * f * f + 4) / 6;
    w[2] = (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6;
    w[3] = (f * f * f) / 6;
  };
  const clampCell = (v: number) => (v < 0 ? 0 : v >= N ? N - 1 : v);
  for (let y = 0; y < size; y++) {
    const py = y * step;
    const iy = Math.floor(py);
    weights(py - iy, wy);
    for (let x = 0; x < size; x++) {
      const px = x * step;
      const ix = Math.floor(px);
      weights(px - ix, wx);
      let sum = 0;
      for (let j = 0; j < 4; j++) {
        const row = clampCell(iy + j - 1) * N;
        for (let i = 0; i < 4; i++) {
          sum += h[row + clampCell(ix + i - 1)] * wx[i] * wy[j];
        }
      }
      out[y * size + x] = sum;
    }
  }
  return out;
}

/** 16-bit greyscale PNG. Black is height 0 and white is height 1. */
export function heightmapPng(h: Float32Array, size: number) {
  const data = resample(h, size);
  const bytes = new Uint8Array(size * size * 2);
  for (let i = 0; i < data.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, data[i])) * 65535);
    bytes[i * 2] = v >> 8;
    bytes[i * 2 + 1] = v & 0xff;
  }
  return encodePng(bytes, size, size, 16, 0);
}

/**
 * Splatmap for terrain texturing: red = rock, green = grass, blue = snow.
 * The channels sum to at most 255 and whatever is left over is sand, which
 * covers beaches and everything under water.
 */
export function splatmapPng(h: Float32Array, size: number, sea: number) {
  const data = resample(h, size);
  const bytes = new Uint8Array(size * size * 3);
  // Convert differences between output pixels back to slope per grid cell.
  const perCell = (size - 1) / (N - 1) / 2;
  for (let y = 0; y < size; y++) {
    const yu = Math.max(0, y - 1) * size;
    const yd = Math.min(size - 1, y + 1) * size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const gx =
        data[y * size + Math.min(size - 1, x + 1)] -
        data[y * size + Math.max(0, x - 1)];
      const gy = data[yd + x] - data[yu + x];
      const slope = Math.hypot(gx, gy) * perCell * RELIEF;
      const e = (data[i] - sea) / Math.max(1 - sea, 1e-4);
      const sand = 1 - smoothstep(0.004, 0.022, e);
      const snow =
        smoothstep(0.6, 0.7, e) *
        (1 - smoothstep(1.2, 2.2, slope)) *
        (1 - sand);
      const rock = smoothstep(0.55, 1.05, slope) * (1 - snow) * (1 - sand);
      const grass = Math.max(0, 1 - sand - snow - rock);
      bytes[i * 3] = Math.round(rock * 255);
      bytes[i * 3 + 1] = Math.round(grass * 255);
      bytes[i * 3 + 2] = Math.round(snow * 255);
    }
  }
  return encodePng(bytes, size, size, 8, 2);
}

/** Read an image file as heights on the simulation grid. */
export async function readHeightmap(file: File): Promise<Float32Array> {
  let width: number;
  let height: number;
  let values: Float32Array;
  let coarse = true;

  const png = await decodePngGrey(new Uint8Array(await file.arrayBuffer()));
  if (png) {
    ({ width, height, values } = png);
    coarse = png.bitDepth < 16;
  } else {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, width, height).data;
    values = new Float32Array(width * height);
    for (let i = 0; i < values.length; i++) {
      values[i] = (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 765;
    }
  }

  // Bilinear resample, stretching the image over the whole grid.
  let out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const sy = (y / (N - 1)) * (height - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < N; x++) {
      const sx = (x / (N - 1)) * (width - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = sx - x0;
      const top =
        values[y0 * width + x0] * (1 - fx) + values[y0 * width + x1] * fx;
      const bottom =
        values[y1 * width + x0] * (1 - fx) + values[y1 * width + x1] * fx;
      out[y * N + x] = top * (1 - fy) + bottom * fy;
    }
  }

  if (coarse) {
    // 8-bit sources have only 256 height levels, which show up as terraces.
    // Two blur passes smooth the steps away.
    let tmp = new Float32Array(N * N);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < N; y++) {
        const yu = Math.max(0, y - 1) * N;
        const yd = Math.min(N - 1, y + 1) * N;
        for (let x = 0; x < N; x++) {
          const xl = Math.max(0, x - 1);
          const xr = Math.min(N - 1, x + 1);
          tmp[y * N + x] =
            (out[y * N + x] * 2 +
              out[y * N + xl] +
              out[y * N + xr] +
              out[yu + x] +
              out[yd + x]) /
            6;
        }
      }
      [out, tmp] = [tmp, out];
    }
  }
  return out;
}

export function rgbaPng(pixels: Uint8Array, size: number) {
  return encodePng(pixels, size, size, 8, 6);
}
