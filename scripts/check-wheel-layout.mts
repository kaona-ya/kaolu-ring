/**
 * Layout of the wheel, without a browser: names and icons inside their slice, pills that do not
 * touch, wheel whole on the screen at the usual Windows scales, clicks where the drawing is.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { ACTION_CATALOG } from "../src/core/actionCatalog.ts";
import { localizeCatalogItem } from "../src/core/actionCatalogI18n.ts";
import { trText } from "../src/core/i18n.ts";
import { STUDIO_LOCALE_ORDER } from "../src/core/i18nStudio.ts";
import { barDistance, FAN_DEPTH, FAN_GAP, fanSpanDeg, getRadii, placeWheel, polarToCartesian, resolveRadialHit, SLIDER_HALF_SPAN } from "../src/core/wheelGeometry.ts";
import { breakableParts, fitPillLabel, fitPills, fitSliceLabel, folderDots, LABEL_GAP, LABEL_LINE_HEIGHT, layoutPillRing, PILL_CORNER } from "../src/core/wheelLabelFit.ts";
import type { WheelSkinId, WheelSlice } from "../src/types/wheel.ts";

/** Close to the widths of the interface font: wide letters, narrow letters, the others. */
const measure = (text: string, size: number) => {
  let width = 0;
  for (const c of text) {
    if (/[\u3040-\u30ff\u3400-\u9fff]/.test(c)) width += 1;
    else if (/[mwMWÀ-ÝA-Z@%]/.test(c)) width += 0.76;
    else if (/[ iljtfrI.,:;'’!|()/-]/.test(c)) width += 0.32;
    else width += 0.58;
  }
  return width * size;
};

function insideSlice(x: number, y: number, inner: number, outer: number, midDeg: number, spanDeg: number): boolean {
  const r = Math.hypot(x, y);
  const angle = (Math.atan2(x, -y) * 180) / Math.PI;
  const off = Math.abs(((angle - midDeg + 540) % 360) - 180);
  return r >= inner && r <= outer && off <= spanDeg / 2 + 1e-6;
}

const slice = (id: string, extra: Partial<WheelSlice> = {}): WheelSlice =>
  ({ id, label: id, subtitle: "", icon: "Zap", action: { type: "system_passthrough" }, ...extra }) as WheelSlice;

/** Names of the catalog that may be shortened in a full outer ring, per language and style. */
const MAX_CUT_OUTER = 3;

export function checkWheelLayout(): void {
  // 1. Every name of the catalog, at every position, in every language: whole and inside the slice.
  for (const [count, maxCut] of [[4, 0], [8, 0], [12, 0.01]] as const) {
    const radii = getRadii(1, false, "kaona_glass", count);
    for (const locale of STUDIO_LOCALE_ORDER) {
      let cut = 0;
      let total = 0;
      for (let i = 0; i < count; i++) {
        const midDeg = (i * 360) / count;
        const spanDeg = 360 / count - 1.8;
        for (const action of ACTION_CATALOG) {
          const text = localizeCatalogItem(locale, action).label;
          const fit = fitSliceLabel({
            text,
            shape: { innerR: radii.ring1Inner, outerR: radii.ring1Outer - 7, midDeg, spanDeg, padding: 3 },
            iconSize: 18,
            fontSizes: [10.5, 10, 9.5, 9],
            maxLines: 3,
            measure,
          });
          total++;
          if (fit.cut) cut++;
          assert.ok(fit.lines.length > 0, `${locale} ${count} parts : « ${text} » sans aucun texte`);
          if (!fit.cut) assert.equal(fit.lines.join("").replace(/[\s-]/g, ""), text.replace(/[\s-]/g, ""), `« ${text} » : des lettres perdues`);
          const centre = polarToCartesian(0, 0, fit.radius, midDeg);
          const lineH = fit.fontSize * LABEL_LINE_HEIGHT;
          const top = centre.y - (18 + LABEL_GAP + lineH * fit.lines.length) / 2;
          const boxes = [
            { w: 18, y0: top, y1: top + 18 },
            ...fit.lines.map((line, l) => ({
              w: measure(line, fit.fontSize),
              y0: top + 18 + LABEL_GAP + lineH * (l + 0.1),
              y1: top + 18 + LABEL_GAP + lineH * (l + 0.9),
            })),
          ];
          for (const box of boxes)
            for (const x of [centre.x - box.w / 2, centre.x + box.w / 2])
              for (const y of [box.y0, box.y1])
                assert.ok(
                  insideSlice(x, y, radii.ring1Inner, radii.ring1Outer, midDeg, spanDeg),
                  `${locale}, part ${i + 1}/${count} : « ${text} » sort de son quartier`
                );
        }
      }
      assert.ok(cut / total <= maxCut, `${locale}, ${count} parts : ${cut} noms abrégés sur ${total}`);
    }
  }
  // 1b. Names of the fans of every profile that comes with the app: whole, in every language.
  const { DEFAULT_CONFIG } = createRequire(import.meta.url)("../electron/default-config.cjs");
  let fanNames = 0;
  for (const profile of DEFAULT_CONFIG.profiles) {
    for (const [ring, dual] of [[profile.ring1, false], [profile.ring1, true], [profile.ring2 || [], true]] as const) {
      const radii = getRadii(1, dual, "kaona_glass", ring.length);
      const innerR = (dual ? radii.ring2Outer : radii.ring1Outer) + FAN_GAP;
      ring.forEach((holder: WheelSlice, index: number) => {
        const items = holder.pushPast?.mode === "sub_fan" ? holder.pushPast.items : [];
        const span = Math.min(130, items.length * 26);
        const step = span / Math.max(1, items.length);
        items.forEach((item, i) => {
          const midDeg = (index * 360) / ring.length - span / 2 + (i + 0.5) * step;
          for (const locale of STUDIO_LOCALE_ORDER) {
            const text = trText(locale, item.label);
            const shape = { innerR, outerR: innerR + FAN_DEPTH, midDeg, spanDeg: step - 1.5, padding: 3 };
            const fit = fitSliceLabel({ text, shape, iconSize: 15, fontSizes: [10, 9.5, 9], maxLines: 3, measure });
            fanNames++;
            assert.equal(fit.cut, false, `${locale}, éventail de « ${holder.label} » : « ${text} » abrégé`);
          }
        });
      });
    }
  }
  assert.ok(fanNames > 500, "éventails non lus");
  // 1c. Two rings, both styles: the names that come with the app are whole in every language, and
  //     nearly all those of the catalog. The pills of a ring keep their names inside.
  const ringNames = (labels: string[], outer: boolean, pills: boolean, otherRingCount: number) => {
    const dual = otherRingCount > 0;
    const radii = getRadii(1, dual, pills ? "floating_pills" : "kaona_glass", outer ? otherRingCount : labels.length);
    const [innerR, outerR] = outer ? [radii.ring2Inner, radii.ring2Outer] : [radii.ring1Inner, radii.ring1Outer];
    const iconSize = outer ? 14 : 18;
    const fontSizes = outer ? [9.5, 9] : [10.5, 10, 9.5, 9];
    if (!pills)
      return labels.map((text, i) => {
        const shape = { innerR, outerR: outerR - 7, midDeg: (i * 360) / labels.length, spanDeg: 360 / labels.length - 1.8, padding: 3 };
        return fitSliceLabel({ text, shape, iconSize, fontSizes, maxLines: 3, measure });
      });
    const ring = layoutPillRing({ labels, innerR, outerR, iconSize, fontSizes, scale: 1, isOuterRing: outer, otherRingCount, measure });
    for (const name of ring.names) {
      const textBottom = (iconSize + LABEL_GAP + name.lines.length * name.fontSize * LABEL_LINE_HEIGHT) / 2;
      assert.ok(name.lines.every((line) => measure(line, name.fontSize) <= ring.width - 10 + 1e-6), `« ${name.lines.join(" ")} » dépasse de sa pilule`);
      for (const dot of folderDots(ring.height, 1)) {
        assert.ok(dot.y - dot.r > textBottom, `point de dossier sur « ${name.lines.join(" ")} »`);
        assert.ok(dot.y + dot.r < ring.height / 2 + 5, "point de dossier sur la pilule voisine");
      }
    }
    return ring.names;
  };
  for (const locale of STUDIO_LOCALE_ORDER)
    for (const pills of [false, true]) {
      for (const profile of DEFAULT_CONFIG.profiles)
        for (const [ring, outer] of [[profile.ring1, false], [profile.ring2 || [], true]] as const) {
          if (ring.length === 0) continue;
          const names = ringNames(ring.map((item: WheelSlice) => trText(locale, item.label)), outer, pills, (outer ? profile.ring1 : profile.ring2 || []).length);
          assert.deepEqual(names.filter((n) => n.cut).map((n) => n.lines.join(" ")), [], `${locale}, « ${profile.name} », anneau ${outer ? 2 : 1}, ${pills ? "pilules" : "verre"}`);
        }
      const all = ACTION_CATALOG.map((action) => localizeCatalogItem(locale, action).label);
      let cut = 0;
      for (let from = 0; from < all.length; from += 8)
        cut += ringNames(Array.from({ length: 8 }, (_, i) => all[(from + i) % all.length]), true, pills, 8).filter((n) => n.cut).length;
      assert.ok(cut <= MAX_CUT_OUTER, `${locale}, ${pills ? "pilules" : "verre"}, anneau 2 : ${cut} noms du catalogue abrégés sur ${all.length}`);
    }
  assert.deepEqual(breakableParts("Centrer 75 %"), ["Centrer", " 75 %"]);
  assert.deepEqual(breakableParts("Windows-Zwischenablage"), ["Windows-", "Zwischenablage"]);
  assert.deepEqual(breakableParts("Volume & Média"), ["Volume", " &", " Média"]);
  // A long word is hyphenated only when it fits whole at no size.
  const pillName = (text: string, width: number) => fitPillLabel({ text, width, fontSizes: [10.5, 9], maxLines: 2, measure });
  assert.deepEqual(pillName("Zwischenablage", 60).lines, ["Zwischen-", "ablage"]);
  assert.deepEqual(pillName("Zwischenablage", 90).lines, ["Zwischenablage"]);
  assert.equal(pillName("Unbekanntlangeswort", 60).cut, true, "un mot inconnu n'est jamais coupé au hasard");

  // 2. Pills: same size, none touches another one nor the hub.
  for (const count of [2, 3, 4, 6, 8, 10, 12]) {
    const radii = getRadii(1, false, "floating_pills", count);
    const pill = fitPills({ count, innerR: radii.ring1Inner - 2, outerR: radii.ring1Outer + (count > 8 ? 14 : 6), height: 55, maxWidth: 96, gap: 5, corner: PILL_CORNER });
    assert.ok(pill.width >= 68, `${count} pilules : ${pill.width.toFixed(0)} px de large`);
    const at = Array.from({ length: count }, (_, i) => polarToCartesian(0, 0, pill.radius, (i * 360) / count));
    at.forEach((p, i) => {
      at.slice(i + 1).forEach((q) =>
        assert.ok(Math.abs(p.x - q.x) >= pill.width + 4 || Math.abs(p.y - q.y) >= pill.height + 4, `${count} pilules : deux se touchent`)
      );
      // Nearest point of a box with round corners.
      const near =
        Math.hypot(Math.max(0, Math.abs(p.x) - pill.width / 2 + PILL_CORNER), Math.max(0, Math.abs(p.y) - pill.height / 2 + PILL_CORNER)) - PILL_CORNER;
      assert.ok(near >= radii.hubRadius, `${count} pilules : une touche le moyeu`);
    });
  }

  // 2b. Two rings of pills, with two or three lines: no pill of one ring touches a pill of the other.
  const pillsOf = (count: number, isOuterRing: boolean, otherRingCount: number, long: boolean) => {
    const radii = getRadii(1, true, "floating_pills", isOuterRing ? otherRingCount : count);
    const [innerR, outerR] = isOuterRing ? [radii.ring2Inner, radii.ring2Outer] : [radii.ring1Inner, radii.ring1Outer];
    const text = long ? "Sommaire Fichiers Exemples" : "Nom";
    const fontSizes = isOuterRing ? [9.5, 9] : [10.5, 10, 9.5, 9];
    return layoutPillRing({ labels: Array(count).fill(text), innerR, outerR, iconSize: isOuterRing ? 14 : 18, fontSizes, scale: 1, isOuterRing, otherRingCount, measure });
  };
  for (let first = 2; first <= 12; first++)
    for (let second = 1; second <= 12; second++)
      for (const [longFirst, longSecond] of [[false, false], [true, false], [false, true], [true, true]]) {
        const a = pillsOf(first, false, second, longFirst);
        const b = pillsOf(second, true, first, longSecond);
        for (let i = 0; i < first; i++)
          for (let j = 0; j < second; j++) {
            const p = polarToCartesian(0, 0, a.radius, (i * 360) / first);
            const q = polarToCartesian(0, 0, b.radius, (j * 360) / second);
            // Distance between the centres of the nearest round corners.
            const dx = Math.max(0, Math.abs(p.x - q.x) - (a.width + b.width) / 2 + 2 * PILL_CORNER);
            const dy = Math.max(0, Math.abs(p.y - q.y) - (a.height + b.height) / 2 + 2 * PILL_CORNER);
            assert.ok(Math.hypot(dx, dy) >= 2 * PILL_CORNER, `${first} + ${second} pilules : une de l'anneau 1 touche une de l'anneau 2`);
          }
      }

  // 3. The whole wheel stays on a 1920 x 1080 screen at 100, 125, 150 and 200 %, wherever it opens.
  const fan = { mode: "sub_fan", label: "", items: [slice("x")] } as unknown as WheelSlice["pushPast"];
  for (const percent of [100, 125, 150, 200]) {
    const view = { width: 192000 / percent, height: 108000 / percent };
    for (const skin of ["kaona_glass", "floating_pills", "compact_zen"] as WheelSkinId[])
      for (const count of [4, 8, 12])
        for (const dual of [false, true])
          for (const wanted of [0.75, 1, 1.35])
            for (const target of [{ x: 0, y: 0 }, { x: view.width, y: view.height }, { x: view.width / 2, y: 3 }]) {
              const ring1 = Array.from({ length: count }, (_, i) => slice(`a${i}`, { pushPast: fan }));
              const ring2 = dual ? Array.from({ length: 8 }, (_, i) => slice(`b${i}`, { pushPast: fan })) : [];
              const place = placeWheel(view, target, { scale: wanted, skin, pages: [ring1], ring2 });
              const radii = getRadii(place.scale, dual, skin, count);
              const reach = (dual ? radii.ring2Outer : radii.ring1Outer) + 68 * place.scale;
              const label = `${percent} %, ${skin}, ${count} parts, ${dual ? "deux anneaux" : "un anneau"}, roue ${wanted}`;
              assert.ok(place.scale <= wanted, `${label} : jamais plus grande que demandé`);
              assert.ok(
                place.centerX - reach >= 0 && place.centerX + reach <= view.width && place.centerY - reach >= 0 && place.centerY + reach <= view.height,
                `${label} : la roue sort de l'écran`
              );
              if (percent === 100) assert.equal(place.scale, wanted, `${label} : taille demandée gardée à 100 %`);

              // 3b. The buttons above the wheel (340 x 26 at most) stay on the screen and off any open fan.
              const outer = dual ? radii.ring2Outer : radii.ring1Outer;
              for (const [items, halfSpan] of [[8, fanSpanDeg(8) / 2], [2, fanSpanDeg(2) / 2], [0, SLIDER_HALF_SPAN]] as const) {
                const pushPast = (items ? { mode: "sub_fan", items: Array(items).fill(slice("x")) } : { mode: "arc_slider" }) as WheelSlice["pushPast"];
                for (let angleDeg = 0; angleDeg < 360; angleDeg += 30) {
                  const bar = barDistance("up", outer, place.scale, { slice: slice("a", { pushPast }), angleDeg });
                  assert.ok(place.centerY - bar - 26 >= 0, `${label} : boutons hors de l'écran, éventail à ${angleDeg}°`);
                  for (let x = -170; x <= 170; x += 10)
                    for (const y of [bar, bar + 13, bar + 26])
                      assert.ok(
                        !insideSlice(x, -y, outer + FAN_GAP * place.scale, outer + (FAN_GAP + FAN_DEPTH) * place.scale - 0.5, angleDeg, halfSpan * 2),
                        `${label} : boutons sur l'éventail à ${angleDeg}°`
                      );
                }
              }

              // 4. A click in the middle of a drawn slice gives that slice.
              for (const i of [0, count - 1]) {
                const p = polarToCartesian(0, 0, (radii.ring1Inner + radii.ring1Outer) / 2, (i * 360) / count);
                const hit = resolveRadialHit({ dx: p.x, dy: p.y, ring1, ring2, scale: place.scale, skin });
                assert.deepEqual([hit.activeRing, hit.sliceIndex], [1, i], `${label} : part ${i + 1} de l'anneau 1`);
              }
              if (dual) {
                const p = polarToCartesian(0, 0, (radii.ring2Inner + radii.ring2Outer) / 2, 45);
                const hit = resolveRadialHit({ dx: p.x, dy: p.y, ring1, ring2, scale: place.scale, skin });
                assert.deepEqual([hit.activeRing, hit.sliceIndex], [2, 1], `${label} : part 2 de l'anneau 2`);
              }
            }
  }
  // A folder with more slices than the wheel that holds it counts too.
  const folder = slice("dossier", { action: { type: "sub_wheel", slices: Array.from({ length: 12 }, (_, i) => slice(`c${i}`)) } });
  const corner = placeWheel({ width: 1920, height: 1080 }, { x: 0, y: 0 }, { scale: 1, skin: "kaona_glass", pages: [[folder]], ring2: [] });
  assert.ok(corner.centerX >= getRadii(1, false, "kaona_glass", 12).ring1Outer, "la roue d'un dossier tient aussi dans le coin");

  // 5. The native programs hold the pointer within a circle, in screen pixels. It grows with the
  //    scale of the screen, and reaches beyond the last zone of the largest wheel (fan of ring 2).
  const source = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const windows = /maxVirtualRadius = ([\d.]+) \* _wheelScreenScale/.exec(source("native/wheel-hook.cs"));
  const linux = /max_radius = ([\d.]+) \* STATE\["screen_scale"\]/.exec(source("native/wheel-hook-linux.py"));
  assert.ok(windows && linux, "la course du pointeur suit l'échelle de l'écran (Windows, Linux)");
  assert.match(source("electron/main.cjs"), /screenScale: liveState\.overlayScaleFactor/, "l'échelle de l'écran est transmise à l'ouverture");
  const farthest = getRadii(1.35, true, "kaona_glass", 12).ring2Outer;
  for (const limit of [Number(windows[1]), Number(linux[1])])
    assert.ok(limit > farthest + 60, "éventail de l'anneau 2 hors d'atteinte");

  // 5b. macOS gives points, the unit of the page: nothing to divide, whatever the screen. The page
  //     then gets the same reach at scale 1 and 2, on the three systems.
  const mac = /let maxRadius: CGFloat = ([\d.]+)\n/.exec(source("native/wheel-hook-macos.swift").replace(/\r\n/g, "\n"));
  assert.ok(mac, "course du pointeur sur macOS");
  const { gestureOffset } = createRequire(import.meta.url)("../electron/pointer-offset.cjs");
  const live = { dx: 7, dy: -7 };
  for (const [platform, limit, inPixels] of [["darwin", mac[1], false], ["win32", windows[1], true], ["linux", linux[1], true]] as const)
    for (const scaleFactor of [1, 1.25, 2]) {
      const farEnd = Number(limit) * (inPixels ? scaleFactor : 1);
      const at = gestureOffset({ dx: farEnd, dy: -farEnd / 2 }, { live, scaleFactor, platform });
      assert.deepEqual(at, { dx: Number(limit), dy: -Number(limit) / 2 }, `${platform}, échelle ${scaleFactor} : course raccourcie`);
      const fanOf = (ring: 1 | 2) =>
        resolveRadialHit({
          dx: at.dx, dy: 0, scale: 1.35, skin: "kaona_glass",
          ring1: Array.from({ length: 12 }, (_, i) => slice(`a${i}`, ring === 1 ? { pushPast: fan } : {})),
          ring2: Array.from({ length: 8 }, (_, i) => slice(`b${i}`, ring === 2 ? { pushPast: fan } : {})),
        });
      for (const ring of [1, 2] as const) assert.equal(fanOf(ring).zone, "push_past", `${platform}, échelle ${scaleFactor} : éventail de l'anneau ${ring} hors d'atteinte`);
      assert.deepEqual(gestureOffset({ dx: 100, dy: 100 }, { live, scaleFactor, platform, useNative: false }), live, "roue verrouillée : le vrai pointeur");
      assert.deepEqual(gestureOffset({}, { live, scaleFactor, platform }), live, "sans mouvement transmis : le vrai pointeur");
    }
  const mainSrc = source("electron/main.cjs");
  assert.equal(mainSrc.match(/= pointerOffset\(msg, localX, localY/g)?.length, 4, "déplacement, clic, relâchement et dépôt passent par le même calcul");
  assert.ok(!/msg\.d[xy] \//.test(mainSrc), "aucune autre division du mouvement");

  console.log("✓ Roue : noms entiers dans leur quartier et dans les éventails (4, 8, 12 parts ; 15 langues), pilules séparées, roue entière à l'écran de 100 à 200 %, clic là où la part est dessinée");
}

if (process.argv[1]?.endsWith("check-wheel-layout.mts")) checkWheelLayout();
