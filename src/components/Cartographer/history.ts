import { N, type Rect } from "./grid";

interface Patch {
  rect: Rect;
  data: Float32Array;
}

const LIMIT = 100;
/** Keep at most about 120 MB of heights. */
const MAX_CELLS = 30 * N * N;

/** Undo history that stores only the part of the map each edit touched. */
export class History {
  private base = new Float32Array(N * N);
  private undoStack: Patch[] = [];
  private redoStack: Patch[] = [];

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  /** Remember the map as it is before an edit. */
  begin(h: Float32Array) {
    this.base.set(h);
  }

  /** Put `rect` back to how it was at `begin`. */
  restore(h: Float32Array, rect: Rect) {
    for (let y = rect.y0; y < rect.y1; y++) {
      const row = y * N;
      h.set(this.base.subarray(row + rect.x0, row + rect.x1), row + rect.x0);
    }
  }

  /** Record that everything changed since `begin` lies inside `rect`. */
  commit(rect: Rect) {
    this.undoStack.push({ rect, data: crop(this.base, rect) });
    this.redoStack.length = 0;
    let cells = this.undoStack.reduce((sum, p) => sum + p.data.length, 0);
    while (this.undoStack.length > LIMIT || cells > MAX_CELLS) {
      cells -= this.undoStack.shift()!.data.length;
    }
  }

  /** Returns the area that changed, or null if there was nothing to undo. */
  undo(h: Float32Array) {
    return swap(this.undoStack, this.redoStack, h);
  }

  redo(h: Float32Array) {
    return swap(this.redoStack, this.undoStack, h);
  }
}

function crop(h: Float32Array, rect: Rect) {
  const w = rect.x1 - rect.x0;
  const data = new Float32Array(w * (rect.y1 - rect.y0));
  for (let y = rect.y0; y < rect.y1; y++) {
    const row = y * N;
    data.set(h.subarray(row + rect.x0, row + rect.x1), (y - rect.y0) * w);
  }
  return data;
}

function swap(from: Patch[], to: Patch[], h: Float32Array): Rect | null {
  const patch = from.pop();
  if (!patch) return null;
  const { rect, data } = patch;
  to.push({ rect, data: crop(h, rect) });
  const w = rect.x1 - rect.x0;
  for (let y = rect.y0; y < rect.y1; y++) {
    const start = (y - rect.y0) * w;
    h.set(data.subarray(start, start + w), y * N + rect.x0);
  }
  return rect;
}
