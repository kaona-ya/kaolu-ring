import type { SupportedLocale, TriggerBinding } from "../types/wheel";
import { ts } from "./i18nShell.ts";

/**
 * Name of a wheel shortcut in the language of the interface. The label saved with a shortcut is
 * the one of the day it was chosen: mouse buttons are named here, keys keep their label.
 */
export function triggerName(
  locale: SupportedLocale,
  trigger: Partial<Pick<TriggerBinding, "kind" | "mouseButton">> & Pick<TriggerBinding, "label">,
): string {
  if (trigger.kind === "mouse") {
    if (trigger.mouseButton === "MiddleClick") return ts(locale, "capture.middle");
    if (trigger.mouseButton === "Mouse4") return ts(locale, "capture.mouse4");
    if (trigger.mouseButton === "Mouse5") return ts(locale, "capture.mouse5");
  }
  return trigger.label;
}
