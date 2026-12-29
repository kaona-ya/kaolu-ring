// Runs top-level functions of electron/main.cjs outside Electron, with test doubles for
// what they use. main.cjs cannot be required here (it starts the app), so the named
// functions are taken from its source as they are and evaluated in a separate context.
// A top-level `const x = create…({ … });` can be named too.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

export function runMainFunctions(root: string, names: string[], doubles: Record<string, unknown>): Record<string, any> {
  const source = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const { app: APP_NAME, slug: APP_SLUG, apps: SUITE, earlierNames: EARLIER_APP_NAMES } = JSON.parse(fs.readFileSync(path.join(root, "electron", "brand.json"), "utf8"));
  const context = vm.createContext({ APP_NAME, APP_SLUG, SUITE, EARLIER_APP_NAMES, setTimeout, clearTimeout, Buffer, URL, process, ...doubles }) as Record<string, any>;
  for (const name of names) {
    const start = source.search(new RegExp(`^(?:(?:async )?function ${name}\\(|const ${name} = )`, "m"));
    assert.ok(start >= 0, `main.cjs : ${name} introuvable`);
    const isConst = source.startsWith("const ", start);
    const end = source.indexOf(isConst ? "\n});\n" : "\n}\n", start);
    const text = source.slice(start, end + (isConst ? 5 : 3));
    vm.runInContext(isConst ? text.replace("const ", "var ") : text, context, { filename: `main.cjs#${name}` });
  }
  return context;
}

/** Objects made in the other context have another prototype: compare plain copies. */
export const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

/** True when the file was started directly (node --experimental-strip-types scripts/x.mts). */
export function startedDirectly(metaUrl: string): boolean {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(new URL(metaUrl).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
}
