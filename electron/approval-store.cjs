// Approval of actions that came from a file or from the cloud.
//
// Fingerprints of imported/synced actions able to run a program, a command or
// typed keystrokes are kept in a local "pending" list (never exported nor
// synced). Each one is confirmed by the user, command shown in clear, before
// its first execution.
//
// Written without any dependency on Kaolu Ring itself: the caller injects the
// file path, the config reader, the dialog API and the translations, so the
// module can be reused by other Kaolu apps and loaded from scripts/check.mts.

const { createSafeJsonStore } = require("./safe-json-store.cjs");
const { app: APP_NAME } = require("./brand.json");

// A list held by another program is read again at most this often.
const REREAD_MS = 1500;

/**
 * @param {object} deps
 * @param {() => string} deps.getStorePath  path of pending-approvals.json
 * @param {{ collectSensitive: (cfg: any) => Array<{ fp: string, kind: string, detail: string }> }} deps.configGuard
 * @param {() => any} deps.getConfig  current local config
 * @param {() => boolean} [deps.isConfigReady]  false while getConfig() is a stand-in for settings that cannot be read yet
 * @param {{ showMessageBox: Function }} deps.dialog  Electron dialog (or a test double)
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {() => any} [deps.getParentWindow]  window to attach the import prompt to
 * @param {string} [deps.appName]
 */
