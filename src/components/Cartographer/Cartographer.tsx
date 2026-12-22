import { useEffect, useRef, useState } from "react";
import {
  Dices,
  Droplets,
  Keyboard,
  Maximize,
  Minus,
  Plus,
  Redo2,
  Square,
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
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { Choices, NumberField, Range, Section, SunDial } from "./controls";
import {
  Engine,
  MAX_SIZE,
  MIN_SIZE,
  type Scale,
  type Settings,
  type Status,
} from "./engine";
import { ExportMenu } from "./ExportMenu";
import type { Preset } from "./generate";
import { METRES, cellMetres } from "./grid";
import { ProfilePanel, ScaleBar, SlopeLegend } from "./MapInfo";
import type { Profile } from "./measure";
import {
  INITIAL,
  INTERVAL_OPTIONS,
  PRESETS,
  SHORTCUTS,
  STAMPS,
  STYLE_OPTIONS,
  TOOLS,
} from "./options";
import { useShortcuts } from "./useShortcuts";

const MAX_SEED = 999999;
const randomSeed = () => Math.floor(Math.random() * (MAX_SEED + 1));

export function Cartographer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLSpanElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<Engine | null>(null);

  const [settings, setSettings] = useState(INITIAL);
  const [recipe, setRecipe] = useState(() => ({
    preset: "island" as Preset,
    seed: randomSeed(),
    land: 0.5,
    mountains: 0.5,
  }));
  const firstRecipe = useRef(recipe);
  const [status, setStatus] = useState<Status>({
    canUndo: false,
    canRedo: false,
    job: null,
  });
  const [scale, setScale] = useState<Scale>({ metresPerPixel: 0, interval: 0 });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const update = (patch: Partial<Settings>) =>
    setSettings((s) => ({ ...s, ...patch }));

  useEffect(() => {
    let engine: Engine;
    try {
      engine = new Engine(
        canvasRef.current!,
        overlayRef.current!,
        cursorRef.current!,
        INITIAL,
        {
          onStatus: setStatus,
          onHover: (text) => {
            if (hoverRef.current) hoverRef.current.textContent = text;
          },
          onScale: setScale,
          onProfile: setProfile,
          onSettings: (patch) => setSettings((s) => ({ ...s, ...patch })),
          onError: setError,
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    engineRef.current = engine;
    engine.newMap(firstRecipe.current, false);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setSettings(settings);
  }, [settings]);

  useShortcuts(engineRef, setSettings);

  const create = (patch: Partial<typeof recipe> = {}) => {
    const next = { ...recipe, ...patch };
    setRecipe(next);
    engineRef.current?.newMap(next);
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

  const { tool, mapKm, style } = settings;
  const { job } = status;
  const cellKm = cellMetres(mapKm) / 1000;
  const seaMetres = settings.sea * METRES;
  const brushes = tool !== "measure" && tool !== "pan";
  const builds = tool === "raise" || tool === "lower";
  const percent = (key: "strength" | "hardness" | "roughness") => ({
    value: settings[key] * 100,
    unit: "%",
    min: 0,
    max: key === "hardness" ? 95 : 100,
    onChange: (v: number) => update({ [key]: v / 100 }),
  });

  return (
    <div className="bg-background text-foreground fixed inset-0 flex flex-col-reverse sm:flex-row">
      <aside className="flex max-h-[48dvh] shrink-0 flex-col overflow-y-auto border-t sm:max-h-none sm:w-80 sm:border-t-0 sm:border-r">
        <header className="bg-background sticky top-0 z-10 flex flex-col gap-2 px-4 py-3">
          <div className="flex items-center justify-between">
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
          </div>
          <div className="flex gap-2">
            <ExportMenu
              engine={() => engineRef.current}
              settings={settings}
              disabled={job !== null}
            />
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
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
        </header>

        <Section title="Tools">
          <div className="grid grid-cols-4 gap-1">
            {TOOLS.map((t, i) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={tool === t.id}
                title={`${t.label} (${i + 1})`}
                onClick={() => update({ tool: t.id })}
                className={cn(
                  "focus-visible:ring-ring/50 flex flex-col items-center gap-1 rounded-md px-1 py-2 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px]",
                  tool === t.id
                    ? "bg-primary text-primary-foreground"
                    : "hover:bg-accent",
                )}
              >
                <t.icon className="size-5" aria-hidden="true" />
                {t.label}
              </button>
            ))}
          </div>
          <p className="text-muted-foreground min-h-8 text-xs leading-snug">
            {TOOLS.find((t) => t.id === tool)!.hint}
          </p>

          {tool === "stamp" && (
            <Choices
              label="Landform"
              options={STAMPS}
              value={settings.stamp}
              onChange={(stamp) => update({ stamp })}
            />
          )}
          {brushes && (
            <Range
              label="Radius"
              value={settings.size * cellKm}
              unit="km"
              digits={2}
              min={MIN_SIZE * cellKm}
              max={MAX_SIZE * cellKm}
              log
              onChange={(km) => update({ size: km / cellKm })}
            />
          )}
          {tool === "stamp" ? (
            <Range
              label={
                settings.stamp === "crater" || settings.stamp === "basin"
                  ? "Depth"
                  : "Height"
              }
              value={settings.stampHeight}
              unit="m"
              min={20}
              max={4000}
              log
              onChange={(v) => update({ stampHeight: Math.round(v) })}
            />
          ) : (
            brushes && (
              <>
                <Range label="Strength" {...percent("strength")} />
                <Range label="Hardness" {...percent("hardness")} />
              </>
            )
          )}
          {builds && <Range label="Roughness" {...percent("roughness")} />}
          {tool === "flatten" && (
            <div className="flex h-6 items-center justify-between">
              <Label>
                <Checkbox
                  checked={settings.level !== null}
                  onCheckedChange={(v) =>
                    update({ level: v === true ? 200 : null })
                  }
                />
                Exact height
              </Label>
              {settings.level === null ? (
                <span className="text-muted-foreground text-xs">
                  Uses the stroke&apos;s start
                </span>
              ) : (
                <NumberField
                  label="Flatten to"
                  value={settings.level}
                  unit="m"
                  min={-Math.round(seaMetres)}
                  max={Math.round(METRES - seaMetres)}
                  className="border-input"
                  onChange={(level) => update({ level: Math.round(level) })}
                />
              )}
            </div>
          )}
        </Section>

        <Section title="Map view">
          <Choices
            label="Map style"
            options={STYLE_OPTIONS}
            value={style}
            onChange={(next) => update({ style: next })}
          />
          {style !== "height" && (
            <>
              <div className="flex justify-between">
                <Label>
                  <Checkbox
                    checked={settings.contours}
                    onCheckedChange={(v) => update({ contours: v === true })}
                  />
                  Contours
                </Label>
                <Label>
                  <Checkbox
                    checked={settings.labels}
                    onCheckedChange={(v) => update({ labels: v === true })}
                  />
                  Heights
                </Label>
                <Label>
                  <Checkbox
                    checked={settings.rivers}
                    onCheckedChange={(v) => update({ rivers: v === true })}
                  />
                  Rivers
                </Label>
              </div>
              {settings.contours && (
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium">Contour interval</span>
                  <Select
                    aria-label="Contour interval"
                    value={settings.interval}
                    onChange={(e) =>
                      update({ interval: Number(e.target.value) })
                    }
                  >
                    {INTERVAL_OPTIONS.map((v) => (
                      <SelectOption key={v} value={v}>
                        {v ? `${v} m` : `Auto (${scale.interval} m)`}
                      </SelectOption>
                    ))}
                  </Select>
                </div>
              )}
              {settings.rivers && (
                <Range
                  label="Smallest river basin"
                  value={settings.riverShare * mapKm * mapKm}
                  unit="km²"
                  digits={mapKm < 32 ? 2 : 1}
                  min={0.0002 * mapKm * mapKm}
                  max={0.05 * mapKm * mapKm}
                  log
                  onChange={(v) => update({ riverShare: v / (mapKm * mapKm) })}
                />
              )}
              <div className="flex items-center gap-4">
                <SunDial
                  azimuth={settings.azimuth}
                  altitude={settings.altitude}
                  onChange={(azimuth, altitude) =>
                    update({ azimuth, altitude })
                  }
                />
                <div className="min-w-0 flex-1">
                  <p className="text-muted-foreground mb-2 text-xs leading-snug">
                    Drag the sun to change the shading.
                  </p>
                  <Range
                    label="Relief"
                    value={settings.relief}
                    unit="×"
                    digits={1}
                    min={0.2}
                    max={6}
                    step={0.1}
                    onChange={(relief) => update({ relief })}
                  />
                </div>
              </div>
            </>
          )}
        </Section>

        <Section title="World">
          <Range
            label="Map width"
            value={mapKm}
            unit="km"
            digits={mapKm < 10 ? 1 : 0}
            min={4}
            max={256}
            log
            onChange={(km) =>
              update({
                mapKm: km < 10 ? Math.round(km * 10) / 10 : Math.round(km),
              })
            }
          />
          <Range
            label="Sea level"
            value={Math.round(seaMetres)}
            unit="m"
            min={100}
            max={4000}
            step={10}
            onChange={(v) => update({ sea: v / METRES })}
          />
          <Range
            label="Erosion amount"
            value={settings.erosionSteps}
            unit="steps"
            min={1}
            max={60}
            onChange={(v) => update({ erosionSteps: Math.round(v) })}
          />
          <Range
            label="Steepest slope"
            value={settings.maxSlope}
            unit="°"
            min={15}
            max={70}
            onChange={(maxSlope) => update({ maxSlope })}
          />
          <Button
            variant="outline"
            title="Run water over the whole map"
            disabled={job !== null}
            onClick={() => engineRef.current?.erode()}
          >
            <Droplets />
            Erode whole map
          </Button>
        </Section>

        <Section title="New map">
          <div className="flex items-center gap-2">
            <Select
              aria-label="Landscape"
              value={recipe.preset}
              onChange={(e) =>
                setRecipe({ ...recipe, preset: e.target.value as Preset })
              }
            >
              {PRESETS.map((p) => (
                <SelectOption key={p.id} value={p.id}>
                  {p.label}
                </SelectOption>
              ))}
            </Select>
            <span className="ml-auto text-sm font-medium">Seed</span>
            <NumberField
              label="Seed"
              value={recipe.seed}
              min={0}
              max={MAX_SEED}
              className="border-input"
              onChange={(v) => setRecipe({ ...recipe, seed: Math.round(v) })}
            />
          </div>
          {recipe.preset !== "blank" && (
            <>
              <Range
                label="Land"
                value={recipe.land * 100}
                unit="%"
                min={0}
                max={100}
                onChange={(v) => setRecipe({ ...recipe, land: v / 100 })}
              />
              <Range
                label="Mountains"
                value={recipe.mountains * 100}
                unit="%"
                min={0}
                max={100}
                onChange={(v) => setRecipe({ ...recipe, mountains: v / 100 })}
              />
            </>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              title="Build the map from this seed"
              onClick={() => create()}
            >
              Use this seed
            </Button>
            <Button
              variant="outline"
              title="Build a map from a new random seed"
              onClick={() => create({ seed: randomSeed() })}
            >
              <Dices />
              Random
            </Button>
          </div>
        </Section>
      </aside>

      <main className="bg-muted relative min-h-0 min-w-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 size-full touch-none"
        />
        <canvas
          ref={overlayRef}
          className="pointer-events-none absolute inset-0 size-full"
        />
        <div
          ref={cursorRef}
          className="pointer-events-none absolute top-0 left-0 hidden rounded-full border border-white shadow-[0_0_0_1px_rgb(0_0_0/0.55),inset_0_0_0_1px_rgb(0_0_0/0.55)]"
        >
          <div
            className="absolute rounded-full border border-dashed border-white/80"
            style={{
              inset: "calc((1 - var(--core, 0)) * 50%)",
              opacity: "calc(var(--core, 0) * 100)",
            }}
          />
        </div>
        {error && (
          <p
            role="alert"
            className="bg-background/85 absolute inset-0 grid place-items-center p-8 text-center text-sm"
          >
            {error}
          </p>
        )}

        <div className="pointer-events-none absolute top-2 right-2 left-2 flex justify-center">
          {job ? (
            <Button
              variant="outline"
              size="sm"
              className="bg-background dark:bg-background pointer-events-auto relative overflow-hidden shadow-lg"
              onClick={() => engineRef.current?.stopJob()}
            >
              <span
                className="bg-primary/40 absolute inset-y-0 left-0"
                style={{ width: `${job.progress * 100}%` }}
              />
              <Square className="relative" />
              <span className="relative">
                {job.kind === "erode" ? "Stop eroding" : "Stop generating"}
              </span>
            </Button>
          ) : (
            profile && (
              <ProfilePanel
                profile={profile}
                onMark={(t) => engineRef.current?.setMarker(t)}
                onClose={() => engineRef.current?.clearLine()}
              />
            )
          )}
        </div>

        <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex items-end justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-1">
            <span
              ref={hoverRef}
              className="bg-background/85 rounded px-2 py-1 text-xs tabular-nums empty:hidden"
            />
            {style === "slope" && <SlopeLegend />}
            <ScaleBar
              scale={scale}
              contours={settings.contours && style !== "height"}
            />
          </div>
          <div className="pointer-events-auto flex shrink-0 flex-col gap-1">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="bg-background dark:bg-background hidden sm:inline-flex"
                  aria-label="Keyboard and mouse shortcuts"
                  title="Shortcuts"
                >
                  <Keyboard />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" side="left" className="w-80">
                <dl className="flex flex-col gap-1.5 text-xs">
                  {SHORTCUTS.map(([keys, action]) => (
                    <div key={keys} className="flex justify-between gap-4">
                      <dt className="font-medium">{keys}</dt>
                      <dd className="text-muted-foreground">{action}</dd>
                    </div>
                  ))}
                </dl>
              </PopoverContent>
            </Popover>
            {(
              [
                ["Zoom in", Plus, () => engineRef.current?.zoom(1.4)],
                ["Zoom out", Minus, () => engineRef.current?.zoom(1 / 1.4)],
                [
                  "Fit map to window",
                  Maximize,
                  () => engineRef.current?.resetView(),
                ],
              ] as const
            ).map(([label, Icon, onClick]) => (
              <Button
                key={label}
                variant="outline"
                size="icon-sm"
                className="bg-background dark:bg-background"
                aria-label={label}
                title={label}
                onClick={onClick}
              >
                <Icon />
              </Button>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
