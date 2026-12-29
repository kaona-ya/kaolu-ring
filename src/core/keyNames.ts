import type { SupportedLocale } from "../types/wheel";
import { ST, fmt } from "./i18nStudio.ts";

/** Characters of the keys on the current keyboard, by physical key ("Period" → "."). */
export type KeyboardLayout = Pick<ReadonlyMap<string, string>, "get">;

/** Keys the recorder saves with their number alone, by system: number → physical key. */
const LINUX_KEYS: Record<number, string> = {
  12: "Minus", 13: "Equal", 26: "BracketLeft", 27: "BracketRight", 29: "Ctrl", 39: "Semicolon", 40: "Quote",
  41: "Backquote", 42: "Shift", 43: "Backslash", 51: "Comma", 52: "Period", 53: "Slash", 54: "Shift",
  55: "Numpad*", 56: "Alt", 58: "CapsLock", 69: "NumLock", 70: "ScrollLock", 71: "Numpad7", 72: "Numpad8", 73: "Numpad9",
  74: "Numpad-", 75: "Numpad4", 76: "Numpad5", 77: "Numpad6", 78: "Numpad+", 79: "Numpad1", 80: "Numpad2", 81: "Numpad3",
  82: "Numpad0", 83: "Numpad.", 86: "IntlBackslash", 89: "IntlRo", 96: "NumpadEnter", 97: "Ctrl", 98: "Numpad/",
  99: "PrintScreen", 100: "AltGr", 102: "Home", 104: "PageUp", 107: "End", 109: "PageDown", 110: "Insert",
  113: "VolumeMute", 114: "VolumeDown", 115: "VolumeUp", 117: "Numpad=", 119: "Pause", 124: "IntlYen", 125: "Super",
  126: "Super", 127: "Menu", 163: "MediaNext", 164: "MediaPlayPause", 165: "MediaPrev", 166: "MediaStop",
  186: "F16", 187: "F17", 188: "F18", 189: "F19", 190: "F20", 191: "F21", 192: "F22", 193: "F23", 194: "F24",
};
const MAC_KEYS: Record<number, string> = {
  10: "IntlBackslash", 24: "Equal", 27: "Minus", 30: "BracketRight", 33: "BracketLeft", 39: "Quote", 41: "Semicolon",
  42: "Backslash", 43: "Comma", 44: "Slash", 47: "Period", 50: "Backquote", 54: "Cmd", 55: "Cmd", 56: "Shift",
  57: "CapsLock", 58: "Option", 59: "Ctrl", 60: "Shift", 61: "Option", 62: "Ctrl", 63: "Fn", 65: "Numpad.", 67: "Numpad*",
  69: "Numpad+", 71: "NumLock", 72: "VolumeUp", 73: "VolumeDown", 74: "VolumeMute", 75: "Numpad/", 76: "NumpadEnter",
  78: "Numpad-", 81: "Numpad=", 82: "Numpad0", 83: "Numpad1", 84: "Numpad2", 85: "Numpad3", 86: "Numpad4", 87: "Numpad5",
  88: "Numpad6", 89: "Numpad7", 91: "Numpad8", 92: "Numpad9", 93: "IntlYen", 94: "IntlRo", 114: "Insert", 115: "Home",
  116: "PageUp", 119: "End", 121: "PageDown",
};
const WINDOWS_KEYS: Record<number, string> = {
  20: "CapsLock", 93: "Menu", 96: "Numpad0", 97: "Numpad1", 98: "Numpad2", 99: "Numpad3", 100: "Numpad4", 101: "Numpad5",
  102: "Numpad6", 103: "Numpad7", 104: "Numpad8", 105: "Numpad9", 106: "Numpad*", 107: "Numpad+", 109: "Numpad-",
  110: "Numpad.", 111: "Numpad/", 144: "NumLock", 145: "ScrollLock", 178: "MediaStop",
};

/** Keys that print a sign: the one of the current keyboard, or the usual one when it is unknown. */
const SIGNS: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Backquote: "`",
  Backslash: "\\", Comma: ",", Period: ".", Slash: "/", IntlBackslash: "<", IntlRo: "_", IntlYen: "¥",
};

/**
 * Name of a recorded key, as shown in the steps of a macro. A key saved with its number alone
 * ("Key42", "VK_96") gets its name on this system, the one where the macro would be played.
 */
export function recordedKeyName(locale: SupportedLocale, platform: string, key: string, layout?: KeyboardLayout | null): string {
  const number = Number(/^(?:Key|VK_)(\d+)$/.exec(key)?.[1] ?? NaN);
  if (Number.isNaN(number)) return key;
  const keys = platform === "win32" ? WINDOWS_KEYS : platform === "darwin" ? MAC_KEYS : LINUX_KEYS;
  const name = keys[number];
  if (!name) return fmt(ST(locale, "macro.keyNumber"), number);
  if (name.startsWith("Numpad")) return fmt(ST(locale, "macro.keyNumpad"), name.slice(6));
  const sign = SIGNS[name];
  return sign ? layout?.get(name)?.toUpperCase() || sign : name;
}
