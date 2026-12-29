/**
 * Places the icon and the name of a slice so that both stay inside the slice.
 * Pure geometry: the caller gives the function that measures a text, so the same code runs
 * in the wheel, in the Studio preview and in the checks.
 */

export type MeasureText = (text: string, fontSize: number) => number;

export interface SliceShape {
  innerR: number;
  outerR: number;
  /** Angle of the middle of the slice, in degrees, 0 = up, clockwise. */
  midDeg: number;
  /** Angle covered by the slice, in degrees. */
  spanDeg: number;
  /** Distance kept between the content and the edges of the slice, in pixels. */
  padding: number;
}

export interface LabelFit {
  /** Distance from the centre of the wheel to the centre of the icon + name block. */
  radius: number;
  fontSize: number;
  lines: string[];
  /** The name did not fit, even at the smallest size: the last line ends with "…". */
  cut: boolean;
}

export const LABEL_LINE_HEIGHT = 1.14;
export const LABEL_GAP = 3;

/** Width available around x = `cx` between the heights y0 and y1 (origin = centre of the wheel). */
export function widthInsideSlice(shape: SliceShape, cx: number, y0: number, y1: number): number {
  const { innerR, outerR, midDeg, spanDeg, padding } = shape;
  const mid = (midDeg * Math.PI) / 180;
  const half = (Math.min(spanDeg, 360) * Math.PI) / 360;
  const maxR = outerR - padding;
  const minR = innerR + padding;
  let left = -Infinity;
  let right = Infinity;
  const farY = Math.max(Math.abs(y0), Math.abs(y1));
  if (farY >= maxR) return 0;
  const outerHalf = Math.sqrt(maxR * maxR - farY * farY);
  left = Math.max(left, -outerHalf);
  right = Math.min(right, outerHalf);
  // Inner circle: only matters when the band crosses it.
  const nearY = y0 <= 0 && y1 >= 0 ? 0 : Math.min(Math.abs(y0), Math.abs(y1));
  if (nearY < minR) {
    const innerHalf = Math.sqrt(minR * minR - nearY * nearY);
    if (cx > innerHalf) left = Math.max(left, innerHalf);
    else if (cx < -innerHalf) right = Math.min(right, -innerHalf);
    else return 0;
  }
  // The two straight sides. Beyond a half turn they no longer bound a convex area.
  if (half < Math.PI / 2) {
    for (const side of [1, -1]) {
      // Inward normal of the side, in screen coordinates (y down).
      const a = mid + side * half;
      const nx = -side * Math.cos(a);
      const ny = -side * Math.sin(a);
      for (const y of [y0, y1]) {
        // nx * x + ny * y >= padding
        const rest = padding - ny * y;
        if (Math.abs(nx) < 1e-6) {
          if (rest > 1e-6) return 0;
        } else if (nx > 0) left = Math.max(left, rest / nx);
        else right = Math.min(right, rest / nx);
      }
    }
  }
  return Math.max(0, 2 * Math.min(cx - left, right - cx));
}

/**
 * Pieces of a name that may be separated by a line break: after a space, a hyphen or a slash. A
 * sign on its own ("75 %") stays with what comes before it.
 */
export function breakableParts(text: string): string[] {
  const parts: string[] = [];
  for (const word of text.trim().split(/\s+/)) {
    if (!word) continue;
    if (/^[%:;!?»]+$/.test(word) && parts.length > 0) {
      parts[parts.length - 1] += ` ${word}`;
      continue;
    }
    const pieces = word.match(/[^-/]+[-/]*|[-/]+/g) || [word];
    pieces.forEach((piece, i) => parts.push(i === 0 && parts.length > 0 ? ` ${piece}` : piece));
  }
  // Languages written without spaces may break between any two ideographs or kana.
  return parts.flatMap((part) =>
    /[\u3040-\u30ff\u3400-\u9fff]/.test(part)
      ? part.match(/ ?(?:[\u3040-\u30ff\u3400-\u9fff]|[^\u3040-\u30ff\u3400-\u9fff ]+)[\u30fc\u3001\u3002]*/g) || [part]
      : [part]
  );
}

