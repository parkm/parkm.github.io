import {
  computeFlow,
  computeLakes,
  createFlow,
  creepStep,
  limitSlopes,
  relaxEdges,
  streamPowerStep,
  thermalStep,
} from "./erosion";
import { buildDetail, generate } from "./generate";
import { N, resample, talusFor } from "./grid";
import { createRiverScratch, drawRivers } from "./rivers";
import type { SimRequest, SimResponse } from "./sim";

/** Stream power strength for one erosion step. */
const ERODE_K = 0.05;
/** New maps are mostly eroded on a coarse grid, then finished at full size. */
const COARSE = 512;
const FINE_SHARE = 0.3;
/** River mask size while erosion is still running. */
const DRAFT_RIVERS = 2048;

const flow = createFlow(N * N);
const scratch = new Float32Array(N * N);
const stack = new Int32Array(N * N);
const riverScratch = createRiverScratch(N * N);
const canvas = new OffscreenCanvas(1, 1);
const ctx = canvas.getContext("2d")!;

let running = 0;

const send = (message: SimResponse, transfer: Transferable[]) =>
  self.postMessage(message, { transfer });

/** Let queued messages in, so a stop request is seen between steps. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

function sendHydrology(
  h: Float32Array,
  sea: number,
  riverShare: number,
  size: number,
  job: number | null,
) {
  const lakes = new Float32Array(N * N);
  computeLakes(h, N, N, sea, flow, lakes, stack);
  if (canvas.width !== size) canvas.width = canvas.height = size;
  drawRivers(ctx, size, h, N, sea, flow, lakes, riverScratch, riverShare);
  const rivers = canvas.transferToImageBitmap();
  const area = flow.area.slice();
  send({ type: "hydrology", job, lakes, area, rivers }, [
    lakes.buffer,
    area.buffer,
    rivers,
  ]);
}

function step(
  h: Float32Array,
  w: number,
  sea: number,
  talus: number,
  salt: number,
) {
  computeFlow(h, w, w, sea, flow, salt);
  streamPowerStep(h, w, sea, flow, ERODE_K);
  thermalStep(h, w, w, talus, 0.5, scratch);
  creepStep(h, w, w, sea, 0.12, scratch);
  limitSlopes(h, w, w, sea, talus, flow);
  relaxEdges(h, w, w);
}

function sendTerrain(
  job: number,
  h: Float32Array,
  progress: number,
  done: boolean,
  detail?: Float32Array,
) {
  const copy = h.slice();
  const transfer: Transferable[] = [copy.buffer];
  if (detail) transfer.push(detail.buffer as ArrayBuffer);
  send({ type: "terrain", job, h: copy, detail, progress, done }, transfer);
}

async function erode(request: Extract<SimRequest, { type: "erode" }>) {
  const { job, h, sea, steps, talus, riverShare } = request;
  running = job;
  for (let i = 1; i <= steps; i++) {
    step(h, N, sea, talus, i);
    if (i % 4 === 0 && i < steps) {
      sendHydrology(h, sea, riverShare, DRAFT_RIVERS, job);
    }
    sendTerrain(job, h, i / steps, i === steps);
    await breathe();
    if (running !== job) return;
  }
}

async function create(request: Extract<SimRequest, { type: "generate" }>) {
  const { job, recipe, steps, maxSlope, riverShare } = request;
  const { sea, mapKm, seed } = recipe;
  running = job;
  const detail = buildDetail(seed, N);
  if (recipe.preset === "blank" || steps === 0) {
    sendTerrain(job, generate(recipe, N), 1, true, detail);
    return;
  }

  const fine = Math.max(1, Math.round(steps * FINE_SHARE));
  const coarse = steps - fine;
  const draft = generate(recipe, COARSE);
  sendTerrain(job, resample(draft, N, COARSE), 0, false, detail.slice());
  const coarseTalus = talusFor(maxSlope, mapKm, COARSE);
  for (let i = 1; i <= coarse; i++) {
    step(draft, COARSE, sea, coarseTalus, i);
    if (i % 3 === 0) {
      sendTerrain(job, resample(draft, N, COARSE), i / steps, false);
    }
    await breathe();
    if (running !== job) return;
  }

  // The finer grid can hold detail the coarse one couldn't.
  const h = resample(draft, N, COARSE);
  for (let i = 0; i < h.length; i++) {
    if (h[i] > sea) {
      h[i] += (detail[i] - 1) * Math.min(0.006, (h[i] - sea) * 0.1);
    }
  }
  const talus = talusFor(maxSlope, mapKm);
  for (let i = 1; i <= fine; i++) {
    step(h, N, sea, talus, coarse + i);
    if (i % 4 === 1 && i < fine) {
      sendHydrology(h, sea, riverShare, DRAFT_RIVERS, job);
    }
    sendTerrain(job, h, (coarse + i) / steps, i === fine);
    await breathe();
    if (running !== job) return;
  }
}

self.onmessage = ({ data }: MessageEvent<SimRequest>) => {
  if (data.type === "stop") {
    running = 0;
  } else if (data.type === "hydrology") {
    computeFlow(data.h, N, N, data.sea, flow);
    sendHydrology(data.h, data.sea, data.riverShare, data.riverSize, null);
  } else if (data.type === "erode") {
    void erode(data);
  } else {
    void create(data);
  }
};
