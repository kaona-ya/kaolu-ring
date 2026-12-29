// IPC of the wheel configuration (wheel:*) and of single profiles (profile:*):
// bootstrap, save, reset, export/import of the whole configuration, export/import
// of one profile. The configuration itself stays in main.cjs; this module reads
// and replaces it through the injected functions.
//
// Imported files always go through config-guard.cjs (closed list of action types
// and fields) and through the approval store (sensitive actions from another
// machine are quarantined or confirmed before they can run).

const { app: APP_NAME } = require("../brand.json");

// Settings that belong to this device or to its owner: never in a shareable export.
const DEVICE_ONLY_SETTINGS = [
  "paused",
  "clipboardPaused",
  "clipboardPrivacyGuard",
  "kaonaCloudAutoSync",
  "launchAtStartup",
  "startMinimized",
  "closeBehavior",
  "hideDockWhenMinimized",
  "excludedExes",
  "manualProfileOverride",
  "bugReportWebhookUrl",
  "onboardingCompleted",
];

/**
 * Shareable export: profiles, macros, theme and wheel settings, without the
 * device-only settings and without any item that contains an API key or token.
 * @returns {{ payload: object, removed: number }}
 */
function buildShareableExport(config, configGuard) {
  const allProfiles = config.profiles || [];
  const allMacros = config.macros || [];
  const profiles = allProfiles.filter((p) => !configGuard.containsSecretText(p));
  const macros = allMacros.filter((mc) => !configGuard.containsSecretText(mc));
  const removed = allProfiles.length - profiles.length + allMacros.length - macros.length;
  const settings = { ...config.settings };
  for (const key of DEVICE_ONLY_SETTINGS) delete settings[key];
  if (configGuard.containsSecretText(settings.tapAction)) delete settings.tapAction;
  return { payload: { version: config.version, settings, profiles, macros }, removed };
}

/** A .json path is kept as chosen; anything else gets .kaoluring.json. */
function normalizeConfigExportPath(filePath) {
  return filePath.endsWith(".json") ? filePath : `${filePath}.kaoluring.json`;
}

function profileFileSlug(prof) {
  return (
    String(prof.name || prof.id || "profile")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "profile"
  );
}

/**
 * Turns the content of a .kaoluprofile.json (envelope or bare profile) into a
 * profile ready to be added, or null when it is not a valid profile.
 */
function buildImportedProfile(raw, { configGuard, msgLocale, now = Date.now }) {
  const rawCandidate =
    raw && raw.profile && typeof raw.profile === "object"
      ? raw.profile
      : raw && typeof raw === "object" && Array.isArray(raw.ring1)
        ? raw
        : null;
  const cleanId =
    rawCandidate && typeof rawCandidate.id === "string" && rawCandidate.id && rawCandidate.id !== "global"
      ? rawCandidate.id.slice(0, 120)
      : `prof_${now()}`;
  // Closed list of action types and fields: see config-guard.cjs
  const candidate = rawCandidate ? configGuard.sanitizeProfile({ ...rawCandidate, id: cleanId }) : null;
  if (!candidate || !Array.isArray(candidate.ring1)) return null;
  return {
    id: cleanId,
    name: String(candidate.name || msgLocale("Profil Importé", "Imported Profile")).slice(0, 60),
    icon: String(candidate.icon || "Sparkles"),
    isDefault: false,
    enabled: candidate.enabled !== false,
    matchExes: Array.isArray(candidate.matchExes) ? candidate.matchExes.map(String) : [],
    matchTitles: Array.isArray(candidate.matchTitles) ? candidate.matchTitles.map(String) : [],
    matchChildExes: Array.isArray(candidate.matchChildExes) ? candidate.matchChildExes.map(String) : [],
    ring1: Array.isArray(candidate.ring1) ? candidate.ring1 : [],
    ring2: Array.isArray(candidate.ring2) ? candidate.ring2 : [],
    ...(Array.isArray(candidate.stashedRing1) ? { stashedRing1: candidate.stashedRing1 } : {}),
    ...(candidate.mouseButtons && typeof candidate.mouseButtons === "object"
      ? { mouseButtons: candidate.mouseButtons }
      : {}),
  };
}

