import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Slider } from "@/components/ui";
import { cn } from "@/lib/utils";

export function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <details open className="group border-t">
      <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          className="size-4 -rotate-90 transition-transform group-open:rotate-0"
          aria-hidden="true"
        />
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-4">{children}</div>
    </details>
  );
}

/** A number that can be typed. Applies on Enter or when it loses focus. */
export function NumberField({
  label,
  value,
  unit,
  digits = 0,
  min,
  max,
  className,
  onChange,
}: {
  label: string;
  value: number;
  unit?: string;
  digits?: number;
  min: number;
  max: number;
  className?: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value.toFixed(digits);
  const apply = () => {
    if (draft === null) return;
    const next = Number(draft.replace(",", "."));
    if (draft.trim() && draft !== shown && Number.isFinite(next)) {
      onChange(Math.min(max, Math.max(min, next)));
    }
    setDraft(null);
  };
  return (
    <span
      className={cn(
        "text-muted-foreground focus-within:border-ring hover:border-input flex items-baseline rounded border border-transparent px-1.5 text-sm tabular-nums",
        className,
      )}
    >
      <input
        aria-label={unit ? `${label}, ${unit}` : label}
        inputMode={min < 0 ? "text" : "decimal"}
        value={draft ?? shown}
        size={Math.max(2, (draft ?? shown).length)}
        className="text-foreground w-auto min-w-0 bg-transparent text-right outline-none"
        onFocus={(e) => {
          setDraft(shown);
          e.target.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setDraft(null);
        }}
      />
      {unit && /^[a-z]/i.test(unit) ? `\u00a0${unit}` : unit}
    </span>
  );
}

/** Slider with a typed value. `log` gives small values more of the track. */
export function Range({
  label,
  value,
  unit,
  digits = 0,
  min,
  max,
  step,
  log = false,
  onChange,
}: {
  label: string;
  value: number;
  unit?: string;
  digits?: number;
  min: number;
  max: number;
  step?: number;
  log?: boolean;
  onChange: (value: number) => void;
}) {
  const track = log
    ? {
        value: [Math.log(Math.max(min, value) / min) / Math.log(max / min)],
        min: 0,
        max: 1,
        step: 0.005,
      }
    : { value: [value], min, max, step: step ?? 1 };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <NumberField
          label={label}
          value={value}
          unit={unit}
          digits={digits}
          min={min}
          max={max}
          className="-mr-1.5"
          onChange={onChange}
        />
      </div>
      <Slider
        aria-label={label}
        {...track}
        onValueChange={([v]) =>
          onChange(log ? min * Math.pow(max / min, v) : v)
        }
      />
    </div>
  );
}

export function Choices<T extends string>({
  label,
  options,
  value,
  className,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  className?: string;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "bg-muted grid auto-cols-fr grid-flow-col gap-0.5 rounded-md p-0.5",
        className,
      )}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "focus-visible:ring-ring/50 rounded px-0.5 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px]",
            value === option.id
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const MIN_ALTITUDE = 15;
const R = 26;

/** Drag the sun around the sky: the rim is the horizon, the middle overhead. */
export function SunDial({
  azimuth,
  altitude,
  onChange,
}: {
  azimuth: number;
  altitude: number;
  onChange: (azimuth: number, altitude: number) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const move = (e: React.PointerEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const x = e.clientX - box.left - box.width / 2;
    const y = e.clientY - box.top - box.height / 2;
    const out = Math.min(1, Math.hypot(x, y) / ((R / 64) * box.width));
    const bearing = (Math.atan2(x, -y) * 180) / Math.PI;
    onChange(
      Math.round(bearing + 360) % 360,
      Math.round(90 - out * (90 - MIN_ALTITUDE)),
    );
  };
  const r = ((90 - altitude) / (90 - MIN_ALTITUDE)) * R;
  const a = (azimuth * Math.PI) / 180;
  const x = 32 + Math.sin(a) * r;
  const y = 32 - Math.cos(a) * r;
  return (
    <svg
      ref={ref}
      viewBox="0 0 64 64"
      role="slider"
      tabIndex={0}
      aria-label="Sun position"
      aria-valuemin={0}
      aria-valuemax={359}
      aria-valuenow={azimuth}
      aria-valuetext={`Bearing ${azimuth}°, ${altitude}° above the horizon`}
      className="focus-visible:ring-ring/50 size-20 shrink-0 cursor-pointer touch-none rounded-full outline-none focus-visible:ring-[3px]"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
      }}
      onKeyDown={(e) => {
        const turn = { ArrowLeft: -5, ArrowRight: 5 }[e.key] ?? 0;
        const lift = { ArrowUp: 5, ArrowDown: -5 }[e.key] ?? 0;
        if (!turn && !lift) return;
        e.preventDefault();
        onChange(
          (azimuth + turn + 360) % 360,
          Math.min(90, Math.max(MIN_ALTITUDE, altitude + lift)),
        );
      }}
    >
      <circle cx="32" cy="32" r="31" className="fill-muted" />
      <circle
        cx="32"
        cy="32"
        r={R / 2}
        className="stroke-muted-foreground/30 fill-none"
      />
      <text
        x="32"
        y="8"
        textAnchor="middle"
        className="fill-muted-foreground text-[7px] font-medium"
      >
        N
      </text>
      <line
        x1="32"
        y1="32"
        x2={x}
        y2={y}
        className="stroke-muted-foreground/60"
      />
      <circle cx={x} cy={y} r="5" fill="#ffc53d" stroke="#0006" />
    </svg>
  );
}
