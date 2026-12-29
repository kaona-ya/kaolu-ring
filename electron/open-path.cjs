"use strict";

const fs = require("node:fs");
const path = require("node:path");

/** What to say when nothing opened: [the target no longer exists, the system refused to open it]. */
const SENTENCES = {
  en: ["Not found: {0}. Change this slice in the settings.", "{0} did not open."],
  fr: ["Introuvable\u00a0: {0}. Changez ce quartier dans les réglages.", "{0} ne s’est pas ouvert."],
  es: ["No encontrado: {0}. Cambia esta casilla en los ajustes.", "No se pudo abrir {0}."],
  de: ["Nicht gefunden: {0}. Ändere dieses Feld in den Einstellungen.", "{0} wurde nicht geöffnet."],
  it: ["Non trovato: {0}. Cambia questa casella nelle impostazioni.", "Impossibile aprire {0}."],
  pt: ["Não encontrado: {0}. Altere esta casa nas configurações.", "Não foi possível abrir {0}."],
  nl: ["Niet gevonden: {0}. Wijzig dit vak in de instellingen.", "{0} is niet geopend."],
  pl: ["Nie znaleziono: {0}. Zmień to pole w ustawieniach.", "Nie udało się otworzyć: {0}."],
  tr: ["Bulunamadı: {0}. Bu dilimi ayarlardan değiştirin.", "{0} açılamadı."],
  ru: ["Не найдено: {0}. Измените этот сектор в настройках.", "Не удалось открыть: {0}."],
  ar: ["غير موجود: {0}. غيّر هذا القسم في الإعدادات.", "تعذّر فتح {0}."],
  sv: ["Hittades inte: {0}. Ändra det här fältet i inställningarna.", "{0} öppnades inte."],
  ja: ["見つかりません：{0}。設定でこの区画を変更してください。", "{0} を開けませんでした。"],
  ko: ["찾을 수 없음: {0}. 설정에서 이 칸을 변경하세요.", "{0}을(를) 열 수 없습니다."],
  zh: ["未找到：{0}。请在设置中更改此格。", "未能打开 {0}。"],
};

const isThere = (target) => fs.promises.access(target).then(() => true, () => false);

/**
 * Opens a file, a folder or a program with the system, and says so when nothing opened.
 * @param say receives the sentence to show, in the language given by `locale`
 */
async function openPathOrSay(target, { shell, say, locale = "en", exists = isThere, platform = process.platform }) {
  const absent = async () => path.isAbsolute(target) && !(await exists(target));
  // Linux hands the path to the desktop and never hears back: look first.
  const failure = platform === "linux" && (await absent()) ? "absent" : await shell.openPath(target);
  if (!failure) return { ok: true };
  const [notFound, notOpened] = SENTENCES[locale] || SENTENCES.en;
  const name = path.basename(target) || target;
  const missing = await absent();
  say((missing ? notFound : notOpened).split("{0}").join(name));
  return { ok: false, error: missing ? "NOT_FOUND" : "OPEN_FAILED" };
}

module.exports = { openPathOrSay, SENTENCES };
