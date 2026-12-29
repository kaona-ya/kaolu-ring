// The app was called "Kaona Wheel", then "Kao Wheel" and "Kaolu Wheel". Its settings are taken over at the first start, the
// identifiers that stores, servers and other computers know never change, and names saved
// by earlier versions are still understood. Works in throw-away folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startedDirectly } from "./main-functions.mts";
import { buildAppxManifest } from "./build-msix.mjs";
import { SUPPORTED_LOCALES, trText } from "../src/core/i18n.ts";
import { suiteAppName, withCurrentNames } from "../src/core/suiteNames.ts";

const require = createRequire(import.meta.url);
const brand = require("../electron/brand.json");
const data = require("../electron/user-data.cjs");
const { findSuiteApp, SUITE_EXE_GROUPS } = require("../electron/suite-apps.cjs");

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** An app-data folder as an earlier version leaves it. */
function earlierProfile(appData: string, name: string) {
  const old = path.join(appData, name);
  write(path.join(old, "data", "kaonawheel.config.json"), '{"version":"2"}');
  write(path.join(old, "data", "clipboard-images", "a.png"), "image");
  write(path.join(old, "data", "quit-request"), "setup");
  write(path.join(old, "kaona-session.json"), "session");
  write(path.join(old, "Local State"), "key");
  write(path.join(old, "Local Storage", "leveldb", "000003.log"), "sounds");
  write(path.join(old, "Local Storage", "leveldb", "LOCK"), "");
  write(path.join(old, "GPUCache", "data_0"), "cache");
  write(path.join(old, "lockfile"), "");
  if (name === "Kao Wheel") write(path.join(old, "data", "migrated-from-kaona-wheel.json"), "{}");
  return old;
}

function tree(dir: string, rel = ""): string[] {
  return fs
    .readdirSync(path.join(dir, rel), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? tree(dir, path.join(rel, e.name)) : [path.join(rel, e.name).split(path.sep).join("/")]))
    .sort();
}

const CONFIG = path.join("data", "kaonawheel.config.json");
const HISTORY = path.join("data", "clipboard-history.json");

