import { useState } from "react";
import { Download } from "lucide-react";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectOption,
} from "@/components/ui";
import { IMAGE_SIZE, type Engine, type Settings } from "./engine";
import { METRES } from "./grid";
import { EXPORT_SIZES } from "./options";

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const round = (v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: 2 });

export function ExportMenu({
  engine,
  settings,
  disabled,
}: {
  engine: () => Engine | null;
  settings: Settings;
  disabled: boolean;
}) {
  const [size, setSize] = useState(1025);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const save = async (
    make: (engine: Engine) => Blob | Promise<Blob>,
    name: string,
  ) => {
    const target = engine();
    if (!target || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      download(await make(target), `cartographer-${name}`);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const { sea, mapKm, style } = settings;
  const low = Math.round(-sea * METRES).toLocaleString();
  const high = Math.round((1 - sea) * METRES).toLocaleString();
  const facts: [string, string][] = [
    ["Black", `${low} m`],
    ["White", `${high} m`],
    ["Point spacing", `${round((mapKm * 1000) / (size - 1))} m`],
    [
      "Unity terrain size",
      `${round(mapKm * 1000)} × ${METRES.toLocaleString()} × ${round(mapKm * 1000)}`,
    ],
    ["Unreal scale X, Y", round((mapKm * 100000) / (size - 1))],
    ["Unreal scale Z", round((METRES * 100) / 512)],
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" disabled={disabled} className="flex-1">
          <Download />
          Export
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Heightmap</span>
            <Select
              aria-label="Export size"
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            >
              {EXPORT_SIZES.map((option) => (
                <SelectOption key={option.size} value={option.size}>
                  {option.size} × {option.size} ({option.note})
                </SelectOption>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                save(
                  (e) => e.exportHeightmap(size, "png"),
                  `heightmap-${size}.png`,
                )
              }
            >
              16-bit PNG
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                save(
                  (e) => e.exportHeightmap(size, "raw"),
                  `heightmap-${size}.raw`,
                )
              }
            >
              16-bit RAW
            </Button>
          </div>
          <dl className="text-xs tabular-nums">
            {facts.map(([name, value]) => (
              <div key={name} className="flex justify-between gap-2 py-0.5">
                <dt className="text-muted-foreground">{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground text-xs leading-snug">
            RAW is little-endian (Windows byte order), top row first.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              save((e) => e.exportSplatmap(size), `splatmap-${size}.png`)
            }
          >
            Splatmap
          </Button>
          <p className="text-muted-foreground text-xs leading-snug">
            Texture weights at the same size: red rock, green grass, blue snow.
            What is left over is sand.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => save((e) => e.exportImage(), `${style}.png`)}
          >
            Map image
          </Button>
          <p className="text-muted-foreground text-xs leading-snug">
            The whole map in the current style, at {IMAGE_SIZE} × {IMAGE_SIZE}.
          </p>
        </div>
        {failed && (
          <p role="alert" className="text-destructive text-xs">
            That export didn&apos;t work. A smaller size may help.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
