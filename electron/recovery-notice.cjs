// Texts shown when the settings or the pending approvals could not be read or
// written (see safe-json-store.cjs). null when there is nothing to say.

const path = require("node:path");

/**
 * @param {{ settings: object, approvals: object }} results  what load() returned for each file
 * @param {{ msgLocale: (fr: string, en: string) => string, locale?: string }} opts
 * @returns {{ message: string, detail: string } | null}
 */
function buildRecoveryNotice({ settings, approvals }, { msgLocale, locale }) {
  const isBusy = (r) => Boolean(r) && r.status === "busy";
  if (isBusy(settings)) return settingsBusyNotice(settings, msgLocale);
  const wasDamaged = (r) => Boolean(r) && ["restored", "partial", "lost"].includes(r.status);
  if (!wasDamaged(settings) && !wasDamaged(approvals)) return isBusy(approvals) ? approvalsBusyNotice(approvals, msgLocale) : null;
  const when = (ms) => {
    try {
      return new Date(ms).toLocaleString(locale || undefined, { dateStyle: "long", timeStyle: "short" });
    } catch {
      return new Date(ms).toLocaleString();
    }
  };

  let message;
  const lines = [];
  if (wasDamaged(settings) && settings.status === "restored") {
    message = msgLocale(
      "Le fichier de réglages était illisible. Kaolu Ring a repris une copie de secours.",
      "The settings file could not be read. Kaolu Ring restored a backup copy."
    );
    lines.push(
      msgLocale(
        `Copie du ${when(settings.copyTimeMs)}. Vérifiez vos derniers changements.`,
        `Copy from ${when(settings.copyTimeMs)}. Check your latest changes.`
      )
    );
  } else if (wasDamaged(settings) && settings.status === "partial") {
    message = msgLocale(
      "Le fichier de réglages était abîmé. Kaolu Ring a gardé ce qui était encore lisible.",
      "The settings file was damaged. Kaolu Ring kept what could still be read."
    );
    lines.push(
      msgLocale(
        "Aucune copie de secours n'est utilisable. Vérifiez vos profils et vos réglages.",
        "No backup copy is usable. Check your profiles and settings."
      )
    );
  } else if (wasDamaged(settings)) {
    message = msgLocale(
      "Le fichier de réglages est illisible et aucune copie de secours n'est utilisable.",
      "The settings file cannot be read and no backup copy is usable."
    );
    lines.push(msgLocale("Kaolu Ring repart des réglages d'origine.", "Kaolu Ring starts again from the default settings."));
  } else {
    message = msgLocale(
      "La liste des actions qui attendent votre accord était illisible.",
      "The list of actions waiting for your approval could not be read."
    );
  }
  if (wasDamaged(approvals)) {
    lines.push(
      approvals.status === "restored"
        ? msgLocale(
            "La liste des actions qui attendent votre accord vient aussi d'une copie de secours.",
            "The list of actions waiting for your approval also comes from a backup copy."
          )
        : msgLocale(
            "Kaolu Ring vous redemandera votre accord avant de lancer un programme, une commande ou une macro.",
            "Kaolu Ring will ask for your approval again before it runs a program, a command or a macro."
          )
    );
  }
  const kept = [settings, approvals].map((r) => (r && r.damagedPath ? path.basename(r.damagedPath) : "")).filter(Boolean);
  if (kept.length) {
    lines.push(msgLocale(`Fichier illisible gardé : ${kept.join(", ")}`, `Unreadable file kept: ${kept.join(", ")}`));
  }
  return { message, detail: lines.join("\n\n") };
}

/** Settings that cannot be read for now: why, what the app works with, and what is not saved. */
function settingsBusyNotice(settings, msgLocale) {
  const why = {
    no_rights: () =>
      msgLocale("Kaolu Ring n'a pas le droit de lire le fichier de réglages.", "Kaolu Ring is not allowed to read the settings file."),
    disk: () => msgLocale("Le disque n'arrive pas à lire le fichier de réglages.", "The disk cannot read the settings file."),
    in_use: () => msgLocale("Le fichier de réglages est utilisé par un autre programme.", "The settings file is in use by another program."),
  };
  const nothingSaved = msgLocale("Rien n'est enregistré ni synchronisé pour l'instant.", "Nothing is saved or synced for now.");
  return {
    message: `${(why[settings.reason] || why.in_use)()} ${nothingSaved}`,
    detail: [
      settings.value
        ? msgLocale(
            "En attendant, Kaolu Ring utilise la dernière copie de vos réglages.",
            "In the meantime, Kaolu Ring uses the latest copy of your settings."
          )
        : msgLocale(
            "En attendant, Kaolu Ring utilise les réglages d'origine. Les vôtres sont toujours dans le fichier.",
            "In the meantime, Kaolu Ring uses the default settings. Yours are still in the file."
          ),
      msgLocale(
        "Kaolu Ring réessaie toutes les deux secondes et reprendra vos réglages dès que possible. Les changements faits d'ici là ne seront pas gardés.",
        "Kaolu Ring tries again every two seconds and will take your settings back as soon as it can. Changes made until then will not be kept."
      ),
    ].join("\n\n"),
  };
}

function approvalsBusyNotice(approvals, msgLocale) {
  const why = {
    no_rights: () =>
      msgLocale(
        "Kaolu Ring n'a pas le droit de lire la liste des actions qui attendent votre accord.",
        "Kaolu Ring is not allowed to read the list of actions waiting for your approval."
      ),
    disk: () =>
      msgLocale(
        "Le disque n'arrive pas à lire la liste des actions qui attendent votre accord.",
        "The disk cannot read the list of actions waiting for your approval."
      ),
    in_use: () =>
      msgLocale(
        "La liste des actions qui attendent votre accord est utilisée par un autre programme.",
        "The list of actions waiting for your approval is in use by another program."
      ),
  };
  return {
    message: (why[approvals.reason] || why.in_use)(),
    detail: msgLocale(
      "En attendant, Kaolu Ring peut vous redemander votre accord avant de lancer un programme, une commande ou une macro.",
      "In the meantime, Kaolu Ring may ask for your approval again before it runs a program, a command or a macro."
    ),
  };
}

/** The settings could not be saved, and the first retry failed too. */
function buildSaveFailureNotice(msgLocale) {
  return {
    message: msgLocale("Vos derniers réglages ne sont pas enregistrés.", "Your latest settings are not saved."),
    detail: msgLocale(
      "Kaolu Ring n'arrive pas à écrire le fichier de réglages : le disque est peut-être plein, le fichier en lecture seule ou utilisé par un autre programme.\n\nKaolu Ring réessaie toutes les cinq secondes et vous préviendra quand ce sera fait.",
      "Kaolu Ring cannot write the settings file: the disk may be full, or the file may be read-only or in use by another program.\n\nKaolu Ring tries again every five seconds and will tell you when it is done."
    ),
  };
}

module.exports = { buildRecoveryNotice, buildSaveFailureNotice };
