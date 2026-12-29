import React from "react";
import { safeIconSrc } from "./safeImage";
import type { SupportedLocale, WheelSkinId, WheelSlice } from "../types/wheel";
import { describeAnnularSector, describeArcStroke, polarToCartesian } from "./wheelGeometry";
import { KaonaIcon } from "./icons";
import { trText } from "./i18n";
import { fitPillRing, fitRing } from "./textMetrics";
import { folderDots, LABEL_GAP, LABEL_LINE_HEIGHT, PILL_CORNER } from "./wheelLabelFit";

export {
  type WheelSkinMeta,
  type WheelRingModeMeta,
  WHEEL_SKINS,
  WHEEL_RING_MODES,
  TILE_COUNT_PRESETS,
  resizeProfileRing1NonDestructive,
  shortProfileLabel,
} from "./wheelSkinModel";

/** Icon and name of a slice, on one vertical axis, the block centred on (x, y). */
export function SliceContent(props: {
  x: number;
  y: number;
  icon: React.ReactNode;
  iconSize: number;
  lines: string[];
  fontSize: number;
  iconClass: string;
  textClass: string;
}): React.ReactElement {
  const { x, y, icon, iconSize, lines, fontSize, iconClass, textClass } = props;
  const lineHeight = fontSize * LABEL_LINE_HEIGHT;
  const height = iconSize + (lines.length > 0 ? LABEL_GAP + lineHeight * lines.length : 0);
  const width = 240;
  return (
    <foreignObject
      x={x - width / 2}
      y={y - height / 2}
      width={width}
      height={height}
      className="pointer-events-none"
      style={{ overflow: "visible" }}
    >
      <div className="flex flex-col items-center">
        <div className={`flex items-center justify-center shrink-0 ${iconClass}`} style={{ height: iconSize }}>
          {icon}
        </div>
        {lines.length > 0 && (
          <span
            dir="auto"
            className={`block text-center font-medium whitespace-pre ${textClass}`}
            style={{ marginTop: LABEL_GAP, fontSize, lineHeight: `${lineHeight}px` }}
          >
            {lines.join("\n")}
          </span>
        )}
      </div>
    </foreignObject>
  );
}

