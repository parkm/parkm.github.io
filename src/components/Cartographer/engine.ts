import {
  computeFlow,
  createFlow,
  streamPowerStep,
  thermalStep,
} from "./erosion";
import {
  heightmapPng,
  heightmapRaw,
  readHeightmap,
  splatmapPng,
} from "./exporters";
import type { Recipe } from "./generate";
import {
  FULL,
  METRES,
  N,
  cellMetres,
  sampleGrid,
  talusFor,
  unionRect,
  type Rect,
} from "./grid";
import { History } from "./history";
import { measureLine, type Profile } from "./measure";
import { drawLabels, drawMeasure, findSummits, type Summit } from "./overlay";
import { Renderer, type DrawOptions, type MapStyle } from "./renderer";
import type { SimRequest, SimResponse } from "./sim";
import {
  brushRect,
  dab,
  falloff,
  stamp,
  type BrushTool,
  type StampKind,
  type Terrain,
} from "./terrain";
import { Viewport, type Point } from "./viewport";

export type Tool = BrushTool | "erode" | "stamp" | "measure" | "pan";

export interface Settings {
  tool: Tool;
  /** Brush radius in grid cells. */
  size: number;
  /** 0..1 */
  strength: number;
  /** 0..1, share of the brush that gets the full effect. */
  hardness: number;
  /** 0..1, how much the raise and lower brushes follow the noise field. */
  roughness: number;
  /** Metres above sea level to flatten to, or null to use the stroke start. */
  level: number | null;
  stamp: StampKind;
  /** Metres. */
  stampHeight: number;
  /** Sea level as a height in 0..1. */
  sea: number;
  /** Width of the map on the ground. */
  mapKm: number;
  erosionSteps: number;
  /** Degrees. Erosion crumbles slopes steeper than this. */
  maxSlope: number;
  style: MapStyle;
  contours: boolean;
  /** Metres between contours, or 0 to pick from the zoom level. */
  interval: number;
  labels: boolean;
  rivers: boolean;
  /** Share of the map that must drain through a point to start a river. */
  riverShare: number;
  azimuth: number;
  altitude: number;
  relief: number;
}

export interface Status {
  canUndo: boolean;
  canRedo: boolean;
  /** A whole-map job in the worker, with progress in 0..1. */
  job: { kind: "generate" | "erode"; progress: number } | null;
}

export interface Scale {
  metresPerPixel: number;
  interval: number;
}

export interface Callbacks {
  onStatus(status: Status): void;
  onHover(text: string): void;
  onScale(scale: Scale): void;
  onProfile(profile: Profile | null): void;
  /** Settings changed from the map, by a modifier key or the wheel. */
  onSettings(patch: Partial<Settings>): void;
  onError(message: string): void;
}

export const MIN_SIZE = 4;
export const MAX_SIZE = 240;
export const IMAGE_SIZE = 2048;
const IMAGE_SCALE = 1.5;
const GRAB_PX = 14;
const INTERVALS = [5, 10, 20, 50, 100, 200, 500];

interface Stroke {
  tool: BrushTool | "erode";
  from: Point;
  /** Positions the pointer has passed since the last frame. */
  path: Point[];
  target: number;
  pressure: number;
  time: number;
  touched: Rect | null;
}

interface Placement {
  seed: number;
  touched: Rect | null;
}

export class Engine {
  private terrain: Terrain = {
    h: new Float32Array(N * N),
    detail: new Float32Array(N * N).fill(1),
  };
  private lakes: Float32Array = new Float32Array(N * N).fill(-1);
  private area: Float32Array = new Float32Array(N * N);
  private summits: Summit[] = [];
  private history = new History();
  private renderer: Renderer;
  private overlayCtx: CanvasRenderingContext2D;

  private brushFlow = createFlow((2 * MAX_SIZE + 10) ** 2);
  private brushWindow = new Float32Array((2 * MAX_SIZE + 10) ** 2);
  private brushDelta = new Float32Array((2 * MAX_SIZE + 10) ** 2);
  private salt = 1;

  private worker: Worker;
  private jobId = 0;
  private job: Status["job"] = null;
  private hydroDirty = false;
  private hydroPending = false;
  private settledWaiters: (() => void)[] = [];

