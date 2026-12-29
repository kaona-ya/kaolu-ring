// Macros: every key and mouse button a macro holds is released when it ends, when it is
// stopped, and whenever the native module leaves (quit, app gone). The real native module of
// this system is started; its keys are written down instead of being sent:
// - Windows and macOS: compiled for the test with RECORD_INPUT;
// - Linux: a fake xdotool, first in PATH, writes its arguments.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runMainFunctions, startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);

type Input = { id: string; down: boolean };
type Module = {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  read: (stderr: string) => Input[];
  /** Every command of the fake xdotool, in the order they begin and end. Linux. */
  commands?: () => string[];
  /** Plays the stop key as if the user had pressed it. Absent where it cannot be done. */
  stopKey?: (send: (cmd: object) => void) => void;
  /** Undoes what the test added outside its folder. */
  clean?: () => void;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MOUSE_FLAGS: Record<string, [string, boolean]> = {
  "2": ["left", true], "4": ["left", false], "8": ["right", true], "16": ["right", false],
  "32": ["middle", true], "64": ["middle", false], "128": ["x", true], "256": ["x", false],
};

function buildModule(root: string, dir: string): Module | null {
  if (process.platform === "win32") {
    const source = path.join(root, "native", "wheel-hook.cs");
    const csc = ["Framework64", "Framework"].map((f) => `C:\\Windows\\Microsoft.NET\\${f}\\v4.0.30319\\csc.exe`).find((p) => fs.existsSync(p));
    assert.ok(csc, "Compilateur C# introuvable");
    const command = path.join(dir, "wheel-hook-test.exe");
    const refs = ["System", "System.Core", "System.Drawing", "System.Management", "System.Web.Extensions"].map((r) => `/r:${r}.dll`);
    execFileSync(csc, ["/nologo", "/target:winexe", "/define:RECORD_INPUT", `/out:${command}`, ...refs, source], { stdio: "pipe", windowsHide: true });
    return {
      command,
      args: [],
      stopKey: (send) => send({ cmd: "test_stop_key" }),
      read: (text) =>
        text.split(/\r?\n/).flatMap((line): Input[] => {
          const [tag, kind, a, b] = line.trim().split(" ");
          if (tag !== "INPUT") return [];
          if (kind === "key") return [{ id: `key ${a}`, down: b === "down" }];
          const flag = MOUSE_FLAGS[a];
          return flag ? [{ id: `mouse ${flag[0]}${b === "0" ? "" : b}`, down: flag[1] }] : [];
        }),
    };
  }
  if (process.platform === "darwin") {
    const command = path.join(dir, "wheel-hook-test");
    const frameworks = ["Cocoa", "ApplicationServices", "CoreAudio", "IOKit", "ScreenCaptureKit"].flatMap((f) => ["-framework", f]);
    execFileSync("swiftc", ["-Onone", "-suppress-warnings", "-D", "RECORD_INPUT", ...frameworks, path.join(root, "native", "wheel-hook-macos.swift"), "-o", command], { stdio: "pipe" });
    return {
      command,
      args: [],
      stopKey: (send) => send({ cmd: "test_stop_key" }),
      read: (text) =>
        text.split("\n").flatMap((line): Input[] => {
          const [tag, kind, code, way] = line.trim().split(" ");
          return tag === "INPUT" ? [{ id: `${kind} ${code}`, down: way === "down" }] : [];
        }),
    };
  }
  if (process.platform === "linux") {
    const log = path.join(dir, "xdotool.log");
    fs.writeFileSync(log, "");
    // A text takes time to be typed, as with the real one.
    fs.writeFileSync(path.join(dir, "xdotool"), `#!/bin/sh\nprintf '%s\\n' "$(printf '%s' "$*" | tr '\\r\\n' '^~')" >> "${log}"\n[ "$1" = type ] || exit 0\nsleep 0.05\necho typed >> "${log}"\n`, { mode: 0o755 });
    return {
      command: "python3",
      args: [path.join(root, "native", "wheel-hook-linux.py")],
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      ...fakeLinuxKeyboard(),
      commands: () => fs.readFileSync(log, "utf8").split("\n").filter((line) => /^(?:key|type|typed)/.test(line)),
      read: () =>
        fs.readFileSync(log, "utf8").split("\n").flatMap((line): Input[] => {
          const m = line.match(/\b(key|mouse)(down|up) (?:-- )?(\S+)/);
          return m ? [{ id: `${m[1]} ${m[3]}`, down: m[2] === "down" }] : [];
        }),
    };
  }
  return null;
}

/**
 * A container has no /dev/input: a pipe takes the place of the keyboard there. On a machine
 * with real devices nothing is added, and the stop key is not tested.
 */
function fakeLinuxKeyboard(): Pick<Module, "stopKey" | "clean"> {
  if (fs.existsSync("/dev/input") || process.getuid?.() !== 0) return {};
  fs.mkdirSync("/dev/input");
  execFileSync("mkfifo", ["/dev/input/event0"]);
  const fd = fs.openSync("/dev/input/event0", "r+");
  const KEY_ESC = 1;
  const event = (value: number) => {
    const bytes = Buffer.alloc(24);
    bytes.writeUInt16LE(1, 16);
    bytes.writeUInt16LE(KEY_ESC, 18);
    bytes.writeInt32LE(value, 20);
    return bytes;
  };
  return {
    stopKey: () => void fs.writeSync(fd, Buffer.concat([event(1), event(0)])),
    clean: () => {
      fs.closeSync(fd);
      fs.rmSync("/dev/input", { recursive: true, force: true });
    },
  };
}

/** What is still pressed after these inputs. */
function stillHeld(inputs: Input[]): string[] {
  const held = new Set<string>();
  for (const i of inputs) i.down ? held.add(i.id) : held.delete(i.id);
  return [...held];
}

export async function checkMacroRelease(root: string): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaona-wheel-macros-"));
  const started: ChildProcess[] = [];
  let requests = 0;
  let mod: Module | null = null;
  try {
    mod = buildModule(root, dir);
    if (!mod) return logPass("Macros : système sans module natif, test ignoré");

    const open = async (extraArgs: string[] = []) => {
      const proc = spawn(mod.command, [...mod.args, ...extraArgs], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: mod.env ?? process.env });
      started.push(proc);
      let errors = "";
      let events = "";
      proc.stderr.setEncoding("utf8").on("data", (d: string) => (errors += d));
      proc.stdout.setEncoding("utf8").on("data", (d: string) => (events += d));
      const left = new Promise<number | null>((resolve) => proc.once("exit", (code) => resolve(code)));
      const linuxStart = process.platform === "linux" ? mod.read("").length : 0;
      const inputs = () => mod.read(errors).slice(linuxStart);
      const until = async (what: string, ready: () => boolean, ms = 6000) => {
        for (const end = Date.now() + ms; !ready(); await sleep(10)) {
          assert.ok(Date.now() < end, `${what} : délai dépassé (${JSON.stringify(inputs())}) ${errors.slice(-300)}`);
        }
      };
      await until("démarrage du module", () => events.includes('"ready"'), 15000);
      return {
        proc,
        inputs,
        until,
        events: () => events,
        send: (cmd: object) => proc.stdin.write(JSON.stringify(cmd) + "\n"),
        /** Like requestFromDaemon of main.cjs: the event that carries the same reqId, or null. */
        request: async (cmd: object, timeoutMs = 900) => {
          const reqId = `r${++requests}`;
          proc.stdin.write(JSON.stringify({ ...cmd, reqId }) + "\n");
          for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(1)) {
            const line = events.split("\n").find((l) => l.includes(`"${reqId}"`));
            if (line) return JSON.parse(line);
          }
          return null;
        },
        /** Exit code, or "timeout" (then ended). */
        end: async () => {
          const code = await Promise.race([left, sleep(4000).then(() => "timeout" as const)]);
          if (code === "timeout") proc.kill("SIGKILL");
          return code;
        },
      };
    };

    const press = [
      { type: "key_down", key: "a", delayMs: 0 },
      { type: "mouse_down", button: "left", delayMs: 0 },
      { type: "mouse_down", button: "right", delayMs: 0 },
      { type: "mouse_down", button: "middle", delayMs: 0 },
    ];
    const hold = { cmd: "run_macro", macroId: "tenir", mode: "once", steps: [...press, { type: "delay", ms: 30000 }] };
    const PRESSED = press.length;

    // 1. Stopped while it holds a key and three buttons, in the middle of a long wait.
    const stopped = async () => {
      const m = await open();
      m.send(hold);
      await m.until("macro : appuis", () => stillHeld(m.inputs()).length === PRESSED);
      m.send({ cmd: "stop_macro" });
      await m.until("arrêt de la macro : tout est relâché", () => stillHeld(m.inputs()).length === 0, 2000);
      // 2. A macro that ends without releasing.
      m.send({ cmd: "run_macro", macroId: "oubli", mode: "once", steps: press });
      await m.until("macro finie : appuis", () => m.inputs().filter((i) => i.down).length === 2 * PRESSED);
      await m.until("macro finie : tout est relâché", () => stillHeld(m.inputs()).length === 0, 2000);
      // 3. Replaced by another one: the first presses nothing any more.
      m.send({ cmd: "run_macro", macroId: "boucle", mode: "toggle_loop", steps: [{ type: "key_down", key: "b", delayMs: 0 }, { type: "delay", ms: 15 }, { type: "key_up", key: "b", delayMs: 0 }] });
      await m.until("boucle lancée", () => m.inputs().length > 4 * PRESSED + 5);
      m.send({ cmd: "run_macro", macroId: "suite", mode: "once", steps: [{ type: "key_down", key: "c", delayMs: 0 }, { type: "delay", ms: 300 }] });
      const idC = () => m.inputs().slice(4 * PRESSED).map((i) => i.id).filter((id, _n, all) => id !== all[0])[0];
      await m.until("macro suivante", () => Boolean(idC()));
      const from = m.inputs().findIndex((i) => i.id === idC());
      await m.until("macro suivante : relâchée", () => stillHeld(m.inputs()).length === 0, 2000);
      assert.deepEqual(m.inputs().slice(from).map((i) => [i.id, i.down]), [[idC(), true], [idC(), false]], "La macro remplacée n'appuie plus sur rien");
      m.send({ cmd: "quit" });
      assert.equal(await m.end(), 0);
    };

    // 4. The module leaves while a macro holds everything.
    const leaving = async (name: string, leave: (m: Awaited<ReturnType<typeof open>>) => void, extraArgs: string[] = []) => {
      const m = await open(extraArgs);
      m.send(hold);
      await m.until(`${name} : appuis`, () => stillHeld(m.inputs()).length === PRESSED);
      leave(m);
      assert.notEqual(await m.end(), "timeout", `${name} : le module s'arrête`);
      await sleep(50);
      assert.deepEqual(stillHeld(m.inputs()), [], `${name} : tout est relâché`);
    };
    const parentGone = async () => {
      const parent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });
      started.push(parent);
      await leaving("Appli disparue", () => parent.kill("SIGKILL"), ["--parent-pid", String(parent.pid)]);
    };

    // 5. A sequence played by the app, one step at a time: held from one step to the next,
    // released at its end even when a step was forgotten. The real function of main.cjs.
    type Started = Awaited<ReturnType<typeof open>>;
    const player = (m: Started, executeWheelAction: () => Promise<void>) =>
      runMainFunctions(root, ["runSmartActionSequence"], {
        jsMacroAbortedUpTo: 0,
        jsMacroRun: 0,
        liveState: {},
        broadcast: () => {},
        sleepMs: sleep,
        sendToDaemon: (cmd: object) => m.send(cmd),
        requestFromDaemon: (cmd: object, timeoutMs?: number) => m.request(cmd, timeoutMs),
        executeWheelAction,
      });
    const sequence = async () => {
      const m = await open();
      const ctx = player(m, async () => assert.equal(stillHeld(m.inputs()).length, 1, "Bouton tenu d'une étape à l'autre"));
      const steps = [{ type: "mouse_down", button: "left", delayMs: 150 }, { type: "system_action", delayMs: 5 }, { type: "key_down", key: "a", delayMs: 0 }];
      await ctx.runSmartActionSequence({ id: "suite", steps });
      await m.until("fin de la suite : tout est relâché", () => m.inputs().length >= 4 && stillHeld(m.inputs()).length === 0, 2000);
      m.send({ cmd: "quit" });
      await m.end();
    };

    // 6. The same sequence with almost no time between its steps: none is lost, and what a step
    // releases is released before the next action.
    const quickSequence = async () => {
      const m = await open();
      const wrong: Record<number, number> = {};
      // The macOS module has no code for Ctrl alone in a macro.
      const key = process.platform === "darwin" ? "a" : "Ctrl";
      let held: string[] = [];
      const ctx = player(m, async () => void (held = stillHeld(m.inputs())));
      for (const gap of [0, 5, 10, 15]) {
        wrong[gap] = 0;
        for (let i = 0; i < 12; i++) {
          const from = m.inputs().length;
          const steps = [
            { type: "key_down", key, delayMs: 20 },
            { type: "key_up", key, delayMs: gap },
            { type: "mouse_down", button: "left", delayMs: gap },
            { type: "mouse_up", button: "left", delayMs: gap },
            { type: "system_action", delayMs: gap },
          ];
          await ctx.runSmartActionSequence({ id: "vite", steps });
          await sleep(20);
          if (held.length || m.inputs().length !== from + 4) wrong[gap]++;
        }
      }
      assert.deepEqual(wrong, { 0: 0, 5: 0, 10: 0, 15: 0 }, "Suite rapide (12 essais par écart) : aucune étape perdue, rien de tenu à tort");
      m.send({ cmd: "quit" });
      await m.end();
    };

    // 7. The stop key pressed between two steps: released at once, and the next steps press nothing.
    const stopKey = async () => {
      const m = await open();
      const press = mod.stopKey;
      if (!press) return void m.proc.kill("SIGKILL");
      const ctx = player(m, async () => {
        press(m.send);
        await m.until("Échap entre deux étapes : tout est relâché", () => stillHeld(m.inputs()).length === 0, 2000);
      });
      const steps = [{ type: "mouse_down", button: "left", delayMs: 0 }, { type: "system_action", delayMs: 0 }, { type: "key_down", key: "a", delayMs: 0 }, { type: "key_down", key: "b", delayMs: 0 }];
      await ctx.runSmartActionSequence({ id: "echap", steps });
      await sleep(60);
      assert.deepEqual(m.inputs().map((i) => i.down), [true, false], "Après Échap, la suite n'appuie plus sur rien");
      assert.ok(m.events().includes("emergency_escape"), "L'appli sait que la suite a été arrêtée");
      await ctx.runSmartActionSequence({ id: "apres", steps: [{ type: "key_down", key: "a", delayMs: 0 }] });
      await m.until("Suite suivante : jouée puis relâchée", () => m.inputs().length === 4 && stillHeld(m.inputs()).length === 0, 2000);
      m.send({ cmd: "quit" });
      await m.end();
    };

    // A macro started during a sequence, which ends while that macro still plays: once the macro is
    // over, the stop key goes to the application in front.
    const macroDuringSequence = async () => {
      const m = await open();
      if (!mod.stopKey) return void m.proc.kill("SIGKILL");
      const seen = () => m.events().split('"macro_state"').length;
      await m.request({ cmd: "run_macro", macroId: "suite", mode: "once", sequence: 1, steps: [{ type: "key_down", key: "a", delayMs: 0 }] }, 3000);
      m.send({ cmd: "run_macro", macroId: "autre", mode: "once", steps: [{ type: "key_tap", key: "b", delayMs: 0 }, { type: "delay", ms: 200 }] });
      await sleep(80);
      m.send({ cmd: "release_macro_inputs", sequence: 1 });
      await m.until("fin de la macro lancée pendant la suite", () => m.events().split("\n").some((l) => /"macroId": ?"autre"/.test(l) && /"running": ?false/.test(l)), 3000);
      await sleep(60);
      const before = seen();
      mod.stopKey(m.send);
      await sleep(120);
      assert.equal(seen(), before, "Plus aucune macro : Échap n'arrête rien et va à l'application de devant");
      m.send({ cmd: "quit" });
      await m.end();
    };

    // 8. Copy of the selection: nothing is pressed once another window has come in front, and an
    // answer that comes late is told from a copy made by the user. Linux: check-linux-copy.py.
    const copies = async () => {
      const m = await open();
      const own = process.platform === "darwin" ? m.proc.pid : 999;
      const desktop = (state: object) => m.send({ cmd: "test_desktop", ...state });
      const copy = async (front: number | undefined) => {
        const from = m.inputs().length;
        desktop({ front });
        const res = await m.request({ cmd: "copy_from_target", hwnd: 5, waitMs: 60, terminalApps: [], insertCopyApps: [] });
        return [res?.changed, res?.skipped || "", m.inputs().length > from];
      };
      assert.deepEqual(await copy(5), [false, "", true], "Fenêtre de la roue devant : copie demandée");
      assert.deepEqual(await copy(6), [false, "other_window", false], "Autre fenêtre devant : aucune touche");
      assert.deepEqual(await copy(own), [false, "", true], "Fenêtre de Kaolu Ring devant : la cible revient, puis la copie");
      for (const [name, gesture, byUser] of [["réponse tardive", {}, false], ["touche de copie", { userKey: true }, true], ["clic", { userClick: true }, true]] as const) {
        const announced = () => m.events().split('"clipboard_changed"').length;
        await sleep(300);
        const before = announced();
        await copy(5);
        const answer = m.request({ cmd: "await_late_copy", hwnd: 5, waitMs: 2000 }, 3000);
        await sleep(60);
        desktop({ ...gesture, copies: 1 });
        const res = await answer;
        assert.deepEqual([res?.changed, res?.byUser], [true, byUser], name);
        await sleep(450);
        assert.equal(announced() - before, byUser ? 1 : 0, `${name} : ${byUser ? "" : "pas "}annoncé comme une copie`);
      }
      const none = await m.request({ cmd: "await_late_copy", hwnd: 5, waitMs: 80, restart: true });
      assert.equal(none?.changed, false);
      m.send({ cmd: "quit" });
      await m.end();
    };

    // 9. "Copy" or "Cut" sent by a wheel, a button or a macro just after "Nothing selected": what it
    // puts on the clipboard stays. The real probe and the real module, with a fake clipboard.
    const ownCopies = async () => {
      const { createSelectionProbe } = require("../electron/selection-probe.cjs");
      const { createClipboardApi } = require("../electron/clipboard-async.cjs");
      const m = await open();
      const chord = (...keys: string[]) => ({ cmd: "send_chord", keys, delayBeforeMs: 0 });
      const macro = (...steps: object[]) => ({ cmd: "run_macro", macroId: "copie", mode: "once", steps });
      const windowsKeys = [
        chord("Ctrl", "Insert"),
        chord("Shift", "Delete"),
        macro({ type: "key_down", key: "Ctrl" }, { type: "key_tap", key: "X" }, { type: "key_up", key: "Ctrl" }),
      ];
      const gestures: Array<[object, string]> = [
        ...[chord("Primary", "X"), chord("Ctrl", "C"), macro({ type: "chord", keys: ["Ctrl", "X"] }), ...(process.platform === "win32" ? windowsKeys : [])].map(
          (cmd): [object, string] => [cmd, "texte coupé"]
        ),
        // Neither a copy nor a cut: the change is the late answer.
        [chord("Ctrl", "V"), "copié avant"],
        [macro({ type: "key_tap", key: "X" }), "copié avant"],
      ];
      for (const [gesture, expected] of gestures) {
        let text = "copié avant";
        const clip = createClipboardApi({
          clipboard: {
            readText: () => text,
            writeText: (t: string) => (text = t),
            availableFormats: () => ["text/plain"],
            readImage: () => null,
            readHTML: () => "",
            readRTF: () => "",
            readBuffer: () => Buffer.alloc(0),
            write: (data: { text?: string }) => (text = data.text ?? ""),
            clear: () => (text = ""),
          },
          nativeImage: {},
        });
        const probe = createSelectionProbe({
          clip,
          platform: process.platform,
          getForeground: () => ({ hwnd: 5, exeName: "notepad.exe" }),
          suppressClipboardWatch: () => {},
          requestFromDaemon: (cmd: object, timeoutMs: number) => m.request(cmd, timeoutMs),
        });
        m.send({ cmd: "test_desktop", front: 5 });
        assert.equal((await probe.readSelectedText({ waitMs: 60 })).status, "empty");
        await sleep(40);
        m.send(gesture);
        await sleep(120);
        text = "texte coupé";
        m.send({ cmd: "test_desktop", copies: 1 });
        await sleep(400);
        assert.equal(text, expected, `Après « Rien de sélectionné », ${JSON.stringify(gesture)}`);
        // The next gesture starts with a clipboard nobody is watching.
        await m.request({ cmd: "await_late_copy", hwnd: 5, waitMs: 0, restart: true });
      }
      m.send({ cmd: "quit" });
      await m.end();
    };

    // 10. Linux types a text key by key: the next step waits for its end, a stopped macro types
    // no further, and recorded keys are played by their place on the keyboard.
    const typedInOrder = async () => {
      const m = await open();
      const from = mod.commands!().length;
      const commands = () => mod.commands!().slice(from);
      const typed = () => commands().filter((c) => c.startsWith("type ")).map((c) => c.replace("type --clearmodifiers -- ", "")).join("");
      const over = (id: string) => () => m.events().split("\n").some((l) => l.includes(`"${id}"`) && /"running": ?false/.test(l));
      const text = "Un texte assez long,\nsur deux lignes.";
      m.send({ cmd: "run_macro", macroId: "ordre", mode: "once", steps: [{ type: "text", text, delayMs: 0 }, { type: "key_tap", key: "Enter", delayMs: 0 }, { type: "text", text: "fin", delayMs: 0 }, { type: "chord", keys: ["Ctrl", "Space"], delayMs: 0 }] });
      await m.until("macro avec du texte", over("ordre"));
      const all = commands();
      const enter = all.indexOf("key --clearmodifiers -- Return");
      assert.ok(enter > 0 && all[enter - 1] === "typed", `Entrée part après la fin du texte : ${JSON.stringify(all)}`);
      assert.deepEqual(all.slice(enter + 1), ["type --clearmodifiers -- fin", "typed", "key --clearmodifiers -- ctrl+space"]);
      assert.equal(typed(), text.replace("\n", "^") + "fin", "Texte entier, retour à la ligne compris");

      const keys = [["A", 30], ["Space", 57], ["Key42", 42], ["Key51", 51]] as const;
      m.send({ cmd: "run_macro", macroId: "rejouee", mode: "once", steps: keys.flatMap(([key, vk]) => [{ type: "key_down", key, vk, delayMs: 0 }, { type: "key_up", key, vk, delayMs: 0 }]) });
      await m.until("macro enregistrée", over("rejouee"));
      assert.deepEqual(m.inputs().filter((i) => i.down).map((i) => i.id), ["key 38", "key 65", "key 50", "key 59"], "Touches enregistrées : même place sur le clavier");

      const before = typed().length;
      m.send({ cmd: "run_macro", macroId: "longue", mode: "once", steps: [{ type: "text", text: "x".repeat(600), delayMs: 0 }] });
      await m.until("texte long commencé", () => typed().length > before);
      m.send({ cmd: "stop_macro" });
      await m.until("texte long arrêté", over("longue"));
      await sleep(150);
      const stoppedAt = typed().length;
      await sleep(150);
      assert.ok(typed().length === stoppedAt && stoppedAt - before < 600, "Macro arrêtée : plus rien n'est tapé");
      m.send({ cmd: "quit" });
      await m.end();
    };

    // The Linux log is shared: one module at a time there.
    const runs = [
      stopped,
      () => leaving("Arrêt demandé", (m) => m.send({ cmd: "quit" })),
      () => leaving("Entrée fermée", (m) => m.proc.stdin.end()),
      ...(process.platform === "win32" ? [] : [() => leaving("Signal d'arrêt", (m) => m.proc.kill("SIGTERM"))]),
      parentGone,
      sequence,
      quickSequence,
      stopKey,
      macroDuringSequence,
      ...(process.platform === "linux" ? [typedInOrder] : [copies, ownCopies]),
    ];
    if (process.platform === "linux") for (const run of runs) await run();
    else await Promise.all(runs.map((run) => run()));
    logPass("Macros : touches et boutons relâchés à la fin, à l'arrêt, au remplacement et quand le module s'en va");
    if (process.platform === "linux") logPass("Macros : texte fini avant l'étape suivante, retours à la ligne, touches enregistrées à leur place");
    if (process.platform !== "linux") logPass("Copie : aucune touche dans une autre fenêtre ; réponse tardive distinguée d'une copie de l'utilisateur ou de l'appli");

    await checkStoppedSequences(root);
    await checkDaemonStop(root);
  } finally {
    for (const proc of started) proc.kill("SIGKILL");
    mod?.clean?.();
    // Windows keeps the file of a process that has just ended for a moment.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** The stop key of the module also stops the steps the app plays itself, for good. */
async function checkStoppedSequences(root: string): Promise<void> {
  const played: string[] = [];
  const ctx = runMainFunctions(root, ["runSmartActionSequence", "abortJsMacros", "handleDaemonEvent"], {
    jsMacroAbortedUpTo: 0,
    jsMacroRun: 0,
    pendingRequests: new Map(),
    liveState: {},
    broadcast: () => {},
    sleepMs: sleep,
    sendToDaemon: () => {},
    executeWheelAction: async (action: { actionId: string }) => void played.push(action.actionId),
  });
  const steps = (name: string) => [1, 2, 3].map((n) => ({ type: "system_action", actionId: `${name}${n}`, delayMs: 30 }));
  const first = ctx.runSmartActionSequence({ id: "a", steps: steps("a") });
  await sleep(5);
  ctx.handleDaemonEvent({ ev: "macro_state", running: false, reason: "emergency_escape" });
  // Started while the first one is still waiting: it must not wake it up.
  await Promise.all([first, ctx.runSmartActionSequence({ id: "b", steps: steps("b") })]);
  assert.deepEqual(played, ["a1", "b1", "b2", "b3"], "Suite arrêtée au clavier : la suivante ne la relance pas");
  logPass("Suite arrêtée au clavier : plus aucune étape, la suivante se joue en entier");

  // A native step without an answer: the sequence goes no further, and says so once.
  for (const [answer, expected] of [[null, ["Macro arrêtée : une étape n'a pas pu être jouée"]], [{ stopped: true }, []]] as const) {
    const said: string[] = [];
    const later: string[] = [];
    const silent = runMainFunctions(root, ["runSmartActionSequence"], {
      jsMacroAbortedUpTo: 0,
      jsMacroRun: 0,
      liveState: {},
      broadcast: (channel: string, payload: { label: string }) => channel === "toast:notify" && said.push(payload.label),
      msgLocale: (fr: string) => fr,
      sleepMs: sleep,
      sendToDaemon: () => {},
      requestFromDaemon: async () => answer,
      executeWheelAction: async () => void later.push("action"),
    });
    await silent.runSmartActionSequence({ id: "muette", playbackMode: "repeat_n", repeatCount: 3, steps: [{ type: "key_down", key: "a", delayMs: 0 }, ...steps("c")] });
    assert.deepEqual([said, later], [expected, []], answer ? "Arrêt demandé : rien à dire" : "Module muet : la suite s'arrête et l'appli le dit");
  }
  logPass("Suite arrêtée faute de réponse : l'appli le dit");

  // On Linux the app waits for the end of a text and of a shortcut, however long the text is.
  for (const [platform, expected] of [["linux", ["run_macro text", "run_macro chord", "action"]], ["win32", ["type_text", "send_chord", "action"]]] as const) {
    const sent: string[] = [];
    let patience = 0;
    const copied = "$& $$ $'";
    const ctx = runMainFunctions(root, ["withClipboard", "runSmartActionSequence"], {
      jsMacroAbortedUpTo: 0,
      jsMacroRun: 0,
      liveState: {},
      process: { platform },
      clip: { readText: async () => copied },
      broadcast: () => {},
      sleepMs: async () => {},
      sendToDaemon: (cmd: { cmd: string; text?: string }) => {
        if (cmd.cmd === "release_macro_inputs") return;
        sent.push(cmd.cmd);
        if (cmd.text) assert.equal(cmd.text, `<${copied}>`.padEnd(400, "."), "Texte copié repris tel quel");
      },
      requestFromDaemon: async (cmd: { cmd: string; steps: Array<{ type: string; text?: string }> }, ms: number) => {
        const [step] = cmd.steps;
        sent.push(`${cmd.cmd} ${step.type}`);
        if (step.text) assert.equal(step.text, `<${copied}>`.padEnd(400, "."), "Texte copié repris tel quel");
        patience = Math.max(patience, ms);
        return {};
      },
      executeWheelAction: async () => void sent.push("action"),
    });
    const text = "<{clipboard}>" + ".".repeat(400 - copied.length - 2);
    await ctx.runSmartActionSequence({ id: "texte", steps: [{ type: "text", text }, { type: "chord", keys: ["Ctrl", "A"] }, { type: "system_action" }] });
    assert.deepEqual(sent, expected, `Suite sous ${platform}`);
    if (platform === "linux") assert.ok(patience > 10_000, `Texte de 400 caractères : ${patience} ms d'attente`);
  }
  logPass("Suite avec du texte : l'étape suivante attend sa fin sous Linux, texte copié repris tel quel");
}

/** The app asks the module to leave before ending it. */
async function checkDaemonStop(root: string): Promise<void> {
  const start = (answers: boolean) => {
    const log: string[] = [];
    let onExit = () => {};
    const proc: any = {
      killed: false,
      exitCode: null,
      once: (_name: string, fn: () => void) => (onExit = fn),
      kill: () => log.push("kill"),
      stdin: { once: () => {}, write: (line: string) => (log.push(JSON.parse(line).cmd), answers && setTimeout(onExit, 5)) },
    };
    const { stopNativeDaemon } = runMainFunctions(root, ["stopNativeDaemon"], { hookProc: proc, DAEMON_QUIT_MS: 60 });
    return { log, stop: () => stopNativeDaemon() };
  };
  const good = start(true);
  await good.stop();
  await sleep(90);
  assert.deepEqual(good.log, ["quit"], "Le module qui répond n'est pas tué");
  const stuck = start(false);
  await stuck.stop();
  assert.deepEqual(stuck.log, ["quit", "kill"], "Le module qui ne répond pas est arrêté après le délai");
  const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
  assert.ok(!/hookProc\.kill\(/.test(mainSrc), "main.cjs : tout arrêt du module passe par stopNativeDaemon");
  logPass("Arrêt du module natif : demandé d'abord, forcé seulement sans réponse");
}

function logPass(name: string): void {
  console.log(`  ✓ ${name}`);
}

if (startedDirectly(import.meta.url)) {
  await checkMacroRelease(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
}
