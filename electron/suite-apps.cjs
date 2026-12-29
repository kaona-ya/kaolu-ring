// Where the other apps of the suite are installed. Each app is known by its current name and by its
// earlier ones: an update may keep the folder it was installed in, so every folder name is
// tried with every program name.
const nodeFs = require("node:fs");
const path = require("node:path");
const { apps } = require("./brand.json");

/** By app id: `names` (folders, bundles, programs) and `commands` (programs, Linux packages), current name first. */
const SUITE_APPS = {
  "kaona-capture": { names: [apps.clip, "Kaolu Clip", "Kao Clip", "Kaona Capture"], commands: ["kaolu-capture", "kaolu-clip", "kao-clip", "kaona-capture"] },
  "kaona-speech": {
    names: [apps.voice, "Kao Speak", "Kaona Flow", "Kaona Speech"],
    commands: ["kaolu-voice", "kao-speak", "kaona-flow", "kaona-speech"],
  },
  "kaona-darkroom": {
    names: [apps.lab, "Kao Lab", "Kaona Frame", "Kaona Darkroom"],
    commands: ["kaolu-lab", "kao-lab", "kaona-frame", "kaona-darkroom"],
  },
  "kaona-video": {
    names: [apps.player, "Kao Player", "Kaona Player", "Kaona Video"],
    commands: ["kaolu-player", "kao-player", "kaona-player", "kaona-video"],
  },
  "kaona-music": {
    names: [apps.player, "Kao Player", "Kaona Player", "Kaona Music", "Kaona"],
    commands: ["kaolu-player", "kao-player", "kaona-player", "kaona-music", "kaona-app"],
  },
  "kaona-sample": { names: ["Kaona Sample"], commands: ["kaona-sample"] },
  "kaona-pdf": { names: [apps.files, "Kao Files", "Kaona Files", "Kaona PDF"], commands: ["kaolu-files", "kao-files", "kaona-files", "kaona-pdf"] },
  "kaona-create": { names: ["Kaona Create"], commands: ["kaona-create"] },
};

/** Path of an installed app, or null. The program itself; on a Mac, its .app bundle. */
function findSuiteApp(id, { platform, home, localAppData, fs = nodeFs }) {
  const app = SUITE_APPS[id];
  if (!app) return null;
  const { names, commands } = app;
  const first = (paths) => paths.find((p) => fs.existsSync(p)) || null;
  if (platform === "win32") {
    const programs = [...names, ...commands];
    for (const root of [path.join(localAppData, "Programs"), localAppData]) {
      for (const dir of names.map((n) => path.join(root, n))) {
        const found = fs.existsSync(dir) && first(programs.map((exe) => path.join(dir, `${exe}.exe`)));
        if (found) return found;
      }
    }
    return null;
  }
  if (platform === "darwin") {
    return first(names.flatMap((n) => [`/Applications/${n}.app`, path.join(home, "Applications", `${n}.app`)]));
  }
  return first(commands.flatMap((c) => [
    `/usr/bin/${c}`,
    `/opt/${c}/${c}`,
    ...names.map((n) => `/opt/${n}/${c}`),
    path.join(home, ".local", "bin", c),
  ]));
}

/**
 * Program names (lower case, without extension) of each app, all its names together: a profile
 * saved with one of them still matches the app under its other names.
 */
const SUITE_EXE_GROUPS = Object.values(SUITE_APPS)
  .map(({ names, commands }) => [...names, ...commands].map((n) => n.toLowerCase()))
  .filter((group) => group.length > 2);

module.exports = { SUITE_APPS, SUITE_EXE_GROUPS, findSuiteApp };
