// Safe storage of one JSON file of the user (settings, pending approvals).
//
// - Written to a temporary file, flushed to disk, then renamed: a power cut or
//   a full disk leaves the previous file whole.
// - Five backup copies next to it (<name>.backup-1.json to -5): copy 1 is the
//   last saved state; copies 2 to 5 are earlier states at least COPY_SPACING_MS
//   apart, so a slider moved for a second does not replace them all. The state
//   before an import or a reset is always kept (keepPrevious).
// - A file whose content is wrong is set aside (<name>.damaged-<date>.json, never
//   overwritten nor deleted) and the most recent usable copy takes its place.
// - A file that cannot be read for now (held by another program, no right to read it,
//   disk error) is not a damaged file: load() answers "busy", nothing is touched, and
//   save() refuses to write until a later load() could read it.
// - When only copy 1 could be written, a mark next to it says so: the next load()
//   takes copy 1, unless the main file changed in the meantime.
//
// No dependency on Kaolu Ring nor on Electron: the caller injects the path and
// what makes a content usable, so the module can be loaded from scripts/.

const nodeFs = require("node:fs");
const path = require("node:path");

const MAX_COPIES = 5;
const COPY_SPACING_MS = 10 * 60 * 1000;
// Another program may hold the file for a moment.
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_EVERY_MS = 20;
const SAVE_WAIT_MS = 100;
const LOAD_WAIT_MS = 1500;

/** Why a file is out of reach: "in_use" by another program, "no_rights", or "disk". */
function reasonOf(err) {
  const code = err && err.code;
  if (code === "EBUSY") return "in_use";
  return code === "EPERM" || code === "EACCES" ? "no_rights" : "disk";
}

function pauseSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withBusyRetries(fn, waitMs = SAVE_WAIT_MS) {
  for (let left = waitMs; ; left -= RETRY_EVERY_MS) {
    try {
      return fn();
    } catch (err) {
      if (left <= 0 || !BUSY_CODES.has(err && err.code)) throw err;
      pauseSync(RETRY_EVERY_MS);
    }
  }
}

/**
 * @param {object} deps
 * @param {() => string} deps.getPath  path of the main file (.json)
 * @param {(raw: any) => any} [deps.decode]  turns the parsed JSON into the value; throws when it is not usable
 * @param {(raw: any) => any} [deps.salvage]  what is still valid in a damaged file, when there is no usable copy; throws when nothing is
 * @param {boolean} [deps.neverGoBack]  an earlier state must never pass for the current one: copy 1 is deleted
 *   when it cannot follow the main file, and load() lets the caller save what it decides from a copy
 * @param {() => number} [deps.now]
 * @param {typeof import("node:fs")} [deps.fs]
 */
