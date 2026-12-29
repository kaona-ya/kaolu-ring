// The settings file and the list of actions waiting for approval survive a damaged file:
// atomic writes, five backup copies, damaged file set aside, last good copy taken back, and
// the user is told. Uses the real functions of main.cjs, in a throw-away folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runMainFunctions, plain, startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);
export const CONFIG_NAME = "kaonawheel.config.json";
export const PENDING_NAME = "pending-approvals.json";
const fr = (a: string) => a;
const clone = (v: any) => JSON.parse(JSON.stringify(v));

const LIVE_CLOCK = {
  get t() {
    return Date.now();
  },
};

/** Timers fired by hand, in the order they are due. */
export function handTimers() {
  let list: Array<{ fn: () => void; ms: number }> = [];
  return {
    set: (fn: () => void, ms: number) => {
      const timer = { fn, ms };
      list.push(timer);
      return timer;
    },
    clear: (timer: any) => (list = list.filter((t) => t !== timer)),
    delays: () => list.map((t) => t.ms),
    /** Fires what is waiting now, not what these add. */
    fire: () => {
      const due = list;
      list = [];
      for (const t of due) t.fn();
    },
  };
}

/**
 * A Kaolu Ring started on `dir`: the settings and approvals of main.cjs on that folder.
 * `disk` stands for node:fs. What the app shows, sends to the pages or to the sync is in `seen`.
 */
export function startOn(dir: string, root: string, { clock = LIVE_CLOCK, disk = fs, timers = handTimers(), waitMs = 0 }: { clock?: { t: number }; disk?: any; timers?: ReturnType<typeof handTimers>; waitMs?: number } = {}) {
  const defaults = require("../electron/default-config.cjs");
  const { createSafeJsonStore } = require("../electron/safe-json-store.cjs");
  const { createPersistentSaver } = require("../electron/persistent-saver.cjs");
  const { createApprovalStore } = require("../electron/approval-store.cjs");
  const getConfigPath = () => path.join(dir, CONFIG_NAME);
  const seen = { notices: [] as Array<{ message: string; detail: string }>, toasts: [] as string[], sync: [] as string[], published: 0, asked: 0, reloads: 0 };
  const names = ["deepMergeConfig", "decodeConfigFile", "salvageConfigFile", "configStore", "loadConfig", "isConfigWaiting", "configSaver", "persistConfig", "publishConfig", "followBusyFiles", "approvalStore", "notifyRestoredFiles"];
  const app = runMainFunctions(root, names, {
    fs: disk,
    path,
    console: { error() {}, warn() {} },
    setTimeout: timers.set,
    createSafeJsonStore: (deps: any) => createSafeJsonStore({ ...deps, fs: disk, now: () => clock.t }),
    createPersistentSaver: (deps: any) => createPersistentSaver({ ...deps, setTimer: timers.set, clearTimer: timers.clear }),
    createApprovalStore: (deps: any) => createApprovalStore({ ...deps, fs: disk, now: () => clock.t }),
    buildRecoveryNotice: require("../electron/recovery-notice.cjs").buildRecoveryNotice,
    buildSaveFailureNotice: require("../electron/recovery-notice.cjs").buildSaveFailureNotice,
    configGuard: require("../electron/config-guard.cjs"),
    getDataDir: () => dir,
    msgLocale: fr,
    resolveEffectiveLocale: () => "fr",
    showDataNotice: (notice: any) => seen.notices.push(plain(notice)),
    dialog: { showMessageBox: async () => (seen.asked++, { response: 0 }) },
    broadcast: (channel: string, payload: any) => (channel === "toast:notify" ? seen.toasts.push(payload.label) : seen.published++),
    syncDaemonConfig() {},
    rebuildTrayMenu() {},
    dockVisibility: { onSettingChanged() {} },
    studioWindow: { isDestroyed: () => false, isVisible: () => true, webContents: { reload: () => seen.reloads++ } },
    isQuitting: false,
    lastRestoreNotice: "",
    DEFAULT_CONFIG: defaults.DEFAULT_CONFIG,
    DEFAULT_SECONDARY_TRIGGER: defaults.DEFAULT_SECONDARY_TRIGGER,
    usesWindowsKey: defaults.usesWindowsKey,
    getConfigPath,
    kaonaCloudSync: { markLocalConfigChanged: () => seen.sync.push("mark"), syncNow: async (reason: string) => seen.sync.push(`sync:${reason}`) },
    suppressCloudMark: false,
    configLoadResult: null,
    currentConfig: null,
  });
  app.currentConfig = app.loadConfig({ waitMs });
  app.notifyRestoredFiles();
  app.followBusyFiles();
  return Object.assign(app, { seen, timers });
}

