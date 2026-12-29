import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  BuiltinToolId,
  ClipboardItem,
  EyedropperEntry,
  KaonaEcosystemApp,
  LocalSendState,
  NetworkPortsState,
  PomodoroState,
  QuickSnippetItem,
  RoadmapSummaryState,
  SnapMode,
  SupportedLocale,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { haptics } from "../core/haptics";
import { KaonaIcon } from "../core/icons";
import { t, trText } from "../core/i18n";
import { tp } from "../core/i18nPanels";
import { ST, fmt, labelled } from "../core/i18nStudio";
import { generateQrMatrix } from "../core/qrCodeSvg";
import { firstSnippets } from "../core/quickSnippets";
import GlassSelect from "./GlassSelect";
import { useKaonaPill } from "../core/useKaonaKit";

interface MiniToolsProps {
  activeTool: BuiltinToolId;
  onSelectTool?: (tool: BuiltinToolId) => void;
  onClose?: () => void;
  clipboard: ClipboardItem[];
  scratchpadContent: string;
  onScratchpadChange: (val: string) => void;
  snippets?: QuickSnippetItem[];
  onSnippetsChange?: (next: QuickSnippetItem[]) => void;
  eyedropperHistory?: EyedropperEntry[];
  kaonaApps?: KaonaEcosystemApp[];
  isOverlayMode?: boolean;
  initialRoadmapTarget?: string;
  initialAutoDictate?: boolean;
  initialRoadmapText?: string;
  initialQrText?: string;
  initialQrSubtitle?: string;
  clipboardPrivacyGuard?: boolean;
  clipboardPaused?: boolean;
  onToggleClipboardPrivacy?: (enabled: boolean) => void;
  onToggleClipboardPause?: (paused: boolean) => void;
  locale?: SupportedLocale;
}

/** Places offered by the window tool; the name of each one is the text `snap.<mode>`. */
const SNAP_PRESETS: Array<{ mode: SnapMode; share: string; icon: string }> = [
  { mode: "left", share: "50 %", icon: "PanelLeft" },
  { mode: "right", share: "50 %", icon: "PanelRight" },
  { mode: "top", share: "50 %", icon: "Minimize2" },
  { mode: "bottom", share: "50 %", icon: "Minimize2" },
  { mode: "tl", share: "25 %", icon: "LayoutGrid" },
  { mode: "tr", share: "25 %", icon: "LayoutGrid" },
  { mode: "bl", share: "25 %", icon: "LayoutGrid" },
  { mode: "br", share: "25 %", icon: "LayoutGrid" },
  { mode: "third_left", share: "33 %", icon: "Columns2" },
  { mode: "third_center", share: "33 %", icon: "Columns2" },
  { mode: "third_right", share: "33 %", icon: "Columns2" },
  { mode: "center75", share: "75 %", icon: "Maximize2" },
  { mode: "maximize", share: "100 %", icon: "Maximize" },
  { mode: "next_monitor", share: "", icon: "MonitorUp" },
];

