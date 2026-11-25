import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Blend,
  Download,
  Droplets,
  Equal,
  Maximize,
  Mountain,
  Redo2,
  Shovel,
  Sparkles,
  Square,
  Stamp,
  Undo2,
  Upload,
} from "lucide-react";
import {
  Button,
  Checkbox,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectOption,
  Slider,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  Engine,
  IMAGE_SIZE,
  type Settings,
  type Status,
  type Tool,
} from "./engine";
import { STYLES, type MapStyle } from "./renderer";
import { METRES, type Preset, type StampKind } from "./terrain";

const TOOLS: { id: Tool; label: string; icon: LucideIcon; hint: string }[] = [
  {
    id: "raise",
    label: "Raise",
    icon: Mountain,
    hint: "Paint land upward. Roughness adds ridges as it rises.",
  },
  {
    id: "lower",
    label: "Lower",
    icon: Shovel,
    hint: "Dig valleys, bays and basins. Low spots fill with water.",
  },
  {
    id: "flatten",
    label: "Flatten",
    icon: Equal,
    hint: "Level the ground to the height where the stroke starts.",
  },
  {
    id: "smooth",
    label: "Smooth",
    icon: Blend,
    hint: "Soften sharp edges and noise.",
  },
  {
    id: "erode",
    label: "Erode",
    icon: Droplets,
    hint: "Run water over the area to carve gullies and valleys.",
  },
  {
    id: "stamp",
    label: "Stamp",
    icon: Stamp,
    hint: "Click to place a landform. Size sets how big and how tall.",
  },
];

const STAMPS: { id: StampKind; label: string }[] = [
  { id: "peak", label: "Peak" },
  { id: "volcano", label: "Volcano" },
  { id: "crater", label: "Crater" },
  { id: "mesa", label: "Mesa" },
  { id: "basin", label: "Basin" },
];

const PRESETS: { id: Preset; label: string }[] = [
  { id: "island", label: "Island" },
  { id: "archipelago", label: "Archipelago" },
  { id: "coast", label: "Coastline" },
  { id: "highlands", label: "Highlands" },
  { id: "blank", label: "Blank sea" },
];

const STYLE_LABELS: Record<MapStyle, string> = {
  topo: "Topo",
  relief: "Relief",
  natural: "Natural",
  height: "Height",
};

const EXPORT_SIZES = [
  { size: 513, note: "Unity" },
  { size: 1009, note: "Unreal" },
  { size: 1024, note: "" },
  { size: 1025, note: "Unity" },
  { size: 2017, note: "Unreal" },
  { size: 2049, note: "Unity" },
];

const INITIAL: Settings = {
  tool: "raise",
  size: 36,
  strength: 0.5,
  roughness: 0.7,
  stamp: "volcano",
  sea: 0.3,
  style: "relief",
  contours: true,
  rivers: true,
};

const MIN_SIZE = 4;
const MAX_SIZE = 120;

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 border-t px-4 py-4">
      <h2 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Range({
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">{display}</span>
      </div>
      <Slider
        aria-label={label}
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={([v]) => onChange(v)}
      />
    </div>
  );
}

