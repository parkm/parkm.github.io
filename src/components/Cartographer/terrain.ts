import { createNoise, fbm, ridged, smoothstep } from "./noise";

/** Simulation grid size. Heights are floats in [0, 1]. */
export const N = 512;

/** Height span of the grid in metres, used for readouts and contour labels. */
export const METRES = 5000;

export interface Terrain {
  h: Float32Array;
  /**
   * Fixed ridged-noise field with mean 1. Raise and lower brushes multiply by
   * it, so repeated strokes keep building the same ridges and gullies.
   */
  detail: Float32Array;
}

export interface Rect {
  x0: number;
  y0: number;
  /** Exclusive. */
  x1: number;
  /** Exclusive. */
  y1: number;
}

export type BrushTool = "raise" | "lower" | "flatten" | "smooth";
export type StampKind = "peak" | "volcano" | "crater" | "mesa" | "basin";
export type Preset = "island" | "archipelago" | "coast" | "highlands" | "blank";

export function createTerrain(seed: number): Terrain {
  return { h: new Float32Array(N * N), detail: buildDetail(seed) };
}

export function buildDetail(seed: number): Float32Array {
  const main = createNoise(seed + 7);
  const warp = createNoise(seed + 13);
  const out = new Float32Array(N * N);
  let sum = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x / N) * 7;
      const v = (y / N) * 7;
      const wx = fbm(warp, u * 0.6 + 3.1, v * 0.6 + 8.4, 3) * 0.7;
      const wy = fbm(warp, u * 0.6 + 11.9, v * 0.6 + 2.2, 3) * 0.7;
      const d = ridged(main, u + wx, v + wy, 5);
      out[y * N + x] = d;
      sum += d;
    }
  }
  const scale = (N * N) / sum;
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}

export function brushRect(cx: number, cy: number, radius: number): Rect | null {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(N, Math.ceil(cx + radius) + 1);
  const y1 = Math.min(N, Math.ceil(cy + radius) + 1);
  if (x0 >= x1 || y0 >= y1) return null;
  return { x0, y0, x1, y1 };
}

/** Soft brush falloff: 1 at the centre, 0 at the edge. `r2` is squared. */
export function falloff(r2: number) {
  if (r2 >= 1) return 0;
  const t = 1 - r2;
  return t * t;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

let smoothScratch = new Float32Array(0);

/**
 * Apply one brush dab centred on (cx, cy) in cell units.
 * `amount` is the height change at the brush centre for raise and lower, and
 * the blend fraction for flatten and smooth.
 */
export function dab(
  t: Terrain,
  tool: BrushTool,
  cx: number,
  cy: number,
  radius: number,
  amount: number,
  roughness: number,
  target: number,
): Rect | null {
  const rect = brushRect(cx, cy, radius);
  if (!rect) return null;
  const { h, detail } = t;
  const { x0, y0, x1, y1 } = rect;
  const inv = 1 / (radius * radius);

  if (tool === "smooth") {
    // Blur from a copy so the result doesn't depend on scan order.
    const w = x1 - x0;
    const rows = y1 - y0;
    if (smoothScratch.length < w * rows) {
      smoothScratch = new Float32Array(w * rows);
    }
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        smoothScratch[(y - y0) * w + (x - x0)] = h[y * N + x];
      }
    }
    const at = (x: number, y: number) => {
      const xx = x < x0 ? x0 : x >= x1 ? x1 - 1 : x;
      const yy = y < y0 ? y0 : y >= y1 ? y1 - 1 : y;
      return smoothScratch[(yy - y0) * w + (xx - x0)];
    };
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const f = falloff((dx * dx + dy * dy) * inv);
        if (f === 0) continue;
        const avg =
          (at(x - 1, y) +
            at(x + 1, y) +
            at(x, y - 1) +
            at(x, y + 1) +
            (at(x - 1, y - 1) +
              at(x + 1, y - 1) +
              at(x - 1, y + 1) +
              at(x + 1, y + 1)) *
              0.7) /
          6.8;
        const i = y * N + x;
        h[i] += (avg - h[i]) * Math.min(1, amount * f);
      }
    }
    return rect;
  }

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const f = falloff((dx * dx + dy * dy) * inv);
      if (f === 0) continue;
      const i = y * N + x;
      if (tool === "flatten") {
        h[i] += (target - h[i]) * Math.min(1, amount * f);
      } else {
        const shaped = 1 + (detail[i] - 1) * roughness;
        const delta = amount * f * shaped;
        h[i] = clamp01(tool === "raise" ? h[i] + delta : h[i] - delta);
      }
    }
  }
  return rect;
}