export function safeEvaluateMath(expr: string): string | null {
  const cleaned = expr
    .replace(/,/g, ".")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\bpi\b/gi, String(Math.PI))
    .replace(/\bsqrt\s*\(/gi, "Math.sqrt(")
    .replace(/\bsin\s*\(/gi, "Math.sin(")
    .replace(/\bcos\s*\(/gi, "Math.cos(")
    .replace(/\btan\s*\(/gi, "Math.tan(")
    .replace(/\babs\s*\(/gi, "Math.abs(")
    .replace(/\blog\s*\(/gi, "Math.log10(")
    .replace(/\^/g, "**")
    .trim();

  if (!cleaned) return null;
  // Allow only numbers, arithmetic operators, parens, whitespace, and Math.* calls we injected
  const strippedMath = cleaned.replace(/Math\.(sqrt|sin|cos|tan|abs|log10)/g, "");
  if (!/^[0-9+\-*/%.()\s]+$/.test(strippedMath)) return null;

  try {
    const fn = new Function(`"use strict"; return (${cleaned});`);
    const val = fn();
    if (typeof val === "number" && Number.isFinite(val)) {
      return Number.isInteger(val) ? String(val) : Number(val.toFixed(6)).toString();
    }
  } catch {
    return null;
  }
  return null;
}

export const MiniToolsModal: React.FC<MiniToolsProps> = ({
  activeTool,
  onSelectTool,
  onClose,
  clipboard,
  scratchpadContent,
  onScratchpadChange,
  snippets: externalSnippets,
  onSnippetsChange,
  eyedropperHistory = [],
  kaonaApps = [],
  isOverlayMode = false,
  initialRoadmapTarget,
  initialAutoDictate = false,
  initialRoadmapText,
  initialQrText,
  initialQrSubtitle,
  clipboardPrivacyGuard = true,
  clipboardPaused = false,
  onToggleClipboardPrivacy,
  onToggleClipboardPause,
  locale,
}) => {
  const effLocale: SupportedLocale = locale || "en";
  const [clipQuery, setClipQuery] = useState("");
  const [calcInput, setCalcInput] = useState("1920 / 16 * 9");
  const [calcCopied, setCalcCopied] = useState(false);

  // Converter state
  const [convPx, setConvPx] = useState("24");
  const [convBpm, setConvBpm] = useState("120");
  const [convWidth, setConvWidth] = useState("1920");
  const [convMb, setConvMb] = useState("2048");

  // Quick Snippets state (persisted in kaonawheel.config.json via onSnippetsChange)
  const [localSnippets, setLocalSnippets] = useState<QuickSnippetItem[]>(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem("kaona_wheel_snippets_v1");
    } catch {}
    return firstSnippets(externalSnippets, saved);
  });
  const snippets = externalSnippets ?? localSnippets;
  const updateSnippets = (next: QuickSnippetItem[]) => {
    setLocalSnippets(next);
    onSnippetsChange?.(next);
    try {
      localStorage.setItem("kaona_wheel_snippets_v1", JSON.stringify(next));
    } catch {}
  };
  const [newSnippetTitle, setNewSnippetTitle] = useState("");
  const [newSnippetBody, setNewSnippetBody] = useState("");

  // Ports & Dev Network state
  const [netState, setNetState] = useState<NetworkPortsState | null>(null);
  const [loadingPorts, setLoadingPorts] = useState(false);
  const [portFilter, setPortFilter] = useState("");
  const [portStatusMsg, setPortStatusMsg] = useState<string | null>(null);

  // QR Code Mobile state
  const [qrInput, setQrInput] = useState<string>(() => {
    const firstClip = clipboard.find((c) => c.kind === "text" && c.text)?.text;
    return firstClip && firstClip.length <= 240 ? firstClip.trim() : "https://example.com";
  });

  // Optional Remote Notes & Boards state (configured locally via private-integrations.json)
  const [roadmapTarget, setRoadmapTarget] = useState<string>(
    initialRoadmapTarget || "board1"
  );
  const [roadmapSummary, setRoadmapSummary] = useState<RoadmapSummaryState | null>(null);
  const [roadmapLoading, setRoadmapLoading] = useState(false);
  const [roadmapFolder, setRoadmapFolder] = useState<string>("Ideas");
  const [roadmapPriority, setRoadmapPriority] = useState<string>("");
  const [roadmapNoteText, setRoadmapNoteText] = useState<string>("");
  const [roadmapStatus, setRoadmapStatus] = useState<string | null>(null);
  const [dictatingActive, setDictatingActive] = useState<boolean>(false);
  const roadmapTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  // Kaona Kit 1.2.0 pill (s3·a3): the highlight slides between the tool tabs.
  const toolPillRef = useRef<HTMLDivElement | null>(null);
  useKaonaPill(toolPillRef, activeTool);

  // LocalSend & Drop Shelf state
  const [lsState, setLsState] = useState<LocalSendState | null>(null);
  const [lsStatus, setLsStatus] = useState<string | null>(null);
  const [lsSending, setLsSending] = useState(false);

  const refreshRoadmap = async (target: string) => {
    setRoadmapLoading(true);
    try {
      const sum = await wheelBridge.getRoadmapSummary(target);
      setRoadmapSummary(sum);
      if (sum.folders.length > 0 && !sum.folders.includes(roadmapFolder)) {
        setRoadmapFolder(sum.folders[0]);
      }
    } finally {
      setRoadmapLoading(false);
    }
  };

  const refreshLocalSend = async () => {
    const st = await wheelBridge.getLocalSendState();
    setLsState(st);
  };

  const refreshLocalPorts = async () => {
    setLoadingPorts(true);
    try {
      const state = await wheelBridge.listLocalPorts();
      setNetState(state);
    } finally {
      setLoadingPorts(false);
    }
  };

  useEffect(() => {
    if (initialRoadmapTarget) {
      setRoadmapTarget(initialRoadmapTarget);
    }
  }, [initialRoadmapTarget]);

  useEffect(() => {
    if (typeof initialRoadmapText === "string" && initialRoadmapText.trim()) {
      setRoadmapNoteText(initialRoadmapText);
    }
  }, [initialRoadmapText]);

  useEffect(() => {
    if (typeof initialQrText === "string" && initialQrText.trim()) {
      setQrInput(initialQrText.trim());
    }
  }, [initialQrText]);

  useEffect(() => {
    if (activeTool === "ports" || activeTool === "qrcode") {
      refreshLocalPorts();
    } else if (activeTool === "roadmaps") {
      refreshRoadmap(roadmapTarget);
    } else if (activeTool === "localsend") {
      refreshLocalSend();
    }
  }, [activeTool, roadmapTarget]);

  useEffect(() => {
    if (activeTool === "roadmaps" && initialAutoDictate) {
      const t = setTimeout(() => {
        roadmapTextareaRef.current?.focus();
        setDictatingActive(true);
        wheelBridge.triggerRoadmapDictation();
      }, 120);
      return () => clearTimeout(t);
    }
  }, [activeTool, initialAutoDictate]);

  useEffect(() => {
    wheelBridge
      .getRoadmapSummary(initialRoadmapTarget || "board1")
      .then((sum) => {
        setRoadmapSummary((prev) => prev || sum);
        if (sum.folders.length > 0) {
          setRoadmapFolder((prev) => (sum.folders.includes(prev) ? prev : sum.folders[0]));
        }
      })
      .catch(() => {});
  }, [initialRoadmapTarget]);

  const qrMatrix = useMemo(() => generateQrMatrix(qrInput || "https://example.com"), [qrInput]);

  // Persistent Background Pomodoro / Focus Timer state (synced with Electron main process)
  const [timerTotalSec, setTimerTotalSec] = useState(25 * 60);
  const [timerRemSec, setTimerRemSec] = useState(25 * 60);
  const [timerRunning, setTimerRunning] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    wheelBridge
      .getPomodoroState()
      .then((st) => {
        if (!st) return;
        setTimerTotalSec(st.totalSec);
        setTimerRemSec(st.remainingSec);
        setTimerRunning(st.running);
      })
      .catch(() => {});

    const unsub = wheelBridge.onEvent<PomodoroState>("pomodoro:state", (st) => {
      if (!st) return;
      setTimerTotalSec(st.totalSec);
      setTimerRemSec(st.remainingSec);
      setTimerRunning((prevRunning) => {
        if (prevRunning && !st.running && st.remainingSec === 0) {
          haptics.timerChime();
        }
        return st.running;
      });
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (
      isOverlayMode &&
      (activeTool === "clipboard" ||
        activeTool === "scratchpad" ||
        activeTool === "calculator" ||
        activeTool === "converter" ||
        activeTool === "snippets" ||
        activeTool === "roadmaps" ||
        activeTool === "localsend")
    ) {
      wheelBridge.setOverlayInteractive(true, true);
      if (activeTool === "roadmaps") {
        setTimeout(() => roadmapTextareaRef.current?.focus(), 40);
      } else {
        setTimeout(() => searchInputRef.current?.focus(), 30);
      }
    } else if (isOverlayMode) {
      wheelBridge.setOverlayInteractive(true, false);
    }
  }, [activeTool, isOverlayMode]);

  const filteredClipboard = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    if (!q) return clipboard;
    return clipboard.filter(
      (item) =>
        item.preview.toLowerCase().includes(q) ||
        (item.text && item.text.toLowerCase().includes(q))
    );
  }, [clipboard, clipQuery]);

  const calcResult = useMemo(() => safeEvaluateMath(calcInput), [calcInput]);

  const showRemoteBoardsTab = Boolean(roadmapSummary?.configured || activeTool === "roadmaps");
  const activeBoardMeta = useMemo(
    () =>
      (roadmapSummary?.boards || []).find((b) => b.id === roadmapTarget) ||
      roadmapSummary?.boards?.[0] ||
      null,
    [roadmapSummary, roadmapTarget]
  );

  const toolTabs: Array<{ id: BuiltinToolId; label: string; icon: string }> = [
    ...(showRemoteBoardsTab
      ? [{ id: "roadmaps" as const, label: trText(effLocale, "Roadmaps & Notes"), icon: "Compass" }]
      : []),
    { id: "localsend", label: `LocalSend & ${tp(effLocale, "shelf.title")}`, icon: "Send" },
    { id: "clipboard", label: trText(effLocale, "Presse-papiers"), icon: "ClipboardList" },
    { id: "snapper", label: trText(effLocale, "Ancrage Fenêtres"), icon: "LayoutPanelLeft" },
    { id: "snippets", label: trText(effLocale, "Snippets Rapides"), icon: "FileText" },
    { id: "converter", label: trText(effLocale, "Convertisseur"), icon: "Sliders" },
    { id: "ports", label: trText(effLocale, "Ports & Réseau"), icon: "TerminalSquare" },
    { id: "qrcode", label: trText(effLocale, "QR Code Mobile"), icon: "Grid2x2" },
    { id: "scratchpad", label: trText(effLocale, "Notes Rapides"), icon: "StickyNote" },
    { id: "timer", label: trText(effLocale, "Minuteur"), icon: "Timer" },
    { id: "calculator", label: trText(effLocale, "Calculatrice"), icon: "Calculator" },
  ];

  const formatMmSs = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  return (
    <div
      className={`k-card-elevated flex flex-col overflow-hidden shadow-2xl ${
        isOverlayMode ? "w-[620px] max-h-[520px] animate-wheel-bloom" : "w-full"
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Tool Switcher Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--k-line)]">
        <div ref={toolPillRef} className="flex items-center gap-1.5 flex-wrap">
          {toolTabs.map((tabItem) => {
            const active = activeTool === tabItem.id;
            return (
              <button
                key={tabItem.id}
                data-kpill-key={tabItem.id}
                type="button"
                onClick={() => onSelectTool?.(tabItem.id)}
                className={`flex items-center gap-1.5 px-3 rounded-[9px] text-xs font-medium transition cursor-pointer h-8 ${
                  active
                    ? "k-btn-accent"
                    : "text-[var(--k-muted)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)]"
                }`}
              >
                <KaonaIcon name={tabItem.icon} size={14} />
                <span>{tabItem.label}</span>
              </button>
            );
          })}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="k-aura k-aura--ghost k-aura--sm k-aura--icon"
            title={`${t(effLocale, "topbar.close")} (Esc)`}
          >
            <KaonaIcon name="X" size={16} />
          </button>
        )}
      </div>

      {/* 0A. OPTIONAL REMOTE NOTES & BOARDS (CONFIGURED VIA USER DATA) */}
      {activeTool === "roadmaps" && (
        <div className="p-4 space-y-3 overflow-y-auto max-h-[460px]">
          {roadmapSummary?.configured === false ? (
            <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-1.5">
              <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-2">
                <KaonaIcon name="Compass" size={14} className="text-[var(--k-accent)]" />
                <span>
                  {effLocale === "fr"
                    ? "Notes & Tableaux Distants non configurés"
                    : "Remote Notes & Boards not configured"}
                </span>
              </div>
              <p className="text-[11px] text-[var(--k-dim)] leading-relaxed">
                {effLocale === "fr"
                  ? "Ajoutez un fichier optionnel data/private-integrations.json dans votre dossier de données Kaolu Ring pour connecter un serveur de notes distant."
                  : "Add an optional data/private-integrations.json file inside your Kaolu Ring user data directory to connect a remote notes server."}
              </p>
            </div>
          ) : (
            <>
              {/* Quick Links Bar: Remote Dashboard & Configured Boards */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {roadmapSummary?.dashboardUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        wheelBridge.executeAction({
                          type: "system_action",
                          actionId: "open_remote_dashboard",
                        })
                      }
                      className="k-liquid k-liquid--sm"
                    >
                      <KaonaIcon name="Layers" size={12} className="text-[var(--k-accent)]" />
                      <span>{roadmapSummary.hostLabel || "Dashboard"}</span>
                      <KaonaIcon name="ExternalLink" size={10} className="text-[var(--k-dim)]" />
                    </button>
                  )}
                  {(roadmapSummary?.boards || []).map((b, bIdx) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() =>
                        wheelBridge.executeAction({
                          type: "system_action",
                          actionId: bIdx === 0 ? "open_remote_board_1" : "open_remote_board_2",
                        })
                      }
                      className="k-liquid k-liquid--sm"
                    >
                      <KaonaIcon
                        name={bIdx === 0 ? "Sparkles" : "Globe"}
                        size={12}
                        className="text-[var(--k-accent)]"
                      />
                      <span>{b.shortLabel || b.title}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => refreshRoadmap(roadmapTarget)}
                  className="k-liquid k-liquid--sm"
                >
                  <KaonaIcon name="RotateCcw" size={11} />
                  <span>{roadmapLoading ? "Sync…" : effLocale === "fr" ? ST(effLocale, "ui.refresh") : "Refresh"}</span>
                </button>
              </div>

              {/* Target Board Selector + Folder Selector */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <div className="k-seg k-seg--fill md:col-span-2" role="radiogroup">
                  <span className="k-seg__th" />
                  {(roadmapSummary?.boards && roadmapSummary.boards.length > 0
                    ? roadmapSummary.boards
                    : [
                        { id: "board1", title: "Board #1", shortLabel: "Board #1", url: "" },
                        { id: "board2", title: "Board #2", shortLabel: "Board #2", url: "" },
                      ]
                  ).map((b, bIdx) => {
                    const isActive =
                      roadmapTarget === b.id || (!activeBoardMeta && bIdx === 0);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setRoadmapTarget(b.id)}
                        role="radio"
                        aria-checked={isActive}
                      >
                        <KaonaIcon name={bIdx === 0 ? "Sparkles" : "Compass"} size={13} />
                        <span className="k-lab">{b.title}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  <GlassSelect
                    value={roadmapFolder}
                    onChange={(e) => setRoadmapFolder(e.target.value)}
                    className="flex-1"
                    title="Folder"
                  >
                    {(roadmapSummary?.folders || [roadmapFolder]).map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </GlassSelect>
                  <GlassSelect
                    value={roadmapPriority}
                    onChange={(e) => setRoadmapPriority(e.target.value)}
                    className="w-24"
                    title="Priority"
                  >
                    <option value="">{effLocale === "fr" ? "Normale" : "Normal"}</option>
                    <option value="high">{effLocale === "fr" ? "Haute" : "High"}</option>
                    <option value="urgent">{effLocale === "fr" ? "Urgente" : "Urgent"}</option>
                    <option value="low">{effLocale === "fr" ? "Basse" : "Low"}</option>
                  </GlassSelect>
                </div>
              </div>

              {/* Note Input + Voice Dictation with Kaolu Voice */}
              <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--k-muted)]">
                    {effLocale === "fr" ? "Nouvelle note dans" : "New note in"}{" "}
                    <strong className="text-[var(--k-accent)]">
                      {activeBoardMeta?.shortLabel || roadmapSummary?.title || roadmapTarget}
                    </strong>{" "}
                    → <strong className="text-[var(--k-fg)]">{roadmapFolder}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      roadmapTextareaRef.current?.focus();
                      const nextDictating = !dictatingActive;
                      setDictatingActive(nextDictating);
                      haptics.toggle(nextDictating);
                      wheelBridge.triggerRoadmapDictation();
                      setRoadmapStatus(
                        nextDictating
                          ? "Kaolu Voice active"
                          : "Kaolu Voice stopped"
                      );
                    }}
                    className={`px-2.5 rounded-[9px] text-[11px] font-medium flex items-center gap-1.5 border cursor-pointer h-8 ${
                      dictatingActive
                        ? "k-btn-accent animate-pulse"
                        : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line-strong)] text-[var(--k-fg)]"
                    }`}
                  >
                    <KaonaIcon name="Mic" size={12} className="text-[var(--k-accent)]" />
                    <span>
                      {dictatingActive
                        ? effLocale === "fr"
                          ? "Arrêter Dictée"
                          : "Stop Dictation"
                        : effLocale === "fr"
                        ? "Dicter avec Kaolu Voice"
                        : "Dictate with Kaolu Voice"}
                    </span>
                  </button>
                </div>

                <textarea
                  ref={roadmapTextareaRef}
                  value={roadmapNoteText}
                  onChange={(e) => setRoadmapNoteText(e.target.value)}
                  onKeyDown={async (e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      if (!roadmapNoteText.trim()) return;
                      const res = await wheelBridge.addRoadmapNote({
                        target: roadmapTarget,
                        folder: roadmapFolder,
                        text: roadmapNoteText,
                        priority: roadmapPriority || undefined,
                      });
                      if (res.ok) {
                        setRoadmapNoteText("");
                        setDictatingActive(false);
                        if (res.summary) setRoadmapSummary(res.summary);
                        setRoadmapStatus(
                          `${activeBoardMeta?.shortLabel || roadmapSummary?.title || roadmapTarget} (${roadmapFolder})`
                        );
                      } else {
                        setRoadmapStatus(res.error || "SSH error");
                      }
                    }
                  }}
                  rows={3}
                  placeholder={
                    effLocale === "fr"
                      ? "Écrivez ou dictez votre note… (Ctrl+Entrée pour envoyer)"
                      : "Write or dictate your note… (Ctrl+Enter to send)"
                  }
                  className="w-full p-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] resize-none focus:outline-none focus:border-[var(--k-accent)]"
                />

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--k-dim)] truncate">
                    {roadmapStatus ||
                      (effLocale === "fr"
                        ? "Ctrl+Entrée publie directement"
                        : "Ctrl+Enter publishes immediately")}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!roadmapNoteText.trim()) return;
                      setRoadmapStatus("Sync…");
                      const res = await wheelBridge.addRoadmapNote({
                        target: roadmapTarget,
                        folder: roadmapFolder,
                        text: roadmapNoteText,
                        priority: roadmapPriority || undefined,
                      });
                      if (res.ok) {
                        setRoadmapNoteText("");
                        setDictatingActive(false);
                        if (res.summary) setRoadmapSummary(res.summary);
                        setRoadmapStatus(
                          `${activeBoardMeta?.shortLabel || roadmapSummary?.title || roadmapTarget} (${roadmapFolder})`
                        );
                      } else {
                        setRoadmapStatus(res.error || "SSH error");
                      }
                    }}
                    className="k-liquid k-liquid--accent k-liquid--sm shrink-0"
                  >
                    <KaonaIcon name="Plus" size={13} />
                    <span>{effLocale === "fr" ? "Ajouter la note" : "Add Note"}</span>
                  </button>
                </div>
              </div>

              {/* Live Existing Notes from the Selected Board */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--k-dim)] px-1">
                  <span>
                    {(roadmapSummary?.notes || []).length} notes —{" "}
                    {roadmapSummary?.online
                      ? roadmapSummary.hostLabel || "Online"
                      : effLocale === "fr"
                      ? "Hors-ligne"
                      : "Offline"}
                  </span>
                  <span>Prompt AI</span>
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {(roadmapSummary?.notes || []).slice(0, 20).map((note) => (
                    <div
                      key={note.id}
                      className="p-2.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className="kg-meta">
                            {note.folder}
                          </span>
                          {note.priority && (
                            <span className="text-[11px] font-mono uppercase text-[var(--k-dim)]">
                              {note.priority}
                            </span>
                          )}
                        </div>
                        <div className="text-[var(--k-fg)] leading-snug break-words">{note.text}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const boardLbl =
                            activeBoardMeta?.shortLabel || roadmapSummary?.title || roadmapTarget;
                          const prompt = `${boardLbl} (${note.folder}):\n\n"${note.text}"`;
                          navigator.clipboard?.writeText(prompt);
                          setRoadmapStatus("Prompt copied");
                        }}
                        className="k-liquid k-liquid--sm shrink-0"
                      >
                        <span className="k-lab">Prompt IA</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 0B. LOCALSEND & DROP SHELF (LAN & OPTIONAL SSH PEER TRANSFER) */}
      {activeTool === "localsend" && (
        <div className="p-4 space-y-3 overflow-y-auto max-h-[460px]">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
            <div className="flex items-center gap-2">
              <KaonaIcon name="Send" size={15} className="text-[var(--k-accent)]" />
              <div>
                <div className="text-xs font-semibold text-[var(--k-fg)]">
                  {lsState?.scpConfigured && lsState.scpPeerLabel
                    ? `LocalSend & ${lsState.scpPeerLabel}`
                    : `LocalSend & ${tp(effLocale, "shelf.title")}`}
                </div>
                <div className="text-[11px] text-[var(--k-dim)]">
                  {ST(effLocale, "mt.sendIntro")}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {lsState?.scpConfigured && (
                <button
                  type="button"
                  disabled={lsSending}
                  onClick={async () => {
                    setLsSending(true);
                    setLsStatus(`Transfer → ${lsState.scpPeerLabel || "SSH Peer"}…`);
                    const res = await wheelBridge.sendFileViaLocalSend({ mode: "scp_peer" });
                    setLsSending(false);
                    if (res.state) setLsState(res.state);
                    setLsStatus(res.message || res.error || "OK");
                  }}
                  className="k-liquid k-liquid--accent k-liquid--sm"
                >
                  <KaonaIcon name="Send" size={12} />
                  <span>{lsState.scpPeerLabel || "SSH Peer"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const res = await wheelBridge.sendFileViaLocalSend({ mode: "capture_explorer" });
                  if (res.state) setLsState(res.state);
                  setLsStatus(res.message || res.error || "LocalSend");
                }}
                className="k-liquid k-liquid--sm"
              >
                <KaonaIcon name="Share2" size={12} className="text-[var(--k-accent)]" />
                <span>LocalSend</span>
              </button>
            </div>
          </div>

          {lsStatus && (
            <div className="px-3 py-1.5 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)] text-[11px] text-[var(--k-accent)] flex items-center justify-between">
              <span>{lsStatus}</span>
              <button
                type="button"
                onClick={() => setLsStatus(null)}
                className="text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer w-8 h-8 inline-flex items-center justify-center rounded-[9px]"
              >
                <KaonaIcon name="X" size={12} />
              </button>
            </div>
          )}

          {/* Known LocalSend Devices */}
          <div>
            <div className="text-[11px] font-medium text-[var(--k-muted)] mb-1.5">
              {ST(effLocale, "mt.devices")}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {(lsState?.devices || []).map((dev) => (
                <div
                  key={dev.id}
                  className="p-2.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                      {dev.alias}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--k-dim)]">
                      {dev.ip} · {dev.deviceModel}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {dev.canDirectScp && (
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await wheelBridge.sendFileViaLocalSend({
                            mode: "pick_file",
                          });
                          if (res.filePath) {
                            const scpRes = await wheelBridge.sendFileViaLocalSend({
                              filePath: res.filePath,
                              mode: "scp_peer",
                            });
                            if (scpRes.state) setLsState(scpRes.state);
                            setLsStatus(scpRes.message || "Sent");
                          }
                        }}
                        className="k-liquid k-liquid--accent k-liquid--sm"
                      >
                        <span className="k-lab">SCP…</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await wheelBridge.sendFileViaLocalSend({ mode: "pick_file" });
                        if (res.state) setLsState(res.state);
                        if (res.message) setLsStatus(res.message);
                      }}
                      className="k-liquid k-liquid--sm"
                    >
                      <span className="k-lab">LocalSend…</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Drop Shelf (Temporary File Staging Basket) + Recent Captures */}
          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-[var(--k-fg)] flex items-center gap-1.5">
                <KaonaIcon name="FolderOpen" size={13} className="text-[var(--k-accent)]" />
                <span>{tp(effLocale, "shelf.title")}</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    haptics.confirmFire();
                    wheelBridge.openDropShelf();
                  }}
                  className="k-liquid k-liquid--accent k-liquid--sm"
                  title={tp(effLocale, "shelf.dragOutHint")}
                >
                  <KaonaIcon name="Layers" size={11.5} />
                  <span>{tp(effLocale, "shelf.title")}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const st = await wheelBridge.shelfAction({ op: "add_selected" });
                    setLsState(st);
                    setLsStatus("Fichier sélectionné ajouté au Drop Shelf");
                  }}
                  className="k-liquid k-liquid--sm"
                >
                  <span className="k-lab">{ST(effLocale, "mt.addSelected")}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const st = await wheelBridge.shelfAction({ op: "pick_add" });
                    setLsState(st);
                  }}
                  className="k-liquid k-liquid--sm"
                >
                  <span className="k-lab">{ST(effLocale, "mt.browse")}</span>
                </button>
                {(lsState?.shelfFiles || []).length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const st = await wheelBridge.shelfAction({ op: "clear" });
                      setLsState(st);
                    }}
                    className="px-2 rounded-[9px] bg-[var(--k-surface)] text-[11px] text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer h-8 inline-flex items-center justify-center"
                  >
                    {ST(effLocale, "ui.empty")}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {[
                ...(lsState?.shelfFiles || []).map((fp) => ({
                  path: fp,
                  name: fp.split(/[\\/]/).pop() || fp,
                  tag: "Drop Shelf",
                })),
                ...(lsState?.recentFiles || [])
                  .filter((r) => !(lsState?.shelfFiles || []).includes(r.path))
                  .map((r) => ({
                    path: r.path,
                    name: r.name,
                    tag: ST(effLocale, "mt.recent"),
                  })),
              ].map((item) => (
                <div
                  key={item.path}
                  draggable
                  onDragStart={(e) => {
                    e.preventDefault();
                    haptics.confirmFire();
                    wheelBridge.startShelfNativeDrag([item.path]);
                  }}
                  className="p-2 rounded-lg bg-[var(--k-surface)] hover:border-[var(--k-accent)]/60 border border-[var(--k-line)] flex items-center justify-between gap-2 text-xs cursor-grab active:cursor-grabbing transition"
                  title={ST(effLocale, "mt.dragOut")}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="kg-meta">
                        {item.tag}
                      </span>
                      <span className="font-medium text-[var(--k-fg)] truncate">{item.name}</span>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--k-dim)] truncate mt-0.5">
                      {item.path}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {lsState?.scpConfigured && (
                      <button
                        type="button"
                        onClick={async () => {
                          setLsStatus(
                            `Transfer ${item.name} → ${lsState.scpPeerLabel || "SSH Peer"}…`
                          );
                          const res = await wheelBridge.sendFileViaLocalSend({
                            filePath: item.path,
                            mode: "scp_peer",
                          });
                          setLsStatus(res.message || res.error || "Sent");
                        }}
                        className="k-liquid k-liquid--accent k-liquid--sm"
                        title={`SCP → ${lsState.scpPeerLabel || "SSH Peer"}`}
                      >
                        <KaonaIcon name="Send" size={12} />
                        <span className="k-lab">SCP</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await wheelBridge.sendFileViaLocalSend({
                          filePath: item.path,
                          mode: "localsend",
                        });
                        setLsStatus(res.message || res.error || "LocalSend");
                      }}
                      className="px-2 rounded-[9px] bg-[var(--k-panel-2)] hover:text-[var(--k-accent)] text-[11px] cursor-pointer h-8 inline-flex items-center justify-center"
                      title={fmt(ST(effLocale, "mt.openIn"), "LocalSend")}
                    >
                      LocalSend
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        wheelBridge.shelfAction({ op: "copy_path", filePath: item.path });
                        setLsStatus(ST(effLocale, "ui.copied"));
                      }}
                      className="px-2 rounded-[9px] bg-[var(--k-panel-2)] text-[11px] text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer h-8 inline-flex items-center justify-center"
                      title={ST(effLocale, "ui.copyPath")}
                    >
                      {ST(effLocale, "mt.path")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 1. SMART CLIPBOARD HISTORY */}
      {activeTool === "clipboard" && (
        <div className="p-4 flex flex-col gap-3 overflow-hidden max-h-[450px]">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <KaonaIcon
                name="Search"
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--k-dim)]"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={clipQuery}
                onChange={(e) => setClipQuery(e.target.value)}
                placeholder={tp(effLocale, "tools.searchClipboard")}
                className="w-full pl-9 pr-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)] h-[38px]"
              />
            </div>

            <button
              type="button"
              onClick={() => onToggleClipboardPrivacy?.(!clipboardPrivacyGuard)}
              disabled={!onToggleClipboardPrivacy}
              className={`k-liquid k-liquid--sm${clipboardPrivacyGuard ? " k-liquid--accent" : ""}`}
              title={tp(effLocale, "onb.privacyTitle")}
            >
              <KaonaIcon name="Lock" size={12.5} />
              <span className="k-lab">
                {clipboardPrivacyGuard
                  ? tp(effLocale, "tools.privacyShieldOn")
                  : tp(effLocale, "tools.privacyShieldOff")}
              </span>
            </button>

            {onToggleClipboardPause && (
              <button
                type="button"
                onClick={() => onToggleClipboardPause(!clipboardPaused)}
                className={`k-liquid k-liquid--sm${clipboardPaused ? " k-liquid--accent" : ""}`}
                title={
                  clipboardPaused
                    ? tp(effLocale, "tools.resumeClipboard")
                    : tp(effLocale, "tools.pauseClipboard")
                }
              >
                <KaonaIcon name={clipboardPaused ? "Play" : "Pause"} size={12.5} />
                <span className="k-lab">
                  {clipboardPaused
                    ? tp(effLocale, "tools.resumeClipboard")
                    : tp(effLocale, "tools.pauseClipboard")}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => wheelBridge.clearClipboardHistory()}
              className="k-liquid k-liquid--sm"
              title={tp(effLocale, "tools.clearUnpinned")}
            >
              <span className="k-lab">{tp(effLocale, "tools.clearUnpinned")}</span>
            </button>
          </div>

          <div className="overflow-y-auto space-y-1.5 pr-1 max-h-[340px]">
            {filteredClipboard.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--k-dim)]">
                {ST(effLocale, clipQuery.trim() ? "mt.clipNoMatch" : "mt.clipEmpty")}
              </div>
            ) : (
              filteredClipboard.map((item) => (
                <div
                  key={item.id}
                  className="group flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] transition"
                >
                  <button
                    type="button"
                    onClick={() => {
                      haptics.confirmFire();
                      wheelBridge.pasteClipboardItem(item.id);
                      onClose?.();
                    }}
                    className="flex-1 flex items-center gap-3 text-left min-w-0 cursor-pointer"
                  >
                    {item.kind === "image" && item.imageDataUrl ? (
                      <img
                        src={item.imageDataUrl}
                        alt={item.preview}
                        className="w-11 h-11 rounded-lg object-cover border border-[var(--k-line)] shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                        <KaonaIcon name="FileText" size={15} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-[var(--k-fg)] truncate font-medium">
                          {item.preview}
                        </span>
                        {item.kind === "image" && (
                          <span className="kg-meta shrink-0">
                            {item.width && item.height
                              ? `${item.width}×${item.height} ${tp(effLocale, "tools.losslessPng")}`
                              : tp(effLocale, "tools.losslessPng")}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                        {ST(effLocale, "mt.clipPaste")}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => wheelBridge.togglePinClipboardItem(item.id)}
                      className={`cursor-pointer transition w-8 h-8 inline-flex items-center justify-center rounded-[9px] ${
                        item.pinned
                          ? "text-[var(--k-accent)] bg-[var(--k-panel-2)]"
                          : "text-[var(--k-dim)] hover:text-[var(--k-fg)]"
                      }`}
                      title={item.pinned ? ST(effLocale, "mt.unpin") : ST(effLocale, "mt.pin")}
                    >
                      <KaonaIcon name="Pin" size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => wheelBridge.deleteClipboardItem(item.id)}
                      className="k-aura k-aura--ghost k-aura--sm k-aura--icon"
                      title={ST(effLocale, "ui.delete")}
                    >
                      <KaonaIcon name="Trash2" size={14} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 2. WINDOW SNAPPER */}
      {activeTool === "snapper" && (
        <div className="p-4 space-y-3">
          <div className="text-xs text-[var(--k-muted)]">
            {ST(effLocale, "mt.snapIntro")}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {SNAP_PRESETS.map((sp) => (
              <button
                key={sp.mode}
                type="button"
                onClick={() => {
                  haptics.confirmFire();
                  wheelBridge.snapTargetWindow(sp.mode);
                  onClose?.();
                }}
                className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] hover:border-[var(--k-accent)] text-left transition cursor-pointer"
              >
                <div className="w-8 h-8 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                  <KaonaIcon name={sp.icon} size={16} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--k-fg)] truncate">
                    {ST(effLocale, `snap.${sp.mode}`)}
                  </div>
                  {sp.share && <div className="text-[11px] text-[var(--k-dim)]">{sp.share}</div>}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 3. FLOATING QUICK SCRATCHPAD */}
      {activeTool === "scratchpad" && (
        <div className="p-4 flex flex-col gap-2.5">
          <div className="flex items-center justify-between text-xs text-[var(--k-dim)]">
            <span>{ST(effLocale, "mt.noteIntro")}</span>
            <span>{fmt(ST(effLocale, "mt.chars"), scratchpadContent.length)}</span>
          </div>
          <textarea
            value={scratchpadContent}
            onChange={(e) => {
              onScratchpadChange(e.target.value);
              wheelBridge.saveScratchpad(e.target.value);
            }}
            rows={9}
            placeholder={ST(effLocale, "mt.notePlaceholder")}
            className="w-full p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs leading-relaxed text-[var(--k-fg)] font-mono resize-none focus:outline-none focus:border-[var(--k-accent)]"
          />
        </div>
      )}

      {/* 4. POMODORO / FOCUS TIMER */}
      {activeTool === "timer" && (
        <div className="p-5 flex flex-col items-center gap-4">
          <div className="text-4xl font-semibold tracking-tight font-mono text-[var(--k-fg)]">
            {formatMmSs(timerRemSec)}
          </div>
          <div className="w-full max-w-xs h-1.5 rounded-full bg-[var(--k-panel-2)] overflow-hidden">
            <div
              className="h-full bg-[var(--k-accent)] transition-all duration-300"
              style={{
                width: `${Math.max(0, Math.min(100, (timerRemSec / Math.max(1, timerTotalSec)) * 100))}%`,
              }}
            />
          </div>
          <div className="flex items-center gap-2">
            {[
              { label: "5 min", sec: 5 * 60 },
              { label: "15 min", sec: 15 * 60 },
              { label: "25 min", sec: 25 * 60 },
              { label: "50 min", sec: 50 * 60 },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={async () => {
                  const st = await wheelBridge.controlPomodoro({
                    op: "set_duration",
                    durationSec: p.sec,
                    label: p.label,
                  });
                  setTimerRunning(st.running);
                  setTimerTotalSec(st.totalSec);
                  setTimerRemSec(st.remainingSec);
                }}
                className="k-liquid k-liquid--sm"
              >
                <span className="k-lab">{p.label}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={async () => {
                const st = await wheelBridge.controlPomodoro({ op: "toggle" });
                setTimerRunning(st.running);
                setTimerTotalSec(st.totalSec);
                setTimerRemSec(st.remainingSec);
              }}
              className="k-liquid k-liquid--accent k-liquid--sm"
            >
              <KaonaIcon name={timerRunning ? "Pause" : "Play"} size={14} />
              <span>{timerRunning ? ST(effLocale, "mt.timerPause") : ST(effLocale, "mt.timerStart")}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const st = await wheelBridge.controlPomodoro({ op: "reset" });
                setTimerRunning(st.running);
                setTimerTotalSec(st.totalSec);
                setTimerRemSec(st.remainingSec);
              }}
              className="k-liquid k-liquid--sm"
            >
              <span className="k-lab">{ST(effLocale, "ui.reset")}</span>
            </button>
          </div>
        </div>
      )}

      {/* 5. EXPRESS CALCULATOR */}
      {activeTool === "calculator" && (
        <div className="p-4 space-y-3">
          <div className="text-xs text-[var(--k-dim)]">
            {ST(effLocale, "mt.calcIntro")}
          </div>
          <input
            ref={searchInputRef}
            type="text"
            value={calcInput}
            onChange={(e) => {
              setCalcInput(e.target.value);
              setCalcCopied(false);
            }}
            placeholder={"(2560 * 1440) / 1000000"}
            className="w-full px-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] font-mono text-sm text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)] h-[38px]"
          />
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-[var(--k-dim)]">{ST(effLocale, "mt.calcResult")}</div>
              <div className="text-2xl font-mono font-semibold text-[var(--k-accent)] mt-0.5">
                {calcResult ?? "—"}
              </div>
            </div>
            {calcResult && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(calcResult).catch(() => {});
                  setCalcCopied(true);
                  haptics.confirmFire();
                }}
                className="k-liquid k-liquid--accent k-liquid--sm"
              >
                <KaonaIcon name={calcCopied ? "Check" : "Copy"} size={14} />
                <span>{calcCopied ? ST(effLocale, "ui.copied") : ST(effLocale, "ui.copy")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 6. CONVERTER (CSS px/rem, BPM -> ms Audio/Video, Aspect Ratio 16:9 / 9:16, Storage) */}
      {activeTool === "converter" && (
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3.5 overflow-y-auto max-h-[450px]">
          {/* CSS px <-> rem */}
          <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center justify-between">
              <span>{ST(effLocale, "mt.convCss")}</span>
              <KaonaIcon name="Code2" size={13} className="text-[var(--k-accent)]" />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={convPx}
                aria-label="px"
                onChange={(e) => setConvPx(e.target.value)}
                className="w-24 h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
              />
              <span className="text-xs text-[var(--k-dim)]">px =</span>
              <button
                type="button"
                onClick={() => {
                  const rem = `${Number((Number(convPx || 0) / 16).toFixed(4))}rem`;
                  navigator.clipboard?.writeText(rem);
                  haptics.confirmFire();
                }}
                className="k-liquid k-liquid--accent k-liquid--sm"
                title={ST(effLocale, "mt.clickCopy")}
              >
                <span className="k-lab">{Number((Number(convPx || 0) / 16).toFixed(4))}rem</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const tw = `text-[${convPx}px]`;
                  navigator.clipboard?.writeText(tw);
                  haptics.confirmFire();
                }}
                className="k-liquid k-liquid--sm"
              >
                <span className="k-lab">Tailwind</span>
              </button>
            </div>
          </div>

          {/* Audio / Video BPM -> Delay & Frame Time */}
          <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center justify-between">
              <span>{ST(effLocale, "mt.convBpm")}</span>
              <KaonaIcon name="Music" size={13} className="text-[var(--k-accent)]" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="number"
                value={convBpm}
                aria-label="BPM"
                onChange={(e) => setConvBpm(e.target.value)}
                className="w-20 h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
              />
              <span className="text-[11px] text-[var(--k-dim)]">BPM</span>
              {(() => {
                const bpm = Math.max(1, Number(convBpm) || 120);
                const q = Math.round(60000 / bpm);
                return [
                  { l: "1/4", v: `${q} ms` },
                  { l: "1/8", v: `${Math.round(q / 2)} ms` },
                  { l: "1/8.", v: `${Math.round(q * 0.75)} ms` },
                  { l: "1/16", v: `${Math.round(q / 4)} ms` },
                ].map((it) => (
                  <button
                    key={it.l}
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(it.v);
                      haptics.confirmFire();
                    }}
                    className="k-liquid k-liquid--sm"
                  >
                    <span className="k-lab">{labelled(effLocale, it.l)}</span> <span className="text-[var(--k-accent)]">{it.v}</span>
                  </button>
                ));
              })()}
            </div>
          </div>

          {/* Video Aspect Ratios (16:9, 9:16, 21:9) */}
          <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center justify-between">
              <span>{ST(effLocale, "mt.convRes")}</span>
              <KaonaIcon name="Film" size={13} className="text-[var(--k-accent)]" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="number"
                value={convWidth}
                aria-label="px"
                onChange={(e) => setConvWidth(e.target.value)}
                className="w-24 h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
              />
              <span className="text-[11px] text-[var(--k-dim)]">{ST(effLocale, "mt.convWide")}</span>
              {(() => {
                const w = Math.max(1, Number(convWidth) || 1920);
                return [
                  { l: "16:9", dim: `${w}×${Math.round((w * 9) / 16)}` },
                  { l: "9:16", dim: `${w}×${Math.round((w * 16) / 9)}` },
                  { l: "21:9", dim: `${w}×${Math.round((w * 9) / 21)}` },
                ].map((r) => (
                  <button
                    key={r.l}
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(r.dim);
                      haptics.confirmFire();
                    }}
                    className="k-liquid k-liquid--sm"
                  >
                    <span className="k-lab">{labelled(effLocale, r.l)}</span> <span className="text-[var(--k-accent)]">{r.dim}</span>
                  </button>
                ));
              })()}
            </div>
          </div>

          {/* Storage Mo <-> Go */}
          <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center justify-between">
              <span>{ST(effLocale, "mt.convSize")}</span>
              <KaonaIcon name="HardDrive" size={13} className="text-[var(--k-accent)]" />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={convMb}
                aria-label={ST(effLocale, "mt.mb")}
                onChange={(e) => setConvMb(e.target.value)}
                className="w-24 h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
              />
              <span className="text-xs text-[var(--k-dim)]">{`${ST(effLocale, "mt.mb")} =`}</span>
              <button
                type="button"
                onClick={() => {
                  const gb = `${Number((Number(convMb || 0) / 1024).toFixed(3))} Go`;
                  navigator.clipboard?.writeText(gb);
                  haptics.confirmFire();
                }}
                className="k-liquid k-liquid--accent k-liquid--sm"
              >
                <span className="k-lab">{Number((Number(convMb || 0) / 1024).toFixed(3))} {ST(effLocale, "mt.gb")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. QUICK SNIPPETS & PROMPTS */}
      {activeTool === "snippets" && (
        <div className="p-4 space-y-3 overflow-y-auto max-h-[450px]">
          {snippets.length === 0 && (
            <p className="py-3 text-center text-xs text-[var(--k-dim)]">{ST(effLocale, "mt.snipEmpty")}</p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {snippets.map((sn) => (
              <div
                key={sn.id}
                className="p-3 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-start justify-between gap-2"
              >
                <button
                  type="button"
                  onClick={() => {
                    haptics.confirmFire();
                    wheelBridge.executeAction({ type: "text_snippet", text: sn.body });
                    onClose?.();
                  }}
                  className="text-left flex-1 min-w-0 cursor-pointer"
                >
                  <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                    {sn.title}
                  </div>
                  <div className="text-[11px] text-[var(--k-dim)] line-clamp-2 mt-0.5 font-mono">
                    {sn.body}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = snippets.filter((x) => x.id !== sn.id);
                    updateSnippets(next);
                  }}
                  className="k-aura k-aura--ghost k-aura--sm k-aura--icon shrink-0"
                  title={ST(effLocale, "ui.delete")}
                >
                  <KaonaIcon name="Trash2" size={13} />
                </button>
              </div>
            ))}
          </div>

          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
            <div className="text-[11px] font-semibold text-[var(--k-muted)]">
              {ST(effLocale, "mt.snipAdd")}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={newSnippetTitle}
                onChange={(e) => setNewSnippetTitle(e.target.value)}
                placeholder={ST(effLocale, "mt.snipTitle")}
                className="w-48 h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
              />
              <input
                type="text"
                value={newSnippetBody}
                onChange={(e) => setNewSnippetBody(e.target.value)}
                placeholder={ST(effLocale, "mt.snipBody")}
                className="flex-1 min-w-[200px] h-8 px-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newSnippetTitle.trim() || !newSnippetBody.trim()) return;
                  const next = [
                    ...snippets,
                    {
                      id: `sn_${Date.now()}`,
                      title: newSnippetTitle.trim(),
                      body: newSnippetBody,
                    },
                  ];
                  updateSnippets(next);
                  setNewSnippetTitle("");
                  setNewSnippetBody("");
                }}
                className="k-liquid k-liquid--accent k-liquid--sm"
              >
                <span className="k-lab">{ST(effLocale, "prof.add")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. PORTS LOCAUX, SERVEURS DEV & RÉSEAU */}
      {activeTool === "ports" && (
        <div className="p-4 space-y-3 overflow-y-auto max-h-[450px]">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <KaonaIcon name="Wifi" size={14} className="text-[var(--k-accent)]" />
                <span className="text-[var(--k-dim)]">{ST(effLocale, "mt.lanIp")}</span>
                <button
                  type="button"
                  onClick={() => {
                    if (netState?.localIp) {
                      navigator.clipboard?.writeText(netState.localIp);
                      setPortStatusMsg(ST(effLocale, "ui.copied"));
                    }
                  }}
                  className="font-mono font-semibold text-[var(--k-fg)] hover:text-[var(--k-accent)] cursor-pointer h-8 inline-flex items-center justify-center"
                  title={ST(effLocale, "mt.clickCopy")}
                >
                  {netState?.localIp || "127.0.0.1"}
                </button>
              </div>
              <span className="text-[var(--k-line-strong)]">·</span>
              <button
                type="button"
                onClick={async () => {
                  const res = await wheelBridge.toggleKeepAwake();
                  setNetState((prev) => (prev ? { ...prev, keepAwake: res.keepAwake } : prev));
                  setPortStatusMsg(
                    res.keepAwake
                      ? ST(effLocale, "mt.awakeOn")
                      : ST(effLocale, "mt.awakeOff")
                  );
                }}
                className={`px-2.5 rounded-[9px] text-[11px] font-medium flex items-center gap-1.5 border cursor-pointer h-8 ${
                  netState?.keepAwake
                    ? "k-btn-accent"
                    : "bg-[var(--k-surface)] border-[var(--k-line)] text-[var(--k-muted)]"
                }`}
              >
                <KaonaIcon name="Zap" size={12} />
                <span>{netState?.keepAwake ? ST(effLocale, "mt.awakeOn") : ST(effLocale, "mt.awakeOff")}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  const res = await wheelBridge.flushDns();
                  setPortStatusMsg(res.ok ? ST(effLocale, "mt.dnsOk") : ST(effLocale, "mt.dnsFail"));
                }}
                className="k-liquid k-liquid--sm"
              >
                <span className="k-lab">{ST(effLocale, "mt.flushDns")}</span>
              </button>
              <button
                type="button"
                onClick={refreshLocalPorts}
                className="k-liquid k-liquid--sm"
              >
                <KaonaIcon name="RotateCcw" size={12} />
                <span>{loadingPorts ? `${ST(effLocale, "ui.refresh")}…` : ST(effLocale, "ui.refresh")}</span>
              </button>
            </div>
          </div>

          {portStatusMsg && (
            <div className="px-3 py-1.5 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)] text-[11px] text-[var(--k-accent)] flex items-center justify-between">
              <span>{portStatusMsg}</span>
              <button
                type="button"
                onClick={() => setPortStatusMsg(null)}
                className="text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer w-8 h-8 inline-flex items-center justify-center rounded-[9px]"
              >
                <KaonaIcon name="X" size={12} />
              </button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={portFilter}
              onChange={(e) => setPortFilter(e.target.value)}
              placeholder={ST(effLocale, "mt.portFilter")}
              className="flex-1 h-8 px-3 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
            />
          </div>

          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
            {(netState?.ports || [])
              .filter((p) => {
                if (!portFilter.trim()) return true;
                const q = portFilter.toLowerCase();
                return (
                  String(p.port).includes(q) ||
                  p.processName.toLowerCase().includes(q) ||
                  String(p.pid).includes(q)
                );
              })
              .map((p) => {
                const lanUrl = `http://${netState?.localIp || "127.0.0.1"}:${p.port}`;
                const localUrl = `http://localhost:${p.port}`;
                return (
                  <div
                    key={`${p.port}_${p.pid}`}
                    className="p-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="kg-meta">
                        :{p.port}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--k-fg)] truncate">
                          {p.processName}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--k-dim)]">
                          PID {p.pid} · {p.address}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          wheelBridge.executeAction({
                            type: "open_target",
                            targetKind: "url",
                            target: localUrl,
                          })
                        }
                        className="k-liquid k-liquid--sm"
                      >
                        <span className="k-lab">{ST(effLocale, "ui.open")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(lanUrl);
                          setPortStatusMsg(labelled(effLocale, ST(effLocale, "ui.copied"), lanUrl));
                        }}
                        className="k-liquid k-liquid--sm"
                        title={ST(effLocale, "mt.copyLan")}
                      >
                        <span className="k-lab">{ST(effLocale, "mt.copyLan")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setQrInput(lanUrl);
                          onSelectTool?.("qrcode");
                        }}
                        className="k-liquid k-liquid--sm"
                        title={ST(effLocale, "mt.qrShow")}
                      >
                        <span className="k-lab">{ST(effLocale, "mt.qr")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await wheelBridge.killPortProcess(p.pid);
                          if (res.ok) {
                            setPortStatusMsg(`Processus ${p.processName} (:${p.port}) arrêté`);
                            refreshLocalPorts();
                          } else {
                            setPortStatusMsg(res.error || "Impossible d’arrêter ce processus");
                          }
                        }}
                        className="k-liquid k-liquid--sm kg-danger"
                        title={ST(effLocale, "mt.stopProgram")}
                      >
                        <span className="k-lab">{ST(effLocale, "mt.stop")}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* 9. QR CODE MOBILE INSTANTANÉ (100% HORS-LIGNE ISO/IEC 18004) */}
      {activeTool === "qrcode" && (
        <div className="p-4 grid grid-cols-1 md:grid-cols-[210px_1fr] gap-4 items-center overflow-y-auto max-h-[450px]">
          <div className="flex flex-col items-center justify-center p-3 rounded-2xl bg-white shadow-inner mx-auto">
            <svg
              viewBox={`0 0 ${qrMatrix.length + 4} ${qrMatrix.length + 4}`}
              className="w-44 h-44"
              shapeRendering="crispEdges"
            >
              <rect width={qrMatrix.length + 4} height={qrMatrix.length + 4} fill="#ffffff" />
              {qrMatrix.map((row, r) =>
                row.map((dark, c) =>
                  dark ? (
                    <rect key={`${r}_${c}`} x={c + 2} y={r + 2} width={1} height={1} fill="#090d11" />
                  ) : null
                )
              )}
            </svg>
            <div className="text-[11px] font-mono text-slate-600 mt-1.5">
              {ST(effLocale, "mt.qrScan")}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <div className="text-xs font-semibold text-[var(--k-fg)]">
                {initialQrSubtitle || ST(effLocale, "mt.qrTitle")}
              </div>
              <p className="text-[11px] text-[var(--k-dim)] mt-0.5">
                {ST(effLocale, "mt.qrIntro")}
              </p>
            </div>

            <textarea
              value={qrInput}
              onChange={(e) => setQrInput(e.target.value)}
              rows={3}
              placeholder={ST(effLocale, "mt.qrPlaceholder")}
              className="w-full p-2.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const latestText = clipboard.find((c) => c.kind === "text" && c.text)?.text;
                  if (latestText) setQrInput(latestText.slice(0, 240));
                }}
                className="k-liquid k-liquid--accent k-liquid--sm"
              >
                <KaonaIcon name="ClipboardPaste" size={13} />
                <span>{ST(effLocale, "mt.fromClip")}</span>
              </button>

              {(netState?.ports || []).slice(0, 4).map((p) => {
                const lanUrl = `http://${netState?.localIp || "127.0.0.1"}:${p.port}`;
                return (
                  <button
                    key={p.port}
                    type="button"
                    onClick={() => setQrInput(lanUrl)}
                    className="k-liquid k-liquid--sm"
                  >
                    <span className="k-lab">LAN :{p.port}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Optional footer inside the Studio: eyedropper history */}
      {!isOverlayMode && eyedropperHistory.length > 0 && (
        <div className="p-4 border-t border-[var(--k-line)]">
          {/* Eyedropper Swatches */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-[var(--k-fg)]">
                {ST(effLocale, "mt.colors")}
              </span>
              <button
                type="button"
                onClick={() => wheelBridge.pickScreenColor("OKLCH")}
                className="text-[11px] text-[var(--k-accent)] hover:underline cursor-pointer h-6 inline-flex items-center"
              >
                {ST(effLocale, "mt.pickColor")}
              </button>
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {eyedropperHistory.slice(0, 6).map((col) => (
                <div
                  key={col.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-5 h-5 rounded-md border border-white/20 shrink-0"
                      style={{ backgroundColor: col.hex }}
                    />
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--k-fg)]">{col.hex}</div>
                      <div className="font-mono text-[11px] text-[var(--k-dim)] truncate">
                        {col.oklch}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { label: "HEX", val: col.hex },
                      { label: "RGB", val: col.rgb },
                      { label: "OKLCH", val: col.oklch },
                    ].map((fmt) => (
                      <button
                        key={fmt.label}
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(fmt.val)}
                        className="px-2 rounded-[9px] bg-[var(--k-panel-2)] hover:text-[var(--k-accent)] text-[11px] font-mono cursor-pointer h-8 inline-flex items-center justify-center"
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
