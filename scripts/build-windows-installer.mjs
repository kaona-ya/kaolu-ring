import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { packAsar } from "./pack-asar.mjs";
import crypto from "node:crypto";
import { flipFuses, FuseVersion, FuseV1Options } from "@electron/fuses";
import { getRawHeader } from "@electron/asar";
import * as ResEdit from "resedit";

const { app: APP_NAME, earlierNames: EARLIER_APP_NAMES } = JSON.parse(
  fs.readFileSync(new URL("../electron/brand.json", import.meta.url), "utf8")
);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const releaseDir = path.resolve(root, "release");
const unpackedDir = path.join(releaseDir, "win-unpacked");
const asarStageDir = path.join(releaseDir, "asar-stage");
const outAsarPath = path.join(unpackedDir, "resources", "app.asar");
const electronDist = path.join(root, "node_modules", "electron", "dist");
const iconIco = path.join(root, "build", "icon.ico");
const rceditBin = path.join(
  root,
  "node_modules",
  "rcedit",
  "bin",
  "rcedit-x64.exe"
);

// A build never touches the Kaolu Ring installed on this PC: it is neither closed nor
// overwritten. --sync, for development: close it and copy the new build over it.
const syncInstalled = process.argv.includes("--sync");

function stopRunningInstances() {
  if (process.platform !== "win32") return;
  if (!syncInstalled) return;
  for (const exeName of [...[APP_NAME, ...EARLIER_APP_NAMES].map((name) => `${name}.exe`), "wheel-hook.exe"]) {
    try {
      execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/F", "/IM", exeName], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Process not running
    }
  }
}

/**
 * Embeds the expected hash of resources/app.asar in the executable, as Electron
 * reads it on Windows when the EnableEmbeddedAsarIntegrityValidation fuse is on:
 * resource type "INTEGRITY", name "ELECTRONASAR", content
 * [{ file, alg, value }] where value is the SHA-256 (hex) of the ASAR header
 * string. Same layout as @electron/packager (src/resedit.ts).
 */
function embedAsarIntegrity(exePath, asarPath) {
  const headerHash = crypto
    .createHash("sha256")
    .update(getRawHeader(asarPath).headerString)
    .digest("hex");
  const integrityList = [{ file: "resources\\app.asar", alg: "SHA256", value: headerHash }];

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
  const res = ResEdit.NtExecutableResource.from(exe);
  const versionInfo = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const languages = versionInfo.length > 0 ? versionInfo[0].getAllLanguagesForStringValues() : [];
  if (languages.length !== 1) {
    throw new Error(`embedAsarIntegrity: expected exactly one VersionInfo language, found ${languages.length}`);
  }
  res.entries = res.entries.filter((e) => !(e.type === "INTEGRITY" && e.id === "ELECTRONASAR"));
  res.entries.push({
    type: "INTEGRITY",
    id: "ELECTRONASAR",
    bin: Buffer.from(JSON.stringify(integrityList), "utf-8"),
    lang: languages[0].lang,
    codepage: languages[0].codepage,
  });
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  return headerHash;
}

function stampExeWithIcon(exePath, version, origFilename = `${APP_NAME}.exe`) {
  if (!fs.existsSync(rceditBin) || !fs.existsSync(exePath)) return;
  execFileSync(
    rceditBin,
    [
      exePath,
      "--set-icon",
      iconIco,
      "--set-version-string",
      "ProductName",
      APP_NAME,
      "--set-version-string",
      "FileDescription",
      APP_NAME,
      "--set-version-string",
      "CompanyName",
      "Kaonaya",
      "--set-version-string",
      "LegalCopyright",
      "Copyright © 2026 Kaonaya",
      "--set-version-string",
      "OriginalFilename",
      origFilename,
      "--set-file-version",
      version,
      "--set-product-version",
      version,
    ],
    { windowsHide: true }
  );
}

/** Writes electron/native-integrity.json ({ "wheel-hook.exe": "<sha256>" }) into the staged app. */
export function writeNativeIntegrity(stageElectronDir, hookExePath) {
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(hookExePath)).digest("hex");
  fs.writeFileSync(
    path.join(stageElectronDir, "native-integrity.json"),
    JSON.stringify({ "wheel-hook.exe": sha256 }, null, 2) + "\n",
    "utf8"
  );
  return sha256;
}

