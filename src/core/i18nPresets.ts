import type { SupportedLocale } from "../types/wheel";

/**
 * Names and second lines of the gesture presets, saved in French in the settings. They are
 * translated when shown, so profiles already saved follow the language too.
 * Order: en, es, de, it, pt, nl, pl, tr, ru, ar, sv, ja, ko, zh. French is the saved text.
 */
export const PRESET_LOCALE_ORDER: readonly SupportedLocale[] = [
  "en", "es", "de", "it", "pt", "nl", "pl", "tr", "ru", "ar", "sv", "ja", "ko", "zh",
];

/** Direction shown before " · ", also used for the arrow keys after Ctrl+Win+ and Alt+. */
export const PRESET_DIRECTIONS: Record<string, readonly string[]> = {
  "Haut": ["Up", "Arriba", "Oben", "Su", "Cima", "Omhoog", "Góra", "Yukarı", "Вверх", "أعلى", "Upp", "上", "위", "上"],
  "Bas": ["Down", "Abajo", "Unten", "Giù", "Baixo", "Omlaag", "Dół", "Aşağı", "Вниз", "أسفل", "Ned", "下", "아래", "下"],
  "Gauche": ["Left", "Izquierda", "Links", "Sinistra", "Esquerda", "Links", "Lewo", "Sol", "Влево", "يسار", "Vänster", "左", "왼쪽", "左"],
  "Droite": ["Right", "Derecha", "Rechts", "Destra", "Direita", "Rechts", "Prawo", "Sağ", "Вправо", "يمين", "Höger", "右", "오른쪽", "右"],
};

