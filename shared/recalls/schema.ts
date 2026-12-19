export type CampaignKind = "recall" | "tsb" | "service_action";
export type CampaignMarket = "RU" | "CN" | "US" | "EU" | "GLOBAL";

interface RecallYearRange {
  since?: number;
  until?: number;
  productionSince?: string;
  productionUntil?: string;
}

export interface RecallModelRange extends RecallYearRange {
  models: readonly string[];
}

export interface RecallCampaign extends RecallYearRange {
  id: string;
  kind: CampaignKind;
  freeAtDealer: boolean;
  campaignCode: string;
  market: CampaignMarket;
  vinCheckUrl?: string;
  title: string;
  scope: string;
  check: string;
  source: string;
  url: string;
  chassis: readonly string[];
  engines: readonly string[];
  models?: readonly string[];
  modelRanges?: readonly RecallModelRange[];
  excludeEngines?: readonly string[];
  excludeModels?: readonly string[];
  drive?: string;
}
