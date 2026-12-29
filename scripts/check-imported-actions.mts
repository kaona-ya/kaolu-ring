// A profile that comes from a file or from sync cannot type a text on its own: a shortcut keeps
// one key besides its modifiers, what would type a line is asked first, and a profile that
// reacts to a program or to the mouse buttons is confirmed before it is added.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { runMainFunctions, plain, startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);
const guard = require("../electron/config-guard.cjs");
const { registerConfigIpc } = require("../electron/ipc/config-ipc.cjs");
const { createApprovalStore } = require("../electron/approval-store.cjs");

const shortcut = (...keys: string[]) => ({ type: "shortcut", keys });
const slice = (id: string, action: unknown) => ({ id, label: id, icon: "Star", action });
const profile = (extra: Record<string, unknown> = {}) => ({ id: "recu", name: "Reçu", ring1: [], ring2: [], ...extra });

const TYPED = [
  shortcut("A", "B", "Enter"),
  shortcut("Ctrl", "A", "B"),
  shortcut("Shift", "a", " enter "),
  // One name that holds several keys: joined as it is by the Linux module.
  shortcut("a+b+Return"),
];
const ORDINARY = [
  shortcut("Ctrl", "C"),
  shortcut("Primary", "Shift", "P"),
  shortcut("Ctrl", "Alt", "Shift", "Win", "F4"),
  shortcut("RightCtrl", "RightAlt", "AltGraph", "E"),
  shortcut("Win"),
  shortcut("Ctrl", "Win"),
  shortcut("Ctrl", "+"),
  shortcut("Enter"),
  shortcut("VolumeUp"),
  shortcut("Alt", "É"),
  shortcut("Cmd", "Key10"),
];

/** App with the real guard, the real approval list and the real import. `answers`: one per dialog. */
function startApp(dir: string, file: unknown, answers: number[]) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const boxes: any[] = [];
  let config: any = { version: "2.0.0", settings: {}, profiles: [{ id: "global", name: "Global", isDefault: true, ring1: [], ring2: [] }], macros: [], snippets: [] };
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: ["x.json"] }),
    showMessageBox: async (...args: any[]) => {
      const box = args.at(-1);
      boxes.push(box);
      assert.ok(answers.length > 0, `Question non prévue : ${box.message}`);
      return { response: answers.shift() };
    },
  };
  const approvals = createApprovalStore({
    getStorePath: () => path.join(dir, "pending-approvals.json"),
    configGuard: guard,
    getConfig: () => config,
    dialog,
    msgLocale: (fr: string) => fr,
  });
  registerConfigIpc(
    { handle: (name: string, fn: any) => (handlers[name] = fn) },
    {
      configGuard: guard,
      approvals,
      dialog,
      getConfig: () => config,
      setConfig: (c: any) => (config = plain(c)),
      applyConfig: () => {},
      deepMergeConfig: (c: any) => plain(c),
      defaultConfig: config,
      getParentWindow: () => null,
      getDocumentsDir: () => "/docs",
      readImportedJsonFile: () => plain(file),
      writeTextFile: () => {},
      msgLocale: (fr: string) => fr,
      path,
    }
  );
  return { approvals, boxes, config: () => config, importProfile: () => handlers["profile:importSingle"]({}) };
}

