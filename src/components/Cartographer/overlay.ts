import { METRES, N, sampleGrid } from "./grid";
import type { MapStyle, View } from "./renderer";
import type { Point } from "./viewport";

export interface Summit {
  x: number;
  y: number;
  h: number;
}

const BLOCK = 16;
/** A summit is the highest point within this many cells. */
const SUMMIT_REACH = 20;
const SUMMIT_MIN = 60 / METRES;

/** Find summits, highest first. */
export function findSummits(h: Float32Array, sea: number): Summit[] {
  const side = N / BLOCK;
  const tops: Summit[] = [];
  for (let by = 0; by < side; by++) {
    for (let bx = 0; bx < side; bx++) {
      let best = -1;
      let at = 0;
      for (let y = by * BLOCK; y < (by + 1) * BLOCK; y++) {
        for (let x = bx * BLOCK; x < (bx + 1) * BLOCK; x++) {
          const v = h[y * N + x];
          if (v > best) {
            best = v;
            at = y * N + x;
          }
        }
      }
      tops.push({ x: at % N, y: Math.floor(at / N), h: best });
    }
  }
  const reach = Math.ceil(SUMMIT_REACH / BLOCK);
  return tops
    .filter((t, i) => {
      if (t.h < sea + SUMMIT_MIN) return false;
      // The highest point on the map edge is usually just a cut-off slope.
      if (t.x < 2 || t.y < 2 || t.x > N - 3 || t.y > N - 3) return false;
      const bx = i % side;
      const by = Math.floor(i / side);
      for (let y = by - reach; y <= by + reach; y++) {
        for (let x = bx - reach; x <= bx + reach; x++) {
          if (x < 0 || y < 0 || x >= side || y >= side) continue;
          const o = tops[y * side + x];
          if (o.h > t.h && Math.hypot(o.x - t.x, o.y - t.y) <= SUMMIT_REACH) {
            return false;
          }
        }
      }
      return true;
    })
    .sort((a, b) => b.h - a.h);
}

const INKS: Record<MapStyle, { text: string; halo: string }> = {
  topo: { text: "#6b4423", halo: "rgb(250 247 238 / 0.9)" },
  relief: { text: "#2f2a22", halo: "rgb(255 255 250 / 0.75)" },
  natural: { text: "#fff", halo: "rgb(20 25 20 / 0.7)" },
  slope: { text: "#33261f", halo: "rgb(255 255 255 / 0.8)" },
  height: { text: "#fff", halo: "#000" },
};

export interface LabelOptions {
  style: MapStyle;
  sea: number;
  interval: number;
  contours: boolean;
}

const FONT = "system-ui, sans-serif";

/**
 * Draw summit heights and contour values. Contour labels start from points
 * fixed to the map and slide to the nearest index line, so they hold still
 * while the view pans.
 */
