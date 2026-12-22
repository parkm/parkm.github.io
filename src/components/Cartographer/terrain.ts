import { METRES, N, type Rect } from "./grid";
import { createNoise, fbm, smoothstep } from "./noise";

export interface Terrain {
  h: Float32Array;
  /** Ridged-noise field with mean 1 that the raise and lower brushes follow. */
  detail: Float32Array;
}

export type BrushTool = "raise" | "lower" | "flatten" | "smooth";
export type StampKind = "peak" | "volcano" | "crater" | "mesa" | "basin";

export interface Dab {
  x: number;
  y: number;
  radius: number;
  /** 0..1, share of the radius that gets the full effect. */
  hardness: number;
  /**
   * Height change at the centre for raise and lower, blend fraction for
   * flatten and smooth.
   */
  amount: number;
  roughness: number;
  /** Height the flatten brush works toward. */
  target: number;
}

export function brushRect(cx: number, cy: number, radius: number): Rect | null {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(N, Math.ceil(cx + radius) + 1);
  const y1 = Math.min(N, Math.ceil(cy + radius) + 1);
  if (x0 >= x1 || y0 >= y1) return null;
  return { x0, y0, x1, y1 };
}

/** Brush falloff: 1 out to `hardness`, easing to 0 at the edge. */
export function falloff(r2: number, hardness = 0) {
  if (r2 >= 1) return 0;
  if (hardness > 0) {
    const r = Math.sqrt(r2);
    if (r <= hardness) return 1;
    const e = (r - hardness) / (1 - hardness);
    r2 = e * e;
  }
  const t = 1 - r2;
  return t * t;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

let scratch = new Float32Array(0);

export function dab(t: Terrain, tool: BrushTool, d: Dab): Rect | null {
  const rect = brushRect(d.x, d.y, d.radius);
  if (!rect) return null;
  if (tool === "smooth") {
    smooth(t.h, rect, d);
    return rect;
  }
  const { h, detail } = t;
  const inv = 1 / (d.radius * d.radius);
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      const dx = x - d.x;
      const dy = y - d.y;
      const f = falloff((dx * dx + dy * dy) * inv, d.hardness);
      if (f === 0) continue;
      const i = y * N + x;
      if (tool === "flatten") {
        h[i] += (d.target - h[i]) * Math.min(1, d.amount * f);
      } else {
        const change = d.amount * f * (1 + (detail[i] - 1) * d.roughness);
        h[i] = clamp01(tool === "raise" ? h[i] + change : h[i] - change);
      }
    }
  }
  return rect;
}

function smooth(h: Float32Array, rect: Rect, d: Dab) {
  const { x0, y0, x1, y1 } = rect;
  // Blur from a copy so the result doesn't depend on scan order.
  const w = x1 - x0;
  const rows = y1 - y0;
  if (scratch.length < w * rows) scratch = new Float32Array(w * rows);
  for (let y = 0; y < rows; y++) {
    const src = (y0 + y) * N + x0;
    scratch.set(h.subarray(src, src + w), y * w);
  }
  const at = (x: number, y: number) =>
    scratch[
      (y < 0 ? 0 : y >= rows ? rows - 1 : y) * w +
        (x < 0 ? 0 : x >= w ? w - 1 : x)
    ];
  const ring = (x: number, y: number, s: number) =>
    (at(x - s, y) +
      at(x + s, y) +
      at(x, y - s) +
      at(x, y + s) +
      (at(x - s, y - s) +
        at(x + s, y - s) +
        at(x - s, y + s) +
        at(x + s, y + s)) *
        0.7) /
    6.8;
  // Big brushes also average over a wider ring, so they level big shapes.
  const reach = Math.max(2, Math.round(d.radius / 24));
  const inv = 1 / (d.radius * d.radius);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x0 + x - d.x;
      const dy = y0 + y - d.y;
      const f = falloff((dx * dx + dy * dy) * inv, d.hardness);
      if (f === 0) continue;
      const avg = (ring(x, y, 1) + ring(x, y, reach)) / 2;
      const i = (y0 + y) * N + x0 + x;
      h[i] += (avg - h[i]) * Math.min(1, d.amount * f);
    }
  }
}

/**
 * Drop a landform centred on (cx, cy). `metres` is the height of its summit
 * or rim above the ground, or the depth for craters and basins.
 */
export function stamp(
  t: Terrain,
  kind: StampKind,
  cx: number,
  cy: number,
  radius: number,
  metres: number,
  seed: number,
): Rect | null {
  const rect = brushRect(cx, cy, radius);
  if (!rect) return null;
  const { h, detail } = t;
  const noise = createNoise(seed);
  const size = metres / METRES;
  const clampCell = (v: number) => Math.min(N - 1, Math.max(0, Math.round(v)));
  const centre = h[clampCell(cy) * N + clampCell(cx)];
  const rc = 0.13;
  const cone = (q: number) => Math.max(0, Math.exp(-3.4 * q) - 0.0334);

  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      const dx = (x - cx) / radius;
      const dy = (y - cy) / radius;
      const dist = Math.hypot(dx, dy);
      if (dist >= 1) continue;
      // Warp the radius so outlines aren't perfect circles.
      const r = dist * (1 + fbm(noise, dx * 2.2 + 40, dy * 2.2 + 40, 3) * 0.22);
      const i = y * N + x;
      const edge = 1 - smoothstep(0.85, 1, dist);
      let v = h[i];

      if (kind === "peak") {
        const p = Math.max(0, Math.exp(-r * r * 4.5) - 0.011) / 0.989;
        // Texture the flanks but leave the summit at the requested height.
        const rough = smoothstep(0, 0.3, r) * 0.55;
        v += size * Math.min(1, p * (1 + (detail[i] - 1) * rough)) * edge;
      } else if (kind === "volcano") {
        let p = cone(Math.max(r, rc)) / cone(rc);
        if (r < rc) p -= 0.3 * (1 - (r / rc) * (r / rc));
        v +=
          size *
          p *
          (1 + (detail[i] - 1) * 0.1 * smoothstep(rc, 0.4, r)) *
          edge;
      } else if (kind === "crater") {
        const q = r / 0.78;
        const bowl = q < 1 ? -(1 - q * q) : 0;
        const rim = 0.42 * Math.exp(-(((r - 0.84) / 0.14) ** 2));
        v += size * (bowl + rim) * edge;
      } else if (kind === "mesa") {
        const top = centre + size;
        v += (Math.max(v, top) - v) * (1 - smoothstep(0.7, 0.86, r)) * edge;
      } else {
        const q = Math.min(1, r);
        v -= size * (1 - q * q) * (1 - q * q) * edge;
      }
      h[i] = clamp01(v);
    }
  }
  return rect;
}
