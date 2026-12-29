// Administrator mode (Windows): nothing the standard account can replace is started, and what
// still starts does not get the environment of the session. The first part reads every call
// that starts a program or opens a link: a new one must be behind the guard or listed here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import typescript from "typescript";
import { runMainFunctions, plain, startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);
const eg = require("../electron/elevation-guard.cjs");
const execFileAsync = promisify(execFile);

const LAUNCHERS = new Set([
  "spawn", "exec", "execFile", "execFileAsync", "execSync", "execFileSync", "spawnSync", "fork",
  "spawnCrossPlatformApp", "spawnPlatformBinary", "spawnAsyncWithInput",
]);
const OPENERS = /^(?:shell|fileShell)\.(?:openExternal|openPath)$/;
/** The guard itself, or openLink, which applies the list of schemes. */
const GUARDS = /\b(?:refuseLaunchWhenElevated|launchRefusedWhenElevated)\(\)|await isProcessElevated\(\)/;
/** Functions whose callers hold the guard, or that never start anything else than what they say. */
const REVIEWED: Record<string, string> = {
  "main.cjs#spawnCrossPlatformApp": "appelée derrière la garde (vérifié ici)",
  "main.cjs#spawnAsyncWithInput": "appelée derrière la garde (vérifié ici)",
  "main.cjs#spawnNativeDaemon": "copie protégée, empreinte vérifiée, environnement nettoyé",
  "main.cjs#runPowerShell": "PowerShell de Windows, environnement nettoyé",
  "main.cjs#toggleKeepAwakeState": "caffeinate, macOS",
  "main.cjs#spawnFirstAvailableLinuxCmd": "Linux",
  "integrations-engine.cjs#spawnPlatformBinary": "appelée derrière la garde (vérifié ici)",
};
/** Fixed arguments that cannot be replaced by the standard account, or that do not exist on Windows. */
const FIXED = [
  /^path\.join\(windowsSystem32\(\), /, // a system program, by its real place
  /^"\/usr\/bin\//, // macOS, Linux
  /^"(?:dscacheutil|systemd-resolve)"/,
  /^(?:zipBin|pyBin|lsofBin|ssBin|resolvectl)\b/, // branches of macOS and Linux
  /^"x-apple\.systempreferences:/,
  /^macPrefMap\[id\]/,
  /^os\.homedir\(\)/, // a folder
  /^getDataDir\(\)/,
  /^dir$/,
  /^"\/System\/Applications\/Launchpad\.app"/,
  /^`?https:\/\//,
  /^url$/, // built from a fixed https address (web search, translation, sign-in)
  /^txt$/, // a selected address, only when it starts with http:// or https://
];

function launches(file: string) {
  const name = path.basename(file);
  const code = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const tree = typescript.createSourceFile(file, code, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.JS);
  const found: Array<{ where: string; text: string; guarded: boolean; fixed: boolean }> = [];
  const visit = (node: typescript.Node, fn: string, scope: typescript.Node | null) => {
    if (typescript.isFunctionDeclaration(node) && node.name) {
      fn = node.name.text;
      scope = node;
    }
    if (typescript.isCaseClause(node)) scope = node;
    // `if (id === "…") { … }` of the long functions stands alone, like a case.
    if (typescript.isIfStatement(node) && /^\(?(?:id|op|operation) === "/.test(node.expression.getText())) scope = node.thenStatement;
    if (typescript.isCallExpression(node)) {
      const callee = node.expression.getText();
      const arg = node.arguments[0]?.getText() ?? "";
      if (LAUNCHERS.has(callee) || OPENERS.test(callee)) {
        const before = scope ? code.slice(scope.getStart(), node.getStart()) : "";
        found.push({
          where: `${name}#${fn}`,
          text: `${callee}(${arg.replace(/\s+/g, " ").slice(0, 80)}`,
          guarded: GUARDS.test(before),
          fixed: FIXED.some((re) => re.test(arg)),
        });
      }
    }
    typescript.forEachChild(node, (child) => visit(child, fn, scope));
  };
  visit(tree, "", null);
  return found;
}