function createApprovalStore({ getStorePath, configGuard, getConfig, isConfigReady = () => true, dialog, msgLocale, getParentWindow, appName = APP_NAME, now = Date.now, fs }) {
  const store = createSafeJsonStore({
    getPath: getStorePath,
    decode: (raw) => {
      if (!Array.isArray(raw)) throw new Error("Not a list of pending approvals");
      return raw.filter((fp) => typeof fp === "string");
    },
    neverGoBack: true,
    fs,
  });
  let pending = null;
  let loadResult = null;
  let readAt = 0;
  // Every sensitive action of this device is asked again: the last saved list is not known.
  let askAll = false;
  // False while the list or the settings are held by another program (status "busy").
  let settled = false;
  // Decisions taken before the list could be read, by fingerprint: true when approved.
  const decided = new Map();
  const promptsInFlight = new Set();

  function readList() {
    readAt = now();
    loadResult = store.load(loadResult ? { waitMs: 0 } : undefined);
    pending = new Set(loadResult.value || []);
    // Copy 1 is the last saved list only when nothing was written after it.
    const isLastList =
      loadResult.copyIndex === 1 && loadResult.mainTimeMs !== null && loadResult.copyTimeMs >= loadResult.mainTimeMs;
    // An action missing from the list counts as approved. When the last saved list
    // is not known for sure, every sensitive action of this device is asked again.
    askAll = !(loadResult.status === "ok" || loadResult.status === "missing" || isLastList);
  }

  function getPendingApprovals() {
    if (settled) return pending;
    if (!pending || (loadResult.status === "busy" && now() - readAt >= REREAD_MS)) readList();
    if (askAll) for (const item of configGuard.collectSensitive(getConfig())) pending.add(item.fp);
    for (const [fp, approved] of decided) approved ? pending.delete(fp) : pending.add(fp);
    if (loadResult.status !== "busy" && isConfigReady()) {
      settled = true;
      if (askAll || decided.size || loadResult.status === "restored") persistPendingApprovals();
      decided.clear();
    }
    return pending;
  }

  /** What happened when the list was read: see load() in safe-json-store.cjs. */
  function getLoadResult() {
    getPendingApprovals();
    return loadResult;
  }

  /** True until the list and the settings could both be read. */
  function isWaiting() {
    getPendingApprovals();
    return !settled;
  }

  /** The user decided, or an action came from elsewhere. */
  function decide(fp, approved) {
    const p = getPendingApprovals();
    if (approved) p.delete(fp);
    else p.add(fp);
    if (!settled) decided.set(fp, approved);
  }

  /** True when the next start will find the list as it is now. */
  function persistPendingApprovals() {
    // Written before everything could be read, the list would look complete at the next start.
    if (loadResult.status === "busy" || (askAll && !settled)) return false;
    try {
      store.save(Array.from(pending));
      return true;
    } catch (err) {
      console.error(`[${appName}] Failed to save pending approvals:`, err);
      return Boolean(err && err.keptInCopy);
    }
  }

  /** Fingerprints the user already runs on this device (present locally and not pending). */
  function getLocallyTrustedFingerprints() {
    const p = getPendingApprovals();
    const trusted = new Set();
    for (const item of configGuard.collectSensitive(getConfig())) {
      if (!p.has(item.fp)) trusted.add(item.fp);
    }
    return trusted;
  }

  /** Sensitive items of `incoming` that this device has never run. */
  function listUntrustedSensitive(incoming, trusted) {
    return configGuard.collectSensitive(incoming).filter((item) => !trusted.has(item.fp));
  }

  /**
   * These items will be asked before their first run. Throws when that could not be
   * written down: the caller must then leave out the file or the sync they come from.
   */
  function quarantineSensitive(items) {
    if (!items || items.length === 0) return;
    for (const item of items) decide(item.fp, false);
    if (persistPendingApprovals()) return;
    throw new Error(
      msgLocale(
        "La liste des actions à confirmer ne peut pas être enregistrée pour l'instant. Rien n'a été modifié, réessayez plus tard.",
        "The list of actions to confirm cannot be saved for now. Nothing was changed, try again later."
      )
    );
  }

  /** The user explicitly allowed these items (import of their own file). */
  function releaseSensitive(items) {
    for (const item of items || []) decide(item.fp, true);
    if (items && items.length) persistPendingApprovals();
  }

  function sensitiveKindLabel(kind) {
    switch (kind) {
      case "cli":
        return msgLocale("Commande", "Command");
      case "app":
        return msgLocale("Programme", "Program");
      case "url":
        return msgLocale("Lien", "Link");
      case "text":
        return msgLocale("Texte tapé", "Typed text");
      case "macro":
        return "Macro";
      default:
        return msgLocale("Fichier", "File");
    }
  }

  /**
   * Gate placed in front of every sink. Resolves true when the item may run:
   * it is not pending, or the user approves it now. A second trigger while the
   * prompt is open is refused instead of being queued.
   */
  async function ensureSensitiveApproved(descriptor) {
    if (!descriptor) return true;
    const p = getPendingApprovals();
    if (!p.has(descriptor.fp)) return true;
    if (promptsInFlight.has(descriptor.fp)) return false;
    promptsInFlight.add(descriptor.fp);
    try {
      const res = await dialog.showMessageBox({
        type: "warning",
        title: appName,
        message: msgLocale(
          "Cette action vient d'un fichier importé ou de la synchronisation. L'autoriser sur cet appareil ?",
          "This action comes from an imported file or from sync. Allow it on this device?"
        ),
        detail: `${sensitiveKindLabel(descriptor.kind)} :\n\n${descriptor.detail}`,
        buttons: [
          msgLocale("Ne pas exécuter", "Do not run"),
          msgLocale("Autoriser et exécuter", "Allow and run"),
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (res.response !== 1) return false;
      decide(descriptor.fp, true);
      persistPendingApprovals();
      return true;
    } catch {
      return false;
    } finally {
      promptsInFlight.delete(descriptor.fp);
    }
  }

  /**
   * Shown before an import is applied when the file carries actions this device
   * has never run. Returns "cancel" | "ask" | "trust".
   */
  async function confirmImportOfSensitive(items, summaryLine) {
    const shown = items.slice(0, 12).map((item) => {
      const text = item.detail.replace(/\s+/g, " ");
      return `• ${sensitiveKindLabel(item.kind)} : ${text.length > 160 ? text.slice(0, 160) + "…" : text}`;
    });
    if (items.length > shown.length) {
      shown.push(msgLocale(`… et ${items.length - shown.length} autres`, `… and ${items.length - shown.length} more`));
    }
    const options = {
      type: "warning",
      title: appName,
      message: summaryLine,
      detail:
        msgLocale(
          `Ce fichier contient ${items.length} action(s) qui lancent un programme, une commande ou une macro :`,
          `This file contains ${items.length} action(s) that launch a program, a command or a macro:`
        ) +
        "\n\n" +
        shown.join("\n") +
        "\n\n" +
        msgLocale(
          "N'autorisez tout que si ce fichier vient de vous.",
          "Only allow everything if this file is your own."
        ),
      buttons: [
        msgLocale("Annuler", "Cancel"),
        msgLocale("Importer, demander à la première utilisation", "Import, ask on first use"),
        msgLocale("Importer et tout autoriser", "Import and allow everything"),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    };
    const parent = getParentWindow ? getParentWindow() : null;
    const res =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
    return res.response === 2 ? "trust" : res.response === 1 ? "ask" : "cancel";
  }

  return {
    getPendingApprovals,
    getLoadResult,
    isWaiting,
    getLocallyTrustedFingerprints,
    listUntrustedSensitive,
    quarantineSensitive,
    releaseSensitive,
    sensitiveKindLabel,
    ensureSensitiveApproved,
    confirmImportOfSensitive,
  };
}

module.exports = { createApprovalStore };
