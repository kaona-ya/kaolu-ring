// Native module (Windows): threads and handles stay flat across repeated work, the
// resource guard stops the process with exit code 70, and a second module for the
// same profile exits with code 71.
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startedDirectly } from "./main-functions.mts";

const require = createRequire(import.meta.url);

type Sample = { threads: number; handles: number };

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** Reads the threads and handles of a process several times a second, until it ends. */
function startSampler(pid: number) {
  const loop = `while ($q = Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { "$($q.Threads.Count) $($q.HandleCount)"; Start-Sleep -Milliseconds 100 }`;
  const proc = spawn("powershell", ["-NoProfile", "-Command", loop], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let readings: Sample[] = [];
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (c: string) => {
    buf += c;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const line of lines) {
      const [threads, handles] = line.trim().split(" ").map(Number);
      if (threads > 0 && handles > 0) readings.push({ threads, handles });
    }
  });
  return {
    /** Median of the next `count` readings. */
    next: async (count: number): Promise<Sample> => {
      readings = [];
      await waitFor(() => readings.length >= count, 30000, "relevés du module");
      return { threads: median(readings.map((r) => r.threads)), handles: median(readings.map((r) => r.handles)) };
    },
    stop: () => proc.kill(),
  };
}

/**
 * The thread pool grows by steps, fifteen threads at most in all, then stays. One thread kept
 * every 50 requests adds more than twenty-five over the whole series: the limits are between the
 * two. A thread of the pool holds about seven handles.
 */
const ROUNDS = 11;
const REQUESTS_PER_ROUND = 100;
const MAX_NEW_THREADS = 20;
const MAX_NEW_HANDLES = 160;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function startModule(exe: string, args: string[] = [], env: Record<string, string> = {}) {
  const proc = spawn(exe, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: { ...process.env, ...env } });
  const events: Record<string, any>[] = [];
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (c: string) => {
    buf += c;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) events.push(JSON.parse(line));
    }
  });
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code)));
  const send = (o: Record<string, any>) => proc.stdin.write(JSON.stringify(o) + "\n");
  return { proc, events, exited, send };
}

async function waitFor(pred: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`Délai dépassé : ${what}`);
    await sleep(50);
  }
}

export async function checkNativeResources(root: string): Promise<void> {
  if (process.platform !== "win32") return;
  const exe = path.join(root, "native", "wheel-hook.exe");

  // 1. Flat threads and handles across repeated rehooks and polling commands.
  {
    const m = startModule(exe);
    const sampler = startSampler(m.proc.pid!);
    try {
      await waitFor(() => m.events.some((e) => e.ev === "ready"), 8000, "ready");
      const rounds: Sample[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        for (let i = 0; i < REQUESTS_PER_ROUND; i++) {
          m.send({ cmd: "rehook", reqId: `r${round}-${i}` });
          m.send({ cmd: "get_media", reqId: `m${round}-${i}` });
          m.send({ cmd: "get_brightness" });
          if (i % 2) await sleep(15);
        }
        await sleep(300);
        rounds.push(await sampler.next(5));
      }
      const threads = rounds.map((r) => r.threads);
      const handles = rounds.map((r) => r.handles);
      if (process.env.KAONA_CHECK_VERBOSE) console.log(`    threads ${threads.join(" ")} | handles ${handles.join(" ")}`);
      assert.ok(threads[ROUNDS - 1] <= threads[0] + MAX_NEW_THREADS, `Threads en hausse : ${threads.join(" -> ")}`);
      assert.ok(handles[ROUNDS - 1] <= handles[0] + MAX_NEW_HANDLES, `Handles en hausse : ${handles.join(" -> ")}`);
      assert.ok(threads[ROUNDS - 1] < 80, `Trop de threads : ${threads.join(" -> ")}`);
    } finally {
      sampler.stop();
      m.proc.kill();
    }
    console.log("  ✓ Module natif : threads et handles stables après relances et interrogations répétées");
  }

  // 2. Resource guard: past the limit the module says so and exits with 70.
  {
    const m = startModule(exe, [], { KAONA_WHEEL_GUARD_MAX_THREADS: "4" });
    const code = await Promise.race([m.exited, sleep(15000).then(() => "timeout" as const)]);
    if (code === "timeout") m.proc.kill();
    assert.equal(code, 70, "Le garde-fou doit arrêter le module avec le code 70");
    assert.ok(m.events.some((e) => e.ev === "guard_exit"), "Événement guard_exit attendu");
    console.log("  ✓ Module natif : le garde-fou de ressources arrête le module (code 70) et le dit");
  }

  // 3. Same profile key: the second module refuses to start (71); another key is independent.
  {
    const key = `test${process.pid}`;
    const a = startModule(exe, ["--instance-key", key]);
    try {
      await waitFor(() => a.events.some((e) => e.ev === "ready"), 8000, "ready (1re instance)");
      const b = startModule(exe, ["--instance-key", key]);
      const codeB = await Promise.race([b.exited, sleep(10000).then(() => "timeout" as const)]);
      if (codeB === "timeout") b.proc.kill();
      assert.equal(codeB, 71, "Un second module pour le même profil doit sortir avec le code 71");
      assert.ok(b.events.some((e) => e.ev === "instance_conflict"), "Événement instance_conflict attendu");
      const c = startModule(exe, ["--instance-key", key + "x"]);
      try {
        await waitFor(() => c.events.some((e) => e.ev === "ready"), 8000, "ready (autre profil)");
      } finally {
        c.proc.kill();
      }
    } finally {
      a.proc.kill();
    }
    console.log("  ✓ Module natif : un seul module par profil (code 71), les autres profils restent indépendants");
  }

  // 4. Restart policy.
  const { createDaemonRestartPolicy, MAX_QUICK_EXITS } = require("../electron/daemon-restart.cjs");
  const pol = createDaemonRestartPolicy();
  assert.equal(pol.onExit(70, 1000).restart, false, "Code 70 : pas de relance");
  pol.reset();
  assert.equal(pol.onExit(71, 1000).restart, false, "Code 71 : pas de relance");
  pol.reset();
  const delays: number[] = [];
  for (let i = 0; i < MAX_QUICK_EXITS; i++) delays.push(pol.onExit(1, 500, 0).delayMs);
  assert.deepEqual(delays.slice(0, 4), [1000, 2000, 4000, 8000], "Relances de plus en plus espacées");
  assert.ok(Math.max(...delays) <= 30000, "Délai plafonné à 30 s");
  assert.equal(pol.onExit(1, 500, 0).restart, false, "Abandon après trop de sorties rapides");
  pol.reset();
  assert.equal(pol.onExit(1, 90_000, 0).delayMs, 1000, "Une longue exécution remet le compte à zéro");
  console.log("  ✓ Relance du module natif : espacée, plafonnée, sans relance après les codes 70 et 71");
}

if (startedDirectly(import.meta.url)) await checkNativeResources(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
