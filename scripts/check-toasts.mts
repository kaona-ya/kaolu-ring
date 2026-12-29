/**
 * Short messages shown to the user (toasts of the wheel and of the Studio): none is written in one
 * or two languages only, and the gesture presets saved in French read in every language.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import typescript from "typescript";
import { SUPPORTED_LOCALES, trText } from "../src/core/i18n.ts";
import { PRESET_DIRECTIONS, PRESET_LOCALE_ORDER, PRESET_ROWS } from "../src/core/i18nPresets.ts";

const require = createRequire(import.meta.url);

/** Texts of the main process that are in native windows or saved data, not in a toast. */
const MAIN_NOT_A_TOAST = new Set([
  "File too large or unreadable.",
  "Open the folder",
  "Remote Notes",
  "General",
  "Ideas",
  "Choose a file to send",
  "Add to Drop Shelf",
]);
/** Names that are not words to translate. */
const NAMES = /\b(DPI|SunsetScreen)\b/g;

function parse(file: string) {
  const code = fs.readFileSync(file, "utf8");
  const kind = file.endsWith("tsx") ? typescript.ScriptKind.TSX : typescript.ScriptKind.JS;
  return typescript.createSourceFile(file, code, typescript.ScriptTarget.Latest, true, kind);
}

function walk(node: typescript.Node, visit: (n: typescript.Node) => void) {
  visit(node);
  typescript.forEachChild(node, (child) => walk(child, visit));
}

/** Words written in the code that `node` would show as they are. */
function hardCoded(node: typescript.Node): string[] {
  const found: string[] = [];
  const see = (text: string) => {
    if (/\p{L}{3}/u.test(text.replace(NAMES, ""))) found.push(text);
  };
  const value = (n: typescript.Node) => {
    if (typescript.isStringLiteralLike(n)) see(n.text);
    else if (typescript.isTemplateExpression(n)) {
      see(n.head.text);
      for (const span of n.templateSpans) {
        value(span.expression);
        see(span.literal.text);
      }
    } else if (typescript.isConditionalExpression(n)) {
      value(n.whenTrue);
      value(n.whenFalse);
    } else if (typescript.isBinaryExpression(n)) {
      value(n.left);
      value(n.right);
    } else if (typescript.isParenthesizedExpression(n)) value(n.expression);
  };
  value(node);
  return found;
}

const property = (object: typescript.Node, name: string) =>
  typescript.isObjectLiteralExpression(object)
    ? object.properties.find(
        (p): p is typescript.PropertyAssignment => typescript.isPropertyAssignment(p) && p.name.getText() === name,
      )?.initializer
    : undefined;