  private view = new Viewport();
  private dpr = 1;
  private scale: Scale = { metresPerPixel: 0, interval: 0 };

  private pointers = new Map<number, Point>();
  private stroke: Stroke | null = null;
  private placement: Placement | null = null;
  private panning: Point | null = null;
  private pinch: { distance: number; mid: Point } | null = null;
  private panKey = false;
  private hover: Point | null = null;
  private line: { a: Point; b: Point } | null = null;
  private dragging: "a" | "b" | null = null;
  private marker: number | null = null;

  private frame = 0;
  private destroyed = false;
  private resizeObserver: ResizeObserver;
  private abort = new AbortController();

  constructor(
    private canvas: HTMLCanvasElement,
    private overlay: HTMLCanvasElement,
    private cursor: HTMLElement,
    private settings: Settings,
    private callbacks: Callbacks,
  ) {
    this.renderer = new Renderer(canvas);
    this.overlayCtx = overlay.getContext("2d")!;
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = this.onSim;
    this.worker.onerror = () =>
      callbacks.onError(
        "The terrain simulation stopped working. Try reloading.",
      );
    this.terrain.h.fill(Math.max(0, settings.sea - 0.04));
    this.renderer.setHeight(this.terrain.h);
    this.renderer.setLakes(this.lakes);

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
    this.updateCursor();
  }

  destroy() {
    this.destroyed = true;
    this.abort.abort();
    this.resizeObserver.disconnect();
    cancelAnimationFrame(this.frame);
    this.worker.terminate();
    this.renderer.dispose();
  }

  // ---- Settings and commands ------------------------------------------

  setSettings(next: Settings) {
    const prev = this.settings;
    this.settings = next;
    if (next.sea !== prev.sea || next.riverShare !== prev.riverShare) {
      this.hydroDirty = true;
    }
    if (next.sea !== prev.sea || next.mapKm !== prev.mapKm) this.updateLine();
    if (next.tool !== prev.tool) this.setLine(null);
    this.updateCursor();
    this.updateHover();
    this.requestFrame();
  }

  setPanKey(down: boolean) {
    this.panKey = down;
    this.updateCursor();
  }

  /** Replace the map. Pass `record: false` for the first map of a session. */
  newMap(recipe: Omit<Recipe, "sea" | "mapKm">, record = true) {
    this.finishEdit();
    this.cancelJob();
    if (record) this.recordAll();
    const { sea, mapKm, maxSlope, riverShare } = this.settings;
    this.startJob("generate", {
      type: "generate",
      job: ++this.jobId,
      recipe: { ...recipe, sea, mapKm },
      steps: 30,
      maxSlope,
      riverShare,
    });
  }

  /** Run erosion over the whole map. */
  erode() {
    if (this.job) return;
    this.finishEdit();
    this.recordAll();
    const { sea, mapKm, maxSlope, riverShare, erosionSteps } = this.settings;
    this.startJob("erode", {
      type: "erode",
      job: ++this.jobId,
      h: this.terrain.h.slice(),
      sea,
      steps: erosionSteps,
      talus: talusFor(maxSlope, mapKm),
      riverShare,
    });
  }

  /** Stop the running job and keep the map as it is now. */
  stopJob() {
    this.cancelJob();
    this.hydroDirty = true;
    this.emitStatus();
    this.requestFrame();
  }

  undo() {
    this.step(() => this.history.undo(this.terrain.h));
  }

  redo() {
    this.step(() => this.history.redo(this.terrain.h));
  }

  resetView() {
    this.view.fit();
    this.viewChanged();
  }

  zoom(factor: number) {
    const { width, height } = this.view;
    this.view.zoomAt({ x: width / 2, y: height / 2 }, factor);
    this.viewChanged();
  }

  pan(dx: number, dy: number) {
    this.view.pan(dx, dy);
    this.viewChanged();
  }

  clearLine() {
    this.setLine(null);
  }

  /** Mark a point along the measured line, as a share of its length. */
  setMarker(t: number | null) {
    this.marker = t;
    this.requestFrame();
  }

  exportHeightmap(size: number, format: "png" | "raw") {
    return format === "raw"
      ? heightmapRaw(this.terrain.h, size)
      : heightmapPng(this.terrain.h, size);
  }

