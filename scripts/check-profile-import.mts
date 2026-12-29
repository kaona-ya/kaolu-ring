// Importing: a profile already there is never replaced without asking, and Undo after an
// import gives back the settings of before. Uses the real IPC module, the real merge of
// main.cjs and the real history of the Studio, in the order the messages really arrive.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runMainFunctions, plain, startedDirectly } from "./main-functions.mts";
import { ConfigHistory } from "../src/core/configHistory.ts";

const require = createRequire(import.meta.url);

type Box = { message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number };

export async function checkProfileImport(root: string): Promise<void> {
  const defaults = require("../electron/default-config.cjs");
  const configGuard = require("../electron/config-guard.cjs");
  const { registerConfigIpc } = require("../electron/ipc/config-ipc.cjs");
  const { deepMergeConfig } = runMainFunctions(root, ["deepMergeConfig"], {
    DEFAULT_CONFIG: defaults.DEFAULT_CONFIG,
    DEFAULT_SECONDARY_TRIGGER: defaults.DEFAULT_SECONDARY_TRIGGER,
    usesWindowsKey: defaults.usesWindowsKey,
  });

  /** App + Studio page. `answers`: one button index per dialog, in order. */
  const start = (file: unknown, answers: number[], untrusted: Array<{ fp: string }> = []) => {
    const handlers: Record<string, (...args: any[]) => any> = {};
    const boxes: Box[] = [];
    const approvalsLog: string[] = [];
    const applied: unknown[] = [];
    let waiting = false;
    const first = plain(defaults.DEFAULT_CONFIG);
    first.profiles.push({ id: "perso", name: "Mon profil", ring1: [{ id: "a", label: "Mon réglage", icon: "Star", action: { type: "shortcut", keys: ["Ctrl", "S"] } }], ring2: [] });
    let config = plain(deepMergeConfig(first, { isRuntimeSave: true }));
    // The page: config:updated replaces what it holds, as in StudioDashboard.tsx.
    const page = { config: plain(config), history: new ConfigHistory<any>() };
    registerConfigIpc(
      { handle: (name: string, fn: any) => (handlers[name] = fn) },
      {
        configGuard,
        getConfig: () => config,
        setConfig: (c: any) => (config = plain(c)),
        applyConfig: (opts?: unknown) => {
          applied.push(plain(opts ?? {}));
          page.config = plain(config);
        },
        isConfigWaiting: () => waiting,
        buildBootstrap: () => ({}),
        deepMergeConfig,
        defaultConfig: defaults.DEFAULT_CONFIG,
        approvals: {
          listUntrustedSensitive: () => untrusted,
          getLocallyTrustedFingerprints: () => new Set(),
          confirmImportOfSensitive: async () => (approvalsLog.push("asked"), answers.shift() === 1 ? "ask" : "cancel"),
          quarantineSensitive: () => approvalsLog.push("quarantine"),
          releaseSensitive: () => approvalsLog.push("release"),
        },
        dialog: {
          showOpenDialog: async () => ({ canceled: false, filePaths: ["x.json"] }),
          showMessageBox: async (_parent: unknown, box: Box) => {
            boxes.push(box);
            assert.ok(answers.length > 0, `Question non prévue : ${box.message}`);
            return { response: answers.shift() };
          },
        },
        getParentWindow: () => null,
        getDocumentsDir: () => "/docs",
        readImportedJsonFile: () => plain(file),
        writeTextFile: () => {},
        msgLocale: (fr: string) => fr,
        path,
      }
    );
    const invoke = async (name: string, ...args: any[]) => {
      const res = await handlers[name]({}, ...args);
      return res === undefined ? res : plain(res);
    };
    return { invoke, boxes, approvalsLog, applied, page, config: () => plain(config), setWaiting: (w: boolean) => (waiting = w) };
  };

  const received = { schema: "kaona-wheel-profile-v1", profile: { id: "perso", name: "Mon profil", ring1: [{ id: "z", label: "Autre", icon: "Star", action: { type: "shortcut", keys: ["Ctrl", "P"] } }] } };
  const named = (cfg: any, name: string) => cfg.profiles.filter((p: any) => p.name === name);
  const CANCEL = 0, KEEP_BOTH = 1, REPLACE = 2;

  // 1. Same id: three choices, the safe one by default.
  {
    const app = start(received, [CANCEL]);
    const before = app.config();
    assert.deepEqual(await app.invoke("profile:importSingle"), { ok: false }, "Annuler : rien n'est importé");
    assert.equal(app.boxes.length, 1, "Le profil existe déjà : une question est posée");
    assert.deepEqual(app.boxes[0].buttons, ["Annuler", "Garder les deux", "Remplacer"]);
    assert.equal(app.boxes[0].cancelId, CANCEL, "Échap annule");
    assert.equal(app.boxes[0].defaultId, KEEP_BOTH, "Entrée ne remplace jamais");
    assert.deepEqual(app.config(), before, "Annuler : les réglages ne bougent pas");
  }
  {
    const app = start(received, [KEEP_BOTH]);
    const res = await app.invoke("profile:importSingle");
    assert.equal(res.ok, true);
    const cfg = app.config();
    assert.equal(cfg.profiles.find((p: any) => p.id === "perso").ring1[0].label, "Mon réglage", "Garder les deux : le vôtre est intact");
    const added = cfg.profiles.find((p: any) => p.id === res.profile.id);
    assert.equal(added.ring1[0].label, "Autre", "Garder les deux : celui du fichier est ajouté");
    assert.equal(added.name, "Mon profil (2)", "Garder les deux : on peut les distinguer");
    assert.equal(new Set(cfg.profiles.map((p: any) => p.id)).size, cfg.profiles.length, "Chaque profil a son identifiant");
  }
  {
    const app = start(received, [REPLACE]);
    const res = await app.invoke("profile:importSingle");
    assert.equal(res.ok, true);
    assert.equal(named(app.config(), "Mon profil").length, 1);
    assert.equal(app.config().profiles.find((p: any) => p.id === "perso").ring1[0].label, "Autre", "Remplacer : celui du fichier");
  }

  // 2. New id: no question. An id used by the default profile is never shared nor replaced.
  {
    const app = start({ profile: { ...received.profile, id: "nouveau", name: "Nouveau" } }, []);
    assert.equal((await app.invoke("profile:importSingle")).profile.id, "nouveau");
  }

  // 3. The choice comes before the approval of programs: Cancel leaves no trace in that list.
  {
    const app = start(received, [CANCEL], [{ fp: "x" }]);
    await app.invoke("profile:importSingle");
    assert.deepEqual(app.approvalsLog, [], "Annuler : la liste des accords n'est pas touchée");
    const both = start(received, [KEEP_BOTH, 1], [{ fp: "x" }]);
    assert.equal((await both.invoke("profile:importSingle")).ok, true);
    assert.deepEqual(both.approvalsLog, ["asked", "quarantine"]);
  }

  // 4. Undo after each kind of import, or a reset, gives back the settings of before, and Redo the import.
  for (const [label, channel, file, answers] of [
    ["profil remplacé", "profile:importSingle", received, [REPLACE]],
    ["profil ajouté", "profile:importSingle", received, [KEEP_BOTH]],
    ["configuration entière", "wheel:importConfig", { version: defaults.DEFAULT_CONFIG.version, settings: { theme: "light" }, profiles: [{ id: "global", name: "Global", isDefault: true, ring1: [], ring2: [] }], macros: [] }, [1]],
    ["réglages par défaut", "wheel:resetDefaults", null, [1]],
  ] as Array<[string, string, unknown, number[]]>) {
    const app = start(file, [...answers]);
    const before = app.config();
    const res = await app.invoke(channel);
    assert.equal(res.ok, true, label);
    assert.notDeepEqual(app.config(), before, `${label} : l'import change bien les réglages`);
    assert.deepEqual(app.page.config, app.config(), "config:updated est arrivé avant la réponse");
    app.page.history.record(res.previousConfig);
    const imported = app.config();
    const back = app.page.history.undo(app.page.config);
    await app.invoke("wheel:saveConfig", back);
    assert.deepEqual(app.config(), before, `Annuler (${label}) : les réglages d'avant sont rendus`);
    await app.invoke("wheel:saveConfig", app.page.history.redo(app.page.config));
    assert.deepEqual(app.config(), imported, `Rétablir (${label}) : l'import revient`);
  }

  // 5. Reset: asked first, Cancel by default. Reset and full import keep a copy of the state before.
  {
    const app = start(null, [0]);
    const before = app.config();
    assert.deepEqual(await app.invoke("wheel:resetDefaults"), { ok: false }, "Réinitialiser, puis Annuler : rien ne change");
    assert.equal(app.boxes.length, 1, "Réinitialiser demande confirmation");
    assert.deepEqual([app.boxes[0].defaultId, app.boxes[0].cancelId], [0, 0], "Entrée et Échap annulent");
    assert.deepEqual(app.config(), before);
    assert.deepEqual(app.applied, []);

    const yes = start(null, [1]);
    const res = await yes.invoke("wheel:resetDefaults");
    assert.deepEqual(yes.config(), plain(defaults.DEFAULT_CONFIG));
    assert.deepEqual(res.previousConfig, before, "Réinitialiser rend l'état d'avant, pour Ctrl+Z");
    assert.deepEqual(yes.applied, [{ keepPrevious: true }], "Réinitialiser : copie de l'état d'avant demandée");
    const full = start({ version: "2.7.0", settings: {}, profiles: [{ id: "global", ring1: [] }] }, [1]);
    await full.invoke("wheel:importConfig");
    assert.deepEqual(full.applied, [{ keepPrevious: true }], "Import complet : copie de l'état d'avant demandée");

    // The settings of the user cannot be read yet: nothing replaces them, and it is said.
    for (const channel of ["wheel:resetDefaults", "wheel:importConfig", "profile:importSingle"]) {
      const busy = start(received, []);
      busy.setWaiting(true);
      const refused = await busy.invoke(channel);
      assert.equal(refused.ok, false);
      assert.match(refused.error, /pas encore pu être lus/);
      assert.deepEqual([busy.boxes.length, busy.applied.length], [0, 0], channel);
    }
    const studio = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
    const click = studio.slice(studio.indexOf("wheelBridge.resetDefaultConfig()"));
    assert.match(click.slice(0, 600), /recordHistory\(res\.previousConfig\)/, "Studio : la remise à zéro entre dans l'historique");
  }

  // 6. History: a snapshot is a copy, the redo list ends with a new change, 30 steps are kept.
  {
    const h = new ConfigHistory<{ n: number }>();
    assert.equal(h.undo({ n: 0 }), null);
    const live = { n: 1 };
    h.record(live);
    live.n = 99;
    assert.deepEqual(h.counts(), { undo: 1, redo: 0 });
    assert.deepEqual(h.undo({ n: 2 }), { n: 1 });
    assert.deepEqual(h.counts(), { undo: 0, redo: 1 });
    h.record({ n: 3 });
    assert.deepEqual(h.counts(), { undo: 1, redo: 0 });
    for (let i = 0; i < 40; i++) h.record({ n: i });
    assert.equal(h.counts().undo, 30);
  }
  console.log("  ✓ Import : Remplacer, Garder les deux ou Annuler ; Annuler après un import ou une remise à zéro rend les réglages d'avant");
}

if (startedDirectly(import.meta.url)) await checkProfileImport(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
