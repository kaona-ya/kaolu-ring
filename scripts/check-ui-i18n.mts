/**
 * Targeted regression checks (no native build needed):
 *  - text contrast of the light theme ("frost") and of the semantic status colors,
 *  - the action catalog is translated, by id, in all 15 official languages,
 *  - the "Report a bug" dialog texts exist in all 15 languages.
 *
 * Run: node --experimental-strip-types scripts/check-ui-i18n.mts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import typescript from "typescript";
import { ACTION_CATALOG, ACTION_CATEGORIES, inferSliceMetadata } from "../src/core/actionCatalog.ts";
import { CATALOG_EXTRA_FR } from "../src/core/actionCatalogExtras.ts";
import {
  CATALOG_TABLES,
  getCatalogTable,
  localizeCatalogCategory,
  localizeCatalogItem,
  translateCatalogText,
} from "../src/core/actionCatalogI18n.ts";
import { SUPPORTED_LOCALES, t, trText } from "../src/core/i18n.ts";
import { BUG_KEYS } from "../src/core/i18nBug.ts";
import { WEB_DEMO_ROWS } from "../src/web/webDemoTexts.ts";
import { APP_NAME } from "../src/core/suiteNames.ts";
import { firstSnippets } from "../src/core/quickSnippets.ts";
import { DEFAULT_MACRO_ROWS, DEFAULT_SLICE_ROWS } from "../src/core/i18nDefaults.ts";
import { tp } from "../src/core/i18nPanels.ts";
import { ts } from "../src/core/i18nShell.ts";
import { labelled, ST, STUDIO_LOCALE_ORDER, STUDIO_ROWS } from "../src/core/i18nStudio.ts";
import { recordedKeyName } from "../src/core/keyNames.ts";
import { keysFromText, pushPastAfter } from "../src/core/sliceEdits.ts";
import { checkToasts } from "./check-toasts.mts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
function logPass(label: string) {
  passed++;
  console.log(`✓ ${label}`);
}

// ─── Contrast helpers ────────────────────────────────────────────────────────
type RGBA = [number, number, number, number];

function parseColor(raw: string): RGBA {
  const v = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v);
  assert.ok(m, `Couleur illisible : ${raw}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function over(top: RGBA, base: RGBA): RGBA {
  const a = top[3];
  return [
    top[0] * a + base[0] * (1 - a),
    top[1] * a + base[1] * (1 - a),
    top[2] * a + base[2] * (1 - a),
    1,
  ];
}

function luminance([r, g, b]: RGBA): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: RGBA, bg: RGBA): number {
  const text = over(fg, bg);
  const l1 = luminance(text);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const css = fs.readFileSync(path.join(root, "src", "index.css"), "utf8").replace(/\r\n/g, "\n");

function cssBlock(selectorStart: string): Record<string, string> {
  const start = css.indexOf(selectorStart);
  assert.ok(start >= 0, `Bloc CSS introuvable : ${selectorStart}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const vars: Record<string, string> = {};
  for (const m of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return vars;
}

const rootVars = cssBlock(":root,\nhtml[data-theme=\"glass\"]");
const frostVars = { ...rootVars, ...cssBlock('html[data-theme="frost"]') };

// ─── 1. Light theme contrast ─────────────────────────────────────────────────
{
  const bg = parseColor(frostVars["--k-bg"]);
  const surfaces: Record<string, RGBA> = {
    "--k-bg": bg,
    "--k-surface": over(parseColor(frostVars["--k-surface"]), bg),
    "--k-panel-2": over(parseColor(frostVars["--k-panel-2"]), bg),
  };
  const textVars = ["--k-fg", "--k-muted", "--k-dim", "--k-accent", "--k-ok", "--k-warn", "--k-danger", "--k-info"];
  for (const name of textVars) {
    assert.ok(frostVars[name], `Variable de texte manquante en thème Clair : ${name}`);
    for (const [surfaceName, surface] of Object.entries(surfaces)) {
      const ratio = contrast(parseColor(frostVars[name]), surface);
      assert.ok(ratio >= 4.5, `Thème Clair : ${name} sur ${surfaceName} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
    }
  }
  logPass("Thème Clair : textes (fg, muted, dim, accent, ok, warn, danger, info) >= 4.5:1 sur fond, surface et panneau");

  // The "Enabled" badge: emerald-500 at 15 % over the card.
  const badgeBg = over([16, 185, 129, 0.15], surfaces["--k-surface"]);
  const okRatio = contrast(parseColor(frostVars["--k-ok"]), badgeBg);
  assert.ok(okRatio >= 4.5, `Badge « Enabled » en Clair : ${okRatio.toFixed(2)}:1 (< 4.5:1)`);
  const oldRatio = contrast(parseColor("#6ee7b7"), badgeBg);
  assert.ok(oldRatio < 2, "Garde-fou : l'ancienne teinte emerald-300 doit rester illisible sur ce fond (sinon le test ne prouve rien)");
  logPass(`Badge « Enabled » en Clair : ${okRatio.toFixed(1)}:1 (ancienne teinte : ${oldRatio.toFixed(2)}:1)`);

  // Dark themes: the semantic colors stay readable on every dark background.
  const darkBgs = [...css.matchAll(/html\[data-theme="(\w+)"\]\s*\{([^}]*)\}/g)]
    .filter((m) => m[1] !== "frost")
    .map((m) => ({ theme: m[1], bg: /--k-bg:\s*([^;]+);/.exec(m[2])?.[1] }))
    .filter((x) => x.bg);
  darkBgs.push({ theme: "glass", bg: rootVars["--k-bg"] });
  assert.ok(darkBgs.length >= 8, "8 thèmes attendus");
  for (const { theme, bg: themeBg } of darkBgs) {
    for (const name of ["--k-ok", "--k-warn", "--k-danger", "--k-info"]) {
      const ratio = contrast(parseColor(rootVars[name]), parseColor(themeBg as string));
      assert.ok(ratio >= 4.5, `Thème ${theme} : ${name} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
    }
  }
  logPass("Thèmes sombres : couleurs d'état >= 4.5:1");
}

// ─── 2. No raw light status shades left in the UI ────────────────────────────
{
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|css)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(/text-(emerald|amber|rose|sky|red)-[234]00\b/g)) {
          offenders.push(`${path.relative(root, full)}: ${m[0]}`);
        }
      }
    }
  };
  walk(path.join(root, "src"));
  assert.deepEqual(offenders, [], `Teintes claires brutes à remplacer par --k-ok/--k-warn/--k-danger/--k-info : ${offenders.slice(0, 5).join(", ")}`);
  logPass("Aucune teinte text-{emerald,amber,rose,sky,red}-[234]00");
}

// ─── 3. Action catalog translated by id in the 15 languages ──────────────────
const OFFICIAL = ["en", "fr", "es", "de", "it", "pt", "nl", "pl", "tr", "ru", "ar", "sv", "ja", "ko", "zh"];
{
  assert.deepEqual([...SUPPORTED_LOCALES].sort(), [...OFFICIAL].sort(), "Les 15 langues officielles Kaolu sont attendues");
  // No expected total: adding or removing an action is a product decision. What must hold is that
  // every action has a unique id, a known category and its texts in every language.
  const ids = ACTION_CATALOG.map((a) => a.id);
  const catIds = ACTION_CATEGORIES.map((c) => c.id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], "Identifiants d'actions en double");
  assert.deepEqual(ACTION_CATALOG.filter((a) => !catIds.includes(a.category)).map((a) => a.id), [], "Actions rangées dans une catégorie inconnue");
  // "sub_wheel" has its own editor (the slices of a folder), so no catalog action.
  assert.deepEqual(catIds.filter((id) => !ACTION_CATALOG.some((a) => a.category === id)), ["sub_wheel"], "Catégories sans aucune action");
  const extraKeys = Object.keys(CATALOG_EXTRA_FR);
  const shortcutRe = /\b(?:Ctrl|Alt|Shift|Win|Cmd|Fn)\s*\+\s*[A-Za-z0-9]+/g;

  for (const locale of OFFICIAL.filter((l) => l !== "fr")) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    assert.ok(table, `Table de catalogue manquante : ${locale}`);
    assert.deepEqual(Object.keys(table.actions).sort(), [...ids].sort(), `${locale} : ids d'actions différents du catalogue`);
    assert.deepEqual(Object.keys(table.categories).sort(), [...catIds].sort(), `${locale} : catégories différentes`);
    assert.deepEqual(Object.keys(table.extras).sort(), [...extraKeys].sort(), `${locale} : textes de repli différents`);
    for (const id of ids) {
      const row = table.actions[id];
      assert.equal(row.length, 3, `${locale}/${id} : [libellé, sous-titre, description] attendus`);
      for (const [i, text] of row.entries()) {
        assert.ok(typeof text === "string" && text.trim().length > 0, `${locale}/${id}[${i}] vide`);
        assert.ok(!/[\r\n]/.test(text), `${locale}/${id}[${i}] contient un retour à la ligne`);
      }
    }
    for (const id of catIds) for (const text of table.categories[id]) assert.ok(text.trim(), `${locale}/${id} catégorie vide`);
  }
  logPass(`Catalogue : ${ids.length} actions x ${catIds.length} catégories x textes de repli présents dans les 14 tables (en + 13 autres)`);

  // Key chords must be kept verbatim, whatever the language.
  for (const locale of OFFICIAL.filter((l) => l !== "fr")) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    for (const a of ACTION_CATALOG) {
      for (const chord of a.subtitle.match(shortcutRe) || []) {
        const modifiers = chord.split("+")[0].trim();
        assert.ok(
          table.actions[a.id][1].includes(modifiers),
          `${locale}/${a.id} : le raccourci « ${chord} » doit rester dans le sous-titre`,
        );
      }
      assert.ok(!/\+\s*(Gauche|Droite|Échap|Entrée|Suppr)\b/.test(table.actions[a.id][1]), `${locale}/${a.id} : nom de touche français dans un raccourci`);
    }
  }
  logPass("Catalogue : raccourcis clavier conservés, sans noms de touches français");

  // Real translations: non-Latin languages cannot share the French text.
  for (const locale of ["ru", "ar", "ja", "ko", "zh"]) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    let same = 0;
    for (const a of ACTION_CATALOG) if (table.actions[a.id][0] === a.label) same++;
    // Product names and slash commands (Kaolu Player, AGY /plan…) legitimately stay as they are.
    assert.ok(same <= 14, `${locale} : ${same} libellés identiques au français (traduction manquante ?)`);
    const script =
      locale === "ru" ? /[Ѐ-ӿ]/ : locale === "ar" ? /[؀-ۿ]/ : locale === "ja" ? /[぀-ヿ一-鿿]/ : locale === "ko" ? /[가-힯]/ : /[一-鿿]/;
    const otherScript = ACTION_CATALOG.filter((a) => !script.test(table.actions[a.id][2])).map((a) => a.id);
    assert.deepEqual(otherScript, [], `${locale} : descriptions sans un seul mot dans la bonne écriture`);
  }
  for (const locale of ["es", "de", "it", "pt", "nl", "pl", "tr", "sv", "en"]) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    let same = 0;
    for (const a of ACTION_CATALOG) if (table.actions[a.id][2] === a.description) same++;
    assert.ok(same <= 5, `${locale} : ${same} descriptions identiques au français`);
  }
  logPass("Catalogue : traductions réelles (écritures ru/ar/ja/ko/zh, descriptions différentes du français)");

  // Display helpers + stored French labels are shown in the UI language.
  const sample = ACTION_CATALOG.find((a) => a.id === "nav_task_view");
  assert.ok(sample, "nav_task_view attendu");
  for (const locale of OFFICIAL as Array<keyof typeof CATALOG_TABLES | "fr">) {
    const loc = localizeCatalogItem(locale, sample);
    assert.equal(loc.label, getCatalogTable(locale).actions[sample.id][0]);
    // A label stored in a user's config (copied from the French catalog) is translated at display time.
    assert.equal(trText(locale, sample.label), loc.label, `trText(${locale}) doit traduire le libellé stocké`);
    assert.equal(trText(locale, sample.subtitle), loc.subtitle, `trText(${locale}) doit traduire le sous-titre stocké`);
    const cat = localizeCatalogCategory(locale, ACTION_CATEGORIES[4]);
    assert.ok(cat.label && cat.shortLabel && cat.description);
  }
  assert.notEqual(trText("ja", sample.label), sample.label, "ja : libellé du catalogue traduit");
  assert.notEqual(trText("ar", sample.label), sample.label, "ar : libellé du catalogue traduit");
  assert.equal(translateCatalogText("de", "texte-inconnu-xyz"), undefined);
  assert.equal(trText("de", "Mon libellé personnel"), "Mon libellé personnel", "un texte utilisateur reste intact");
  // Texts produced by inferSliceMetadata for non-catalog actions are covered as well.
  const inferred = inferSliceMetadata({ type: "system_passthrough" });
  assert.equal(trText("en", inferred.label), CATALOG_TABLES.en.extras.x_native_click);
  assert.notEqual(trText("ja", inferred.subtitle), inferred.subtitle);
  logPass("Catalogue : libellés enregistrés (français) traduits à l'affichage dans les 15 langues");
}

// The editing slice: the label saved by earlier versions, the current one and the Logi import all read the same.
for (const saved of ["Action Ring", "Radial menu", "Menu radial"]) {
  for (const [locale, label] of [["en", "Radial menu"], ["fr", "Menu radial"], ["de", "Radialmenü"], ["ja", "ラジアルメニュー"]] as const) {
    assert.equal(trText(locale, saved), label, `trText(${locale}, ${saved})`);
  }
}
const speechName = ACTION_CATEGORIES.find((c) => c.id === "speech");
assert.ok(speechName, "dictation category");
for (const locale of SUPPORTED_LOCALES) {
  assert.equal(localizeCatalogCategory(locale, speechName).label, "Kaolu Voice", `dictation category (${locale})`);
}

// ─── 4. Bug dialog in the 15 languages ───────────────────────────────────────
{
  const en = Object.fromEntries(BUG_KEYS.map((k) => [k, t("en", k)]));
  for (const locale of OFFICIAL) {
    for (const key of [...BUG_KEYS, "bug.title", "bug.send"] as const) {
      const text = t(locale as never, key as never);
      assert.ok(text && text !== key, `${locale} : ${key} manquant`);
    }
    if (locale === "en") continue;
    let identical = 0;
    for (const key of BUG_KEYS) if (t(locale as never, key as never) === en[key]) identical++;
    assert.ok(identical <= 3, `${locale} : ${identical}/21 textes du dialogue de bug identiques à l'anglais`);
  }
  // The dialog must not expose a channel name or a domain name to the user.
  for (const locale of OFFICIAL) {
    for (const key of ["bug.subtitle", "bug.send", "bug.sentOk"] as const) {
      const text = t(locale as never, key as never);
      assert.ok(!/discord/i.test(text), `${locale}/${key} : aucun service nommé`);
      assert.ok(!/#|https?:|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(text.replace(/[.!。！]+$/, "")), `${locale}/${key} : ni salon ni domaine dans le texte`);
    }
  }
  logPass("Dialogue « Signaler un bug » : 23 clés traduites dans les 15 langues, sans nom de salon ni domaine");
}

// ─── 4 bis. Editing a slice or a macro step ──────────────────────────────────
{
  const slice = { action: { type: "none" }, pushPast: { mode: "dynamic_sub_fan" } } as never;
  const other = { action: { type: "hotkey", keys: ["Ctrl", "C"] } } as never;
  assert.equal(pushPastAfter(slice, other), null, "une nouvelle action ne garde pas l'éventail de l'ancienne");
  assert.deepEqual(pushPastAfter(slice, { action: { type: "none" } } as never), { mode: "dynamic_sub_fan" }, "même action : éventail gardé");
  assert.deepEqual(pushPastAfter({ action: { type: "none" }, pushPast: { mode: "sub_fan" } } as never, other), { mode: "sub_fan" }, "raccourcis choisis un par un : gardés");
  assert.deepEqual(keysFromText("Ctrl + Shift+N", ["Primary", "Shift", "M"], "Ctrl"), ["Primary", "Shift", "N"], "« Primary » reste commun aux deux systèmes");
  assert.deepEqual(keysFromText("Ctrl+N+", ["Ctrl", "M"], "Ctrl"), ["Ctrl", "N"], "« Ctrl » choisi reste « Ctrl »");
  logPass("Quartiers et macros : éventail et touches suivent l'action choisie");
}

// ─── 5. Studio rows complete in all 15 languages ─────────────────────────────
{
  const rowCount = Object.keys(STUDIO_ROWS).length;
  assert.ok(rowCount > 0, "STUDIO_ROWS vide");
  for (const [key, row] of Object.entries(STUDIO_ROWS)) {
    assert.equal(row.length, STUDIO_LOCALE_ORDER.length, `i18nStudio : ${key} doit avoir 15 langues`);
    for (let i = 0; i < row.length; i++) {
      assert.ok(row[i] && row[i].trim().length > 0, `i18nStudio : ${key}[${STUDIO_LOCALE_ORDER[i]}] vide`);
    }
  }
  const jaIdx = STUDIO_LOCALE_ORDER.indexOf("ja");
  const arIdx = STUDIO_LOCALE_ORDER.indexOf("ar");
  for (const key of ["topbar.pause", "settings.langDetected", "settings.themeDesc", "settings.livingCover"]) {
    const row = STUDIO_ROWS[key];
    assert.ok(row, `i18nStudio : ${key} manquant`);
    assert.notEqual(row[jaIdx], row[0], `${key} doit être traduit en ja`);
    assert.notEqual(row[arIdx], row[0], `${key} doit être traduit en ar`);
  }
  logPass(`i18nStudio : ${rowCount} lignes complètes dans les 15 langues`);
}

// ─── 6. One wording: the rows and the dictionaries say the same thing ─────────
{
  const readers = [t, tp, ts] as Array<(locale: never, key: never) => string>;
  for (const [key, row] of Object.entries(STUDIO_ROWS)) {
    STUDIO_LOCALE_ORDER.forEach((locale, i) => {
      for (const read of readers) {
        const text = read(locale as never, key as never);
        assert.ok(!text || text === key || text === row[i], `${key} (${locale}) : « ${text} » à l'écran, « ${row[i]} » dans les lignes`);
      }
    });
  }
  // The macros that come with the app are shown in the language of the interface.
  const { DEFAULT_CONFIG } = createRequire(import.meta.url)("../electron/default-config.cjs");
  for (const macro of DEFAULT_CONFIG.macros) {
    for (const saved of [macro.name, macro.description]) {
      assert.equal(DEFAULT_MACRO_ROWS[saved]?.filter(Boolean).length, 15, `macro d'origine sans traduction : ${saved}`);
      assert.notEqual(trText("ja" as never, saved), trText("en" as never, saved), saved);
    }
  }
  assert.equal(trText("fr" as never, "Ma macro"), "Ma macro", "nom choisi par l'utilisateur intact");
  for (const [saved, row] of Object.entries(DEFAULT_SLICE_ROWS)) {
    assert.equal(row.length, 14, saved);
    assert.ok(row.slice(1).every(Boolean), `quartier d'origine sans traduction : ${saved}`);
    assert.ok(row[0] || trText("fr" as never, saved) !== saved, `quartier d'origine sans français : ${saved}`);
  }
  // Everything the general profile shows on the wheel, fans included, is translated. Key combinations and
  // the names of the Kaolu apps stay as they are.
  const shown: string[] = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== "string") collect(value);
      else if (key === "label" || key === "subtitle") shown.push(value);
    }
  };
  const general = DEFAULT_CONFIG.profiles.find((p: { id: string }) => p.id === "global");
  collect([general.ring1, general.ring2]);
  assert.ok(shown.length > 40, "profil général non lu");
  const english = shown.filter((s) => !/^(Kaolu \w+|(Primary|Ctrl|Alt|Shift|Win)\+.*)$/.test(s) && trText("ja" as never, s) === trText("en" as never, s));
  assert.deepEqual(english, [], "profil général : textes restés en anglais");
  logPass("Textes : dictionnaires et lignes identiques, macros d'origine traduites dans les 15 langues");
}

// ─── 6b. Every text a screen asks for exists in the 15 languages ──────────────
{
  const readers: Record<string, (locale: never, key: never) => string> = { t, tp, ts, ST };
  // Settings shown only to an administrator account, key names and units.
  const same = /^(settings\.(logiHelper|thumbChords)|mouseRemap\.importFromLogi|macro\.killTitle$|mt\.(mb|gb)$|ed\.kindApp$|sl\.zoom$)/;
  const dir = path.join(root, "src", "components");
  const missing = new Set<string>();
  let asked = 0;
  for (const name of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, name), "utf8");
    for (const m of src.matchAll(/\b(t|tp|ts|ST)\(\s*\w+,\s*"([\w.]+)"/g)) {
      const [, fn, key] = m;
      asked++;
      const read = (locale: string) => readers[fn](locale as never, key as never);
      if (read("en") === key) missing.add(`${key} : aucun texte (${name})`);
      const english = OFFICIAL.filter((locale) => locale !== "en" && read(locale) === read("en"));
      if (english.length > 5 && !same.test(key)) missing.add(`${key} : anglais en ${english.join(", ")}`);
    }
  }
  // Same rule for the fixed names written in French in the screens.
  for (const name of fs.readdirSync(dir)) {
    for (const m of fs.readFileSync(path.join(dir, name), "utf8").matchAll(/\btrText\(\s*\w+,\s*"([^"]+)"\)/g)) {
      asked++;
      const english = OFFICIAL.filter((locale) => locale !== "en" && trText(locale as never, m[1]) === trText("en" as never, m[1]));
      // "Roadmaps & Notes": block of an administrator account.
      if (english.length > 5 && m[1] !== "Roadmaps & Notes") missing.add(`« ${m[1]} » : anglais en ${english.join(", ")}`);
    }
  }
  assert.ok(asked > 400, "appels de texte non lus");
  assert.deepEqual([...missing], [], "textes d'écran sans traduction");
  logPass(`Écrans : ${asked} textes demandés, tous traduits`);
}

// ─── 7. Icons, text sizes and control heights of the Studio ───────────────────
{
  const srcFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? srcFiles(p) : /\.tsx?$/.test(e.name) ? [p] : [];
    });
  const read = (p: string) => fs.readFileSync(p, "utf8");
  const icons = read(path.join(root, "src", "core", "icons.tsx"));
  const known = new Set([...icons.slice(icons.indexOf("ICON_MAP")).matchAll(/^ {2}([A-Z]\w+)[,:]/gm)].map((m) => m[1]));
  assert.ok(known.size > 100, "liste des icônes illisible");
  const unknown = new Set<string>();
  for (const file of srcFiles(path.join(root, "src"))) {
    const src = read(file);
    const names = [...src.matchAll(/\b(?:icon|name)[:=]\s*"([A-Z]\w+)"/g)].map((m) => m[1]);
    for (const m of src.matchAll(/<KaonaIcon[^>]*?name=\{([^}]*)\}/g)) names.push(...[...m[1].matchAll(/"([A-Z]\w+)"/g)].map((q) => q[1]));
    // Names of Kaolu apps and of people are not icons: an icon name is one CamelCase word used with KaonaIcon.
    for (const name of names) if (!known.has(name) && !/^(Kaolu|Raccourcis|Navigation|Macros?|Audio|Global)/.test(name)) unknown.add(`${name} (${path.basename(file)})`);
  }
  assert.deepEqual([...unknown], [], "icône inconnue : elle s'afficherait en étincelles");

  let controls = 0;
  const studio = ["StudioDashboard", "SliceActionEditor", "MacroStudioTab", "MiniToolsModal", "OnboardingModal", "FloatingDropShelf", "ShortcutDialog"];
  for (const name of studio) {
    const src = read(path.join(root, "src", "components", `${name}.tsx`));
    const sizes = [...src.matchAll(/\btext-\[([\d.]+)px\]/g)].map((m) => m[1]).filter((px) => px !== "11");
    assert.deepEqual(sizes, [], `${name} : tailles de texte hors de l'échelle (11, 12, 13, 14)`);
    // Heights written on buttons and fields: 24 (inside a chip), 32, 38, 44 (language tiles).
    const heights: string[] = [];
    const file = typescript.createSourceFile(name, src, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const visit = (node: typescript.Node) => {
      if ((typescript.isJsxOpeningElement(node) || typescript.isJsxSelfClosingElement(node)) && ["button", "input"].includes(node.tagName.getText())) {
        controls++;
        const cls = node.attributes.properties.find((p) => p.name?.getText() === "className")?.getText() || "";
        for (const m of cls.matchAll(/(?<=["`\s])h-([^\s"`]+)/g)) if (!["6", "8", "[38px]", "11"].includes(m[1])) heights.push(`h-${m[1]}`);
        if (node.tagName.getText() === "input" && /(?<=["`\s])py-/.test(cls)) heights.push(`champ sans hauteur : ${cls.slice(0, 60)}`);
      }
      typescript.forEachChild(node, visit);
    };
    visit(file);
    assert.deepEqual(heights, [], `${name} : hauteurs de commande hors de l'échelle (32 et 38 px)`);
  }
  assert.ok(controls > 150, "commandes du Studio non lues");
  logPass(`Studio : ${known.size} icônes connues, ${controls} commandes, quatre tailles de texte, deux hauteurs de commande`);
}

// ─── 8. A list the user emptied stays empty ──────────────────────────────────
{
  const mine = [{ id: "a", title: "Signature", body: "Merci" }];
  assert.deepEqual(firstSnippets([], JSON.stringify(mine)), [], "liste vidée : reste vide");
  assert.deepEqual(firstSnippets(undefined, JSON.stringify(mine)), mine, "copie de la page si les réglages n'ont rien");
  for (const saved of [null, "", "{", "{}"]) assert.deepEqual(firstSnippets(undefined, saved), [], "jamais d'exemples inventés");

  // Same rule where the settings are read and saved.
  const require = createRequire(import.meta.url);
  const { DEFAULT_CONFIG } = require("../electron/default-config.cjs");
  const main = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const start = main.indexOf("function deepMergeConfig(");
  const source = main.slice(start, main.indexOf("\nconst MAX_IMPORT_FILE_BYTES", start));
  const merge = new Function("DEFAULT_CONFIG", "DEFAULT_SECONDARY_TRIGGER", "usesWindowsKey", `${source}\nreturn deepMergeConfig;`)(DEFAULT_CONFIG, {}, () => false);
  assert.deepEqual(merge({ snippets: [] }).snippets, [], "réglages : une liste vidée reste vide");
  assert.deepEqual(merge({ snippets: mine }).snippets, mine);
  assert.equal(merge({}).snippets.length, DEFAULT_CONFIG.snippets.length, "première ouverture : les textes fournis");
  logPass("Textes rapides : une liste vidée reste vide");
}

// ─── 9. The space before a colon is French only ──────────────────────────────
{
  assert.equal(labelled("fr", "Étapes", 3), "Étapes\u00a0: 3");
  assert.equal(labelled("en", "Steps", 3), "Steps: 3");
  assert.equal(labelled("de", "Schritte"), "Schritte:");
  assert.equal(labelled("ja", "ステップ", 3), "ステップ：3");

  // Dictionaries: no other language has it.
  for (const [key, row] of Object.entries(STUDIO_ROWS))
    row.forEach((text, i) => {
      if (STUDIO_LOCALE_ORDER[i] !== "fr") assert.ok(!/\s:(\s|$)/.test(text), `${key} (${STUDIO_LOCALE_ORDER[i]}) : espace avant les deux-points`);
    });

  // Pages: « label: value » goes through labelled(), never a colon written after a value.
  const dir = path.join(root, "src", "components");
  const found: string[] = [];
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
    const file = typescript.createSourceFile(name, fs.readFileSync(path.join(dir, name), "utf8"), typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const report = (node: typescript.Node, text: string) =>
      found.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text.trim().slice(0, 40)}`);
    const visit = (node: typescript.Node): void => {
      if (typescript.isJsxText(node)) {
        const siblings = (node.parent as typescript.JsxElement).children;
        const before = siblings?.[siblings.indexOf(node) - 1];
        if (before && typescript.isJsxExpression(before) && /^\s*:(\s|$)/.test(node.text)) report(node, node.text);
      } else if (typescript.isTemplateSpan(node) && /^\s+: /.test(node.literal.text)) report(node, node.getText());
      typescript.forEachChild(node, visit);
    };
    visit(file);
  }
  assert.deepEqual(found, [], "deux-points écrits à la main après un libellé");
  logPass("Deux-points : précédés d'une espace en français seulement");
}

// ─── Recorded macros: every key has a name ───────────────────────────────────
{
  for (const locale of STUDIO_LOCALE_ORDER) {
    for (const platform of ["win32", "darwin", "linux"]) {
      for (let n = 1; n < 256; n++) {
        const name = recordedKeyName(locale, platform, platform === "win32" ? `VK_${n}` : `Key${n}`);
        assert.ok(name && !/^(Key|VK_)\d|\{\d\}|undefined/.test(name), `${locale} ${platform} ${n} : ${name}`);
      }
    }
  }
  assert.equal(recordedKeyName("fr", "linux", "Key42"), "Shift");
  assert.equal(recordedKeyName("fr", "darwin", "Key56"), "Shift");
  assert.equal(recordedKeyName("fr", "linux", "Key79"), "Pavé num. 1");
  assert.equal(recordedKeyName("de", "win32", "VK_97"), "Ziffernblock 1");
  assert.equal(recordedKeyName("fr", "linux", "Key240"), "Touche n° 240");
  const french = new Map([["Period", ":"], ["Semicolon", "m"]]);
  assert.equal(recordedKeyName("fr", "linux", "Key52", french), ":", "signe du clavier");
  assert.equal(recordedKeyName("fr", "linux", "Key39", french), "M");
  assert.equal(recordedKeyName("fr", "linux", "Key52"), ".", "clavier inconnu");
  // Under Windows these numbers depend on the keyboard used to record: no sign is guessed.
  for (const n of [186, 188, 190, 219, 222]) assert.equal(recordedKeyName("fr", "win32", `VK_${n}`, french), `Touche n° ${n}`, "Windows : aucun signe deviné");
  for (const key of ["A", "Shift", "Keypad", ";", ""]) assert.equal(recordedKeyName("fr", "linux", key), key, "nom déjà lisible");
  const macros = fs.readFileSync(path.join(root, "src/components/MacroStudioTab.tsx"), "utf8");
  assert.equal(macros.match(/"macro\.stepKey(Down|Up|Tap)"\), stepKey\(/g)?.length, 3, "étapes d'une macro : nom de la touche");
  logPass("Macros enregistrées : chaque touche a un nom, dans les 15 langues");
}

// ─── Narrow window: two texts of the slice panel in full ─────────────────────
{
  const editor = fs.readFileSync(path.join(root, "src/components/SliceActionEditor.tsx"), "utf8");
  assert.match(editor, /pl-9 \$\{searchQuery \? "pr-9" : "pr-3"\}/, "recherche : la place de la croix seulement avec un texte");
  assert.match(editor, /line-clamp-2 break-words">\s*\{trText\(effLocale, slice\.subtitle\)/, "sous-titre du quartier sur deux lignes");
  logPass("Fenêtre étroite : recherche et sous-titre du quartier en entier");
}

// ─── Sounds block: the kit's own text shows this app's name ───────────────────
{
  const kit = fs.readFileSync(path.join(root, "vendor/kaona-kit/1.3.0/kaona-sons-textes.js"), "utf8");
  const settings = fs.readFileSync(path.join(root, "src/components/KaonaSoundSettings.tsx"), "utf8");
  assert.equal(kit.match(/Kaona \{app\}/g)?.length, 15, "le texte du kit a changé");
  assert.match(settings, /all\.own\.replace\("Kaona \{app\}", APP_NAME\)/);
  assert.equal(APP_NAME, "Kaolu Ring");
  logPass("Sons : le nom de l'appli dans les 15 langues");
}

// ─── Web demo: guided tour ───────────────────────────────────────────────────
{
  for (const [key, row] of Object.entries(WEB_DEMO_ROWS) as [string, readonly string[]][]) {
    assert.equal(row.length, 15, key);
    assert.ok(row.every(Boolean), key);
    const slots = (text: string) => (text.match(/\{\d\}/g) || []).sort().join();
    for (const text of row) assert.equal(slots(text), slots(row[0]), `${key} : ${text}`);
  }
  logPass("Démo web : visite guidée dans les 15 langues");
}

// ─── Toasts and presets: never in one or two languages only ──────────────────
{
  checkToasts(root);
  logPass("Messages courts et préréglages : traduits, aucun écrit en dur");
}

console.log(`━━━ ${passed} VÉRIFICATIONS UI / I18N VERTES ✓ ━━━`);