export const PRESET_ROWS: Record<string, readonly string[]> = {
  // Second lines, after the direction.
  "Audio par App": ["Per-app audio", "Audio por app", "Audio pro App", "Audio per app", "Áudio por app", "Audio per app", "Dźwięk aplikacji", "Uygulama sesi", "Звук приложений", "صوت كل تطبيق", "Ljud per app", "アプリ別の音量", "앱별 오디오", "应用音量"],
  "Fenêtres actives": ["Active windows", "Ventanas activas", "Aktive Fenster", "Finestre attive", "Janelas ativas", "Actieve vensters", "Aktywne okna", "Açık pencereler", "Активные окна", "النوافذ النشطة", "Aktiva fönster", "開いているウィンドウ", "활성 창", "活动窗口"],
  "Cinéma / Studio": ["Cinema / Studio", "Cine / Estudio", "Kino / Studio", "Cinema / Studio", "Cinema / Estúdio", "Bioscoop / Studio", "Kino / Studio", "Sinema / Stüdyo", "Кино / Студия", "سينما / استوديو", "Bio / Studio", "シネマ / スタジオ", "시네마 / 스튜디오", "影院 / 工作室"],
  "Plein écran": ["Full screen", "Pantalla completa", "Vollbild", "Schermo intero", "Ecrã inteiro", "Volledig scherm", "Pełny ekran", "Tam ekran", "Во весь экран", "ملء الشاشة", "Helskärm", "全画面", "전체 화면", "全屏"],
  "Média": ["Media", "Multimedia", "Medien", "Multimedia", "Multimédia", "Media", "Multimedia", "Medya", "Медиа", "الوسائط", "Media", "メディア", "미디어", "媒体"],
  "Casque ⇄ Enc.": ["Headset ⇄ Speakers", "Auriculares ⇄ Altavoces", "Kopfhörer ⇄ Boxen", "Cuffie ⇄ Casse", "Auscultadores ⇄ Colunas", "Koptelefoon ⇄ Boxen", "Słuchawki ⇄ Głośniki", "Kulaklık ⇄ Hoparlör", "Наушники ⇄ Колонки", "سماعة الرأس ⇄ مكبرات", "Hörlurar ⇄ Högtalare", "ヘッドホン ⇄ スピーカー", "헤드셋 ⇄ 스피커", "耳机 ⇄ 音箱"],
  "Mute Micro": ["Mute mic", "Silenciar micro", "Mikro stumm", "Muto microfono", "Silenciar microfone", "Microfoon uit", "Wycisz mikrofon", "Mikrofonu kapat", "Выключить микрофон", "كتم الميكروفون", "Stäng av mikrofonen", "マイクをミュート", "마이크 음소거", "麦克风静音"],
  "Volume Apps": ["App volume", "Volumen de apps", "App-Lautstärke", "Volume app", "Volume das apps", "App-volume", "Głośność aplikacji", "Uygulama sesi", "Громкость приложений", "مستوى صوت التطبيقات", "Appvolym", "アプリの音量", "앱 음량", "应用音量"],
  "Touche Win": ["Win key", "Tecla Win", "Win-Taste", "Tasto Win", "Tecla Win", "Win-toets", "Klawisz Win", "Win tuşu", "Клавиша Win", "مفتاح Win", "Win-tangenten", "Win キー", "Win 키", "Win 键"],
  "Toujours au 1er plan": ["Always on top", "Siempre visible", "Immer im Vordergrund", "Sempre in primo piano", "Sempre visível", "Altijd bovenop", "Zawsze na wierzchu", "Her zaman üstte", "Поверх всех окон", "في المقدمة دائمًا", "Alltid överst", "常に最前面", "항상 위에", "总在最前"],
  "Opacité 75%": ["Opacity 75%", "Opacidad 75 %", "Deckkraft 75 %", "Opacità 75%", "Opacidade 75%", "Dekking 75%", "Krycie 75%", "Opaklık %75", "Непрозрачность 75 %", "العتامة 75%", "Opacitet 75 %", "不透明度 75%", "불투명도 75%", "不透明度 75%"],
  "Mini-outil": ["Mini tool", "Miniherramienta", "Mini-Werkzeug", "Mini strumento", "Miniferramenta", "Minitool", "Mini narzędzie", "Mini araç", "Мини-инструмент", "أداة مصغّرة", "Miniverktyg", "ミニツール", "미니 도구", "迷你工具"],

  // Names.
  "Apps Ouvertes en Éventail": ["Open apps fan", "Abanico de apps abiertas", "Fächer offener Apps", "Ventaglio app aperte", "Leque de apps abertas", "Waaier met open apps", "Wachlarz otwartych aplikacji", "Açık uygulama yelpazesi", "Веер открытых приложений", "مروحة التطبيقات المفتوحة", "Solfjäder med öppna appar", "開いているアプリを扇形表示", "열린 앱 부채꼴", "已打开应用扇形菜单"],
  "Applications Ouvertes": ["Open applications", "Aplicaciones abiertas", "Offene Programme", "Applicazioni aperte", "Aplicações abertas", "Geopende programma's", "Otwarte aplikacje", "Açık uygulamalar", "Открытые приложения", "التطبيقات المفتوحة", "Öppna program", "開いているアプリ", "열린 앱", "已打开的应用"],
  "Bluetooth & Sorties Audio": ["Bluetooth & audio outputs", "Bluetooth y salidas de audio", "Bluetooth & Audioausgänge", "Bluetooth e uscite audio", "Bluetooth e saídas de áudio", "Bluetooth & audio-uitgangen", "Bluetooth i wyjścia audio", "Bluetooth ve ses çıkışları", "Bluetooth и аудиовыходы", "Bluetooth ومخارج الصوت", "Bluetooth och ljudutgångar", "Bluetooth と音声出力", "Bluetooth 및 오디오 출력", "蓝牙与音频输出"],
  "Mixeur Audio par Application": ["Per-app volume mixer", "Mezclador por aplicación", "Mixer pro Anwendung", "Mixer per applicazione", "Misturador por aplicação", "Mixer per programma", "Mikser dla aplikacji", "Uygulama başına mikser", "Микшер по приложениям", "خالط الصوت لكل تطبيق", "Mixer per program", "アプリ別ミキサー", "앱별 믹서", "分应用混音器"],
  "Fenêtre Fantôme": ["Ghost window", "Ventana fantasma", "Geisterfenster", "Finestra fantasma", "Janela fantasma", "Spookvenster", "Okno duch", "Hayalet pencere", "Окно-призрак", "نافذة شبحية", "Spökfönster", "ゴーストウィンドウ", "고스트 창", "幽灵窗口"],
  "Microphones d’Entrée + Mute": ["Input mics + mute", "Micrófonos + silenciar", "Eingangsmikrofone + Stumm", "Microfoni + muto", "Microfones + silenciar", "Microfoons + dempen", "Mikrofony + wyciszenie", "Mikrofonlar + sessize alma", "Микрофоны + выключение", "الميكروفونات + الكتم", "Mikrofoner + ljud av", "入力マイク + ミュート", "입력 마이크 + 음소거", "输入麦克风 + 静音"],
  "Dernières Captures & Fichiers": ["Recent captures & files", "Capturas y archivos recientes", "Letzte Aufnahmen & Dateien", "Catture e file recenti", "Capturas e ficheiros recentes", "Recente opnamen & bestanden", "Ostatnie zrzuty i pliki", "Son yakalamalar ve dosyalar", "Последние снимки и файлы", "أحدث اللقطات والملفات", "Senaste bilder och filer", "最近のキャプチャとファイル", "최근 캡처 및 파일", "最近的截图与文件"],
  "Volume App Active": ["Active app volume", "Volumen de la app activa", "Lautstärke der aktiven App", "Volume app attiva", "Volume da app ativa", "Volume actieve app", "Głośność aktywnej aplikacji", "Etkin uygulama sesi", "Громкость активного приложения", "صوت التطبيق النشط", "Aktiva appens volym", "使用中アプリの音量", "활성 앱 음량", "当前应用音量"],
  "Pistes Média": ["Media tracks", "Pistas multimedia", "Medientitel", "Brani multimediali", "Faixas multimédia", "Mediatracks", "Utwory", "Medya parçaları", "Медиатреки", "مقاطع الوسائط", "Mediaspår", "メディアのトラック", "미디어 트랙", "媒体曲目"],
  "Zoom (+ / −)": ["Zoom (+ / −)", "Zoom (+ / −)", "Zoom (+ / −)", "Zoom (+ / −)", "Zoom (+ / −)", "Zoom (+ / −)", "Powiększenie (+ / −)", "Yakınlaştırma (+ / −)", "Масштаб (+ / −)", "التكبير (+ / −)", "Zoom (+ / −)", "ズーム (+ / −)", "확대/축소 (+ / −)", "缩放 (+ / −)"],
  "Volume & Audio": ["Volume & audio", "Volumen y audio", "Lautstärke & Audio", "Volume e audio", "Volume e áudio", "Volume & audio", "Głośność i dźwięk", "Ses düzeyi ve ses", "Громкость и звук", "مستوى الصوت والصوتيات", "Volym och ljud", "音量とオーディオ", "음량 및 오디오", "音量与音频"],
  "Arc Audio": ["Audio arc", "Arco de audio", "Audio-Bogen", "Arco audio", "Arco de áudio", "Audioboog", "Łuk audio", "Ses yayı", "Аудиодуга", "قوس الصوت", "Ljudbåge", "オーディオアーク", "오디오 호", "音频弧"],
};