  exportSplatmap(size: number) {
    const { sea, mapKm } = this.settings;
    return splatmapPng(this.terrain.h, size, sea, mapKm);
  }

  async exportImage(): Promise<Blob> {
    await this.settled();
    const size = IMAGE_SIZE;
    const options = this.drawOptions();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const pixels = this.renderer.renderImage(size, IMAGE_SCALE, options);
    ctx.putImageData(new ImageData(pixels, size, size), 0, 0);
    this.drawLabels(ctx, { x: 0, y: 0, size, scale: IMAGE_SCALE }, size, size);
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Couldn't save the image.")),
        "image/png",
      ),
    );
  }

  async importHeightmap(file: File) {
    const heights = await readHeightmap(file);
    if (this.destroyed) return;
    this.finishEdit();
    this.cancelJob();
    this.recordAll();
    this.terrain.h.set(heights);
    this.changed(FULL);
    this.emitStatus();
  }

  // ---- History ---------------------------------------------------------

  private recordAll() {
    this.history.begin(this.terrain.h);
    this.history.commit(FULL);
  }

  private step(move: () => Rect | null) {
    this.finishEdit();
    this.cancelJob();
    const rect = move();
    if (rect) this.changed(rect);
    this.hydroDirty = true;
    this.requestFrame();
    this.emitStatus();
  }

  /** End any stroke or stamp in progress and make it one undo step. */
  private finishEdit() {
    if (this.stroke) this.strokeStep(performance.now());
    const edit = this.stroke ?? this.placement;
    if (!edit) return;
    this.stroke = null;
    this.placement = null;
    if (edit.touched) this.history.commit(edit.touched);
    this.hydroDirty = true;
    this.requestFrame();
    this.emitStatus();
  }

  /** Take back the stroke or stamp in progress. */
  private cancelEdit() {
    const edit = this.stroke ?? this.placement;
    this.stroke = null;
    this.placement = null;
    if (!edit?.touched) return;
    this.history.restore(this.terrain.h, edit.touched);
    this.changed(edit.touched);
  }

  private emitStatus() {
    this.callbacks.onStatus({
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      job: this.job,
    });
  }

  // ---- Simulation ------------------------------------------------------

  private post(message: SimRequest) {
    const h = "h" in message ? [message.h.buffer as ArrayBuffer] : [];
    this.worker.postMessage(message, h);
  }

  private startJob(
    kind: "generate" | "erode",
    message: Extract<SimRequest, { job: number }>,
  ) {
    this.job = { kind, progress: 0 };
    this.post(message);
    this.emitStatus();
    this.updateCursor();
  }

  private cancelJob() {
    if (!this.job) return;
    this.job = null;
    this.jobId++;
    this.post({ type: "stop" });
    this.updateCursor();
  }

  private onSim = ({ data }: MessageEvent<SimResponse>) => {
    if (data.type === "hydrology") {
      if (data.job === null) this.hydroPending = false;
      else if (data.job !== this.jobId) {
        data.rivers.close();
        return;
      }
      this.lakes = data.lakes;
      this.area = data.area;
      this.renderer.setLakes(data.lakes);
      this.renderer.setRivers(data.rivers);
      data.rivers.close();
      this.summits = findSummits(this.terrain.h, this.settings.sea);
      this.updateHover();
      this.requestFrame();
      return;
    }
    if (data.job !== this.jobId || !this.job) return;
    this.terrain.h.set(data.h);
    if (data.detail) this.terrain.detail = data.detail;
    this.job = data.done ? null : { ...this.job, progress: data.progress };
    this.changed(FULL);
    this.emitStatus();
    if (data.done) this.updateCursor();
  };

  /** Call after heights inside `rect` have changed. */
  private changed(rect: Rect) {
    this.renderer.setHeight(this.terrain.h, rect);
    this.hydroDirty = true;
    if (rect === FULL) {
      this.summits = findSummits(this.terrain.h, this.settings.sea);
    }
    this.updateLine();
    this.updateHover();
    this.requestFrame();
  }

  /** Rivers and lakes follow edits as fast as the worker can redo them. */
  private updateHydrology() {
    if (this.job || this.hydroPending) return;
    if (!this.hydroDirty) {
      this.settledWaiters.splice(0).forEach((resolve) => resolve());
      return;
    }
    this.hydroDirty = false;
    this.hydroPending = true;
    this.post({
      type: "hydrology",
      h: this.terrain.h.slice(),
      sea: this.settings.sea,
      riverShare: this.settings.riverShare,
      riverSize: this.stroke ? 2048 : this.renderer.riverSize,
    });
    // Once the stroke ends, redo it with the full-size river mask.
    if (this.stroke) this.hydroDirty = true;
  }

  /** Resolves when rivers and lakes match the terrain. */
  private settled() {
    return new Promise<void>((resolve) => {
      this.settledWaiters.push(resolve);
      this.requestFrame();
    });
  }

  /** Erosion limited to the brush: route water inside a window around it. */
  private erodeDab(p: Point, amount: number) {
    const { size, sea, hardness, maxSlope, mapKm } = this.settings;
    const rect = brushRect(p.x, p.y, size + 3);
    if (!rect) return null;
    const { h } = this.terrain;
    const w = rect.x1 - rect.x0;
    const rows = rect.y1 - rect.y0;
    if (w < 3 || rows < 3) return null;
    const win = this.brushWindow;
    for (let y = 0; y < rows; y++) {
      const src = (rect.y0 + y) * N + rect.x0;
      win.set(h.subarray(src, src + w), y * w);
    }
    computeFlow(win, w, rows, sea, this.brushFlow, this.salt++);
    streamPowerStep(win, w, sea, this.brushFlow, amount);
    const talus = talusFor(maxSlope, mapKm);
    thermalStep(win, w, rows, talus, 0.5, this.brushDelta);
    const inv = 1 / (size * size);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < w; x++) {
        const dx = rect.x0 + x - p.x;
        const dy = rect.y0 + y - p.y;
        const f = falloff((dx * dx + dy * dy) * inv, hardness);
        if (f === 0) continue;
        const i = (rect.y0 + y) * N + rect.x0 + x;
        h[i] += (win[y * w + x] - h[i]) * Math.min(1, f * 1.5);
      }
    }
    return rect;
  }

  private strokeStep(now: number) {
    const s = this.stroke;
    if (!s) return;
    const { size, strength, hardness, roughness } = this.settings;
    const dt = Math.min(0.05, (now - s.time) / 1000);
    if (dt <= 0) return;
    s.time = now;

    // Spread this frame's effect evenly along the path the pointer took.
    const points = [s.from, ...s.path];
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      length += Math.hypot(
        points[i].x - points[i - 1].x,
        points[i].y - points[i - 1].y,
      );
    }
    const most = s.tool === "erode" ? (size > 100 ? 1 : 3) : 48;
    const steps = Math.max(1, Math.min(most, Math.ceil(length / (size * 0.2))));
    const share = (dt / steps) * s.pressure;
    let dirty: Rect | null = null;
    let leg = 1;
    let walked = 0;
    for (let k = 1; k <= steps; k++) {
      const goal = (length * k) / steps;
      let at = points[points.length - 1];
      for (; leg < points.length; leg++) {
        const a = points[leg - 1];
        const b = points[leg];
        const run = Math.hypot(b.x - a.x, b.y - a.y);
        if (walked + run >= goal && run > 0) {
          const t = (goal - walked) / run;
          at = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          break;
        }
        walked += run;
      }
      let rect: Rect | null;
      if (s.tool === "erode") {
        rect = this.erodeDab(at, (0.3 + strength * 3) * share);
      } else {
        const builds = s.tool === "raise" || s.tool === "lower";
        rect = dab(this.terrain, s.tool, {
          ...at,
          radius: size,
          hardness,
          roughness,
          target: s.target,
          amount: builds
            ? (0.01 + strength * strength * 0.55) * share
            : (1 + strength * (s.tool === "smooth" ? 28 : 14)) * share,
        });
      }
      dirty = unionRect(dirty, rect);
    }
    s.from = points[points.length - 1];
    s.path = [];
    if (dirty) {
      s.touched = unionRect(s.touched, dirty);
      this.changed(dirty);
    }
  }

  /** Put the stamp under the pointer, moving it if it is already down. */
  private placeStamp(p: Point) {
    const place = this.placement;
    if (!place) return;
    const { h } = this.terrain;
    const { stamp: kind, size, stampHeight } = this.settings;
    const old = place.touched;
    if (old) this.history.restore(h, old);
    place.touched = stamp(
      this.terrain,
      kind,
      p.x,
      p.y,
      size,
      stampHeight,
      place.seed,
    );
    const dirty = unionRect(old, place.touched);
    if (dirty) this.changed(dirty);
  }

  // ---- Measuring -------------------------------------------------------

  private setLine(line: { a: Point; b: Point } | null) {
    if (!line && !this.line) return;
    this.line = line;
    this.marker = null;
    this.updateLine();
    this.requestFrame();
  }

  private updateLine() {
    const { line, settings } = this;
    if (!line) {
      this.callbacks.onProfile(null);
      return;
    }
    this.callbacks.onProfile(
      measureLine(
        this.terrain.h,
        line.a,
        line.b,
        settings.sea,
        cellMetres(settings.mapKm),
      ),
    );
  }

  private toScreen(p: Point): Point {
    const k = this.view.size / (N - 1);
    return { x: this.view.x + p.x * k, y: this.view.y + p.y * k };
  }

  // ---- Drawing ---------------------------------------------------------

  private requestFrame() {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(this.tick);
  }

  private drawOptions(): DrawOptions {
    const { settings } = this;
    return {
      ...settings,
      interval: this.scale.interval,
      cellMetres: cellMetres(settings.mapKm),
    };
  }

  private drawLabels(
    ctx: CanvasRenderingContext2D,
    view: { x: number; y: number; size: number; scale: number },
    width: number,
    height: number,
  ) {
    const { style, sea, contours, labels } = this.settings;
    if (!labels || style === "height") return;
    const { interval } = this.scale;
    drawLabels(
      ctx,
      view,
      width,
      height,
      this.terrain.h,
      this.lakes,
      this.summits,
      { style, sea, interval, contours },
    );
  }

  private tick = (now: number) => {
    this.frame = 0;
    this.strokeStep(now);
    this.updateHydrology();
    this.updateScale();

    const { dpr, overlay, overlayCtx } = this;
    const view = {
      x: this.view.x * dpr,
      y: this.view.y * dpr,
      size: this.view.size * dpr,
      scale: dpr,
    };
    this.renderer.draw(view, this.drawOptions());

    overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
    this.drawLabels(overlayCtx, view, overlay.width, overlay.height);
    if (this.line) {
      const { a, b } = this.line;
      const t = this.marker;
      const device = (p: Point) => {
        const s = this.toScreen(p);
        return { x: s.x * dpr, y: s.y * dpr };
      };
      const marker =
        t === null
          ? null
          : device({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      drawMeasure(overlayCtx, device(a), device(b), marker, dpr);
    }
    if (this.stroke) this.requestFrame();
  };

  /** Work out the contour interval and tell the scale bar if it changed. */
  private updateScale() {
    const { mapKm, interval } = this.settings;
    const metresPerPixel = (mapKm * 1000) / this.view.size;
    const chosen =
      interval ||
      (INTERVALS.find((v) => v >= metresPerPixel * 4) ??
        INTERVALS[INTERVALS.length - 1]);
    if (
      metresPerPixel === this.scale.metresPerPixel &&
      chosen === this.scale.interval
    ) {
      return;
    }
    this.scale = { metresPerPixel, interval: chosen };
    this.callbacks.onScale(this.scale);
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.view.resize(rect.width, rect.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const canvas of [this.canvas, this.overlay]) {
      canvas.width = Math.round(rect.width * this.dpr);
      canvas.height = Math.round(rect.height * this.dpr);
    }
    // Draw now rather than next frame so the canvas never shows blank.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.tick(performance.now());
  }

  private viewChanged() {
    this.updateCursor();
    this.updateHover();
    this.requestFrame();
  }

  private updateCursor() {
    const { size, hardness, tool } = this.settings;
    const pans = this.panKey || tool === "pan";
    const paints = !pans && tool !== "measure";
    this.canvas.style.cursor = this.panning
      ? "grabbing"
      : pans
        ? "grab"
        : this.job && paints
          ? "progress"
          : "crosshair";
    const p = this.hover;
    const show = p && paints && !this.panning && !this.pinch && !this.job;
    this.cursor.style.display = show ? "block" : "none";
    if (!show) return;
    const d = ((size * 2) / (N - 1)) * this.view.size;
    this.cursor.style.width = `${d}px`;
    this.cursor.style.height = `${d}px`;
    this.cursor.style.transform = `translate(${p.x - d / 2}px, ${p.y - d / 2}px)`;
    this.cursor.style.setProperty(
      "--core",
      tool === "stamp" ? "0" : `${hardness}`,
    );
  }

  private updateHover() {
    this.callbacks.onHover(this.hover ? this.describe(this.hover) : "");
  }

  private describe(p: Point) {
    const at = this.view.toGrid(p);
    if (at.x < 0 || at.y < 0 || at.x > N - 1 || at.y > N - 1) return "";
    const { sea, mapKm, rivers, riverShare } = this.settings;
    const cell = cellMetres(mapKm);
    const s = sampleGrid(this.terrain.h, at.x, at.y);
    const metres = Math.round((s.h - sea) * METRES);
    const km = (v: number) => ((v * cell) / 1000).toFixed(2);
    const place = `${km(at.x)} km E, ${km(at.y)} km S`;
    if (s.h < sea) {
      return `${(-metres).toLocaleString()} m below sea level · ${place}`;
    }
    const slope =
      (Math.atan((Math.hypot(s.gx, s.gy) * METRES) / cell) * 180) / Math.PI;
    const parts = [
      `${metres.toLocaleString()} m`,
      `${slope.toFixed(0)}° slope`,
      place,
    ];
    const near = Math.round(at.y) * N + Math.round(at.x);
    if (this.lakes[near] > s.h) {
      const depth = Math.max(1, Math.round((this.lakes[near] - s.h) * METRES));
      parts.push(`lake, ${depth} m deep`);
    } else if (rivers) {
      const drained = this.drainageNear(at) / (N * N);
      if (drained >= riverShare) {
        const km2 = drained * mapKm * mapKm;
        parts.push(`river draining ${km2.toFixed(km2 < 10 ? 1 : 0)} km²`);
      }
    }
    return parts.join(" · ");
  }

  /** Largest drainage within a few pixels, so thin rivers are easy to hit. */
  private drainageNear(at: Point) {
    const reach = Math.max(1, Math.round((3 * (N - 1)) / this.view.size));
    const cx = Math.round(at.x);
    const cy = Math.round(at.y);
    let most = 0;
    for (let y = cy - reach; y <= cy + reach; y++) {
      for (let x = cx - reach; x <= cx + reach; x++) {
        if (x < 0 || y < 0 || x >= N || y >= N) continue;
        const i = y * N + x;
        if (this.terrain.h[i] >= this.settings.sea) {
          most = Math.max(most, this.area[i]);
        }
      }
    }
    return most;
  }

  // ---- Input -----------------------------------------------------------

  private local(e: PointerEvent | WheelEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private pinchState() {
    const [a, b] = [...this.pointers.values()];
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    };
  }

  private onPointerDown = (e: PointerEvent) => {
    // Give the keyboard back to the map after using a button or field.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const p = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, p);

    if (this.pointers.size === 2) {
      // A second finger turns the gesture into pan and zoom. Whatever the
      // first finger painted in the meantime is taken back.
      this.cancelEdit();
      this.panning = null;
      this.dragging = null;
      this.pinch = this.pinchState();
      this.updateCursor();
      return;
    }
    if (this.pointers.size > 2) return;

    const { tool } = this.settings;
    if (e.button !== 0 || this.panKey || tool === "pan") {
      this.panning = p;
      this.updateCursor();
      return;
    }
    this.hover = e.pointerType === "touch" ? null : p;
    const at = this.view.toGrid(p);
    if (tool === "measure") {
      this.grabLine(p, at);
      return;
    }
    if (this.job) return;
    if (tool === "flatten" && e.altKey) {
      if (at.x < 0 || at.y < 0 || at.x > N - 1 || at.y > N - 1) return;
      const { h } = sampleGrid(this.terrain.h, at.x, at.y);
      this.callbacks.onSettings({
        level: Math.round((h - this.settings.sea) * METRES),
      });
      return;
    }

    this.history.begin(this.terrain.h);
    if (tool === "stamp") {
      this.placement = {
        seed: Math.floor(Math.random() * 1e9),
        touched: null,
      };
      this.placeStamp(at);
      return;
    }
    const { level, sea } = this.settings;
    let brush = tool;
    if (e.shiftKey) brush = "smooth";
    else if (e.altKey && tool === "raise") brush = "lower";
    else if (e.altKey && tool === "lower") brush = "raise";
    this.stroke = {
      tool: brush,
      from: at,
      path: [],
      target:
        level === null
          ? sampleGrid(this.terrain.h, at.x, at.y).h
          : Math.min(1, Math.max(0, sea + level / METRES)),
      pressure: 1,
      time: performance.now() - 16,
      touched: null,
    };
    this.setPressure(e);
    this.requestFrame();
  };

  private setPressure(e: PointerEvent) {
    if (this.stroke && e.pointerType === "pen" && e.pressure > 0) {
      this.stroke.pressure = e.pressure * 2;
    }
  }

  /** Pick up an end of the measured line, or start a new one. */
  private grabLine(p: Point, at: Point) {
    const line = this.line;
    if (line) {
      const reach = (q: Point) => {
        const s = this.toScreen(q);
        return Math.hypot(s.x - p.x, s.y - p.y);
      };
      const da = reach(line.a);
      const db = reach(line.b);
      if (Math.min(da, db) < GRAB_PX) {
        this.dragging = da < db ? "a" : "b";
        return;
      }
    }
    const start = onMap(at);
    this.setLine({ a: start, b: start });
    this.dragging = "b";
  }

  private onPointerMove = (e: PointerEvent) => {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);

    if (this.pinch) {
      if (this.pointers.size < 2) return;
      const next = this.pinchState();
      this.view.pan(
        next.mid.x - this.pinch.mid.x,
        next.mid.y - this.pinch.mid.y,
      );
      this.view.zoomAt(next.mid, next.distance / this.pinch.distance);
      this.pinch = next;
      this.viewChanged();
      return;
    }
    if (this.panning) {
      this.view.pan(p.x - this.panning.x, p.y - this.panning.y);
      this.panning = p;
      this.requestFrame();
      return;
    }

    if (e.pointerType !== "touch") {
      this.hover = p;
      this.updateCursor();
    }
    this.updateHover();
    if (this.dragging && this.line) {
      const end = onMap(this.view.toGrid(p));
      this.line = { ...this.line, [this.dragging]: end };
      this.updateLine();
      this.requestFrame();
    } else if (this.placement) {
      this.placeStamp(this.view.toGrid(p));
    } else if (this.stroke) {
      // Browsers merge moves between frames. Ask for all of them so fast
      // curves aren't cut short.
      const events = e.getCoalescedEvents?.() ?? [];
      for (const move of events.length ? events : [e]) {
        this.stroke.path.push(this.view.toGrid(this.local(move)));
      }
      this.setPressure(e);
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size === 0) this.pinch = null;
      return;
    }
    this.panning = null;
    this.dragging = null;
    this.finishEdit();
    this.updateCursor();
  };

  private onPointerLeave = () => {
    this.hover = null;
    this.updateCursor();
    this.updateHover();
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Some systems turn Shift + wheel into a sideways scroll.
    const delta = e.deltaY || e.deltaX;
    // Pinch on a trackpad arrives as a wheel event with ctrlKey set and
    // small deltas, so it gets a higher rate.
    const rate = e.ctrlKey ? 0.012 : e.deltaMode === 1 ? 0.05 : 0.0018;
    const factor = Math.exp(-delta * rate);
    if (e.shiftKey) {
      const size = this.settings.size * factor;
      this.callbacks.onSettings({
        size: Math.min(MAX_SIZE, Math.max(MIN_SIZE, size)),
      });
      return;
    }
    this.view.zoomAt(this.local(e), factor);
    this.viewChanged();
  };
}

const onMap = (p: Point): Point => ({
  x: Math.min(N - 1, Math.max(0, p.x)),
  y: Math.min(N - 1, Math.max(0, p.y)),
});
