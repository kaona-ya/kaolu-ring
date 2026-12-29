const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const configGuard = require("./config-guard.cjs");

const localSecrets = require("./local-secrets.cjs");
const { createBrowserSignIn } = require("./kaona-browser-signin.cjs");
const { DEFAULT_CONFIG } = require("./default-config.cjs");
const ledger = require("./sync-ledger.cjs");

const { getServices, servicesEnv } = require("./services.cjs");

/**
 * The server comes from the services configuration. In development and tests, KAONA_API_URL may
 * point the app at another one, but only over HTTPS, or plain HTTP on this machine.
 * Any other value, or no configured server at all, disables Cloud Sync.
 */
function resolveApiBase(envValue, configured = getServices().apiBase) {
  if (envValue === undefined || envValue === null || envValue === "") return configured || null;
  try {
    const u = new URL(String(envValue));
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) {
      return u.toString().replace(/\/+$/, "");
    }
  } catch {}
  return null;
}

const DEFAULT_API_BASE = resolveApiBase(servicesEnv().KAONA_API_URL);
// Kaolu Ring only ever uses its own Kaolu Account session (userData/kaona-session.json,
// signed in from Wheel). It never reads the session files or databases of the
// other Kaolu apps, so one app never reuses another app's token.
const FORBIDDEN_KEY_RE = /key|token|secret|password|passwd|session|salt|cookie/i;
const VALID_KEY_RE = /^[a-z][a-zA-Z0-9:_.-]{0,63}$/;
const MAX_ENTRY_BYTES = 15200; // Strictly under kaona-api's 16384-byte per-key limit
const MAX_BATCH_BYTES = 40000; // Strictly under kaona-api's 64KB body limit
// A Kaolu Account answer is a few kilobytes: anything past this is refused, unread.
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Reads a fetch Response as text, refusing more than `maxBytes` (header first, then bytes read). */
async function readResponseTextCapped(res, maxBytes = MAX_RESPONSE_BYTES) {
  const tooLarge = () => {
    const err = new Error("Réponse du compte Kaolu trop volumineuse.");
    err.code = "RESPONSE_TOO_LARGE";
    return err;
  };
  const declared = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      if (res.body && res.body.cancel) await res.body.cancel();
    } catch {}
    throw tooLarge();
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw tooLarge();
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw tooLarge();
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function profileCloudKey(profileId) {
  const hex = crypto.createHash("sha1").update(String(profileId || "global")).digest("hex").slice(0, 16);
  return `wheel.p.${hex}`;
}

function platformInputCloudKey(plat = process.platform) {
  const tag = plat === "darwin" ? "darwin" : plat === "linux" ? "linux" : "win32";
  return `wheel.input.${tag}`;
}

function isSafeSettingKey(k) {
  return typeof k === "string" && VALID_KEY_RE.test(k) && !FORBIDDEN_KEY_RE.test(k);
}

function sanitizeActionForCloud(action) {
  if (!action || typeof action !== "object") return action;
  const copy = { ...action };
  if (typeof copy.appIconDataUrl === "string" && copy.appIconDataUrl.length > 1200) {
    delete copy.appIconDataUrl;
  }
  if (copy.type === "sub_wheel" && Array.isArray(copy.slices)) {
    copy.slices = copy.slices.slice(0, 12).map(sanitizeSliceForCloud);
  }
  return copy;
}