/** Second lines that read the same in every language: only the direction before them changes. */
const SAME_EVERYWHERE = new Set([
  "Win+Tab", "Win+K", "Win+D", "Alt+Tab", "Ctrl+Alt+Tab", "Ctrl++", "Ctrl+-", "50 %", "Focus", "WebP / WAV / MP4",
]);

/** A preset text in `locale`, or undefined when `raw` is not one of them (or the locale is French). */
export function presetText(locale: SupportedLocale, raw: string): string | undefined {
  const i = PRESET_LOCALE_ORDER.indexOf(locale);
  if (i < 0) return undefined;
  if (Object.hasOwn(PRESET_ROWS, raw)) return PRESET_ROWS[raw][i];
  const line = /^(Haut|Bas|Gauche|Droite) · (.+)$/.exec(raw);
  if (!line) return undefined;
  const [, direction, rest] = line;
  const arrow = /^(Ctrl\+Win\+|Alt\+)(Haut|Bas|Gauche|Droite)$/.exec(rest);
  const second = Object.hasOwn(PRESET_ROWS, rest)
    ? PRESET_ROWS[rest][i]
    : SAME_EVERYWHERE.has(rest)
      ? rest
      : arrow
        ? arrow[1] + PRESET_DIRECTIONS[arrow[2]][i]
        : undefined;
  // Anything else is the user's own text: left as it is.
  return second === undefined ? undefined : `${PRESET_DIRECTIONS[direction][i]} · ${second}`;
}