export function Cartographer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLSpanElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<Engine | null>(null);

  const [settings, setSettings] = useState(INITIAL);
  const [status, setStatus] = useState<Status>({
    canUndo: false,
    canRedo: false,
    eroding: null,
  });
  const [preset, setPreset] = useState<Preset>("island");
  const [exportSize, setExportSize] = useState(1025);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (patch: Partial<Settings>) =>
    setSettings((s) => ({ ...s, ...patch }));

  useEffect(() => {
    let engine: Engine;
    try {
      engine = new Engine(canvasRef.current!, cursorRef.current!, INITIAL, {
        onStatus: setStatus,
        onHover: (text) => {
          if (hoverRef.current) hoverRef.current.textContent = text;
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    engineRef.current = engine;
    engine.newMap("island", false);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setSettings(settings);
  }, [settings]);

  useEffect(() => {
    const isField = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(target.tagName);

    const onKeyDown = (e: KeyboardEvent) => {
      const engine = engineRef.current;
      if (!engine) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) engine.redo();
        else engine.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "Space" && !isField(e.target)) {
        e.preventDefault();
        if (!e.repeat) engine.setPanKey(true);
        return;
      }
      if (isField(e.target) && !(e.target instanceof HTMLButtonElement)) return;
      const tool = TOOLS[Number(e.key) - 1];
      if (tool) {
        setSettings((s) => ({ ...s, tool: tool.id }));
      } else if (e.key === "[" || e.key === "]") {
        const factor = e.key === "[" ? 1 / 1.2 : 1.2;
        setSettings((s) => ({
          ...s,
          size: Math.round(
            Math.min(MAX_SIZE, Math.max(MIN_SIZE, s.size * factor)),
          ),
        }));
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") engineRef.current?.setPanKey(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const save = async (kind: "heightmap" | "splatmap" | "image") => {
    const engine = engineRef.current;
    if (!engine || busy) return;
    setBusy(true);
    try {
      if (kind === "heightmap") {
        download(
          await engine.exportHeightmap(exportSize),
          `cartographer-heightmap-${exportSize}.png`,
        );
      } else if (kind === "splatmap") {
        download(
          await engine.exportSplatmap(exportSize),
          `cartographer-splatmap-${exportSize}.png`,
        );
      } else {
        download(
          await engine.exportImage(),
          `cartographer-${settings.style}.png`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      await engineRef.current?.importHeightmap(file);
    } catch {
      window.alert("That file couldn't be read as an image.");
    }
  };

  const tool = TOOLS.find((t) => t.id === settings.tool)!;
  const eroding = status.eroding !== null;
  const usesRoughness = settings.tool === "raise" || settings.tool === "lower";
  const seaMetres = Math.round(settings.sea * METRES);

  return (
    <div className="bg-background text-foreground fixed inset-0 flex flex-col-reverse sm:flex-row">
      <aside className="flex max-h-[48dvh] shrink-0 flex-col overflow-y-auto border-t sm:max-h-none sm:w-72 sm:border-t-0 sm:border-r">
        <header className="flex items-center justify-between px-4 py-3">
          <h1 className="text-base font-semibold">Cartographer</h1>
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              disabled={!status.canUndo}
              onClick={() => engineRef.current?.undo()}
            >
              <Undo2 />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              disabled={!status.canRedo}
              onClick={() => engineRef.current?.redo()}
            >
              <Redo2 />
            </Button>
          </div>
        </header>

        <Section title="Brush">
          <div className="grid grid-cols-3 gap-1.5">
            {TOOLS.map((t, i) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={settings.tool === t.id}
                title={`${t.label} (${i + 1})`}
                onClick={() => update({ tool: t.id })}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-md border px-1 py-2 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  settings.tool === t.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "hover:bg-accent border-transparent",
                )}
              >
                <t.icon className="size-5" aria-hidden="true" />
                {t.label}
              </button>
            ))}
          </div>
          <p className="text-muted-foreground min-h-8 text-xs leading-snug">
            {tool.hint}
          </p>

          {settings.tool === "stamp" && (
            <div className="flex flex-wrap gap-1.5">
              {STAMPS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={settings.stamp === s.id}
                  onClick={() => update({ stamp: s.id })}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    settings.stamp === s.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "hover:bg-accent",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          <Range
            label="Size"
            value={settings.size}
            display={`${settings.size}`}
            min={MIN_SIZE}
            max={MAX_SIZE}
            step={1}
            onChange={(size) => update({ size })}
          />
          <Range
            label={settings.tool === "stamp" ? "Height" : "Strength"}
            value={Math.round(settings.strength * 100)}
            display={`${Math.round(settings.strength * 100)}%`}
            min={0}
            max={100}
            step={1}
            onChange={(v) => update({ strength: v / 100 })}
          />
          {usesRoughness && (
            <Range
              label="Roughness"
              value={Math.round(settings.roughness * 100)}
              display={`${Math.round(settings.roughness * 100)}%`}
              min={0}
              max={100}
              step={1}
              onChange={(v) => update({ roughness: v / 100 })}
            />
          )}
        </Section>

        <Section title="World">
          <Range
            label="Sea level"
            value={Math.round(settings.sea * 100)}
            display={`${seaMetres.toLocaleString()} m`}
            min={2}
            max={80}
            step={1}
            onChange={(v) => update({ sea: v / 100 })}
          />
          {eroding ? (
            <Button
              variant="outline"
              className="relative overflow-hidden"
              onClick={() => engineRef.current?.stopErosion()}
            >
              <span
                className="bg-primary/15 absolute inset-y-0 left-0"
                style={{ width: `${(status.eroding ?? 0) * 100}%` }}
              />
              <Square className="relative" />
              <span className="relative">Stop eroding</span>
            </Button>
          ) : (
            <Button
              variant="outline"
              title="Run water over the whole map"
              onClick={() => engineRef.current?.erode(20)}
            >
              <Droplets />
              Erode whole map
            </Button>
          )}
          <div className="flex gap-2">
            <Select
              aria-label="Starting landscape"
              value={preset}
              onChange={(e) => setPreset(e.target.value as Preset)}
            >
              {PRESETS.map((p) => (
                <SelectOption key={p.id} value={p.id}>
                  {p.label}
                </SelectOption>
              ))}
            </Select>
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => engineRef.current?.newMap(preset)}
            >
              <Sparkles />
              Generate
            </Button>
          </div>
        </Section>

        <Section title="Map style">
          <div
            role="radiogroup"
            aria-label="Map style"
            className="bg-muted grid grid-cols-4 gap-0.5 rounded-md p-0.5"
          >
            {STYLES.map((style) => (
              <button
                key={style}
                type="button"
                role="radio"
                aria-checked={settings.style === style}
                onClick={() => update({ style })}
                className={cn(
                  "rounded px-1 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  settings.style === style
                    ? "bg-background shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {STYLE_LABELS[style]}
              </button>
            ))}
          </div>
          <div className="flex gap-5">
            <Label>
              <Checkbox
                checked={settings.contours}
                disabled={settings.style === "height"}
                onCheckedChange={(v) => update({ contours: v === true })}
              />
              Contours
            </Label>
            <Label>
              <Checkbox
                checked={settings.rivers}
                disabled={settings.style === "height"}
                onCheckedChange={(v) => update({ rivers: v === true })}
              />
              Rivers
            </Label>
          </div>
        </Section>

        <Section title="File">
          <div className="flex gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <Button className="flex-1">
                  <Download />
                  Export
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="flex w-72 flex-col gap-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">Size</span>
                  <Select
                    aria-label="Export size"
                    value={exportSize}
                    onChange={(e) => setExportSize(Number(e.target.value))}
                  >
                    {EXPORT_SIZES.map(({ size, note }) => (
                      <SelectOption key={size} value={size}>
                        {size} × {size}
                        {note ? ` (${note})` : ""}
                      </SelectOption>
                    ))}
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => save("heightmap")}
                  >
                    Heightmap
                  </Button>
                  <p className="text-muted-foreground text-xs leading-snug">
                    16-bit greyscale PNG. Sea level is at{" "}
                    {Math.round(settings.sea * 100)}% grey.
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => save("splatmap")}
                  >
                    Splatmap
                  </Button>
                  <p className="text-muted-foreground text-xs leading-snug">
                    Texture weights: red rock, green grass, blue snow. What is
                    left over is sand.
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => save("image")}
                  >
                    Map image
                  </Button>
                  <p className="text-muted-foreground text-xs leading-snug">
                    The map as shown, at {IMAGE_SIZE} × {IMAGE_SIZE}.
                  </p>
                </div>
              </PopoverContent>
            </Popover>
            <Button
              variant="outline"
              title="Load a greyscale heightmap image"
              onClick={() => fileRef.current?.click()}
            >
              <Upload />
              Import
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={onFile}
            />
          </div>
        </Section>
      </aside>

      <main className="bg-muted relative min-h-0 min-w-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 size-full cursor-crosshair touch-none"
        />
        <div
          ref={cursorRef}
          className="pointer-events-none absolute top-0 left-0 hidden rounded-full border border-white shadow-[0_0_0_1px_rgb(0_0_0/0.55),inset_0_0_0_1px_rgb(0_0_0/0.55)]"
        />
        {error && (
          <p className="absolute inset-0 grid place-items-center p-8 text-center text-sm">
            {error}
          </p>
        )}
        <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex items-end justify-between gap-2">
          <span
            ref={hoverRef}
            className="bg-background/85 rounded px-2 py-1 text-xs tabular-nums empty:hidden"
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Fit map to window"
            title="Fit map to window"
            className="pointer-events-auto ml-auto"
            onClick={() => engineRef.current?.resetView()}
          >
            <Maximize />
          </Button>
        </div>
      </main>
    </div>
  );
}
