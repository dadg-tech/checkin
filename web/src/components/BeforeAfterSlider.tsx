import { Icon } from "../ui/Icon.tsx";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { beforeAfterPhotoAspect, computeBeforeAfterLayout, renderBeforeAfterCard } from "../lib/before-after-card.ts";
import "./BeforeAfterSlider.css";

export type ComparisonImage = { id: string | number; label: string; url: string };

interface Props {
  images: ComparisonImage[];
  title: string;
  carName?: string;
  dateLabel?: string;
  allowLocalPhotos?: boolean;
}

function useLocalPhoto(slot: string) {
  const [file, setFile] = useState<File>();
  const [image, setImage] = useState<ComparisonImage>();
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setImage({ id: slot, label: file.name, url });
    return () => URL.revokeObjectURL(url);
  }, [file, slot]);
  return { image, setFile };
}

export function BeforeAfterSlider({ images, title, carName, dateLabel, allowLocalPhotos }: Props) {
  const beforeId = useId();
  const afterId = useId();
  const localBefore = useLocalPhoto(beforeId);
  const localAfter = useLocalPhoto(afterId);
  const pickLocal = allowLocalPhotos && images.length < 2;
  const choices = [...images, ...(pickLocal ? [localBefore.image, localAfter.image].filter(image => image !== undefined) : [])];
  const [pair, setPair] = useState<[ComparisonImage["id"] | undefined, ComparisonImage["id"] | undefined]>([undefined, undefined]);
  const before = choices.find(image => image.id === pair[0]) ?? choices[0];
  const after = choices.find(image => image.id === pair[1] && image.id !== before?.id) ?? choices.find(image => image.id !== before?.id);
  const [split, setSplit] = useState(50);
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState<{ signature: string; file: File }>();
  const [exportUrl, setExportUrl] = useState("");
  const [error, setError] = useState("");
  const beforeImg = useRef<HTMLImageElement>(null);
  const afterImg = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{ pointerId: number; rect: DOMRect } | null>(null);
  const rafRef = useRef(0);
  const pendingSplitRef = useRef<number | null>(null);
  const signature = JSON.stringify([before?.url, after?.url, split, title, carName, dateLabel]);
  const file = exported?.signature === signature ? exported.file : undefined;
  const { beforeClipWidth, handleX } = computeBeforeAfterLayout(100, 1, split);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  useEffect(() => {
    if (!file) { setExportUrl(""); return; }
    const url = URL.createObjectURL(file);
    setExportUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function select(index: number, choiceIndex: number) {
    const next = choices[choiceIndex];
    if (!next) return;
    setPair(index === 0
      ? [next.id, next.id === after?.id ? before?.id : after?.id]
      : [next.id === before?.id ? after?.id : before?.id, next.id]);
    setError("");
  }

  function splitAt(clientX: number, bounds: DOMRect) {
    return Math.round(computeBeforeAfterLayout(100, 1, (clientX - bounds.left) / bounds.width * 100).handleX);
  }

  function scheduleSplit(next: number) {
    pendingSplitRef.current = next;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (pendingSplitRef.current !== null) {
        setSplit(pendingSplitRef.current);
        pendingSplitRef.current = null;
      }
    });
  }

  function endDrag(event: PointerEvent<HTMLInputElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (pendingSplitRef.current !== null) {
      setSplit(pendingSplitRef.current);
      pendingSplitRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  async function prepareExport() {
    if (!beforeImg.current || !afterImg.current || exporting) return;
    setError("");
    setExported(undefined);
    setExporting(true);
    try {
      const png = await renderBeforeAfterCard({
        beforeImg: beforeImg.current, afterImg: afterImg.current, splitPercent: split, title, carName, dateLabel,
      });
      if (!beforeImg.current || !afterImg.current) return;
      setExported({ signature, file: png });
      if (!navigator.canShare?.({ files: [png] })) {
        const url = URL.createObjectURL(png);
        const link = document.createElement("a");
        link.href = url;
        link.download = png.name;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setError(t("BeforeAfterSlider.couldNotCreateTheCardCheckThatBoth"));
    } finally {
      setExporting(false);
    }
  }

  async function share() {
    if (!file) return;
    setError("");
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setError(t("BeforeAfterSlider.couldNotShareTheFileDownloadThePNG"));
    }
  }

  return <section className="before-after" aria-label={t("BeforeAfterSlider.beforeAndAfter")}>
    <fieldset disabled={exporting} className="before-after-controls">
      {pickLocal && <div className="before-after-pickers grid gap-2">
        {[{ label: t("BeforeAfterSlider.beforePhoto"), local: localBefore }, { label: t("BeforeAfterSlider.afterPhoto"), local: localAfter }].map(({ label, local }, index) => (
          <label key={label}>{label}
            <input type="file" accept="image/*" onChange={event => {
              const file = event.target.files?.[0];
              if (!file) return;
              local.setFile(file);
              setPair(previous => index === 0 ? [beforeId, previous[1]] : [previous[0], afterId]);
              setError("");
            }} />
          </label>
        ))}
      </div>}
      {before && after ? <>
        {choices.length > 2 && <div className="before-after-pickers grid gap-2">
          {[before, after].map((current, index) => <label key={index}>{index === 0 ? t("BeforeAfterSlider.before") : t("BeforeAfterSlider.after")}
            <select value={choices.indexOf(current)} onChange={event => select(index, Number(event.target.value))}>
              {choices.map((option, number) => <option key={option.id} value={number}>{option.label}</option>)}
            </select>
          </label>)}
        </div>}
        <div className="before-after-photos" style={{ aspectRatio: beforeAfterPhotoAspect }}>
          <img ref={afterImg} src={after.url} alt={t("BeforeAfterSlider.afterLabel", { label: after.label })} />
          <img ref={beforeImg} src={before.url} alt={t("BeforeAfterSlider.beforeLabel", { label: before.label })}
            style={{ clipPath: `inset(0 ${100 - beforeClipWidth}% 0 0)` }} />
          {split >= 24 && <span className="before-after-pill">{t("BeforeAfterSlider.before")}</span>}
          {split <= 70 && <span className="before-after-pill before-after-pill-end">{t("BeforeAfterSlider.after")}</span>}
          <div className="before-after-handle absolute grid pointer-events-none" aria-hidden="true" style={{ left: `${handleX}%`, transform: "translateX(-50%)" }}>
            <span><Icon name="previous" size={14} /><Icon name="next" size={14} /></span>
          </div>
          <input className="before-after-range" type="range" min={0} max={100} value={split}
            aria-label={t("BeforeAfterSlider.beforeAndAfterComparison")} aria-valuetext={t("BeforeAfterSlider.beforeSplitAfterValue", { split: split, value: 100 - split })}
            onChange={event => setSplit(Number(event.target.value))}
            onPointerDown={event => {
              if (event.button !== 0 || dragRef.current !== null) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (bounds.width <= 0) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              dragRef.current = { pointerId: event.pointerId, rect: bounds };
              setSplit(splitAt(event.clientX, bounds));
            }}
            onPointerMove={event => {
              const drag = dragRef.current;
              if (drag && drag.pointerId === event.pointerId) scheduleSplit(splitAt(event.clientX, drag.rect));
            }}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag} />
        </div>
        <div className="before-after-actions flex flex-wrap gap-2">
          <button type="button" onClick={() => { setPair([after.id, before.id]); setError(""); }}>{t("BeforeAfterSlider.swapPhotos")}</button>
          <button type="button" onClick={() => void prepareExport()}>{exporting ? t("BeforeAfterSlider.preparingPNG") : t("BeforeAfterSlider.exportCardAsPNG")}</button>
        </div>
      </> : <p role="status">{t("BeforeAfterSlider.addTwoPhotosToCompareThem")}</p>}
    </fieldset>
    {file && exportUrl && <div className="before-after-actions flex flex-wrap gap-2">
      <a href={exportUrl} download={file.name}>{t("BeforeAfterSlider.downloadPNG")}</a>
      {navigator.canShare?.({ files: [file] }) && <button type="button" onClick={() => void share()}>{t("BeforeAfterSlider.sharePNG")}</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
