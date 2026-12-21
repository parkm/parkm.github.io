export const FLOATS_PER_LEAF = 12;

type Layer = {
  /** Average gap between twigs, in CSS pixels. */
  spacing: number;
  leafSize: number;
  /** Width of the blurred edge: leaves higher in the tree cast softer shadows. */
  softness: number;
  opacity: number;
  sway: number;
};

const LAYERS: Layer[] = [
  { spacing: 330, leafSize: 150, softness: 34, opacity: 0.34, sway: 0.7 },
  { spacing: 215, leafSize: 92, softness: 11, opacity: 0.42, sway: 0.85 },
  { spacing: 200, leafSize: 76, softness: 4.5, opacity: 0.56, sway: 1 },
];

/** Small seeded generator (mulberry32), so the tree is the same every visit. */
function createRandom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Places leaves in alternating pairs along twigs that reach in from the top
 * right corner, thinning out before they get to the text on the left.
 */
export function growLeaves(width: number, height: number) {
  const data: number[] = [];
  const span = Math.max(width, height);
  // Smaller leaves on small screens, but not in full proportion.
  const scale = Math.min(1, Math.max(0.62, width / 1200));

  // Text fills the full width of a small screen, so keep the shadows fainter.
  const quiet = width < 700 ? 0.7 : 1;

  LAYERS.forEach((layer, layerIndex) => {
    const step = layer.spacing * scale;
    const columns = Math.ceil(width / step) + 2;
    const rows = Math.ceil(height / step) + 2;
    for (let column = -1; column < columns; column++) {
      for (let row = -1; row < rows; row++) {
        // Seeded per cell and counted from the right, so resizing the window
        // doesn't reshuffle the leaves.
        const random = createRandom(
          layerIndex * 7919 + (column + 2) * 104729 + (row + 2) * 1299709,
        );
        const x = width - (column + random() * 0.9) * step;
        const y = (row + random() * 0.9) * step;
        const reach = Math.hypot(x - width * 1.02, y + span * 0.08) / span;
        const fade = 1 - Math.min(1, Math.max(0, (reach - 0.22) / 0.56));
        if (fade <= 0 || random() > 0.35 + fade) continue;

        const angle = Math.PI * (0.7 + (random() - 0.5) * 0.5);
        const count = 6 + Math.floor(random() * 5);
        const size = layer.leafSize * scale * (0.8 + random() * 0.4);
        const gap = size * 0.4;
        const length = gap * count;
        const phase = random() * Math.PI * 2;
        const strength = layer.opacity * quiet * fade ** 0.8;

        for (let i = 0; i < count; i++) {
          const along = i / (count - 1);
          const tip = i === count - 1;
          const side = i % 2 ? 1 : -1;
          data.push(
            x,
            y,
            angle,
            gap * (i + 0.4 * random()),
            length,
            tip ? 0 : side * (0.95 - along * 0.35 + (random() - 0.5) * 0.35),
            // Fullest mid-twig, smaller at both ends.
            size * (0.62 + 0.42 * Math.sin(Math.PI * (0.2 + along * 0.7))),
            layer.softness * scale * (0.75 + random() * 0.5),
            strength * (0.8 + random() * 0.2),
            phase + i * 1.7,
            0.42 + random() * 0.12,
            layer.sway,
          );
        }
      }
    }
  });
  return new Float32Array(data);
}
