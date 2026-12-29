// When the settings file cannot be read or written: a file held by another program is not a
// damaged file, a failed save is said and tried again, an old backup never brings back an old
// approval, and the state before an import or a reset always has its own copy.
// Uses the real functions of main.cjs in a throw-away folder, with a disk that refuses on demand.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startedDirectly } from "./main-functions.mts";
import { startOn, mine, hasProfile, handTimers, CONFIG_NAME, PENDING_NAME } from "./check-settings-store.mts";

const require = createRequire(import.meta.url);
const fr = (a: string) => a;
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const refuse = (code: string) => {
  throw Object.assign(new Error(code), { code });
};

/** node:fs, except that some files cannot be read, written or deleted while the test says so. */
function fakeDisk() {
  const no = { read: new Set<string>(), write: new Set<string>(), remove: new Set<string>() };
  let code = "EBUSY";
  let readsLeft = Infinity;
  const guard = (set: Set<string>, file: unknown) => {
    if (typeof file === "string" && set.has(path.basename(file))) refuse(code);
  };
  return {
    no,
    setCode: (c: string) => (code = c),
    /** The file is held for `n` attempts, then released. */
    releaseAfter: (n: number) => (readsLeft = n),
    fs: {
      ...fs,
      readFileSync: (file: any, ...rest: any[]) => {
        if (no.read.has(path.basename(String(file))) && readsLeft-- <= 0) no.read.delete(path.basename(String(file)));
        guard(no.read, file);
        return (fs.readFileSync as any)(file, ...rest);
      },
      writeFileSync: (file: any, ...rest: any[]) => (guard(no.write, file), (fs.writeFileSync as any)(file, ...rest)),
      renameSync: (from: any, to: any) => (guard(no.write, to), guard(no.write, from), fs.renameSync(from, to)),
      rmSync: (file: any, ...rest: any[]) => (guard(no.remove, file), (fs.rmSync as any)(file, ...rest)),
    },
  };
}

