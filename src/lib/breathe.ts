/** One breath, in seconds. */
export interface Breath {
  in: number;
  out: number;
}

/**
 * How the paced breath changes over a session: slower with a longer breath
 * out, slower with even breaths, or kept exactly as the person showed it.
 */
export type Pacing = "longer-out" | "even" | "own";

/** Breathing changes when you start watching it, so the first breath is left out. */
const SETTLING_BREATHS = 1;
/** Breaths that must agree before the pace carries on by itself. */
const BREATHS_TO_LEARN = 2;
/** A hold shorter than this many seconds is a slip, not a breath in. */
const SHORTEST_IN = 0.5;
/** Breaths count toward a rhythm only if they're this close to the typical one. */
const AGREEMENT = 0.3;
const RECENT_BREATHS = 5;

/** How much longer each breath gets per minute of practice, as a fraction. */
const STRETCH_PER_MINUTE = 0.15;
/** Seconds at the person's own pace before any slowing starts. */
const SECONDS_BEFORE_SLOWING = 30;
/** Seconds the pace is left alone after the person corrects it. */
const SECONDS_AFTER_CORRECTION = 20;
/** The same, when the correction said the pace had become too slow. */
const SECONDS_AFTER_PUSHBACK = 60;
/**
 * How far one hold moves a pace that's already running. Breaths shown one
 * after another are taken as they are, so the pace carries on from the last.
 */
const CORRECTION = 0.6;
/** How far the split between in and out moves each breath, as a share of it. */
const SPLIT = 0.008;

const TYPICAL: Breath = { in: 2, out: 3 };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

const length = (breath: Breath) => breath.in + breath.out;

/** Tells a breath from a slip of the finger or a long wander off. */
function isBreath(breath: Breath): boolean {
  return (
    breath.in >= SHORTEST_IN &&
    breath.out >= 0.5 &&
    length(breath) >= 2 &&
    length(breath) <= 40
  );
}

/**
 * The timings the slow-breathing trials pace people at: six breaths a minute,
 * as four seconds in and six out, or five and five. Sighing was studied with
 * no timings at all.
 */
export const STUDIED: Record<Pacing, Breath | null> = {
  "longer-out": { in: 4, out: 6 },
  even: { in: 5, out: 5 },
  own: null,
};

/**
 * The breath after `pace`: a touch slower and a touch nearer the studied
 * split, until it reaches the studied pace. A pace that's already slower
 * than that is left as it is.
 */
export function eased(pace: Breath, pacing: Pacing): Breath {
  const studied = STUDIED[pacing];
  if (!studied) return pace;

  const total = length(pace);
  const longest = Math.max(total, length(studied));
  const next = Math.min(
    longest,
    total * (1 + (STRETCH_PER_MINUTE * total) / 60),
  );

  const share = pace.in / total;
  let goal = studied.in / length(studied);
  // A breath out that's already longer than the studied one is left alone.
  if (pacing === "longer-out") goal = Math.min(goal, share);
  const toward =
    share + Math.sign(goal - share) * Math.min(Math.abs(goal - share), SPLIT);
  let breathIn = next * toward;
  // Only evening out ever asks for a shorter breath in.
  if (pacing === "longer-out") breathIn = Math.max(pace.in, breathIn);
  return { in: breathIn, out: next - breathIn };
}

/**
 * Keeps track of a breath that is led one of two ways. Either the person
 * leads, showing each breath in by holding and each breath out by letting go,
 * and nothing moves on without them. Or the pace carries the breath by itself
 * and slows a little at a time. Only the person changes who leads: a hold
 * takes over, and `carry` hands the breath back. All times are in seconds on
 * one clock.
 */
export class Pacer {
  /** The breath being paced right now. */
  pace: Breath;
  /** The person's own rhythm, once it's known. The pace carries on from then. */
  own: Breath | null;
  phase: "rest" | "in" | "out" = "rest";
  /** When this phase began. */
  since = 0;
  /** Whether the person is holding the breath in. */
  held = false;
  /** Whether the pace is carrying the breath, with no one leading it. */
  carrying = false;

  private shown: Breath[] = [];
  private seen = 0;
  private settling: number;
  /** The length of the last breath in, if the person showed it. */
  private shownIn: number | null = null;
  /** Whether the person began the last breath out, so its length means something. */
  private shownOut = false;
  private outAt = 0;
  private easeFrom = 0;
  /** Whether the hold in progress follows straight on from a shown breath. */
  private tracing = false;
  private undo: object | null = null;
  private pacing: Pacing;

  /**
   * `saved` is a rhythm learned earlier, to carry on from straight away.
   * `settle` leaves the first breath out, for a person's first go in a visit.
   */
  constructor(
    pacing: Pacing,
    saved: Breath | null = null,
    settle = true,
    typical: Breath = TYPICAL,
  ) {
    this.pacing = pacing;
    this.own = saved;
    this.pace = saved ?? typical;
    this.settling = settle ? SETTLING_BREATHS : 0;
  }

  /**
   * Hands the breath to the pace at `at`. It carries on from the breaths just
   * shown, or from `fallback` if none were, and takes up the breath wherever
   * it is: a breath out is finished first.
   */
  carry(at: number, fallback: Breath | null = null) {
    if (this.held || this.carrying) return;
    if (!this.own) {
      // One breath in with nothing after it still says how long they breathe:
      // the breath out is scaled to match.
      const base = fallback ?? this.pace;
      const first =
        this.shownIn === null
          ? base
          : { in: this.shownIn, out: (base.out * this.shownIn) / base.in };
      this.own = this.pace = this.seen > 0 ? this.pace : first;
    }
    this.carrying = true;
    this.shownIn = null;
    this.shownOut = false;
    // A wait the person asked for by correcting the pace is kept.
    this.easeFrom = Math.max(this.easeFrom, at + SECONDS_BEFORE_SLOWING);
    const resting = this.phase === "out" && at >= this.since + this.pace.out;
    if (this.phase === "rest" || resting) {
      this.phase = "in";
      this.since = at;
    }
  }

