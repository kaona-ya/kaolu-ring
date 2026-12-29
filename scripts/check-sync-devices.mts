// Several computers on one Kaolu Account (electron/kaona-sync.cjs, electron/sync-ledger.cjs), against a
// fake account kept in memory with the server's rule: one date per setting, the newest wins.
import "./test-services-env.mts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { createKaonaCloudSync, profileCloudKey } = require("../electron/kaona-sync.cjs");
const { DEFAULT_CONFIG } = require("../electron/default-config.cjs");
const { mergeLists, printsOfItems, dateAfter } = require("../electron/sync-ledger.cjs");
const secrets = require("../electron/local-secrets.cjs");

type Config = any;
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const snippet = (id: string, body = `text of ${id}`) => ({ id, title: id, body });
const idsOf = (config: Config) => config.snippets.map((s: any) => s.id);
const pause = () => new Promise((resolve) => setTimeout(resolve, 3));

function checkMergeLists() {
  const print = (list: any[]) => printsOfItems(list, (x: any) => x);
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => snippet(id));
  const ids = (list: any[]) => list.map((x) => x.id).join("");
  assert.equal(ids(mergeLists([a, b, c], [a, b, d], print([a, b]))), "abcd", "Ajouts des deux côtés");
  assert.equal(ids(mergeLists([a, b, c], [a], print([a, b]))), "ac", "Supprimé d'un côté, ajouté de l'autre");
  assert.equal(ids(mergeLists([a], [a, b], print([a, b]))), "a", "Supprimé du côté le plus récent");
  const edited = snippet("a", "edited");
  assert.equal(mergeLists([a, c], [edited], print([a]))[0].body, "edited", "Modifié du côté le plus ancien");
  assert.equal(mergeLists([edited], [snippet("a", "older edit")], print([a]))[0].body, "edited", "Modifié des deux côtés : le plus récent");
  assert.equal(ids(mergeLists([b], [edited, b], print([a, b]))), "ba", "Supprimé d'un côté, modifié de l'autre : gardé");
  assert.equal(ids(mergeLists([a, b], [b], print([a, b]), { keepDeleted: true })), "ab");
  assert.deepEqual(mergeLists(undefined, null, {}), []);
  assert.equal(dateAfter(100, 500), 501, "Horloge en retard : la date suit quand même");
  assert.equal(dateAfter(900, undefined), 900);
}