export function checkToasts(root: string) {
  const { PHRASES, PHRASE_LOCALES, localPhrase } = require(path.join(root, "electron", "native-phrases.cjs"));
  const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join();

  assert.deepEqual([...PHRASE_LOCALES, "en", "fr"].sort(), [...SUPPORTED_LOCALES].sort());
  for (const [en, row] of Object.entries(PHRASES as Record<string, string[]>)) {
    assert.equal(row.length, PHRASE_LOCALES.length, `native-phrases : « ${en} » incomplet`);
    for (const text of row) assert.ok(text.trim() && slots(text) === slots(en), `native-phrases : « ${en} » → « ${text} »`);
  }
  assert.equal(localPhrase("xx", "Prêt : {0}", "Ready: {0}", "a.png"), "Ready: a.png", "langue inconnue : anglais");
  assert.equal(localPhrase("de", "Prêt : {0}", "Ready: {0}", "{0}.png"), "Fertig: {0}.png", "un nom reste tel quel");

  const electron = path.join(root, "electron");
  const files = fs
    .readdirSync(electron, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".cjs") && f !== "native-phrases.cjs");
  const used = new Set<string>();
  const untranslated: string[] = [];
  const literals: string[] = [];
  for (const file of files) {
    const name = file.replaceAll("\\", "/");
    walk(parse(path.join(electron, file)), (node) => {
      if (!typescript.isCallExpression(node)) return;
      const callee = node.expression.getText();
      const [first, second] = node.arguments;
      if (callee === "broadcast" && first?.getText() === '"toast:notify"') {
        const label = second && property(second, "label");
        if (label) literals.push(...hardCoded(label).map((t) => `${name} : ${t}`));
      } else if (callee === "notify" && first) {
        literals.push(...hardCoded(first).map((t) => `${name} : ${t}`));
      }
      if (!/^(msgLocale|say)$/.test(callee) || !second) return;
      // Native dialogs still exist in French and English only; a toast does not.
      const isToast = (en: string) =>
        name === "main.cjs"
          ? !MAIN_NOT_A_TOAST.has(en)
          : /^(lan-share|selection-probe|integrations-engine|ipc\/macro-ipc|ipc\/system-ipc)\.cjs$/.test(name) ||
            (name === "ipc/config-ipc.cjs" &&
              typescript.isPropertyAssignment(node.parent) &&
              node.parent.name.getText() === "error");
      if (typescript.isTemplateExpression(second)) {
        if (isToast(second.getText())) untranslated.push(`${name} : valeur collée dans ${second.getText()}`);
        return;
      }
      if (!typescript.isStringLiteralLike(second)) return;
      const fr = first && typescript.isStringLiteralLike(first) ? first.text : undefined;
      const en = second.text;
      if (Object.hasOwn(PHRASES, en)) {
        used.add(en);
        assert.ok(fr !== undefined && slots(fr) === slots(en), `${name} : valeurs différentes entre « ${fr} » et « ${en} »`);
      } else if (isToast(en)) untranslated.push(`${name} : ${en}`);
    });
  }
  assert.deepEqual(literals, [], "Message écrit en dur dans le processus principal");
  assert.deepEqual(untranslated, [], "Message sans traduction dans electron/native-phrases.cjs");
  // The first notice of the launch guard is the only toast of elevation-guard.cjs.
  const launchNotice = Object.keys(PHRASES).find((en) => en.includes("commands and programs are not launched"));
  assert.ok(launchNotice && used.has(launchNotice), "Avis du mode Administrateur traduit");
  assert.deepEqual(Object.keys(PHRASES).filter((en) => !used.has(en)), [], "Ligne sans appelant");

  const components = path.join(root, "src", "components");
  const shown: string[] = [];
  for (const file of fs.readdirSync(components, { recursive: true }).map(String)) {
    if (!file.endsWith(".tsx")) continue;
    walk(parse(path.join(components, file)), (node) => {
      if (!typescript.isCallExpression(node)) return;
      const callee = node.expression.getText();
      const first = node.arguments[0];
      if (!first) return;
      if (callee === "showToast") shown.push(...hardCoded(first).map((t) => `${file} : ${t}`));
      if (callee === "setFlickBadge") {
        const label = property(first, "label");
        if (label) shown.push(...hardCoded(label).map((t) => `${file} : ${t}`));
      }
    });
  }
  assert.deepEqual(shown, [], "Message écrit en dur dans un composant");

  assert.deepEqual([...PRESET_LOCALE_ORDER, "fr"].sort(), [...SUPPORTED_LOCALES].sort());
  for (const [key, row] of Object.entries({ ...PRESET_ROWS, ...PRESET_DIRECTIONS })) {
    assert.ok(row.length === PRESET_LOCALE_ORDER.length && row.every((t) => t.trim()), `i18nPresets : « ${key} » incomplet`);
  }
  // Every preset name and second line of the Studio reads in English, hence in every language.
  const dashboard = fs.readFileSync(path.join(components, "StudioDashboard.tsx"), "utf8");
  const saved = [...dashboard.matchAll(/(?<![\w.])(?:label|subtitle): "((?:Haut|Bas|Gauche|Droite) · [^"]+)"/g)].map((m) => m[1]);
  assert.ok(saved.length > 20, "Préréglages de gestes trouvés");
  for (const text of saved) assert.notEqual(trText("en", text), text, `Préréglage non traduit : ${text}`);
  assert.equal(trText("de", "Droite · Ctrl+Win+Droite"), "Rechts · Ctrl+Win+Rechts");
  assert.equal(trText("fr", "Bas · Focus"), "Bas · Focus");
  assert.equal(trText("en", "Haut · mon dossier"), "Haut · mon dossier", "le texte de l'utilisateur reste tel quel");
}
