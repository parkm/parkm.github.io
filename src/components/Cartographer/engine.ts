import {
  computeFlow,
  computeLakes,
  createFlow,
  relaxEdges,
  streamPowerStep,
  thermalStep,
} from "./erosion";
import { heightmapPng, readHeightmap, rgbaPng, splatmapPng } from "./exporters";
import { Renderer, RIVER_SIZE, type MapStyle } from "./renderer";
import { createRiverScratch, drawRivers } from "./rivers";
import {
  METRES,
  N,
  brushRect,
  buildDetail,
  createTerrain,
  dab,
  falloff,
  generate,
  stamp,
  type BrushTool,
  type Preset,
  type Rect,
  type StampKind,
} from "./terrain";

export type Tool = BrushTool | "erode" | "stamp";

export interface Settings {
  tool: Tool;
  /** Brush radius in grid cells. */
  size: number;
  /** 0..1 */
  strength: number;
  /** 0..1, how much the raise and lower brushes follow the noise field. */
  roughness: number;
  stamp: StampKind;
  /** Sea level as a height in 0..1. */
  sea: number;
  style: MapStyle;
  contours: boolean;
  rivers: boolean;
}

export interface Status {
  canUndo: boolean;
  canRedo: boolean;
  /** 0..1 while a whole-map erosion run is in progress, otherwise null. */
  eroding: number | null;
}

export interface Callbacks {
  onStatus(status: Status): void;
  onHover(text: string): void;
}

const UNDO_LIMIT = 30;
/** Stream power strength for one whole-map erosion step. */
const ERODE_K = 0.05;
/** Steepest stable slope, in height per cell. */
const TALUS = 0.011;
const HYDRO_INTERVAL_MS = 300;
export const IMAGE_SIZE = 2048;

interface Stroke {
  tool: Exclude<Tool, "stamp">;
  lastX: number;
  lastY: number;
  x: number;
  y: number;
  target: number;
  time: number;
}

interface Pinch {
  distance: number;
  midX: number;
  midY: number;
  viewX: number;
  viewY: number;
  viewSize: number;
}

export class Engine {
  private terrain = createTerrain(1);
  private renderer: Renderer;
  private flow = createFlow(N * N);
  private brushFlow = createFlow(N * N);
  private window = new Float32Array(N * N);
  private delta = new Float32Array(N * N);
  private lakes = new Float32Array(N * N).fill(-1);
  private stack = new Int32Array(N * N);
  private riverCanvas = document.createElement("canvas");
  private riverCtx: CanvasRenderingContext2D;
  private riverScratch = createRiverScratch(N * N);

  private undoStack: Float32Array[] = [];
  private redoStack: Float32Array[] = [];
  private erodeLeft = 0;
  private erodeTotal = 0;
  private salt = 1;

  /** Map position and size in CSS pixels. */
  private view = { x: 0, y: 0, size: 100 };
  private viewTouched = false;
  private width = 1;
  private height = 1;
  private dpr = 1;

  private pointers = new Map<number, { x: number; y: number }>();
  private stroke: Stroke | null = null;
  private panning: { x: number; y: number } | null = null;
  private pinch: Pinch | null = null;
  private panKey = false;
  private hover: { x: number; y: number } | null = null;

  private frame = 0;
  private hydroDirty = false;
  private hydroTime = 0;
  private destroyed = false;
  private resizeObserver: ResizeObserver;
  private abort = new AbortController();

