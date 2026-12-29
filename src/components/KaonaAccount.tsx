import { useEffect, useState } from "react";
import { wheelBridge } from "../bridge/wheelBridge";
import { ta, type AccountTextKey } from "../core/i18nAccount";
import { KaonaIcon } from "../core/icons";
import type { KaonaAccountState, KaonaAccountUser, SupportedLocale } from "../types/wheel";
import { KaonaToggle } from "./KaonaToggle";
import { StudioDialog } from "./StudioDialog";

const SIGNIN_ERRORS: Record<NonNullable<KaonaAccountState["browserSignInError"]>, AccountTextKey> = {
  unavailable: "errUnavailable",
  rate_limited: "errRateLimited",
  expired: "errExpired",
  failed: "errFailed",
};

function accountName(user: KaonaAccountUser): string {
  return user.handle ? `@${user.handle} (${user.email})` : user.email;
}

interface SettingProps {
  locale: SupportedLocale;
  account: KaonaAccountState;
  onAccount: (state: KaonaAccountState) => void;
  /** Automatic sync of the settings file: false stops it on this computer. */
  autoSync: boolean;
  onAutoSync: (on: boolean) => void;
  /** Asks the open question (agreement, or which settings to keep) in its window. */
  onAsk: () => void;
  onToast: (text: string) => void;
}

