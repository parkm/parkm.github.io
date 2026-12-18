/** A breath as the app paces it, in seconds. */
export interface Breath {
  in: number;
  out: number;
}

/** One breath as the person showed it, in seconds, with the pauses at each end. */
interface Cycle {
  in: number;
  top: number;
  out: number;
  bottom: number;
}

/** Breathing changes when you start watching it, so the first breath is left out. */
const SETTLING_BREATHS = 1;
const BREATHS_TO_LEARN = 3;
const BREATHS_TO_RELEARN = 3;
/** A hold shorter than this many seconds is a slip, not a breath in. */
const SHORTEST_IN = 0.5;
/** Breaths count toward a rhythm only if they're this close to the typical one. */
const AGREEMENT = 0.3;
const RECENT_BREATHS = 6;

/** Slow breathing is paced no slower than this many breaths a minute. */
const SLOWEST_RATE = 6;
/** The pace never stretches past this multiple of the person's own breath. */
const MAX_STRETCH = 1.2;
/** Breaths a minute taken off per minute of practice. */
const SLOWING_PER_MINUTE = 0.5;
/** Seconds at the person's own pace before any slowing starts. */
const SECONDS_BEFORE_SLOWING = 30;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Tells a breath from a slip of the finger or a long wander off. */
function isBreath(cycle: Cycle): boolean {
  const total = cycle.in + cycle.top + cycle.out + cycle.bottom;
  return (
    cycle.in >= SHORTEST_IN && cycle.out >= 0.5 && total >= 2 && total <= 40
  );
}

/**
 * Learns a comfortable rhythm from the moments a person says their breath
 * turned. All times are in seconds on one clock.
 */
export class RhythmLearner {
  private cycles: Cycle[] = [];
  private settling: number;
  private needed: number;
  private total: number;
  private seen = 0;
  private undo: (() => void) | null = null;
  private inStart: number | null = null;
  private inEnd: number | null = null;
  private outStart: number | null = null;

  /** `first` is the first time this person traces in a visit. */
  constructor(first: boolean) {
    this.settling = first ? SETTLING_BREATHS : 0;
    this.needed = first ? BREATHS_TO_LEARN : BREATHS_TO_RELEARN;
    this.total = this.settling + this.needed;
  }

  /** A breath in began at `at`, after resting since `restedSince`. */
  inhale(at: number, restedSince = at) {
    const before = this.snapshot();
    if (
      this.inStart !== null &&
      this.inEnd !== null &&
      this.outStart !== null
    ) {
      this.add({
        in: this.inEnd - this.inStart,
        top: this.outStart - this.inEnd,
        out: restedSince - this.outStart,
        bottom: at - restedSince,
      });
    }
    this.undo = before;
    this.inStart = at;
    this.inEnd = this.outStart = null;
  }

  /**
   * A breath out began at `at`, after holding since `heldSince`. Returns false
   * if the breath in was too brief to be one, in which case it's forgotten and
   * the breath it cut into carries on.
   */
  exhale(at: number, heldSince = at): boolean {
    if (this.inStart === null) return true;
    if (at - this.inStart < SHORTEST_IN) {
      this.undo?.();
      return false;
    }
    this.undo = null;
    this.inEnd = heldSince;
    this.outStart = at;
    return true;
  }

  private snapshot() {
    const { inStart, inEnd, outStart, settling, seen } = this;
    const cycles = [...this.cycles];
    return () => {
      Object.assign(this, { inStart, inEnd, outStart, settling, seen, cycles });
      this.undo = null;
    };
  }

  /** Forgets the breath in progress, for when the person lets go midway. */
  interrupt() {
    this.inStart = this.inEnd = this.outStart = null;
    this.undo = null;
  }

  private add(cycle: Cycle) {
    if (!isBreath(cycle)) return;
    this.seen++;
    if (this.settling > 0) {
      this.settling--;
      return;
    }
    this.cycles.push(cycle);
    if (this.cycles.length > RECENT_BREATHS) this.cycles.shift();
  }

  /** How far along learning is, from 0 to 1. Only a rhythm completes it. */
  get progress(): number {
    return this.rhythm ? 1 : Math.min(0.9, this.seen / this.total);
  }

  /**
   * The person's rhythm, once enough breaths that agree with each other have
   * been shown. An odd breath out is left out instead of skewing it.
   */
  get rhythm(): Breath | null {
    const length = (c: Cycle) => c.in + c.top + c.out + c.bottom;
    const typical = median(this.cycles.map(length));
    const alike = this.cycles.filter(
      (c) => Math.abs(length(c) - typical) <= typical * AGREEMENT,
    );
    if (alike.length < this.needed) return null;
    const mid = (part: keyof Cycle) => median(alike.map((c) => c[part]));
    // Pauses are folded in so the paced breath keeps the person's own rate
    // without asking for a hold.
    const top = mid("top");
    return {
      in: Math.max(1, mid("in") + top / 2),
      out: Math.max(1, mid("out") + top / 2 + mid("bottom")),
    };
  }
}

/**
 * How the paced breath changes over a session: slower with a longer breath
 * out, slower with even breaths, or kept exactly as the person showed it.
 */
export type Pacing = "longer-out" | "even" | "own";

/** Seconds over which even pacing moves from the person's split to equal. */
const SECONDS_TO_EVEN = 120;

/**
 * The breath to pace after `elapsed` seconds of leading from `base`. It starts
 * as the person's own, then slows a little at a time.
 */
export function ledBreath(
  base: Breath,
  elapsed: number,
  pacing: Pacing = "longer-out",
): Breath {
  if (pacing === "own") return base;

  const baseTotal = base.in + base.out;
  const baseRate = 60 / baseTotal;
  const slowest = Math.min(
    baseRate,
    Math.max(SLOWEST_RATE, baseRate / MAX_STRETCH),
  );
  const led = Math.max(0, elapsed - SECONDS_BEFORE_SLOWING);
  const rate = Math.max(slowest, baseRate - (SLOWING_PER_MINUTE * led) / 60);
  const total = 60 / rate;

  if (pacing === "even") {
    const toward = Math.min(1, led / SECONDS_TO_EVEN);
    const share = base.in / baseTotal;
    const inShare = share + (0.5 - share) * toward;
    return { in: total * inShare, out: total * (1 - inShare) };
  }

  // The breath out takes the extra time until it's twice the breath in.
  const extra = total - baseTotal;
  const outOnly = Math.min(extra, Math.max(0, 2 * base.in - base.out));
  const shared = extra - outOnly;
  return {
    in: base.in + shared / 3,
    out: base.out + outOnly + (shared * 2) / 3,
  };
}
