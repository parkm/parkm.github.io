import type { Recipe } from "./generate";

/** Messages between the engine and the simulation worker. */
export type SimRequest =
  | {
      type: "hydrology";
      h: Float32Array;
      sea: number;
      riverShare: number;
      riverSize: number;
    }
  | {
      type: "erode";
      job: number;
      h: Float32Array;
      sea: number;
      steps: number;
      talus: number;
      riverShare: number;
    }
  | {
      type: "generate";
      job: number;
      recipe: Recipe;
      steps: number;
      maxSlope: number;
      riverShare: number;
    }
  | { type: "stop" };

export interface Hydrology {
  /** Water level in and just around each lake, -1 elsewhere. */
  lakes: Float32Array;
  /** Grid points draining through each point. */
  area: Float32Array;
  rivers: ImageBitmap;
}

export type SimResponse =
  | ({ type: "hydrology"; job: number | null } & Hydrology)
  | {
      type: "terrain";
      job: number;
      h: Float32Array;
      detail?: Float32Array;
      progress: number;
      done: boolean;
    };
