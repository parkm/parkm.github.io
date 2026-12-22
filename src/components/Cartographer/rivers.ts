import type { Flow } from "./erosion";

/** Drainage share of the map at which a river is drawn at its base width. */
const BASE_SHARE = 0.001;

export interface RiverScratch {
  px: Float32Array;
  py: Float32Array;
  donor: Int32Array;
}

export function createRiverScratch(cells: number): RiverScratch {
  return {
    px: new Float32Array(cells),
    py: new Float32Array(cells),
    donor: new Int32Array(cells),
  };
}

/**
 * Draw rivers as smooth white strokes on black. Width grows with drainage
 * area, so tributaries visibly join into bigger rivers on the way down.
 * `minShare` is the share of the map that must drain through a river's start.
 */
export function drawRivers(
  ctx: OffscreenCanvasRenderingContext2D,
  size: number,
  hgt: Float32Array,
  w: number,
  sea: number,
  flow: Flow,
  lakes: Float32Array,
  scratch: RiverScratch,
  minShare: number,
) {
  const { order, recv, area, count } = flow;
  const { px, py, donor } = scratch;
  // Grid corners sit on the map corners.
  const cell = size / (w - 1);
  const threshold = minShare * w * w;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "#fff";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const isRiver = (c: number) => area[c] >= threshold && hgt[c] >= sea;

  // Start each point at its cell centre and note every cell's main tributary.
  for (let idx = 0; idx < count; idx++) {
    const c = order[idx];
    donor[c] = -1;
    const x = c % w;
    px[c] = x * cell;
    py[c] = ((c - x) / w) * cell;
  }
  for (let idx = 0; idx < count; idx++) {
    const c = order[idx];
    if (!isRiver(c)) continue;
    const r = recv[c];
    if (r < 0 || hgt[r] < sea) continue;
    if (donor[r] < 0 || area[c] > area[donor[r]]) donor[r] = c;
  }

  // Relax points toward their neighbours along the channel to take the
  // staircase out of the grid path.
  for (let pass = 0; pass < 3; pass++) {
    for (let idx = 0; idx < count; idx++) {
      const c = order[idx];
      if (!isRiver(c)) continue;
      const r = recv[c];
      const d = donor[c];
      if (r < 0 || d < 0 || hgt[r] < sea) continue;
      px[c] = px[c] * 0.5 + (px[r] + px[d]) * 0.25;
      py[c] = py[c] * 0.5 + (py[r] + py[d]) * 0.25;
    }
  }

  for (let idx = 0; idx < count; idx++) {
    const c = order[idx];
    if (!isRiver(c)) continue;
    const r = recv[c];
    if (r < 0) continue;
    // Lakes are drawn as water already.
    if (lakes[c] > hgt[c] && lakes[r] > hgt[r]) continue;

    const rx = hgt[r] < sea ? (r % w) * cell : px[r];
    const ry = hgt[r] < sea ? Math.floor(r / w) * cell : py[r];
    const d = donor[c];
    const share = area[c] / (w * w * BASE_SHARE);
    const width = Math.min(2.4, Math.max(0.24, 0.42 * Math.pow(share, 0.36)));
    ctx.lineWidth = (width / 512) * size;
    ctx.beginPath();
    if (d >= 0) {
      ctx.moveTo((px[d] + px[c]) / 2, (py[d] + py[c]) / 2);
    } else {
      ctx.moveTo(px[c], py[c]);
    }
    const joinsMainStem = hgt[r] >= sea && donor[r] === c;
    if (joinsMainStem) {
      ctx.quadraticCurveTo(px[c], py[c], (px[c] + rx) / 2, (py[c] + ry) / 2);
    } else {
      // A tributary or a river mouth runs all the way to the next point.
      ctx.quadraticCurveTo(px[c], py[c], rx, ry);
    }
    ctx.stroke();
  }
}
