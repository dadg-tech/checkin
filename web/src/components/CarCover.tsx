import { useModuleFeatures } from "../lib/module-features.ts";
import { useEffect, useState, type ReactNode } from "react";
import type { CarResponse } from "@shared/types";
import "./CarCover.css";

export function photoFrame(car: Pick<CarResponse, "photoStyle" | "photoFocalY">) {
  return car.photoStyle === "cover"
    ? { objectFit: "cover", objectPosition: `center ${car.photoFocalY}%` } as const
    : { objectFit: "contain" } as const;
}

function defaultCoverURL(sample: string) {
  const marker = "/assets/bmw-covers/v1/";
  const at = sample.indexOf(marker);
  const file = `${marker}_default__neutral-studio/card.webp`;
  if (at >= 0) return sample.slice(0, at) + file;
  return file;
}

interface CarCoverProps {
  src: string;
  alt: string;
  eager?: boolean;
  photo?: Pick<CarResponse, "photoStyle" | "photoFocalY">;
  label?: string;
  onOpen?: () => void;
  chip?: ReactNode;
  mask?: "bottom" | "side";
}

type LoadState = "loading" | "ready" | "empty";

export function CarCover({ src, alt, photo, eager = false, label, onOpen, chip, mask = "bottom" }: CarCoverProps) {
  const { bmw } = useModuleFeatures();
  const cover = bmw || photo ? src : "";
  const [current, setCurrent] = useState(cover);
  const [state, setState] = useState<LoadState>(cover ? "loading" : "empty");

  useEffect(() => {
    setCurrent(cover);
    setState(cover ? "loading" : "empty");
  }, [cover]);

  const frame = (
    <span className="hero-motion car-cover-frame">
      {current ? (
        <img
          className="car-hero-img"
          alt={alt}
          style={photo && current === src ? photoFrame(photo) : undefined}
          src={current}
          width={960}
          height={540}
          decoding="async"
          loading={eager ? "eager" : "lazy"}
          fetchPriority={eager ? "high" : undefined}
          draggable={false}
          hidden={state === "empty"}
          onLoad={() => setState("ready")}
          onError={() => {
            const fallback = defaultCoverURL(current);
            if (bmw && current !== fallback) {
              setCurrent(fallback);
              setState("loading");
              return;
            }
            setState("empty");
          }}
        />
      ) : null}
    </span>
  );

  return (
    <div className="car-cover" data-state={state} data-mask={mask}>
      {onOpen ? (
        <button type="button" className="car-cover-open" aria-label={label} onClick={onOpen}>
          {frame}
        </button>
      ) : (
        <div className="car-cover-open">{frame}</div>
      )}
      {state === "empty" ? (
        <span className="car-cover-glyph" aria-hidden="true">
          <CarGlyph />
        </span>
      ) : null}
      {chip}
    </div>
  );
}

function CarGlyph() {
  return (
    <svg viewBox="0 0 64 32" width="64" height="32">
      <path
        d="M8 22h4l3-6h22l4 4h9a4 4 0 0 1 4 4v2H8v-4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="18" cy="24" r="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="46" cy="24" r="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
