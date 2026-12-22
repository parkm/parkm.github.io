import { METRES, N, sampleGrid } from "./grid";
import type { Point } from "./viewport";

export interface Profile {
  /** Straight-line ground distance in metres. */
  distance: number;
  /** Metres above sea level at even steps along the line. */
  heights: number[];
  climb: number;
  descent: number;
  steepest: number;
}

/** Sample the ground along a line between two grid positions. */
export function measureLine(
  h: Float32Array,
  a: Point,
  b: Point,
  sea: number,
  cell: number,
): Profile | null {
  const cells = Math.hypot(b.x - a.x, b.y - a.y);
  if (cells < 0.5) return null;
  // At least one sample per grid cell, so no crest is stepped over.
  const steps = Math.min(2 * N, Math.max(100, Math.ceil(cells * 1.5)));
  const run = (cells * cell) / steps;
  const heights: number[] = [];
  let climb = 0;
  let descent = 0;
  let steepest = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const s = sampleGrid(h, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    heights.push((s.h - sea) * METRES);
    if (i === 0) continue;
    const rise = heights[i] - heights[i - 1];
    if (rise > 0) climb += rise;
    else descent -= rise;
    steepest = Math.max(steepest, Math.abs(rise) / run);
  }
  return {
    distance: cells * cell,
    heights,
    climb,
    descent,
    steepest: (Math.atan(steepest) * 180) / Math.PI,
  };
}