/**
 * Builds the ready-to-run Windows app folder (Electron runtime renamed to
 * Kaolu Ring.exe, resources/app.asar + app.asar.unpacked, icon and version
 * info, embedded asar integrity, fuses) in `appDir`.
 *
 * Shared by the NSIS installer (release/win-unpacked) and the Microsoft Store
 * package (scripts/build-msix.mjs, release/msix/app). With `forStore`, nothing
 * outside `appDir` is touched: no running instance is stopped, and the dev
 * copies (node_modules/electron, native/wheel-hook.exe) are left as they are.
 */
export async function stageWindowsApp(appDir = unpackedDir, { forStore = false } = {}) {
  const unpackedDir = appDir;
  const asarStageDir = path.join(path.dirname(appDir), `${path.basename(appDir)}-asar-stage`);
  const outAsarPath = path.join(appDir, "resources", "app.asar");
  fs.rmSync(unpackedDir, { recursive: true, force: true });
  fs.mkdirSync(unpackedDir, { recursive: true });

  // Copy Electron runtime
  fs.cpSync(electronDist, unpackedDir, { recursive: true });

  // Remove any leftover renamed exe before renaming electron.exe
  const extraCopy = path.join(unpackedDir, `${APP_NAME}.exe`);
  if (fs.existsSync(extraCopy)) {
    fs.rmSync(extraCopy, { force: true });
  }

  // Remove default_app.asar so Electron loads resources/app.asar directly
  const defaultAsar = path.join(unpackedDir, "resources", "default_app.asar");
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8")
  );

  // Stage clean production application bundle (zero .cs/.swift source files)
  fs.rmSync(asarStageDir, { recursive: true, force: true });
  fs.mkdirSync(asarStageDir, { recursive: true });
  fs.cpSync(path.join(root, "dist"), path.join(asarStageDir, "dist"), {
    recursive: true,
  });
  fs.cpSync(
    path.join(root, "electron"),
    path.join(asarStageDir, "electron"),
    { recursive: true }
  );

  // Copy compiled Win32 hook binary ONLY (never bundle raw C# source)
  const stageNativeDir = path.join(asarStageDir, "native");
  fs.mkdirSync(stageNativeDir, { recursive: true });
  const stageHookExe = path.join(stageNativeDir, "wheel-hook.exe");
  fs.copyFileSync(path.join(root, "native", "wheel-hook.exe"), stageHookExe);

  // Copy icons
  fs.mkdirSync(path.join(asarStageDir, "build"), { recursive: true });
  fs.copyFileSync(iconIco, path.join(asarStageDir, "build", "icon.ico"));
  fs.copyFileSync(
    path.join(root, "build", "icon.png"),
    path.join(asarStageDir, "build", "icon.png")
  );

  const prodPkg = {
    name: pkg.name,
    productName: APP_NAME,
    version: pkg.version,
    description: pkg.description,
    author: pkg.author,
    main: "electron/main.cjs",
  };
  fs.writeFileSync(
    path.join(asarStageDir, "package.json"),
    JSON.stringify(prodPkg, null, 2),
    "utf8"
  );

  // Rename electron.exe -> Kaolu Ring.exe and stamp official icon & metadata via rcedit-x64.exe
  const oldExe = path.join(unpackedDir, "electron.exe");
  const newExe = path.join(unpackedDir, `${APP_NAME}.exe`);
  fs.renameSync(oldExe, newExe);

  console.log(
    "2. Application de l’icône officielle Kaolu Ring (Aura Turquoise Boréale) & empaquetage ASAR..."
  );
  stampExeWithIcon(newExe, pkg.version);
  try {
    stampExeWithIcon(stageHookExe, pkg.version, "wheel-hook.exe");
    if (!forStore) stampExeWithIcon(path.join(root, "native", "wheel-hook.exe"), pkg.version, "wheel-hook.exe");
  } catch {}

  // SHA-256 of the daemon as shipped (after rcedit), written inside app.asar
  // (electron/ is packed, native/ is not): an elevated Wheel refuses to start a
  // wheel-hook.exe that no longer matches (electron/elevation-guard.cjs).
  writeNativeIntegrity(path.join(asarStageDir, "electron"), stageHookExe);

  // Pack resources/app.asar + resources/app.asar.unpacked (native/ & build/)
  packAsar({
    srcDir: asarStageDir,
    outAsarPath,
    unpackPrefixes: ["native/", "build/"],
  });
  fs.rmSync(asarStageDir, { recursive: true, force: true });

  // Expected hash of app.asar, embedded in the exe (after rcedit, before fuses).
  const asarHeaderHash = embedAsarIntegrity(newExe, outAsarPath);
  console.log("   Intégrité app.asar (SHA-256 de l’en-tête) :", asarHeaderHash);

  // Electron fuses, on the shipped copy only (never on node_modules/electron,
  // which `npm start` and `npm run dev` use):
  //  - no ELECTRON_RUN_AS_NODE, NODE_OPTIONS or --inspect: the app cannot be
  //    turned into a generic Node.js runner;
  //  - the app is only ever loaded from resources/app.asar, and Electron
  //    refuses to start if that archive's header no longer matches the hash
  //    embedded above (file contents are checked block by block on read).
  await flipFuses(newExe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  });

  // Stamp dev executable in node_modules/electron/dist as well
  if (!forStore) {
    try {
      stampExeWithIcon(path.join(electronDist, "electron.exe"), pkg.version);
    } catch {}
  }

  return { pkg, exePath: newExe, asarHeaderHash };
}

