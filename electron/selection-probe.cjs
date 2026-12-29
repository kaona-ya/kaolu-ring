// Reads what is selected in the window under the wheel, by asking the native
// module for a copy, and gives the clipboard back as it was.
//
// - Nothing selected: the copy changes nothing, the module says so, and the
//   clipboard has not been written at all. The previous clipboard content is
//   never used in place of a selection.
// - Something selected: every format of the previous content (files, rich text,
//   image, confidentiality marker…) is put back once the selection is read.
// - Terminals: Ctrl+C interrupts the running command there, so it is never sent
//   on Windows and Linux. Code editors contain a terminal that cannot be told
//   apart from the text: they get Ctrl+Insert, which copies and interrupts
//   nothing. On macOS the copy is Cmd+C, harmless everywhere.
// - Slow application: the wait ends with nothing read, but its answer may still
//   come. It is watched for a while and the previous content is put back then,
//   unless the user has copied something in the meantime.
//
// The native module checks the window again just before the keystroke: it sends
// nothing to a terminal, nor to another window than the one under the wheel.

// How long an application may take to answer the copy.
const COPY_WAIT_MS = 700;
const REPLY_MARGIN_MS = 900;
// How long an answer that comes after the wait is still taken back.
const LATE_COPY_MS = 5000;
// The module reports clipboard changes a little later: our own are not recorded.
const WATCH_MARGIN_MS = 900;
// When the module cannot see clipboard changes, the text is compared this long.
const COMPARE_MS = 400;
const COMPARE_STEP_MS = 40;

const TERMINAL_APPS = [
  "windowsterminal", "openconsole", "conhost", "powershell", "powershell_ise", "pwsh", "cmd", "wsl", "bash", "wt",
  "wezterm", "wezterm-gui", "alacritty", "mintty", "conemu", "conemu64", "cmder", "putty", "kitty", "mobaxterm",
  "securecrt", "termius", "hyper", "tabby", "warp", "ghostty", "rio",
  "gnome-terminal", "gnome-terminal-server", "gnome-console", "kgx", "ptyxis", "konsole", "yakuake", "tilix",
  "terminator", "xfce4-terminal", "mate-terminal", "lxterminal", "qterminal", "guake", "xterm", "urxvt", "rxvt", "st", "foot",
];

const EDITORS_WITH_TERMINAL = [
  "code", "code - insiders", "code-insiders", "codium", "vscodium", "cursor", "windsurf", "antigravity", "kiro", "trae", "zed", "devenv",
  "idea64", "pycharm64", "webstorm64", "phpstorm64", "goland64", "clion64", "rider64", "rubymine64", "rustrover64", "datagrip64", "studio64",
];

const isTerminalApp = (exe) => TERMINAL_APPS.includes(exeToken(exe));

function exeToken(rawExe) {
  return String(rawExe || "")
    .trim()
    .toLowerCase()
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/, "");
}

/** Editors copy the whole current line when nothing is selected, and say so in a private format. */
async function isLineCopiedWithoutSelection(items) {
  const flag = Buffer.from('"isFromEmptySelection":true', "utf16le");
  for (const item of items || []) {
    for (const [type, data] of Object.entries(item)) {
      if (/LineCutCopyClipboardTag|MSDEVLineSelect/i.test(type)) return true;
      if (!/custom/i.test(type) || !data || typeof data.arrayBuffer !== "function") continue;
      if (Buffer.from(await data.arrayBuffer()).includes(flag)) return true;
    }
  }
  return false;
}

/**
 * @param {object} deps
 * @param {object} deps.clip  clipboard-async.cjs
 * @param {(cmd: object, timeoutMs: number) => Promise<object | null>} deps.requestFromDaemon
 * @param {() => { hwnd?: number, exeName?: string } | null} deps.getForeground  window the wheel was opened on
 * @param {(untilMs: number) => void} deps.suppressClipboardWatch
 * @param {string} [deps.platform]
 * @param {() => number} [deps.now]
 */
