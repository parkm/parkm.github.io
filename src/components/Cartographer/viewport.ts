import { N } from "./grid";

export interface Point {
  x: number;
  y: number;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 32;

/** Where the map square sits on screen, in CSS pixels. */
export class Viewport {
  x = 0;
  y = 0;
  size = 100;
  width = 1;
  height = 1;
  private touched = false;

  resize(width: number, height: number) {
    // Keep whatever is in the middle of the window there.
    this.x += (width - this.width) / 2;
    this.y += (height - this.height) / 2;
    this.width = width;
    this.height = height;
    if (!this.touched) this.fit();
  }

  fit() {
    this.touched = false;
    const short = Math.min(this.width, this.height);
    this.size = Math.max(64, short - (short > 520 ? 48 : 16));
    this.x = (this.width - this.size) / 2;
    this.y = (this.height - this.size) / 2;
  }

  pan(dx: number, dy: number) {
    // Always leave part of the map in sight.
    const keep = 48;
    this.x = Math.min(
      this.width - keep,
      Math.max(keep - this.size, this.x + dx),
    );
    this.y = Math.min(
      this.height - keep,
      Math.max(keep - this.size, this.y + dy),
    );
    this.touched = true;
  }

  zoomAt(p: Point, factor: number) {
    const short = Math.min(this.width, this.height);
    const size = Math.min(
      short * MAX_ZOOM,
      Math.max(short * MIN_ZOOM, this.size * factor),
    );
    const k = size / this.size;
    this.x = p.x - (p.x - this.x) * k;
    this.y = p.y - (p.y - this.y) * k;
    this.size = size;
    this.touched = true;
  }

  toGrid(p: Point): Point {
    const k = (N - 1) / this.size;
    return { x: (p.x - this.x) * k, y: (p.y - this.y) * k };
  }
}
