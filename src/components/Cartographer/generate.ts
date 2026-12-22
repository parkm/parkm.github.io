import { createNoise, fbm, ridged, smoothstep } from "./noise";

export type Preset = "island" | "archipelago" | "coast" | "highlands" | "blank";

export interface Recipe {
  preset: Preset;
  seed: number;
  sea: number;
  /** 0..1, how much of the map is land. 0.5 is the preset's own balance. */
  land: number;
  /** 0..1, how tall and widespread the mountains are. */
  mountains: number;
  mapKm: number;
}

/**
 * Fixed ridged-noise field with mean 1. Raise and lower brushes multiply by
 * it, so repeated strokes keep building the same ridges and gullies.
 */
export function buildDetail(seed: number, w: number): Float32Array {
  const main = createNoise(seed + 7);
  const warp = createNoise(seed + 13);
  const out = new Float32Array(w * w);
  let sum = 0;
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x / (w - 1)) * 7;
      const v = (y / (w - 1)) * 7;
      const wx = fbm(warp, u * 0.6 + 3.1, v * 0.6 + 8.4, 3) * 0.7;
      const wy = fbm(warp, u * 0.6 + 11.9, v * 0.6 + 2.2, 3) * 0.7;
      const d = ridged(main, u + wx, v + wy, 6);
      out[y * w + x] = d;
      sum += d;
    }
  }
  const scale = (w * w) / sum;
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}

/** Build a starting landscape. Erosion is run separately. */
export function generate(recipe: Recipe, w: number): Float32Array {
  const { preset, seed, sea, mountains, mapKm } = recipe;
  const h = new Float32Array(w * w);
  if (preset === "blank") return h.fill(Math.max(0, sea - 0.04));

  const n1 = createNoise(seed);
  const n2 = createNoise(seed + 101);
  const n3 = createNoise(seed + 202);
  const freq = preset === "archipelago" ? 3.4 : 2.4;
  const shift = (recipe.land - 0.5) * 0.7;
  // Small maps get lower relief so slopes stay believable.
  const relief = Math.min(1.25, Math.max(0.35, Math.sqrt(mapKm / 32)));

  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const v = y / (w - 1);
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
      land += shift;

      let value: number;
      if (land > 0) {
        // Mountains only rise inland, and only where the range mask allows.
        const range = smoothstep(
          -0.2,
          0.3,
          fbm(n3, uu * 1.8 + 3.3, vv * 1.8 + 7.7, 3) +
            (preset === "highlands" ? 0.2 : 0) +
            (mountains - 0.5) * 0.5,
        );
        const mu = u + wx * 0.04;
        const mv = v + wy * 0.04;
        const crest = ridged(n1, mu * 5 + 13, mv * 5 + 7, 6);
        const hills = fbm(n3, u * 11 + 1.7, v * 11 + 4.9, 4);
        const inland = smoothstep(0.02, 0.4, land);
        value =
          sea +
          0.004 +
          (land * 0.16 +
            inland * range * crest * 1.2 * mountains +
            smoothstep(0, 0.12, land) * (hills * 0.5 + 0.5) * 0.05) *
            relief;
      } else {
        value = sea + land * 0.45 * relief;
      }
      h[y * w + x] = Math.min(1, Math.max(0, value));
    }
  }
  return h;
}