  constructor(
    private canvas: HTMLCanvasElement,
    private cursor: HTMLElement,
    private settings: Settings,
    private callbacks: Callbacks,
  ) {
    this.renderer = new Renderer(canvas);
    this.riverCanvas.width = RIVER_SIZE;
    this.riverCanvas.height = RIVER_SIZE;
    this.riverCtx = this.riverCanvas.getContext("2d")!;

    const signal = this.abort.signal;
    canvas.addEventListener("pointerdown", this.onPointerDown, { signal });
    canvas.addEventListener("pointermove", this.onPointerMove, { signal });
    canvas.addEventListener("pointerup", this.onPointerUp, { signal });
    canvas.addEventListener("pointercancel", this.onPointerUp, { signal });
    canvas.addEventListener("pointerleave", this.onPointerLeave, { signal });
    canvas.addEventListener("wheel", this.onWheel, { signal, passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault(), {
      signal,
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  destroy() {
    this.destroyed = true;
    this.abort.abort();
    this.resizeObserver.disconnect();
    cancelAnimationFrame(this.frame);
    this.renderer.dispose();
  }

  // ---- Settings and commands ------------------------------------------

  setSettings(next: Settings) {
    const seaChanged = next.sea !== this.settings.sea;
    this.settings = next;
    if (seaChanged) this.hydroDirty = true;
    this.updateCursor();
    this.requestFrame();
  }

  setPanKey(down: boolean) {
    this.panKey = down;
    this.canvas.style.cursor = down ? "grab" : "";
    this.updateCursor();
  }

  /** Replace the map. Pass `record: false` for the first map of a session. */
  newMap(preset: Preset, record = true) {
    if (record) this.pushUndo();
    const seed = Math.floor(Math.random() * 1e9);
    this.terrain.detail = buildDetail(seed);
    generate(this.terrain, preset, seed, this.settings.sea);
    this.erodeLeft = 0;
    this.afterEdit();
    if (preset !== "blank") this.startErosion(30);
    else this.emitStatus();
  }

  /** Run erosion over the whole map, one step per frame. */
  erode(steps: number) {
    if (this.erodeLeft > 0) return;
    this.pushUndo();
    this.startErosion(steps);
  }

  stopErosion() {
    if (this.erodeLeft === 0) return;
    this.erodeLeft = 0;
    this.hydroDirty = true;
    this.emitStatus();
    this.requestFrame();
  }

  undo() {
    this.swapHistory(this.undoStack, this.redoStack);
  }

  redo() {
    this.swapHistory(this.redoStack, this.undoStack);
  }

  resetView() {
    this.viewTouched = false;
    this.fitView();
    this.requestFrame();
  }

  exportHeightmap(size: number) {
    return heightmapPng(this.terrain.h, size);
  }

  exportSplatmap(size: number) {
    return splatmapPng(this.terrain.h, size, this.settings.sea);
  }

  exportImage() {
    this.refreshHydrology();
    const pixels = this.renderer.renderImage(IMAGE_SIZE, this.settings);
    return rgbaPng(pixels, IMAGE_SIZE);
  }

  async importHeightmap(file: File) {
    const heights = await readHeightmap(file);
    if (this.destroyed) return;
    this.pushUndo();
    this.erodeLeft = 0;
    this.terrain.h.set(heights);
    this.afterEdit();
    this.emitStatus();
  }

  // ---- History ---------------------------------------------------------

  private pushUndo() {
    this.undoStack.push(this.terrain.h.slice());
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emitStatus();
  }

  private swapHistory(from: Float32Array[], to: Float32Array[]) {
    const snapshot = from.pop();
    if (!snapshot) return;
    this.erodeLeft = 0;
    this.stroke = null;
    to.push(this.terrain.h.slice());
    this.terrain.h.set(snapshot);
    this.afterEdit();
    this.emitStatus();
  }

  private emitStatus() {
    this.callbacks.onStatus({
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      eroding: this.erodeLeft > 0 ? 1 - this.erodeLeft / this.erodeTotal : null,
    });
  }

  // ---- Simulation ------------------------------------------------------

  /** Call after the whole height grid has changed. */
  private afterEdit() {
    this.renderer.setHeight(this.terrain.h);
    this.hydroDirty = true;
    this.hydroTime = 0;
    this.requestFrame();
  }

  private startErosion(steps: number) {
    this.erodeLeft = steps;
    this.erodeTotal = steps;
    this.emitStatus();
    this.requestFrame();
  }

  private erosionStep() {
    const { h } = this.terrain;
    const { sea } = this.settings;
    computeFlow(h, N, N, sea, this.flow, this.salt++);
    // The routing from before this step is close enough to draw rivers
    // with while the run is going.
    if (this.erodeLeft % 3 === 0) this.drawHydrology();
    streamPowerStep(h, N, sea, this.flow, ERODE_K);
    thermalStep(h, N, N, TALUS, 0.5, this.delta);
    thermalStep(h, N, N, TALUS, 0.5, this.delta);
    relaxEdges(h, N, N);
    this.renderer.setHeight(h);
    this.erodeLeft--;
    if (this.erodeLeft === 0) this.hydroDirty = true;
    this.emitStatus();
  }

  /** Erosion limited to the brush: route water inside a window around it. */
  private erodeDab(cx: number, cy: number, radius: number, amount: number) {
    const rect = brushRect(cx, cy, radius + 3);
    if (!rect) return null;
    const { h } = this.terrain;
    const { sea } = this.settings;
    const w = rect.x1 - rect.x0;
    const rows = rect.y1 - rect.y0;
    if (w < 3 || rows < 3) return null;
    const win = this.window;
    for (let y = 0; y < rows; y++) {
      const src = (rect.y0 + y) * N + rect.x0;
      win.set(h.subarray(src, src + w), y * w);
    }
    computeFlow(win, w, rows, sea, this.brushFlow, this.salt++);
    streamPowerStep(win, w, sea, this.brushFlow, amount);
    thermalStep(win, w, rows, TALUS, 0.5, this.delta);
    const inv = 1 / (radius * radius);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < w; x++) {
        const dx = rect.x0 + x - cx;
        const dy = rect.y0 + y - cy;
        const f = falloff((dx * dx + dy * dy) * inv);
        if (f === 0) continue;
        const i = (rect.y0 + y) * N + rect.x0 + x;
        h[i] += (win[y * w + x] - h[i]) * Math.min(1, f * 1.5);
      }
    }
    return rect;
  }

  private refreshHydrology() {
    computeFlow(this.terrain.h, N, N, this.settings.sea, this.flow);
    this.drawHydrology();
    this.hydroDirty = false;
    this.hydroTime = performance.now();
  }

  private drawHydrology() {
    const { h } = this.terrain;
    const { sea } = this.settings;
    computeLakes(h, N, N, sea, this.flow, this.lakes, this.stack);
    this.renderer.setLakes(this.lakes);
    drawRivers(
      this.riverCtx,
      RIVER_SIZE,
      h,
      N,
      sea,
      this.flow,
      this.lakes,
      this.riverScratch,
    );
    this.renderer.setRivers(this.riverCanvas);
  }

  private strokeStep(now: number) {
    const s = this.stroke;
    if (!s) return;
    const { size, strength, roughness } = this.settings;
    const dt = Math.min(0.05, (now - s.time) / 1000);
    s.time = now;
    if (dt <= 0) return;

    const dist = Math.hypot(s.x - s.lastX, s.y - s.lastY);
    const steps = Math.max(1, Math.min(40, Math.ceil(dist / (size * 0.3))));
    let dirty: Rect | null = null;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const x = s.lastX + (s.x - s.lastX) * t;
      const y = s.lastY + (s.y - s.lastY) * t;
      const share = dt / steps;
      let rect: Rect | null;
      if (s.tool === "erode") {
        rect = this.erodeDab(x, y, size, (0.3 + strength * 3) * share);
      } else {
        const amount =
          s.tool === "raise" || s.tool === "lower"
            ? (0.03 + strength * strength * 0.5) * share
            : (1 + strength * 14) * share;
        rect = dab(
          this.terrain,
          s.tool,
          x,
          y,
          size,
          amount,
          roughness,
          s.target,
        );
      }
      if (rect) {
        dirty = dirty
          ? {
              x0: Math.min(dirty.x0, rect.x0),
              y0: Math.min(dirty.y0, rect.y0),
              x1: Math.max(dirty.x1, rect.x1),
              y1: Math.max(dirty.y1, rect.y1),
            }
          : rect;
      }
    }
    s.lastX = s.x;
    s.lastY = s.y;
    if (dirty) {
      this.renderer.setHeight(this.terrain.h, dirty);
      this.hydroDirty = true;
    }
  }

  // ---- Frame loop ------------------------------------------------------

  private requestFrame() {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    if (this.erodeLeft > 0) this.erosionStep();
    this.strokeStep(now);

    // Rivers and lakes are too slow to redo every frame of a stroke, so
    // they catch up a few times a second and once more when it ends.
    if (
      this.hydroDirty &&
      this.erodeLeft === 0 &&
      (!this.stroke || now - this.hydroTime > HYDRO_INTERVAL_MS)
    ) {
      this.refreshHydrology();
    }

    this.renderer.draw(
      {
        x: this.view.x * this.dpr,
        y: this.view.y * this.dpr,
        size: this.view.size * this.dpr,
      },
      this.settings,
    );
    if (this.stroke || this.erodeLeft > 0 || this.hydroDirty) {
      this.requestFrame();
    }
  };

  // ---- View ------------------------------------------------------------

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.width = rect.width;
    this.height = rect.height;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    if (!this.viewTouched) this.fitView();
    // Draw now rather than next frame so the canvas never shows blank.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.tick(performance.now());
  }

