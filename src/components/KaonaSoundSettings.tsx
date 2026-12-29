import { useEffect, useRef } from "react";
import { getKaonaSons, KAONA_SOUND_GROUPS, type KaonaSoundGroup } from "../core/kaonaKit";
import { APP_NAME } from "../core/suiteNames";

interface KaonaSoundSettingsProps {
  labels: {
    title: string;
    desc: string;
    types: string;
    groups: Record<KaonaSoundGroup, string>;
  };
  /** Language of the texts the Kit writes itself. */
  langue: string;
  /** Called after the main switch changes (true = sounds on), to keep settings.soundHaptics in step. */
  onMasterChange: (on: boolean) => void;
}

/** The kit writes "Only in Kaona {app}" and fills it with its own id for the app: the app's name instead, in every language. */
function nameSuite(sons: object) {
  const kit = sons as { textes?: { (langue: string): Record<string, string>; named?: boolean } };
  const texts = kit.textes;
  if (!texts || texts.named) return;
  kit.textes = Object.assign(
    (langue: string) => {
      const all = texts(langue);
      return { ...all, own: all.own.replace("Kaona {app}", APP_NAME) };
    },
    texts,
    { named: true }
  );
}

/**
 * Kaona Kit 1.3.0 "Interface sounds": the kit's ready-made block,
 * KaonaSons.reglages(), the same in every Kaolu app. The main switch (kaona:sons), then one switch
 * per sound type (kaona:sons:off), each a kit toggle; under each, its sounds one by one. No volume
 * slider in the block: Wheel has its own just below. Wheel is a desktop app with a mouse, so the
 * six types are shown, "Hover" included. The kit owns the block's DOM inside this <div> (React
 * renders no child there); it is rebuilt only when the language changes.
 */
export function KaonaSoundSettings({ labels, langue, onMasterChange }: KaonaSoundSettingsProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onMasterRef = useRef(onMasterChange);
  onMasterRef.current = onMasterChange;
  const labelsKey = JSON.stringify(labels);

  useEffect(() => {
    const host = hostRef.current;
    const sons = getKaonaSons();
    if (!host || !sons?.reglages) return;
    nameSuite(sons);
    let lastMuted = sons.couper();
    let block: ReturnType<NonNullable<typeof sons.reglages>> = null;
    try {
      block = sons.reglages(host, {
        labels: JSON.parse(labelsKey),
        groupes: KAONA_SOUND_GROUPS,
        langue,
        volume: false,
        onChange: ({ coupe }) => {
          if (coupe === lastMuted) return;
          lastMuted = coupe;
          onMasterRef.current(!coupe);
        },
      });
    } catch {
      block = null;
    }
    return () => {
      try {
        block?.destroy();
      } catch {}
    };
  }, [labelsKey, langue]);

  return <div ref={hostRef} className="k-sounds" data-kaona-setting="sons" />;
}
