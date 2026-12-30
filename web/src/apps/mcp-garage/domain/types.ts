export type ToolPayload = Record<string, unknown>;
export type ToolArguments = Record<
  string,
  string | number | boolean | null | readonly number[] | undefined
>;
type Amount = string | number | null;
type RecordId = string | number;

export interface Page<T> {
  items?: T[] | null;
  hasMore?: boolean;
}

export interface CarRecord {
  name?: string;
  spec?: string;
  odometerKm?: number | null;
  odometerUpdatedAt?: string | null;
  archivedAt?: string | null;
  currency?: string;
}

export interface ExpenseRecord {
  id?: RecordId;
  date?: string;
  datePrecision?: string;
  category?: string;
  amountKopecks?: Amount;
  amount?: Amount;
  odometerKm?: number | null;
  litersMl?: number | null;
  tankStatus?: string;
  isFullTank?: boolean | null;
  attachmentCount?: number;
  refundOfExpenseId?: RecordId | null;
  refundReason?: string;
  comment?: string;
  lineItems?: {
    name?: string;
    quantity: number | string;
    unit?: string;
    amountKopecks?: Amount;
  }[];
}

export interface ServiceRecord {
  id?: RecordId;
  title?: string;
  kind?: string;
  doneDate?: string;
  odometerKm?: number | null;
  amountKopecks?: Amount;
  comment?: string;
}

export interface OdometerReading {
  id?: RecordId;
  recordedDate?: string;
  odometerKm?: number | null;
  source?: string;
  expenseId?: RecordId | null;
  serviceLogId?: RecordId | null;
}

export interface MaintenanceRecord {
  title?: string;
  status?: string;
  dueDate?: string | null;
  dueOdometerKm?: number | null;
  kmRemaining?: number | null;
  estimatedDueDate?: string;
  expectedAmountKopecks?: Amount;
  notes?: string;
}

export interface IssueRecord {
  title?: string;
  severity?: string;
  status?: string;
  reportedDate?: string;
  reportedOdometerKm?: number | null;
  description?: string;
}

interface CatalogItem {
  chassis?: string;
  model?: string;
  engine?: string;
  market?: string;
  drive?: string;
  gearbox?: string;
}

type ListedItem = ExpenseRecord &
  ServiceRecord &
  OdometerReading &
  MaintenanceRecord &
  IssueRecord &
  CatalogItem;

export interface ItemsPayload {
  items: ListedItem[];
  hasMore?: boolean;
  odometerKm?: number | null;
  currency?: string;
}

export interface ServiceVisit extends CarRecord {
  maintenance?: Page<MaintenanceRecord>;
  openIssues?: Page<IssueRecord>;
}

interface AttachmentRecord {
  originalName?: string;
  contentType?: string;
  sizeBytes?: number;
  createdAt?: string;
  deletedAt?: string;
  expenseId?: RecordId | null;
  serviceLogId?: RecordId | null;
  targetType?: string;
  targetId?: RecordId;
  previewUrl?: unknown;
}

export interface AttachmentsPayload extends Page<AttachmentRecord> {
  attachments?: AttachmentRecord[] | null;
}

export interface PassportPayload {
  vin?: string;
  plate?: string;
  engine?: string;
  engineNumber?: string;
  trim?: string;
  color?: string;
  productionDate?: string;
  country?: string;
  ownership?: {
    purchaseDate?: string;
    purchasePriceKopecks?: Amount;
    initialOdometerKm?: number;
    receivedDate?: string;
  } | null;
  insurancePolicies?: {
    kind?: string;
    company?: string;
    policyNumber?: string;
    startDate?: string;
    endDate?: string;
    premiumKopecks?: Amount;
    notes?: string;
  }[];
  items?: { key?: string; value?: unknown }[];
}

export interface RecordHistory {
  recordType?: string;
  recordId?: RecordId;
  deleted?: boolean;
  deletedAt?: string | null;
  items?: {
    action?: string;
    at?: string;
    actor?: { displayName?: string } | null;
    changes?: { field?: string; old?: unknown; new?: unknown }[];
  }[];
}