const MAX_SHOWN_NAMES = 6;

/** What an imported profile does without the wheel being opened, one line each; empty when nothing. */
function describeAutomaticBindings(profile, msgLocale) {
  const lines = [];
  const names = [...(profile.matchExes || []), ...(profile.matchTitles || []), ...(profile.matchChildExes || [])];
  if (names.length > 0) {
    const shown = names.slice(0, MAX_SHOWN_NAMES).map((n) => n.replace(/\s+/g, " ").slice(0, 60)).join(", ");
    const more = names.length > MAX_SHOWN_NAMES ? "…" : "";
    lines.push(
      msgLocale(`Il s'active tout seul avec : ${shown}${more}`, `It turns on by itself with: ${shown}${more}`)
    );
  }
  for (const [button, action] of Object.entries(profile.mouseButtons || {})) {
    if (!action) continue;
    const does = action.type === "shortcut" ? (action.keys || []).join(" + ") : action.type === "text_snippet" ? action.text : "";
    const shown = String(does || "").replace(/\s+/g, " ").slice(0, 60);
    lines.push(
      msgLocale(
        `Il change le bouton de souris ${button}${shown ? ` : ${shown}` : ""}`,
        `It changes the ${button} mouse button${shown ? `: ${shown}` : ""}`
      )
    );
  }
  return lines;
}

/** The same profile under an id and a name no other profile uses. */
function asSeparateProfile(profile, profiles, now) {
  const ids = new Set(profiles.map((p) => p && p.id));
  const names = new Set(profiles.map((p) => p && p.name));
  const stem = `${profile.id.slice(0, 100)}-${now().toString(36)}`;
  let id = stem;
  for (let n = 2; ids.has(id); n++) id = `${stem}-${n}`;
  let name = profile.name;
  for (let n = 2; names.has(name); n++) name = `${profile.name.slice(0, 54)} (${n})`;
  return { ...profile, id, name };
}

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => object} deps.getConfig
 * @param {(config: object) => void} deps.setConfig
 * @param {(opts?: { keepPrevious?: boolean }) => void} deps.applyConfig  persist, resync the daemon and the tray, broadcast
 *   config:updated; keepPrevious: the settings being replaced get their own backup copy
 * @param {() => boolean} [deps.isConfigWaiting]  true while the settings file cannot be read
 * @param {() => object} deps.buildBootstrap  the wheel:getBootstrap payload
 * @param {(next: object, opts?: object) => object} deps.deepMergeConfig
 * @param {object} deps.defaultConfig
 * @param {object} deps.configGuard  config-guard.cjs
 * @param {object} deps.approvals  { listUntrustedSensitive, getLocallyTrustedFingerprints, confirmImportOfSensitive, quarantineSensitive, releaseSensitive }
 * @param {object} deps.dialog  Electron dialog
 * @param {() => any} deps.getParentWindow
 * @param {() => string} deps.getDocumentsDir
 * @param {(filePath: string) => any} deps.readImportedJsonFile
 * @param {(filePath: string, text: string) => void} deps.writeTextFile
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {object} deps.path  node:path
 * @param {() => number} [deps.now]
 */