function createSelectionProbe({
  clip,
  requestFromDaemon,
  getForeground,
  suppressClipboardWatch,
  platform = process.platform,
  now = Date.now,
}) {
  // One copy at a time: a second one would take the first selection for the user's clipboard.
  let queue = Promise.resolve();
  // Copies not answered yet, and the content to give back once they are:
  // { snapshot, copies, until, hwnd, writes }.
  let owed = null;
  let watch = 0;

  const enqueue = (work) => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };

  async function giveBack(snapshot) {
    suppressClipboardWatch(now() + WATCH_MARGIN_MS);
    await clip.restore(snapshot);
  }

  /** Takes the native module's word on a change that came after the wait. */
  async function settle(late) {
    if (late && late.changed) {
      // What the user, another program or this app has put there since stays.
      if (late.byUser || clip.writes() !== owed.writes) owed = null;
      else {
        await giveBack(owed.snapshot);
        owed = owed.copies > 1 ? { ...owed, copies: owed.copies - 1, writes: clip.writes() } : null;
      }
    }
    if (owed && (!late || now() >= owed.until)) owed = null;
  }

  /** Waits for the answers still to come. restart: only counts the changes from now on. */
  function watchLateCopies(restart) {
    if (!owed) return;
    const mine = ++watch;
    const waitMs = Math.max(0, owed.until - now());
    void requestFromDaemon({ cmd: "await_late_copy", hwnd: owed.hwnd, waitMs, restart }, waitMs + REPLY_MARGIN_MS)
      .catch(() => null)
      .then((late) =>
        enqueue(async () => {
          // A copy asked for since has already looked at it.
          if (mine !== watch) return;
          await settle(late && late.changed ? late : null);
          watchLateCopies(true);
        })
      );
  }

  async function textChanged(before) {
    for (let waited = 0; ; waited += COMPARE_STEP_MS) {
      if ((await clip.readText()) !== before) return true;
      if (waited >= COMPARE_MS) return false;
      await new Promise((r) => setTimeout(r, COMPARE_STEP_MS));
    }
  }

  async function copyNow(read, waitMs) {
    const fg = getForeground() || {};
    if (platform !== "darwin" && isTerminalApp(fg.exeName)) return { status: "terminal" };

    // A late answer is not the user's content: when one has come, even while the clipboard was
    // being read, it is taken back first and the clipboard is read again.
    let restart = false;
    let snapshot = await clip.snapshot();
    while (owed) {
      watch++;
      const before = owed;
      await settle(await requestFromDaemon({ cmd: "await_late_copy", hwnd: owed.hwnd, waitMs: 0 }, REPLY_MARGIN_MS));
      if (owed === before) break;
      restart = true;
      snapshot = await clip.snapshot();
    }
    if (!snapshot.readable) {
      watchLateCopies(restart);
      return { status: "clipboard_busy" };
    }
    const notAnswered = () => {
      const copies = (owed ? owed.copies : 0) + 1;
      owed = { snapshot, copies, until: now() + LATE_COPY_MS, hwnd: fg.hwnd || 0, writes: clip.writes() };
      restart = false;
    };
    suppressClipboardWatch(now() + waitMs + REPLY_MARGIN_MS);
    try {
      const reply = await requestFromDaemon(
        {
          cmd: "copy_from_target",
          hwnd: fg.hwnd || 0,
          waitMs,
          terminalApps: TERMINAL_APPS,
          insertCopyApps: EDITORS_WITH_TERMINAL,
        },
        waitMs + REPLY_MARGIN_MS
      );
      if (reply && reply.skipped) return { status: reply.skipped };
      if (reply && reply.changed === false) {
        notAnswered();
        return { status: "empty" };
      }
      // Some Linux sessions give no way to see a change: the text is then compared.
      if ((!reply || typeof reply.changed !== "boolean") && !(await textChanged(snapshot.text))) {
        notAnswered();
        return { status: "empty" };
      }
      try {
        const copied = await clip.snapshot();
        if (await isLineCopiedWithoutSelection(copied.items)) return { status: "empty" };
        return { status: "copied", value: await read(copied) };
      } finally {
        await clip.restore(snapshot);
        restart = true;
        if (owed) owed.writes = clip.writes();
      }
    } finally {
      suppressClipboardWatch(now() + WATCH_MARGIN_MS);
      watchLateCopies(restart);
    }
  }

  /**
   * Copies the selection, hands it to `read` (as given by clip.snapshot), then puts the
   * previous content back. waitMs: time left to the application to answer.
   * @returns {Promise<{ status: "copied", value: any } | { status: "empty" | "terminal" | "other_window" | "clipboard_busy" }>}
   */
  function copySelection(read, { waitMs = COPY_WAIT_MS } = {}) {
    return enqueue(() => copyNow(read, waitMs));
  }

  /** Selected text, or status "empty" when there is none. */
  async function readSelectedText(options) {
    const res = await copySelection((copied) => copied.text.trim(), options);
    if (res.status !== "copied") return { status: res.status, text: "" };
    return res.value ? { status: "copied", text: res.value } : { status: "empty", text: "" };
  }

  return { copySelection, readSelectedText };
}

/** What the user reads when there is no selection to work on. */
function describeNoSelection(status, msgLocale) {
  if (status === "terminal") {
    return msgLocale(
      "Rien de sélectionné · la sélection d'un terminal n'est pas lue",
      "Nothing selected · the selection of a terminal is not read"
    );
  }
  if (status === "other_window") {
    return msgLocale("La fenêtre a changé, rien n'a été lu", "The window has changed, nothing was read");
  }
  if (status === "clipboard_busy") {
    return msgLocale("Presse-papiers occupé par une autre application, réessayez", "Clipboard in use by another app, try again");
  }
  return msgLocale("Rien de sélectionné", "Nothing selected");
}

module.exports = { createSelectionProbe, describeNoSelection, isTerminalApp, TERMINAL_APPS, EDITORS_WITH_TERMINAL };