function createSafeJsonStore({ getPath, decode = (raw) => raw, salvage, neverGoBack = false, now = Date.now, fs = nodeFs }) {
  const stem = () => getPath().replace(/\.json$/i, "");
  const copyPath = (n) => `${stem()}.backup-${n}.json`;
  const copyIsNewerPath = () => `${stem()}.backup-1-is-newer.json`;
  // The last load() could not read the file: what it holds is unknown.
  let unread = false;

  /** Text of a file, null when there is none. The error has `cannotRead`, and why, when the file is there but out of reach. */
  function readText(file, waitMs) {
    try {
      return withBusyRetries(() => fs.readFileSync(file, "utf8"), waitMs);
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw Object.assign(new Error(`Cannot read ${path.basename(file)}: ${err && err.message}`), { cannotRead: true, reason: reasonOf(err) });
    }
  }

  /** A text editor may have added a byte order mark. */
  const parse = (text) => JSON.parse(text.replace(/^\ufeff/, ""));

  /** { value, text } of a usable file, null when there is none. Throws when it cannot be used. */
  function readUsable(file, waitMs) {
    const text = readText(file, waitMs);
    return text === null ? null : { value: decode(parse(text)), text };
  }

  function textOf(file) {
    try {
      return readText(file);
    } catch {
      return null;
    }
  }

  function timeOf(file) {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
  }

  /** The file itself when it is a symbolic link: the link stays, its target is replaced. */
  function realTarget(file) {
    try {
      return fs.realpathSync(file);
    } catch {
      return file;
    }
  }

  function writeTemporary(target, text, flush = true) {
    const tmp = `${target}.tmp`;
    // Same rights as the main file, but always writable: a copy must be able to follow.
    let mode;
    try {
      mode = (fs.statSync(getPath()).mode & 0o777) | 0o200;
    } catch {}
    let fd = null;
    try {
      fd = fs.openSync(tmp, "w", mode);
      const bytes = Buffer.from(text, "utf8");
      let done = 0;
      while (done < bytes.length) done += fs.writeSync(fd, bytes, done);
      if (flush) fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      return tmp;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      removeQuietly(tmp);
      throw err;
    }
  }

  function removeQuietly(file) {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
  }

  function writeAtomic(file, text, flush = true) {
    const target = realTarget(file);
    const tmp = writeTemporary(target, text, flush);
    try {
      withBusyRetries(() => fs.renameSync(tmp, target));
    } catch (err) {
      removeQuietly(tmp);
      throw err;
    }
  }

  /** The main file could not be written but copy 1 was: said next to it, with what the main file looked like. */
  function markCopyNewer() {
    try {
      const { size, mtimeMs } = fs.statSync(getPath());
      fs.writeFileSync(copyIsNewerPath(), JSON.stringify({ size, mtimeMs }), "utf8");
    } catch (err) {
      // Without a main file, copy 1 is taken anyway.
      if (!err || err.code !== "ENOENT") throw err;
    }
  }

  /** False as soon as the main file was written by something else since the mark. */
  function isCopyNewer(waitMs) {
    const text = readText(copyIsNewerPath(), waitMs);
    if (text === null) return false;
    try {
      const mark = parse(text);
      const { size, mtimeMs } = fs.statSync(getPath());
      return mark.size === size && mark.mtimeMs === mtimeMs;
    } catch {
      return false;
    }
  }

  /** Main file and copy 1, the last saved one first. A file that cannot be used is left out. */
  function readLastStates() {
    let copyFirst = false;
    try {
      copyFirst = isCopyNewer();
    } catch {}
    return (copyFirst ? [copyPath(1), getPath()] : [getPath(), copyPath(1)]).flatMap((file) => {
      try {
        return readUsable(file) || [];
      } catch {
        return [];
      }
    });
  }

  /**
   * Before a save: the state it replaces becomes copy 2 when copy 2 is old enough, or `always`.
   * True when that state has its copy.
   */
  function keepEarlierState(nextText, always = false) {
    const age = now() - (timeOf(copyPath(2)) ?? -Infinity);
    if (!always && age >= 0 && age < COPY_SPACING_MS) return false;
    const states = readLastStates();
    // A save that is tried again may already be in copy 1.
    const current = always ? states.find((s) => s.text !== nextText) : states[0];
    if (!current || current.text === nextText) return false;
    if (current.text === textOf(copyPath(2))) return true;
    const tmp = writeTemporary(copyPath(2), current.text);
    for (let n = MAX_COPIES; n > 2; n--) {
      try {
        fs.renameSync(copyPath(n - 1), copyPath(n));
      } catch {}
    }
    try {
      fs.renameSync(tmp, copyPath(2));
      return true;
    } catch {
      removeQuietly(tmp);
      return false;
    }
  }

  function setAside(file) {
    // Local time, like the one shown to the user.
    const d = new Date(now());
    const two = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    for (let i = 0; i < 100; i++) {
      const aside = `${stem()}.damaged-${stamp}${i ? `-${i}` : ""}.json`;
      if (fs.existsSync(aside)) continue;
      try {
        withBusyRetries(() => fs.renameSync(file, aside));
        return aside;
      } catch {
        try {
          fs.copyFileSync(file, aside);
          return aside;
        } catch {
          return "";
        }
      }
    }
    return "";
  }

  /**
   * Never throws. status:
   *  - "ok": the file was read;
   *  - "missing": no file and no copy (first run), value null;
   *  - "busy": the file cannot be read for now, reason says why ("in_use", "no_rights" or
   *    "disk"). Nothing was touched, save() refuses to write; value is the one of a copy, to
   *    work with in the meantime, or null;
   *  - "restored": a copy took the place of a damaged or missing file;
   *  - "partial": the file is damaged, no copy is usable, value is what is still valid in it,
   *    written in its place;
   *  - "lost": the file is damaged and nothing is usable, value null.
   * When value comes from a copy: copyIndex (1 = the last saved state), copyTimeMs, and
   * mainTimeMs, the time of the main file, null when there is none.
   */
  function load({ waitMs = LOAD_WAIT_MS } = {}) {
    const mainTimeMs = timeOf(getPath());
    unread = false;
    try {
      return loadReadable(waitMs, mainTimeMs);
    } catch (err) {
      if (!err || !err.cannotRead) throw err;
      unread = true;
      const { reason } = err;
      for (let n = 1; n <= MAX_COPIES; n++) {
        try {
          const copy = readUsable(copyPath(n), 0);
          if (copy) return { status: "busy", reason, value: copy.value, copyIndex: n, copyTimeMs: timeOf(copyPath(n)), mainTimeMs };
        } catch {}
      }
      return { status: "busy", reason, value: null };
    }
  }

  /** Throws `cannotRead`, before anything was changed, when one of the files needed is out of reach. */
  function loadReadable(waitMs, mainTimeMs) {
    const file = getPath();
    const mainText = readText(file, waitMs);
    let main = null;
    let anyDamaged = false;
    /** The value of a file, null when it is missing or damaged. */
    const usable = (read) => {
      try {
        return read();
      } catch (err) {
        if (err && err.cannotRead) throw err;
        anyDamaged = true;
        return null;
      }
    };
    if (mainText !== null) main = usable(() => ({ value: decode(parse(mainText)) }));
    const damaged = anyDamaged;

    if (main) {
      const newer = isCopyNewer(waitMs) ? usable(() => readUsable(copyPath(1), waitMs)) : null;
      if (!newer) return { status: "ok", value: main.value };
      try {
        keepEarlierState(newer.text);
        writeAtomic(file, newer.text);
        removeQuietly(copyIsNewerPath());
      } catch {}
      return { status: "ok", value: newer.value };
    }

    let copy = null;
    let copyIndex = 0;
    while (!copy && copyIndex < MAX_COPIES) {
      copyIndex++;
      copy = usable(() => readUsable(copyPath(copyIndex), waitMs));
    }
    let damagedPath = damaged ? setAside(file) : "";
    if (copy) {
      const copyTimeMs = timeOf(copyPath(copyIndex));
      if (!neverGoBack) {
        try {
          writeAtomic(file, copy.text);
        } catch {}
      }
      return { status: "restored", value: copy.value, copyIndex, copyTimeMs, mainTimeMs, damagedPath };
    }
    if (damaged && salvage) {
      let value = null;
      try {
        value = salvage(parse(mainText));
      } catch {}
      if (value !== null) {
        // Without a copy of the damaged file next to it, that file stays as it is.
        if (damagedPath && !neverGoBack) {
          try {
            writeAtomic(file, JSON.stringify(value));
          } catch {
            // Back in its place: the next start finds the same parts, instead of nothing.
            try {
              fs.renameSync(damagedPath, file);
              damagedPath = "";
            } catch {}
          }
        }
        return { status: "partial", value, damagedPath };
      }
    }
    return { status: anyDamaged ? "lost" : "missing", value: null, damagedPath };
  }

  /**
   * Throws when the main file could not be written; it is then still whole. The error has
   * `keptInCopy` when the next load() will find the new state in copy 1, and `previousKept`
   * when keepPrevious is already done.
   * keepPrevious: the state being replaced is kept in copy 2, whatever the age of copy 2.
   */
  function save(value, indent = 0, { keepPrevious = false } = {}) {
    if (unread) throw Object.assign(new Error("The file was not read yet: nothing is written"), { code: "EBUSY" });
    const text = JSON.stringify(value, null, indent);
    if (typeof text !== "string") throw new TypeError("Nothing to save");
    let previousKept = false;
    try {
      previousKept = keepEarlierState(text, keepPrevious);
    } catch {}
    try {
      writeAtomic(getPath(), text);
    } catch (err) {
      try {
        saveThroughCopy(text, err);
      } catch (failure) {
        throw Object.assign(failure, { previousKept });
      }
      removeQuietly(copyIsNewerPath());
      return;
    }
    // The main file is already safe on disk: this copy needs no flush of its own.
    try {
      writeAtomic(copyPath(1), text, false);
    } catch {
      if (neverGoBack) removeQuietly(copyPath(1));
    }
    removeQuietly(copyIsNewerPath());
  }

  /** The main file cannot be replaced: the new state goes to copy 1, then into the main file in place. */
  function saveThroughCopy(text, reason) {
    try {
      writeAtomic(copyPath(1), text);
    } catch {
      throw reason;
    }
    try {
      if (!BUSY_CODES.has(reason && reason.code)) throw reason;
      fs.writeFileSync(getPath(), text, "utf8");
    } catch (err) {
      try {
        markCopyNewer();
        err.keptInCopy = true;
      } catch {}
      throw err;
    }
  }

  return { load, save };
}

module.exports = { createSafeJsonStore, MAX_COPIES, COPY_SPACING_MS };
