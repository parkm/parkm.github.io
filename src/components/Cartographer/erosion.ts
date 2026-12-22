/**
 * Water routing and erosion on a height grid.
 *
 * `computeFlow` works out where water goes: it fills depressions with a
 * priority flood, so every land cell has a downhill path to the sea or the
 * grid edge, then counts how many cells drain through each one. Rivers are
 * the cells with a large drainage area, and lakes are the filled depressions.
 *
 * `streamPowerStep` uses the same routing to carve valleys with the stream
 * power law (erosion rate grows with drainage area and slope), solved
 * implicitly so large steps stay stable. `thermalStep` then lets slopes that
 * are too steep crumble downhill.
 */

export interface Flow {
  /** Land cells in downstream-to-upstream order. */
  order: Int32Array;
  count: number;
  /** Downhill neighbour of each cell, or -1 for outlets. */
  recv: Int32Array;
  /** Number of cells draining through each cell. */
  area: Float32Array;
  /** Height with depressions filled. */
  filled: Float32Array;
  heap: Int32Array;
  state: Uint8Array;
}

export function createFlow(maxCells: number): Flow {
  return {
    order: new Int32Array(maxCells),
    count: 0,
    recv: new Int32Array(maxCells),
    area: new Float32Array(maxCells),
    filled: new Float32Array(maxCells),
    heap: new Int32Array(maxCells),
    state: new Uint8Array(maxCells),
  };
}

/** Tiny slope added across filled flats so water keeps moving. */
const EPS = 2e-6;

const DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const DY = [-1, -1, -1, 0, 0, 1, 1, 1];
const INV_DIST = [
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
  1,
  1,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
];

const UNSEEN = 0;
const SEEN = 1;
const SEA = 2;

export function computeFlow(
  hgt: Float32Array,
  w: number,
  h: number,
  sea: number,
  flow: Flow,
  salt = 0,
) {
  const n = w * h;
  const { order, recv, area, filled, heap, state } = flow;
  let heapSize = 0;
  let count = 0;

  const push = (cell: number) => {
    let i = heapSize++;
    const key = filled[cell];
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pc = heap[parent];
      if (filled[pc] <= key) break;
      heap[i] = pc;
      i = parent;
    }
    heap[i] = cell;
  };

  const pop = () => {
    const top = heap[0];
    const last = heap[--heapSize];
    const key = filled[last];
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= heapSize) break;
      if (
        child + 1 < heapSize &&
        filled[heap[child + 1]] < filled[heap[child]]
      ) {
        child++;
      }
      if (filled[heap[child]] >= key) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
    return top;
  };

  for (let i = 0; i < n; i++) {
    filled[i] = hgt[i];
    recv[i] = -1;
    area[i] = 1;
    state[i] = hgt[i] < sea ? SEA : UNSEEN;
  }

  // Flood inward from the outlets: grid edges and the coast.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (state[i] !== UNSEEN) continue;
      let outlet = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (!outlet) {
        for (let k = 0; k < 8; k++) {
          if (state[i + DY[k] * w + DX[k]] === SEA) {
            outlet = true;
            break;
          }
        }
      }
      if (outlet) {
        state[i] = SEEN;
        push(i);
      }
    }
  }

  while (heapSize > 0) {
    const c = pop();
    order[count++] = c;
    const cx = c % w;
    const cy = (c - cx) / w;
    const level = filled[c] + EPS;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nb = ny * w + nx;
      if (state[nb] !== UNSEEN) continue;
      state[nb] = SEEN;
      if (filled[nb] < level) filled[nb] = level;
      push(nb);
    }
  }

  // Each cell drains to its steepest downhill neighbour on the filled surface.
  // With only eight directions to pick from, flow on smooth slopes would lock
  // to multiples of 45 degrees. Rho8 (Fairfield & Leymarie 1991) randomises
  // the diagonal distance so that paths follow the true aspect on average.
  for (let idx = 0; idx < count; idx++) {
    const c = order[idx];
    const cx = c % w;
    const cy = (c - cx) / w;
    const fc = filled[c];
    let hash = Math.imul(c + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0xc2b2ae35);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    const diagonal = 1 / (2 - (hash & 0xffff) / 65536);
    let best = -1;
    let bestSlope = 0;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DX[k];
      const ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nb = ny * w + nx;
      const drop = fc - filled[nb];
      if (drop <= 0) continue;
      const slope = INV_DIST[k] === 1 ? drop : drop * diagonal;
      if (slope > bestSlope) {
        bestSlope = slope;
        best = nb;
      }
    }
    recv[c] = best;
  }

  // Receivers always come earlier in `order`, so walking it backwards passes
  // each cell's total on to the cell below it.
  for (let idx = count - 1; idx >= 0; idx--) {
    const c = order[idx];
    const r = recv[c];
    if (r >= 0) area[r] += area[c];
  }

  flow.count = count;
}

