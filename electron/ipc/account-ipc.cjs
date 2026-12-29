// IPC of the Kaolu Account and Cloud sync (kaona-sync.cjs). Every call
// answers cleanly while sync is not initialized yet (it starts ~1 s after launch).

const NOT_READY = { ok: false, error: "Sync non initialisé" };

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {{ getSync: () => any }} deps  current kaona-sync instance, or null
 */
function registerAccountIpc(ipcMain, { getSync }) {
  const withSync = (fn, fallback = NOT_READY) => (...args) => {
    const sync = getSync();
    return sync ? fn(sync, ...args) : fallback;
  };

  ipcMain.handle(
    "kaonaAccount:getState",
    withSync((s) => s.getState(), { signedIn: false, user: null, autoSync: true, syncing: false, lastSyncAt: null })
  );
  ipcMain.handle("kaonaAccount:requestMagicLink", withSync((s, _e, email) => s.requestMagicLink(email)));
  ipcMain.handle(
    "kaonaAccount:verifyCode",
    withSync((s, _e, payload) => s.verifyMagicCode(payload && payload.email, payload && payload.code))
  );
  // "Sign in with your browser": the window passes its language, nothing else.
  // The address to open is built in the main process (kaona-browser-signin.cjs).
  ipcMain.handle(
    "kaonaAccount:startBrowserSignIn",
    withSync((s, _e, locale) => s.startBrowserSignIn(locale === "fr" ? "fr" : "en"))
  );
  ipcMain.handle("kaonaAccount:cancelBrowserSignIn", withSync((s) => s.cancelBrowserSignIn()));
  ipcMain.handle("kaonaAccount:reopenBrowserSignIn", withSync((s) => s.reopenBrowserSignIn()));
  ipcMain.handle("kaonaAccount:signOut", withSync((s) => s.signOut(), { ok: true }));
  // The user agreed, in the app, to sync this device (see kaona-sync.cjs).
  ipcMain.handle("kaonaAccount:grantConsent", withSync((s) => s.grantConsent()));
  // The user refused: nothing is synced, the account stays signed in.
  ipcMain.handle("kaonaAccount:declineConsent", withSync((s) => s.declineConsent()));
  // First sync with an account that already holds settings: "account" or "device", the ones to keep.
  ipcMain.handle(
    "kaonaAccount:answerFirstSync",
    withSync((s, _e, keep) => s.answerFirstSync(keep === "account" || keep === "device" ? keep : ""))
  );
  ipcMain.handle("kaonaAccount:syncNow", withSync((s) => s.syncNow("manual")));
  // Settings opened (user action): reads the Kaolu Account role (isAdmin) if not known yet.
  ipcMain.handle("kaonaAccount:refreshRole", withSync((s) => s.refreshRole(), NOT_READY));
}

module.exports = { registerAccountIpc };
