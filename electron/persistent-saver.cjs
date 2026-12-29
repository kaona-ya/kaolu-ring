// Saves the settings and does not give up when a save fails: it is tried again on its own,
// the user is told when it still fails, then told when it worked, and one last try is made
// when the app quits.
//
// No dependency on Kaolu Ring nor on Electron, so the module can be loaded from scripts/.

const FIRST_RETRY_MS = 1000;
const NEXT_RETRY_MS = 5000;

/**
 * @param {object} deps
 * @param {(opts: { keepPrevious: boolean }) => void} deps.save  throws when nothing could be saved; the
 *   error has previousKept when the state before already has its copy
 * @param {(info: { fromUser: boolean }) => void} deps.onSaved  after each save that worked
 * @param {() => void} deps.onFailing  once per series of failures, when the first retry failed too
 * @param {() => void} deps.onRecovered  the first save that worked after onFailing
 * @param {(err: unknown) => void} [deps.log]
 */
function createPersistentSaver({ save, onSaved, onFailing, onRecovered, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  // What the saves that failed asked for, kept for the one that will work.
  let owed = null;
  let timer = null;
  let told = false;

  /** True when the settings are on disk. */
  function persist({ keepPrevious = false, fromUser = true } = {}) {
    const asked = {
      keepPrevious: keepPrevious || Boolean(owed && owed.keepPrevious),
      fromUser: fromUser || Boolean(owed && owed.fromUser),
    };
    try {
      save({ keepPrevious: asked.keepPrevious });
    } catch (err) {
      log(err);
      if (timer === null) timer = setTimer(retry, owed ? NEXT_RETRY_MS : FIRST_RETRY_MS);
      // One copy of the state before is enough, however many times the save is tried again.
      owed = { ...asked, keepPrevious: asked.keepPrevious && !(err && err.previousKept) };
      return false;
    }
    owed = null;
    if (timer !== null) clearTimer(timer);
    timer = null;
    onSaved({ fromUser: asked.fromUser });
    if (told) {
      told = false;
      onRecovered();
    }
    return true;
  }

  function retry() {
    timer = null;
    if (persist({ fromUser: false }) || told) return;
    told = true;
    onFailing();
  }

  /** The app quits: one last try when the last save failed. */
  function flush() {
    if (owed) persist({ fromUser: false });
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  return { persist, flush };
}

module.exports = { createPersistentSaver, FIRST_RETRY_MS, NEXT_RETRY_MS };
