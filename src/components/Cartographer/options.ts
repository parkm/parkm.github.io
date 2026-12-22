import type { LucideIcon } from "lucide-react";
import {
  Blend,
  Droplets,
  Equal,
  Hand,
  Mountain,
  Ruler,
  Shovel,
  Stamp,
} from "lucide-react";
import type { Settings, Tool } from "./engine";
import type { Preset } from "./generate";
import type { MapStyle } from "./renderer";
import type { StampKind } from "./terrain";

export const TOOLS: {
  id: Tool;
  label: string;
  icon: LucideIcon;
  hint: string;
}[] = [
  {
    id: "raise",
    label: "Raise",
    icon: Mountain,
    hint: "Paint land upward. Hold Alt to lower, Shift to smooth.",
  },
  {
    id: "lower",
    label: "Lower",
    icon: Shovel,
    hint: "Dig valleys, bays and basins. Hold Alt to raise, Shift to smooth.",
  },
  {
    id: "flatten",
    label: "Flatten",
    icon: Equal,
    hint: "Level the ground. Alt-click the map to pick a height.",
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
    hint: "Press to place a landform and drag to position it.",
  },
  {
    id: "measure",
    label: "Measure",
    icon: Ruler,
    hint: "Drag a line to see its length and height profile. Drag either end to adjust it.",
  },
  {
    id: "pan",
    label: "Pan",
    icon: Hand,
    hint: "Drag to move the map. Scroll or pinch to zoom.",
  },
];

export const STAMPS: { id: StampKind; label: string }[] = [
  { id: "peak", label: "Peak" },
  { id: "volcano", label: "Volcano" },
  { id: "crater", label: "Crater" },
  { id: "mesa", label: "Mesa" },
  { id: "basin", label: "Basin" },
];

export const PRESETS: { id: Preset; label: string }[] = [
  { id: "island", label: "Island" },
  { id: "archipelago", label: "Archipelago" },
  { id: "coast", label: "Coastline" },
  { id: "highlands", label: "Highlands" },
  { id: "blank", label: "Blank sea" },
];

export const STYLE_OPTIONS: { id: MapStyle; label: string }[] = [
  { id: "topo", label: "Topo" },
  { id: "relief", label: "Relief" },
  { id: "natural", label: "Natural" },
  { id: "slope", label: "Slope" },
  { id: "height", label: "Height" },
];

export const INTERVAL_OPTIONS = [0, 10, 20, 50, 100, 200, 500];

export const EXPORT_SIZES = [
  { size: 513, note: "Unity" },
  { size: 1009, note: "Unreal" },
  { size: 1024, note: "full detail" },
  { size: 1025, note: "Unity" },
  { size: 2017, note: "Unreal" },
  { size: 2049, note: "Unity" },
];

export const SHORTCUTS: [string, string][] = [
  ["1 – 8", "Choose a tool"],
  ["[  ]", "Brush size"],
  ["Shift + scroll", "Brush size"],
  ["Shift + drag", "Smooth"],
  ["Alt + drag", "Swap raise and lower"],
  ["Alt + click", "Pick a height (Flatten)"],
  ["Scroll, + −", "Zoom"],
  ["Space or right drag", "Pan"],
  ["Arrow keys", "Pan"],
  ["0", "Fit map to window"],
  ["Ctrl/⌘ + Z", "Undo (add Shift to redo)"],
];

export const INITIAL: Settings = {
  tool: "raise",
  size: 72,
  strength: 0.5,
  hardness: 0,
  roughness: 0.7,
  level: null,
  stamp: "volcano",
  stampHeight: 1200,
  sea: 0.3,
  mapKm: 32,
  erosionSteps: 16,
  maxSlope: 40,
  style: "relief",
  contours: true,
  interval: 0,
  labels: true,
  rivers: true,
  riverShare: 0.001,
  azimuth: 315,
  altitude: 40,
  relief: 1,
};