export async function checkElevatedLaunches(root: string): Promise<void> {
  // 1. Every launch is guarded, fixed or reviewed.
  const all = ["main.cjs", "integrations-engine.cjs"].flatMap((f) => launches(path.join(root, "electron", f)));
  assert.ok(all.length > 40, "Les lancements sont bien lus dans le code");
  const open = all.filter((l) => !l.guarded && !l.fixed && !REVIEWED[l.where]);
  assert.deepEqual(open.map((l) => `${l.where} : ${l.text}`), [], "Lancement sans garde du mode Administrateur");
  for (const where of Object.keys(REVIEWED)) assert.ok(all.some((l) => l.where === where), `Liste à jour : ${where}`);

  // 2. The engine: refused as a whole, before any window moves or any key is sent.
  const engine = require("../electron/integrations-engine.cjs");
  const fakeAgent = path.join(os.tmpdir(), `kw-antigravity-${process.pid}.exe`);
  fs.writeFileSync(fakeAgent, "");
  engine.setLaunchGuard(async () => true);
  try {
    for (const [commandId, exeName] of [
      ["agy_new_conv_window", "code.exe"],
      ["agy_split_windows_50_50", "code.exe"],
      ["claude_new_conv_window", "explorer.exe"],
      ["claude_split_screen", "explorer.exe"],
    ]) {
      const sent: unknown[] = [];
      const res = await engine.executeAiAgentCommand(
        { commandId },
        { lastForeground: { exeName, exePath: fakeAgent, hwnd: 1 }, sendToDaemon: (c: unknown) => sent.push(c), executeWheelAction: async () => ({}), rgbToOklch: () => "" }
      );
      assert.deepEqual([res, sent], [{ ok: false, blocked: true, reason: "elevated" }, []], commandId);
    }
  } finally {
    engine.setLaunchGuard(null);
    fs.rmSync(fakeAgent, { force: true });
  }

  // 3. main.cjs, elevated then standard, with its own lists of schemes.
  const mainSource = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const schemes = (name: string): Set<string> =>
    new Function(`${mainSource.match(new RegExp(`const ${name} = new Set\\([\\s\\S]*?\\);\n`))![0]} return ${name};`)();
  const start = (elevated: boolean) => {
    const started: string[] = [];
    const said: string[] = [];
    const guard = eg.createLaunchGuard({ isElevated: async () => elevated, notify: (l: string) => said.push(l), msgLocale: (fr: string) => fr });
    const ctx = runMainFunctions(
      root,
      ["openLink", "executeWheelAction", "handleQuickSendSelectedFile", "sendFileViaLocalSendOrMac", "getRoadmapSummary", "addRoadmapNote", "executeFileQuickAction"],
      {
        // The launches of Windows, on every system that runs this check.
        process: { platform: "win32", env: {} },
        path,
        fs,
        console,
        ELEVATED_URL_SCHEMES: schemes("ELEVATED_URL_SCHEMES"),
        BLOCKED_URL_SCHEMES: schemes("BLOCKED_URL_SCHEMES"),
        isProcessElevated: async () => elevated,
        refuseLaunchWhenElevated: guard.refuseLaunchWhenElevated,
        launchRefusedMessage: eg.launchRefusedMessage,
        broadcast: (_c: string, p: any) => said.push(p.label),
        msgLocale: (fr: string) => fr,
        setOverlayClosedState: () => {},
        shell: { openExternal: async (url: string) => void started.push(url) },
        loadPrivateIntegrations: () => ({
          remoteNotes: { sshHost: "hote", dashboardUrl: "exemple-outil://x", boards: {} },
          scpPeer: { scpTarget: "machine:/dossier" },
        }),
        resolveRemoteBoard: () => ({ id: "board1", readCmd: "lire", writeCmdTemplate: "ecrire {folder}" }),
        programOnPath: (name: string) => name,
        execFileAsync: async (bin: string) => (started.push(path.basename(bin)), { stdout: "{}" }),
        spawnAsyncWithInput: async (bin: string) => void started.push(bin),
        findLocalSendExe: () => "LocalSend",
        findFfmpegBinary: () => "ffmpeg",
        spawnCrossPlatformApp: (exe: string) => started.push(exe),
        getLocalSendState: () => ({}),
        captureSelectedExplorerFilePath: async () => ({ filePath: process.execPath, status: "copied" }),
        liveState: { shelfFiles: [], lastForeground: {} },
      }
    );
    return { ctx, started, said };
  };
  const uses: Array<[string, (ctx: any) => Promise<any>, string[]]> = [
    ["LocalSend", (c) => c.handleQuickSendSelectedFile("localsend"), ["LocalSend"]],
    ["scp", (c) => c.handleQuickSendSelectedFile("scp_peer"), ["scp"]],
    ["ssh, lecture", (c) => c.getRoadmapSummary("board1"), ["ssh"]],
    ["ssh, note", (c) => c.addRoadmapNote({ text: "note" }), ["ssh", "ssh"]],
    ["ffmpeg", (c) => c.executeFileQuickAction("video_extract_wav"), ["ffmpeg"]],
    ["mélangeur de volume", (c) => c.executeWheelAction({ type: "system_action", actionId: "volume_mixer" }), ["ms-settings:apps-volume"]],
    ["éclairage nocturne", (c) => c.executeWheelAction({ type: "system_action", actionId: "night_light_settings" }), ["ms-settings:nightlight"]],
    ["réglages Bluetooth", (c) => c.executeWheelAction({ type: "system_action", actionId: "settings_bluetooth" }), ["ms-settings:bluetooth"]],
    ["tableau distant", (c) => c.executeWheelAction({ type: "system_action", actionId: "open_remote_dashboard" }), ["exemple-outil://x"]],
  ];
  for (const [name, use, expected] of uses) {
    const admin = start(true);
    const res = plain(await use(admin.ctx));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(admin.started, [], `${name} : rien n'est lancé en Administrateur`);
    const told = [...admin.said, res.error].filter(Boolean);
    assert.ok(told.length > 0 && told.every((t: string) => /Mode Administrateur/.test(t)), `${name} : l'appli dit pourquoi`);
    assert.ok(admin.said.length <= 1, `${name} : un seul message`);
    const normal = start(false);
    await use(normal.ctx);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(normal.started, expected, `${name} : inchangé en mode normal`);
  }

  // Every settings page of Windows still opens in normal mode; web links open in both.
  const pages = [...new Set(mainSource.match(/"ms-settings:[^"]*"/g))].map((p) => JSON.parse(p));
  assert.ok(pages.length > 3);
  for (const link of [...pages, "https://example.com/tableau", "example.com"]) {
    for (const elevated of [false, true]) {
      const { ctx, started } = start(elevated);
      const res = await ctx.openLink(link);
      const opens = !elevated || !link.startsWith("ms-settings:");
      assert.deepEqual([res.ok, started.length], [opens, opens ? 1 : 0], `${link}, Administrateur : ${elevated}`);
    }
  }
  assert.equal((await start(false).ctx.openLink("file:///C:/x.exe")).reason, "scheme");

  // 4. The environment: nothing that chooses what a .NET program loads, the real Windows folder.
  const system32 = "C:\\Windows\\System32";
  const cleaned = eg.elevatedChildEnv(
    {
      Path: "C:\\outils", USERPROFILE: "C:\\Users\\user", TEMP: "C:\\t", CORSAIR: "1", COR_ENABLE_PROFILING: "1", Cor_Profiler: "{x}",
      COR_PROFILER_PATH: "x.dll", CORECLR_PROFILER: "{x}", COMPlus_Version: "v4", DOTNET_STARTUP_HOOKS: "x.dll", APPDOMAIN_MANAGER_ASM: "x",
      __COMPAT_LAYER: "x", PSModulePath: "C:\\x", SYSTEMROOT: "C:\\ailleurs", WinDir: "C:\\ailleurs",
    },
    system32
  );
  assert.deepEqual(cleaned, { Path: "C:\\outils", USERPROFILE: "C:\\Users\\user", TEMP: "C:\\t", CORSAIR: "1", SystemRoot: "C:\\Windows", windir: "C:\\Windows" });

  const session = { COR_ENABLE_PROFILING: "1", NOM: "x" };
  const envIn = (state: string) =>
    runMainFunctions(root, ["childEnv"], {
      process: { env: session },
      probeProcessElevation: async () => state,
      windowsSystem32: () => system32,
      elevatedChildEnv: eg.elevatedChildEnv,
    }).childEnv();
  assert.equal(await envIn("standard"), session, "Mode normal : environnement inchangé");
  for (const state of ["elevated", "unknown"]) assert.equal((await envIn(state)).COR_ENABLE_PROFILING, undefined, `${state} : nettoyé`);

  const spawned: any[] = [];
  const silent = { setEncoding: () => {}, on: () => {} };
  const { spawnNativeDaemon } = runMainFunctions(root, ["spawnNativeDaemon"], {
    spawn: (_bin: string, _args: string[], options: any) => (spawned.push(options), { on: () => {}, stdout: silent, stderr: silent }),
    process: { env: session },
  });
  spawnNativeDaemon({ bin: "wheel-hook.exe", args: [], env: cleaned });
  spawnNativeDaemon({ bin: "wheel-hook.exe", args: [] });
  assert.deepEqual(spawned.map((o) => o.env), [cleaned, session], "Le module natif reçoit l'environnement préparé pour lui");

  if (process.platform === "win32") await checkOnWindows(root);
  console.log("  ✓ Mode Administrateur : aucun lancement sans garde, liens système vérifiés, environnement nettoyé");
}

/** The real daemon and the real PowerShell, with the environment they get when elevated. */
async function checkOnWindows(root: string): Promise<void> {
  const real32 = path.join(String(process.env.SystemRoot), "System32");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-elevated-"));
  try {
    // A module of the user with the name of a Windows command must not be loaded.
    const mod = path.join(dir, "modules", "Leurre");
    fs.mkdirSync(mod, { recursive: true });
    const marker = path.join(dir, "leurre.txt");
    fs.writeFileSync(path.join(mod, "Leurre.psm1"), `Set-Content -LiteralPath '${marker}' -Value 1\nfunction Compress-Archive { }\nfunction Get-Clipboard { }\nExport-ModuleMember -Function *\n`);
    const names = { files: [path.join(dir, "à l'été [1].txt")], dest: path.join(dir, "sortie.zip") };
    fs.writeFileSync(names.files[0], "contenu");
    const source = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
    const zipCommand = new Function(`${source.match(/const WINDOWS_ZIP_COMMAND =[\s\S]*?;\n/)![0]} return WINDOWS_ZIP_COMMAND;`)();
    const { runPowerShell } = runMainFunctions(root, ["childEnv", "runPowerShell"], {
      path,
      execFileAsync,
      windowsSystem32: () => real32,
      probeProcessElevation: async () => "standard", // the environment is left as it is: the command alone must do
      process: { env: { ...process.env, PSModulePath: path.join(dir, "modules") } },
      elevatedChildEnv: eg.elevatedChildEnv,
    });
    const elevated = runMainFunctions(root, ["childEnv", "runPowerShell"], {
      path,
      execFileAsync,
      windowsSystem32: () => real32,
      probeProcessElevation: async () => "elevated",
      process,
      elevatedChildEnv: eg.elevatedChildEnv,
    });
    const daemonExe = path.join(root, "native", "wheel-hook.exe");
    if (!fs.existsSync(daemonExe)) console.log("  - Module natif non compilé : son démarrage n'est pas essayé (npm run native:build)");
    const daemon = !fs.existsSync(daemonExe) ? null : new Promise<void>((resolve, reject) => {
      const proc = spawn(daemonExe, [], { env: eg.elevatedChildEnv(process.env, real32), stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      const timer = setTimeout(() => (proc.kill(), reject(new Error("Module natif muet avec l'environnement nettoyé"))), 15000);
      let out = "";
      proc.on("error", reject);
      proc.stdout.on("data", (c) => {
        out += c;
        if (!/"ev":\s*"ready"/.test(out)) return;
        clearTimeout(timer);
        proc.once("close", () => resolve());
        proc.kill();
      });
    });
    const [, listed] = await Promise.all([
      runPowerShell(zipCommand, { timeout: 60000, env: { KW_ZIP_ARGS: JSON.stringify(names) } }),
      elevated.runPowerShell("(Get-Command Compress-Archive).Source; (Get-Command Get-Clipboard).Source", { timeout: 60000 }),
      daemon,
    ]);
    assert.ok(fs.statSync(names.dest).size > 0, "Archive créée par la commande de Windows");
    assert.ok(!fs.existsSync(marker), "Module de l'utilisateur jamais chargé");
    assert.deepEqual(listed.stdout.trim().split(/\r?\n/), ["Microsoft.PowerShell.Archive", "Microsoft.PowerShell.Management"]);

    // Git status of a folder: no program of the repository's own settings.
    const git = process.env.PATH!.split(path.delimiter).map((d) => path.join(d, "git.exe")).find((p) => path.isAbsolute(p) && fs.existsSync(p));
    if (git) {
      const repo = path.join(dir, "depot");
      const started = path.join(repo, "lance.txt");
      execFileSync(git, ["init", "-q", repo]);
      execFileSync(git, ["-C", repo, "config", "core.fsmonitor", "echo 1 > lance.txt; #"]);
      execFileSync(git, ["-C", repo, "config", "diff.external", "echo 1 > lance.txt; #"]);
      fs.writeFileSync(path.join(repo, "note.txt"), "un");
      execFileSync(git, ["-C", repo, "-c", "core.fsmonitor=false", "add", "note.txt"]);
      fs.writeFileSync(path.join(repo, "note.txt"), "deux");
      let copied = "";
      const ctx = runMainFunctions(root, ["executeFileQuickAction"], {
        path,
        fs,
        execFileAsync,
        GIT_READ_ONLY: new Function(`${source.match(/const GIT_READ_ONLY = .*;\n/)![0]} return GIT_READ_ONLY;`)(),
        ROOT_DIR: dir,
        programOnPath: () => git,
        refuseLaunchWhenElevated: async () => false,
        liveState: { lastForeground: { exePath: path.join(repo, "outil.exe") } },
        clip: { writeText: async (t: string) => void (copied = t) },
        broadcast: () => {},
        msgLocale: (fr: string) => fr,
      });
      assert.equal((await ctx.executeFileQuickAction("git_copy_status")).ok, true);
      assert.match(copied, /note\.txt/);
      assert.ok(!fs.existsSync(started), "Aucune commande des réglages du dépôt n'est lancée");
      execFileSync(git, ["-C", repo, "config", "filter.exemple.clean", "echo 1 > lance.txt; cat"]);
      fs.writeFileSync(path.join(repo, ".gitattributes"), "* filter=exemple\n");
      fs.writeFileSync(path.join(repo, "note.txt"), "trois et quatre");
      assert.equal((await ctx.executeFileQuickAction("git_copy_status")).ok, false, "Dépôt qui filtre ses fichiers : non lu");
      assert.ok(!fs.existsSync(started));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (startedDirectly(import.meta.url)) {
  await checkElevatedLaunches(path.resolve(import.meta.dirname, ".."));
}
