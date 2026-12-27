export type RuntimeMode = "browser" | "pwa" | "telegram";

export interface PlatformPort {
  getRuntimeMode(): RuntimeMode;
}