export async function checkImportedActions(root: string): Promise<void> {
  // 1. What a file or sync may bring: one key besides the modifiers, wherever the action hides.
  for (const action of TYPED) {
    assert.equal(guard.sanitizeAction(action), null, `Écarté : ${action.keys.join(" ")}`);
    const inside = guard.sanitizeProfile(
      profile({
        ring1: [slice("garde", shortcut("Ctrl", "C")), slice("ecarte", action), slice("sous", { type: "sub_wheel", slices: [slice("ecarte", action)] })],
        ring2: [{ ...slice("eventail", shortcut("Ctrl", "V")), pushPast: { mode: "sub_fan", items: [slice("ecarte", action)] } }],
        stashedRing1: [slice("ecarte", action)],
        mouseButtons: { Mouse4: action, Mouse5: action, MiddleClick: action },
      })
    );
    assert.ok(!JSON.stringify(inside).includes("ecarte"), "Écarté des anneaux, des sous-roues et des éventails");
    assert.equal(inside.ring1[0].id, "garde", "Les autres actions restent");
    assert.equal(inside.mouseButtons, undefined, "Écarté des boutons de souris");
    const settings = guard.sanitizeImportedSettings({ tapAction: action, thumbChordLeftAction: action, thumbChordMiddleAction: action });
    assert.deepEqual(settings, {}, "Écarté des gestes");
  }
  for (const action of ORDINARY) {
    assert.deepEqual(guard.sanitizeAction(action), action, `Gardé : ${action.keys.join(" ")}`);
    assert.equal(guard.describeSensitiveAction(action), null, `Sans question : ${action.keys.join(" ")}`);
  }
  const { DEFAULT_CONFIG } = require("../electron/default-config.cjs");
  const defaults = plain(DEFAULT_CONFIG);
  assert.deepEqual(defaults.profiles.map((p: any) => guard.sanitizeProfile(p).ring1.length), defaults.profiles.map((p: any) => p.ring1.length), "Profils d'origine intacts");

  // 2. A text is asked first as soon as it holds a control character, shown in clear in the question.
  for (const code of [0x03, 0x09, 0x0a, 0x0d, 0x0f, 0x1b, 0x7f, 0x85, 0x2028, 0x2029]) {
    const text = `bonjour${String.fromCharCode(code)}`;
    assert.ok(guard.describeSensitiveAction({ type: "text_snippet", text }), `À confirmer : U+${code.toString(16)}`);
    assert.equal(guard.collectSensitive({ snippets: [{ id: "s", title: "", body: text }] }).length, 1);
  }
  assert.ok(guard.describeSensitiveAction({ type: "text_snippet", text: "un{tab}deux" }), "{tab} compte comme une tabulation");
  assert.equal(guard.describeSensitiveAction({ type: "text_snippet", text: "Bonjour, à demain — ça va ?" }), null);
  assert.equal(guard.describeSensitiveAction({ type: "text_snippet", text: "a\u000fb" }).detail, "a\u240fb", "Caractère invisible montré");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-imported-"));
  const inDir = (name: string) => (fs.mkdirSync(path.join(dir, name)), path.join(dir, name));
  try {
    // 3. The wheel itself: refused, nothing is typed; allowed, typed once and not asked again.
    const typed = shortcut("A", "B", "Enter");
    const holding = startApp(inDir("roue"), null, [0, 1]);
    holding.approvals.quarantineSensitive(guard.collectSensitive({ profiles: [profile({ mouseButtons: { Mouse4: typed } })] }));
    const sent: any[] = [];
    const order: string[] = [];
    const { executeWheelAction } = runMainFunctions(root, ["executeWheelAction"], {
      configGuard: guard,
      ensureSensitiveApproved: (d: unknown) => (order.push("question"), holding.approvals.ensureSensitiveApproved(d)),
      setOverlayClosedState: () => order.push("roue fermée"),
      maybeWarnUipiBlockedInput: () => {},
      sendToDaemon: (cmd: any) => sent.push(plain(cmd)),
    });
    assert.deepEqual(plain(await executeWheelAction(typed)), { ok: false, blocked: true }, "Refusé : bloqué");
    assert.deepEqual(sent, [], "Refusé : aucune touche envoyée");
    assert.deepEqual(order, ["roue fermée", "question"], "La roue ne cache pas la question");
    assert.equal(holding.boxes[0].defaultId, 0, "Entrée ne lance rien");
    assert.ok(holding.boxes[0].detail.includes("A + B + Enter"), "Les touches sont montrées");
    assert.equal((await executeWheelAction(typed)).ok, true);
    assert.equal((await executeWheelAction(typed)).ok, true);
    assert.equal(holding.boxes.length, 2, "Autorisé une fois : plus de question");
    assert.deepEqual(sent.map((c) => c.keys), [typed.keys, typed.keys]);
    await executeWheelAction(shortcut("Ctrl", "C"));
    assert.equal(holding.boxes.length, 2, "Raccourci ordinaire : jamais de question");
    assert.equal(sent.length, 3);

    // 4. Importing a profile that acts by itself: asked, Cancel by default and without a trace.
    const bindings: Array<[string, Record<string, unknown>, RegExp]> = [
      ["boutons de souris", { mouseButtons: { Mouse4: shortcut("Ctrl", "W") } }, /Mouse4.*Ctrl \+ W/s],
      ["programme", { matchExes: ["exemple.exe"] }, /exemple\.exe/],
      ["titre de fenêtre", { matchTitles: ["Exemple"] }, /Exemple/],
      ["programme enfant", { matchChildExes: ["enfant.exe"] }, /enfant\.exe/],
    ];
    for (const [name, extra, shown] of bindings) {
      const file = { profile: profile({ ring1: [slice("a", shortcut("Ctrl", "C"))], ...extra }) };
      const no = startApp(inDir(`${name} non`), file, [0]);
      assert.deepEqual(await no.importProfile(), { ok: false }, `${name} : Annuler n'importe rien`);
      assert.equal(no.config().profiles.length, 1);
      assert.match(no.boxes[0].detail, shown, `${name} : la question dit ce que fait le profil`);
      assert.deepEqual([no.boxes[0].defaultId, no.boxes[0].cancelId], [0, 0], "Entrée et Échap annulent");
      const yes = startApp(inDir(`${name} oui`), file, [1]);
      assert.equal((await yes.importProfile()).ok, true, `${name} : confirmé, importé`);
      assert.equal(yes.config().profiles.length, 2);
    }
    const calm = startApp(inDir("simple"), { profile: profile({ ring1: [slice("a", shortcut("Ctrl", "C"))] }) }, []);
    assert.equal((await calm.importProfile()).ok, true, "Profil sans rien d'automatique : pas de question");

    // 5. Both at once: a single question, which says both.
    const both = startApp(
      inDir("les deux"),
      { profile: profile({ matchExes: ["exemple.exe"], ring1: [slice("a", { type: "text_snippet", text: "bonjour\n" })], mouseButtons: { Mouse4: shortcut("A", "Enter") } }) },
      [1]
    );
    assert.equal((await both.importProfile()).ok, true);
    assert.equal(both.boxes.length, 1);
    assert.match(both.boxes[0].message, /exemple\.exe/);
    assert.equal(both.approvals.getPendingApprovals().size, 1, "Le texte sera demandé à la première utilisation");
    assert.equal(both.config().profiles[1].mouseButtons, undefined, "Le raccourci qui tape un texte n'est pas importé");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("  ✓ Actions importées ou synchronisées : une seule touche par raccourci, texte à valider confirmé, profil automatique confirmé");
}

if (startedDirectly(import.meta.url)) {
  await checkImportedActions(path.resolve(import.meta.dirname, ".."));
}
