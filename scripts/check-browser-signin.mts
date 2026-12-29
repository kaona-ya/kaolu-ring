// "Sign in with your browser": the flow, its errors and
// cancellation, the stored token and the sign-out. Run by scripts/check.mts.
// No network, no browser, no real timer: all three are test doubles.
import "./test-services-env.mts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { SUPPORTED_LOCALES } from "../src/core/i18n.ts";
import { ACCOUNT_TEXTS, ta, type AccountTextKey } from "../src/core/i18nAccount.ts";

const require = createRequire(import.meta.url);
const { createBrowserSignIn, approvalUrl, CODE_TTL_MS } = require("../electron/kaona-browser-signin.cjs");
const { createKaonaCloudSync } = require("../electron/kaona-sync.cjs");
const secrets = require("../electron/local-secrets.cjs");
const { registerAccountIpc } = require("../electron/ipc/account-ipc.cjs");

const CODE = "ABCD-EFGH";
const POLL = "poll_secret_0123456789abcdef0123456789";
const TOKEN = "tok_wheel_browser_session_0123456789";
const USER = { id: "u_1", email: "someone@example.com", handle: "someone" };
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

function fakeTimers() {
  const list: Array<{ fn: () => unknown; ms: number; done: boolean }> = [];
  return {
    setTimer: (fn: () => unknown, ms: number) => {
      const timer = { fn, ms, done: false };
      list.push(timer);
      return timer;
    },
    clearTimer: (timer: { done: boolean }) => {
      timer.done = true;
    },
    pending: () => list.filter((t) => !t.done),
    /** Fires the one waiting timer and waits for the poll it starts. */
    async fire() {
      const waiting = list.filter((t) => !t.done);
      assert.equal(waiting.length, 1, "Exactement un sondage en attente");
      waiting[0].done = true;
      await waiting[0].fn();
    },
  };
}

function harness(options: { start?: () => unknown; open?: () => unknown } = {}) {
  const timers = fakeTimers();
  const log = {
    requests: [] as Array<{ route: string; body: any }>,
    opened: [] as string[],
    sessions: [] as any[],
    revoked: [] as string[],
  };
  const polls: Array<() => unknown> = [];
  let clock = 1_000_000;
  const flow = createBrowserSignIn({
    request: async (_method: string, route: string, body: any) => {
      log.requests.push({ route, body });
      if (route === "/v1/auth/device-code") {
        return options.start ? options.start() : { code: CODE, pollToken: POLL, expiresAt: clock + CODE_TTL_MS, interval: 2 };
      }
      const next = polls.shift();
      return next ? next() : { pending: true };
    },
    openExternal: async (url: string) => {
      log.opened.push(url);
      if (options.open) await options.open();
    },
    deviceName: () => "Kaolu Ring (test)",
    onSession: (res: any) => {
      log.sessions.push(res);
    },
    revoke: async (token: string) => {
      log.revoked.push(token);
    },
    onChange: () => {},
    now: () => clock,
    ...timers,
  });
  return { flow, timers, log, polls, advance: (ms: number) => (clock += ms) };
}