function registerConfigIpc(ipcMain, deps) {
  const { configGuard, approvals, dialog, msgLocale } = deps;
  const now = deps.now || Date.now;

  /** Sensitive items from elsewhere: "cancel", or the user's choice applied. */
  async function vetSensitive(incoming, summaryLine) {
    const untrusted = approvals.listUntrustedSensitive(incoming, approvals.getLocallyTrustedFingerprints());
    if (untrusted.length === 0) return "none";
    const choice = await approvals.confirmImportOfSensitive(untrusted, summaryLine);
    if (choice === "cancel") return "cancel";
    if (choice === "ask") approvals.quarantineSensitive(untrusted);
    else approvals.releaseSensitive(untrusted);
    return choice;
  }

  /** The file holds a profile this device already has: "cancel", "both" or "replace". */
  async function askSameProfile(existing, incoming) {
    const res = await dialog.showMessageBox(deps.getParentWindow(), {
      type: "question",
      title: APP_NAME,
      message: msgLocale(
        `Vous avez déjà le profil « ${existing.name} ». Que faire de celui du fichier ?`,
        `You already have the profile "${existing.name}". What should happen to the one in the file?`
      ),
      detail: msgLocale(
        `Garder les deux : « ${incoming.name} » est ajouté à côté du vôtre. Pour une même appli, le vôtre reste prioritaire.

Remplacer : celui du fichier prend la place du vôtre.`,
        `Keep both: "${incoming.name}" is added next to yours. For the same app, yours comes first.

Replace: the one in the file takes the place of yours.`
      ),
      buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Garder les deux", "Keep both"), msgLocale("Remplacer", "Replace")],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    return res.response === 2 ? "replace" : res.response === 1 ? "both" : "cancel";
  }

  const photograph = () => JSON.parse(JSON.stringify(deps.getConfig()));

  /** Import and reset wait for the user's own settings: null when they can be replaced. */
  const refusedWhileWaiting = () =>
    deps.isConfigWaiting && deps.isConfigWaiting()
      ? {
          ok: false,
          error: msgLocale(
            "Vos réglages n'ont pas encore pu être lus. Réessayez dans un instant.",
            "Your settings could not be read yet. Try again in a moment."
          ),
        }
      : null;

  ipcMain.handle("wheel:getBootstrap", () => deps.buildBootstrap());

  ipcMain.handle("wheel:saveConfig", (_e, nextConfig) => {
    deps.setConfig(configGuard.stripUnsafeIconUrls(deps.deepMergeConfig(nextConfig, { isRuntimeSave: true })));
    deps.applyConfig();
    return deps.getConfig();
  });

  ipcMain.handle("wheel:resetDefaults", async () => {
    const refused = refusedWhileWaiting();
    if (refused) return refused;
    const answer = await dialog.showMessageBox(deps.getParentWindow(), {
      type: "warning",
      title: APP_NAME,
      message: msgLocale("Revenir aux réglages d'origine ?", "Go back to the default settings?"),
      detail: msgLocale(
        "Vos profils, macros, extraits, notes et réglages (déclencheur compris) seront remplacés par ceux d'origine.\n\nVous pourrez revenir en arrière avec Ctrl+Z (Cmd+Z sur Mac) tant que cette fenêtre reste ouverte, et une copie de vos réglages est gardée dans le dossier de données.",
        "Your profiles, macros, snippets, notes and settings (trigger included) will be replaced by the default ones.\n\nYou can undo this with Ctrl+Z (Cmd+Z on a Mac) while this window stays open, and a copy of your settings is kept in the data folder."
      ),
      buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Réinitialiser", "Reset")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { ok: false };
    const previousConfig = photograph();
    deps.setConfig(JSON.parse(JSON.stringify(deps.defaultConfig)));
    deps.applyConfig({ keepPrevious: true });
    return { ok: true, config: deps.getConfig(), previousConfig };
  });

  ipcMain.handle("wheel:exportConfig", async () => {
    const parent = deps.getParentWindow();
    const kind = await dialog.showMessageBox(parent, {
      type: "question",
      title: APP_NAME,
      message: msgLocale("Que voulez-vous exporter ?", "What do you want to export?"),
      detail: msgLocale(
        "Export à partager : profils, macros, thème et réglages de la roue. Sans bloc-notes, extraits, historique de la pipette ni réglages propres à cet appareil ; les éléments qui contiennent une clé d'API ou un jeton sont retirés.\n\nSauvegarde complète : tout, y compris le bloc-notes et les extraits. À garder pour vous.",
        "Shareable export: profiles, macros, theme and wheel settings. No scratchpad, snippets, eyedropper history or device-specific settings; items containing an API key or token are removed.\n\nFull backup: everything, including the scratchpad and snippets. Keep it to yourself."
      ),
      buttons: [
        msgLocale("Annuler", "Cancel"),
        msgLocale("Export à partager", "Shareable export"),
        msgLocale("Sauvegarde complète", "Full backup"),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (kind.response === 0) return { ok: false };
    const shareable = kind.response === 1;
    const res = await dialog.showSaveDialog(parent, {
      title: msgLocale("Exporter la configuration Kaolu Ring", "Export Kaolu Ring configuration"),
      defaultPath: deps.path.join(
        deps.getDocumentsDir(),
        msgLocale("ma-configuration.kaoluring.json", "kaolu-ring-config.kaoluring.json")
      ),
      filters: [
        {
          name: msgLocale("Configuration Kaolu Ring", "Kaolu Ring Configuration"),
          extensions: ["kaoluring.json", "json"],
        },
      ],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    const outPath = normalizeConfigExportPath(res.filePath);
    const config = deps.getConfig();
    let payload = config;
    let removed = 0;
    if (shareable) ({ payload, removed } = buildShareableExport(config, configGuard));
    deps.writeTextFile(outPath, JSON.stringify(payload, null, 2));
    return { ok: true, filePath: outPath, shareable, removed };
  });

  ipcMain.handle("wheel:importConfig", async () => {
    const refused = refusedWhileWaiting();
    if (refused) return refused;
    const parent = deps.getParentWindow();
    const res = await dialog.showOpenDialog(parent, {
      title: msgLocale(
        "Importer une configuration Kaolu Ring (.kaoluring.json)",
        "Import Kaolu Ring configuration (.kaoluring.json)"
      ),
      properties: ["openFile"],
      filters: [{ name: msgLocale("Configuration Kaolu Ring", "Kaolu Ring Configuration"), extensions: ["json"] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      const raw = deps.readImportedJsonFile(res.filePaths[0]);
      let incoming;
      try {
        incoming = configGuard.sanitizeImportedConfig(raw, deps.getConfig());
      } catch {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas une configuration Kaolu Ring valide.",
            "This JSON file is not a valid Kaolu Ring configuration."
          ),
        };
      }
      const summaryLine = msgLocale(
        `Remplacer votre configuration par ce fichier ? Vos profils, macros, extraits, notes et réglages (déclencheur compris) seront remplacés par ${incoming.profiles.length} profil(s) importé(s).`,
        `Replace your configuration with this file? Your profiles, macros, snippets, notes and settings (trigger included) will be replaced by ${incoming.profiles.length} imported profile(s).`
      );
      const vetted = await vetSensitive(incoming, summaryLine);
      if (vetted === "cancel") return { ok: false };
      if (vetted === "none") {
        const confirm = await dialog.showMessageBox(parent, {
          type: "question",
          title: APP_NAME,
          message: summaryLine,
          buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Importer", "Import")],
          defaultId: 1,
          cancelId: 0,
          noLink: true,
        });
        if (confirm.response !== 1) return { ok: false };
      }
      // For Undo in the Studio: applyConfig sends the new configuration to the page before this answer.
      const previousConfig = photograph();
      deps.setConfig(deps.deepMergeConfig(incoming));
      deps.applyConfig({ keepPrevious: true });
      return { ok: true, config: deps.getConfig(), previousConfig };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle("profile:exportSingle", async (_e, profileId) => {
    const prof = (deps.getConfig().profiles || []).find((p) => p && p.id === profileId);
    if (!prof) return { ok: false, error: msgLocale("Profil introuvable.", "Profile not found.") };
    const res = await dialog.showSaveDialog(deps.getParentWindow(), {
      title: msgLocale(`Exporter le profil « ${prof.name} »`, `Export profile "${prof.name}"`),
      defaultPath: deps.path.join(deps.getDocumentsDir(), `${profileFileSlug(prof)}.kaoluprofile.json`),
      filters: [{ name: msgLocale("Profil Kaolu Ring", "Kaolu Ring Profile"), extensions: ["kaoluprofile.json", "json"] }],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    const outPath = res.filePath.endsWith(".json") ? res.filePath : `${res.filePath}.kaoluprofile.json`;
    const envelope = {
      schema: "kaona-wheel-profile-v1",
      version: deps.defaultConfig.version,
      exportedAt: new Date(now()).toISOString(),
      profile: prof,
    };
    deps.writeTextFile(outPath, JSON.stringify(envelope, null, 2));
    return { ok: true, filePath: outPath };
  });

  ipcMain.handle("profile:importSingle", async () => {
    const refused = refusedWhileWaiting();
    if (refused) return refused;
    const res = await dialog.showOpenDialog(deps.getParentWindow(), {
      title: msgLocale(
        "Importer un profil Kaolu Ring (.kaoluprofile.json)",
        "Import Kaolu Ring profile (.kaoluprofile.json)"
      ),
      properties: ["openFile"],
      filters: [{ name: msgLocale("Profil Kaolu Ring", "Kaolu Ring Profile"), extensions: ["json"] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      let importedProf = buildImportedProfile(deps.readImportedJsonFile(res.filePaths[0]), {
        configGuard,
        msgLocale,
        now,
      });
      if (!importedProf) {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas un profil Kaolu Ring valide.",
            "This JSON file is not a valid Kaolu Ring profile."
          ),
        };
      }
      // Asked before the approval of programs, so that Cancel leaves no trace.
      const sameId = (deps.getConfig().profiles || []).find((p) => p && p.id === importedProf.id);
      if (sameId) {
        // A default profile is never replaced by an import with the same id.
        const choice = sameId.isDefault ? "both" : await askSameProfile(sameId, importedProf);
        if (choice === "cancel") return { ok: false };
        if (choice === "both") importedProf = asSeparateProfile(importedProf, deps.getConfig().profiles, now);
      }
      const question = msgLocale(`Importer le profil « ${importedProf.name} » ?`, `Import profile "${importedProf.name}"?`);
      const bindings = describeAutomaticBindings(importedProf, msgLocale);
      const vetted = await vetSensitive({ profiles: [importedProf] }, [question, ...bindings].join("\n"));
      if (vetted === "cancel") return { ok: false };
      if (vetted === "none" && bindings.length > 0) {
        const confirm = await dialog.showMessageBox(deps.getParentWindow(), {
          type: "question",
          title: APP_NAME,
          message: question,
          detail: bindings.join("\n"),
          buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Importer", "Import")],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (confirm.response !== 1) return { ok: false };
      }
      const previousConfig = photograph();
      const config = deps.getConfig();
      const existingIdx = (config.profiles || []).findIndex((p) => p && p.id === importedProf.id && !p.isDefault);
      if (existingIdx >= 0) config.profiles[existingIdx] = importedProf;
      else config.profiles.push(importedProf);
      if (Array.isArray(config.deletedProfileIds)) {
        config.deletedProfileIds = config.deletedProfileIds.filter((id) => id !== importedProf.id);
      }
      deps.applyConfig();
      return { ok: true, config: deps.getConfig(), previousConfig, profile: importedProf };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });
}

module.exports = {
  DEVICE_ONLY_SETTINGS,
  buildShareableExport,
  normalizeConfigExportPath,
  profileFileSlug,
  buildImportedProfile,
  registerConfigIpc,
};