  private fitView() {
    const margin = Math.min(this.width, this.height) > 520 ? 24 : 8;
    const size = Math.max(64, Math.min(this.width, this.height) - margin * 2);
    this.view = {
      x: (this.width - size) / 2,
      y: (this.height - size) / 2,
      size,
    };
  }

  private zoomAt(x: number, y: number, factor: number) {
    const fit = Math.min(this.width, this.height);
    const size = Math.min(
      fit * 16,
      Math.max(fit * 0.4, this.view.size * factor),
    );
    const k = size / this.view.size;
    this.view = {
      x: x - (x - this.view.x) * k,
      y: y - (y - this.view.y) * k,
      size,
    };
    this.viewTouched = true;
    this.updateCursor();
    this.requestFrame();
  }

  private local(e: PointerEvent | WheelEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  /** Canvas position to grid cell coordinates. */
  private toCell(p: { x: number; y: number }) {
    return {
      x: ((p.x - this.view.x) / this.view.size) * N - 0.5,
      y: ((p.y - this.view.y) / this.view.size) * N - 0.5,
    };
  }

  private heightAt(cx: number, cy: number) {
    const x = Math.round(cx);
    const y = Math.round(cy);
    if (x < 0 || y < 0 || x >= N || y >= N) return null;
    return this.terrain.h[y * N + x];
  }

  private updateCursor() {
    const p = this.hover;
    const show = p && !this.panning && !this.pinch && !this.panKey;
    this.cursor.style.display = show ? "block" : "none";
    if (!p || !show) return;
    const d = ((this.settings.size * 2) / N) * this.view.size;
    this.cursor.style.width = `${d}px`;
    this.cursor.style.height = `${d}px`;
    this.cursor.style.transform = `translate(${p.x - d / 2}px, ${p.y - d / 2}px)`;
  }

  private updateHover(p: { x: number; y: number } | null) {
    if (!p) {
      this.callbacks.onHover("");
      return;
    }
    const cell = this.toCell(p);
    const h = this.heightAt(cell.x, cell.y);
    if (h === null) {
      this.callbacks.onHover("");
      return;
    }
    const metres = Math.round(((h - this.settings.sea) * METRES) / 10) * 10;
    this.callbacks.onHover(
      metres < 0
        ? `${(-metres).toLocaleString()} m deep`
        : `${metres.toLocaleString()} m`,
    );
  }

  // ---- Input -----------------------------------------------------------

  private onPointerDown = (e: PointerEvent) => {
    const p = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, p);

    if (this.pointers.size === 2) {
      // A second finger turns the gesture into pan and zoom. Whatever the
      // first finger painted in the meantime is taken back.
      if (this.stroke) {
        this.stroke = null;
        const snapshot = this.undoStack.pop();
        if (snapshot) {
          this.terrain.h.set(snapshot);
          this.afterEdit();
          this.emitStatus();
        }
      }
      this.panning = null;
      const [a, b] = [...this.pointers.values()];
      this.pinch = {
        distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        viewX: this.view.x,
        viewY: this.view.y,
        viewSize: this.view.size,
      };
      this.updateCursor();
      return;
    }
    if (this.pointers.size > 2) return;

    if (e.button !== 0 || this.panKey) {
      this.panning = p;
      this.canvas.style.cursor = "grabbing";
      this.updateCursor();
      return;
    }
    if (this.erodeLeft > 0) return;

    this.hover = e.pointerType === "touch" ? null : p;
    const cell = this.toCell(p);
    const { tool, size, strength } = this.settings;
    if (tool === "stamp") {
      if (!brushRect(cell.x, cell.y, size)) return;
      this.pushUndo();
      const rect = stamp(
        this.terrain,
        this.settings.stamp,
        cell.x,
        cell.y,
        size,
        strength,
      );
      if (rect) this.renderer.setHeight(this.terrain.h, rect);
      this.hydroDirty = true;
      this.hydroTime = 0;
      this.requestFrame();
      return;
    }

    this.pushUndo();
    this.stroke = {
      tool,
      lastX: cell.x,
      lastY: cell.y,
      x: cell.x,
      y: cell.y,
      target: this.heightAt(cell.x, cell.y) ?? this.settings.sea,
      time: performance.now() - 16,
    };
    this.requestFrame();
  };