function sanitizeMouseButtonsForCloud(mouseButtons) {
  if (!mouseButtons || typeof mouseButtons !== "object") return undefined;
  const out = {};
  for (const btn of ["Mouse4", "Mouse5", "MiddleClick"]) {
    if (mouseButtons[btn] && typeof mouseButtons[btn] === "object") {
      out[btn] = sanitizeActionForCloud(mouseButtons[btn]);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeSliceForCloud(slice) {
  if (!slice || typeof slice !== "object") return slice;
  const out = {
    ...slice,
    action: sanitizeActionForCloud(slice.action),
  };
  if (typeof out.customIconUrl === "string" && out.customIconUrl.length > 1200) {
    delete out.customIconUrl;
  }
  if (out.pushPast && out.pushPast.mode === "sub_fan" && Array.isArray(out.pushPast.items)) {
    out.pushPast = {
      ...out.pushPast,
      items: out.pushPast.items.map((sub) => {
        const s = { ...sub, action: sanitizeActionForCloud(sub.action) };
        if (typeof s.customIconUrl === "string" && s.customIconUrl.length > 1200) {
          delete s.customIconUrl;
        }
        return s;
      }),
    };
  }
  return out;
}

function sanitizeProfileForCloud(profile) {
  if (!profile || typeof profile !== "object") return null;
  const clean = {
    id: String(profile.id || ""),
    name: String(profile.name || "Profil"),
    icon: String(profile.icon || "Sparkles"),
    isDefault: Boolean(profile.isDefault),
    enabled: profile.enabled !== false,
    matchExes: Array.isArray(profile.matchExes) ? profile.matchExes.slice(0, 24) : [],
    matchTitles: Array.isArray(profile.matchTitles) ? profile.matchTitles.slice(0, 24) : [],
    matchChildExes: Array.isArray(profile.matchChildExes) ? profile.matchChildExes.slice(0, 24) : undefined,
    ring1: Array.isArray(profile.ring1) ? profile.ring1.map(sanitizeSliceForCloud) : [],
    ring2: Array.isArray(profile.ring2) ? profile.ring2.map(sanitizeSliceForCloud) : [],
    stashedRing1: Array.isArray(profile.stashedRing1) ? profile.stashedRing1.map(sanitizeSliceForCloud) : undefined,
    mouseButtons: sanitizeMouseButtonsForCloud(profile.mouseButtons),
  };
  const bytes = Buffer.byteLength(JSON.stringify(clean), "utf8");
  if (bytes <= MAX_ENTRY_BYTES) return clean;

  // Ultra-safe fallback if a profile has large embedded icons/stashedRing1
  const slim = {
    ...clean,
    stashedRing1: undefined,
    ring1: clean.ring1.map((s) => ({ ...s, customIconUrl: undefined })),
    ring2: clean.ring2.map((s) => ({ ...s, customIconUrl: undefined })),
  };
  if (Buffer.byteLength(JSON.stringify(slim), "utf8") <= MAX_ENTRY_BYTES) return slim;
  return null;
}

function mergeCloudProfilePreservingLocalIcons(cloudProfile, localProfile) {
  if (!localProfile) return cloudProfile;
  const localSliceIcons = new Map();
  for (const s of [...(localProfile.ring1 || []), ...(localProfile.ring2 || [])]) {
    if (s && s.id) {
      localSliceIcons.set(s.id, {
        customIconUrl: s.customIconUrl,
        appIconDataUrl: s.action && s.action.appIconDataUrl,
      });
    }
  }
  const restoreSlice = (s) => {
    const saved = s && s.id ? localSliceIcons.get(s.id) : null;
    if (!saved) return s;
    const next = { ...s };
    if (!next.customIconUrl && saved.customIconUrl) next.customIconUrl = saved.customIconUrl;
    if (next.action && !next.action.appIconDataUrl && saved.appIconDataUrl) {
      next.action = { ...next.action, appIconDataUrl: saved.appIconDataUrl };
    }
    return next;
  };
  return {
    ...cloudProfile,
    ring1: Array.isArray(cloudProfile.ring1) ? cloudProfile.ring1.map(restoreSlice) : [],
    ring2: Array.isArray(cloudProfile.ring2) ? cloudProfile.ring2.map(restoreSlice) : [],
  };
}

function extractSyncedPrefs(settings, deletedProfileIds) {
  const s = settings || {};
  return {
    theme: s.theme || "glass",
    wheelSkin: s.wheelSkin || "kaona_glass",
    wheelRingMode: s.wheelRingMode || "paged_single",
    language: s.language || "auto",
    wheelScale: typeof s.wheelScale === "number" ? s.wheelScale : 1.0,
    livingCover: Boolean(s.livingCover),
    soundHaptics: s.soundHaptics !== false,
    soundVolume: typeof s.soundVolume === "number" ? s.soundVolume : 0.4,
    pauseInFullscreen: s.pauseInFullscreen !== false,
    excludedExes: Array.isArray(s.excludedExes) ? s.excludedExes.slice(0, 64) : [],
    openAtCenterOfScreen: Boolean(s.openAtCenterOfScreen),
    osdEnabled: s.osdEnabled !== false,
    appProfilesEnabled: Boolean(s.appProfilesEnabled),
    keepRing2Global: s.keepRing2Global !== false,
    defaultColorFormat: s.defaultColorFormat || "HEX",
    albumCoverHubBg: s.albumCoverHubBg !== false,
    dropToWheelEnabled: s.dropToWheelEnabled !== false,
    magicSelectionRingAuto: s.magicSelectionRingAuto !== false,
    kaonaCloudAutoSync: s.kaonaCloudAutoSync !== false,
    onboardingCompleted: Boolean(s.onboardingCompleted),
    clipboardPrivacyGuard: s.clipboardPrivacyGuard !== false,
    deletedProfileIds: Array.isArray(deletedProfileIds) ? deletedProfileIds.slice(0, 64) : [],
  };
}

function extractSyncedPlatformInput(settings) {
  const s = settings || {};
  return {
    trigger: s.trigger
      ? {
          enabled: typeof s.trigger.enabled === "boolean" ? s.trigger.enabled : true,
          kind: s.trigger.kind === "mouse" ? "mouse" : "key",
          mouseButton: ["Mouse4", "Mouse5", "MiddleClick"].includes(s.trigger.mouseButton)
            ? s.trigger.mouseButton
            : "Mouse5",
          vk: typeof s.trigger.vk === "number" ? s.trigger.vk : 32,
          key: String(s.trigger.key || s.trigger.charName || "Space").slice(0, 32),
          charName: String(s.trigger.key || s.trigger.charName || "Space").slice(0, 32),
          ctrl: Boolean(s.trigger.ctrl),
          alt: Boolean(s.trigger.alt),
          shift: Boolean(s.trigger.shift),
          win: Boolean(s.trigger.win),
          label: String(s.trigger.label || "").slice(0, 80),
        }
      : undefined,
    secondaryTrigger: s.secondaryTrigger
      ? {
          enabled: Boolean(s.secondaryTrigger.enabled),
          kind: s.secondaryTrigger.kind === "mouse" ? "mouse" : "key",
          mouseButton: ["Mouse4", "Mouse5", "MiddleClick"].includes(s.secondaryTrigger.mouseButton)
            ? s.secondaryTrigger.mouseButton
            : "Mouse5",
          vk: typeof s.secondaryTrigger.vk === "number" ? s.secondaryTrigger.vk : 32,
          key: String(s.secondaryTrigger.key || s.secondaryTrigger.charName || "Space").slice(0, 32),
          charName: String(s.secondaryTrigger.key || s.secondaryTrigger.charName || "Space").slice(0, 32),
          ctrl: Boolean(s.secondaryTrigger.ctrl),
          alt: Boolean(s.secondaryTrigger.alt),
          shift: Boolean(s.secondaryTrigger.shift),
          win: Boolean(s.secondaryTrigger.win),
          label: String(s.secondaryTrigger.label || "").slice(0, 80),
        }
      : undefined,
    tapBehavior: s.tapBehavior || "custom_action",
    tapAction: s.tapAction ? sanitizeActionForCloud(s.tapAction) : undefined,
    tapActionLabel: String(s.tapActionLabel || "").slice(0, 80),
    thumbWheelMode: s.thumbWheelMode || "volume",
    thumbChordsEnabled: Boolean(s.thumbChordsEnabled),
    thumbChordLeftAction: s.thumbChordLeftAction ? sanitizeActionForCloud(s.thumbChordLeftAction) : undefined,
    thumbChordMiddleAction: s.thumbChordMiddleAction ? sanitizeActionForCloud(s.thumbChordMiddleAction) : undefined,
    activeMouseDpiPresetId: typeof s.activeMouseDpiPresetId === "string" ? s.activeMouseDpiPresetId.slice(0, 64) : undefined,
    mouseDpiPresets: Array.isArray(s.mouseDpiPresets)
      ? s.mouseDpiPresets.slice(0, 12).map((p) => ({
          id: String(p.id || "").slice(0, 64),
          label: String(p.label || "DPI").slice(0, 32),
          dpi: Math.max(200, Math.min(8000, Math.round(Number(p.dpi) || 1200))),
          winSpeed: Math.max(1, Math.min(20, Math.round(Number(p.winSpeed) || 10))),
        }))
      : undefined,
  };
}

function buildCloudEntriesFromConfig(config, plat = process.platform) {
  const entries = {};
  if (!config || typeof config !== "object") return entries;

  entries["wheel.prefs"] = extractSyncedPrefs(config.settings, config.deletedProfileIds);
  entries[platformInputCloudKey(plat)] = extractSyncedPlatformInput(config.settings);

  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  const profileIds = [];
  for (const prof of profiles.slice(0, 24)) {
    if (!prof || !prof.id) continue;
    const key = profileCloudKey(prof.id);
    if (!isSafeSettingKey(key)) continue;
    const cleanProf = sanitizeProfileForCloud(prof);
    if (cleanProf) {
      entries[key] = cleanProf;
      profileIds.push(prof.id);
    }
  }

  entries["wheel.p.index"] = {
    ids: profileIds,
    deletedIds: Array.isArray(config.deletedProfileIds) ? config.deletedProfileIds.slice(0, 64) : [],
  };

  if (Array.isArray(config.snippets)) {
    const snips = config.snippets.slice(0, 80);
    if (Buffer.byteLength(JSON.stringify(snips), "utf8") <= MAX_ENTRY_BYTES) {
      entries["wheel.snippets"] = snips;
    }
  }

  if (Array.isArray(config.macros)) {
    const macros = config.macros.slice(0, 40);
    if (Buffer.byteLength(JSON.stringify(macros), "utf8") <= MAX_ENTRY_BYTES) {
      entries["wheel.macros"] = macros;
    }
  }

  return entries;
}

/** The two lists synced as one entry each: where they live in the settings, how a received item is cleaned. */
const SYNCED_LISTS = {
  "wheel.snippets": { field: "snippets", clean: (item) => configGuard.sanitizeSnippets([item])[0] },
  "wheel.macros": { field: "macros", clean: (item) => configGuard.sanitizeMacros([item])[0] },
};

/** What the user makes in the app (wheels, snippets, macros), as opposed to options. */
function isContentKey(key) {
  return Boolean(SYNCED_LISTS[key]) || (key.startsWith("wheel.p.") && key !== "wheel.p.index");
}

/**
 * Keys this device holds and cannot send (too large for one entry, or past the number of
 * profiles sent). The account's version, necessarily another one, must not replace them.
 */
function findUnsendableKeys(config, entries) {
  const out = new Set();
  for (const [key, { field }] of Object.entries(SYNCED_LISTS)) {
    if (!entries[key] && Array.isArray(config[field]) && config[field].length > 0) out.add(key);
  }
  for (const prof of Array.isArray(config.profiles) ? config.profiles : []) {
    if (prof && prof.id && !entries[profileCloudKey(prof.id)]) out.add(profileCloudKey(prof.id));
  }
  return out;
}

/**
 * Keys whose content looks like a secret (API key, private key, JWT). They are
 * neither uploaded nor downloaded: since snippets and macros are replaced
 * wholesale on download, pulling a key that was withheld locally would delete
 * the local item.
 */
function findWithheldKeys(entries) {
  const out = new Set();
  for (const [k, v] of Object.entries(entries || {})) {
    if (k === "wheel.p.index") continue;
    if (configGuard.containsSecretText(v)) out.add(k);
  }
  return out;
}

// A remote timestamp further ahead than this is refused: kept, it would win every
// later merge and local edits of that key would never be pushed again.
const MAX_REMOTE_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/** Remote entries without a usable timestamp, or dated in the future, are ignored. */
function dropFutureEntries(values, now) {
  const out = {};
  if (!values || typeof values !== "object") return out;
  for (const [k, entry] of Object.entries(values)) {
    if (!entry || typeof entry !== "object") continue;
    const at = entry.at;
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > now + MAX_REMOTE_CLOCK_SKEW_MS) continue;
    out[k] = entry;
  }
  return out;
}

// Automatic requests (startup, config push, periodic sync) wait for the app to finish opening
// (ACCOUNT_SYNC_AFTER_MS). What the user triggers (button, sign-in) goes out at once.
const { afterStartup, ACCOUNT_SYNC_AFTER_MS } = require("./after-startup.cjs");

/** kaona-api sends `expiresAt` in milliseconds; older session files may hold a date string. */
function expiryMs(value) {
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// Session files written from this version on. Up to 2.6.1, a session with a
// numeric expiry was silently ignored at the next launch.
const SESSION_FORMAT = 2;

// apiRequest(..., ANONYMOUS): sent without any Authorization header.
const ANONYMOUS = Symbol("anonymous");

function createKaonaCloudSync({
  app,
  getConfig,
  // False while getConfig() is only a stand-in for settings that cannot be read yet:
  // nothing is sent, merged nor marked as changed until then.
  isConfigReady = () => true,
  applyMergedConfig,
  onStateChanged,
  safeStorage,
  openExternal,
  signInTimers,
  startupSettleMs = ACCOUNT_SYNC_AFTER_MS,
  now = Date.now,
}) {
  const autoNetworkAllowedAt = now() + startupSettleMs;
  let deferredAutoTimer = null;
  const userDataDir = app.getPath("userData");
  const sessionFile = path.join(userDataDir, "kaona-session.json");
  const metaFile = path.join(userDataDir, "kaona-sync-meta.json");

  let session = null; // { token, user, expiresAt, signedInAt }
  // consentAt: when the user agreed, in Kaolu Ring, to sync this device with
  // the account lastAccountId. Stored locally only; it never holds for another
  // account, and a new session starts without it.
  // declinedAccountId: the account the user refused to sync with. It stays
  // signed in, nothing is synced and the question does not come back.
  // timestamps, prints: per setting, the date of its last change and what it
  // held then, so that a change dates that setting and no other. printsFrom: the
  // app version that took the prints (another one may write the same settings
  // differently: that is not a change by the user).
  // lists: the snippets and macros last agreed on with the account ({ id: print }).
  // syncedAccountId: the account those dates and lists are about.
  let syncMeta = {
    timestamps: {},
    prints: {},
    printsFrom: null,
    lists: {},
    lastSyncedAt: null,
    lastError: null,
    lastErrorCode: null,
    consentAt: null,
    lastAccountId: null,
    declinedAccountId: null,
    syncedAccountId: null,
    withheldKeys: [],
  };
  // First sync with an account that already holds settings: the user says which
  // ones to keep. Nothing is changed on either side before the answer.
  let firstSyncQuestion = null; // { accountAt }
  let firstSyncAnswer = null; // "account" | "device"
  let printsReady = false;
  let syncing = false;
  let pushTimer = null;
  let periodicTimer = null;
  const browserSignIn = createBrowserSignIn({
    // Never with the stored session: a code is asked for and polled anonymously,
    // even if a session file is read back from the disk meanwhile.
    request: (method, route, body) => apiRequest(method, route, body, ANONYMOUS),
    openExternal: async (url) => {
      if (typeof openExternal !== "function") throw new Error("no browser");
      await openExternal(url);
    },
    deviceName: () => deviceLabel(),
    onSession: async (res) => {
      adoptSession(res);
      await syncNow("signin");
    },
    revoke: (token) => revokeToken(token),
    onChange: () => emitState(),
    now,
    ...(signInTimers || {}),
  });

  async function loadLocalFiles() {
    let comeBack = false;
    try {
      await localSecrets.discardUnsealedFile(sessionFile, safeStorage);
      const read = await localSecrets.readSealedJsonFile(sessionFile, safeStorage);
      const parsed = read && read.value;
      // A sign-in completed while the file was being decrypted wins.
      if (!session && parsed && typeof parsed.token === "string" && parsed.token.length > 10) {
        const expires = expiryMs(parsed.expiresAt);
        if (expires === null || expires > Date.now()) {
          session = parsed;
          // Signed in already: a browser attempt started meanwhile would poll unseen.
          browserSignIn.cancel();
          comeBack = parsed.format !== SESSION_FORMAT && typeof parsed.expiresAt === "number";
          // Legacy clear-text file, or key rotated: rewrite it encrypted.
          if (read.needsRewrite && (await localSecrets.canEncrypt(safeStorage))) saveSessionFile();
        }
      }
    } catch {}
    try {
      if (fs.existsSync(metaFile)) {
        const parsed = JSON.parse(fs.readFileSync(metaFile, "utf8"));
        if (parsed && typeof parsed === "object") {
          syncMeta = {
            timestamps: parsed.timestamps && typeof parsed.timestamps === "object" ? parsed.timestamps : {},
            lastSyncedAt: typeof parsed.lastSyncedAt === "number" ? parsed.lastSyncedAt : null,
            lastError: null,
            lastErrorCode: null,
            prints: plainObject(parsed.prints),
            printsFrom: typeof parsed.printsFrom === "string" ? parsed.printsFrom : null,
            lists: plainObject(parsed.lists),
            consentAt: typeof parsed.consentAt === "string" ? parsed.consentAt : null,
            lastAccountId: typeof parsed.lastAccountId === "string" ? parsed.lastAccountId : null,
            declinedAccountId: typeof parsed.declinedAccountId === "string" ? parsed.declinedAccountId : null,
            syncedAccountId:
              typeof parsed.syncedAccountId === "string" ? parsed.syncedAccountId : accountSyncedBefore(parsed),
            withheldKeys: [],
          };
        }
      }
    } catch {}
    // Wheel showed "signed out" for this session after a restart: it comes back,
    // but nothing is sent or merged until the user agrees again.
    if (comeBack && session) {
      session.format = SESSION_FORMAT;
      syncMeta.consentAt = null;
      saveSessionFile();
      saveMetaFile();
    }
    // An agreement holds only for the account it was given for.
    if (session && syncMeta.consentAt && !isLastAccount(session.user)) {
      syncMeta.consentAt = null;
      saveMetaFile();
    }
    printsReady = false;
    notePrints();
  }

  function plainObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  /** File from a version that did not name the account: the open session's, when it is the one that synced last. */
  function accountSyncedBefore(parsed) {
    const signedInAt = session ? Date.parse(session.signedInAt) : NaN;
    return Number.isFinite(signedInAt) && Number(parsed.lastSyncedAt) >= signedInAt ? accountId(session.user) : null;
  }

  function appVersion() {
    return typeof app.getVersion === "function" ? String(app.getVersion()) : "";
  }

  /**
   * Once per launch, as soon as the settings are read: what changed since the last prints is dated.
   * Without prints from this version, nothing says what changed: the settings are taken as they are.
   */
  function notePrints() {
    if (printsReady || !isConfigReady()) return;
    printsReady = true;
    if (syncMeta.printsFrom === appVersion()) {
      dateChanges(buildCloudEntriesFromConfig(getConfig()));
    } else {
      takePrints(buildCloudEntriesFromConfig(getConfig()));
      saveMetaFile();
    }
  }

  function takePrints(entries) {
    syncMeta.prints = ledger.printsOf(entries);
    syncMeta.printsFrom = appVersion();
  }

  /** Dates the settings whose content changed, and only those. False when none did. */
  function dateChanges(entries) {
    const changed = ledger.changedKeys(ledger.printsOf(entries), syncMeta.prints);
    if (changed.length === 0) return false;
    const at = Date.now();
    for (const k of changed) syncMeta.timestamps[k] = ledger.dateAfter(at, syncMeta.timestamps[k]);
    takePrints(entries);
    saveMetaFile();
    return true;
  }

  function accountId(user) {
    return user && user.id ? String(user.id) : null;
  }

  function isLastAccount(user) {
    const id = accountId(user);
    return id !== null && id === syncMeta.lastAccountId;
  }

  /** The only place where the agreement to sync is recorded: the user's answer. */
  function recordConsent() {
    syncMeta.consentAt = new Date().toISOString();
    syncMeta.lastAccountId = accountId(session.user);
    syncMeta.declinedAccountId = null;
    saveMetaFile();
  }

  /** The question is still open: a session, neither agreed to nor refused. */
  function needsConsent() {
    if (!session || !session.token || syncMeta.consentAt) return false;
    const id = accountId(session.user);
    return id === null || id !== syncMeta.declinedAccountId;
  }

  /** The session is closed: the next one is asked again. */
  function forgetAnswer() {
    syncMeta.consentAt = null;
    syncMeta.declinedAccountId = null;
    forgetFirstSync();
  }

  function forgetFirstSync() {
    firstSyncQuestion = null;
    firstSyncAnswer = null;
  }

  function saveSessionFile() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      // Queued: a sign-out is never undone by an earlier write finishing late.
      if (!session) {
        localSecrets.deleteSealedJsonFile(sessionFile);
      } else {
        localSecrets.writeSealedOnlyJsonFile(sessionFile, session, safeStorage);
      }
    } catch {}
  }

  function saveMetaFile() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(
        metaFile,
        JSON.stringify(
          {
            timestamps: syncMeta.timestamps,
            prints: syncMeta.prints,
            printsFrom: syncMeta.printsFrom,
            lists: syncMeta.lists,
            lastSyncedAt: syncMeta.lastSyncedAt,
            consentAt: syncMeta.consentAt,
            lastAccountId: syncMeta.lastAccountId,
            declinedAccountId: syncMeta.declinedAccountId,
            syncedAccountId: syncMeta.syncedAccountId,
          },
          null,
          2
        ),
        "utf8"
      );
    } catch {}
  }

  // Kaolu Account role (personal features shown to the administrator only). Fails
  // closed: false until /v1/auth/me says otherwise for the current session,
  // and never saved on disk.
  let accountIsAdmin = false;
  // Session whose role GET /v1/auth/me answered (once per session and launch);
  // a failed request leaves it unset, so the next sync or user action asks again.
  let roleCheckedToken = null;
  let roleRequest = null;

  /**
   * Asks the role once per session. Like the automatic sync, never by itself
   * before the app has finished opening; a user action (sign-in, sync
   * button, opening the Studio settings) asks at once.
   */
  function refreshAccountRoleOnce() {
    if (!session || !session.token || roleCheckedToken === session.token) return roleRequest || Promise.resolve();
    if (!roleRequest) {
      roleRequest = refreshAccountRole().finally(() => {
        roleRequest = null;
      });
    }
    return roleRequest;
  }

  async function refreshAccountRole() {
    const token = session && session.token;
    if (!token) {
      if (accountIsAdmin) {
        accountIsAdmin = false;
        emitState();
      }
      return;
    }
    try {
      const me = await apiRequest("GET", "/v1/auth/me");
      if (!session || session.token !== token) return;
      roleCheckedToken = token;
      // The session's end moves each time it is used: the file keeps the server's date, read at the next launch.
      const end = expiryMs(me && me.session && me.session.expiresAt);
      if (end !== null && end !== session.expiresAt) {
        session.expiresAt = end;
        saveSessionFile();
      }
      const next = readAccountIsAdmin(me);
      if (next !== accountIsAdmin) {
        accountIsAdmin = next;
        emitState();
      }
    } catch (err) {
      if (err && err.status === 401) {
        roleCheckedToken = token;
        if (accountIsAdmin) {
          accountIsAdmin = false;
          emitState();
        }
      }
    }
  }

  function getState() {
    const cfg = getConfig();
    const autoSync = cfg?.settings?.kaonaCloudAutoSync !== false;
    return {
      signedIn: Boolean(session && session.token && session.user),
      user: session?.user
        ? {
            id: String(session.user.id || ""),
            email: String(session.user.email || ""),
            handle: session.user.handle || null,
            isAdmin: accountIsAdmin === true,
          }
        : null,
      autoSync,
      syncing,
      needsConsent: needsConsent(),
      syncOn: Boolean(session && session.token && syncMeta.consentAt),
      firstSyncQuestion,
      withheldCount: syncMeta.withheldKeys.length,
      cloudDisabled: !DEFAULT_API_BASE,
      lastSyncAt: syncMeta.lastSyncedAt ? new Date(syncMeta.lastSyncedAt).toISOString() : null,
      lastError: syncMeta.lastError || null,
      lastErrorCode: syncMeta.lastError ? syncMeta.lastErrorCode : null,
      // Code, approval page and error reason only: never a token (poll or session).
      ...browserSignIn.getState(),
    };
  }

  function emitState() {
    if (typeof onStateChanged === "function") {
      onStateChanged(getState());
    }
  }

  /** tokenOverride: a token, ANONYMOUS for no Authorization at all, or nothing for the current session. */
  async function apiRequest(method, route, body, tokenOverride) {
    const headers = { Accept: "application/json" };
    const tok = tokenOverride === ANONYMOUS ? null : tokenOverride || (session && session.token);
    if (tok) headers.Authorization = `Bearer ${tok}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    if (!DEFAULT_API_BASE) {
      throw new Error("Compte Kaolu désactivé : KAONA_API_URL invalide (HTTPS requis).");
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch(`${DEFAULT_API_BASE}${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await readResponseTextCapped(res);
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function deviceLabel() {
    const host = os.hostname() || "PC";
    const plat = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux";
    return `Kaolu Ring (${plat} · ${host})`.slice(0, 80);
  }

  async function requestMagicLink(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return { ok: false, error: "Adresse e-mail invalide." };
    }
    try {
      await apiRequest("POST", "/v1/auth/magic-link", { email: cleanEmail }, null);
      syncMeta.lastError = null;
      emitState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message || "Impossible d'envoyer le code." };
    }
  }

  async function verifyMagicCode(email, code) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanCode = String(code || "").replace(/\s+/g, "").trim();
    if (!cleanEmail || cleanCode.length < 4) {
      return { ok: false, error: "Code invalide." };
    }
    try {
      const res = await apiRequest(
        "POST",
        "/v1/auth/magic-link/verify",
        { email: cleanEmail, code: cleanCode, device: deviceLabel() },
        null
      );
      if (!res || !res.token || !res.user) {
        return { ok: false, error: "Réponse d'authentification incomplète." };
      }
      browserSignIn.cancel();
      adoptSession(res);
      await syncNow("signin");
      return { ok: true, state: getState() };
    } catch (err) {
      return { ok: false, error: err.message || "Code incorrect ou expiré." };
    }
  }

  /** A new Kaolu Account session, from the e-mail code or from the browser approval. */
  function adoptSession(res) {
    const previous = session && session.token;
    session = {
      token: res.token,
      user: res.user,
      expiresAt: res.expiresAt || null,
      signedInAt: new Date().toISOString(),
      format: SESSION_FORMAT,
    };
    syncMeta.lastError = null;
    if (!isLastAccount(res.user)) syncMeta.consentAt = null;
    if (accountId(res.user) === null) syncMeta.syncedAccountId = null;
    forgetFirstSync();
    saveSessionFile();
    saveMetaFile();
    emitState();
    if (previous && previous !== res.token) revokeToken(previous);
    accountIsAdmin = false;
    roleCheckedToken = null;
    refreshAccountRoleOnce();
  }

  /** Closes a session on the server. false: it could not be reached. */
  async function revokeToken(token) {
    try {
      await apiRequest("POST", "/v1/auth/logout", {}, token);
      return true;
    } catch (err) {
      return Boolean(err && err.status === 401); // already closed
    }
  }

  async function signOut() {
    const oldToken = session?.token;
    session = null;
    accountIsAdmin = false;
    roleCheckedToken = null;
    browserSignIn.cancel();
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = null;
    syncMeta.lastError = null;
    forgetAnswer();
    saveSessionFile();
    saveMetaFile();
    emitState();
    const revoked = oldToken ? await revokeToken(oldToken) : true;
    return { ok: true, revoked, state: getState() };
  }

  function markLocalConfigChanged(config) {
    // Before the first prints, the change is seen when they are compared (notePrints).
    if (!isConfigReady() || !printsReady) return;
    if (!dateChanges(buildCloudEntriesFromConfig(config))) return;

    if (session && session.token && syncMeta.consentAt && config?.settings?.kaonaCloudAutoSync !== false) {
      schedulePush(2000);
    }
  }

  function schedulePush(delayMs = 2000) {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      syncNow("auto").catch(() => {});
    }, delayMs);
  }

  async function putEntriesInBatches(toPut, sessionAtStart) {
    const put = async (values) => {
      if (session !== sessionAtStart) throw new Error("La session a changé pendant la synchronisation.");
      const res = await apiRequest("PUT", "/v1/me/settings", { values });
      // The account keeps its own date when this computer's clock is ahead: it is the one to compare with.
      const kept = (res && res.values) || {};
      for (const [k, sent] of Object.entries(values)) {
        if (!kept[k] || typeof kept[k].at !== "number" || !sameContent(kept[k].v, sent.v)) continue;
        if (syncMeta.timestamps[k] === sent.at) syncMeta.timestamps[k] = kept[k].at;
      }
    };
    const keys = Object.keys(toPut);
    if (keys.length === 0) return;

    let currentBatch = {};
    let currentBytes = 16;

    for (const k of keys) {
      if (!isSafeSettingKey(k)) continue;
      const entry = toPut[k];
      const entryJson = JSON.stringify(entry.v);
      if (Buffer.byteLength(entryJson, "utf8") > MAX_ENTRY_BYTES) continue;

      const pairBytes = Buffer.byteLength(JSON.stringify({ [k]: entry }), "utf8");
      if (currentBytes + pairBytes > MAX_BATCH_BYTES && Object.keys(currentBatch).length > 0) {
        await put(currentBatch);
        currentBatch = {};
        currentBytes = 16;
      }
      currentBatch[k] = entry;
      currentBytes += pairBytes;
    }

    if (Object.keys(currentBatch).length > 0) {
      await put(currentBatch);
    }
  }

  function sameContent(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  /** First sync with this account: whose settings win where both sides have some. null: the user has to say. */
  function settingsToKeep(localEntries, remoteValues) {
    if (!Object.keys(remoteValues).some((k) => k.startsWith("wheel."))) return "device";
    const differs = (k) => remoteValues[k] && !sameContent(remoteValues[k].v, localEntries[k]);
    const mine = Object.keys(localEntries).filter(isContentKey);
    if (!mine.some(differs) || !mine.some((k) => syncMeta.timestamps[k] > 0)) return "account";
    return firstSyncAnswer;
  }

  function newestContentDate(remoteValues) {
    return Math.max(0, ...Object.keys(remoteValues).filter(isContentKey).map((k) => remoteValues[k].at)) || null;
  }

  /** Dates this device's settings so that the chosen side wins; what only one side has is kept in both cases. */
  function startFrom(keep, config, localEntries, remoteValues) {
    const at = Date.now();
    for (const k of Object.keys(localEntries)) {
      if (!remoteValues[k]) continue;
      if (keep === "account") delete syncMeta.timestamps[k];
      else syncMeta.timestamps[k] = ledger.dateAfter(at, Math.max(syncMeta.timestamps[k] || 0, remoteValues[k].at));
    }
    // Profiles deleted here may be some the account still uses: its own list is the one followed.
    if (keep === "account" && remoteValues["wheel.p.index"]) config.deletedProfileIds = [];
  }

  async function syncNow(reason = "manual") {
    notePrints();
    if (!session || !session.token) {
      return { ok: false, error: "Non connecté au compte Kaolu.", state: getState() };
    }
    if (!isConfigReady()) {
      return {
        ok: false,
        error: "Vos réglages n'ont pas encore pu être lus. La synchronisation reprendra ensuite.",
        state: getState(),
      };
    }
    const cfg = getConfig();
    // Only syncs the user asked for (button, sign-in) run when
    // automatic sync is switched off; "auto", "startup" and "periodic" do not.
    const userInitiated = reason === "manual" || reason === "signin";
    if (!userInitiated && now() < autoNetworkAllowedAt) {
      // Too early for an automatic request: try again once the app has finished opening.
      if (!deferredAutoTimer) {
        afterStartup(() => {
          deferredAutoTimer = null;
          syncNow(reason).catch(() => {});
        }, Math.max(0, autoNetworkAllowedAt - now()) + 50);
        deferredAutoTimer = true;
      }
      return { ok: true, skipped: true, deferred: true, state: getState() };
    }
    // A sync allowed to reach the network may ask the role too (once per session).
    refreshAccountRoleOnce();
    if (!syncMeta.consentAt) {
      return { ok: true, skipped: true, needsConsent: needsConsent(), state: getState() };
    }
    if (!userInitiated && cfg?.settings?.kaonaCloudAutoSync === false) {
      return { ok: true, skipped: true, state: getState() };
    }
    if (syncing) {
      return { ok: true, busy: true, state: getState() };
    }
    if (firstSyncQuestion && !firstSyncAnswer && !userInitiated) {
      return { ok: true, skipped: true, needsAnswer: true, state: getState() };
    }

    syncing = true;
    syncMeta.lastError = null;
    syncMeta.lastErrorCode = null;
    emitState();
    const sessionAtStart = session;

    try {
      const remoteRes = await apiRequest("GET", "/v1/me/settings");
      const remoteValues = dropFutureEntries((remoteRes && remoteRes.values) || {}, Date.now());

      const currentCfg = JSON.parse(JSON.stringify(getConfig()));
      const timestampsBefore = { ...syncMeta.timestamps };
      const localEntries = buildCloudEntriesFromConfig(currentCfg);
      const withheld = findWithheldKeys(localEntries);
      syncMeta.withheldKeys = Array.from(withheld);
      for (const k of withheld) {
        delete localEntries[k];
        delete remoteValues[k];
      }
      for (const k of findUnsendableKeys(currentCfg, localEntries)) delete remoteValues[k];
      let mergedAnyFromRemote = false;

      const syncAccount = accountId(sessionAtStart.user) || "unnamed";
      const firstSync = syncAccount !== syncMeta.syncedAccountId;
      if (firstSync) {
        const keep = settingsToKeep(localEntries, remoteValues);
        if (!keep) {
          firstSyncQuestion = { accountAt: newestContentDate(remoteValues) };
          syncing = false;
          emitState();
          return { ok: true, skipped: true, needsAnswer: true, state: getState() };
        }
        startFrom(keep, currentCfg, localEntries, remoteValues);
      }

      // 1. Check remote wheel.prefs (shared visual & behavior preferences — NEVER overwrites OS-specific shortcuts)
      const remPrefs = remoteValues["wheel.prefs"];
      const locPrefsAt = syncMeta.timestamps["wheel.prefs"] || 0;
      if (remPrefs && typeof remPrefs.at === "number" && remPrefs.at > locPrefsAt && remPrefs.v && typeof remPrefs.v === "object") {
        const p = remPrefs.v;
        // Remote values are untrusted: typed and bounded by the same validator as imports.
        const clean = configGuard.sanitizeImportedSettings(p);
        currentCfg.settings = {
          ...currentCfg.settings,
          ...(clean.theme ? { theme: clean.theme } : {}),
          ...(clean.wheelSkin ? { wheelSkin: clean.wheelSkin } : {}),
          ...(clean.wheelRingMode ? { wheelRingMode: clean.wheelRingMode } : {}),
          ...(clean.language ? { language: clean.language } : {}),
          ...(typeof clean.wheelScale === "number" ? { wheelScale: clean.wheelScale } : {}),
          ...(typeof p.livingCover === "boolean" ? { livingCover: p.livingCover } : {}),
          ...(typeof p.soundHaptics === "boolean" ? { soundHaptics: p.soundHaptics } : {}),
          ...(typeof clean.soundVolume === "number" ? { soundVolume: clean.soundVolume } : {}),
          ...(typeof p.pauseInFullscreen === "boolean" ? { pauseInFullscreen: p.pauseInFullscreen } : {}),
          ...(Array.isArray(clean.excludedExes) ? { excludedExes: clean.excludedExes } : {}),
          ...(typeof p.openAtCenterOfScreen === "boolean" ? { openAtCenterOfScreen: p.openAtCenterOfScreen } : {}),
          ...(typeof p.osdEnabled === "boolean" ? { osdEnabled: p.osdEnabled } : {}),
          ...(typeof p.appProfilesEnabled === "boolean" ? { appProfilesEnabled: p.appProfilesEnabled } : {}),
          ...(typeof p.keepRing2Global === "boolean" ? { keepRing2Global: p.keepRing2Global } : {}),
          ...(clean.defaultColorFormat ? { defaultColorFormat: clean.defaultColorFormat } : {}),
          ...(typeof p.albumCoverHubBg === "boolean" ? { albumCoverHubBg: p.albumCoverHubBg } : {}),
          ...(typeof p.dropToWheelEnabled === "boolean" ? { dropToWheelEnabled: p.dropToWheelEnabled } : {}),
          ...(typeof p.magicSelectionRingAuto === "boolean" ? { magicSelectionRingAuto: p.magicSelectionRingAuto } : {}),
          ...(typeof p.onboardingCompleted === "boolean" ? { onboardingCompleted: p.onboardingCompleted } : {}),
          // The cloud may switch the clipboard privacy guard on, never off.
          ...(p.clipboardPrivacyGuard === true ? { clipboardPrivacyGuard: true } : {}),
        };
        if (Array.isArray(p.deletedProfileIds)) {
          const remoteDeleted = p.deletedProfileIds.filter((id) => typeof id === "string" && id !== "global").slice(0, 128);
          const unionDel = Array.from(new Set([...(currentCfg.deletedProfileIds || []), ...remoteDeleted]));
          currentCfg.deletedProfileIds = unionDel;
          currentCfg.profiles = (currentCfg.profiles || []).filter(
            (pr) => pr && (pr.isDefault || pr.id === "global" || !unionDel.includes(pr.id))
          );
        }
        syncMeta.timestamps["wheel.prefs"] = remPrefs.at;
        mergedAnyFromRemote = true;
      }

      // 1b. Check per-OS hardware/shortcut bindings (wheel.input.darwin / wheel.input.win32 / wheel.input.linux)
      // Mac and Windows stay completely independent even when signed in with the same Kaolu Account!
      const inputKey = platformInputCloudKey();
      const remInput = remoteValues[inputKey];
      const locInputAt = syncMeta.timestamps[inputKey] || 0;
      if (remInput && typeof remInput.at === "number" && remInput.at > locInputAt && remInput.v && typeof remInput.v === "object") {
        const inp = remInput.v;
        const cleanInp = configGuard.sanitizeImportedSettings(inp);
        currentCfg.settings = {
          ...currentCfg.settings,
          ...(cleanInp.trigger ? { trigger: cleanInp.trigger } : {}),
          ...(cleanInp.secondaryTrigger ? { secondaryTrigger: cleanInp.secondaryTrigger } : {}),
          ...(cleanInp.tapBehavior ? { tapBehavior: cleanInp.tapBehavior } : {}),
          ...(cleanInp.tapAction ? { tapAction: cleanInp.tapAction } : {}),
          ...(typeof cleanInp.tapActionLabel === "string" ? { tapActionLabel: cleanInp.tapActionLabel } : {}),
          ...(cleanInp.thumbWheelMode ? { thumbWheelMode: cleanInp.thumbWheelMode } : {}),
          ...(typeof cleanInp.thumbChordsEnabled === "boolean" ? { thumbChordsEnabled: cleanInp.thumbChordsEnabled } : {}),
          ...(cleanInp.thumbChordLeftAction ? { thumbChordLeftAction: cleanInp.thumbChordLeftAction } : {}),
          ...(cleanInp.thumbChordMiddleAction ? { thumbChordMiddleAction: cleanInp.thumbChordMiddleAction } : {}),
          ...(typeof cleanInp.activeMouseDpiPresetId === "string" && cleanInp.activeMouseDpiPresetId
            ? { activeMouseDpiPresetId: cleanInp.activeMouseDpiPresetId }
            : {}),
          ...(Array.isArray(cleanInp.mouseDpiPresets) && cleanInp.mouseDpiPresets.length > 0
            ? { mouseDpiPresets: cleanInp.mouseDpiPresets }
            : {}),
        };
        syncMeta.timestamps[inputKey] = remInput.at;
        mergedAnyFromRemote = true;
      }

      // 2. Check remote wheel.p.index & wheel.p.<hash> profiles
      const remIndex = remoteValues["wheel.p.index"];
      const locIndexAt = syncMeta.timestamps["wheel.p.index"] || 0;
      if (remIndex && typeof remIndex.at === "number" && remIndex.at > locIndexAt && remIndex.v && typeof remIndex.v === "object") {
        if (Array.isArray(remIndex.v.deletedIds)) {
          currentCfg.deletedProfileIds = Array.from(
            new Set([
              ...(currentCfg.deletedProfileIds || []),
              ...remIndex.v.deletedIds.filter((id) => typeof id === "string").slice(0, 128),
            ])
          );
          currentCfg.profiles = (currentCfg.profiles || []).filter(
            (pr) => pr && (pr.isDefault || pr.id === "global" || !currentCfg.deletedProfileIds.includes(pr.id))
          );
        }
        syncMeta.timestamps["wheel.p.index"] = remIndex.at;
        mergedAnyFromRemote = true;
      }

      const deletedSet = new Set(currentCfg.deletedProfileIds || []);
      for (const [rKey, rEntry] of Object.entries(remoteValues)) {
        if (!rKey.startsWith("wheel.p.") || rKey === "wheel.p.index") continue;
        if (!rEntry || typeof rEntry.at !== "number" || !rEntry.v || typeof rEntry.v !== "object") continue;
        // Closed list of action types and fields; a malformed profile is ignored.
        const rProf = configGuard.sanitizeProfile(rEntry.v);
        if (!rProf) continue;
        if (rProf.id !== "global" && deletedSet.has(rProf.id)) continue;

        const locProfAt = syncMeta.timestamps[rKey] || 0;
        if (rEntry.at > locProfAt) {
          const idx = (currentCfg.profiles || []).findIndex((p) => p.id === rProf.id);
          if (idx >= 0) {
            currentCfg.profiles[idx] = mergeCloudProfilePreservingLocalIcons(rProf, currentCfg.profiles[idx]);
          } else if (currentCfg.profiles.length < configGuard.MAX_PROFILES) {
            currentCfg.profiles.push(rProf);
          } else {
            continue; // profile limit reached: the rest of the remote ones are ignored
          }
          syncMeta.timestamps[rKey] = rEntry.at;
          mergedAnyFromRemote = true;
        }
      }

      // 3. Snippets and macros: one entry per list, merged item by item from the last list both sides agreed on
      for (const [key, { field, clean }] of Object.entries(SYNCED_LISTS)) {
        const remote = remoteValues[key];
        if (!remote || !Array.isArray(remote.v)) continue;
        const localAt = syncMeta.timestamps[key] || 0;
        const remoteNewer = remote.at > localAt;
        const received = field === "macros" ? configGuard.sanitizeMacros(remote.v) : configGuard.sanitizeSnippets(remote.v);
        const mine = Array.isArray(currentCfg[field]) ? currentCfg[field] : [];
        const base = firstSync ? ledger.printsOfItems(DEFAULT_CONFIG[field], clean) : syncMeta.lists[key];
        let next = remoteNewer ? received : mine;
        if (base) {
          next = ledger.mergeLists(next, remoteNewer ? mine : received, base, { cleanItem: clean, keepDeleted: firstSync });
        }
        if (remoteNewer && sameContent(next, received)) {
          syncMeta.timestamps[key] = remote.at;
        } else if (remoteNewer || !sameContent(next, mine)) {
          syncMeta.timestamps[key] = ledger.dateAfter(Date.now(), Math.max(localAt, remote.at));
        }
        if (sameContent(next, mine)) continue;
        currentCfg[field] = next;
        mergedAnyFromRemote = true;
      }

      if (mergedAnyFromRemote && typeof applyMergedConfig === "function") {
        try {
          applyMergedConfig(currentCfg, { firstSync });
          takePrints(buildCloudEntriesFromConfig(getConfig()));
        } catch (err) {
          // Not merged here: the next sync must see these remote values as new again.
          syncMeta.timestamps = timestampsBefore;
          throw err;
        }
      }

      // 4. Push any local entries missing on remote or newer locally
      const finalEntries = mergedAnyFromRemote ? buildCloudEntriesFromConfig(currentCfg) : localEntries;
      for (const k of withheld) delete finalEntries[k];
      const now = Date.now();
      const toPut = {};
      for (const [k, val] of Object.entries(finalEntries)) {
        if (!isSafeSettingKey(k)) continue;
        const remAt = remoteValues[k] && typeof remoteValues[k].at === "number" ? remoteValues[k].at : 0;
        const locAt = syncMeta.timestamps[k] || 0;
        if (remAt > 0 && sameContent(remoteValues[k].v, val)) {
          syncMeta.timestamps[k] = remAt;
        } else if (remAt === 0 || locAt > remAt) {
          // Sent with the date of the change, not of the sending: a later change made elsewhere still wins.
          const effectiveAt = locAt || now;
          toPut[k] = { v: val, at: effectiveAt };
          syncMeta.timestamps[k] = effectiveAt;
        }
      }

      if (Object.keys(toPut).length > 0) {
        await putEntriesInBatches(toPut, sessionAtStart);
      }

      for (const [key, { clean }] of Object.entries(SYNCED_LISTS)) {
        if (finalEntries[key]) syncMeta.lists[key] = ledger.printsOfItems(finalEntries[key], clean);
      }
      syncMeta.syncedAccountId = syncAccount;
      forgetFirstSync();
      syncMeta.lastSyncedAt = Date.now();
      syncMeta.lastError = null;
      saveMetaFile();

      syncing = false;
      emitState();
      return { ok: true, state: getState() };
    } catch (err) {
      syncing = false;
      // Signed out (or signed in again) meanwhile: this failure is about the old session.
      if (session !== sessionAtStart) {
        emitState();
        return { ok: false, state: getState() };
      }
      if (err && err.status === 401) {
        session = null;
        forgetAnswer();
        saveSessionFile();
        saveMetaFile();
        syncMeta.lastError = "Session du compte Kaolu expirée. Veuillez vous reconnecter.";
        syncMeta.lastErrorCode = "expired";
      } else {
        syncMeta.lastError = err?.message || "Erreur de synchronisation Cloud.";
        syncMeta.lastErrorCode = "failed";
      }
      emitState();
      return { ok: false, error: syncMeta.lastError, state: getState() };
    }
  }

  async function init() {
    await loadLocalFiles();
    emitState();
    // Role of an already open session: once the app has finished opening, like the automatic sync.
    if (session && session.token) {
      if (now() >= autoNetworkAllowedAt) {
        refreshAccountRoleOnce();
      } else {
        afterStartup(refreshAccountRoleOnce, Math.max(0, autoNetworkAllowedAt - now()) + 50);
      }
    }

    if (session && session.token && syncMeta.consentAt) {
      syncNow("startup").catch(() => {});
    }

    if (periodicTimer) clearInterval(periodicTimer);
    periodicTimer = setInterval(() => {
      if (
        session &&
        session.token &&
        syncMeta.consentAt &&
        getConfig()?.settings?.kaonaCloudAutoSync !== false
      ) {
        syncNow("periodic").catch(() => {});
      }
    }, 5 * 60 * 1000);
  }

  /** The user agreed, in Kaolu Ring, to sync this device. */
  async function grantConsent() {
    if (!session || !session.token) return { ok: false, state: getState() };
    recordConsent();
    emitState();
    return syncNow("manual");
  }

  /** The user refused to sync this device with this account, and stays signed in. */
  function declineConsent() {
    if (!session || !session.token) return { ok: false, state: getState() };
    syncMeta.consentAt = null;
    syncMeta.declinedAccountId = accountId(session.user);
    forgetFirstSync();
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = null;
    saveMetaFile();
    emitState();
    return { ok: true, state: getState() };
  }

  /** The user's answer at the first sync with an account that already holds settings. */
  async function answerFirstSync(keep) {
    if (!firstSyncQuestion || (keep !== "account" && keep !== "device")) return { ok: false, state: getState() };
    firstSyncAnswer = keep;
    return syncNow("manual");
  }

  return {
    init,
    getState,
    grantConsent,
    declineConsent,
    answerFirstSync,
    /** User action (Studio settings opened): asks the role now if this session has none yet. */
    refreshRole: async () => {
      await refreshAccountRoleOnce();
      return getState();
    },
    requestMagicLink,
    verifyMagicCode,
    startBrowserSignIn: (locale) =>
      session ? Promise.resolve({ ok: true }) : browserSignIn.start(locale),
    cancelBrowserSignIn: () => browserSignIn.cancel(),
    reopenBrowserSignIn: () => browserSignIn.reopen(),
    signOut,
    markLocalConfigChanged,
    schedulePush,
    syncNow,
    profileCloudKey,
    isSafeSettingKey,
    buildCloudEntriesFromConfig,
  };
}

/**
 * Kaolu Account role from a GET /v1/auth/me answer: true only for a strict boolean
 * `isAdmin === true` (top level or on `user`). Anything else, a missing field
 * or an older API included, means a standard account.
 */
function readAccountIsAdmin(me) {
  if (!me || typeof me !== "object") return false;
  if (me.isAdmin === true) return true;
  return Boolean(me.user && typeof me.user === "object" && me.user.isAdmin === true);
}

module.exports = {
  readAccountIsAdmin,
  MAX_RESPONSE_BYTES,
  readResponseTextCapped,
  createKaonaCloudSync,
  ACCOUNT_SYNC_AFTER_MS,
  resolveApiBase,
  findWithheldKeys,
  dropFutureEntries,
  MAX_REMOTE_CLOCK_SKEW_MS,
  profileCloudKey,
  platformInputCloudKey,
  isSafeSettingKey,
  buildCloudEntriesFromConfig,
};