function checkMigration() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-rename-"));
  const migrate = (appData: string, options = {}) => data.migrateUserData(appData, data.findEarlierData(appData), options);
  try {
    // Nothing to take over: a new user, or earlier folders without settings.
    const fresh = path.join(tmp, "fresh");
    for (const name of brand.earlierNames) fs.mkdirSync(path.join(fresh, name), { recursive: true });
    assert.equal(data.findEarlierData(fresh), null);

    for (const name of [...brand.earlierNames].reverse()) {
      const appData = path.join(tmp, `user of ${name}`);
      const old = earlierProfile(appData, name);
      const before = tree(old);
      assert.deepEqual(data.findEarlierData(appData), { name, dir: old });
      const done = migrate(appData);
      assert.equal(done.status, "migrated");
      assert.equal(done.dir, path.join(appData, "Kaolu Ring"));
      assert.deepEqual(
        tree(done.dir),
        [
          "Local State",
          "Local Storage/leveldb/000003.log",
          "data/clipboard-images/a.png",
          "data/kaonawheel.config.json",
          "data/migrated.json",
          "kaona-session.json",
        ].sort(),
        `${name} : réglages, session, clé et historique copiés, sans les caches ni les verrous`
      );
      assert.equal(JSON.parse(fs.readFileSync(path.join(done.dir, data.MIGRATED_FILE), "utf8")).from, name);
      assert.deepEqual(tree(old), before, "L'ancien dossier reste intact");
      assert.equal(data.findEarlierData(appData), null, "Une seule fois");

      // Later changes in the earlier folder never overwrite the current one.
      write(path.join(done.dir, CONFIG), '{"version":"new"}');
      fs.rmSync(path.join(done.dir, data.MIGRATED_FILE));
      assert.equal(data.findEarlierData(appData), null, "Des réglages déjà présents ne sont jamais remplacés");

      // Full disk in the middle: the earlier folder is used, the next start does it again.
      for (const failing of ["a.png", "kaonawheel.config.json", "marker"]) {
        const place = path.join(tmp, `full-${name}-${failing}`);
        const source = earlierProfile(place, name);
        const full = () => {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        };
        const failingFs = {
          ...fs,
          copyFileSync: (a: string, b: string) => (path.basename(a) === failing ? full() : fs.copyFileSync(a, b)),
          writeFileSync: (f: string, c: string) => (failing === "marker" ? full() : fs.writeFileSync(f, c)),
        };
        const r = migrate(place, { fs: failingFs });
        assert.deepEqual([r.status, r.dir, r.error.code], ["earlier", source, "ENOSPC"], failing);
        assert.equal(data.findEarlierData(place)?.dir, source, `Copie interrompue (${name}, ${failing}) : reprise au lancement suivant`);
        assert.equal(migrate(place).status, "migrated");
      }

      // The clipboard history names its images by full path.
      const images = path.join(done.dir, "data", "clipboard-images");
      const saved = path.join(old, "data", "clipboard-images", "a.png");
      assert.equal(data.rebaseFile(saved, images), path.join(images, "a.png"));
      const elsewhere = path.join(old, "data", "clipboard-images", "missing.png");
      assert.equal(data.rebaseFile(elsewhere, images), elsewhere, "Image non copiée : chemin gardé");
    }

    // Both earlier folders: the settings written last win, then the history, then the most recent name.
    const both = path.join(tmp, "both");
    const kao = earlierProfile(both, "Kao Wheel");
    const kaona = earlierProfile(both, "Kaona Wheel");
    for (const dir of [kao, kaona]) write(path.join(dir, HISTORY), "[]");
    const at = (dir: string, file: string, seconds: number) => fs.utimesSync(path.join(dir, file), seconds, seconds);
    const chosen = (times: [kaoConfig: number, kaoHistory: number, kaonaConfig: number, kaonaHistory: number]) => {
      at(kao, CONFIG, times[0]);
      at(kao, HISTORY, times[1]);
      at(kaona, CONFIG, times[2]);
      at(kaona, HISTORY, times[3]);
      return data.findEarlierData(both).name;
    };
    assert.equal(chosen([2000, 1000, 1000, 9000]), "Kao Wheel", "Derniers réglages sous Kao Wheel");
    assert.equal(chosen([1000, 9000, 2000, 1000]), "Kaona Wheel", "Retour à Kaona Wheel après un essai de Kao Wheel");
    assert.equal(chosen([1000, 1000, 1000, 2000]), "Kaona Wheel", "Mêmes réglages : historique le plus récent");
    assert.equal(chosen([1000, 1000, 1000, 1000]), "Kao Wheel", "Rien ne les départage : nom le plus récent");

    // A third folder, of the latest earlier name: same rule.
    const kaolu = earlierProfile(both, "Kaolu Wheel");
    write(path.join(kaolu, HISTORY), "[]");
    at(kaolu, CONFIG, 1000);
    at(kaolu, HISTORY, 1000);
    assert.equal(chosen([1000, 1000, 1000, 1000]), "Kaolu Wheel", "Rien ne les départage : nom le plus récent");
    assert.equal(chosen([1000, 1000, 2000, 1000]), "Kaona Wheel", "La version publiée a servi en dernier");

    // A "Kao Wheel" folder left by a copy that stopped halfway is not a profile.
    const halfway = path.join(tmp, "halfway");
    const original = earlierProfile(halfway, "Kaona Wheel");
    write(path.join(halfway, "Kao Wheel", "data", "clipboard-images", "a.png"), "image");
    write(path.join(halfway, "Kao Wheel", "kaona-session.json"), "session");
    assert.equal(data.findEarlierData(halfway).dir, original);

    // A session without settings.
    const sessionOnly = path.join(tmp, "session");
    write(path.join(sessionOnly, "Kaona Wheel", "kaona-session.json"), "session");
    assert.equal(migrate(sessionOnly).status, "migrated");
    assert.equal(fs.readFileSync(path.join(sessionOnly, "Kaolu Ring", "kaona-session.json"), "utf8"), "session");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkSuiteApps() {
  const on = (platform: string, files: string[]) => {
    const known = new Set(files.map((f) => path.normalize(f)));
    const fake = { existsSync: (p: string) => [...known].some((k) => k === path.normalize(p) || k.startsWith(path.normalize(p) + path.sep)) };
    return (id: string) => {
      const found = findSuiteApp(id, { platform, home: "/home/user", localAppData: "/local", fs: fake });
      return found && found.split(path.sep).join("/");
    };
  };
  const both = ["/local/Programs/Kaolu Capture/Kaolu Capture.exe", "/local/Programs/Kaona Capture/Kaona Capture.exe"];
  assert.equal(on("win32", both)("kaona-capture"), both[0], "Le nom actuel passe devant");
  assert.equal(on("win32", [both[1]])("kaona-capture"), both[1], "Appli pas encore mise à jour");
  assert.equal(on("win32", ["/local/Programs/Kao Speak/Kao Speak.exe"])("kaona-speech"), "/local/Programs/Kao Speak/Kao Speak.exe");
  assert.equal(on("win32", ["/local/Programs/Kaolu Clip/Kaolu Clip.exe"])("kaona-capture"), "/local/Programs/Kaolu Clip/Kaolu Clip.exe");
  assert.equal(on("linux", ["/usr/bin/kaolu-capture"])("kaona-capture"), "/usr/bin/kaolu-capture");
  const kept = "/local/Programs/Kaona Capture/Kaolu Capture.exe";
  assert.equal(on("win32", [kept])("kaona-capture"), kept, "Mise à jour restée dans son dossier");
  assert.equal(on("win32", ["/local/Kaona Darkroom/kaona-darkroom.exe"])("kaona-darkroom"), "/local/Kaona Darkroom/kaona-darkroom.exe");
  assert.equal(on("win32", ["/local/Kaona Music/kaona-app.exe"])("kaona-music"), "/local/Kaona Music/kaona-app.exe");
  assert.equal(on("darwin", ["/Applications/Kaona Flow.app"])("kaona-speech"), "/Applications/Kaona Flow.app");
  assert.equal(on("linux", ["/usr/bin/kaona-capture"])("kaona-capture"), "/usr/bin/kaona-capture");
  assert.equal(on("linux", ["/usr/bin/kaolu-voice"])("kaona-speech"), "/usr/bin/kaolu-voice");
  assert.equal(on("linux", [])("kaona-capture"), null);
  // A profile saved with the program name of a former version matches the renamed app.
  for (const [saved, now] of [["kaona-darkroom", "kaolu lab"], ["kaona-video", "kaolu player"], ["kao player", "kaolu player"], ["kaona speech", "kaolu voice"]]) {
    assert.ok(SUITE_EXE_GROUPS.some((g: string[]) => g.includes(saved) && g.includes(now)), `${saved} = ${now}`);
  }
}

function checkSavedNames() {
  for (const [saved, shown] of [
    ["Kaona Wheel", "Kaolu Ring"],
    ["Kao Wheel", "Kaolu Ring"],
    ["Kaolu Wheel", "Kaolu Ring"],
    ["Kaona Capture", "Kaolu Capture"],
    ["Kaolu Clip", "Kaolu Capture"],
    ["Kaona Flow", "Kaolu Voice"],
    ["Kaona Speech", "Kaolu Voice"],
    ["Kao Speak", "Kaolu Voice"],
    ["Kaona Lens", "Kaolu Cam"],
    ["Kao Lens", "Kaolu Cam"],
    ["Kaona Player (Video)", "Kaolu Player (Video)"],
    ["Kao Player (Music)", "Kaolu Player (Music)"],
    ["Adobe Suite & Kaona Frame", "Adobe Suite & Kaolu Lab"],
    ["Adobe Suite & Kao Lab", "Adobe Suite & Kaolu Lab"],
    ["Suite Kaona", "Kaolu Suite"],
    ["Kao Suite", "Kaolu Suite"],
    ["Global (MX Master 3 & Kaona)", "Global (MX Master 3 & Kaolu)"],
    ["Global (MX Master 3 & Kao)", "Global (MX Master 3 & Kaolu)"],
    ["Éventail Kao", "Éventail Kaolu"],
    ["Apps Kao en arc", "Apps Kaolu en arc"],
    ["Kaolu Voice", "Kaolu Voice"],
    // The user's own texts.
    ["Notes Kaona 2025", "Notes Kaona 2025"],
    ["Notes Kao 2026", "Notes Kao 2026"],
  ]) {
    assert.equal(withCurrentNames(saved), shown);
  }
  for (const loc of SUPPORTED_LOCALES) {
    for (const saved of ["Kaona Capture", "Kao Clip", "Kaolu Clip"]) {
      assert.equal(trText(loc, saved), trText(loc, "Kaolu Capture"), `Étiquette enregistrée avant le changement de nom (${loc})`);
    }
  }
  assert.equal(suiteAppName("kaona-darkroom"), "Kaolu Lab");
  assert.equal(suiteAppName("other"), "Kaolu Suite");
}

/** Known outside this computer: another value would cut updates, sign-in or the store listing. */
function checkFixedIdentifiers(root: string) {
  const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), "utf8").replace(/\r\n/g, "\n");
  const main = read("electron", "main.cjs");
  const updater = read("electron", "updater.cjs");
  assert.ok(read("electron", "update-signature.cjs").includes('"kaona-wheel-update:v2"'), "Préfixe signé des mises à jour");
  assert.ok(updater.includes("kaona-wheel-update-"), "Dossier de téléchargement connu de l'installeur");
  assert.ok(read("scripts", "publish-release.mjs").includes("/v1/updates/wheel/"), "Adresse des mises à jour");
  assert.ok(read("electron", "kaona-browser-signin.cjs").includes('APP_ID = "kaona-wheel"'), "Connexion au compte");
  assert.ok(main.includes('app.setAppUserModelId("fr.lucasmoreau.kaona.wheel")'), "Identifiant Windows");
  assert.ok(read("scripts", "build-macos-app.sh").includes('CFBundleIdentifier -string "fr.lucasmoreau.kaona.wheel"'), "Identifiant Mac");
  const manifest = buildAppxManifest({ version: "9.9.9" });
  assert.ok(manifest.includes('Name="Kaonaya.KaonaWheel"') && manifest.includes('Application Id="KaonaWheel"') && manifest.includes('TaskId="KaonaWheelStartup"'), "Identité Microsoft Store");
  assert.ok(manifest.includes("<DisplayName>Kaolu Ring</DisplayName>"));

  // safeStorage's key keeps its name; the folder is chosen before the single-instance lock.
  assert.match(main, /\} else \{\n(?:  \/\/.*\n)+  app\.setName\(KEYCHAIN_NAME\);\n  app\.once\("will-finish-launching", \(\) => app\.setName\(APP_NAME\)\);\n\}/, "Trousseau Mac et Linux : même clé");
  assert.equal(data.KEYCHAIN_NAME, "Kaona Wheel", "Nom de la clé du trousseau : celui des versions publiées");
  assert.ok(main.indexOf("const userDataStatus = chooseUserData();") < main.indexOf("const gotLock ="), "Dossier choisi avant le verrou");
  assert.ok(main.includes("clipboardItems = rebaseClipboardImages(items);"), "Images de l'historique retrouvées");
}

