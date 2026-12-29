// Web search, translation, "open the address" and the other selection tools: without a
// selection nothing leaves the device and the app says so, the clipboard comes back with
// every format it had, and no Ctrl+C reaches a terminal. Uses the real probe, the real
// clipboard adapter and the real actions, with a fake clipboard, window and native module.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runMainFunctions, startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);

type Formats = Record<string, string>;
type Front = {
  exeName: string;
  selection?: Formats;
  /** Time the application takes to answer the copy. */
  answersAfterMs?: number;
  /** The native module cannot see clipboard changes. */
  blind?: boolean;
  /** Window really in front when the native module checks again. */
  reallyInFront?: string;
};

const MARKER = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';
const FILES: Formats = { "text/uri-list": "file:///home/user/a.txt", 'electron application/osclipboard;format="Preferred DropEffect"': "\u0005" };
const RICH: Formats = { "text/plain": "déjà copié", "text/html": "<b>déjà copié</b>", "text/rtf": "{\\rtf1 x}" };
const SECRET: Formats = { "text/plain": "exemple-confidentiel", [MARKER]: "" };

class FakeItem {
  entries: Record<string, Blob>;
  constructor(entries: Record<string, Blob>) {
    this.entries = entries;
  }
  get types() {
    return Object.keys(this.entries);
  }
  async getType(type: string) {
    return this.entries[type];
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function checkSelectionProbe(root: string): Promise<void> {
  const { createClipboardApi } = require("../electron/clipboard-async.cjs");
  const { createSelectionProbe, describeNoSelection, TERMINAL_APPS, EDITORS_WITH_TERMINAL } = require("../electron/selection-probe.cjs");
  const engine = require("../electron/integrations-engine.cjs");

  const item = (formats: Formats, encoding: BufferEncoding = "utf8") =>
    new FakeItem(Object.fromEntries(Object.entries(formats).map(([type, text]) => [type, new Blob([Buffer.from(text, encoding)])])));

  const start = (before: Formats | null, front: Front, platform = "win32") => {
    let store: FakeItem[] = before ? [item(before)] : [];
    let writes = 0;
    let readable = true;
    // Like the native module: a number that grows with every change, and who made the last one.
    let changes = 0;
    let baseline = 0;
    let byUser = false;
    const put = (items: FakeItem[], user = false) => {
      store = items;
      byUser = user;
      changes++;
    };
    const commands: any[] = [];
    const fakeClipboard = {
      read: async () => {
        if (!readable) throw new Error("clipboard in use");
        return store;
      },
      write: async (items: FakeItem[]) => {
        writes++;
        put(items);
      },
      readText: async () => (store[0]?.entries["text/plain"] ? await store[0].entries["text/plain"].text() : ""),
      writeText: async (text: string) => {
        writes++;
        put([item({ "text/plain": text })]);
      },
      clear: () => {
        writes++;
        put([]);
      },
    };
    const clip = createClipboardApi({ clipboard: fakeClipboard, nativeImage: {}, ClipboardItem: FakeItem });
    const probe = createSelectionProbe({
      clip,
      platform,
      getForeground: () => ({ hwnd: 7, exeName: front.exeName }),
      suppressClipboardWatch: () => {},
      requestFromDaemon: async (cmd: any) => {
        const changedWithin = async (ms: number) => {
          for (const end = Date.now() + ms; changes === baseline && Date.now() < end; ) await sleep(2);
          return changes !== baseline;
        };
        if (cmd.cmd === "await_late_copy") {
          if (cmd.restart) baseline = changes;
          const changed = !front.blind && (await changedWithin(cmd.waitMs));
          return { changed, byUser: changed && byUser };
        }
        commands.push(cmd);
        if (front.reallyInFront === "another window") return { changed: false, skipped: "other_window" };
        if (front.reallyInFront && cmd.terminalApps.includes(front.reallyInFront)) return { changed: false, skipped: "terminal" };
        baseline = changes;
        void sleep(front.answersAfterMs ?? 0).then(() => {
          // The line-without-selection format of editors is UTF-16, like the real one.
          if (front.selection) put([new FakeItem({ ...item(front.selection).entries, ...(front.selection.custom ? { "chromium/x-web-custom-data": new Blob([Buffer.from(front.selection.custom, "utf16le")]) } : {}) })]);
        });
        if (front.blind) return { changed: null };
        return { changed: await changedWithin(cmd.waitMs), skipped: "" };
      },
    });
    const content = async () =>
      Object.fromEntries(await Promise.all(store.flatMap((it) => it.types.map(async (t) => [t, await it.entries[t].text()] as const))));
    const userCopies = (formats: Formats) => put([item(formats)], true);
    return { clip, probe, commands, content, userCopies, writes: () => writes, block: () => (readable = false) };
  };

  // 1. Nothing selected: no text, and the clipboard is not even written.
  for (const before of [RICH, FILES, SECRET, null]) {
    const s = start(before, { exeName: "notepad.exe" });
    assert.deepEqual(await s.probe.readSelectedText(), { status: "empty", text: "" }, "Rien de sélectionné : l'ancien texte copié ne sert jamais de sélection");
    assert.equal(s.writes(), 0, "Presse-papiers jamais réécrit quand rien n'est sélectionné");
  }

  // 2. A selection, even from a slow application: read, then every previous format is back.
  for (const before of [RICH, FILES, SECRET]) {
    for (const front of [{ answersAfterMs: 0 }, { answersAfterMs: 320 }, { answersAfterMs: 120, blind: true }]) {
      const s = start(before, { exeName: "notepad.exe", selection: { "text/plain": "  mot choisi " }, ...front });
      assert.deepEqual(await s.probe.readSelectedText(), { status: "copied", text: "mot choisi" });
      assert.deepEqual(await s.content(), before, "Presse-papiers rendu avec tous ses formats");
    }
  }
  {
    const s = start(null, { exeName: "notepad.exe", selection: { "text/plain": "mot" } });
    await s.probe.readSelectedText();
    assert.deepEqual(await s.content(), {}, "Presse-papiers vide avant : vide après");
  }
  {
    const s = start(RICH, { exeName: "notepad.exe", blind: true });
    assert.equal((await s.probe.readSelectedText()).status, "empty", "Module qui ne voit pas les changements : texte inchangé, rien de sélectionné");
    assert.equal(s.writes(), 0);
  }

  // 3. Two reads at once: the first selection is never taken for the user's clipboard.
  {
    const s = start(RICH, { exeName: "notepad.exe", selection: { "text/plain": "mot" }, answersAfterMs: 30 });
    await Promise.all([s.probe.readSelectedText(), s.probe.readSelectedText()]);
    assert.deepEqual(await s.content(), RICH, "Deux lectures à la suite : presse-papiers d'origine");
  }

  // 4. Terminals: no copy is asked for on Windows and Linux.
  for (const exeName of ["WindowsTerminal.exe", "cmd.exe", "powershell.exe", "mintty.exe", "C:\\Outils\\alacritty.exe"]) {
    const s = start(RICH, { exeName, selection: { "text/plain": "x" } });
    assert.equal((await s.probe.readSelectedText()).status, "terminal", exeName);
    assert.deepEqual(s.commands, [], `${exeName} : aucune copie demandée`);
  }
  for (const exeName of ["gnome-terminal-server", "konsole", "xterm"]) {
    const s = start(RICH, { exeName }, "linux");
    assert.equal((await s.probe.readSelectedText()).status, "terminal", exeName);
    assert.deepEqual(s.commands, []);
  }
  {
    const s = start(RICH, { exeName: "Terminal", selection: { "text/plain": "x" } }, "darwin");
    assert.equal((await s.probe.readSelectedText()).text, "x", "Mac : Cmd+C n'interrompt rien, la sélection est lue");
  }
  {
    // The window changed since the wheel opened: the native module checks again.
    const s = start(RICH, { exeName: "notepad.exe", reallyInFront: "windowsterminal" });
    assert.equal((await s.probe.readSelectedText()).status, "terminal");
    assert.equal(s.commands[0].waitMs, 700);
    await s.probe.readSelectedText({ waitMs: 250 });
    assert.equal(s.commands[1].waitMs, 250, "Attente plus courte quand la roue est ouverte");
    assert.deepEqual(s.commands[0].insertCopyApps, EDITORS_WITH_TERMINAL, "Éditeurs avec terminal intégré : copie sans Ctrl+C");
    assert.ok(!TERMINAL_APPS.some((app: string) => EDITORS_WITH_TERMINAL.includes(app)));
  }

  // 5. Editors that copy the whole line when nothing is selected.
  for (const [custom, expected] of [['{"isFromEmptySelection":true}', "empty"], ['{"isFromEmptySelection":false}', "copied"]] as const) {
    const s = start(RICH, { exeName: "editor.exe", selection: { "text/plain": "ligne entière", custom } });
    assert.equal((await s.probe.readSelectedText()).status, expected, `Ligne copiée sans sélection (${custom})`);
    assert.deepEqual(await s.content(), RICH);
  }

  // 6. A clipboard that cannot be read could not be given back: nothing is copied.
  {
    const s = start(RICH, { exeName: "notepad.exe", selection: { "text/plain": "x" } });
    s.block();
    assert.equal((await s.probe.readSelectedText()).status, "clipboard_busy");
    assert.deepEqual(s.commands, []);
  }
  {
    const s = start(RICH, { exeName: "notepad.exe", selection: { "text/plain": "x" }, reallyInFront: "another window" });
    assert.deepEqual(await s.probe.readSelectedText(), { status: "other_window", text: "" }, "Autre fenêtre devant : rien n'est lu");
    assert.equal(s.writes(), 0);
    assert.notEqual(describeNoSelection("other_window", (fr: string) => fr), "Rien de sélectionné", "L'appli dit que la fenêtre a changé");
  }

  // A copy answered after the wait: nothing is read, and the clipboard comes back all the same.
  const slow = { exeName: "notepad.exe", selection: { "text/plain": "mot choisi" } };
  const late: Array<Promise<void>> = [];
  for (const [answersAfterMs, waitMs] of [[300, 250], [900, 700]]) {
    for (const before of [RICH, FILES, SECRET, null]) {
      late.push((async () => {
        const s = start(before, { ...slow, answersAfterMs });
        assert.equal((await s.probe.readSelectedText({ waitMs })).status, "empty");
        await sleep(answersAfterMs - waitMs + 120);
        assert.deepEqual(await s.content(), before ?? {}, `Réponse après ${answersAfterMs} ms, attente de ${waitMs} ms : presse-papiers d'origine`);
      })());
    }
  }
  // Two gestures in a row, whichever comes first: the answer or the second gesture.
  for (const pause of [0, 40, 90, 200]) {
    late.push((async () => {
      const s = start(RICH, { ...slow, answersAfterMs: 100 });
      assert.equal((await s.probe.readSelectedText({ waitMs: 50 })).status, "empty");
      await sleep(pause);
      assert.equal((await s.probe.readSelectedText()).text, "mot choisi");
      await sleep(250);
      assert.deepEqual(await s.content(), RICH, `Deux gestes à ${pause} ms d'écart, copie lente : presse-papiers d'origine`);
    })());
  }
  // What the user, or the app itself, has put on the clipboard since stays there.
  late.push((async () => {
    const s = start(RICH, { exeName: "notepad.exe" });
    await s.probe.readSelectedText({ waitMs: 20 });
    s.userCopies({ "text/plain": "copié entre-temps" });
    await sleep(60);
    assert.deepEqual(await s.content(), { "text/plain": "copié entre-temps" }, "Copie faite par l'utilisateur entre-temps : gardée");
    const t = start(RICH, { exeName: "notepad.exe" });
    await t.probe.readSelectedText({ waitMs: 20 });
    await t.clip.writeText("écrit par l'appli");
    await sleep(60);
    assert.deepEqual(await t.content(), { "text/plain": "écrit par l'appli" }, "Texte copié par l'appli entre-temps : gardé");
  })());
  await Promise.all(late);
  logPass("Copie lente : presse-papiers rendu quand la réponse arrive après l'attente, sauf si l'utilisateur a copié autre chose");
  logPass("Sélection : rien de sélectionné, rien de lu ; presse-papiers rendu avec tous ses formats ; aucune copie dans un terminal");

  // 7. The actions themselves, run from main.cjs.
  const actions = (readSelectedText: () => Promise<{ status: string; text: string }>) => {
    const opened: string[] = [];
    const toasts: string[] = [];
    const ctx = runMainFunctions(root, ["readSelectedTextOrNotify", "executeWheelAction", "executeFileQuickAction"], {
      selectionProbe: { readSelectedText },
      describeNoSelection,
      msgLocale: (fr: string) => fr,
      broadcast: (channel: string, payload: any) => channel === "toast:notify" && toasts.push(payload.label),
      setOverlayClosedState: () => {},
      resolveDeepLTargetLang: () => "fr",
      resolveEffectiveLocale: () => "fr",
      currentConfig: { settings: {} },
      shell: { openExternal: async (url: string) => void opened.push(url) },
      refuseLaunchWhenElevated: async () => false,
      getKaonaEcosystemCatalog: () => [],
      launchKaonaEcosystemApp: async (id: string) => void opened.push(id),
      process,
      encodeURIComponent,
    });
    return { ctx, opened, toasts };
  };
  const wheelActions: Array<[string, (ctx: any) => Promise<any>]> = [
    ["Recherche web", (ctx) => ctx.executeWheelAction({ type: "system_action", actionId: "web_search_selection" })],
    ["Traduction", (ctx) => ctx.executeWheelAction({ type: "system_action", actionId: "translate_selection" })],
    ["Ouverture d'adresse", (ctx) => ctx.executeFileQuickAction("url_open_kaona_video")],
  ];
  for (const [name, run] of wheelActions) {
    const none = actions(async () => ({ status: "empty", text: "" }));
    assert.equal((await run(none.ctx)).ok, false);
    assert.deepEqual(none.opened, [], `${name} : rien n'est ouvert sans sélection`);
    assert.deepEqual(none.toasts, ["Rien de sélectionné"], `${name} : l'appli le dit`);
    const some = actions(async () => ({ status: "copied", text: "https://example.com/v" }));
    assert.equal((await run(some.ctx)).ok, true);
    assert.equal(some.opened.length, 1, `${name} : la sélection est utilisée`);
    assert.ok(decodeURIComponent(some.opened[0]).endsWith("https://example.com/v"));
  }

  // 8. Selection tools of the engine: same rule for every operation that uses the text elsewhere.
  for (const operation of ["web_search", "translate_deepl", "open_url_or_path", "open_kaona_video", "smart_auto", "qr_from_text", "send_to_claude", "send_to_antigravity", "remote_note_1"]) {
    const sent: any[] = [];
    const toasts: string[] = [];
    const used: string[] = [];
    const res = await engine.executeSelectionAction(
      { type: "selection_action", operation },
      {
        locale: "fr",
        sendToDaemon: (cmd: any) => sent.push(cmd),
        readSelection: async () => ({ status: "empty", text: "" }),
        broadcast: (_channel: string, payload: any) => toasts.push(payload.label),
        addRoadmapNote: async () => (used.push("note"), { ok: true }),
        openOverlayTool: () => used.push("tool"),
        launchKaonaEcosystemApp: async () => used.push("app"),
      }
    );
    assert.deepEqual(res, { ok: false, reason: "no_selection" }, operation);
    assert.deepEqual({ sent, used, toasts }, { sent: [], used: [], toasts: ["Rien de sélectionné"] }, `${operation} : rien d'envoyé sans sélection`);
  }
  logPass("Recherche web, traduction, ouverture d'adresse et outils de sélection : rien d'envoyé sans sélection, « Rien de sélectionné » affiché");

  await checkFileSending(root, describeNoSelection);

  // Text tools that send nothing anywhere: without a selection they still work on what was copied.
  {
    let copied = "Déjà Copié";
    const electronPath = require.resolve("electron");
    const enginePath = require.resolve("../electron/integrations-engine.cjs");
    const saved = [require.cache[electronPath], require.cache[enginePath]];
    require.cache[electronPath] = { exports: { clipboard: { availableFormats: () => ["text/plain"], readText: () => copied, writeText: (t: string) => (copied = t) }, shell: {}, nativeImage: {} } } as any;
    delete require.cache[enginePath];
    try {
      const sent: string[] = [];
      const res = await require("../electron/integrations-engine.cjs").executeSelectionAction(
        { type: "selection_action", operation: "slugify" },
        { locale: "fr", sendToDaemon: (cmd: any) => sent.push(cmd.cmd), readSelection: async () => ({ status: "empty", text: "" }), broadcast: () => {} }
      );
      assert.deepEqual([res.ok, copied, sent], [true, "deja-copie", ["paste_to_target"]], "Outil local : texte copié utilisé sans sélection");
    } finally {
      [require.cache[electronPath], require.cache[enginePath]] = saved;
    }
  }

  // 9. Linux module: terminals, unknown windows and change detection.
  try {
    const out = execFileSync("python", ["-I", path.join(root, "scripts", "check-linux-copy.py"), path.join(root, "native", "wheel-hook-linux.py")], { encoding: "utf8" }).trim();
    assert.equal(out, "ok");
    logPass("Module Linux : aucun Ctrl+C dans un terminal, changement du presse-papiers signalé");
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
    console.log("  · Python absent : copie de la sélection du module Linux non vérifiée");
  }
}

/** scp, LocalSend and the network link: only the file selected at that moment is sent. */
async function checkFileSending(root: string, describeNoSelection: unknown): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wheel-envoi-"));
  try {
    const file = (name: string) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, "x");
      return p;
    };
    const [copiedEarlier, capture, selected] = [file("copie-avant.txt"), file("capture.png"), file("choisi.txt")];
    const start = (status: string, text: string, platform = process.platform, exeName = "explorer.exe") => {
      const sent: string[] = [];
      const said: string[] = [];
      const local: string[] = [];
      let clipboard = copiedEarlier;
      const run = async (command: string, args: string[]) => {
        if (command === "scp") sent.push(`scp ${path.basename(args[2])}`);
        return { stdout: command.endsWith("osascript") && /Finder/.test(args[1]) ? selected : "" };
      };
      const ctx = runMainFunctions(root, ["captureSelectedExplorerFilePath", "handleQuickSendSelectedFile", "sendFileViaLocalSendOrMac", "executeDropFileAction"], {
        process: { platform, env: {} },
        path,
        fs,
        console,
        describeNoSelection,
        liveState: { recentCaptures: [{ path: capture }], draggedFiles: [], lastForeground: { exeName } },
        clip: { readText: async () => clipboard, readBuffer: async () => Buffer.alloc(0) },
        selectionProbe: {
          copySelection: async (read: () => Promise<string>) => {
            if (status !== "copied") return { status };
            clipboard = text;
            return { status, value: await read() };
          },
        },
        execFileAsync: run,
        runPowerShell: async () => ({ stdout: "" }),
        programOnPath: (name: string) => name,
        refuseLaunchWhenElevated: async () => false,
        fileOpenGuard: require("../electron/file-open-guard.cjs"),
        broadcast: (_channel: string, payload: any) => said.push(payload.label),
        msgLocale: (fr: string) => fr,
        loadPrivateIntegrations: () => ({ scpPeer: { scpTarget: "machine:/dossier" } }),
        findLocalSendExe: () => "LocalSend",
        spawnCrossPlatformApp: (_exe: string, args: string[]) => sent.push(`LocalSend ${args.map((a) => path.basename(a)).join()}`),
        getLocalSendState: () => ({}),
        lanShareService: { startEphemeralLanFileShare: async (p: string) => (sent.push(`lien ${path.basename(p)}`), { ok: true }) },
        addPathsToDropShelf: (files: string[]) => local.push(...files.map((f) => path.basename(f))),
      });
      return { ctx, sent, said, local };
    };
    const sends: Array<[string, (ctx: any) => Promise<any>]> = [
      ["scp", (ctx) => ctx.handleQuickSendSelectedFile("scp_peer")],
      ["LocalSend", (ctx) => ctx.handleQuickSendSelectedFile("localsend")],
      ["scp déposé", (ctx) => ctx.executeDropFileAction({ operation: "scp_peer" })],
      ["LocalSend déposé", (ctx) => ctx.executeDropFileAction({ operation: "localsend" })],
      ["lien déposé", (ctx) => ctx.executeDropFileAction({ operation: "lan_qr_share" })],
    ];
    for (const [name, send] of sends) {
      for (const [status, text] of [["empty", ""], ["terminal", ""], ["copied", "du texte, pas un fichier"]]) {
        const none = start(status, text);
        assert.equal((await send(none.ctx)).ok, false);
        assert.deepEqual(none.sent, [], `${name} (${status}) : ni fichier copié avant, ni dernière capture`);
        if (status !== "terminal") assert.deepEqual(none.said, ["Aucun fichier sélectionné"], name);
        else assert.equal(none.said.length, 1, name);
      }
      const some = start("copied", selected);
      assert.equal((await send(some.ctx)).ok, true);
      assert.deepEqual(some.sent.map((s) => s.split(" ").pop()), ["choisi.txt"], `${name} : le fichier sélectionné part`);
    }
    for (const [exeName, expected] of [["finder", ["scp choisi.txt"]], ["safari", []]] as const) {
      const mac = start("empty", "", "darwin", exeName);
      await mac.ctx.handleQuickSendSelectedFile("scp_peer");
      assert.deepEqual(mac.sent, expected, `Mac, ${exeName} devant : la sélection du Finder ne compte que dans le Finder`);
    }
    // Nothing leaves the device: a file copied earlier still does.
    const shelf = start("empty", "");
    await shelf.ctx.executeDropFileAction({ operation: "drop_shelf" });
    assert.deepEqual([shelf.local, shelf.sent], [["copie-avant.txt"], []]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // A selected or copied text that names a network path: the disk is never asked about it.
  const asked: string[] = [];
  const realExists = fs.existsSync;
  const { existsSync } = Object.getOwnPropertyDescriptors(fs);
  const nodeFs = require("node:fs");
  nodeFs.existsSync = (p: unknown) => (/^[\\/]{2}/.test(String(p)) ? (asked.push(String(p)), false) : realExists(p as string));
  try {
    const network = ["\\\\192.0.2.10\\partage\\note.txt", "//192.0.2.10/partage/note.txt", '"\\\\192.0.2.10\\partage\\note.txt"'];
    for (const text of network) {
      for (const operation of ["smart_auto", "open_url_or_path"]) {
        const res = await require("../electron/integrations-engine.cjs").executeSelectionAction(
          { type: "selection_action", operation },
          { lastForeground: {}, sendToDaemon: () => {}, broadcast: () => {}, locale: "fr", readSelection: async () => ({ status: "copied", text }) }
        );
        assert.equal(res.ok, false);
      }
      const ctx = runMainFunctions(root, ["captureSelectedExplorerFilePath"], {
        path,
        fs: nodeFs,
        clip: { readText: async () => text, readBuffer: async () => Buffer.alloc(0) },
        runPowerShell: async () => ({ stdout: "" }),
        execFileAsync: async () => ({ stdout: "" }),
        fileOpenGuard: require("../electron/file-open-guard.cjs"),
        liveState: { lastForeground: {}, recentCaptures: [] },
        selectionProbe: { copySelection: async (read: () => Promise<string>) => ({ status: "copied", value: await read() }) },
      });
      assert.equal((await ctx.captureSelectedExplorerFilePath()).filePath, "");
    }
    assert.deepEqual(asked, [], "Chemin réseau jamais consulté");
  } finally {
    Object.defineProperty(nodeFs, "existsSync", existsSync);
  }
  logPass("Envoi de fichier : seulement le fichier sélectionné ; sans sélection, « Aucun fichier sélectionné » et aucun envoi");
}

function logPass(name: string): void {
  console.log(`  ✓ ${name}`);
}

if (startedDirectly(import.meta.url)) {
  await checkSelectionProbe(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
}
