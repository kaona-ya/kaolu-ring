// The app's data folder (settings, clipboard history, account session).
//
// The folder is named after the app, which has had other names (`earlierNames` in brand.json).
// The first start that finds no settings under the current name copies the folder of an earlier
// name, without its caches. The earlier folders are only read: they stay where they are, as a
// backup. When the copy cannot be completed, the app keeps working on the earlier folder and
// tries again at the next start.
//
// No dependency on Electron: the caller injects the paths (tested in scripts/check-rename.mts).
const nodeFs = require("node:fs");
const path = require("node:path");
const brand = require("./brand.json");

const APP_NAME = brand.app;
/** Most recent first. */
const EARLIER_APP_NAMES = brand.earlierNames;
/**
 * safeStorage names its key after the app, in the macOS Keychain and in the Linux secret store.
 * This is the name that key was created with. It never follows the app's name: with another one,
 * saved sessions and clipboard histories could no longer be decrypted.
 */
const KEYCHAIN_NAME = "Kaona Wheel";
const CONFIG_FILE = path.join("data", "kaonawheel.config.json");
const SESSION_FILE = "kaona-session.json";
const HISTORY_FILE = path.join("data", "clipboard-history.json");
/** Written last: the copy is complete. */
const MIGRATED_FILE = path.join("data", "migrated.json");
/** The same, as an earlier version wrote it in its own folder. */
const EARLIER_MIGRATED_FILE = path.join("data", "migrated-from-kaona-wheel.json");

// Rebuilt by Chromium, tied to a running process, or about the source folder: never copied.
const SKIPPED = new Set(
  [
    "Cache",
    "Code Cache",
    "GPUCache",
    "GPUPersistentCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GrShaderCache",
    "GraphiteDawnCache",
    "ShaderCache",
    "Crashpad",
    "blob_storage",
    "DevToolsActivePort",
    "lockfile",
    "LOCK",
    "SingletonLock",
    "SingletonCookie",
    "SingletonSocket",
    "quit-request",
    path.basename(MIGRATED_FILE),
    path.basename(EARLIER_MIGRATED_FILE),
  ].map((n) => n.toLowerCase())
);

function isDirectory(p, fs) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** When the file was last written; 0 without it. */
function writtenAt(p, fs) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function copyFolder(from, to, fs, skipFile) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(from)) {
    if (SKIPPED.has(name.toLowerCase())) continue;
    const source = path.join(from, name);
    if (source === skipFile) continue;
    let st;
    try {
      st = fs.statSync(source);
    } catch (err) {
      if (err && err.code === "ENOENT") continue; // removed meanwhile, or a dangling link
      throw err;
    }
    if (st.isDirectory()) copyFolder(source, path.join(to, name), fs, skipFile);
    else if (st.isFile()) fs.copyFileSync(source, path.join(to, name));
  }
}

/** { current, earlier: [{ name, dir }] }, most recent name first. */
function userDataFolders(appDataDir) {
  return {
    current: path.join(appDataDir, APP_NAME),
    earlier: EARLIER_APP_NAMES.map((name) => ({ name, dir: path.join(appDataDir, name) })),
  };
}

/** The settings are there, or a copy that found none was completed. */
function isInUse(dir, fs) {
  return [CONFIG_FILE, MIGRATED_FILE, EARLIER_MIGRATED_FILE].some((f) => fs.existsSync(path.join(dir, f)));
}

/**
 * The earlier folder to copy, { name, dir }, or null: nothing to take over, or settings already
 * there under the current name. With several, the one whose settings, then history, were
 * written last; the most recent name when nothing tells them apart.
 */
function findEarlierData(appDataDir, { fs = nodeFs } = {}) {
  const { current, earlier } = userDataFolders(appDataDir);
  if (isInUse(current, fs)) return null;
  const oldest = earlier[earlier.length - 1];
  const age = ({ dir }) => [CONFIG_FILE, HISTORY_FILE].map((f) => writtenAt(path.join(dir, f), fs));
  return (
    earlier
      .filter((folder) => {
        if (isInUse(folder.dir, fs)) return true;
        // Only the oldest name was never the target of a copy: under another one, a folder
        // without settings is a copy that stopped halfway.
        if (folder !== oldest) return false;
        return isDirectory(path.join(folder.dir, "data"), fs) || fs.existsSync(path.join(folder.dir, SESSION_FILE));
      })
      .map((folder) => ({ folder, age: age(folder) }))
      .sort((a, b) => b.age[0] - a.age[0] || b.age[1] - a.age[1])
      .map(({ folder }) => folder)[0] || null
  );
}

/**
 * Copies `source` ({ name, dir }, from findEarlierData). The settings file goes last but one: an
 * interrupted copy leaves none behind, so the next start does it again from the beginning.
 * Returns { dir, status }: "migrated", or "earlier" (use the earlier folder for now) with `error`.
 */
function migrateUserData(appDataDir, source, { fs = nodeFs, now = Date.now } = {}) {
  const { current } = userDataFolders(appDataDir);
  try {
    const config = path.join(source.dir, CONFIG_FILE);
    copyFolder(source.dir, current, fs, config);
    fs.mkdirSync(path.join(current, "data"), { recursive: true });
    if (fs.existsSync(config)) {
      const target = path.join(current, CONFIG_FILE);
      fs.copyFileSync(config, `${target}.partial`);
      fs.renameSync(`${target}.partial`, target);
    }
    const done = { from: source.name, at: new Date(now()).toISOString() };
    fs.writeFileSync(path.join(current, MIGRATED_FILE), JSON.stringify(done) + "\n");
    return { dir: current, status: "migrated" };
  } catch (error) {
    // Without this, a settings file already copied would pass for a finished copy.
    try {
      fs.rmSync(path.join(current, CONFIG_FILE), { force: true });
    } catch {}
    return { dir: source.dir, status: "earlier", error };
  }
}

/**
 * The file `savedPath` names, in `dir` when it is there. The clipboard history holds full
 * paths: after the copy they still name the earlier folder.
 */
function rebaseFile(savedPath, dir, { fs = nodeFs } = {}) {
  if (!savedPath) return savedPath;
  const here = path.join(dir, path.basename(String(savedPath)));
  return here !== savedPath && fs.existsSync(here) ? here : savedPath;
}

module.exports = {
  APP_NAME,
  EARLIER_APP_NAMES,
  KEYCHAIN_NAME,
  CONFIG_FILE,
  MIGRATED_FILE,
  userDataFolders,
  findEarlierData,
  migrateUserData,
  rebaseFile,
};