function checkPackages(root: string) {
  const read = (f: string) => fs.readFileSync(path.join(root, "scripts", f), "utf8").replace(/\r\n/g, "\n");
  const win = read("build-windows-installer.mjs");
  const nsi = win.slice(win.indexOf("const nsiContent = `"), win.indexOf("fs.writeFileSync(nsiScriptPath")).replaceAll("\\\\", "\\");
  const install = nsi.slice(nsi.indexOf('Section "Kaolu Ring" SecMain'), nsi.indexOf('Section "Uninstall"'));
  const uninstall = nsi.slice(nsi.indexOf('Section "Uninstall"'));

  assert.match(
    nsi,
    /"Software\\Kaolu Ring" "Install_Dir"\s[^]*ReadRegStr \$IsUpdate HKCU "Software\\Kaolu Wheel" "Install_Dir"\s+StrCmp \$IsUpdate "" 0 init_earlier\s+ReadRegStr \$IsUpdate HKCU "Software\\Kao Wheel" "Install_Dir"\s+StrCmp \$IsUpdate "" 0 init_earlier\s+ReadRegStr \$IsUpdate HKCU "Software\\Kaona Wheel" "Install_Dir"\s+StrCmp \$IsUpdate "" init_known\s+init_earlier:\s+StrCmp \$INSTDIR [^\n]+ 0 init_known\s+StrCpy \$INSTDIR \$IsUpdate/,
    "Mise à jour sur place d'une installation sous un ancien nom"
  );
  assert.deepEqual(["\\Kaolu Ring", "\\Kaolu Wheel", "\\Kaona Wheel", "\\Kao Wheel"].map((n) => n.length), [11, 12, 12, 10]);
  assert.match(nsi, /StrCpy \$0 \$INSTDIR "" -11\s+StrCmp \$0 "\\Kaolu Ring" dir_ok\s+StrCpy \$0 \$INSTDIR "" -12\s+StrCmp \$0 "\\Kaolu Wheel" dir_ok\s+StrCmp \$0 "\\Kaona Wheel" dir_ok\s+StrCpy \$0 \$INSTDIR "" -10\s+StrCmp \$0 "\\Kao Wheel" dir_ok\s+Abort/);
  for (const name of [brand.app, ...brand.earlierNames]) {
    assert.ok(nsi.includes(`!insertmacro AskToQuit "${name}"`) && nsi.includes(`ProbeInUse "$INSTDIR\\${name}.exe"`), `Appli ouverte sous le nom ${name}`);
    assert.equal(nsi.split(`Delete "$APPDATA\\${name}\\data\\quit-request"`).length - 1, 2, `Demande d'arrêt retirée : ${name}`);
    assert.ok(uninstall.includes(`RMDir /r "$APPDATA\\${name}"`), "Données supprimées sous tous les noms, si l'utilisateur le demande");
    assert.ok(uninstall.includes(`CurrentVersion\\Run" "${name}"`) && uninstall.includes(`CurrentVersion\\Run" "electron.app.${name}"`));
  }
  for (const name of brand.earlierNames) {
    for (const gone of [`Delete "$INSTDIR\\${name}.exe"`, `Delete "$INSTDIR\\Uninstall ${name}.exe"`, `Delete "$DESKTOP\\${name}.lnk"`, `Delete "$SMPROGRAMS\\${name}\\${name}.lnk"`, `RMDir "$SMPROGRAMS\\${name}"`, `DeleteRegKey HKCU "Software\\${name}"`, `Uninstall\\${name.replace(" ", "")}"`]) {
      assert.ok(install.includes(gone), `Retiré à la mise à jour : ${gone}`);
    }
  }
  for (const scheme of ["kaowheel", "kaoluwheel"]) assert.ok(install.includes(`DeleteRegKey HKCU "Software\\Classes\\${scheme}"`), scheme);
  assert.ok(!/RMDir \/r|APPDATA/.test(install), "L'installation ne touche pas aux données");

  // kaoluring:// opens the app, nothing more: the address is never handed over.
  assert.match(install, /kaoluring\\shell\\open\\command" "" '"\$INSTDIR\\Kaolu Ring\.exe"'/);
  assert.ok(!/"[^"\n]*%1/.test(install));
  const deb = read("build-linux-deb.sh");
  assert.ok(deb.includes("Exec=/usr/bin/kaolu-ring\n") && deb.includes("MimeType=x-scheme-handler/kaoluring;"));
  for (const field of ["Package: kaolu-ring", "Provides: kaolu-wheel, kao-wheel, kaona-wheel", "Conflicts: kaolu-wheel, kao-wheel, kaona-wheel", "Replaces: kaolu-wheel, kao-wheel, kaona-wheel"]) {
    assert.ok(deb.includes(`\n${field}\n`), field);
  }
  for (const command of ["kaolu-wheel", "kao-wheel", "kaona-wheel"]) assert.ok(deb.includes(`ln -s kaolu-ring "$PKGROOT/usr/bin/${command}"`), command);
  assert.ok(read("build-macos-app.sh").includes('"CFBundleURLSchemes":["kaoluring"]'));
}