/**
 * Long words of the action names, with the places where they may be hyphenated. Only used when the
 * whole word fits at no size.
 */
const HYPHENATION = [
  // French, Italian, Spanish, Portuguese
  "précom|poser", "precom|poner", "cuentago|tas", "conta|gocce", "precom|poni", "transfe|rência", "télécharge|ments", "personna|lisé",
  "personaliz|zato", "personali|zado", "imposta|zioni", "multi|media", "configura|ções", "convertis|seur", "redimen|sionner", "tempéra|ture",
  "réécri|ture", "lumino|sité", "notifica|ciones", "configu|ración", "portapa|peles", "redimen|sionar", "tempe|ratura", "administra|dor",
  "tempori|zador", "documen|tos", "reescri|tura", "decodifi|car", "mezcla|dor", "conver|titore", "ridimen|siona", "riscrit|tura", "lumino|sità",
  "marca|tore", "notifica|ções", "convi|dado",
  // German
  "wieder|herstellen", "laut|stärke", "laut|stärke|mixer", "laut|stärke|bogen", "benach|rich|tigungen", "anzeige|einstel|lungen", "zwischen|ablage",
  "medien|aktionen", "taschen|rechner", "eingangs|mikrofon", "vor|kompo|nieren", "einstel|lungen", "einstel|lungs", "klein|schreibung",
  "audio|ausgänge", "audio|ausgabe", "umformu|lieren", "kompri|mieren", "ausschnei|den", "rück|gängig", "wieder|holen", "sitzungs|ende",
  "rasier|messer", "schnell|notizen", "schnell|menü", "schnell|diktat", "farb|tempe|ratur", "sprach|modus", "sprach|marker", "system|menü",
  "original|größe", "geister|fenster", "kopf|hörer", "umschrei|ben", "verschie|ben", "decodie|ren", "kopie|ren", "schnei|den", "dash|board",
  // Dutch
  "instel|lingen", "geluids|instellingen", "scherm|instellingen", "symbolen|paneel", "vergren|delen", "bestands|acties", "mail|antwoord",
  "vast|leggen", "vast|zetten", "rechter|helft", "herschrij|ven", "compri|meren", "minima|liseren", "precom|positie", "bewer|kings|waaier",
  "invoer|microfoon", "gebieds|opname", "scherm|opname", "spraak|markering", "maxima|liseren", "bioscoop|focus", "venster|raster", "documen|ten",
  "cafeïne|modus", "spraak|modus", "reken|machine", "selectie|actie", "spook|venster", "systeem|menu", "deco|deren",
  // Swedish
  "inställ|ningar", "ljud|inställningar", "skärm|inställningar", "aktivitets|hanteraren", "nedladd|ningar", "inställnings|solfjäder",
  "redige|rings|solfjäder", "anteck|ning", "anteck|ningar", "snabb|anteck|ningar", "fjärr|instrument|panel", "ingångs|mikrofon", "helskärms|fångst",
  "förkom|ponera", "media|åtgärder", "fönster|rutnät", "omskriv|ning", "bioläges|fokus", "fil|utforskaren", "snabb|diktering", "snabb|snuttar",
  "natt|belysning", "symbol|panel", "system|meny", "fjärr|tavla", "fjärr|tavlor", "hör|lurar", "dikte|ring",
  // Polish, Turkish
  "dyktowa|nie", "prekom|pozycja", "maksyma|lizuj", "powiado|mienia", "przepi|sywanie", "wyszuki|wanie", "odtwa|rzanie", "ustawie|nia",
  "przecią|gnij", "systemo|we", "ponow|nie", "głośno|ści", "kompo|zisyon", "uygula|ma", "uygula|malar", "uygula|maları", "dönüştü|rücü",
  "boyut|landır", "geliş|tirme", "düzen|leme", "yakala|malar", "yakala|maları",
  // Russian
  "проециро|вание", "прекомпо|зиция", "уведом|ления", "переклю|чение", "перепи|сывание", "предыду|щая", "предыду|щий", "следую|щая", "приложе|ния",
  "приложе|ний", "приложе|ниям", "разделе|ние", "калькуля|тор", "изобра|жение", "восста|новить", "заблоки|ровать", "подклю|чить",
  // English, product name
  "precom|pose", "auto|nomous", "sunset|screen", "notifi|cations", "tempera|ture", "dicta|tion",
];
const SOFT_HYPHEN = "\u00ad";
const hyphenPoints = new Map(HYPHENATION.map((word) => [word.replaceAll("|", ""), word.split("|").map((p) => p.length)]));