  private onPointerMove = (e: PointerEvent) => {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);

    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const pinch = this.pinch;
      const fit = Math.min(this.width, this.height);
      const wanted =
        (pinch.viewSize * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance;
      const size = Math.min(fit * 16, Math.max(fit * 0.4, wanted));
      const k = size / pinch.viewSize;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      this.view = {
        x: midX - (pinch.midX - pinch.viewX) * k,
        y: midY - (pinch.midY - pinch.viewY) * k,
        size,
      };
      this.viewTouched = true;
      this.requestFrame();
      return;
    }

    if (this.panning) {
      this.view.x += p.x - this.panning.x;
      this.view.y += p.y - this.panning.y;
      this.panning = p;
      this.viewTouched = true;
      this.requestFrame();
      return;
    }

    if (e.pointerType !== "touch") {
      this.hover = p;
      this.updateCursor();
    }
    this.updateHover(p);
    if (this.stroke) {
      const cell = this.toCell(p);
      this.stroke.x = cell.x;
      this.stroke.y = cell.y;
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    if (this.panning) {
      this.panning = null;
      this.canvas.style.cursor = this.panKey ? "grab" : "";
      this.updateCursor();
      return;
    }
    if (this.stroke) {
      this.stroke = null;
      this.hydroDirty = true;
      this.hydroTime = 0;
      this.requestFrame();
    }
  };

  private onPointerLeave = () => {
    this.hover = null;
    this.updateCursor();
    this.updateHover(null);
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.local(e);
    // Pinch on a trackpad arrives as a wheel event with ctrlKey set and
    // small deltas, so it gets a higher rate.
    const rate = e.ctrlKey ? 0.012 : e.deltaMode === 1 ? 0.05 : 0.0018;
    this.zoomAt(p.x, p.y, Math.exp(-e.deltaY * rate));
  };
}