/**
 * Channels cut down to 4 m above the sea. Any lower and the smooth surface
 * drawn between grid points would dip under it and leave specks of water.
 */
const MOUTH = 0.0008;

/**
 * One implicit stream power step. `k` sets how far a cell with a drainage
 * area of one moves toward its downhill neighbour.
 */
export function streamPowerStep(
  hgt: Float32Array,
  w: number,
  sea: number,
  flow: Flow,
  k: number,
) {
  const { order, recv, area, count } = flow;
  for (let idx = 0; idx < count; idx++) {
    const c = order[idx];
    const r = recv[c];
    if (r < 0) continue;
    const gap = Math.abs(r - c);
    const invDist = gap === 1 || gap === w ? 1 : Math.SQRT1_2;
    const base = Math.max(hgt[r], sea + MOUTH);
    const f = k * Math.sqrt(area[c]) * invDist;
    // Cells sitting in a pit are below `base`, so this also fills them in.
    hgt[c] = (hgt[c] + f * base) / (1 + f);
  }
}

/**
 * Move material off slopes steeper than `talus` (height per cell) onto the
 * lowest neighbour. `delta` is scratch space of at least w * h.
 */
export function thermalStep(
  hgt: Float32Array,
  w: number,
  h: number,
  talus: number,
  rate: number,
  delta: Float32Array,
) {
  const n = w * h;
  delta.fill(0, 0, n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const hc = hgt[i];
      let best = -1;
      let bestExcess = 0;
      for (let k = 0; k < 8; k++) {
        const nb = i + DY[k] * w + DX[k];
        const excess = (hc - hgt[nb]) * INV_DIST[k] - talus;
        if (excess > bestExcess) {
          bestExcess = excess;
          best = nb;
        }
      }
      if (best >= 0) {
        const move = bestExcess * rate * 0.5;
        delta[i] -= move;
        delta[best] += move;
      }
    }
  }
  for (let i = 0; i < n; i++) hgt[i] += delta[i];
}

/**
 * Shave land that stands steeper than `talus` (height per cell). Each cell is
 * capped by the surface that climbs at that slope from its lowest neighbours
 * on both axes, so the limit is the same in every direction. Working upward
 * from the outlets lets one pass settle nearly the whole map.
 */