// Files that must still know an earlier name (folders, programs, labels and search words of former versions), and nothing else.
const KNOWS_EARLIER_NAMES = new Set([
  "electron/brand.json",
  "electron/default-config.cjs",
  "electron/logi-importer.cjs",
  "electron/main.cjs",
  "electron/suite-apps.cjs",
  "electron/updater.cjs",
  "electron/user-data.cjs",
  "native/wheel-hook-linux.py",
  "native/wheel-hook-macos.swift",
  "native/wheel-hook.cs",
  "src/core/actionCatalog.ts",
  "src/core/profileTemplates.ts",
  "src/core/releaseNotes.ts",
  "src/core/suiteNames.ts",
]);
const EARLIER_NAME = /kao(?!lu|na)|kaolu[ _-]?(?:wheel|clip)(?!board)|Kaona (?:Wheel|Flow|Speech|Capture|Frame|Darkroom|Player|Video|Music|Files|PDF|Suite|Studio|OS|ID|Account|Lens|Create|Sample)\b/i;

/** One spelling of every name, in every language: the one of electron/brand.json. */
function checkNames(root: string) {
  const { brand: name, app, slug, fileName, scheme, suite, signIn, account, apps } = brand;
  assert.deepEqual([app, suite, signIn, account.en], [apps.wheel, `${name} Suite`, `${name} ID`, `${name} Account`]);
  assert.deepEqual([slug, fileName, scheme], [app.toLowerCase().replace(" ", "-"), app.replace(" ", ""), app.toLowerCase().replace(" ", "")]);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.deepEqual([pkg.name, pkg.productName, pkg.description], [slug, app, app]);
  assert.ok(fs.readFileSync(path.join(root, "index.html"), "utf8").includes(`<title>${app}</title>`));

  const words = [...new Set([...Object.values<string>(apps), suite, signIn, account.en, `${name} Hub`].map((n) => n.split(" ")[1]))];
  const misspelt = new RegExp(`Kao[L]u|KAOLUN|(?<![\\w-])kaolu (?:${words.join("|")})|Kaolu(?:${words.filter((w) => w !== "Ring" && w !== "Voice").join("|")})\\b`);
  const files = ["electron", "native", "src"].flatMap((dir) => tree(root, dir)).concat("index.html", "README.md", "SECURITY.md", "CONTRIBUTING.md");
  for (const file of files.filter((f) => /\.(cjs|json|py|swift|cs|tsx?|css|js|html|md)$/.test(f) && !f.endsWith(".local.json"))) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const at = (re: RegExp) => `${file} : ${text.split("\n").find((l) => re.test(l))?.trim().slice(0, 160)}`;
    if (!KNOWS_EARLIER_NAMES.has(file)) assert.ok(!EARLIER_NAME.test(text.replace(/Kaona Shared/g, "")), `Ancien nom : ${at(EARLIER_NAME)}`);
    assert.ok(!misspelt.test(text), `Nom mal écrit : ${at(misspelt)}`);
  }
}

export async function checkRename(root: string) {
  checkMigration();
  checkSuiteApps();
  checkSavedNames();
  checkFixedIdentifiers(root);
  checkPackages(root);
  checkNames(root);
  console.log("  ✓ Kaolu Ring : réglages repris de Kaolu Wheel, Kao Wheel et Kaona Wheel, identifiants inchangés, anciens noms reconnus, installeurs");
}

if (startedDirectly(import.meta.url)) {
  await checkRename(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
}