/** Same pieces, with the long known words split where a hyphen may be drawn. */
export function hyphenatedParts(parts: string[]): string[] {
  return parts.flatMap((part) => {
    const [, space, word, end] = /^([^\p{L}]*)(\p{L}*)(.*)$/su.exec(part) || [];
    const lengths = word && hyphenPoints.get(word.toLowerCase());
    if (!lengths) return [part];
    let from = 0;
    return lengths.map((length, i) => {
      const piece = word.slice(from, (from += length));
      return (i === 0 ? space : "") + piece + (i === lengths.length - 1 ? end : SOFT_HYPHEN);
    });
  });
}

/** Text as drawn: a hyphen where the line ends inside a word, nothing elsewhere. */
function drawn(line: string): string {
  return line.endsWith(SOFT_HYPHEN) ? `${line.replaceAll(SOFT_HYPHEN, "")}-` : line.replaceAll(SOFT_HYPHEN, "");
}

/** Fills lines from top to bottom; null when the text needs more room. */
export function wrapInto(
  parts: string[],
  widths: number[],
  fontSize: number,
  measure: MeasureText
): string[] | null {
  const lines: string[] = [];
  let next = 0;
  for (const width of widths) {
    let line = "";
    while (next < parts.length) {
      const candidate = line ? line + parts[next] : parts[next].trimStart();
      if (measure(drawn(candidate), fontSize) > width) break;
      line = candidate;
      next++;
    }
    if (!line) return null;
    lines.push(drawn(line));
    if (next >= parts.length) return lines;
  }
  return null;
}

function cutInto(text: string, widths: number[], fontSize: number, measure: MeasureText): string[] {
  const lines: string[] = [];
  let rest = text.trim();
  widths.forEach((width, i) => {
    if (!rest) return;
    const last = i === widths.length - 1;
    if (!last) {
      const parts = breakableParts(rest);
      let line = "";
      let used = 0;
      while (used < parts.length) {
        const candidate = line ? line + parts[used] : parts[used].trimStart();
        if (measure(candidate, fontSize) > width) break;
        line = candidate;
        used++;
      }
      if (line) {
        lines.push(line);
        rest = parts.slice(used).join("").trimStart();
        return;
      }
    }
    if (lines.length < i) return;
    if (measure(rest, fontSize) <= width) {
      lines.push(rest);
      rest = "";
      return;
    }
    const chars = Array.from(rest);
    let keep = chars.length;
    while (keep > 0 && measure(chars.slice(0, keep).join("").trimEnd() + "…", fontSize) > width) keep--;
    if (keep > 0) lines.push(chars.slice(0, keep).join("").trimEnd() + "…");
    rest = "";
  });
  return lines;
}

