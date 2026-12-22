import { X } from "lucide-react";
import { Button } from "@/components/ui";
import type { Scale } from "./engine";
import type { Profile } from "./measure";
import { SLOPE_CLASSES } from "./renderer";

const metres = (v: number) => `${Math.round(v).toLocaleString()} m`;
const distance = (v: number) =>
  v < 1000 ? metres(v) : `${(v / 1000).toFixed(2)} km`;

/** Longest 1, 2 or 5 step that fits in `limit`. */
function roundStep(limit: number) {
  const power = Math.pow(10, Math.floor(Math.log10(limit)));
  return ([5, 2, 1].find((m) => m * power <= limit) ?? 1) * power;
}

export function ScaleBar({
  scale,
  contours,
}: {
  scale: Scale;
  contours: boolean;
}) {
  if (!scale.metresPerPixel) return null;
  const length = roundStep(scale.metresPerPixel * 120);
  return (
    <div className="bg-background/85 flex items-center gap-3 rounded px-2 py-1 text-xs tabular-nums">
      <span className="flex items-center gap-2">
        <span
          className="border-foreground h-1.5 border-x border-b"
          style={{ width: length / scale.metresPerPixel }}
        />
        {length >= 1000 ? `${length / 1000} km` : `${length} m`}
      </span>
      {contours && (
        <span className="text-muted-foreground">
          Contours every {scale.interval} m
        </span>
      )}
    </div>
  );
}

export function SlopeLegend() {
  return (
    <div className="bg-background/85 flex rounded px-2 py-1.5 text-xs tabular-nums">
      {SLOPE_CLASSES.map(({ from, colour }, i) => (
        <span key={from} className="flex w-11 flex-col gap-1">
          <span className="h-2" style={{ background: colour }} />
          {from}°{i === SLOPE_CLASSES.length - 1 ? "+" : ""}
        </span>
      ))}
    </div>
  );
}

const W = 480;
const H = 96;

export function ProfilePanel({
  profile,
  onMark,
  onClose,
}: {
  profile: Profile;
  onMark: (t: number | null) => void;
  onClose: () => void;
}) {
  const { heights } = profile;
  const low = Math.min(...heights);
  const high = Math.max(...heights);
  const span = Math.max(10, high - low);
  const y = (h: number) => H - 4 - ((h - low) / span) * (H - 12);
  const line = heights
    .map(
      (h, i) =>
        `${((i / (heights.length - 1)) * W).toFixed(1)},${y(h).toFixed(1)}`,
    )
    .join("L");
  const crossesSea = low < 0 && high > 0;
  const stats: [string, string][] = [
    ["Distance", distance(profile.distance)],
    ["Lowest", metres(low)],
    ["Highest", metres(high)],
    ["Climb", metres(profile.climb)],
    ["Descent", metres(profile.descent)],
    ["Steepest", `${profile.steepest.toFixed(0)}°`],
  ];
  return (
    <section
      aria-label="Height profile"
      className="bg-background/95 pointer-events-auto relative w-full max-w-xl rounded-lg border p-3 shadow-lg"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Clear measurement"
        className="absolute top-1.5 right-1.5"
        onClick={onClose}
      >
        <X />
      </Button>
      <dl className="mb-2 flex flex-wrap gap-x-4 gap-y-1 pr-8 text-xs tabular-nums">
        {stats.map(([name, value]) => (
          <div key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block h-24 w-full touch-none"
        role="img"
        aria-label={`Heights from ${metres(low)} to ${metres(high)}`}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          onMark(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
        }}
        onPointerLeave={() => onMark(null)}
      >
        <path
          d={`M0,${H}L${line}L${W},${H}Z`}
          className="fill-muted-foreground/25"
        />
        {crossesSea && (
          <line
            x1="0"
            x2={W}
            y1={y(0)}
            y2={y(0)}
            stroke="#4a90c8"
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path
          d={`M${line}`}
          className="stroke-foreground fill-none"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </section>
  );
}
