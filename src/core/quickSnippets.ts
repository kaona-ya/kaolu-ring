import type { QuickSnippetItem } from "../types/wheel";

/**
 * Quick texts to show first: those of the settings, an empty list included (the user deleted them
 * all), else the copy kept by the page. Never made-up examples.
 */
export function firstSnippets(fromSettings: QuickSnippetItem[] | undefined, saved: string | null): QuickSnippetItem[] {
  if (fromSettings) return fromSettings;
  try {
    const list = JSON.parse(saved || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
