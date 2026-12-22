import { smoothstep } from "./noise";
import { encodePng, decodePngGrey } from "./png";
import { METRES, N, resample } from "./grid";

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

/** Headerless 16-bit little-endian samples, the RAW format Unity imports. */
export function heightmapRaw(h: Float32Array, size: number) {
  const data = resample(h, size);
  const view = new DataView(new ArrayBuffer(size * size * 2));
  for (let i = 0; i < data.length; i++) {
    view.setUint16(i * 2, Math.round(data[i] * 65535), true);
  }
  return new Blob([view.buffer], { type: "application/octet-stream" });
}

/**
 * Splatmap for terrain texturing: red = rock, green = grass, blue = snow.
 * The channels sum to at most 255 and whatever is left over is sand, which
 * covers beaches and everything under water.
 */
export function splatmapPng(
  h: Float32Array,
  size: number,
  sea: number,
  mapKm: number,
) {
  const data = resample(h, size);
  const bytes = new Uint8Array(size * size * 3);
  // Height difference between neighbouring pixels to rise over run.
  const perPixel = (METRES * (size - 1)) / (mapKm * 1000);
  for (let y = 0; y < size; y++) {
    const yu = Math.max(0, y - 1) * size;
    const yd = Math.min(size - 1, y + 1) * size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const xl = Math.max(0, x - 1);
      const xr = Math.min(size - 1, x + 1);
      const gx = (data[y * size + xr] - data[y * size + xl]) / (xr - xl);
      const gy = ((data[yd + x] - data[yu + x]) * size) / (yd - yu);
      const slope = Math.hypot(gx, gy) * perPixel;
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

/**
 * Resample rows of `width` samples to `size` and transpose the result, so two
 * calls resize both axes. Uses a triangle filter that widens when shrinking,
 * which averages source pixels rather than skipping them.
 */
function stretch(
  src: Float32Array,
  width: number,
  height: number,
  size: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(size * height);
  const scale = (width - 1) / (size - 1);
  const reach = Math.max(1, scale);
  for (let x = 0; x < size; x++) {
    const centre = x * scale;
    const from = Math.max(0, Math.ceil(centre - reach));
    const to = Math.min(width - 1, Math.floor(centre + reach));
    const weights: number[] = [];
    let total = 0;
    for (let i = from; i <= to; i++) {
      const weight = Math.max(0, 1 - Math.abs(i - centre) / reach);
      weights.push(weight);
      total += weight;
    }
    for (let y = 0; y < height; y++) {
      let sum = 0;
      for (let i = from; i <= to; i++) {
        sum += src[y * width + i] * weights[i - from];
      }
      out[x * height + y] = sum / total;
    }
  }
  return out;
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

  // Stretch the image over the whole grid, corner to corner.
  const rows = stretch(values, width, height, N);
  let out = stretch(rows, height, N, N);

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