export function drawLabels(
  ctx: CanvasRenderingContext2D,
  view: View,
  width: number,
  height: number,
  h: Float32Array,
  lakes: Float32Array,
  summits: Summit[],
  o: LabelOptions,
) {
  const px = view.scale;
  const cells = (N - 1) / view.size;
  const placed: Point[] = [];
  const ink = INKS[o.style];
  const isFree = (p: Point, gap: number) =>
    placed.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > gap * px);
  const onScreen = (p: Point, margin: number) =>
    p.x > -margin * px &&
    p.y > -margin * px &&
    p.x < width + margin * px &&
    p.y < height + margin * px;

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineWidth = 3 * px;
  ctx.fillStyle = ink.text;
  ctx.strokeStyle = ink.halo;
  ctx.textBaseline = "middle";

  ctx.font = `600 ${11 * px}px ${FONT}`;
  ctx.textAlign = "left";
  for (const s of summits) {
    const p = { x: view.x + s.x / cells, y: view.y + s.y / cells };
    if (!onScreen(p, 100) || !isFree(p, 84)) continue;
    placed.push(p);
    const r = 3.5 * px;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - r);
    ctx.lineTo(p.x + r, p.y + r * 0.8);
    ctx.lineTo(p.x - r, p.y + r * 0.8);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    const text = Math.round((s.h - o.sea) * METRES).toLocaleString();
    ctx.strokeText(text, p.x + 7 * px, p.y);
    ctx.fillText(text, p.x + 7 * px, p.y);
  }

  if (o.contours) {
    ctx.font = `500 ${10 * px}px ${FONT}`;
    ctx.textAlign = "center";
    const index = (o.interval * 5) / METRES;
    // Halve the spacing each time the zoom doubles.
    let spacing = N - 1;
    while (spacing / cells > 240 * px) spacing /= 2;
    const x0 = Math.max(0, Math.floor((-view.x * cells) / spacing) - 1);
    const y0 = Math.max(0, Math.floor((-view.y * cells) / spacing) - 1);
    const x1 = Math.ceil(((width - view.x) * cells) / spacing) + 1;
    const y1 = Math.ceil(((height - view.y) * cells) / spacing) + 1;
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        const at = slideToContour(
          h,
          (i + 0.5) * spacing,
          (j + 0.5) * spacing,
          o.sea,
          index,
          spacing * 0.6,
        );
        if (!at) continue;
        const near = Math.round(at.y) * N + Math.round(at.x);
        if (lakes[near] > h[near]) continue;
        // Skip crowded slopes, where the text would cover several lines.
        const steep = Math.hypot(at.gx, at.gy);
        if (index / (steep * cells) < 16 * px) continue;
        // Only label where the line runs straight for the width of the text.
        const tx = -at.gy / steep;
        const ty = at.gx / steep;
        const half = 14 * px * cells;
        const bend = Math.max(
          ...[-half, half].map((d) =>
            Math.abs(sampleGrid(h, at.x + tx * d, at.y + ty * d).h - at.h),
          ),
        );
        if (bend / (steep * cells) > 4 * px) continue;
        const p = { x: view.x + at.x / cells, y: view.y + at.y / cells };
        if (!onScreen(p, 40) || !isFree(p, 64)) continue;
        placed.push(p);
        let angle = Math.atan2(ty, tx);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        const text = Math.round((at.h - o.sea) * METRES).toLocaleString();
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(angle);
        ctx.strokeText(text, 0, 0);
        ctx.fillText(text, 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

/** Walk along the gradient to the nearest index contour on land. */
function slideToContour(
  h: Float32Array,
  x: number,
  y: number,
  sea: number,
  index: number,
  reach: number,
) {
  if (x > N - 1 || y > N - 1) return null;
  const start = { x, y };
  let s = sampleGrid(h, x, y);
  const level = sea + Math.max(1, Math.round((s.h - sea) / index)) * index;
  if (s.h < sea) return null;
  for (let step = 0; step < 24; step++) {
    const g2 = s.gx * s.gx + s.gy * s.gy;
    if (g2 < 1e-12) return null;
    if (Math.abs(s.h - level) < index * 0.004) {
      return { x, y, h: level, gx: s.gx, gy: s.gy };
    }
    let dx = ((level - s.h) * s.gx) / g2;
    let dy = ((level - s.h) * s.gy) / g2;
    const limit = reach / 8 / Math.hypot(dx, dy);
    if (limit < 1) {
      dx *= limit;
      dy *= limit;
    }
    x += dx;
    y += dy;
    if (
      Math.hypot(x - start.x, y - start.y) > reach ||
      x < 0 ||
      y < 0 ||
      x > N - 1 ||
      y > N - 1
    ) {
      return null;
    }
    s = sampleGrid(h, x, y);
  }
  return null;
}

/** Draw the measured line. Both points are in canvas pixels. */
export function drawMeasure(
  ctx: CanvasRenderingContext2D,
  a: Point,
  b: Point,
  marker: Point | null,
  px: number,
) {
  ctx.save();
  ctx.lineCap = "round";
  for (const [style, w] of [
    ["rgb(0 0 0 / 0.65)", 5],
    ["#fff", 2],
  ] as const) {
    ctx.strokeStyle = style;
    ctx.lineWidth = w * px;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  const dot = (p: Point, r: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * px, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgb(0 0 0 / 0.65)";
    ctx.lineWidth = 1.5 * px;
    ctx.stroke();
  };
  dot(a, 5, "#fff");
  dot(b, 5, "#fff");
  if (marker) dot(marker, 4.5, "#ffb020");
  ctx.restore();
}
