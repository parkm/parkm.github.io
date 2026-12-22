import { useEffect, type RefObject } from "react";
import { MAX_SIZE, MIN_SIZE, type Engine, type Settings } from "./engine";
import { TOOLS } from "./options";

const PAN_STEP = 80;
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [PAN_STEP, 0],
  ArrowRight: [-PAN_STEP, 0],
  ArrowUp: [0, PAN_STEP],
  ArrowDown: [0, -PAN_STEP],
};

const matches = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

export function useShortcuts(
  engineRef: RefObject<Engine | null>,
  setSettings: React.Dispatch<React.SetStateAction<Settings>>,
) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const engine = engineRef.current;
      if (!engine) return;
      // Text fields keep every key, including their own undo.
      if (matches(e.target, "input, select, textarea")) return;
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase();
        if (key === "z") {
          e.preventDefault();
          if (e.shiftKey) engine.redo();
          else engine.undo();
        } else if (key === "y") {
          e.preventDefault();
          engine.redo();
        }
        return;
      }
      if (e.altKey) return;
      if (e.code === "Space") {
        if (matches(e.target, "button, summary, [role]")) return;
        e.preventDefault();
        if (!e.repeat) engine.setPanKey(true);
        return;
      }
      const arrow = ARROWS[e.key];
      if (arrow) {
        if (matches(e.target, "[role=slider], [role=dialog]")) return;
        e.preventDefault();
        engine.pan(...arrow);
        return;
      }
      const tool = TOOLS[Number(e.key) - 1];
      if (tool) {
        setSettings((s) => ({ ...s, tool: tool.id }));
      } else if (e.key === "[" || e.key === "]") {
        const factor = e.key === "[" ? 1 / 1.2 : 1.2;
        setSettings((s) => ({
          ...s,
          size: Math.min(MAX_SIZE, Math.max(MIN_SIZE, s.size * factor)),
        }));
      } else if (e.key === "+" || e.key === "=") {
        engine.zoom(1.4);
      } else if (e.key === "-") {
        engine.zoom(1 / 1.4);
      } else if (e.key === "0") {
        engine.resetView();
      }
    };
    const releasePan = () => engineRef.current?.setPanKey(false);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") releasePan();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releasePan);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releasePan);
    };
  }, [engineRef, setSettings]);
}