/** Settings of someone who uses the app. */
export const mine = () => {
  const cfg = clone(require("../electron/default-config.cjs").DEFAULT_CONFIG);
  cfg.settings.onboardingCompleted = true;
  cfg.profiles.push({ id: "perso", name: "Mon profil", ring1: [], ring2: [] });
  cfg.snippets = [{ id: "s", title: "Signature", body: "Camille Exemple" }];
  return cfg;
};

export const hasProfile = (cfg: any, id: string) => cfg.profiles.some((p: any) => p.id === id);

export async function checkSettingsStore(root: string): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-settings-"));
  const newDir = (name: string) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    return dir;
  };
  /** Folder of someone who already saved their settings with this version. */
  const savedDir = (name: string) => {
    const dir = newDir(name);
    fs.writeFileSync(path.join(dir, CONFIG_NAME), JSON.stringify(mine()));
    const app = startOn(dir, root);
    app.currentConfig.settings.theme = "light";
    app.persistConfig();
    return dir;
  };

  try {
    // 1. Each way a file can be damaged: nothing is lost, the damaged file is kept, the app knows.
    const damages: Array<[string, (file: string) => void]> = [
      ["tronqué", (f) => fs.truncateSync(f, Math.floor(fs.statSync(f).size * 0.9))],
      ["vide", (f) => fs.writeFileSync(f, "")],
      ["rempli de zéros", (f) => fs.writeFileSync(f, Buffer.alloc(fs.statSync(f).size))],
      ["null", (f) => fs.writeFileSync(f, "null")],
      ["d'une autre forme", (f) => fs.writeFileSync(f, "[1,2]")],
      ["sans profil", (f) => fs.writeFileSync(f, '{"profiles":[]}')],
      ["avec des profils faux", (f) => fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), profiles: [1, null] }))],
      ["avec un profil sans boutons", (f) => fs.writeFileSync(f, JSON.stringify({ settings: { theme: "dark" }, profiles: [{ id: "perso" }] }))],
      ["avec profils null", (f) => fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), profiles: null }))],
      ["sans réglages", (f) => fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), settings: null }))],
      ["{}", (f) => fs.writeFileSync(f, "{}")],
    ];
    for (const [i, [label, damage]] of damages.entries()) {
      const dir = savedDir(`d${i}`);
      const file = path.join(dir, CONFIG_NAME);
      damage(file);
      const damagedBytes = fs.readFileSync(file);
      const app = startOn(dir, root);
      assert.ok(hasProfile(app.currentConfig, "perso"), `Fichier ${label} : le profil est toujours là`);
      assert.equal(app.currentConfig.settings.theme, "light", `Fichier ${label} : le dernier réglage enregistré est repris`);
      assert.equal(app.currentConfig.settings.onboardingCompleted, true, `Fichier ${label} : l'accueil ne revient pas`);
      app.currentConfig.settings.theme = "dark";
      app.persistConfig();
      assert.ok(hasProfile(JSON.parse(fs.readFileSync(file, "utf8")), "perso"), `Fichier ${label} : toujours là après un enregistrement`);
      const aside = fs.readdirSync(dir).filter((f) => f.includes(".damaged-"));
      assert.equal(aside.length, 1, `Fichier ${label} : mis de côté`);
      assert.deepEqual(fs.readFileSync(path.join(dir, aside[0])), damagedBytes, `Fichier ${label} : gardé tel quel`);
      assert.equal(app.configLoadResult.status, "restored", `Fichier ${label} : l'appli sait qu'elle a repris une copie`);
      assert.match(app.seen.notices[0]?.message || "", /copie de secours/, `Fichier ${label} : l'utilisateur est prévenu`);
    }

    // 2. No main file but copies (stopped between two steps): the copy is used, not the defaults.
    {
      const dir = savedDir("absent");
      fs.rmSync(path.join(dir, CONFIG_NAME));
      const app = startOn(dir, root);
      assert.ok(hasProfile(app.currentConfig, "perso"), "Fichier absent : la copie est reprise");
      assert.equal(app.configLoadResult.status, "restored");
      assert.ok(fs.existsSync(path.join(dir, CONFIG_NAME)), "Le fichier de réglages est réécrit tout de suite");
    }

    // 3. Real first run: defaults, nothing to report. A byte order mark is not damage.
    {
      const first = startOn(newDir("premier"), root);
      assert.equal(first.configLoadResult.status, "missing");
      assert.equal(first.currentConfig.settings.onboardingCompleted, false);
      const dir = newDir("bom");
      fs.writeFileSync(path.join(dir, CONFIG_NAME), "\ufeff" + JSON.stringify(mine()));
      const bom = startOn(dir, root);
      assert.equal(bom.configLoadResult.status, "ok");
      assert.ok(hasProfile(bom.currentConfig, "perso"));
    }

    // 4. Everything unreadable: defaults, the damaged file kept, and the app knows.
    {
      const dir = newDir("tout-abime");
      fs.writeFileSync(path.join(dir, CONFIG_NAME), "{abîmé");
      const app = startOn(dir, root);
      assert.equal(app.configLoadResult.status, "lost");
      app.persistConfig();
      assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".damaged-")).length, 1, "Le fichier abîmé n'est jamais écrasé");
    }

    // 5. A failed write (disk full) leaves the file as it was, and leaves no temporary file.
    {
      const { createSafeJsonStore } = require("../electron/safe-json-store.cjs");
      const dir = newDir("disque-plein");
      const file = path.join(dir, "x.json");
      const full = () => {
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      };
      createSafeJsonStore({ getPath: () => file }).save({ v: 1 });
      const store = createSafeJsonStore({ getPath: () => file, fs: { ...fs, writeSync: full, writeFileSync: full } });
      assert.throws(() => store.save({ v: 2 }), /ENOSPC/);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 1 }, "Disque plein : l'ancien fichier est intact");
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "Aucun fichier temporaire oublié");
      assert.throws(() => store.save(undefined), /./, "Jamais un fichier sans contenu");
    }

    // 6. Another program holds the file for a moment: the rename is tried again, then written in place.
    {
      const { createSafeJsonStore } = require("../electron/safe-json-store.cjs");
      const dir = newDir("verrou");
      const file = path.join(dir, "x.json");
      createSafeJsonStore({ getPath: () => file }).save({ v: 1 });
      const busy = (times: number) => {
        let left = times;
        return (from: string, to: string) => {
          if (to === file && left-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          fs.renameSync(from, to);
        };
      };
      createSafeJsonStore({ getPath: () => file, fs: { ...fs, renameSync: busy(2) } }).save({ v: 2 });
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 2 }, "Verrou bref : enregistré");
      createSafeJsonStore({ getPath: () => file, fs: { ...fs, renameSync: busy(1000) } }).save({ v: 3 });
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 3 }, "Verrou durable : enregistré quand même");
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
    }

    // 7. Five copies: the first is the last save, the others are spaced out in time, so moving a
    //    slider for a second does not replace them all. A damaged file never becomes a copy.
    {
      const { MAX_COPIES, COPY_SPACING_MS } = require("../electron/safe-json-store.cjs");
      assert.equal(MAX_COPIES, 5);
      const dir = newDir("copies");
      const clock = { t: Date.now() };
      const app = startOn(dir, root, { clock });
      const save = (name: string) => {
        app.currentConfig.scratchpad = { content: name, updatedAt: "" };
        app.persistConfig();
        const f = path.join(dir, "kaonawheel.config.backup-2.json");
        if (fs.existsSync(f) && Math.abs(fs.statSync(f).mtimeMs - Date.now()) < 5000 && !stamped.has(f + fs.readFileSync(f, "utf8"))) {
          stamped.add(f + fs.readFileSync(f, "utf8"));
          fs.utimesSync(f, clock.t / 1000, clock.t / 1000);
        }
      };
      const stamped = new Set<string>();
      const copies = () =>
        [1, 2, 3, 4, 5, 6]
          .map((n) => path.join(dir, `kaonawheel.config.backup-${n}.json`))
          .filter((f) => fs.existsSync(f))
          .map((f) => JSON.parse(fs.readFileSync(f, "utf8")).scratchpad.content);
      for (let hour = 1; hour <= 7; hour++) {
        clock.t += COPY_SPACING_MS + 1000;
        for (let i = 1; i <= 30; i++) save(`h${hour}-${i}`);
      }
      assert.deepEqual(copies(), ["h7-30", "h6-30", "h5-30", "h4-30", "h3-30"], "Cinq copies : la dernière, puis une par période");
    }

    // 8. Waiting approvals: same protection. With no good copy left, nothing becomes approved.
    {
      const guard = require("../electron/config-guard.cjs");
      const { createApprovalStore } = require("../electron/approval-store.cjs");
      const cli = { type: "open_target", targetKind: "cli", target: "outil-exemple.exe" };
      const config = { profiles: [{ ring1: [{ id: "s1", label: "x", action: cli }] }] };
      const descriptor = guard.describeSensitiveAction(cli);
      let asked = 0;
      const open = (dir: string) =>
        createApprovalStore({
          getStorePath: () => path.join(dir, PENDING_NAME),
          configGuard: guard,
          getConfig: () => config,
          dialog: { showMessageBox: async () => (asked++, { response: 0 }) },
          msgLocale: fr,
        });

      const dir = newDir("accords");
      open(dir).quarantineSensitive([descriptor]);
      fs.writeFileSync(path.join(dir, PENDING_NAME), '["abc');
      const again = open(dir);
      assert.equal(await again.ensureSensitiveApproved(descriptor), false, "Liste abîmée : l'action importée attend toujours l'accord");
      assert.equal(asked, 1, "La question est posée");
      assert.equal(again.getLoadResult().status, "restored");
      assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".damaged-")).length, 1);

      for (const f of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, f), "{");
      const lost = open(dir);
      assert.equal(await lost.ensureSensitiveApproved(descriptor), false, "Plus aucune copie lisible : l'accord est redemandé");
      assert.equal(asked, 2);
      assert.equal(lost.getLoadResult().status, "lost");

      const fresh = open(newDir("accords-neufs"));
      assert.equal(await fresh.ensureSensitiveApproved(descriptor), true, "Premier lancement : les actions déjà là ne demandent rien");
      assert.equal(asked, 2);
    }

    // 9. What the user reads: nothing when all is well, otherwise what happened and where the file is.
    {
      const { buildRecoveryNotice } = require("../electron/recovery-notice.cjs");
      assert.equal(buildRecoveryNotice({ settings: { status: "ok" }, approvals: { status: "missing" } }, { msgLocale: fr, locale: "fr" }), null);
      const at = Date.UTC(2026, 11, 20, 10, 0);
      const restored = buildRecoveryNotice(
        { settings: { status: "restored", copyTimeMs: at, damagedPath: "/data/x.damaged-1.json" }, approvals: { status: "ok" } },
        { msgLocale: fr, locale: "fr" }
      );
      assert.match(restored.message, /copie de secours/);
      assert.match(restored.detail, /2026/, "La date de la copie est dite");
      assert.match(restored.detail, /x\.damaged-1\.json/, "Le nom du fichier gardé est dit");
      const lost = buildRecoveryNotice({ settings: { status: "lost", damagedPath: "/data/y.json" }, approvals: { status: "lost" } }, { msgLocale: fr, locale: "fr" });
      assert.match(lost.message, /réglages/i);
      assert.match(lost.detail, /accord/i, "Les accords redemandés sont expliqués");
      const en = buildRecoveryNotice({ settings: { status: "ok" }, approvals: { status: "restored", copyTimeMs: at } }, { msgLocale: (_f: string, e: string) => e, locale: "en" });
      assert.ok(en.message && en.detail);
      assert.ok(!/\p{Extended_Pictographic}/u.test(plain(restored).message + restored.detail + lost.detail));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log("  ✓ Réglages : écriture sûre, cinq copies, fichier abîmé mis de côté et copie reprise, accords jamais perdus");
}

if (startedDirectly(import.meta.url)) await checkSettingsStore(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