export async function checkSyncDevices(): Promise<void> {
  checkMergeLists();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-devices-"));
  const accounts: Record<string, Record<string, { v: any; at: number }>> = {};
  const puts: Array<{ account: string; keys: string[] }> = [];
  let refusePut = false;
  const serverNow = Date.now; // the account has its own clock
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  // @ts-expect-error test double: fake Kaolu Account API
  globalThis.fetch = async (url: string, init: any) => {
    const route = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : {};
    if (route === "/v1/auth/magic-link/verify") {
      const id = body.email.split("@")[0];
      return json({ token: `token_of_${id}_0123456789`, user: { id, email: body.email }, expiresAt: Date.now() + 9e9 });
    }
    if (route !== "/v1/me/settings") return json({});
    const id = /token_of_(\w+)_\d+/.exec(init.headers.Authorization)![1];
    const values = (accounts[id] ||= {});
    if (init.method === "PUT") {
      if (refusePut) return json({ error: "down" }, 503);
      puts.push({ account: id, keys: Object.keys(body.values) });
      for (const [key, entry] of Object.entries<any>(body.values)) {
        const at = Math.min(entry.at, serverNow() + 60_000);
        if (!values[key] || at > values[key].at) values[key] = { v: entry.v, at };
      }
    }
    return json({ values: copy(values) });
  };
  // @ts-expect-error test double
  globalThis.setInterval = () => 0;
  const vault = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").reverse()),
    decryptString: (b: Buffer) => Buffer.from(b).reverse().toString("utf8"),
  };

  /** One computer: its settings, its folder, and the app started on them. */
  async function computer(name: string, config: Config = copy(DEFAULT_CONFIG), version = "3.0.0") {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { recursive: true });
    const pc: any = { config, dir, merges: [] };
    pc.start = async (appVersion = version) => {
      pc.sync = createKaonaCloudSync({
        app: { getPath: () => dir, getVersion: () => appVersion },
        getConfig: () => pc.config,
        applyMergedConfig: (next: Config, opts: any) => {
          pc.config = copy(next);
          pc.merges.push(opts);
        },
        onStateChanged: () => {},
        safeStorage: vault,
        startupSettleMs: 0,
      });
      await pc.sync.init();
      await pause();
    };
    pc.edit = async (change: (c: Config) => void) => {
      const next = copy(pc.config);
      change(next);
      pc.config = next;
      pc.sync.markLocalConfigChanged(next);
      await pause();
    };
    pc.signIn = async (who = "alice") => {
      assert.equal((await pc.sync.verifyMagicCode(`${who}@example.com`, "123456")).ok, true);
      const res = await pc.sync.grantConsent();
      await pause();
      return res;
    };
    pc.syncs = async () => {
      const res = await pc.sync.syncNow("manual");
      assert.equal(res.ok, true, res.error);
      await pause();
      return res;
    };
    pc.meta = () => JSON.parse(fs.readFileSync(path.join(dir, "kaona-sync-meta.json"), "utf8"));
    pc.wheel = () => pc.config.profiles.find((p: any) => p.id === "global").ring1[0].label;
    await pc.start();
    return pc;
  }
  const ownWheel = (c: Config) => {
    c.profiles.find((p: any) => p.id === "global").ring1[0].label = "My slice";
    c.snippets = [snippet("mine")];
    c.macros = [];
    c.settings.theme = "midnight";
  };

  try {
    // 1. A computer just installed (guide done, one option changed) joins an account that has settings.
    const desk = await computer("desk");
    await desk.edit(ownWheel);
    assert.equal((await desk.signIn()).ok, true);
    assert.equal(desk.sync.getState().firstSyncQuestion, null, "Compte vide : rien à demander");
    const laptop = await computer("laptop");
    await laptop.edit((c) => {
      c.settings.onboardingCompleted = true;
      c.settings.soundVolume = 0.2;
    });
    assert.deepEqual(Object.keys(laptop.meta().timestamps), ["wheel.prefs"], "Une option changée ne date qu'elle");
    await laptop.signIn();
    assert.equal(laptop.sync.getState().firstSyncQuestion, null, "Rien de personnel ici : le compte est repris sans question");
    await desk.syncs();
    for (const pc of [desk, laptop]) {
      assert.equal(pc.wheel(), "My slice");
      assert.deepEqual(idsOf(pc.config), ["mine"]);
      assert.deepEqual(pc.config.macros, []);
      assert.equal(pc.config.settings.theme, "midnight");
    }
    assert.deepEqual(laptop.merges, [{ firstSync: true }], "La première rencontre garde une copie des réglages d'avant");

    // 2. One setting changed on each computer before either has read the other.
    await laptop.edit((c) => c.snippets.push(snippet("from-laptop")));
    await laptop.syncs();
    await desk.edit((c) => (c.settings.soundVolume = 0.9));
    await desk.syncs();
    await laptop.syncs();
    for (const pc of [desk, laptop]) {
      assert.deepEqual(idsOf(pc.config), ["mine", "from-laptop"], "Changer le volume n'efface pas l'ajout de l'autre");
      assert.equal(pc.config.settings.soundVolume, 0.9);
    }

    // The same list changed on both sides: additions, an edit and a deletion are all kept.
    await laptop.edit((c) => (c.snippets = [snippet("mine", "edited on the laptop"), ...c.snippets.slice(1), snippet("laptop-2")]));
    await laptop.syncs();
    await desk.edit((c) => (c.snippets = [c.snippets[0], snippet("desk-2")]));
    await desk.syncs();
    await laptop.syncs();
    for (const pc of [desk, laptop]) {
      assert.deepEqual(idsOf(pc.config).sort(), ["desk-2", "laptop-2", "mine"]);
      assert.equal(pc.config.snippets.find((s: any) => s.id === "mine").body, "edited on the laptop");
    }

    // 3. The same wheel edited on both: the newest wins.
    await laptop.edit((c) => (c.profiles[0].ring1[0].label = "Older"));
    await desk.edit((c) => (c.profiles[0].ring1[0].label = "Newest"));
    await laptop.syncs();
    await desk.syncs();
    await laptop.syncs();
    assert.deepEqual([desk.wheel(), laptop.wheel()], ["Newest", "Newest"]);

    // Nothing changed: nothing is sent again.
    puts.length = 0;
    await desk.syncs();
    await laptop.syncs();
    assert.deepEqual(puts, [], "Rien de changé : aucun envoi");

    // A clock ahead does not make this computer win forever.
    Date.now = () => serverNow() + 3_600_000;
    await laptop.edit((c) => c.snippets.push(snippet("from-the-future")));
    await laptop.syncs();
    Date.now = serverNow;
    puts.length = 0;
    await laptop.syncs();
    assert.deepEqual(puts, [], "Horloge en avance : pas de renvoi à chaque passage");
    await desk.syncs();
    assert.ok(idsOf(desk.config).includes("from-the-future"));

    // 4. Update from a version that dated everything at once: the first start moves no date and sends nothing.
    await secrets.flushPendingWrites();
    const metaFile = path.join(desk.dir, "kaona-sync-meta.json");
    const old = desk.meta();
    const oldMeta = { timestamps: old.timestamps, lastSyncedAt: Date.now(), lastConfigHash: "x", consentAt: old.consentAt, lastAccountId: "alice" };
    fs.writeFileSync(metaFile, JSON.stringify(oldMeta));
    puts.length = 0;
    await desk.start("4.0.0");
    assert.deepEqual(desk.meta().timestamps, oldMeta.timestamps, "Aucune date ne bouge à la mise à jour");
    assert.equal(desk.meta().syncedAccountId, "alice", "Le compte déjà synchronisé est reconnu");
    await desk.syncs();
    assert.equal(desk.sync.getState().firstSyncQuestion, null);
    assert.deepEqual(puts, []);

    // A change made while the app could not note it is found at the next start.
    desk.config = { ...copy(desk.config), snippets: [...desk.config.snippets, snippet("unnoted")] };
    await secrets.flushPendingWrites();
    await desk.start("4.0.0");
    await desk.syncs();
    await laptop.syncs();
    assert.ok(idsOf(laptop.config).includes("unnoted"));

    // 5. Both sides have settings of their own: the user is asked, and nothing moves before the answer.
    const answers: Array<["account" | "device", string]> = [["account", "Newest"], ["device", "Old computer"]];
    for (const [keep, expected] of answers) {
      const other = await computer(`old-${keep}`);
      await other.edit((c) => {
        c.profiles[0].ring1[0].label = "Old computer";
        c.snippets = [snippet(`only-on-${keep}`)];
      });
      const before = copy(accounts.alice);
      const kept = copy(other.config);
      puts.length = 0;
      await other.signIn();
      const question = other.sync.getState().firstSyncQuestion;
      assert.ok(question && question.accountAt > 0, "Deux séries de réglages : la question est posée");
      for (const reason of ["auto", "periodic", "manual"]) await other.sync.syncNow(reason);
      assert.deepEqual([puts, accounts.alice, other.config], [[], before, kept], "Rien ne bouge avant la réponse");
      assert.equal((await other.sync.answerFirstSync("both")).ok, false);
      assert.equal((await other.sync.answerFirstSync(keep)).ok, true);
      assert.equal(other.sync.getState().firstSyncQuestion, null);
      assert.equal((await other.sync.answerFirstSync(keep)).ok, false, "Une réponse, une fois");
      await laptop.syncs();
      for (const pc of [other, laptop]) {
        assert.equal(pc.wheel(), expected);
        assert.ok(idsOf(pc.config).includes(`only-on-${keep}`) && idsOf(pc.config).includes("mine"), "Les extraits des deux côtés restent");
      }
      assert.equal(other.merges[0].firstSync, true);
    }

    // The answer survives a sending that fails; refusing the sync drops the question.
    const third = await computer("third");
    await third.edit((c) => (c.profiles[0].ring1[0].label = "Third"));
    await third.signIn();
    refusePut = true;
    assert.equal((await third.sync.answerFirstSync("device")).ok, false);
    assert.equal(third.sync.getState().lastErrorCode, "failed");
    refusePut = false;
    await third.syncs();
    assert.equal(accounts.alice[profileCloudKey("global")].v.ring1[0].label, "Third");
    const fourth = await computer("fourth");
    await fourth.edit((c) => (c.profiles[0].ring1[0].label = "Fourth"));
    await fourth.signIn();
    assert.ok(fourth.sync.getState().firstSyncQuestion);
    assert.equal(fourth.sync.getState().syncOn, true);
    fourth.sync.declineConsent();
    assert.deepEqual([fourth.sync.getState().firstSyncQuestion, fourth.sync.getState().syncOn], [null, false]);
    assert.equal(fourth.wheel(), "Fourth");

    // 6. Another account on the same computer: its own first meeting, and the first account is left alone.
    const alice = copy(accounts.alice);
    await laptop.sync.signOut();
    await laptop.edit((c) => c.snippets.push(snippet("while-signed-out")));
    accounts.bob = { "wheel.snippets": { v: [snippet("of-bob")], at: Date.now() - 1000 } };
    await laptop.signIn("bob");
    assert.ok(laptop.sync.getState().firstSyncQuestion, "Un autre compte a ses propres réglages : question");
    assert.deepEqual(accounts.bob["wheel.snippets"].v.map((s: any) => s.id), ["of-bob"]);
    assert.deepEqual(accounts.alice, alice, "Le premier compte ne bouge pas");

    // 7. A list too large to be sent is not replaced by the account's.
    const big = await computer("big");
    await big.signIn();
    await big.edit((c) => (c.snippets = Array.from({ length: 12 }, (_, i) => snippet(`big-${i}`, "x".repeat(2000)))));
    await desk.edit((c) => c.snippets.push(snippet("small")));
    await desk.syncs();
    await big.syncs();
    assert.equal(big.config.snippets.length, 12, "Liste trop grande pour partir : gardée ici telle quelle");
    await secrets.flushPendingWrites();
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkSyncDevices();
  console.log("✓ Synchro à plusieurs ordinateurs : dates par réglage, listes fusionnées, première rencontre");
}