async function checkFlow() {
  assert.equal(approvalUrl(CODE, "en"), "https://id.example.com/approve");
  assert.equal(approvalUrl(CODE, "fr"), "https://id.example.com/approve?lang=fr");
  assert.equal(approvalUrl(CODE, "de"), approvalUrl(CODE, "en"), "La page n'existe qu'en anglais et en français");

  // Success: ask with the app's name, open the browser, wait, receive once.
  {
    const h = harness();
    assert.deepEqual(await h.flow.start("en"), { ok: true });
    assert.deepEqual(h.log.requests[0], { route: "/v1/auth/device-code", body: { device: "Kaolu Ring (test)", app: "kaona-wheel" } });
    assert.deepEqual(h.log.opened, [approvalUrl(CODE, "en")]);
    assert.ok(!h.log.opened[0].includes(POLL), "Le jeton de sondage n'est jamais dans l'URL");
    const state = h.flow.getState();
    assert.deepEqual(state.browserSignIn, { code: CODE, page: "id.example.com/approve", browserOpened: true });
    assert.ok(!JSON.stringify(state).includes(POLL), "Le jeton de sondage ne part pas vers la fenêtre");
    await h.timers.fire();
    assert.deepEqual(h.log.requests[1], { route: "/v1/auth/device-code/poll", body: { pollToken: POLL } });
    h.polls.push(() => ({ token: TOKEN, user: USER, expiresAt: 2_000_000 }));
    await h.timers.fire();
    assert.equal(h.log.sessions.length, 1);
    assert.equal(h.log.sessions[0].token, TOKEN);
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: null });
    assert.equal(h.timers.pending().length, 0, "Plus de sondage après la connexion");
    assert.deepEqual(h.log.revoked, []);
  }

  // Cancel: no more polling, nothing opened on the account.
  {
    const h = harness();
    await h.flow.start("en");
    h.flow.cancel();
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: null });
    assert.equal(h.timers.pending().length, 0);
    assert.deepEqual(h.log.sessions, []);
  }

  // Cancel while a poll is in flight: the session it brings back is closed, not used.
  {
    const h = harness();
    await h.flow.start("en");
    let release: (v: unknown) => void = () => {};
    h.polls.push(() => new Promise((r) => (release = r)));
    const inFlight = h.timers.fire();
    h.flow.cancel();
    release({ token: TOKEN, user: USER });
    await inFlight;
    assert.deepEqual(h.log.sessions, [], "Aucune connexion après une annulation");
    assert.deepEqual(h.log.revoked, [TOKEN], "La session orpheline est révoquée");
    assert.equal(h.timers.pending().length, 0);
  }

  // A second start replaces the first: only one waits.
  {
    const h = harness();
    await h.flow.start("en");
    await h.flow.start("fr");
    assert.equal(h.timers.pending().length, 1);
    assert.equal(h.log.opened[1], approvalUrl(CODE, "fr"));
  }

  // Cancel while the code is being asked for: no browser opens afterwards.
  {
    let release: (v: unknown) => void = () => {};
    const h = harness({ start: () => new Promise((r) => (release = r)) });
    const starting = h.flow.start("en");
    h.flow.cancel();
    release({ code: CODE, pollToken: POLL, interval: 2 });
    assert.deepEqual(await starting, { ok: false });
    assert.deepEqual(h.log.opened, []);
    assert.equal(h.timers.pending().length, 0);
  }

  // A timeout, a 429 or a 502 do not end a five-minute wait; 404 and 410 do.
  for (const final of [404, 410]) {
    const h = harness();
    await h.flow.start("en");
    for (const failure of [new Error("timeout"), httpError(429), httpError(502)]) {
      h.polls.push(() => {
        throw failure;
      });
      await h.timers.fire();
      assert.ok(h.flow.getState().browserSignIn, "On attend toujours");
      if ((failure as any).status === 429) assert.equal(h.timers.pending()[0].ms, 10_000, "Après un 429, on ralentit");
    }
    h.polls.push(() => {
      throw httpError(final);
    });
    await h.timers.fire();
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: "expired" });
    assert.equal(h.timers.pending().length, 0);
    h.flow.cancel();
    assert.equal(h.flow.getState().browserSignInError, null, "Annuler efface aussi l'erreur");
  }

  // Past five minutes: no request at all.
  {
    const h = harness();
    await h.flow.start("en");
    h.advance(CODE_TTL_MS);
    await h.timers.fire();
    assert.equal(h.log.requests.length, 1);
    assert.equal(h.flow.getState().browserSignInError, "expired");
  }

  // An incomplete answer is a failure, and any session in it is closed.
  {
    const h = harness();
    await h.flow.start("en");
    h.polls.push(() => ({ token: TOKEN }));
    await h.timers.fire();
    assert.equal(h.flow.getState().browserSignInError, "failed");
    assert.deepEqual(h.log.revoked, [TOKEN]);
    assert.deepEqual(h.log.sessions, []);
  }

  // No default browser: the code and the page stay on screen, and can be reopened.
  {
    let broken = true;
    const h = harness({
      open: () => {
        if (broken) throw new Error("no browser");
      },
    });
    await h.flow.start("en");
    assert.equal(h.flow.getState().browserSignIn.browserOpened, false);
    assert.equal(h.flow.getState().browserSignIn.code, CODE);
    assert.equal(h.timers.pending().length, 1, "On sonde quand même : le code peut être saisi à la main");
    broken = false;
    assert.deepEqual(await h.flow.reopen(), { ok: true });
    assert.equal(h.flow.getState().browserSignIn.browserOpened, true);
  }

  // The server cannot start the flow, or answers something that must not reach the browser.
  for (const [start, reason] of [
    [() => { throw new Error("offline"); }, "unavailable"],
    [() => { throw httpError(429); }, "rate_limited"],
    [() => ({ code: "ABCD&calc.exe", pollToken: POLL }), "unavailable"],
    [() => ({ code: CODE }), "unavailable"],
    [() => null, "unavailable"],
  ] as const) {
    const h = harness({ start });
    assert.deepEqual(await h.flow.start("en"), { ok: false, error: reason });
    assert.equal(h.flow.getState().browserSignInError, reason);
    assert.deepEqual(h.log.opened, [], "Rien n'est ouvert");
    assert.equal(h.timers.pending().length, 0);
  }
}