export async function checkSettingsTrouble(root: string): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-trouble-"));
  const newDir = (name: string) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    return dir;
  };
  const snapshot = (dir: string) => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), "latin1")]));
  /** Folder of someone who already used this version, or (copies: false) the one before. */
  const usedDir = (name: string, { copies = true } = {}) => {
    const dir = newDir(name);
    fs.writeFileSync(path.join(dir, CONFIG_NAME), JSON.stringify({ ...mine(), scratchpad: { content: "note d'avant", updatedAt: "" } }));
    if (copies) startOn(dir, root).persistConfig();
    return dir;
  };
  const note = (app: any) => app.currentConfig.scratchpad.content;
  const backup = (dir: string, n: number, name = CONFIG_NAME) => path.join(dir, name.replace(".json", `.backup-${n}.json`));

  try {
    // 1. Settings held by another program at startup: nothing is written, set aside nor synced.
    for (const [label, copies, code, said] of [
      ["avec des copies", true, "EBUSY", /utilisé par un autre programme/],
      ["sans copie", false, "EPERM", /pas le droit de lire/],
      ["sans droit", true, "EACCES", /pas le droit de lire/],
      ["erreur de lecture", true, "EIO", /disque/],
    ] as const) {
      const dir = usedDir(`occupe-${code}`, { copies });
      const before = snapshot(dir);
      const disk = fakeDisk();
      disk.setCode(code);
      disk.no.read.add(CONFIG_NAME);
      const app = startOn(dir, root, { disk: disk.fs });
      assert.equal(app.isConfigWaiting(), true, `Fichier occupé, ${label} : pas pris pour abîmé`);
      assert.equal(hasProfile(app.currentConfig, "perso"), copies, `Fichier occupé, ${label} : ce qui est lisible sert en attendant`);
      assert.match(app.seen.notices[0].message, said, `${code} : le message dit la vraie raison`);
      if (code !== "EBUSY") assert.doesNotMatch(Object.values(app.seen.notices[0]).join(), /autre programme/, code);
      app.currentConfig.settings.theme = "rose";
      app.persistConfig();
      app.persistConfig({ keepPrevious: true });
      app.timers.fire();
      app.timers.fire();
      assert.deepEqual(snapshot(dir), before, `Fichier occupé, ${label} : le dossier ne change pas d'un octet`);
      assert.deepEqual(app.seen.sync, [], `Fichier occupé, ${label} : rien n'est synchronisé ni marqué à synchroniser`);
      assert.equal(app.seen.notices.length, 1, "Le message n'est pas répété");
      assert.throws(() => app.configStore.save({ profiles: [] }), "Le stockage refuse lui aussi d'écrire");

      disk.no.read.clear();
      app.timers.fire();
      assert.equal(app.isConfigWaiting(), false);
      assert.ok(hasProfile(app.currentConfig, "perso"), `Fichier libéré, ${label} : les réglages de l'utilisateur reviennent`);
      assert.notEqual(app.currentConfig.settings.theme, "rose");
      assert.deepEqual(app.seen.sync, ["sync:startup"], "La synchronisation reprend");
      assert.equal(app.seen.reloads, 1, "Le Studio repart des vrais réglages, sans anciennes étapes à annuler");
      assert.match(app.seen.toasts[0], /relus/);
      assert.deepEqual(app.timers.delays(), [], "Plus rien à relire");
      app.currentConfig.scratchpad.content = "après";
      app.persistConfig();
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "après", "L'enregistrement reprend");
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes("damaged")), []);
    }

    // 2. Held for a moment only: nobody notices. A held copy is not a damaged copy either.
    {
      const disk = fakeDisk();
      disk.no.read.add(CONFIG_NAME);
      disk.releaseAfter(12);
      const app = startOn(usedDir("bref"), root, { disk: disk.fs, waitMs: 1500 });
      assert.equal(app.configLoadResult.status, "ok", "Occupé un court instant : lu normalement");
      assert.deepEqual(app.seen.notices, []);

      const dir = usedDir("copie-occupee");
      fs.writeFileSync(path.join(dir, CONFIG_NAME), "{abîmé");
      const before = snapshot(dir);
      const held = fakeDisk();
      held.no.read.add(path.basename(backup(dir, 1)));
      const other = startOn(dir, root, { disk: held.fs });
      assert.equal(other.isConfigWaiting(), true, "Fichier abîmé et copie 1 occupée : on attend la copie 1");
      assert.deepEqual(snapshot(dir), before);
      held.no.read.clear();
      other.timers.fire();
      assert.equal(note(other), "note d'avant");
      assert.equal(other.configLoadResult.copyIndex, 1);
      assert.match(other.seen.notices[1].message, /copie de secours/, "La reprise de la copie est dite");
    }

    // 3. The sync itself refuses to run on stand-in settings, whoever asks for it.
    {
      // A copy of the module of its own: the address of the account is read when it loads.
      const syncPath = require.resolve("../electron/kaona-sync.cjs");
      const loaded = require.cache[syncPath];
      const realUrl = process.env.KAONA_API_URL;
      delete require.cache[syncPath];
      process.env.KAONA_API_URL = "https://api.example.com";
      const { createKaonaCloudSync } = require(syncPath);
      if (loaded) require.cache[syncPath] = loaded;
      if (realUrl === undefined) delete process.env.KAONA_API_URL;
      else process.env.KAONA_API_URL = realUrl;
      const dir = newDir("synchro");
      fs.writeFileSync(path.join(dir, "kaona-session.json"), JSON.stringify({ format: 2, token: "x".repeat(24), user: { id: "u" }, expiresAt: Date.now() + 1e9 }));
      fs.writeFileSync(path.join(dir, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString(), lastAccountId: "u" }));
      const testVault = {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").reverse()),
        decryptString: (b: Buffer) => Buffer.from(b).reverse().toString("utf8"),
      };
      const realFetch = globalThis.fetch;
      const realInterval = globalThis.setInterval;
      const server: Record<string, any> = { "wheel.macros": { v: [{ id: "m", name: "Du compte", steps: [{ type: "key_tap", key: "a" }] }], at: 1000 } };
      let requests = 0;
      globalThis.fetch = (async (url: any, o: any = {}) => {
        if (!/\/v1\/me\/settings/.test(String(url))) return new Response("{}", { status: 200 });
        requests++;
        if (o.method === "PUT") Object.assign(server, JSON.parse(o.body).values);
        return new Response(JSON.stringify({ values: server }), { status: 200, headers: { "content-type": "application/json" } });
      }) as any;
      globalThis.setInterval = (() => 0) as any;
      try {
        let ready = false;
        let refuseMerge = true;
        let merged: any = null;
        const config = mine();
        const sync = createKaonaCloudSync({
          app: { getPath: () => dir },
          getConfig: () => config,
          isConfigReady: () => ready,
          applyMergedConfig: (next: any) => {
            if (refuseMerge) throw new Error("La liste ne peut pas être enregistrée");
            merged = next;
          },
          onStateChanged() {},
          safeStorage: testVault,
          startupSettleMs: 0,
        });
        await sync.init();
        sync.markLocalConfigChanged(config);
        const refused = await sync.syncNow("manual");
        assert.equal(refused.ok, false);
        assert.match(refused.error, /pas encore pu être lus/, "Le bouton « Synchroniser » dit pourquoi rien ne part");
        assert.equal(requests, 0, "Réglages pas encore lus : aucune requête");
        ready = true;
        // A merge refused by the app is offered again by the next sync.
        assert.match((await sync.syncNow("manual")).error, /La liste ne peut pas/);
        assert.equal(server["wheel.macros"].v[0].name, "Du compte", "Fusion refusée : la copie du compte reste intacte");
        refuseMerge = false;
        const again = await sync.syncNow("manual");
        assert.equal(again.ok, true, again.error);
        assert.equal(merged?.macros[0].name, "Du compte", "Fusion refusée puis possible : rien n'est perdu");
      } finally {
        globalThis.fetch = realFetch;
        globalThis.setInterval = realInterval;
      }
    }

    // 4. A save that fails: tried again, said once, and the new state is found at the next start.
    {
      const dir = usedDir("ecriture");
      const disk = fakeDisk();
      const app = startOn(dir, root, { disk: disk.fs });
      app.seen.sync.length = 0;
      disk.no.write.add(CONFIG_NAME);
      app.currentConfig.scratchpad.content = "note nouvelle";
      for (let i = 0; i < 5; i++) app.persistConfig();
      assert.equal(app.timers.delays().length, 1, "Une seule nouvelle tentative prévue");
      assert.deepEqual(app.seen.notices, [], "Un échec d'une seconde ne dérange pas");
      app.timers.fire();
      assert.match(app.seen.notices[0].message, /ne sont pas enregistrés/, "Échec qui dure : l'utilisateur est prévenu");
      for (let i = 0; i < 3; i++) app.timers.fire();
      assert.equal(app.seen.notices.length, 1, "Une fois, pas à chaque essai");
      assert.deepEqual(app.seen.sync, [], "Pas enregistré : pas marqué à synchroniser");
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "note d'avant", "Le fichier d'avant est entier");

      const next = startOn(dir, root);
      assert.equal(note(next), "note nouvelle", "Lancement suivant : la copie 1, plus récente, est reprise");
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "note nouvelle", "et remise dans le fichier");
      assert.deepEqual(next.seen.notices, []);

      // Same failure, then the disk works again while the app runs.
      disk.no.write.clear();
      app.currentConfig.scratchpad.content = "encore";
      app.timers.fire();
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "encore", "Nouvelle tentative réussie toute seule");
      assert.deepEqual(app.seen.toasts, ["Réglages enregistrés"]);
      assert.deepEqual(app.seen.sync, ["mark"], "Enregistré : à synchroniser");
      assert.deepEqual(app.timers.delays(), []);
      assert.deepEqual(fs.readdirSync(dir).filter((f) => /newer|\.tmp$/.test(f)), [], "Aucune marque oubliée");
    }
    {
      // The user puts an older file back by hand after a failed save: that file wins.
      const dir = usedDir("remis-a-la-main");
      const disk = fakeDisk();
      const app = startOn(dir, root, { disk: disk.fs });
      disk.no.write.add(CONFIG_NAME);
      app.currentConfig.scratchpad.content = "note nouvelle";
      app.persistConfig();
      fs.writeFileSync(path.join(dir, CONFIG_NAME), JSON.stringify({ ...mine(), scratchpad: { content: "remis à la main", updatedAt: "" } }));
      assert.equal(note(startOn(dir, root)), "remis à la main", "Un fichier changé depuis n'est jamais remplacé par la copie 1");
    }
    {
      // Read-only settings file: said, nothing lost, and copy 1 follows again afterwards.
      const dir = usedDir("lecture-seule");
      const file = path.join(dir, CONFIG_NAME);
      const app = startOn(dir, root);
      fs.chmodSync(file, 0o444);
      const canStillWrite = process.platform !== "win32";
      app.currentConfig.scratchpad.content = "malgré tout";
      app.persistConfig();
      app.timers.fire();
      if (!canStillWrite) assert.match(app.seen.notices[0].message, /ne sont pas enregistrés/, "Fichier en lecture seule : l'utilisateur est prévenu");
      assert.equal(note(startOn(dir, root)), "malgré tout", "Fichier en lecture seule : le dernier état est retrouvé");
      fs.chmodSync(file, 0o666);
      for (const content of ["ensuite", "enfin"]) {
        app.currentConfig.scratchpad.content = content;
        app.persistConfig();
      }
      assert.equal(read(backup(dir, 1)).scratchpad.content, "enfin", "La copie 1 suit de nouveau");
    }
    {
      // Quit just after a failed save: one last try.
      const dir = usedDir("quitter");
      const disk = fakeDisk();
      const app = startOn(dir, root, { disk: disk.fs });
      disk.no.write.add(CONFIG_NAME);
      app.currentConfig.scratchpad.content = "dernier mot";
      app.persistConfig();
      disk.no.write.clear();
      app.configSaver.flush();
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "dernier mot", "Quitter : dernier essai d'enregistrement");
      assert.deepEqual(app.timers.delays(), []);
      const source = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
      assert.match(source.slice(source.indexOf('app.on("before-quit"')).slice(0, 1200), /configSaver\.flush\(\)/);
    }

    // 5. Valid JSON that is not a settings file, and no copy: what is valid is kept, the rest is said.
    {
      const partial = newDir("en-partie");
      fs.writeFileSync(path.join(partial, CONFIG_NAME), JSON.stringify({ ...mine(), profiles: [null, ...mine().profiles, 1] }));
      const app = startOn(partial, root);
      assert.ok(hasProfile(app.currentConfig, "perso"), "Fichier en partie faux, sans copie : les bons profils sont gardés");
      assert.equal(app.currentConfig.snippets[0].title, "Signature");
      assert.match(app.seen.notices[0].message, /encore lisible/);
      assert.equal(fs.readdirSync(partial).filter((f) => f.includes("damaged")).length, 1, "Le fichier d'origine est gardé");
      for (const launch of [2, 3]) {
        const next = startOn(partial, root);
        assert.equal(next.configLoadResult.status, "ok", `Lancement ${launch} : ce qui a été repris est lu normalement`);
        assert.ok(hasProfile(next.currentConfig, "perso"), `Lancement ${launch} : les profils repris sont là, sans rien avoir enregistré`);
        assert.equal(next.currentConfig.snippets[0].title, "Signature");
        assert.deepEqual(next.seen.notices, []);
      }
      {
        // What was kept cannot be written: the damaged file goes back to its place, and the next start says it again.
        const dir = newDir("en-partie-disque-plein");
        const text = JSON.stringify({ ...mine(), profiles: [null, ...mine().profiles] });
        fs.writeFileSync(path.join(dir, CONFIG_NAME), text);
        const full = startOn(dir, root, { disk: { ...fs, writeSync: () => refuse("ENOSPC") } });
        assert.ok(hasProfile(full.currentConfig, "perso"));
        assert.equal(fs.readFileSync(path.join(dir, CONFIG_NAME), "utf8"), text, "Disque plein : le fichier abîmé reste à sa place");
        const next = startOn(dir, root);
        assert.equal(next.configLoadResult.status, "partial");
        assert.ok(hasProfile(next.currentConfig, "perso"), "Disque plein puis libéré : les profils sont repris au lancement suivant");
      }

      for (const [i, text] of ['{"profiles":[]}', "[1,null]", "null", "{}", '{"profiles":[1,null]}'].entries()) {
        const dir = newDir(`faux-${i}`);
        fs.writeFileSync(path.join(dir, CONFIG_NAME), text);
        const lost = startOn(dir, root);
        assert.equal(lost.configLoadResult.status, "lost", `${text} : fichier abîmé, pas des réglages d'usine en silence`);
        assert.match(lost.seen.notices[0].message, /aucune copie de secours/);
      }
      // Files of earlier versions are read as before.
      const old = newDir("1.0.0");
      fs.writeFileSync(path.join(old, CONFIG_NAME), JSON.stringify({ version: "1.0.0", settings: { theme: "amber", launchAtStartup: true }, eyedropperHistory: [{ hex: "#112233" }] }));
      const first = startOn(old, root);
      assert.equal(first.configLoadResult.status, "ok", "Fichier 1.0.0 : lu");
      assert.equal(first.currentConfig.settings.theme, "amber");
      assert.equal(first.currentConfig.eyedropperHistory.length, 1);
      for (const version of ["1.1.0", "1.6.0", "2.5.6", "9.0.0"]) {
        const dir = newDir(`v${version}`);
        const { deletedProfileIds, macros, scratchpad, ...older } = mine();
        fs.writeFileSync(path.join(dir, CONFIG_NAME), JSON.stringify({ ...older, version }));
        const app = startOn(dir, root);
        assert.equal(app.configLoadResult.status, "ok", `Fichier ${version} : lu`);
        assert.ok(hasProfile(app.currentConfig, "perso"));
      }
    }

    // 6. Approvals: an old copy never gives back an old approval.
    {
      const guard = require("../electron/config-guard.cjs");
      const { createApprovalStore } = require("../electron/approval-store.cjs");
      const cli = (target: string) => ({ type: "open_target", targetKind: "cli", target });
      const [a, b] = ["a.exe", "b.exe"].map((t) => guard.describeSensitiveAction(cli(t)));
      const config = { profiles: [{ ring1: [{ id: "1", action: cli("a.exe") }, { id: "2", action: cli("b.exe") }] }] };
      const open = (dir: string, disk: any = fs, opts: any = {}) => {
        let asked = 0;
        const clock = { t: Date.now() };
        const store = createApprovalStore({
          getStorePath: () => path.join(dir, PENDING_NAME),
          configGuard: guard,
          getConfig: () => opts.config || config,
          isConfigReady: () => opts.ready !== false,
          dialog: { showMessageBox: async () => (asked++, { response: opts.answer ?? 0 }) },
          msgLocale: fr,
          fs: disk,
          now: () => clock.t,
        });
        const runs = async (item: any) => {
          const count = asked;
          const ok = await store.ensureSensitiveApproved(item);
          return asked > count ? "demandé" : ok ? "lancé" : "refusé";
        };
        return Object.assign(store, { runs, clock });
      };
      const copy1 = (dir: string) => backup(dir, 1, PENDING_NAME);
      const damage = (dir: string) => fs.writeFileSync(path.join(dir, PENDING_NAME), '["abc');
      const realError = console.error;
      console.error = () => {};
      try {
        for (const [label, stuck] of [["peut être supprimée", false], ["ne peut même pas être supprimée", true]] as const) {
          const dir = newDir(`accords-${stuck}`);
          const disk = fakeDisk();
          const store = open(dir, disk.fs);
          store.quarantineSensitive([a]);
          disk.no.write.add(path.basename(copy1(dir)));
          if (stuck) disk.no.remove.add(path.basename(copy1(dir)));
          await new Promise((r) => setTimeout(r, 15));
          store.quarantineSensitive([b]);
          assert.equal(fs.existsSync(copy1(dir)), stuck, `Copie 1 pas à jour qui ${label}`);
          damage(dir);
          const next = open(dir, disk.fs);
          assert.equal(await next.runs(b), "demandé", `Copie 1 pas à jour qui ${label} : l'accord est redemandé`);
          assert.equal(await next.runs(a), "demandé");
        }
        {
          // The list decided from an old copy could not be written: the next start asks again too.
          const dir = newDir("accords-relance");
          const store = open(dir);
          store.quarantineSensitive([a]);
          store.quarantineSensitive([b]);
          fs.writeFileSync(copy1(dir), JSON.stringify([a.fp]));
          fs.utimesSync(copy1(dir), 1, 1);
          damage(dir);
          const disk = fakeDisk();
          disk.no.write.add(PENDING_NAME).add(path.basename(copy1(dir)));
          assert.equal(await open(dir, { ...disk.fs, renameSync: (from: any, to: any) => (String(from).endsWith(".tmp") ? refuse("ENOSPC") : fs.renameSync(from, to)) }).runs(b), "demandé");
          assert.equal(await open(dir).runs(b), "demandé", "Arrêt avant l'enregistrement de la liste : l'accord est encore redemandé");
        }
        {
          // Up to date copy 1: only what was waiting is asked.
          const dir = newDir("accords-a-jour");
          open(dir).quarantineSensitive([a]);
          const at = fs.statSync(path.join(dir, PENDING_NAME)).mtimeMs / 1000;
          damage(dir);
          fs.utimesSync(path.join(dir, PENDING_NAME), at, at);
          const next = open(dir);
          assert.equal(await next.runs(b), "lancé", "Copie 1 à jour : les accords déjà donnés restent");
          assert.equal(await next.runs(a), "demandé");
        }
        {
          // List held by another program: asked, nothing written, then the list and the decisions are joined.
          const dir = newDir("accords-occupes");
          open(dir).quarantineSensitive([a]);
          const before = snapshot(dir);
          const disk = fakeDisk();
          disk.no.read.add(PENDING_NAME).add(path.basename(copy1(dir)));
          const store = open(dir, disk.fs, { answer: 1 });
          assert.equal(store.isWaiting(), true);
          assert.equal(await store.runs(b), "demandé", "Liste occupée : dans le doute, l'accord est redemandé");
          assert.equal(await store.runs(b), "lancé");
          assert.throws(() => store.quarantineSensitive([b]), /réessayez plus tard/, "Un import attend que la liste puisse être écrite");
          store.releaseSensitive([b]);
          assert.deepEqual(snapshot(dir), before, "Liste occupée : rien n'est écrit");
          disk.no.read.clear();
          store.clock.t += 5000;
          assert.equal(store.isWaiting(), false);
          assert.deepEqual([...store.getPendingApprovals()], [a.fp], "Liste relue : ce qui attendait attend toujours, ce qui vient d'être accordé l'est");
          assert.deepEqual(read(path.join(dir, PENDING_NAME)), [a.fp]);
        }
        {
          // List lost while the settings are held: it is made from the real settings, not from the stand-in.
          const dir = newDir("accords-perdus");
          fs.writeFileSync(path.join(dir, PENDING_NAME), "{");
          const opts: any = { ready: false, config: { profiles: [] } };
          const store = open(dir, fs, opts);
          assert.equal(store.isWaiting(), true);
          assert.ok(!fs.existsSync(path.join(dir, PENDING_NAME)), "Pas de liste incomplète sur le disque");
          Object.assign(opts, { ready: true, config });
          assert.equal(store.isWaiting(), false);
          assert.deepEqual(read(path.join(dir, PENDING_NAME)).sort(), [a.fp, b.fp].sort(), "Les actions des vrais réglages sont toutes redemandées");
        }
        {
          // The list cannot be saved at all: what comes from a file or from the account is not taken in.
          const dir = newDir("accords-disque-plein");
          open(dir).quarantineSensitive([a]);
          const full = { ...fs, writeSync: () => refuse("ENOSPC") };
          assert.throws(() => open(dir, full).quarantineSensitive([b]), /Rien n'a été modifié/);
        }
      } finally {
        console.error = realError;
      }
    }

    // 7. Import or reset: the state before gets its own copy, even seconds after another copy.
    {
      const dir = usedDir("copie-d-avant");
      const app = startOn(dir, root);
      const save = (content: string, opts?: any) => {
        app.currentConfig.scratchpad = { content, updatedAt: "" };
        app.persistConfig(opts);
      };
      save("un");
      save("deux");
      const spaced = read(backup(dir, 2)).scratchpad.content;
      save("importé", { keepPrevious: true });
      assert.equal(read(backup(dir, 2)).scratchpad.content, "deux", "Import : l'état d'avant a sa copie, sans attendre dix minutes");
      assert.equal(read(backup(dir, 3)).scratchpad.content, spaced, "Les copies plus anciennes restent");
      save("trois");
      assert.equal(read(backup(dir, 2)).scratchpad.content, "deux", "Un changement ordinaire n'en fait pas de plus");

      // The save of an import fails: the copy is still owed to the one that works.
      const disk = fakeDisk();
      const other = startOn(dir, root, { disk: disk.fs });
      disk.no.write.add(CONFIG_NAME).add(path.basename(backup(dir, 2)));
      other.currentConfig.scratchpad.content = "importé 2";
      other.persistConfig({ keepPrevious: true });
      disk.no.write.clear();
      other.timers.fire();
      assert.equal(read(path.join(dir, CONFIG_NAME)).scratchpad.content, "importé 2");
      assert.equal(read(backup(dir, 2)).scratchpad.content, "trois", "Import enregistré au deuxième essai : la copie d'avant existe aussi");

      // A file that stays read-only: each new try adds no copy, and the very last state before the
      // import, which only copy 1 held, is kept.
      const stuck = fakeDisk();
      const third = startOn(dir, root, { disk: stuck.fs });
      const texts = () => [1, 2, 3, 4, 5].map((n) => (fs.existsSync(backup(dir, n)) ? read(backup(dir, n)).scratchpad.content : ""));
      const older = texts().slice(1);
      stuck.no.write.add(CONFIG_NAME);
      third.currentConfig.scratchpad.content = "juste avant";
      third.persistConfig();
      third.currentConfig.scratchpad.content = "importé 3";
      third.persistConfig({ keepPrevious: true });
      for (let i = 0; i < 6; i++) third.timers.fire();
      assert.deepEqual(texts().slice(0, 4), ["importé 3", "juste avant", older[0], older[1]], "Nouveaux essais : une seule copie d'avant, les plus anciennes restent");
      stuck.no.write.clear();
      third.timers.fire();
      assert.deepEqual(texts().slice(1, 3), ["juste avant", older[0]], "Enregistré enfin : la copie d'avant est toujours celle d'avant l'import");
    }

    // 8. The words said: one text per case, in both languages, no emoji.
    {
      const { buildRecoveryNotice, buildSaveFailureNotice } = require("../electron/recovery-notice.cjs");
      const texts: string[] = [];
      for (const pick of [fr, (_f: string, e: string) => e]) {
        for (const settings of [{ status: "busy", value: null }, { status: "busy", value: {} }, { status: "busy", reason: "no_rights", value: {} }, { status: "busy", reason: "disk", value: {} }, { status: "partial", damagedPath: "/data/x.json" }]) {
          const notice = buildRecoveryNotice({ settings, approvals: { status: "busy" } }, { msgLocale: pick, locale: "fr" });
          texts.push(`${notice.message} ${notice.detail}`);
        }
        for (const reason of ["in_use", "no_rights", "disk"]) {
          texts.push(Object.values(buildRecoveryNotice({ settings: { status: "ok" }, approvals: { status: "busy", reason } }, { msgLocale: pick })).join(" "));
        }
        texts.push(Object.values(buildSaveFailureNotice(pick)).join(" "));
      }
      assert.equal(new Set(texts).size, texts.length, "Chaque cas a son texte, dans les deux langues");
      for (const t of texts) assert.ok(t.length > 10 && !/\p{Extended_Pictographic}|undefined/u.test(t), t);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log("  ✓ Réglages occupés, enregistrement raté, JSON faux, copie ancienne : rien d'écrasé, rien de synchronisé, l'utilisateur est prévenu");
}

if (startedDirectly(import.meta.url)) await checkSettingsTrouble(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
