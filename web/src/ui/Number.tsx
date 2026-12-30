import { lazy, Suspense } from "react";
import type { NumberFlowProps } from "@number-flow/react";
import { locale } from "../lib/i18n.ts";
import { currentCurrency, formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { distanceFactor, regional } from "../lib/regional.ts";
import { useMotion } from "../lib/motion/MotionProvider.tsx";

type NumberProps = NumberFlowProps & { label: string };
const Digits = lazy(async () => {
  const NumberFlow = await import("@number-flow/react").then(module => module.default, () => null);
  return {
    default: ({ label, ...props }: NumberProps) =>
      NumberFlow ? <NumberFlow locales={locale} respectMotionPreference {...props} /> : label,
  };
});
const whole = { maximumFractionDigits: 0 };
const fractional = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const distance = { maximumFractionDigits: regional.distance === "mi" ? 1 : 0 };

function AnimatedNumber(props: NumberProps) {
  const motion = useMotion();
  return <span className="tnum">
    <span aria-hidden="true">{motion ? <Suspense fallback={props.label}><Digits {...props} /></Suspense> : props.label}</span>
    <span className="sr-only">{props.label}</span>
  </span>;
}

export function AnimatedMoney({ kopecks, currency = currentCurrency() }: { kopecks: number; currency?: string }) {
  const amount = Math.trunc(kopecks);
  return <AnimatedNumber label={formatKopecks(amount, { currency })} value={Math.abs(amount) / 100}
    format={amount % 100 ? fractional : whole} prefix={amount < 0 ? "−" : undefined}
    suffix={`\u00a0${currency === "RUB" ? "₽" : currency}`} />;
}

export function AnimatedOdometer({ km }: { km: number }) {
  const label = formatOdometerKm(km);
  const unit = label.lastIndexOf("\u00a0");
  return <><AnimatedNumber label={label.slice(0, unit)} value={Math.max(0, Math.trunc(km)) / distanceFactor}
    format={distance} /> <small>{label.slice(unit + 1)}</small></>;
}

const clockPart = { minimumIntegerDigits: 2, useGrouping: false };

// Keep the translated units and punctuation while only rolling the changing digits.
export function AnimatedClock({ label }: { label: string }) {
  const motion = useMotion();
  if (!motion || !/\d+:\d{2}/.test(label)) return label;
  const parts = label.split(/(\d+)/);
  return <span className="tnum">
    <span className="sr-only">{label}</span>
    <span aria-hidden="true"><Suspense fallback={label}>
      {parts.map((part, index) => index % 2
        ? <Digits key={parts.length - index} value={Number(part)} label={part} format={part.length === 2 ? clockPart : whole} />
        : part)}
    </Suspense></span>
  </span>;
}