/** Best place and size for one slice, or a shortened name when nothing fits. */
export function fitSliceLabel(opts: {
  text: string;
  shape: SliceShape;
  iconSize: number;
  fontSizes: number[];
  maxLines: number;
  measure: MeasureText;
}): LabelFit {
  const { text, shape, iconSize, fontSizes, maxLines, measure } = opts;
  const mid = (shape.midDeg * Math.PI) / 180;
  const middle = (shape.innerR + shape.outerR) / 2;
  const whole = breakableParts(text);
  const reach = (shape.outerR - shape.innerR) / 2;
  const radii: number[] = [middle];
  for (let d = 2; d < reach; d += 2) radii.push(middle + d, middle - d);

  const bands = (radius: number, fontSize: number, count: number) => {
    const cx = radius * Math.sin(mid);
    const cy = -radius * Math.cos(mid);
    const lineH = fontSize * LABEL_LINE_HEIGHT;
    const total = iconSize + LABEL_GAP + lineH * count;
    const top = cy - total / 2;
    if (widthInsideSlice(shape, cx, top, top + iconSize) < iconSize) return null;
    return Array.from({ length: count }, (_, i) => {
      // The letters fill about 80 % of the line height.
      const y = top + iconSize + LABEL_GAP + lineH * i;
      return widthInsideSlice(shape, cx, y + lineH * 0.1, y + lineH * 0.9);
    });
  };

  for (const parts of [whole, hyphenatedParts(whole)]) {
    for (const fontSize of fontSizes) {
      for (let count = 1; count <= maxLines; count++) {
        for (const radius of radii) {
          const widths = bands(radius, fontSize, count);
          const lines = widths && wrapInto(parts, widths, fontSize, measure);
          if (lines && lines.length === count) return { radius, fontSize, lines, cut: false };
        }
      }
    }
  }

  // Shortened name: the place that keeps the most letters.
  const fontSize = fontSizes[fontSizes.length - 1];
  let best: LabelFit = { radius: middle, fontSize, lines: [], cut: true };
  let bestLength = 0;
  for (let count = 1; count <= maxLines; count++) {
    for (const radius of radii) {
      const widths = bands(radius, fontSize, count);
      if (!widths) continue;
      const lines = cutInto(text, widths, fontSize, measure);
      // Fewer lines than planned: the block would be centred elsewhere than where it was measured.
      if (lines.length !== count) continue;
      const length = lines.join("").length;
      if (length > bestLength) {
        bestLength = length;
        best = { radius, fontSize, lines, cut: true };
      }
    }
  }
  return best;
}

export interface PillLayout {
  radius: number;
  width: number;
  height: number;
}

/** Radius of the corners of a pill, at scale 1. */
export const PILL_CORNER = 14;

/**
 * Same size for every pill of a ring: as wide as possible without touching the next one,
 * the hub or the edge of the ring. The corners are round: they reach less far than those of a box.
 */
export function fitPills(opts: {
  count: number;
  innerR: number;
  outerR: number;
  height: number;
  maxWidth: number;
  gap: number;
  corner: number;
}): PillLayout {
  const { count, innerR, outerR, height, maxWidth, gap, corner } = opts;
  const at = (index: number, radius: number) => {
    const a = (index * 2 * Math.PI) / Math.max(1, count);
    return { x: radius * Math.sin(a), y: -radius * Math.cos(a) };
  };
  let best: PillLayout = { radius: (innerR + outerR) / 2, width: 0, height };
  for (let radius = innerR + height / 2; radius <= outerR; radius += 1) {
    let width = maxWidth;
    for (let i = 0; i < count; i++) {
      const p = at(i, radius);
      for (let j = i + 1; j < count; j++) {
        const q = at(j, radius);
        if (Math.abs(p.y - q.y) < height + gap) width = Math.min(width, Math.abs(p.x - q.x) - gap);
      }
      // Centres of the round corners, the farthest one and the nearest one.
      const farR = outerR - corner;
      const farY = Math.abs(p.y) + height / 2 - corner;
      if (farY >= farR) width = 0;
      else width = Math.min(width, 2 * (Math.sqrt(farR * farR - farY * farY) - Math.abs(p.x) + corner));
      const nearR = innerR + corner;
      const nearY = Math.max(0, Math.abs(p.y) - height / 2 + corner);
      if (nearY < nearR) width = Math.min(width, 2 * (Math.abs(p.x) + corner - Math.sqrt(nearR * nearR - nearY * nearY)));
    }
    if (width > best.width + 0.01) best = { radius, width, height };
  }
  return best;
}

