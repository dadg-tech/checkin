import { useCallback, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import studioAvif from "../assets/bmw-g30-studio.avif";
import garageAvif from "../assets/garage.avif";
import garageCover from "../assets/garage.webp";
import studioCar from "/bmw-g30-studio.webp?url";

export { studioCar, garageCover };

type HeroImageProps = ComponentPropsWithoutRef<"img"> & { src: string; fallback?: ReactNode };

export function HeroImage({ src, fallback, ...props }: HeroImageProps) {
  const [failed, setFailed] = useState<string>();
  // Setting src before React inserts the image into <picture> makes WebKit fetch both files.
  const attach = useCallback((node: HTMLImageElement | null) => {
    if (node) node.src = src;
  }, [src]);
  if (failed === src) return fallback ?? null;
  const avif = src === studioCar ? studioAvif : src === garageCover ? garageAvif : undefined;
  const picture = avif && failed !== avif;
  const image = <img ref={attach} alt="" fetchPriority="high" {...props} onError={event => {
    const selected = event.currentTarget;
    setFailed(picture && selected.currentSrc !== selected.src ? avif : src);
    props.onError?.(event);
  }} />;
  if (!picture) return image;
  return (
    <picture style={{ display: "contents" }}>
      <source type="image/avif" srcSet={avif} />
      {image}
    </picture>
  );
}
