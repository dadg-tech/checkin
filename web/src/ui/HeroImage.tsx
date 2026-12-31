import { useCallback, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import studioAvif from "../assets/bmw-g30-studio.avif";
import garageAvif from "../assets/garage.avif";
import garageCover from "../assets/garage.webp";
import studioCar from "/bmw-g30-studio.webp?url";

export { studioCar, garageCover };

type HeroImageProps = ComponentPropsWithoutRef<"img"> & { src: string; fallback?: ReactNode };

export function HeroImage({ src, fallback, ...props }: HeroImageProps) {
  const [failed, setFailed] = useState<string>();
  const avif = src === studioCar ? studioAvif : src === garageCover ? garageAvif : undefined;
  // A detached picture can start a download even if React discards that render.
  // Attach both URLs on commit, with the AVIF source first so WebKit skips the fallback.
  const attachSource = useCallback((node: HTMLSourceElement | null) => {
    if (node && avif && node.srcset !== avif) node.srcset = avif;
  }, [avif]);
  const attach = useCallback((node: HTMLImageElement | null) => {
    if (node && node.getAttribute("src") !== src) node.src = src;
  }, [src]);
  if (failed === src) return fallback ?? null;
  const picture = avif && failed !== avif;
  const image = <img ref={attach} alt="" fetchPriority="high" {...props} onError={event => {
    const selected = event.currentTarget;
    setFailed(picture && selected.currentSrc !== selected.src ? avif : src);
    props.onError?.(event);
  }} />;
  if (!picture) return image;
  return (
    <picture style={{ display: "contents" }}>
      <source ref={attachSource} type="image/avif" />
      {image}
    </picture>
  );
}
