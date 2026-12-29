import { useEffect, useState } from "react";
import { fitSliceLabel, layoutPillRing, type LabelFit, type PillRing, type SliceShape } from "./wheelLabelFit";

/**
 * Text widths measured with the interface font, kept in memory: the wheel is drawn again at
 * each movement of the pointer, so nothing is measured or placed twice.
 */
const FONT = '"Kaona Inter", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const WEIGHT = 500;
const MAX_ENTRIES = 4000;

const widths = new Map<string, number>();
const fits = new Map<string, LabelFit[]>();
const pillRings = new Map<string, PillRing>();
const listeners = new Set<() => void>();
let context: CanvasRenderingContext2D | null = null;
let watching = false;

function forgetMeasures() {
  widths.clear();
  fits.clear();
  pillRings.clear();
  listeners.forEach((notify) => notify());
}

/** Before the font file is there, the widths are those of a replacement font: measured again once loaded. */
function watchFont() {
  if (watching || typeof document === "undefined" || !document.fonts) return;
  watching = true;
  document.fonts.addEventListener("loadingdone", forgetMeasures);
  document.fonts.load(`${WEIGHT} 10px "Kaona Inter"`, "Aé").catch(() => {});
  document.fonts.load(`${WEIGHT} 10px "Kaona Inter"`, "ğş").catch(() => {});
}

export function measureText(text: string, fontSize: number): number {
  watchFont();
  const key = `${fontSize}|${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context = context || document.createElement("canvas").getContext("2d");
  if (!context) return text.length * fontSize * 0.6;
  context.font = `${WEIGHT} ${fontSize}px ${FONT}`;
  const width = context.measureText(text).width;
  if (widths.size > MAX_ENTRIES) widths.clear();
  widths.set(key, width);
  return width;
}

/** Draws the component again when the widths change (font loaded). */
export function useTextMetrics(): void {
  const [, setVersion] = useState(0);
  useEffect(() => {
    watchFont();
    const notify = () => setVersion((v) => v + 1);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  }, []);
}

/**
 * Names of one ring. They all get the same size: the largest one that suits every name,
 * so that a long name does not stand out in small print next to the others.
 */
export function fitRing(
  items: { text: string; shape: SliceShape }[],
  opts: { iconSize: number; fontSizes: number[]; maxLines: number }
): LabelFit[] {
  const key = JSON.stringify([items, opts]);
  const known = fits.get(key);
  if (known) return known;
  const place = (fontSizes: number[]) =>
    items.map(({ text, shape }) => fitSliceLabel({ ...opts, text, shape, fontSizes, measure: measureText }));
  let result = place(opts.fontSizes);
  const smallest = Math.min(...result.map((fit) => fit.fontSize));
  if (result.some((fit) => fit.fontSize !== smallest)) result = place([smallest]);
  if (fits.size > 300) fits.clear();
  fits.set(key, result);
  return result;
}

/** Pills of one ring and their names, placed once for the same names and the same size. */
export function fitPillRing(opts: Omit<Parameters<typeof layoutPillRing>[0], "measure">): PillRing {
  const key = JSON.stringify(opts);
  const known = pillRings.get(key);
  if (known) return known;
  const ring = layoutPillRing({ ...opts, measure: measureText });
  if (pillRings.size > 300) pillRings.clear();
  pillRings.set(key, ring);
  return ring;
}