export interface ImportRow extends ExpenseRecord {
  row?: number;
  status?: string;
  outcome?: string;
  matchReason?: string;
  matchRow?: number;
  matchExpenseId?: RecordId;
  expenseId?: RecordId;
  externalTransactionId?: string;
  error?: { field?: string; message?: string } | null;
}

export interface ImportPayload extends ToolPayload {
  importId?: RecordId;
  status?: string;
  expiresAt?: string;
  rows?: (ImportRow | null)[];
  readyKopecks?: Amount;
  possibleKopecks?: Amount;
  totalKopecks?: Amount;
  createdKopecks?: Amount;
}

export interface SummaryRow {
  label: string;
  value: unknown;
}

export interface BarItem {
  label: string;
  value: number;
  text: string;
}

export interface InputOptions {
  type?: string;
  inputmode?: string;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  maxLength?: number;
}

export interface OdometerChanges {
  recordedDate?: string;
  odometerKm?: number;
}

export interface ExpenseChanges {
  date?: string;
  datePrecision?: "month" | "day";
  category?: string;
  amountRubles?: string;
  comment?: string;
  odometerKm?: number;
  litersMl?: number;
  tankStatus?: string;
}

export interface ServiceChanges {
  kind?: string;
  title?: string;
  doneDate?: string;
  comment?: string;
  odometerKm?: number;
}

export interface WriteReceipt extends ToolPayload {
  id?: RecordId;
  created?: boolean | number;
  replayed?: boolean;
}

export interface WriteOptions<TCard = unknown> {
  tool: string;
  args: ToolArguments;
  keyPart: ToolArguments;
  title?: string;
  intro?: string;
  summary?: readonly SummaryRow[];
  note?: string;
  confirmLabel?: string;
  danger?: boolean;
  successTitle?: string;
  successText?: (data: WriteReceipt) => string;
  onCancel?: () => void;
  onDone?: (data: WriteReceipt, card: TCard) => void;
}

export interface Period {
  period?: string;
  month?: string;
  currency?: string;
}

interface DatedTotals extends ToolPayload {
  from?: string;
  through?: string;
  days?: number;
  distanceKm?: number | null;
  costPerKmKopecks?: Amount;
  costPerDayKopecks?: Amount;
}

export interface OwnershipCost extends DatedTotals {
  totalKopecks?: Amount;
  fuelWashKopecks?: Amount;
  parkingKopecks?: Amount;
  serviceKopecks?: Amount;
  insuranceKopecks?: Amount;
  tiresKopecks?: Amount;
  otherKopecks?: Amount;
  runningKopecks?: Amount;
  maintenanceKopecks?: Amount;
  marketChangeKopecks?: Amount;
  tireSets?: number;
  tireMileageMissing?: boolean;
}

interface AnalyticsBucket {
  category?: string;
  month?: string;
  currentKopecks?: Amount;
  previousKopecks?: Amount;
  totalKopecks?: Amount;
  deltaPercent?: number | null;
  sharePercent?: number;
}

interface PeriodTotals {
  from?: string;
  to?: string;
  totalKopecks?: Amount;
}

export interface AnalyticsPayload extends Period {
  current?: PeriodTotals;
  previous?: PeriodTotals;
  byCategory?: AnalyticsBucket[];
  months?: AnalyticsBucket[];
  entryCount?: number;
  deltaKopecks?: Amount;
  deltaPercent?: number | null;
  totalKopecks?: Amount;
  distanceKm?: number | null;
  costPerKmKopecks?: Amount;
  totalLiters?: number | null;
  monthlyReserveKopecks?: Amount;
  monthlyNormKopecks?: Amount;
  ownershipCost?: OwnershipCost | null;
}

export interface MarketChange {
  fromMonth?: string;
  throughMonth?: string;
  startPriceKopecks?: Amount;
  endPriceKopecks?: Amount;
  amountKopecks?: Amount;
  projected?: boolean;
}

export interface MarketWatch {
  model?: {
    name?: string;
    title?: string;
    brand?: string;
    make?: string;
    model?: string;
  };
  year?: number;
  updatedAt?: string;
  stale?: boolean;
  months?: { month?: string; priceKopecks?: Amount }[];
}