/** Settings › General: sign in with a code typed in the browser, sync on or off, sign out. */
export function KaonaAccountSetting({ locale, account, onAccount, autoSync, onAutoSync, onAsk, onToast }: SettingProps) {
  const [opening, setOpening] = useState(false);
  if (account.cloudDisabled) return null;

  const user = account.signedIn ? account.user : null;
  const waiting = user ? null : account.browserSignIn;
  const syncOn = Boolean(account.syncOn && autoSync);

  const signIn = async () => {
    setOpening(true);
    try {
      await wheelBridge.startKaonaBrowserSignIn(locale);
    } finally {
      setOpening(false);
    }
  };
  const signOut = async () => {
    const res = await wheelBridge.signOutKaonaAccount();
    if (res.state) onAccount(res.state);
    onToast(ta(locale, res.revoked === false ? "signedOutNotRevoked" : "signedOutToast"));
  };
  const setSync = async (on: boolean) => {
    if (!on) {
      const res = await wheelBridge.declineKaonaSyncConsent();
      if (res.state) onAccount(res.state);
    } else if (account.syncOn) {
      onAutoSync(true);
    } else {
      onAsk();
    }
  };

  let note = ta(locale, "syncOffNote");
  if (syncOn && account.syncing) note = ta(locale, "syncing");
  else if (syncOn && account.lastErrorCode === "failed") note = ta(locale, "syncFailed");
  else if (syncOn && account.firstSyncQuestion) note = ta(locale, "choicePending");
  else if (syncOn && account.lastSyncAt)
    note = `${ta(locale, "lastSync")} ${new Date(account.lastSyncAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}`;
  else if (syncOn) note = "";

  const problem = account.browserSignInError
    ? ta(locale, SIGNIN_ERRORS[account.browserSignInError])
    : account.lastErrorCode === "expired"
      ? ta(locale, "sessionEnded")
      : "";

  return (
    <div className="k-card p-5 space-y-4" data-kaona-account={user ? "in" : waiting ? "waiting" : "out"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-2">
            <KaonaIcon name="Cloud" size={13.5} className="text-[var(--k-accent)] shrink-0" />
            <span>{ta(locale, "title")}</span>
          </div>
          {user ? (
            <div className="text-[11px] text-[var(--k-muted)] mt-0.5 break-all">
              <bdi>{accountName(user)}</bdi>
            </div>
          ) : (
            <div className="text-[11px] text-[var(--k-dim)] mt-0.5">{ta(locale, "intro")}</div>
          )}
          {!user && !waiting && problem && (
            <div className="text-[11px] text-[var(--k-warn)] mt-1" role="alert">
              {problem}
            </div>
          )}
        </div>
        {user && (
          <button type="button" className="k-liquid k-liquid--sm" onClick={() => void signOut()}>
            <span className="k-lab">{ta(locale, "signOut")}</span>
          </button>
        )}
        {!user && !waiting && (
          <button type="button" className="k-liquid k-liquid--sm" disabled={opening} onClick={() => void signIn()}>
            <span className="k-lab">{ta(locale, opening ? "browserOpening" : "signIn")}</span>
          </button>
        )}
      </div>

      {waiting && (
        <div className="pt-4 border-t border-[var(--k-line)] space-y-3">
          <div role="status" className="space-y-1">
            <div className="text-[22px] leading-8 font-mono font-semibold tracking-widest text-[var(--k-fg)] select-text">
              <bdi dir="ltr">{waiting.code}</bdi>
            </div>
            <div className="text-xs text-[var(--k-fg)]">{ta(locale, "browserCheck")}</div>
            {waiting.browserOpened === false && (
              <div className="text-[11px] text-[var(--k-warn)]">{ta(locale, "browserNotOpened")}</div>
            )}
            <div className="text-[11px] text-[var(--k-dim)] select-text break-words">
              {ta(locale, "browserManual", { page: waiting.page })}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="k-liquid k-liquid--sm" onClick={() => void wheelBridge.reopenKaonaBrowserSignIn()}>
              <span className="k-lab">{ta(locale, "browserReopen")}</span>
            </button>
            <button type="button" className="k-aura k-aura--ghost k-aura--sm" onClick={() => void wheelBridge.cancelKaonaBrowserSignIn()}>
              <span className="k-lab">{ta(locale, "cancel")}</span>
            </button>
          </div>
        </div>
      )}

      {user && (
        <div className="pt-4 border-t border-[var(--k-line)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--k-fg)]">{ta(locale, "syncTitle")}</div>
            {note && <div className="text-[11px] text-[var(--k-dim)] mt-0.5">{note}</div>}
            {syncOn && (account.withheldCount ?? 0) > 0 && (
              <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                {ta(locale, "withheld", { n: account.withheldCount ?? 0 })}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {syncOn && account.firstSyncQuestion && (
              <button type="button" className="k-liquid k-liquid--sm" onClick={onAsk}>
                <span className="k-lab">{ta(locale, "choose")}</span>
              </button>
            )}
            <KaonaToggle label={ta(locale, "syncTitle")} checked={syncOn} onChange={(on) => void setSync(on)} />
          </div>
        </div>
      )}
    </div>
  );
}

interface QuestionProps {
  locale: SupportedLocale;
  account: KaonaAccountState;
  onAccount: (state: KaonaAccountState) => void;
  /** The setting asks for the question again, after a "later" or a refusal. */
  asked: boolean;
  onClosed: () => void;
  /** The user agreed to sync. */
  onAgreed: () => void;
  onToast: (text: string) => void;
}

/**
 * The two questions of the sync, each about the named account: the agreement, then, when the account already
 * holds other settings, the ones to keep. Closing the window answers nothing: nothing is synced, and the
 * question comes back at the next opening or from the Settings.
 */
export function KaonaAccountQuestions({ locale, account, onAccount, asked, onClosed, onAgreed, onToast }: QuestionProps) {
  const [later, setLater] = useState("");
  const [busy, setBusy] = useState(false);
  const user = account.signedIn && !account.cloudDisabled ? account.user : null;
  useEffect(() => {
    if (!user) setLater("");
  }, [user]);

  const question = !user
    ? null
    : account.firstSyncQuestion
      ? "first"
      : !account.syncOn && (account.needsConsent || asked)
        ? "consent"
        : null;
  if (!user || !question) return null;
  const id = `${question}:${user.id}`;
  if (later === id && !asked) return null;

  const close = () => {
    setLater(id);
    onClosed();
  };
  const answer = async (send: () => Promise<{ ok: boolean; state?: KaonaAccountState }>) => {
    setBusy(true);
    try {
      const res = await send();
      if (res.state) onAccount(res.state);
      if (!res.ok) onToast(ta(locale, "syncFailed"));
    } finally {
      setBusy(false);
      onClosed();
    }
  };
  const accountAt = account.firstSyncQuestion?.accountAt;
  const title = ta(locale, question === "first" ? "firstTitle" : "consentTitle");

  return (
    <StudioDialog
      label={title}
      onClose={close}
      closeOnBackdrop={false}
      className="w-full max-w-md max-h-[92vh] overflow-y-auto p-5 space-y-3.5"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-[var(--k-fg)]">{title}</h3>
        <p className="text-xs font-semibold text-[var(--k-fg)] break-all">
          <bdi>{accountName(user)}</bdi>
        </p>
      </div>
      <p className="text-xs text-[var(--k-muted)] leading-relaxed">
        {ta(locale, question === "first" ? "firstBody" : "consentBody")}
      </p>
      {question === "first" && accountAt && (
        <p className="text-xs text-[var(--k-muted)]">
          {ta(locale, "firstDate", { date: new Date(accountAt).toLocaleDateString(locale, { dateStyle: "long" }) })}
        </p>
      )}
      {question === "first" ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer(() => wheelBridge.answerKaonaFirstSync("account"))}
            className="k-liquid k-liquid--accent k-liquid--sm"
          >
            <span className="k-lab">{ta(locale, "keepAccount")}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer(() => wheelBridge.answerKaonaFirstSync("device"))}
            className="k-liquid k-liquid--sm"
          >
            <span className="k-lab">{ta(locale, "keepDevice")}</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onAgreed();
              void answer(() => wheelBridge.grantKaonaSyncConsent());
            }}
            className="k-liquid k-liquid--accent k-liquid--sm"
          >
            <span className="k-lab">{ta(locale, "consentEnable")}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer(() => wheelBridge.declineKaonaSyncConsent())}
            className="k-liquid k-liquid--sm"
          >
            <span className="k-lab">{ta(locale, "consentDecline")}</span>
          </button>
        </div>
      )}
    </StudioDialog>
  );
}