export function renderStyledWheelRing(opts: {
  slices: WheelSlice[];
  cx: number;
  cy: number;
  innerR: number;
  outerR: number;
  skin: WheelSkinId;
  locale: SupportedLocale;
  isOuterRing?: boolean;
  /** Slices of the other ring drawn at the same time; 0 when this one is alone. */
  otherRingCount?: number;
  dimmed?: boolean;
  sizeScale?: number;
  selectedIdx: number;
  bloomedIdx?: number | null;
  dragSourceIdx?: number | null;
  dragTargetIdx?: number | null;
  interactiveCursor?: boolean;
  onSliceClick?: (slice: WheelSlice, idx: number) => void;
  onSliceContextMenu?: (slice: WheelSlice, idx: number, e: React.MouseEvent<SVGGElement>) => void;
  onSlicePointerDown?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
  onSlicePointerEnter?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
  onSlicePointerUp?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
}): React.ReactNode {
  const {
    slices,
    cx,
    cy,
    innerR,
    outerR,
    skin,
    locale,
    isOuterRing = false,
    otherRingCount = 0,
    dimmed = false,
    sizeScale = 1,
    selectedIdx,
    bloomedIdx = null,
    dragSourceIdx = null,
    dragTargetIdx = null,
    interactiveCursor = false,
    onSliceClick,
    onSliceContextMenu,
    onSlicePointerDown,
    onSlicePointerEnter,
    onSlicePointerUp,
  } = opts;

  if (slices.length === 0) return null;

  const count = slices.length;
  const step = 360 / count;
  const hideLabels = skin === "compact_zen";
  const isPills = skin === "floating_pills";
  const sectorGap =
    skin === "tactical_hud"
      ? 4.4
      : skin === "soft_aura"
      ? 3.2
      : skin === "compact_zen"
      ? 2.4
      : isOuterRing
      ? 1.4
      : 1.8;

  const iconSize = Math.round((hideLabels ? 19 : isOuterRing ? 14 : 18) * sizeScale);
  const fontSizes = (isOuterRing ? [9.5, 9] : [10.5, 10, 9.5, 9]).map((size) => size * sizeScale);
  const labels = slices.map((slice) => (hideLabels ? "" : trText(locale, slice.label) || ""));

  const pill = isPills
    ? fitPillRing({ labels, innerR, outerR, iconSize, fontSizes, scale: sizeScale, isOuterRing, otherRingCount })
    : null;
  const pillH = pill?.height || 0;
  const midR = pill ? pill.radius : (innerR + outerR) * 0.5;

  // Where each icon and name go. Every name of the ring has the same size.
  const placed = (() => {
    if (hideLabels) return labels.map(() => ({ radius: midR, fontSize: fontSizes[0], lines: [] as string[] }));
    if (pill) return pill.names.map((name) => ({ ...name, radius: midR }));
    return fitRing(
      labels.map((text, idx) => ({
        text,
        shape: {
          innerR,
          // The mark of a slice that opens a fan or a folder sits along the outer edge.
          outerR: outerR - (slices[idx].pushPast || slices[idx].action.type === "sub_wheel" ? 7 * sizeScale : 0),
          midDeg: idx * step,
          spanDeg: step - sectorGap,
          padding: 3 * sizeScale,
        },
      })),
      { iconSize, fontSizes, maxLines: 3 }
    );
  })();

  return (
    <g style={{ opacity: dimmed ? 0.36 : 1 }}>
      {/* Skin-specific continuous underlay / orbital guides */}
      {skin === "minimal_orbit" && (
        <path
          d={describeAnnularSector(cx, cy, innerR + 2, outerR - 2, 0, 359.85, 0)}
          fill={isOuterRing ? "rgba(255,255,255,0.022)" : "var(--k-wheel-slice)"}
          stroke="var(--k-line)"
          strokeWidth={1}
        />
      )}

      {skin === "floating_pills" && (
        <circle
          cx={cx}
          cy={cy}
          r={midR}
          fill="none"
          stroke="var(--k-line)"
          strokeWidth={1}
          strokeDasharray="3 6"
        />
      )}

      {skin === "soft_aura" && !isOuterRing && (
        <circle
          cx={cx}
          cy={cy}
          r={outerR + 8}
          fill="var(--k-accent-soft)"
          opacity={0.32}
        />
      )}

      {skin === "tactical_hud" && !isOuterRing && (
        <g className="pointer-events-none" opacity={0.55}>
          {Array.from({ length: 24 }).map((_, tIdx) => {
            const deg = tIdx * 15;
            const isCard = deg % 90 === 0;
            const pIn = polarToCartesian(cx, cy, outerR + 4, deg);
            const pOut = polarToCartesian(cx, cy, outerR + (isCard ? 11 : 7), deg);
            return (
              <line
                key={deg}
                x1={pIn.x}
                y1={pIn.y}
                x2={pOut.x}
                y2={pOut.y}
                stroke={isCard ? "var(--k-accent)" : "var(--k-line-strong)"}
                strokeWidth={isCard ? 1.5 : 0.9}
              />
            );
          })}
        </g>
      )}

      {/* Individual Slices */}
      {slices.map((slice, idx) => {
        const startDeg = idx * step - step / 2;
        const endDeg = startDeg + step;
        const midDeg = idx * step;
        const isSelected = selectedIdx === idx || bloomedIdx === idx;
        const isDragSource = dragSourceIdx === idx;
        const isDragTarget =
          dragTargetIdx === idx && dragSourceIdx !== null && dragSourceIdx !== idx;
        const isSubWheel = slice.action.type === "sub_wheel";
        const spot = placed[idx];
        const iconPos = polarToCartesian(cx, cy, spot.radius, midDeg);
        const pushDotPos =
          slice.pushPast || isSubWheel
            ? polarToCartesian(cx, cy, outerR - (skin === "floating_pills" ? 10 : 6), midDeg)
            : null;
        const lit = isSelected || isDragTarget;
        const appIcon =
          slice.action.type === "open_target" ? safeIconSrc(slice.action.appIconDataUrl) : undefined;

        return (
          <g
            key={slice.id}
            data-wheel-slice={`${isOuterRing ? 2 : 1}-${idx}`}
            className={interactiveCursor ? "cursor-pointer" : ""}
            style={isDragSource ? { opacity: 0.45 } : undefined}
            onClick={() => onSliceClick?.(slice, idx)}
            onContextMenu={(e) => onSliceContextMenu?.(slice, idx, e)}
            onPointerDown={(e) => onSlicePointerDown?.(slice, idx, e)}
            onPointerEnter={(e) => onSlicePointerEnter?.(slice, idx, e)}
            onPointerUp={(e) => onSlicePointerUp?.(slice, idx, e)}
          >
            {skin === "floating_pills" ? (
              <>
                {(isSelected || isDragTarget) && (
                  <line
                    x1={polarToCartesian(cx, cy, innerR - 4, midDeg).x}
                    y1={polarToCartesian(cx, cy, innerR - 4, midDeg).y}
                    x2={iconPos.x}
                    y2={iconPos.y}
                    stroke="var(--k-accent)"
                    strokeWidth={1.4}
                    strokeDasharray="2 3"
                    opacity={0.75}
                  />
                )}
                {/* Base of the folder dots: they stay readable on a light desktop. */}
                {isSubWheel && (
                  <rect
                    x={iconPos.x - 12 * sizeScale}
                    y={iconPos.y + pillH / 2 - 4 * sizeScale}
                    width={24 * sizeScale}
                    height={8 * sizeScale}
                    rx={4 * sizeScale}
                    fill="var(--k-wheel-hub)"
                  />
                )}
                {/* The tint of the targeted pill goes over the same dark base as the others: the name
                    stays readable on any desktop. */}
                {(lit ? ["var(--k-wheel-hub)", "var(--k-wheel-slice-hover)"] : ["var(--k-wheel-hub)"]).map((fill) => (
                  <rect
                    key={fill}
                    x={iconPos.x - (pill?.width || 0) / 2}
                    y={iconPos.y - pillH / 2}
                    width={pill?.width || 0}
                    height={pillH}
                    rx={PILL_CORNER * sizeScale}
                    fill={fill}
                    stroke={lit ? "var(--k-accent)" : "var(--k-line-strong)"}
                    strokeWidth={lit ? 1.6 : 1}
                    strokeDasharray={isDragTarget ? "4 3" : undefined}
                  />
                ))}
              </>
            ) : skin === "minimal_orbit" ? (
              <>
                {/* Invisible full sector hit target for locked clicks */}
                <path
                  d={describeAnnularSector(cx, cy, innerR, outerR, startDeg, endDeg, 0.5)}
                  fill={isSelected || isDragTarget ? "var(--k-wheel-slice-hover)" : "transparent"}
                  stroke={isDragTarget ? "var(--k-accent)" : "none"}
                  strokeDasharray={isDragTarget ? "4 3" : undefined}
                />
                {(isSelected || isDragTarget) && (
                  <>
                    <path
                      d={describeArcStroke(cx, cy, outerR - 2, startDeg + 3, endDeg - 3)}
                      fill="none"
                      stroke="var(--k-accent)"
                      strokeWidth={2.8}
                      strokeLinecap="round"
                    />
                    <path
                      d={describeArcStroke(cx, cy, innerR + 2, startDeg + 5, endDeg - 5)}
                      fill="none"
                      stroke="var(--k-accent)"
                      strokeWidth={1.6}
                      strokeLinecap="round"
                      opacity={0.75}
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <path
                  d={describeAnnularSector(
                    cx,
                    cy,
                    innerR,
                    isSelected || isDragTarget ? outerR + 3 : outerR,
                    startDeg,
                    endDeg,
                    sectorGap
                  )}
                  fill={
                    isSelected || isDragTarget
                      ? "var(--k-wheel-slice-hover)"
                      : skin === "soft_aura"
                      ? "rgba(255,255,255,0.038)"
                      : isOuterRing
                      ? "rgba(255,255,255,0.025)"
                      : "var(--k-wheel-slice)"
                  }
                  stroke={
                    isSelected || isDragTarget
                      ? "var(--k-accent)"
                      : skin === "soft_aura"
                      ? "transparent"
                      : "var(--k-line)"
                  }
                  strokeWidth={
                    isDragTarget
                      ? 1.9
                      : isSelected
                      ? skin === "tactical_hud"
                        ? 1.8
                        : 1.5
                      : 0.95
                  }
                  strokeDasharray={isDragTarget ? "4 3" : undefined}
                  className="transition-colors duration-75"
                />
                {skin === "tactical_hud" && isSelected && (
                  <path
                    d={describeArcStroke(cx, cy, innerR + 3.5, startDeg + 4, endDeg - 4)}
                    fill="none"
                    stroke="var(--k-accent)"
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                )}
              </>
            )}

            {isSubWheel ? (
              <g className="pointer-events-none" data-folder-dots>
                {(isPills
                  ? folderDots(pillH, sizeScale).map((dot) => ({ x: iconPos.x + dot.x, y: iconPos.y + dot.y, r: dot.r }))
                  : [-4.2, 0, 4.2].map((angOff) => ({
                      ...polarToCartesian(cx, cy, outerR - 6, midDeg + angOff),
                      r: angOff === 0 ? 2.4 : 1.75,
                    }))
                ).map((dot, dotIdx) => (
                  <circle
                    key={dotIdx}
                    cx={dot.x}
                    cy={dot.y}
                    r={dot.r}
                    fill={isSelected ? "var(--k-accent)" : "var(--k-fg)"}
                    opacity={isSelected || isPills ? 1 : 0.72}
                  />
                ))}
              </g>
            ) : (
              pushDotPos &&
              skin !== "floating_pills" && (
                <circle
                  cx={pushDotPos.x}
                  cy={pushDotPos.y}
                  r={bloomedIdx === idx ? 3.1 : 2.2}
                  fill={isSelected ? "var(--k-accent)" : "var(--k-dim)"}
                />
              )
            )}

            <SliceContent
              x={iconPos.x}
              y={iconPos.y}
              iconSize={iconSize}
              icon={
                appIcon ? (
                  <img
                    src={appIcon}
                    alt=""
                    style={{ width: iconSize, height: iconSize }}
                    className="rounded-sm object-contain"
                  />
                ) : (
                  <KaonaIcon name={slice.icon} size={iconSize} />
                )
              }
              lines={spot.lines}
              fontSize={spot.fontSize}
              iconClass={
                isSelected ? "text-[var(--k-accent)]" : isOuterRing ? "text-[var(--k-muted)]" : "text-[var(--k-fg)]"
              }
              textClass={isSelected ? "text-[var(--k-fg)]" : "text-[var(--k-muted)]"}
            />
          </g>
        );
      })}
    </g>
  );
}
