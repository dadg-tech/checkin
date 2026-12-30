import lens from "./lens.svg?inline";
import { cva, type VariantProps } from "class-variance-authority";
import { useId, type PointerEvent, type ComponentPropsWithRef } from "react";

export const glassSurface = cva("glass-surface", {
  variants: {
    variant: {
      dock: "glass-dock rounded-control",
      pill: "glass-pill rounded-control",
      button: "glass-button rounded-full",
      sheet: "glass-sheet",
    },
  },
});

type GlassVariant = NonNullable<VariantProps<typeof glassSurface>["variant"]>;
type Props = ComponentPropsWithRef<"div"> & { variant: GlassVariant };

function supportsRefraction() {
  return typeof CSS !== "undefined" && CSS.supports("backdrop-filter", 'url("#glass")') &&
    typeof SVGFEDisplacementMapElement !== "undefined" && /(?:Chrome|Chromium)\//.test(navigator.userAgent);
}

function highlight(event: PointerEvent<HTMLElement>) {
  if (!event.isPrimary) return;
  const node = event.currentTarget;
  const bounds = node.getBoundingClientRect();
  node.style.setProperty("--press-x", event.clientX - bounds.left + "px");
  node.style.setProperty("--press-y", event.clientY - bounds.top + "px");
}

export function GlassButton({ className, onPointerDown, ...props }: ComponentPropsWithRef<"button">) {
  return <button type="button" {...props} className={glassSurface({ variant: "button", className })}
    onPointerDown={event => {
      onPointerDown?.(event);
      highlight(event);
    }} />;
}

export function GlassSurface({ variant, className, children, onPointerDown, style, ...props }: Props) {
  const filter = "lens-" + useId().replaceAll(":", "");
  const refract = variant === "dock" && supportsRefraction();
  return <div {...props} className={glassSurface({ variant, className })}
    style={refract ? { ...style, ...{ "--lens": `url("#${filter}")` } } : style}
    onPointerDown={event => {
      onPointerDown?.(event);
      if (variant !== "sheet") highlight(event);
    }}>
    {children}
    {refract && <svg aria-hidden="true" width="0" height="0" className="absolute pointer-events-none">
      <defs><filter id={filter} colorInterpolationFilters="sRGB" x="0%" y="0%" width="100%" height="100%">
        <feImage href={lens} preserveAspectRatio="none" result="normals" />
        <feDisplacementMap in="SourceGraphic" in2="normals" scale="5" xChannelSelector="R" yChannelSelector="G" />
      </filter></defs>
    </svg>}
  </div>;
}