async function main() {
  stopRunningInstances();

  console.log("1. Préparation de release/win-unpacked...");
  const { pkg, exePath: newExe } = await stageWindowsApp(unpackedDir);

  // Compile Windows NSIS Setup Installer if makensis is present
  const makensisCandidates = [
    path.join(os.homedir(), "AppData", "Local", "tauri", "NSIS", "makensis.exe"),
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ];
  const makensis = makensisCandidates.find((p) => fs.existsSync(p));

  const setupExePath = path.join(
    releaseDir,
    `${APP_NAME}_${pkg.version}_x64-setup.exe`
  );

  if (makensis) {
    console.log("3. Compilation de l’installeur Windows NSIS :", setupExePath);
    const nsiScriptPath = path.join(releaseDir, "installer.nsi");

    // The uninstaller removes exactly what the installer wrote, file by file,
    // then the folders if they are empty. It never deletes a folder recursively:
    // whatever else lives in the chosen directory is left untouched.
    const nsisPath = (rel) => rel.split(path.sep).join("\\").replace(/\$/g, "$$$$");
    const uninstallFiles = [];
    const uninstallDirs = [];
    const walkInstalled = (dir, rel) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const childRel = rel ? path.join(rel, entry.name) : entry.name;
        if (entry.isDirectory()) {
          walkInstalled(path.join(dir, entry.name), childRel);
          uninstallDirs.push(childRel);
        } else {
          uninstallFiles.push(childRel);
        }
      }
    };
    walkInstalled(unpackedDir, "");
    const uninstallLines = [
      ...uninstallFiles.map((rel) => `  Delete "$INSTDIR\\${nsisPath(rel)}"`),
      `  Delete "$INSTDIR\\resources\\install-locale.json"`,
      `  Delete "$INSTDIR\\Uninstall Kaolu Ring.exe"`,
      ...uninstallDirs.map((rel) => `  RMDir "$INSTDIR\\${nsisPath(rel)}"`),
      `  RMDir "$INSTDIR"`,
    ].join("\n");

    const nsiContent = `
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Kaolu Ring"
OutFile "${setupExePath.replace(/\\/g, "\\\\")}"
InstallDir "$LOCALAPPDATA\\Programs\\Kaolu Ring"
InstallDirRegKey HKCU "Software\\Kaolu Ring" "Install_Dir"
RequestExecutionLevel user

VIProductVersion "${pkg.version}.0"
VIAddVersionKey /LANG=0 "ProductName" "Kaolu Ring"
VIAddVersionKey /LANG=0 "CompanyName" "Kaonaya"
VIAddVersionKey /LANG=0 "LegalCopyright" "Copyright © 2026 Kaonaya"
VIAddVersionKey /LANG=0 "FileDescription" "Kaolu Ring Setup"
VIAddVersionKey /LANG=0 "FileVersion" "${pkg.version}"
VIAddVersionKey /LANG=0 "ProductVersion" "${pkg.version}"

!define MUI_ICON "${iconIco.replace(/\\/g, "\\\\")}"
!define MUI_UNICON "${iconIco.replace(/\\/g, "\\\\")}"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
; On a first
; install "Run Kaolu Ring" is unchecked (the app starts global mouse/keyboard hooks and
; several processes); it stays checked for an update, which closes Kaolu Ring first.
; In silent mode (/S) this page does not exist: nothing is launched, except after an
; update asked from the app itself (/REOPEN).
Var IsUpdate
Var Reopen

; Clean stop, no process is ever killed.
; 1. Ask a running Kaolu Ring to quit by itself: it watches for this request file.
; 2. Wait until its executables are no longer in use (an .exe that runs cannot be opened for writing).
; 3. Still in use after 15 s (older version, or busy): ask the user to quit it; in silent mode, give up
;    (/S alone). An update asked from the app always asks: it never stops without a word.
!macro ProbeInUse FILE ID
  IfFileExists "\${FILE}" 0 probe_free_\${ID}
  ClearErrors
  FileOpen $R0 "\${FILE}" a
  IfErrors wac_busy
  FileClose $R0
  probe_free_\${ID}:
!macroend

; The app watches its own data folder: "Kaolu Wheel", "Kao Wheel" and "Kaona Wheel" are those of its earlier names.
!macro AskToQuit NAME ID
  IfFileExists "$APPDATA\\\${NAME}\\data\\*.*" 0 ask_none_\${ID}
    FileOpen $R0 "$APPDATA\\\${NAME}\\data\\quit-request" w
    FileWrite $R0 "setup"
    FileClose $R0
  ask_none_\${ID}:
!macroend

!macro WaitAppClosed
  !insertmacro AskToQuit "Kaolu Ring" new
  !insertmacro AskToQuit "Kaolu Wheel" kaolu
  !insertmacro AskToQuit "Kao Wheel" kao
  !insertmacro AskToQuit "Kaona Wheel" kaona
  wac_start:
  StrCpy $R1 0
  wac_probe:
    !insertmacro ProbeInUse "$INSTDIR\\Kaolu Ring.exe" app
    !insertmacro ProbeInUse "$INSTDIR\\Kaolu Wheel.exe" kaoluapp
    !insertmacro ProbeInUse "$INSTDIR\\Kao Wheel.exe" kaoapp
    !insertmacro ProbeInUse "$INSTDIR\\Kaona Wheel.exe" kaonaapp
    !insertmacro ProbeInUse "$INSTDIR\\resources\\app.asar.unpacked\\native\\wheel-hook.exe" hook
    !insertmacro ProbeInUse "$INSTDIR\\resources\\app\\native\\wheel-hook.exe" oldhook
    Goto wac_free
  wac_busy:
    IntOp $R1 $R1 + 1
    IntCmp $R1 30 wac_ask 0 wac_ask
    Sleep 500
    Goto wac_probe
  wac_ask:
    StrCmp $Reopen "1" wac_box
    IfSilent wac_giveup
    wac_box:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Kaolu Ring est encore ouvert. Quittez-le depuis son icône près de l'horloge (clic droit, Quitter Kaolu Ring), puis cliquez sur Réessayer.$\\r$\\n$\\r$\\nKaolu Ring is still running. Quit it from its icon next to the clock (right-click, Quit Kaolu Ring), then click Retry." IDRETRY wac_start
  wac_giveup:
    Delete "$APPDATA\\Kaolu Ring\\data\\quit-request"
    Delete "$APPDATA\\Kaolu Wheel\\data\\quit-request"
    Delete "$APPDATA\\Kao Wheel\\data\\quit-request"
    Delete "$APPDATA\\Kaona Wheel\\data\\quit-request"
    SetErrorLevel 2
    Abort "Kaolu Ring is still running."
  wac_free:
  Delete "$APPDATA\\Kaolu Ring\\data\\quit-request"
  Delete "$APPDATA\\Kaolu Wheel\\data\\quit-request"
  Delete "$APPDATA\\Kao Wheel\\data\\quit-request"
  Delete "$APPDATA\\Kaona Wheel\\data\\quit-request"
!macroend
!define MUI_FINISHPAGE_RUN "$INSTDIR\\Kaolu Ring.exe"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; English first = default fallback language; NSIS auto-detects OS language among all 15 supported locales
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "French"
!insertmacro MUI_LANGUAGE "Spanish"
!insertmacro MUI_LANGUAGE "German"
!insertmacro MUI_LANGUAGE "Italian"
!insertmacro MUI_LANGUAGE "Portuguese"
!insertmacro MUI_LANGUAGE "Dutch"
!insertmacro MUI_LANGUAGE "Polish"
!insertmacro MUI_LANGUAGE "Turkish"
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "Swedish"
!insertmacro MUI_LANGUAGE "Japanese"
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ; An existing install (its folder is recorded before any file is copied) means an update.
  ReadRegStr $IsUpdate HKCU "Software\\Kaolu Ring" "Install_Dir"
  ; Installed under an earlier name: updated in place, unless a folder was asked for (/D=).
  StrCmp $IsUpdate "" 0 init_known
    ReadRegStr $IsUpdate HKCU "Software\\Kaolu Wheel" "Install_Dir"
    StrCmp $IsUpdate "" 0 init_earlier
    ReadRegStr $IsUpdate HKCU "Software\\Kao Wheel" "Install_Dir"
    StrCmp $IsUpdate "" 0 init_earlier
    ReadRegStr $IsUpdate HKCU "Software\\Kaona Wheel" "Install_Dir"
    StrCmp $IsUpdate "" init_known
  init_earlier:
    StrCmp $INSTDIR "$LOCALAPPDATA\\Programs\\Kaolu Ring" 0 init_known
      StrCpy $INSTDIR $IsUpdate
  init_known:
  ; Update asked from the app: no page, and the app opens again at the end.
  ClearErrors
  \${GetOptions} "$CMDLINE" "/REOPEN" $0
  IfErrors 0 init_update
  ; Up to 2.8.0 the app opens the setup it downloaded without any option. It is known by its
  ; folder, "kaona-wheel-update-" and six random characters (19 = length of that name).
  \${GetFileName} "$EXEDIR" $0
  StrCpy $0 $0 19
  StrCmp $0 "kaona-wheel-update-" 0 init_done
  init_update:
    StrCpy $Reopen "1"
    SetSilent silent
  init_done:
  ; No language window (no LangDLL.dll written to %TEMP%): NSIS picks the language of the
  ; system among those below, English otherwise.
FunctionEnd

Function FinishShow
  StrCmp $IsUpdate "" 0 +2
    SendMessage $mui.FinishPage.Run 0x00F1 0 0 ; BM_SETCHECK, BST_UNCHECKED
FunctionEnd

; The install folder must be a dedicated "Kaolu Ring" folder (11 = length of "\\Kaolu Ring"),
; or the folder of an earlier install: "Kaolu Wheel" and "Kaona Wheel" (12) or "Kao Wheel" (10).
Function .onVerifyInstDir
  StrCpy $0 $INSTDIR "" -11
  StrCmp $0 "\\Kaolu Ring" dir_ok
  StrCpy $0 $INSTDIR "" -12
  StrCmp $0 "\\Kaolu Wheel" dir_ok
  StrCmp $0 "\\Kaona Wheel" dir_ok
  StrCpy $0 $INSTDIR "" -10
  StrCmp $0 "\\Kao Wheel" dir_ok
    Abort
  dir_ok:
FunctionEnd

Section "Kaolu Ring" SecMain
  !insertmacro WaitAppClosed
  SetOutPath "$INSTDIR"
  File /r "${unpackedDir.replace(/\\/g, "\\\\")}\\*.*"
  ; Program, shortcuts and registry entries of the earlier names.
  Delete "$INSTDIR\\Kaolu Wheel.exe"
  Delete "$INSTDIR\\Uninstall Kaolu Wheel.exe"
  Delete "$DESKTOP\\Kaolu Wheel.lnk"
  Delete "$SMPROGRAMS\\Kaolu Wheel\\Kaolu Wheel.lnk"
  RMDir "$SMPROGRAMS\\Kaolu Wheel"
  DeleteRegKey HKCU "Software\\Kaolu Wheel"
  DeleteRegKey HKCU "Software\\Classes\\kaoluwheel"
  Delete "$INSTDIR\\Kao Wheel.exe"
  Delete "$INSTDIR\\Uninstall Kao Wheel.exe"
  Delete "$DESKTOP\\Kao Wheel.lnk"
  Delete "$SMPROGRAMS\\Kao Wheel\\Kao Wheel.lnk"
  RMDir "$SMPROGRAMS\\Kao Wheel"
  DeleteRegKey HKCU "Software\\Kao Wheel"
  DeleteRegKey HKCU "Software\\Classes\\kaowheel"
  Delete "$INSTDIR\\Kaona Wheel.exe"
  Delete "$INSTDIR\\Uninstall Kaona Wheel.exe"
  Delete "$DESKTOP\\Kaona Wheel.lnk"
  Delete "$SMPROGRAMS\\Kaona Wheel\\Kaona Wheel.lnk"
  RMDir "$SMPROGRAMS\\Kaona Wheel"
  DeleteRegKey HKCU "Software\\Kaona Wheel"

  ; Persist detected/chosen installer language into resources/app/install-locale.json
  StrCpy $0 "en"
  StrCmp $LANGUAGE \${LANG_FRENCH} 0 +2
    StrCpy $0 "fr"
  StrCmp $LANGUAGE \${LANG_SPANISH} 0 +2
    StrCpy $0 "es"
  StrCmp $LANGUAGE \${LANG_GERMAN} 0 +2
    StrCpy $0 "de"
  StrCmp $LANGUAGE \${LANG_ITALIAN} 0 +2
    StrCpy $0 "it"
  StrCmp $LANGUAGE \${LANG_PORTUGUESE} 0 +2
    StrCpy $0 "pt"
  StrCmp $LANGUAGE \${LANG_DUTCH} 0 +2
    StrCpy $0 "nl"
  StrCmp $LANGUAGE \${LANG_POLISH} 0 +2
    StrCpy $0 "pl"
  StrCmp $LANGUAGE \${LANG_TURKISH} 0 +2
    StrCpy $0 "tr"
  StrCmp $LANGUAGE \${LANG_RUSSIAN} 0 +2
    StrCpy $0 "ru"
  StrCmp $LANGUAGE \${LANG_ARABIC} 0 +2
    StrCpy $0 "ar"
  StrCmp $LANGUAGE \${LANG_SWEDISH} 0 +2
    StrCpy $0 "sv"
  StrCmp $LANGUAGE \${LANG_JAPANESE} 0 +2
    StrCpy $0 "ja"
  StrCmp $LANGUAGE \${LANG_KOREAN} 0 +2
    StrCpy $0 "ko"
  StrCmp $LANGUAGE \${LANG_SIMPCHINESE} 0 +2
    StrCpy $0 "zh"

  FileOpen $1 "$INSTDIR\\resources\\install-locale.json" w
  FileWrite $1 '{"locale":"$0"}'
  FileClose $1

  WriteRegStr HKCU "Software\\Kaolu Ring" "Install_Dir" "$INSTDIR"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluWheel"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoWheel"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Kaona Wheel"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaonaWheel"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "DisplayName" "Kaolu Ring"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "Publisher" "Kaonaya"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "DisplayIcon" "$INSTDIR\\Kaolu Ring.exe,0"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "DisplayVersion" "${pkg.version}"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "UninstallString" '"$INSTDIR\\Uninstall Kaolu Ring.exe"'
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "QuietUninstallString" '"$INSTDIR\\Uninstall Kaolu Ring.exe" /S'
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "NoModify" 1
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing" "NoRepair" 1

  WriteUninstaller "$INSTDIR\\Uninstall Kaolu Ring.exe"

  ; kaoluring:// opens the app. The address itself is not passed on: there is no %1.
  WriteRegStr HKCU "Software\\Classes\\kaoluring" "" "URL:Kaolu Ring"
  WriteRegStr HKCU "Software\\Classes\\kaoluring" "URL Protocol" ""
  WriteRegStr HKCU "Software\\Classes\\kaoluring\\DefaultIcon" "" "$INSTDIR\\Kaolu Ring.exe,0"
  WriteRegStr HKCU "Software\\Classes\\kaoluring\\shell\\open\\command" "" '"$INSTDIR\\Kaolu Ring.exe"'

  CreateDirectory "$SMPROGRAMS\\Kaolu Ring"
  CreateShortcut "$SMPROGRAMS\\Kaolu Ring\\Kaolu Ring.lnk" "$INSTDIR\\Kaolu Ring.exe" "" "$INSTDIR\\Kaolu Ring.exe" 0
  CreateShortcut "$DESKTOP\\Kaolu Ring.lnk" "$INSTDIR\\Kaolu Ring.exe" "" "$INSTDIR\\Kaolu Ring.exe" 0

  StrCmp $Reopen "1" 0 +2
    Exec '"$INSTDIR\\Kaolu Ring.exe"'
SectionEnd

Section "Uninstall"
  !insertmacro WaitAppClosed
  ; User data (settings, Kaolu Account session, clipboard history) is kept unless the user asks.
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Supprimer aussi vos réglages, votre session du compte Kaolu et l'historique du presse-papiers ?$\\r$\\nAlso delete your settings, Kaolu Account session and clipboard history?" /SD IDNO IDNO keepUserData
    RMDir /r "$APPDATA\\Kaolu Ring"
    RMDir /r "$APPDATA\\Kaolu Wheel"
    RMDir /r "$APPDATA\\Kao Wheel"
    RMDir /r "$APPDATA\\Kaona Wheel"
  keepUserData:
  Delete "$DESKTOP\\Kaolu Ring.lnk"
  Delete "$SMPROGRAMS\\Kaolu Ring\\Kaolu Ring.lnk"
  RMDir "$SMPROGRAMS\\Kaolu Ring"
${uninstallLines}
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "electron.app.Kaolu Ring"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Kaolu Ring"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "electron.app.Kaolu Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Kaolu Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "electron.app.Kao Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Kao Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "electron.app.Kaona Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Kaona Wheel"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "fr.lucasmoreau.kaona.wheel"
  DeleteRegKey HKCU "Software\\Classes\\kaoluring"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KaoluRing"
  DeleteRegKey HKCU "Software\\Kaolu Ring"
SectionEnd
`;
    // BOM obligatoire : sans lui, NSIS lit le script en ANSI malgré « Unicode true » (accents cassés dans les boîtes).
    fs.writeFileSync(nsiScriptPath, "﻿" + nsiContent, "utf8");
    execFileSync(makensis, ["/V2", nsiScriptPath], { stdio: "inherit" });
    console.log("✓ Installeur Windows créé avec succès :", setupExePath);
  }

  // Sync Kaolu Ring.exe + resources/app.asar (+ app.asar.unpacked) to %LOCALAPPDATA%\Programs\Kaolu Ring if installed.
  // Only with --sync: otherwise the installed app stays as the installer left it.
  if (!syncInstalled) {
    console.log("Installation locale laissée telle quelle.");
  } else {
    try {
      const installedRootDir = path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "Programs",
        APP_NAME
      );
      const installedResourcesDir = path.join(installedRootDir, "resources");
      if (fs.existsSync(installedResourcesDir)) {
        fs.rmSync(path.join(installedResourcesDir, "app"), { recursive: true, force: true });
        fs.rmSync(path.join(installedResourcesDir, "app.asar"), { force: true });
        fs.rmSync(path.join(installedResourcesDir, "app.asar.unpacked"), {
          recursive: true,
          force: true,
        });
        // Sync entire Electron runtime (V8 snapshots, DLLs, icudtl, locales) + app.asar
        fs.cpSync(unpackedDir, installedRootDir, { recursive: true, force: true });
        console.log("✓ Synchronisé (ASAR + Runtime Electron) avec l’installation locale :", installedRootDir);
      }
    } catch (syncErr) {
      console.warn("Synchronisation locale ignorée :", syncErr?.message || syncErr);
    }
  }

  console.log("✓ Application autonome créée :", newExe);
}

// Run only as `node scripts/build-windows-installer.mjs`, not when build-msix.mjs imports stageWindowsApp.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