  /** The person began a breath in at `at`. */
  press(at: number) {
    if (this.held) return;
    this.undo = { ...this };
    this.tracing = this.shownOut && this.phase !== "rest";
    // Let go, then held again: that was a whole breath of their own. It
    // still counts if the pace had already started the breath in for them.
    if (this.shownOut && this.shownIn !== null && this.phase !== "rest") {
      this.learn({ in: this.shownIn, out: at - this.outAt }, at);
    }
    this.phase = "in";
    this.since = at;
    this.held = true;
    this.carrying = false;
    this.shownIn = null;
    this.shownOut = false;
  }

  /**
   * The person began a breath out at `at`. Returns false if the hold was too
   * brief to be a breath, in which case it's forgotten and the breath it cut
   * into carries on.
   */
  release(at: number): boolean {
    if (!this.held) return true;
    const held = at - this.since;
    if (held < SHORTEST_IN) {
      Object.assign(this, this.undo);
      return false;
    }
    this.undo = null;
    this.held = false;
    this.shownIn = held;
    this.shownOut = true;
    this.phase = "out";
    this.since = this.outAt = at;
    if (this.own && this.plausible(held, this.pace.in)) {
      const weight = this.tracing ? 1 : CORRECTION;
      // No hold follows the last shown breath to time its way out, so a
      // longer or shorter breath in is taken to mean the same of the way out.
      const scale = this.tracing
        ? Math.min(1.25, Math.max(0.8, held / this.pace.in))
        : 1;
      this.correct({ in: held, out: this.pace.out * scale }, at, weight);
    }
    return true;
  }

  /**
   * Whether a hold at `at` is still too brief to count as taking the lead
   * from the pace. If it's let go this soon, the pace carries on untouched.
   */
  brushing(at: number): boolean {
    const before = this.undo as { carrying?: boolean } | null;
    return this.held && !!before?.carrying && at - this.since < SHORTEST_IN;
  }

  /** Moves a carried breath on to `at`. A breath the person leads waits. */
  tick(at: number) {
    if (this.held || !this.carrying || !this.own) return;
    for (;;) {
      if (this.phase === "in" && at >= this.since + this.pace.in) {
        this.phase = "out";
        this.since = this.outAt = this.since + this.pace.in;
      } else if (this.phase === "out" && at >= this.since + this.pace.out) {
        this.phase = "in";
        this.since += this.pace.out;
        if (this.since >= this.easeFrom) {
          this.pace = eased(this.pace, this.pacing);
        }
      } else {
        return;
      }
    }
  }

  /** Slides everything later, for time that passed with the page hidden. */
  skip(seconds: number) {
    this.since += seconds;
    this.outAt += seconds;
    this.easeFrom += seconds;
  }

  /** Seconds the current phase is paced to last. */
  get length(): number {
    return this.phase === "in" ? this.pace.in : this.pace.out;
  }

  /** Whether the pace is still getting slower at `at`. */
  slowing(at: number): boolean {
    if (!this.own || at < this.easeFrom) return false;
    const next = eased(this.pace, this.pacing);
    return length(next) > length(this.pace) + 1e-6;
  }

  private plausible(shown: number, paced: number) {
    return shown >= paced * 0.4 && shown <= paced * 2.5;
  }

  private learn(breath: Breath, at: number) {
    if (!isBreath(breath)) return;
    if (this.own) {
      if (this.plausible(breath.out, this.pace.out)) {
        this.correct({ in: this.pace.in, out: breath.out }, at, 1);
      }
      return;
    }

    this.seen++;
    if (this.settling > 0) {
      this.settling--;
      // Not counted, but better than a guess for drawing the next breath.
      this.pace = breath;
      return;
    }
    this.shown = [...this.shown, breath].slice(-RECENT_BREATHS);
    // An odd breath out is left out instead of skewing the rhythm.
    const typical = median(this.shown.map(length));
    const alike = this.shown.filter(
      (b) => Math.abs(length(b) - typical) <= typical * AGREEMENT,
    );
    this.pace = {
      in: Math.max(1, median(alike.map((b) => b.in))),
      out: Math.max(1, median(alike.map((b) => b.out))),
    };
    if (alike.length >= BREATHS_TO_LEARN) {
      this.own = this.pace;
      this.easeFrom = at + SECONDS_BEFORE_SLOWING;
      // Breathing settles as it's shown, so the pace carries on from the
      // latest breath, not the middle one.
      if (alike.includes(breath)) {
        this.pace = {
          in: Math.max(1, breath.in),
          out: Math.max(1, breath.out),
        };
      }
    }
  }

  /** Moves a running pace toward what the person just showed. */
  private correct(shown: Breath, at: number, weight: number) {
    const tooSlow = length(shown) < length(this.pace) * 0.92;
    this.pace = {
      in: this.pace.in + (shown.in - this.pace.in) * weight,
      out: this.pace.out + (shown.out - this.pace.out) * weight,
    };
    const wait = tooSlow ? SECONDS_AFTER_PUSHBACK : SECONDS_AFTER_CORRECTION;
    this.easeFrom = Math.max(this.easeFrom, at + wait);
  }
}
