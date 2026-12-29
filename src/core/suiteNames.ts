// Names of the apps, all read from electron/brand.json.
import brand from "../../electron/brand.json" with { type: "json" };

export const BRAND = brand.brand;
export const APP_NAME = brand.app;
export const SUITE_NAME = brand.suite;
export const SUITE = brand.apps;

const APP_NAMES: Record<string, string> = {
  "kaona-capture": SUITE.clip,
  "kaona-speech": SUITE.voice,
  "kaona-flow": SUITE.voice,
  "kaona-darkroom": SUITE.lab,
  "kaona-sample": SUITE.lab,
  "kaona-create": SUITE.lab,
  "kaona-video": SUITE.player,
  "kaona-music": SUITE.player,
  "kaona-pdf": SUITE.files,
};

/** Name shown for an app id saved in an action. */
export function suiteAppName(appId: string): string {
  return APP_NAMES[appId] || SUITE_NAME;
}

// Earlier names, as saved in tile and profile labels by previous versions ("Kaona …", "Kao …", then the first "Kaolu …").
const EARLIER_NAMES: [RegExp, string][] = [
  [/\b(?:Kaona (?:Flow|Speech)|Kao Speak)\b/g, SUITE.voice],
  [/\b(?:Kaona Capture|Kao(?:lu|na)? Clip)\b/g, SUITE.clip],
  [/\bKao(?:lu|na)? Wheel\b/g, APP_NAME],
  [/\bKaona (?:Frame|Darkroom)\b/g, SUITE.lab],
  [/\bKaona (?:Video|Music)\b/g, SUITE.player],
  [/\bKaona PDF\b/g, SUITE.files],
  [/\bKao(?:na)? Lens\b/g, SUITE.cam],
  [/\bSuite Kao(?:na)?\b/g, SUITE_NAME],
  [/\bKao(?:na)? (Player|Files|Suite|Lab)\b/g, `${BRAND} $1`],
  // Tiles and profile of the default settings. Any other text with these words is the user's own.
  [/^(Global \(MX Master 3 & |Éventail |Enregistreur )Kao(?:na)?\b/, `$1${BRAND}`],
  [/^Apps Kao(?:na)? en arc$/, `Apps ${BRAND} en arc`],
  [/^Kao(?:na)? Vision-Aware$/, `${BRAND} Vision-Aware`],
];

/**
 * A saved text with the current app names. Settings are never rewritten for this: they may
 * be synced with a computer that still runs a previous version.
 */
export function withCurrentNames(text: string): string {
  if (!/\bKao(?:lu|na)?\b/.test(text)) return text;
  return EARLIER_NAMES.reduce((t, [from, to]) => t.replace(from, to), text);
}