/** The three dots of a folder, from the centre of its pill: on the lower edge, clear of the name. */
export function folderDots(height: number, scale: number): { x: number; y: number; r: number }[] {
  return [-7, 0, 7].map((x) => ({ x: x * scale, y: height / 2, r: (x === 0 ? 2.2 : 1.7) * scale }));
}

/** Name of a pill: the lines and the size that fit its width. */
export function fitPillLabel(opts: {
  text: string;
  width: number;
  fontSizes: number[];
  maxLines: number;
  measure: MeasureText;
}): { lines: string[]; fontSize: number; cut: boolean } {
  const { text, width, fontSizes, maxLines, measure } = opts;
  const whole = breakableParts(text);
  for (const parts of [whole, hyphenatedParts(whole)]) {
    for (const fontSize of fontSizes) {
      for (let count = 1; count <= maxLines; count++) {
        const lines = wrapInto(parts, Array(count).fill(width), fontSize, measure);
        if (lines) return { lines, fontSize, cut: false };
      }
    }
  }
  const fontSize = fontSizes[fontSizes.length - 1];
  return { lines: cutInto(text, Array(maxLines).fill(width), fontSize, measure), fontSize, cut: true };
}

export interface PillRing extends PillLayout {
  names: { lines: string[]; fontSize: number; cut: boolean }[];
}

const PILL_PADDING = 5;

/**
 * How far the pills of a ring go past its edges, at scale 1. There is no disc behind them. With
 * more than 8 slices the first ring needs more room outside: the second one leaves it.
 */
function pillRoom(isOuterRing: boolean, count: number, otherRingCount: number): { inside: number; outside: number } {
  if (isOuterRing) return { inside: otherRingCount > 8 ? -5 : 2, outside: 10 };
  if (otherRingCount > 0) return { inside: 2, outside: count > 8 ? 8 : 4 };
  return { inside: 2, outside: count > 8 ? 14 : 6 };
}

/**
 * Pills of one ring, with their names. Two lines of text; three when a name would be shortened
 * otherwise. Every pill has the same size, and every name the same font size.
 */
export function layoutPillRing(opts: {
  labels: string[];
  innerR: number;
  outerR: number;
  iconSize: number;
  fontSizes: number[];
  scale: number;
  isOuterRing: boolean;
  /** Slices of the other ring; 0 when this one is alone. */
  otherRingCount: number;
  measure: MeasureText;
}): PillRing {
  const { labels, innerR, outerR, iconSize, fontSizes, scale, isOuterRing, otherRingCount, measure } = opts;
  const count = labels.length;
  const room = pillRoom(isOuterRing, count, otherRingCount);
  const withLines = (maxLines: number): PillRing => {
    const margin = (isOuterRing ? 3.5 : 5) * scale;
    const pill = fitPills({
      count,
      innerR: innerR - room.inside * scale,
      outerR: outerR + room.outside * scale,
      height: iconSize + LABEL_GAP + maxLines * fontSizes[0] * LABEL_LINE_HEIGHT + 2 * margin,
      maxWidth: (isOuterRing ? 84 : 96) * scale,
      gap: 5 * scale,
      corner: PILL_CORNER * scale,
    });
    const width = pill.width - PILL_PADDING * 2 * scale;
    const fit = (sizes: number[]) => labels.map((text) => fitPillLabel({ text, width, fontSizes: sizes, maxLines, measure }));
    return { ...pill, names: fit([Math.min(...fit(fontSizes).map((name) => name.fontSize))]) };
  };
  const shortened = (ring: PillRing) => ring.names.filter((name) => name.cut).length;
  const two = withLines(2);
  if (shortened(two) === 0) return two;
  const three = withLines(3);
  return shortened(three) < shortened(two) ? three : two;
}
