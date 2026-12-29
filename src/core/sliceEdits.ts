import type { WheelSlice } from "../types/wheel";

/**
 * What opens past the ring goes with the action: a new action brings its own list, or none.
 * Shortcuts the user chose one by one stay.
 */
export function pushPastAfter(
  slice: Pick<WheelSlice, "action" | "pushPast">,
  picked: { action: WheelSlice["action"]; presetPushPast?: WheelSlice["pushPast"] }
): WheelSlice["pushPast"] {
  if (picked.presetPushPast !== undefined) return picked.presetPushPast;
  const same = JSON.stringify(picked.action) === JSON.stringify(slice.action);
  return same || slice.pushPast?.mode === "sub_fan" ? slice.pushPast : null;
}

/** Keys typed as "Ctrl+Shift+N". "Primary" is shown as Ctrl or Cmd and stays "Primary" in the settings. */
export function keysFromText(text: string, before: readonly string[], primaryShown: string): string[] {
  const shared = before.includes("Primary");
  return text
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => (shared && k === primaryShown ? "Primary" : k));
}