/** The whole path through kaona-sync: stored token, restart, sign-out. */
async function checkStoredSession() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sso-"));
  const userData = path.join(tmp, "Kaolu Ring");
  const sessionFile = path.join(userData, "kaona-session.json");
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").toString("base64").split("").reverse().join(""), "utf8"),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").split("").reverse().join(""), "base64").toString("utf8"),
  };
  const calls: Array<{ method: string; route: string; auth: string; body: any }> = [];
  let expiresAt: number = Date.now() + 90 * 86400000; // milliseconds, as kaona-api sends it
  let serverEnd: unknown; // the end /v1/auth/me gives: it moves each time the session is used
  let logoutDown = false;
  const timers = fakeTimers();
  const opened: string[] = [];
  const intervals: ReturnType<typeof setInterval>[] = [];
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  // @ts-expect-error test double: fake Kaolu Account API
  globalThis.fetch = async (url: string, init: any) => {
    const route = new URL(url).pathname;
    calls.push({ method: init.method, route, auth: init.headers.Authorization || "", body: init.body ? JSON.parse(init.body) : undefined });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (route === "/v1/auth/device-code") return json({ code: CODE, pollToken: POLL, interval: 2 });
    if (route === "/v1/auth/device-code/poll") return json({ token: TOKEN, user: USER, expiresAt });
    if (route === "/v1/auth/magic-link/verify") return json({ token: `${TOKEN}_mail`, user: USER, expiresAt });
    if (route === "/v1/auth/logout") return logoutDown ? json({ error: "down" }, 502) : json({ ok: true });
    if (route === "/v1/auth/me") return json({ user: USER, session: { expiresAt: serverEnd } });
    return json({ values: {} });
  };
  // @ts-expect-error test double
  globalThis.setInterval = (...args: Parameters<typeof setInterval>) => {
    const id = realSetInterval(...args);
    intervals.push(id);
    return id;
  };
  const create = () =>
    createKaonaCloudSync({
      app: { getPath: () => userData },
      getConfig: () => ({ settings: {}, profiles: [], macros: [], snippets: [] }),
      applyMergedConfig: () => {},
      onStateChanged: () => {},
      safeStorage: fakeSafe,
      openExternal: async (url: string) => void opened.push(url),
      signInTimers: { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
    });
  const logouts = () => calls.filter((c) => c.route === "/v1/auth/logout").map((c) => c.auth);
  const signInByBrowser = async (cloud: any) => {
    await cloud.startBrowserSignIn("fr");
    await timers.fire();
    await secrets.flushPendingWrites();
  };

  try {
    const cloud = create();
    await signInByBrowser(cloud);
    assert.deepEqual(opened, [approvalUrl(CODE, "fr")]);
    assert.equal(calls[0].auth, "", "La demande de code part sans session");
    assert.equal(cloud.getState().signedIn, true);
    assert.equal(cloud.getState().browserSignIn, null);
    assert.ok(!JSON.stringify(cloud.getState()).includes(TOKEN), "Le jeton ne part jamais vers la fenêtre");
    const onDisk = fs.readFileSync(sessionFile, "utf8");
    assert.ok(!onDisk.includes(TOKEN) && !onDisk.includes(POLL), "Jeton chiffré sur le disque, jeton de sondage jamais écrit");
    for (const file of fs.readdirSync(userData)) {
      assert.ok(!fs.readFileSync(path.join(userData, file), "utf8").includes(TOKEN), `${file} sans jeton en clair`);
    }

    // Restart: the session is still there (expiresAt is a number).
    const restarted = create();
    await restarted.init();
    assert.equal(restarted.getState().signedIn, true, "La session survit au redémarrage");

    // Clicked before the session file was read back: the attempt stops, nothing polls unseen.
    const early = create();
    await early.startBrowserSignIn("en");
    assert.ok(early.getState().browserSignIn);
    await early.init();
    assert.equal(early.getState().signedIn, true);
    assert.equal(early.getState().browserSignIn, null, "Session relue : l'essai par le navigateur s'arrête");
    assert.equal(timers.pending().length, 0, "Plus de sondage caché");

    // Sign-out: closed on the server with its own token, then gone from the disk.
    const out = await restarted.signOut();
    await secrets.flushPendingWrites();
    assert.equal(out.revoked, true);
    assert.equal(restarted.getState().signedIn, false);
    assert.deepEqual(logouts(), [`Bearer ${TOKEN}`]);
    assert.ok(!fs.existsSync(sessionFile), "Fichier de session supprimé");

    // Server unreachable: signed out here all the same, and said so.
    const offline = create();
    await signInByBrowser(offline);
    logoutDown = true;
    assert.equal((await offline.signOut()).revoked, false);
    await secrets.flushPendingWrites();
    assert.ok(!fs.existsSync(sessionFile));
    logoutDown = false;

    // A session saved by 2.6.1 or older (signed out on screen since its restart)
    // comes back, but sends nothing until the user agrees again.
    await secrets.writeSealedJsonFile(sessionFile, { token: TOKEN, user: USER, expiresAt }, fakeSafe);
    fs.writeFileSync(path.join(userData, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString() }));
    const before = calls.length;
    const old = create();
    await old.init();
    assert.equal(old.getState().signedIn, true);
    assert.equal(old.getState().needsConsent, true, "Nouvel accord demandé");
    assert.equal((await old.syncNow("periodic")).ok, true);
    await secrets.flushPendingWrites();
    const again = create();
    await again.init();
    assert.equal(again.getState().needsConsent, true, "Toujours demandé tant qu'il n'est pas donné");
    assert.equal(calls.length, before, "Rien n'est envoyé ni lu sans accord");
    await again.grantConsent();
    const agreed = create();
    await agreed.init();
    assert.equal(agreed.getState().needsConsent, false, "L'accord donné est conservé");
    await agreed.signOut();
    await secrets.flushPendingWrites();

    // An expired session is not taken back.
    expiresAt = Date.now() - 1000;
    await signInByBrowser(create());
    const expired = create();
    await expired.init();
    assert.equal(expired.getState().signedIn, false, "Session expirée ignorée");
    fs.rmSync(sessionFile, { force: true });
    expiresAt = Date.now() + 86400000;

    // The file follows the end the server gives: a session in use outlives the date of its sign-in.
    const soon = Date.now() + 60000;
    await secrets.writeSealedJsonFile(sessionFile, { format: 2, token: TOKEN, user: USER, expiresAt: soon }, fakeSafe);
    const storedEnd = async () => {
      await secrets.flushPendingWrites();
      return (await secrets.readSealedJsonFile(sessionFile, fakeSafe)).value.expiresAt;
    };
    const readRole = async (end: unknown) => {
      serverEnd = end;
      const used = create();
      await used.init();
      await used.refreshRole();
      return storedEnd();
    };
    assert.equal(await readRole(undefined), soon, "Serveur sans date : la date gardée reste");
    assert.equal(await readRole("bientôt"), soon, "Date illisible : la date gardée reste");
    const later = Date.now() + 90 * 86400000;
    assert.equal(await readRole(later), later, "La date du serveur remplace celle de la connexion");
    fs.rmSync(sessionFile, { force: true });

    // Signing out, or signing in by e-mail, drops a browser attempt under way.
    const waiting = create();
    await waiting.startBrowserSignIn("en");
    assert.ok(waiting.getState().browserSignIn);
    await waiting.signOut();
    assert.equal(waiting.getState().browserSignIn, null);
    assert.equal(timers.pending().length, 0);
    await waiting.startBrowserSignIn("en");
    assert.equal((await waiting.verifyMagicCode("someone@example.com", "123456")).ok, true);
    assert.equal(waiting.getState().browserSignIn, null);
    assert.equal(timers.pending().length, 0);
    const codesAsked = calls.filter((c) => c.route === "/v1/auth/device-code").length;
    await waiting.startBrowserSignIn("en");
    assert.equal(calls.filter((c) => c.route === "/v1/auth/device-code").length, codesAsked, "Déjà connecté : aucun nouveau code");
    await waiting.signOut();
    await secrets.flushPendingWrites();
    assert.ok(
      calls.filter((c) => c.route.startsWith("/v1/auth/device-code")).every((c) => c.auth === ""),
      "Demande et sondage du code toujours sans jeton de session"
    );
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    for (const id of intervals) clearInterval(id);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Two accounts on one computer: nothing goes to the second without its own answer. */
async function checkAccountSwitch() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-switch-"));
  const userData = path.join(tmp, "Kaolu Ring");
  const metaFile = path.join(userData, "kaona-sync-meta.json");
  const readMeta = () => JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").toString("base64").split("").reverse().join(""), "utf8"),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").split("").reverse().join(""), "base64").toString("utf8"),
  };
  const account = (name: string) => ({ token: `tok_example_${name}_0123456789`, user: { id: `u_${name}`, email: `${name}@example.com` } });
  const alice = account("alice");
  const bob = account("bob");
  let next = alice;
  let refused = "";
  let onRead: (() => unknown) | null = null;
  const settings: Array<{ method: string; auth: string }> = [];
  const intervals: ReturnType<typeof setInterval>[] = [];
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  // @ts-expect-error test double: fake Kaolu Account API
  globalThis.fetch = async (url: string, init: any) => {
    const route = new URL(url).pathname;
    const auth = init.headers.Authorization || "";
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (route === "/v1/auth/magic-link/verify") return json(next);
    if (route === "/v1/me/settings") {
      settings.push({ method: init.method, auth });
      if (refused && auth === `Bearer ${refused}`) return json({ error: "unauthorized" }, 401);
      if (init.method === "GET" && onRead) {
        const run = onRead;
        onRead = null;
        await run();
      }
    }
    return json({ values: {} });
  };
  // @ts-expect-error test double
  globalThis.setInterval = (...args: Parameters<typeof setInterval>) => {
    const id = realSetInterval(...args);
    intervals.push(id);
    return id;
  };
  const create = () =>
    createKaonaCloudSync({
      app: { getPath: () => userData },
      getConfig: () => ({ settings: {}, profiles: [], macros: [], snippets: [{ id: "s1", label: "Note", text: "texte de la première personne" }] }),
      applyMergedConfig: () => {},
      onStateChanged: () => {},
      safeStorage: fakeSafe,
      startupSettleMs: 0,
    });
  const sentBy = (who: { token: string }) => settings.filter((c) => c.auth === `Bearer ${who.token}`);
  const signIn = async (cloud: any, who: typeof alice) => {
    next = who;
    assert.equal((await cloud.verifyMagicCode(who.user.email, "123456")).ok, true);
    await secrets.flushPendingWrites();
  };

  try {
    const cloud = create();
    await signIn(cloud, alice);
    assert.equal(cloud.getState().needsConsent, true, "Une nouvelle session demande l'accord");
    await cloud.syncNow("manual");
    assert.equal(cloud.getState().needsConsent, true, "« Synchroniser » ne vaut pas un accord");
    assert.deepEqual(settings, [], "Rien n'est lu ni envoyé sans réponse");
    await cloud.grantConsent();
    assert.ok(sentBy(alice).some((c) => c.method === "PUT"), "Après un oui, la synchro part");
    assert.equal(readMeta().lastAccountId, "u_alice");

    // Signed out, then someone else, in the same run and after a restart.
    await cloud.signOut();
    await secrets.flushPendingWrites();
    await signIn(cloud, bob);
    assert.equal(cloud.getState().user.email, "bob@example.com", "La question peut nommer le compte");
    for (const reason of ["auto", "startup", "periodic", "manual", "signin"]) await cloud.syncNow(reason);
    const restarted = create();
    await restarted.init();
    assert.equal(restarted.getState().needsConsent, true);
    assert.deepEqual(sentBy(bob), [], "Rien sur le second compte sans sa réponse");
    await restarted.grantConsent();
    assert.ok(sentBy(bob).some((c) => c.method === "PUT"));

    // Another account signed in over an open, agreed session.
    await signIn(restarted, alice);
    assert.equal(restarted.getState().needsConsent, true, "L'accord ne passe pas d'un compte à l'autre");
    await restarted.grantConsent();

    // The server refuses the session: the agreement goes with it.
    refused = alice.token;
    await restarted.syncNow("manual");
    assert.equal(restarted.getState().signedIn, false);
    await secrets.flushPendingWrites();
    assert.equal(readMeta().consentAt, null, "Session refusée : accord effacé");
    refused = "";

    // An agreement saved without its account is asked again.
    await secrets.writeSealedJsonFile(path.join(userData, "kaona-session.json"), { format: 2, ...bob }, fakeSafe);
    fs.writeFileSync(metaFile, JSON.stringify({ consentAt: new Date().toISOString() }));
    const unnamed = create();
    await unnamed.init();
    assert.equal(unnamed.getState().needsConsent, true);

    // "Don't sync": still signed in, nothing read nor sent, and the answer is kept.
    settings.length = 0;
    assert.equal((await unnamed.declineConsent()).ok, true);
    assert.equal(unnamed.getState().signedIn, true, "Un refus ne déconnecte pas");
    assert.equal(unnamed.getState().needsConsent, false, "La question ne revient pas");
    for (const reason of ["auto", "startup", "periodic", "manual", "signin"]) await unnamed.syncNow(reason);
    await secrets.flushPendingWrites();
    const kept = create();
    await kept.init();
    await kept.syncNow("periodic");
    assert.equal(kept.getState().signedIn, true);
    assert.equal(kept.getState().needsConsent, false, "Le refus survit au redémarrage");
    assert.deepEqual(settings, [], "Rien n'est lu ni envoyé après un refus");

    // The refusal is for that account only, and a yes replaces it.
    await signIn(kept, alice);
    assert.equal(kept.getState().needsConsent, true, "Un autre compte a sa propre question");
    assert.deepEqual(settings, []);
    await signIn(kept, bob);
    assert.equal(kept.getState().needsConsent, false);
    await kept.grantConsent();
    assert.ok(sentBy(bob).some((c) => c.method === "PUT"), "Un accord donné ensuite remplace le refus");
    assert.equal(readMeta().declinedAccountId, null);

    // Signing out forgets the refusal: the next sign-in is asked.
    await kept.declineConsent();
    assert.equal(readMeta().consentAt, null, "Un refus retire l'accord");
    await kept.signOut();
    assert.equal((await kept.declineConsent()).ok, false, "Sans session, rien à refuser");
    await secrets.flushPendingWrites();
    await signIn(kept, bob);
    assert.equal(kept.getState().needsConsent, true, "Nouvelle connexion : question posée");

    // A sync under way stops when the account changes: nothing is put under the new one.
    const changing = create();
    await changing.init();
    settings.length = 0;
    onRead = async () => {
      await changing.signOut();
      await signIn(changing, alice);
    };
    assert.equal((await changing.grantConsent()).ok, false);
    assert.deepEqual(settings.filter((c) => c.method === "PUT"), [], "Aucun envoi après le changement de compte");
    await changing.signOut();
    await secrets.flushPendingWrites();
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    for (const id of intervals) clearInterval(id);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** No system keystore: the session token never stays readable on the disk. */
async function checkNoKeystore() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-nokeys-"));
  const userData = path.join(tmp, "Kaolu Ring");
  const sessionFile = path.join(userData, "kaona-session.json");
  fs.mkdirSync(userData, { recursive: true });
  const token = "tok_example_without_keystore_0123456789";
  const none = { isEncryptionAvailable: () => false };
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  const intervals: ReturnType<typeof setInterval>[] = [];
  // @ts-expect-error test double: fake Kaolu Account API
  globalThis.fetch = async () => new Response(JSON.stringify({ token, user: USER, values: {} }), { status: 200 });
  // @ts-expect-error test double
  globalThis.setInterval = (...args: Parameters<typeof setInterval>) => {
    const id = realSetInterval(...args);
    intervals.push(id);
    return id;
  };
  const create = () =>
    createKaonaCloudSync({
      app: { getPath: () => userData },
      getConfig: () => ({ settings: {}, profiles: [], macros: [], snippets: [] }),
      applyMergedConfig: () => {},
      onStateChanged: () => {},
      safeStorage: none,
      startupSettleMs: 0,
    });
  const readable = () =>
    fs.readdirSync(userData).filter((file) => fs.readFileSync(path.join(userData, file), "utf8").includes(token));

  try {
    const cloud = create();
    await cloud.verifyMagicCode(USER.email, "123456");
    await secrets.flushPendingWrites();
    assert.equal(cloud.getState().signedIn, true, "La session vit en mémoire");
    assert.ok(!fs.existsSync(sessionFile), "Sans coffre, aucun fichier de session");
    await cloud.grantConsent();
    await secrets.flushPendingWrites();
    assert.deepEqual(readable(), [], "Aucun jeton lisible sur le disque");

    for (const left of [JSON.stringify({ format: 2, token, user: USER }), `{"token":"${token}"`]) {
      fs.writeFileSync(sessionFile, left);
      const next = create();
      await next.init();
      assert.equal(next.getState().signedIn, false, "Un fichier en clair n'est pas repris sans coffre");
      assert.ok(!fs.existsSync(sessionFile), "Il est retiré");
    }

    // A sealed file is kept for the day the keystore answers again.
    const sealed = JSON.stringify({ "kaona-sealed-v1": "c2VhbGVk" });
    fs.writeFileSync(sessionFile, sealed);
    await create().init();
    assert.equal(fs.readFileSync(sessionFile, "utf8"), sealed);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    for (const id of intervals) clearInterval(id);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkIpcAndTexts(root: string) {
  const handlers: Record<string, any> = {};
  const locales: string[] = [];
  registerAccountIpc(
    { handle: (name: string, fn: any) => (handlers[name] = fn) },
    { getSync: () => ({ startBrowserSignIn: (locale: string) => (locales.push(locale), { ok: true }) }) }
  );
  for (const sent of ["fr", "de", "https://evil.example", undefined]) handlers["kaonaAccount:startBrowserSignIn"]({}, sent);
  assert.deepEqual(locales, ["fr", "en", "en", "en"], "La fenêtre ne choisit que la langue de la page");
  assert.ok(handlers["kaonaAccount:cancelBrowserSignIn"] && handlers["kaonaAccount:reopenBrowserSignIn"]);
  assert.ok(!handlers["kaonaAccount:pollDevicePairing"], "Le sondage ne dépend plus de la fenêtre");

  const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
  assert.ok(mainSrc.includes("openExternal: (url) => shell.openExternal(url),"), "Navigateur par défaut branché");
  const syncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");
  assert.ok(
    syncSrc.includes("request: (method, route, body) => apiRequest(method, route, body, ANONYMOUS),") &&
      syncSrc.includes("tokenOverride === ANONYMOUS ? null"),
    "Code d'appareil : jamais d'en-tête Authorization, même avec une session en mémoire"
  );
  const dashboard = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
  const accountSrc = fs.readFileSync(path.join(root, "src", "components", "KaonaAccount.tsx"), "utf8");
  assert.ok(!dashboard.includes('settingsCategory === "kaona_cloud"'), "Le compte est un réglage de « Général », pas une rubrique");
  assert.ok(dashboard.includes("<KaonaAccountSetting") && dashboard.includes("<KaonaAccountQuestions"), "Réglage et questions affichés");
  for (const channel of ["declineConsent", "answerFirstSync", "signOut"]) assert.ok(handlers[`kaonaAccount:${channel}`], channel);
  assert.equal(accountSrc.split("wheelBridge.signOutKaonaAccount()").length, 2, "Un seul bouton déconnecte, « ne pas synchroniser » n'en est pas un");
  for (const used of ["startKaonaBrowserSignIn(locale)", "declineKaonaSyncConsent()", "grantKaonaSyncConsent()", 'answerKaonaFirstSync("account")', 'answerKaonaFirstSync("device")'])
    assert.ok(accountSrc.includes(`wheelBridge.${used}`), used);
  assert.ok(
    dashboard.includes('if (kaonaAccount.signedIn && browserWaitRef.current) showToast(ta(locale, "signedInToast"));'),
    "Approuvé dans le navigateur : la fenêtre le confirme"
  );

  for (const file of ["src/web/webDemo.ts", "src/bridge/wheelBridge.ts"])
    assert.match(fs.readFileSync(path.join(root, file), "utf8"), /getKaonaAccountState: async \(\) => \(\{[^}]*cloudDisabled: true/, `Démo web sans compte (${file})`);

  const keys = Object.keys(ACCOUNT_TEXTS.en) as AccountTextKey[];
  for (const locale of SUPPORTED_LOCALES) {
    const dict = ACCOUNT_TEXTS[locale];
    assert.deepEqual(Object.keys(dict).sort(), [...keys].sort(), `Textes Kaolu Account complets (${locale})`);
    for (const key of keys) assert.ok(dict[key].trim(), `${locale}.${key} vide`);
    assert.ok(
      dict.browserManual.includes("{page}") && dict.withheld.includes("{n}") && dict.firstDate.includes("{date}"),
      `Variables conservées (${locale})`
    );
    // The title is the name of the service: "Kaolu Account" everywhere, "Compte Kaolu" in French.
    if (locale !== "en") for (const key of keys.filter((k) => k !== "title")) assert.notEqual(dict[key], ACCOUNT_TEXTS.en[key], `Traduit (${locale}.${key})`);
  }
  for (const locale of SUPPORTED_LOCALES) assert.equal(ACCOUNT_TEXTS[locale].title, locale === "fr" ? "Compte Kaolu" : "Kaolu Account");
  assert.ok(ta("ja", "browserManual", { page: "example.test/p" }).includes("example.test/p"));
  assert.equal(ta("xx" as any, "cancel"), "Cancel", "Repli sur l'anglais");
}

export async function checkBrowserSignIn(root: string): Promise<void> {
  await checkFlow();
  await checkStoredSession();
  await checkAccountSwitch();
  await checkNoKeystore();
  checkIpcAndTexts(root);
}