export function limitSlopes(
  hgt: Float32Array,
  w: number,
  h: number,
  sea: number,
  talus: number,
  flow: Flow,
) {
  const { order, count } = flow;
  for (let pass = 0; pass < 2; pass++) {
    for (let idx = 0; idx < count; idx++) {
      const c = order[idx];
      const x = c % w;
      const y = (c - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
      const a = Math.max(sea, Math.min(hgt[c - 1], hgt[c + 1]));
      const b = Math.max(sea, Math.min(hgt[c - w], hgt[c + w]));
      const gap = a - b;
      const cap =
        Math.abs(gap) >= talus
          ? Math.min(a, b) + talus
          : (a + b + Math.sqrt(2 * talus * talus - gap * gap)) / 2;
      if (hgt[c] > cap) hgt[c] = cap;
    }
  }
}

/**
 * Soil creep: slow diffusion that rounds crests and gully walls. Only land
 * moves, and nothing sinks below the sea. `rate` is stable up to 0.25.
 */
export function creepStep(
  hgt: Float32Array,
  w: number,
  h: number,
  sea: number,
  rate: number,
  delta: Float32Array,
) {
  delta.fill(0, 0, w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (hgt[i] < sea) continue;
      let sum = 0;
      if (hgt[i - 1] >= sea) sum += hgt[i - 1] - hgt[i];
      if (hgt[i + 1] >= sea) sum += hgt[i + 1] - hgt[i];
      if (hgt[i - w] >= sea) sum += hgt[i - w] - hgt[i];
      if (hgt[i + w] >= sea) sum += hgt[i + w] - hgt[i];
      delta[i] = sum * rate;
    }
  }
  for (let i = 0; i < w * h; i++) hgt[i] += delta[i];
}

/** Copy each edge cell from its inner neighbour so the border follows along. */
export function relaxEdges(hgt: Float32Array, w: number, h: number) {
  for (let x = 0; x < w; x++) {
    hgt[x] = hgt[w + x];
    hgt[(h - 1) * w + x] = hgt[(h - 2) * w + x];
  }
  for (let y = 0; y < h; y++) {
    hgt[y * w] = hgt[y * w + 1];
    hgt[y * w + w - 1] = hgt[y * w + w - 2];
  }
}

/** 3 m and 10 m, as fractions of the height span. */
const LAKE_MIN_CELL_DEPTH = 0.0006;
const LAKE_MIN_DEPTH = 0.002;
const LAKE_MIN_CELLS = 64;

/**
 * Find filled depressions big and deep enough to show as lakes.
 * `surface` gets the water level in and just around each lake, and -1
 * elsewhere, so the renderer can draw the shoreline where terrain meets it.
 */
export function computeLakes(
  hgt: Float32Array,
  w: number,
  h: number,
  sea: number,
  flow: Flow,
  surface: Float32Array,
  stack: Int32Array,
) {
  const n = w * h;
  const { filled, state } = flow;
  // Reuse `state` as a marker: 0 = deep enough to start a lake, 2 = shallow
  // margin of a filled depression, 1 = dry or done.
  for (let i = 0; i < n; i++) {
    surface[i] = -1;
    const depth = hgt[i] >= sea ? filled[i] - hgt[i] : 0;
    state[i] = depth > LAKE_MIN_CELL_DEPTH ? 0 : depth > 0 ? 2 : 1;
  }

  for (let start = 0; start < n; start++) {
    if (state[start] !== 0) continue;
    let top = 0;
    let size = 0;
    let maxDepth = 0;
    let level = Infinity;
    stack[top++] = start;
    state[start] = 1;
    // The component is listed in `stack` from index 0 as it is discovered.
    while (size < top) {
      const c = stack[size++];
      const depth = filled[c] - hgt[c];
      // The flood adds a tiny slope across flats. The lowest value is the
      // spill height, which is where a real lake would settle.
      if (filled[c] < level) level = filled[c];
      if (depth > maxDepth) maxDepth = depth;
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k];
        const ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nb = ny * w + nx;
        if (state[nb] !== 0) continue;
        state[nb] = 1;
        stack[top++] = nb;
      }
    }
    if (size < LAKE_MIN_CELLS || maxDepth < LAKE_MIN_DEPTH) continue;
    // Spread into the shallows, so the shore follows the ground exactly.
    for (let s = 0; s < top; s++) {
      const c = stack[s];
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k];
        const ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nb = ny * w + nx;
        if (state[nb] !== 2 || hgt[nb] >= level) continue;
        state[nb] = 1;
        stack[top++] = nb;
      }
    }
    for (let s = 0; s < top; s++) {
      const c = stack[s];
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = cx + ox;
          const ny = cy + oy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const nb = ny * w + nx;
          if (surface[nb] < level) surface[nb] = level;
        }
      }
    }
  }
}