interface CashSummary extends ToolPayload {
  totalKopecks?: Amount;
  totalLiters?: number | null;
  distanceKm?: number | null;
  costPerDayKopecks?: Amount;
}

export interface OwnershipPayload extends Period, DatedTotals {
  trackingStartedOn?: string | null;
  cash?: CashSummary;
  cashTotalKopecks?: Amount;
  ownershipCost?: OwnershipCost | null;
  marketChange?: MarketChange | null;
  marketIncluded?: boolean;
}

export interface Forecast extends ToolPayload {
  until?: string;
  totalKopecks?: Amount;
  monthlyReserveKopecks?: Amount;
  incomplete?: boolean;
  entries?: {
    title?: string;
    date?: string;
    amountKopecks?: Amount;
    source?: string;
    reason?: string;
  }[];
  missingTarget?: number[];
  unscheduled?: number[];
  calendarOnly?: number[];
}

export interface ExpenseForecast extends Period {
  monthlyNorm?: {
    [key: string]: unknown;
    totalKopecks?: Amount;
    regularKopecks?: Amount;
    reserveKopecks?: Amount;
    oneOffKopecks?: Amount;
    reason?: { category?: string; totalKopecks?: Amount };
  } | null;
  months?: {
    month?: string;
    totalKopecks?: Amount;
    unknownCount?: number;
    recurringBaseKopecks?: Amount;
    plannedKopecks?: Amount;
  }[];
  forecast?: Forecast | null;
}

export interface MaintenanceForecast extends CarRecord, ToolPayload {
  asOf?: string;
  items?: Page<MaintenanceRecord>;
  forecast?: Forecast | null;
}

export interface HealthPayload extends ToolPayload {
  car?: CarRecord;
  maintenance?: Page<MaintenanceRecord>;
  openIssues?: Page<IssueRecord>;
}

export interface ReportPayload extends HealthPayload, OwnershipPayload {
  asOf?: string;
  recentWorks?: Page<ServiceRecord>;
  depreciation?: MarketChange | null;
  depreciationReason?: string;
  market?: MarketWatch | null;
}

export interface ComparedCar {
  car?: CarRecord;
  ownershipCost?: OwnershipCost | null;
  marketChange?: MarketChange | null;
  marketIncluded?: boolean;
}

export interface DepreciationPayload extends Period, DatedTotals {
  depreciation?: MarketChange | null;
  reason?: string;
  market?: MarketWatch | null;
}

export interface TimelineEvent extends ExpenseRecord {
  type?: string;
  title?: string;
  season?: string;
  status?: string;
  severity?: string;
  itemCount?: number;
  failedCount?: number;
  expenseId?: RecordId;
}

export interface TimelinePayload extends ToolPayload, Page<TimelineEvent> {
  year?: string | number;
  availableYears?: (number | string)[];
  total?: number;
  offset?: number;
  limit?: number;
}

export interface HostContext {
  theme?: unknown;
  colorScheme?: unknown;
  locale?: unknown;
  hostContext?: { theme?: unknown; locale?: unknown };
}

export interface ToolResult extends ToolPayload {
  structuredContent?: unknown;
  content?: { type?: string; text?: unknown }[];
  isError?: boolean;
  _meta?: ToolMetadata;
}

export interface ToolMetadata {
  "openai/locale"?: unknown;
  attachmentPreviews?: Record<string, string>;
}

export interface LegacyHost extends HostContext {
  toolInput?: unknown;
  toolOutput?: unknown;
  toolResponseMetadata?: ToolMetadata;
  callTool?: (
    name: string,
    args: ToolArguments,
  ) => Promise<ToolResult & { result?: ToolResult }>;
}

export interface RpcMessage {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

export type HostEvent =
  | { kind: "locale"; language: import("./locale").WidgetLanguage }
  | { kind: "theme"; mode: "light" | "dark" }
  | { kind: "tool-name"; name: string }
  | { kind: "input"; args: unknown; name: unknown; resetNavigation: boolean }
  | { kind: "reset-navigation" }
  | { kind: "result"; data: unknown }
  | { kind: "error"; text: string };

export function isRecord(value: unknown): value is ToolPayload {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