/** Drop a landform centred on (cx, cy). Height scales with the radius. */
export function stamp(
  t: Terrain,
  kind: StampKind,
  cx: number,
  cy: number,
  radius: number,
  strength: number,
): Rect | null {
  const rect = brushRect(cx, cy, radius);
  if (!rect) return null;
  const { h, detail } = t;
  const { x0, y0, x1, y1 } = rect;
  const noise = createNoise(Math.round(cx * 131 + cy * 977));
  const size = (radius / N) * (0.4 + strength * 1.2);
  const ci =
    Math.min(N - 1, Math.max(0, Math.round(cy))) * N +
    Math.min(N - 1, Math.max(0, Math.round(cx)));
  const centre = h[ci];

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const dx = (x - cx) / radius;
      const dy = (y - cy) / radius;
      // Warp the radius so outlines aren't perfect circles.
      const wobble = fbm(noise, dx * 2.2 + 40, dy * 2.2 + 40, 3);
      const r = Math.hypot(dx, dy) * (1 + wobble * 0.22);
      if (r >= 1.25) continue;
      const i = y * N + x;
      const edge = 1 - smoothstep(0.85, 1, Math.hypot(dx, dy));
      let v = h[i];

      if (kind === "peak") {
        const p = Math.max(0, Math.exp(-r * r * 4.5) - 0.011);
        v += size * 2.4 * p * (0.45 + 0.55 * detail[i]) * edge;
      } else if (kind === "volcano") {
        const cone = (q: number) =>
          Math.max(0, (Math.exp(-3.4 * q) - 0.0334) / 0.9666);
        const rc = 0.13;
        let p = cone(Math.max(r, rc));
        if (r < rc) p -= cone(rc) * 0.3 * (1 - (r / rc) * (r / rc));
        v += size * 2.6 * p * (0.9 + 0.1 * detail[i]) * edge;
      } else if (kind === "crater") {
        const q = r / 0.78;
        const bowl = q < 1 ? -(1 - q * q) : 0;
        const rim = 0.42 * Math.exp(-(((r - 0.84) / 0.14) ** 2));
        v += size * 0.9 * (bowl + rim) * edge;
      } else if (kind === "mesa") {
        const top = centre + size * 0.9 + (detail[i] - 1) * 0.004;
        const m = 1 - smoothstep(0.7, 0.86, r);
        v += (Math.max(v, top) - v) * m;
      } else {
        const q = Math.min(1, r);
        const p = (1 - q * q) * (1 - q * q);
        v -= size * 0.9 * p;
      }
      h[i] = clamp01(v);
    }
  }
  return rect;
}

/** Fill the grid with a starting landscape. Erosion is run separately. */
export function generate(
  t: Terrain,
  preset: Preset,
  seed: number,
  sea: number,
) {
  const { h } = t;
  if (preset === "blank") {
    h.fill(Math.max(0, sea - 0.08));
    return;
  }
  const n1 = createNoise(seed);
  const n2 = createNoise(seed + 101);
  const n3 = createNoise(seed + 202);
  const freq = preset === "archipelago" ? 3.4 : 2.4;

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Domain warping bends the noise so coasts and ranges meander.
      const wx = fbm(n2, u * 2.2 + 5.2, v * 2.2 + 1.3, 3);
      const wy = fbm(n2, u * 2.2 + 9.7, v * 2.2 + 4.1, 3);
      const uu = u + wx * 0.12;
      const vv = v + wy * 0.12;
      const cont = fbm(n1, uu * freq, vv * freq, 5);
      const d = Math.hypot(uu - 0.5, vv - 0.5) * 2;

      // Signed "landness": above zero is land, below is sea floor.
      let land: number;
      if (preset === "island") {
        land = 0.5 - d * d * 1.1 + cont * 0.5;
      } else if (preset === "archipelago") {
        land = cont * 1.1 - 0.1 - d * d * d * d * 0.5;
      } else if (preset === "coast") {
        land = (uu - 0.4) * 1.5 + cont * 0.6;
      } else {
        land = 0.3 + cont * 0.45;
      }

      let value: number;
      if (land > 0) {
        // Mountains only rise inland, and only where the range mask allows.
        const range = smoothstep(
          -0.2,
          0.3,
          fbm(n3, uu * 1.8 + 3.3, vv * 1.8 + 7.7, 3) +
            (preset === "highlands" ? 0.2 : 0),
        );
        const mu = u + wx * 0.04;
        const mv = v + wy * 0.04;
        const crest = ridged(n1, mu * 5 + 13, mv * 5 + 7, 6);
        const hills = fbm(n3, u * 11 + 1.7, v * 11 + 4.9, 4);
        const inland = smoothstep(0.02, 0.4, land);
        value =
          sea +
          0.004 +
          land * 0.16 +
          inland * range * crest * 0.6 +
          smoothstep(0, 0.12, land) * (hills * 0.5 + 0.5) * 0.05;
      } else {
        value = sea + land * 0.45;
      }
      h[y * N + x] = clamp01(value);
    }
  }
}
