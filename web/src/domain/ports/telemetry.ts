export interface WebVitalMetric {
  name: "CLS" | "FCP" | "INP" | "LCP" | "TTFB";
  id: string;
  value: number;
  delta: number;
  rating: "good" | "needs-improvement" | "poor";
}

export interface TelemetryPort {
  reportWebVital(metric: WebVitalMetric): void;
}
