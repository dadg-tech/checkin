export type ExpenseCategory =
  | "fuel"
  | "service"
  | "wash"
  | "parking"
  | "insurance"
  | "tires"
  | "other";

export type EntrySource = "manual" | "qr" | "photo" | "voice" | "sber" | "tbank" | "alfa" | "vtb" | "ozon" | "yandex_pay" | "raiffeisen" | "notice" | "bank";

export type TankStatus = "full" | "partial" | "unknown";
export type DatePrecision = "day" | "month";
export type ExpenseLineItemKind = "part" | "work" | "material" | "other";

export interface ExpenseLineItem {
  kind: ExpenseLineItemKind;
  name: string;
  quantity: number;
  unit?: string;
  unitPriceKopecks?: number;
  amountKopecks: number;
}

export type ExpenseLink = { type: string } & (
  | { targetType: "part" | "tire_set"; targetKey: string; targetId?: never }
  | { targetType: "expense" | "service_log" | "work_order" | "attachment" | "line_item" | "document" | "supply" | "inspection" | "symptom" | "external"; targetId: number; targetKey?: never }
);

export type CarPhotoStyle = "cover" | "studio";
export type CoverSource = "catalog" | "custom" | "default";

export type RecurringPaymentCandidate = Pick<Expense, "id" | "date" | "comment" | "source">;

export interface ApiErrorBody {
  paymentCandidates?: RecurringPaymentCandidate[];
  access?: SubscriptionAccess;
  error: {
    code: string;
    message: string;
    field?: string;
    tributeUrl?: string;
  };
}

export interface NotificationSettings {
  dueSoon: boolean;
  overdue: boolean;
  monthlyReport: boolean;
  weeklyDigest?: boolean;
  aiInsights?: boolean;
  missedFuel: boolean;
  weatherAlerts?: boolean;
  recommendations?: boolean;
}

export type NotificationChannel = "telegram" | "web_push" | "ntfy" | "email";

export interface NotificationChannelState {
  available: boolean;
  enabled: boolean;
}

export interface WebPushDeviceView {
  endpointHash: string;
  id: number;
  deviceLabel: string;
  createdAt: string;
  lastSuccessAt: string | null;
}

export interface NotificationChannelsState {
  telegram: NotificationChannelState;
  webPush: NotificationChannelState & {
    vapidPublicKey: string;
    subscriptions: WebPushDeviceView[];
  };
  ntfy: NotificationChannelState & {
    serverUrl: string;
    topic: string;
    hasToken: boolean;
  };
  email: NotificationChannelState & {
    address: string;
    verified: boolean;
    pendingVerification: boolean;
  };
}

export interface NotificationChannelsPatch {
  telegram?: boolean;
  webPush?: boolean;
  ntfy?: boolean;
  email?: boolean;
}

export interface WebPushSubscriptionRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceLabel?: string;
}

export interface WebPushUnsubscribeRequest {
  endpoint: string;
}

export interface WebPushRenewRequest {
  oldEndpoint: string;
  endpoint: string;
  keys: WebPushSubscriptionRequest["keys"];
}

export interface NtfyChannelRequest {
  serverUrl?: string;
  topic: string;
  token?: string;
  clearToken?: boolean;
  enabled?: boolean;
}

export interface NotificationEmailVerifyRequest {
  address: string;
}

export interface NotificationEmailConfirmRequest {
  code: string;
}

export type AccessStatus = "club_member" | "invited_guest" | "read_only";
export type AccessTier = "club" | "guest" | "read_only";
export type AccessSource = "owner" | "whitelist" | "channel" | "invite" | "none";

export interface SubscriptionAccess {
  role: AccessStatus | "owner" | "whitelist" | "no_access";
  read_only: boolean;
  max_cars: number | null;
  invites_left: number | null;
  subscribe_url: string;
}

export interface SessionAccess extends Partial<SubscriptionAccess> {
  status: AccessStatus;
  tier: AccessTier;
  source: AccessSource;
  chatMember?: boolean;
  checkedAt: string | null;
  tributeUrl?: string;
}

export type ServiceHighlight = "solved" | "unresolved" | "on_time" | "late" | "as_quoted" | "over_budget";

export interface ServiceReviewInput {
  stars: number;
  highlight: ServiceHighlight | "";
}

export interface ClubService {
  id: string;
  name: string;
  address: string;
  location: { latitude: number; longitude: number };
  reviews: number;
  starsTotal: number;
  highlights: Partial<Record<ServiceHighlight, number>>;
  mine: ServiceReviewInput | null;
}

export interface ClubServicesResponse {
  items: ClubService[];
}

export interface ClubPollOption {
  id: string;
  title: string;
  votes: number;
}

export interface ClubPollResponse {
  options: ClubPollOption[];
  selectedId: string | null;
}

export interface ClubVoteRequest {
  optionId: string;
}

export interface User {
  id: number;
  telegramId: number;
  displayName: string;
  avatarUrl?: string;
  interfaceTourVersion?: string;
  carLimit: number;
  activeCarCount: number;
  cityCode?: string;
  suggestedCityCode?: string;
  notifications: NotificationSettings;
}

export type AccessRole = "owner" | FamilyMemberRole;

export type FamilyMemberRole = "editor" | "fuel_only" | "viewer";

export interface RecordAuthor {
  id: number;
  displayName: string;
}

export type RecallCheckStatus = "not_affected" | "completed" | "planned";

export interface CarRecallCheck {
  campaignId: string;
  status: RecallCheckStatus;
  checkedAt: string;
  createdBy: RecordAuthor | null;
}

export interface RecallCheckListResponse {
  items: CarRecallCheck[];
}

export interface SaveRecallCheckRequest {
  status: RecallCheckStatus;
}

export interface CarOption {
  currency?: string;
  onboardingPending: boolean;
  id: number;
  name: string;
  archivedAt: string | null;
  accessRole: AccessRole;
  ownerDisplayName?: string;
  writesAllowed: boolean;
}

export interface CreateCarRequest {
  currency?: string;
  name: string;
  vin?: string;
  spec?: string;
  plate?: string;
  coverCatalogId?: string;
  powertrain?: Powertrain;
  batteryCapacityKwh?: number | null;
}

export interface BmwCoverBody {
  id: string;
  series: string;
  name: string;
  code: string;
  card: string;
  share: string;
}

export interface BmwCoverManifest {
  version: string;
  bodies: BmwCoverBody[];
}

export type OnboardingRequest =
  | { skip: true }
  | (CreateCarRequest & {
      odometerKm?: number;
      lastService?: { date: string; odometerKm?: number };
      calendar?: { intervalMonths: number; intervalKm?: number; firstDueDate?: string };
    });

export type OnboardingStepKey =
  | "welcome"
  | "car_profile"
  | "aha_prompt"
  | "first_action"
  | "interface_tour";

export type OnboardingEventOutcome =
  | "viewed"
  | "completed"
  | "skipped"
  | "abandoned"
  | "sts_scanned"
  | "action_selected"
  | "dismissed";

export type OnboardingEventDetail =
  | ""
  | "receipt"
  | "last_order"
  | "bank"
  | "manual"
  | "sts"
  | "tour_v1"
  | "owner"
  | "editor"
  | "guest";

export interface OnboardingEventRequest {
  step: OnboardingStepKey;
  outcome: OnboardingEventOutcome;
  detail?: OnboardingEventDetail;
}

export interface InterfaceTourRequest {
  version: string;
}

export interface CarsResponse {
  cars: CarOption[];
}

export interface CreateCarResponse {
  car: CarOption;
}

/** Values of the auth query parameter on the browser login return URL. */
export type BrowserLoginResult = "closed_beta" | "access_required" | "access_unavailable" | "invalid_login" | "dadg_linked" | "dadg_taken" | "dadg_already_linked";
export type AdminLoginSection = "users" | "invites" | "analytics" | "ops";

export interface AppInfoResponse {
  version: string;
  supportBotUrl?: string;
  communityUrl?: string;
  mcpSitesUrl?: string;
}

export interface ShopLinksConfig {
  kolesaDaromCpaTemplate?: string;
  partsAppUrl?: string;
}

export interface ModuleFeatures {
  bmw: boolean;
  club: boolean;
  pilot: boolean;
  fuelCheckout?: boolean;
}

export interface SessionResponse {
  features?: ModuleFeatures;
  authenticated: boolean;
  transferPending?: boolean;
  isAdmin: boolean;
  user: User | null;
  cars?: CarOption[];
  authModes: {
    telegramOidc: boolean;
    telegramMiniApp: boolean;
    devBypass: boolean;
    localKey?: boolean;
    invitations?: boolean;
    dadgId?: boolean;
  };
  dadgLinked?: boolean;
  billingEnabled?: boolean;
  access?: SessionAccess;
  tributeUrl?: string;
  botUsername?: string;
  shopLinks?: ShopLinksConfig;
  aiInsightsAvailable?: boolean;
}

export type BillingAction = "refresh" | "checkout" | "trial";

export interface BillingDuration {
  kind: "fixed" | "calendar";
  unit: "day" | "month" | "year";
  count: number;
}

export interface BillingOffer {
  checkoutScope: string;
  priceKopecks: number;
  duration: BillingDuration;
}

export interface BillingResponse {
  manageUrl?: string;
  offers?: BillingOffer[];
  trialDuration?: BillingDuration;
  linked: boolean;
  entitlements?: { validUntil: string; maxCars: number; reportInsights: boolean };
  premiumUntil?: string;
  connectUrl?: string;
  canCheckout?: boolean;
  canStartTrial?: boolean;
  checkoutUrl?: string;
  checkoutPending?: boolean;
  checkoutScope?: string;
  checkoutSettled?: boolean;
}

export interface FriendInvite {
  id: number;
  createdAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
}

export type InviteStatus = (
  | { remaining: number; quota: number }
  | { remaining: null; quota: null }
) & { invites?: FriendInvite[] };

export type IssuedInvite = InviteStatus & { id: number; url: string; shareUrl: string };

export interface FamilyMember {
  userId: number;
  carId: number;
  displayName: string;
  role: FamilyMemberRole;
  createdAt: string;
}

export interface FamilyInvite {
  id: number;
  carId: number;
  role: FamilyMemberRole;
  url?: string;
  shareUrl?: string;
  createdAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
}

export interface FamilyAccess {
  limit: number;
  used: number;
  remaining: number;
  members: FamilyMember[];
  invites: FamilyInvite[];
}

export interface IssuedFamilyInvite extends FamilyInvite {
  url: string;
  shareUrl: string;
  remaining: number;
  limit: number;
}

export type FamilySplitMode = "equal" | "custom";

export interface FamilyBudget {
  carId: number;
  monthlyLimitMinor: number;
  splitMode: FamilySplitMode;
  customShares: Record<string, number>;
  currency: string;
  updatedAt: string;
}

export interface FamilyBudgetInput {
  monthlyLimitMinor: number;
  splitMode: FamilySplitMode;
  customShares?: Record<string, number>;
}

export interface DriverSettlement {
  actorId: number;
  displayName: string;
  paidKopecks: number;
  shareKopecks: number;
  netKopecks: number;
  expenseCount: number;
}

export interface SettlementTransfer {
  fromActorId: number;
  toActorId: number;
  amountKopecks: number;
}

export interface FamilySettlement {
  from: string;
  to: string;
  currency: string;
  monthlyLimitMinor: number;
  splitMode: FamilySplitMode;
  totalKopecks: number;
  drivers: DriverSettlement[];
  transfers: SettlementTransfer[];
}

export type RetentionDraftEvent =
  | "expense_started"
  | "expense_draft_shown"
  | "expense_dismissed"
  | "expense_cancelled"
  | "expense_save_failed"
  | "estimate_started"
  | "estimate_reviewed"
  | "estimate_report_shown"
  | "estimate_save_confirmed";

export type RetentionEventRequest =
  | { event: RetentionDraftEvent; draftId: string }
  | { event: "maintenance_viewed" | "login_goal_estimate" | "login_goal_forecast" | "login_goal_passport" }
  | { event: "monthly_summary_viewed"; month: string }
  | { event: "notification_opened"; notification: string };

export type ProductAnalyticsSource = "all" | "web" | "miniapp" | "telegram" | "mcp" | "automation" | "unknown";
export type ProductAnalyticsSegment = "all" | "new" | "returning";
export interface ProductAnalyticsFilters {
  from: string;
  to: string;
  source: ProductAnalyticsSource;
  segment: ProductAnalyticsSegment;
}
export interface ProductAnalyticsMetrics {
  activeUsers: number;
  newUsers: number;
  contributingUsers: number;
  actions: number;
  activationRate: number | null;
}
export interface ProductAnalyticsOnboardingStep {
  step: OnboardingStepKey;
  label: string;
  users: number;
  completedUsers: number;
  skippedUsers: number;
  abandonedUsers: number;
  conversionRate: number | null;
  dropoffRate: number | null;
}

export interface ProductAnalyticsAhaPath {
  key: string;
  label: string;
  users: number;
}

export interface ProductAnalyticsTourStats {
  viewedUsers: number;
  completedUsers: number;
  dismissedUsers: number;
}

export interface ProductAnalyticsChannelActivation {
  key: "telegram_first" | "web_first" | "other_first";
  label: string;
  users: number;
  activatedUsers: number;
  activationRate: number | null;
}

export interface ProductAnalyticsEstimateReviews {
  started: number;
  checked: number;
  reportsShown: number;
  savesConfirmed: number;
  reviews: number;
  reviewers: number;
  repeatReviewers: number;
  repeatRate: number | null;
}

export interface AIModelMetricRow {
  feature: string;
  model: string;
  calls: number;
  okCalls: number;
  errorCalls: number;
  fallbackCalls: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
  confirmedCount: number;
}

export interface ProductAnalyticsResponse extends ProductAnalyticsFilters {
  previousFrom: string;
  previousTo: string;
  timezone: "UTC";
  coverageStartedAt: string;
  current: ProductAnalyticsMetrics;
  previous: ProductAnalyticsMetrics;
  daily: { date: string; activeUsers: number; newUsers: number; actions: number }[];
  funnel: { key: string; label: string; users: number; conversionRate: number | null }[];
  onboardingFunnel: ProductAnalyticsOnboardingStep[];
  ahaPaths: ProductAnalyticsAhaPath[];
  interfaceTour: ProductAnalyticsTourStats;
  retention: { day: number; eligibleUsers: number; returnedUsers: number; rate: number | null }[];
  cohorts: { date: string; users: number; d1: number | null; d7: number | null; d30: number | null }[];
  activationWithinFiveMinutes: { eligibleUsers: number; activatedUsers: number; rate: number | null };
  usefulRetention: { day: number; eligibleUsers: number; returnedUsers: number; rate: number | null }[];
  channelActivation: ProductAnalyticsChannelActivation[];
  estimateReviews: ProductAnalyticsEstimateReviews;
  aiModels?: AIModelMetricRow[];
}

export interface AdminSummary {
  users: number;
  clubMembers: number;
  invitedGuests: number;
  readOnlyUsers: number;
  activeInvites: number;
  redeemedInvites: number;
  revokedInvites: number;
}

export type AdminIdentity = Pick<User, "telegramId" | "displayName">;

export interface AdminUser extends AdminIdentity {
  id: number;
  whitelisted: boolean;
  whitelistNote: string;
  whitelistLocked: boolean;
  accessStatus: AccessStatus;
  accessSource: AccessSource;
  activeCarCount: number;
  createdAt: string;
}

export interface AdminInvite {
  expired?: boolean;
  id: number;
  creator: AdminIdentity;
  redeemedBy: AdminIdentity | null;
  createdAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
}

export interface AdminUsersResponse {
  users: AdminUser[];
  hasMore: boolean;
}

export interface AdminInvitesResponse {
  invites: AdminInvite[];
  hasMore: boolean;
}

export interface SetWhitelistRequest {
  whitelisted: boolean;
  note?: string;
}

export interface TelegramMiniAppLoginRequest {
  initData: string;
  transfer?: boolean;
}

export interface FuelStats {
  avgLitersPer100Km: number | null;
  lastPricePerLiterKopecks: number | null;
  baseline90dLitersPer100Km?: number | null;
  tankVolumeLiters?: number | null;
  estimatedRangeKm?: number | null;
  consumptionAnomalyPercent?: number | null;
}

export interface StudioLight {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

export interface StudioCoverStatusResponse {
  available: boolean;
  provider?: string;
  imageModel?: string;
}

export interface StudioCoverPreviewResponse {
  previewId: string;
  previewDataUrl: string;
  studioLights: StudioLight[];
}

export type Powertrain = "ice" | "hybrid" | "phev" | "ev";

export interface CarResponse extends Omit<CarOption, "onboardingPending"> {
  pilotEnabled?: boolean;
  powertrain?: Powertrain;
  batteryCapacityKwh?: number | null;
  spec: string;
  plate: string;
  odometerKm: number;
  odometerUpdatedAt: string | null;
  photoUrl: string | null;
  photoPreviewUrl?: string | null;
  studioCover?: boolean;
  studioLights?: StudioLight[];
  photoFocalY: number;
  photoStyle: CarPhotoStyle;
  bodyCode: string;
  coverCatalogId: string;
  coverSource: CoverSource;
  coverUrl: string;
  coverShareUrl: string;
  fuelStats: FuelStats;
}

export interface UpdateCarRequest {
  name?: string;
  spec?: string;
  plate?: string;
  powertrain?: Powertrain;
  batteryCapacityKwh?: number | null;
  photoFocalY?: number;
  photoStyle?: CarPhotoStyle;
  /** Empty string clears a manual body choice and runs automatic matching again. */
  coverCatalogId?: string | null;
  /** Replaces studio headlight glow positions; `[]` clears them. Omit to leave unchanged. */
  studioLights?: StudioLight[];
}

export interface CarPassportItem {
  key: string;
  value: string;
}

export type InsurancePolicyKind = "osago" | "kasko" | "other";

export interface InsurancePolicyInput {
  company: string;
  policyNumber: string;
  kind: InsurancePolicyKind;
  startDate: string;
  endDate: string;
  premiumKopecks: number | null;
  notes: string;
}

export interface InsurancePolicy extends InsurancePolicyInput {
  id: number;
  createdAt: string;
  updatedAt: string;
}

export interface InsurancePolicyListResponse {
  items: InsurancePolicy[];
}

export type IncidentType = "accident" | "glass" | "theft" | "vandalism" | "weather" | "other";

export type ClaimStatus = "draft" | "reported" | "adjuster" | "approved" | "paid" | "repaired" | "closed";

export interface IncidentChecklistItem {
  key: string;
  label: string;
  done: boolean;
}

export interface IncidentCaseInput {
  incidentDate: string;
  incidentType: IncidentType;
  title: string;
  locationNote: string;
  insurancePolicyId: number | null;
  claimNumber: string;
  claimStatus: ClaimStatus;
  estimatedDamageMinor: number | null;
  payoutMinor: number | null;
  checklist: IncidentChecklistItem[];
  notes: string;
  linkedExpenseId: number | null;
  linkedServiceLogId: number | null;
}

export interface IncidentCase extends IncidentCaseInput {
  id: number;
  carId: number;
  userId: number;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentCaseFile {
  id: number;
  caseId: number;
  carId: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface IncidentCaseListResponse {
  items: IncidentCase[];
}

export interface IncidentCaseFileListResponse {
  items: IncidentCaseFile[];
}

export interface IncidentChecklistProgress {
  done: number;
  total: number;
  items: IncidentChecklistItem[];
}

export interface IncidentPolicyRef {
  id: number;
  company: string;
  policyNumber: string;
  kind: InsurancePolicyKind;
  startDate: string;
  endDate: string;
}

export interface IncidentExpenseSummary {
  id: number;
  entryDate: string;
  category: string;
  amountKopecks: number;
  ledgerCurrency: string;
}

export interface IncidentServiceSummary {
  id: number;
  kind: string;
  title: string;
  doneDate: string;
  odometerKm: number | null;
  amountKopecks: number | null;
}

export interface IncidentDossier {
  generatedAt: string;
  incident: IncidentCase;
  policy?: IncidentPolicyRef;
  checklistProgress: IncidentChecklistProgress;
  files: IncidentCaseFile[];
  linkedExpense?: IncidentExpenseSummary;
  linkedService?: IncidentServiceSummary;
}

export interface BenchmarkConsentRequest {
  consent: boolean;
  make: string;
  model: string;
  generation?: string;
  yearBand?: string;
  engine?: string;
  fuelType?: string;
}

export interface BenchmarkRepair {
  mileageBand: string;
  zone: string;
  owners: number;
}

export interface BenchmarkReport {
  optedIn: boolean;
  cohortKey?: string;
  from?: string;
  to?: string;
  currency?: string;
  insufficientSample: boolean;
  uniqueOwners: number;
  medianFuelConsumptionTenths: number | null;
  medianCostPerKmMinor: number | null;
  repairs?: BenchmarkRepair[];
}

export interface CarOwnershipDetails {
  purchaseDate: string;
  purchasePriceKopecks: number | null;
  initialOdometerKm: number | null;
  receivedDate: string;
}

export type VerificationLevel =
  | "verified_ofd"
  | "verified_bank"
  | "verified_partner"
  | "verified_photo_odo"
  | "self_reported";

export interface TransparencyBreakdown {
  verifiedOfd: number;
  verifiedBank: number;
  verifiedPartner: number;
  verifiedPhotoOdo: number;
  selfReported: number;
}

export interface TransparencyIndex {
  score: number;
  total: number;
  timely: number;
  verified: number;
  breakdown: TransparencyBreakdown;
}

export interface CarPassport {
  vin: string;
  plate: string;
  engine: string;
  engineNumber: string;
  trim: string;
  color: string;
  productionDate: string;
  country: string;
  ownership: CarOwnershipDetails;
  insurancePolicies: InsurancePolicy[];
  items: CarPassportItem[];
  transparencyIndex?: TransparencyIndex;
}

export interface SaveCarPassportRequest {
  vin: string;
  items: CarPassportItem[];
  profile?: { name: string; spec: string };
  plate?: string;
  engine?: string;
  engineNumber?: string;
  trim?: string;
  color?: string;
  productionDate?: string;
  country?: string;
  ownership?: CarOwnershipDetails;
}

export type CarCheatSheetBatteryType = "" | "agm" | "efb" | "standard";

export interface CarCheatSheetFluids {
  engineOil: string;
  transmission: string;
  coolant: string;
  brakeFluid: string;
  fuelTankLiters?: string;
}

export interface CarCheatSheetWheels {
  pressureFront: string;
  pressureRear: string;
  pressureLoaded: string;
  lugTorqueNm: string;
  fasteners: string;
}

export interface CarCheatSheetWipers {
  driver: string;
  passenger: string;
  rear: string;
  mount: string;
}

export interface CarCheatSheetBattery {
  capacityAh: string;
  cca: string;
  type: CarCheatSheetBatteryType;
  polarity: string;
  dimensions: string;
}

export interface CarCheatSheetBulbs {
  lowBeam: string;
  highBeam: string;
  fog: string;
  turnSignal: string;
}

export interface CarCheatSheet {
  fluids: CarCheatSheetFluids;
  wheels: CarCheatSheetWheels;
  wipers: CarCheatSheetWipers;
  battery: CarCheatSheetBattery;
  bulbs: CarCheatSheetBulbs;
  updatedAt?: string;
}

export interface MarketModel {
  id: string;
  make: string;
  name: string;
}

export interface MarketSelection {
  modelId: string;
  year: number;
}

export interface MarketPoint {
  month: string;
  priceKopecks: number;
  listingCount: number;
}

export interface MarketWatch {
  model: MarketModel;
  year: number;
  months: MarketPoint[];
  updatedAt: string;
  sourceUrl: string;
  stale: boolean;
}

export interface MarketResponse {
  watch: MarketWatch | null;
}

export interface OdometerReading {
  id: number;
  odometerKm: number;
  recordedDate: string;
  source: "manual" | "expense" | "service";
  captureSource?: "home_assistant";
  observedAt?: string;
  expenseId: number | null;
  serviceLogId: number | null;
  createdBy?: RecordAuthor;
  createdAt: string;
}

export interface OdometerListResponse {
  items: OdometerReading[];
}

export interface CreateOdometerRequest {
  odometerKm: number;
  recordedDate?: string;
}

export interface CreateOdometerResponse {
  reading: OdometerReading;
  car: CarResponse;
}

export type TireSeason = "summer" | "winter";

export interface TireSetDetails {
  model: string;
  size: string;
  purchaseDate: string | null;
  purchaseExpenseId?: number | null;
  lifespanKm?: number | null;
  storageLocation: string;
}

export interface TireSet extends TireSetDetails {
  season: TireSeason;
  accruedKm?: number;
  lastOdometerKm?: number | null;
  rotationIntervalKm?: number | null;
  lastRotationKm?: number | null;
  lastRotationTrackedKm?: number | null;
  minTreadTenths?: number | null;
  treadWarning?: boolean;
  rotationDue?: boolean;
  rotationKmRemaining?: number;
}

export interface TireChangeoverInput {
  season: TireSeason;
  date: string;
  odometerKm: number;
}

export interface TireChangeover extends TireChangeoverInput {
  id: number;
}

export interface TireTreadLogInput {
  season: TireSeason;
  measuredOn: string;
  flMmTenths: number;
  frMmTenths: number;
  rlMmTenths: number;
  rrMmTenths: number;
  odometerKm: number;
  note: string;
}

export interface TireTreadLog extends TireTreadLogInput {
  id: number;
  createdAt: string;
}

export interface TireTreadLogsResponse {
  logs: TireTreadLog[];
}

export interface TireRotationInput {
  season?: TireSeason;
}

export interface TireWeatherChangeover {
  currentSeason: TireSeason;
  changeRecommended: boolean;
  targetSeason?: TireSeason;
  consecutiveDays: number;
}

export interface TiresResponse {
  sets: TireSet[];
  changeovers: TireChangeover[];
  treadLogs?: TireTreadLog[];
  weatherChangeover?: TireWeatherChangeover;
}

export interface ExpenseExchange {
  currency: string;
  amountMinor: number;
  rateMicros: number;
}

export interface FXRateResponse {
  base: string;
  quote: string;
  date: string;
  rateMicros: number;
  source: "cbr" | "ecb";
}

export type ChargingType = "home_day" | "home_night" | "dc_fast" | "ac_public";

export interface Expense {
  /** Omitted uses legacy trip matching; 0 opts out; a positive ID explicitly selects a trip. */
  tripId?: number;
  ledgerCurrency?: string;
  exchange?: ExpenseExchange;
  id: number;
  date: string;
  datePrecision?: DatePrecision;
  category: ExpenseCategory;
  subcategory?: string;
  amountKopecks: number;
  liters: number | null;
  odometerKm: number | null;
  isFullTank: boolean;
  tankStatus?: TankStatus;
  missedPrevious: boolean;
  comment: string;
  source: EntrySource;
  externalTransactionId?: string | null;
  ofdFiscalKey?: string;
  energyWh?: number | null;
  chargingType?: ChargingType | null;
  batterySohPct?: number | null;
  lineItems?: ExpenseLineItem[] | null;
  refundOfExpenseId?: number | null;
  refundReason?: string;
  isRefund?: boolean;
  links?: ExpenseLink[];
  budgetMaintenanceId?: number;
  budgetTemplateId?: number;
  attachmentCount: number;
  createdBy?: RecordAuthor;
  createdAt: string;
  updatedAt: string;
}

export type ParkingCityCode = "" | "msk" | "spb" | "kzn";

export type SavedPlaceCategory = "fuel" | "service" | "parking";

export interface SavedPlaceParking {
  cityCode: ParkingCityCode;
  zoneCode: string;
  hourlyRateKopecks: number | null;
}

export interface SavedPlace {
  id: string;
  name: string;
  category: SavedPlaceCategory;
  address: string;
  note: string;
  latitude: number | null;
  longitude: number | null;
  favorite: boolean;
  expenseIds: number[];
  serviceLogIds: number[];
  dismissedExpenseIds?: number[];
  dismissedServiceLogIds?: number[];
  parking?: SavedPlaceParking;
  createdAt: number;
  updatedAt: number;
}

export type SavedPlaceConflictReason =
  | "edited_both"
  | "deleted_locally_edited_server"
  | "edited_locally_deleted_server"
  | "added_both";

export interface SavedPlaceConflict {
  id: string;
  name: string;
  reason: SavedPlaceConflictReason;
  local: SavedPlace | null;
  server: SavedPlace | null;
}

export interface SavedPlacesRequest {
  places: SavedPlace[];
  basePlaces?: SavedPlace[];
}

export interface SavedPlacesResponse {
  places: SavedPlace[];
  updatedAt: string | null;
  conflicts?: SavedPlaceConflict[];
}

export interface SavedPlaceHistoryResponse {
  expenses: Expense[];
  serviceLogs: ServiceLog[];
}

export interface ParkingSession {
  id: number;
  carId: number;
  spotNote: string;
  zoneCode: string;
  cityCode: ParkingCityCode;
  latitude: number | null;
  longitude: number | null;
  hasPhoto: boolean;
  photoUrl?: string;
  startedAt: string;
  expiresAt: string | null;
  warnMinutes: number;
  warnSentAt: string | null;
  hourlyRateKopecks: number | null;
  expenseId: number | null;
  createdBy: RecordAuthor | null;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ParkingStateResponse {
  active: ParkingSession | null;
}

export interface StartParkingRequest {
  spotNote?: string;
  zoneCode?: string;
  cityCode?: ParkingCityCode;
  latitude?: number | null;
  longitude?: number | null;
  durationMinutes?: number | null;
  warnMinutes?: number;
  hourlyRateKopecks?: number | null;
}

export interface UpdateParkingRequest extends Omit<StartParkingRequest, "warnMinutes"> {
  extendMinutes?: number | null;
  clearTimer?: boolean;
}

export interface RecordParkingExpenseRequest {
  amountKopecks: number;
  /** Active trip ID or 0 to opt out when creating the parking payment. */
  tripId?: number;
  date?: string;
  comment?: string;
  finish?: boolean;
}

export interface ParkingExpenseResponse {
  session: ParkingSession;
  expense: Expense;
}

export interface ExpenseListResponse {
  items: Expense[];
}

export interface CreateExpenseRequest {
  /** A positive ID must be a trip on the same car. Use 0 to opt out of trip matching. */
  tripId?: number;
  ledgerCurrency?: string;
  exchange?: ExpenseExchange;
  category: ExpenseCategory;
  amountKopecks: number;
  expectedServicePayments?: number;
  inboundDraftId?: number;
  date?: string;
  datePrecision?: DatePrecision;
  subcategory?: string;
  liters?: number | null;
  odometerKm?: number | null;
  isFullTank?: boolean;
  tankStatus?: TankStatus;
  missedPrevious?: boolean;
  comment?: string;
  source?: EntrySource;
  externalTransactionId?: string | null;
  /** Canonical FNS receipt identity (fn:i:fp), set on create from a scanned QR. */
  ofdFiscalKey?: string;
  energyWh?: number | null;
  chargingType?: ChargingType | null;
  batterySohPct?: number | null;
  lineItems?: ExpenseLineItem[] | null;
  refundOfExpenseId?: number | null;
  refundReason?: string | null;
  links?: ExpenseLink[] | null;
  templateId?: number | null;
}

export interface UpdateExpenseRequest {
  /** Omit to keep the current assignment. Use 0 to opt out or select an active or finished trip on this car. */
  tripId?: number;
  ledgerCurrency?: string;
  exchange?: ExpenseExchange | null;
  category?: ExpenseCategory;
  subcategory?: string;
  amountKopecks?: number;
  date?: string;
  datePrecision?: DatePrecision;
  liters?: number | null;
  odometerKm?: number | null;
  isFullTank?: boolean;
  tankStatus?: TankStatus;
  missedPrevious?: boolean;
  comment?: string;
  source?: EntrySource;
  externalTransactionId?: string | null;
  energyWh?: number | null;
  chargingType?: ChargingType | null;
  batterySohPct?: number | null;
  lineItems?: ExpenseLineItem[] | null;
  refundOfExpenseId?: number | null;
  refundReason?: string | null;
  links?: ExpenseLink[] | null;
  fuelCompletion?: { month: string; updatedAt: string; reconciled: boolean };
}

export interface CategorySummary {
  category: ExpenseCategory;
  totalKopecks: number;
  count: number;
  sharePercent: number;
}

export type TripPurpose = "personal" | "business";
export type TripSource = "manual" | "auto";

export interface StartTripRequest {
  name: string;
  odometerKm: number;
  budgetKopecks?: number;
  utcOffsetMinutes?: number;
  purpose?: TripPurpose;
  source?: TripSource;
}

export interface AutoStartTripRequest {
  name?: string;
  odometerKm?: number;
  budgetKopecks?: number;
  utcOffsetMinutes?: number;
  purpose?: TripPurpose;
}

export interface FinishTripRequest {
  odometerKm: number;
  utcOffsetMinutes?: number;
}

export interface AutoFinishTripRequest {
  odometerKm?: number;
  utcOffsetMinutes?: number;
}

export interface UpdateTripRequest {
  purpose?: TripPurpose;
  source?: TripSource;
}

export interface TripPayment {
  expenseId: number;
  payer: number;
  shares: number[];
}

export interface TripSplitInput {
  revision: string;
  participants: string[];
  payments: TripPayment[];
}

export interface TripSplitReport extends TripSplitInput {
  expenses: Pick<Expense, "id" | "date" | "category" | "amountKopecks" | "comment">[];
}

export interface Trip {
  id: number;
  name: string;
  purpose: TripPurpose;
  source: TripSource;
  startDate: string;
  endDate: string | null;
  startOdometerKm: number;
  endOdometerKm: number | null;
  distanceKm: number;
  budgetKopecks: number | null;
  totalKopecks: number;
  costPerKmKopecks: number | null;
  entryCount: number;
  fuelCount: number;
  totalLiters: number;
  byCategory: CategorySummary[];
  createdBy?: RecordAuthor;
}

export interface TripReport {
  purpose?: TripPurpose;
  from?: string;
  to?: string;
  tripCount: number;
  totalKm: number;
  energyKwh: number;
  fuelCostKopecks: number;
  energyCostKopecks: number;
  totalCostKopecks: number;
}

export interface EVTariffCost {
  chargingType: ChargingType;
  energyKwh: number;
  costKopecks: number;
  costPerKwhKopecks: number | null;
}

export interface EVSummary {
  powertrain: Powertrain;
  batteryCapacityKwh: number | null;
  chargingCount: number;
  totalEnergyWh: number;
  totalKwh: number;
  distanceKm: number;
  averageKwhPer100Km: number | null;
  totalChargingKopecks: number;
  totalFuelKopecks: number;
  costPerKwhKopecks: number | null;
  tariffs: EVTariffCost[];
  electricCostPerKmKopecks: number | null;
  fuelCostPerKmKopecks: number | null;
  latestBatterySohPct: number | null;
}

export type ExpenseSummaryPeriod = "month" | "year" | "all";

export interface ForecastEntry {
  itemId: number;
  title: string;
  date: string;
  amountKopecks: number | null;
  source: "plan" | "history" | "unknown" | "estimated";
  reason: "overdue" | "date" | "mileage" | "estimated";
}

export interface ForecastEstimatedObligation {
  key?: string;
  kind?: string;
  title: string;
  date: string;
  amountKopecks: number;
  source?: string;
  reason?: string;
}

export interface ForecastResult {
  until: string;
  entries: ForecastEntry[];
  estimatedObligations?: ForecastEstimatedObligation[];
  totalKopecks: number;
  monthlyReserveKopecks: number;
  unknownCount: number;
  missingTarget: string[];
  unscheduled: string[];
  calendarOnly: string[];
  incomplete: boolean;
}

export interface OwnershipCost {
  from: string;
  through: string;
  days: number;
  distanceKm: number | null;
  fuelWashKopecks: number;
  parkingKopecks: number;
  otherKopecks: number;
  serviceKopecks: number;
  insuranceKopecks: number;
  tiresKopecks: number;
  tireSets: number;
  tireMileageMissing: boolean;
}

export interface MonthlySummaryResponse {
  month: string;
  reconciledAt?: string;
  totalKopecks: number;
  entryCount: number;
  fuelCount: number;
  serviceVisitCount: number;
  totalLiters: number;
  distanceKm: number | null;
  distanceCoverage?: PeriodCoverage;
  costPerKmKopecks: number | null;
  costPerDayKopecks: number | null;
  trackingStartedOn: string | null;
  byCategory: CategorySummary[];
  availableMonths: string[];
  /** Latest five expenses for period=month, omitted for year and all. */
  recentExpenses?: Expense[];
  monthlyNorm?: {
    recurringKopecks?: number;
    budgetFuelKopecks?: number;
    budgetOtherRunningKopecks?: number;
    backtest?: {
      months: number;
      meanAbsoluteErrorKopecks: number;
      lastMonth: string;
      expectedKopecks: number;
      actualKopecks: number;
    };
    regularKopecks: number;
    reserveKopecks: number;
    oneOffKopecks: number;
    totalKopecks: number;
    historyMonths: number;
    reason?: Pick<CategorySummary, "category" | "totalKopecks">;
  };
  forecast?: ForecastResult & { asOf: string };
  ownershipCost?: OwnershipCost;
}

// Maintenance, documents, issues, repair history, and reminders

export type MaintenanceKind = "service" | "document";

export type MaintenanceStatus = "overdue" | "due_soon" | "ok";

export interface MaintenanceItem {
  assignedUserId?: number | null;
  readonly assignedUserName?: string | null;
  id: number;
  kind: MaintenanceKind;
  title: string;
  notes: string;
  intervalMonths: number | null;
  intervalKm: number | null;
  lastDoneDate: string | null;
  lastDoneOdometerKm: number | null;
  dueDate: string | null;
  dueOdometerKm: number | null;
  expectedAmountKopecks?: number | null;
  lastAmountKopecks?: number | null;
  remindDaysBefore: number;
  remindKmBefore: number;
  status: MaintenanceStatus;
  daysRemaining: number | null;
  kmRemaining: number | null;
  estimatedDueDate: string | null;
  createdBy?: RecordAuthor;
  createdAt: string;
  updatedAt: string;
}

export type SubsystemStatus = "no_data" | "ok" | "soon" | "urgent";

export interface SubsystemSummaryItem {
  zone: ServiceZone;
  status: SubsystemStatus;
  recordCount: number;
  urgentCount: number;
  soonCount: number;
}

export interface VehicleSubsystemSummary {
  items: SubsystemSummaryItem[];
  unassignedCount: number;
}

export interface ServiceCompletion {
  maintenanceItemId: number;
  doneDate: string;
  odometerKm: number | null;
}

export interface MaintenanceOverviewResponse {
  assignees?: RecordAuthor[];
  serviceHistory?: ServiceCompletion[];
  odometerKm: number;
  odometerUpdatedAt: string | null;
  urgentCount: number;
  overdueCount: number;
  items: MaintenanceItem[];
  subsystems?: VehicleSubsystemSummary;
}

export interface CreateMaintenanceItemRequest {
  assignedUserId?: number | null;
  kind: MaintenanceKind;
  /** Explicitly create a one-time service task without a date or mileage target. */
  unscheduled?: boolean;
  zones?: ServiceZone[];
  title: string;
  notes?: string;
  intervalMonths?: number | null;
  intervalKm?: number | null;
  lastDoneDate?: string | null;
  lastDoneOdometerKm?: number | null;
  dueDate?: string | null;
  dueOdometerKm?: number | null;
  expectedAmountKopecks?: number | null;
  remindDaysBefore?: number;
  remindKmBefore?: number;
}

export interface UpdateMaintenanceItemRequest {
  assignedUserId?: number | null;
  kind?: MaintenanceKind;
  title?: string;
  notes?: string;
  intervalMonths?: number | null;
  intervalKm?: number | null;
  lastDoneDate?: string | null;
  lastDoneOdometerKm?: number | null;
  dueDate?: string | null;
  dueOdometerKm?: number | null;
  expectedAmountKopecks?: number | null;
  remindDaysBefore?: number;
  remindKmBefore?: number;
}

export type SupplyLocation = "garage" | "trunk";
export type SupplyUnit = "pcs" | "ml";

export interface Supply {
  id: number;
  name: string;
  location: SupplyLocation;
  unit: SupplyUnit;
  quantity: number;
  purchaseDate: string;
  expenseId: number | null;
}

export interface SuppliesResponse {
  items: Supply[];
}

export interface CreateSupplyRequest extends Pick<Supply, "name" | "location" | "unit" | "quantity"> {
  purchaseDate?: string;
  amountKopecks?: number | null;
}

export interface SupplyUse {
  supplyId: number;
  quantity: number;
}

export type UsedSupply = SupplyUse & Pick<Supply, "name" | "location" | "unit">;

export interface WorkInput {
  /** Link an existing service payment. Omit amountKopecks, expenseCategory and tripId. */
  expenseId?: number;
  /** Optional trip assignment for a new payment (amountKopecks): active trip ID or 0 to opt out. */
  tripId?: number;
  doneDate?: string;
  odometerKm?: number | null;
  amountKopecks?: number | null;
  expenseCategory?: ExpenseCategory;
  comment?: string;
  supplies?: SupplyUse[];
}

export interface CompleteMaintenanceRequest extends WorkInput {
  nextDueDate?: string | null;
  nextDueOdometerKm?: number | null;
}

export interface PostponeMaintenanceRequest {
  dueDate?: string | null;
  postponeDays?: number;
  dueOdometerKm?: number | null;
  postponeKm?: number;
}

export type ServiceLogKind = "service" | "repair" | "document";

export interface ServiceLog {
  supplies?: UsedSupply[];
  id: number;
  kind: ServiceLogKind;
  title: string;
  doneDate: string;
  odometerKm: number | null;
  amountKopecks: number | null;
  comment: string;
  maintenanceItemId: number | null;
  issueId: number | null;
  expenseId: number | null;
  attachmentCount: number;
  createdBy?: RecordAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceLogListResponse {
  items: ServiceLog[];
}

export type ServiceZone = "engine" | "transmission" | "front" | "rear" | "brakes" | "wheels" | "body" | "electrical";
export type ZoneTarget = "log" | "expense" | "maintenance" | "issue" | "symptom";

export interface ZoneAssignment {
  target: ZoneTarget;
  id: number;
  zones: ServiceZone[];
}

export interface ServiceMapLog extends ServiceLog {
  sharedAttachmentId?: number;
  receipt?: { expenseId: number; amountKopecks: number; shared: boolean };
}

export interface ServiceMapResponse {
  unavailablePaymentIds?: number[];
  assignments: ZoneAssignment[];
  logs: ServiceMapLog[];
  expenses: Expense[];
}

export interface ServiceBookLinks {
  shareActive: boolean;
  transferActive: boolean;
  transferLegacy?: boolean;
}

export interface DossierShareRequest {
  hideAmounts?: boolean;
}

export interface ServiceBookLink {
  path: string;
}

export interface StoLinkState {
  active: boolean;
  expiresAt?: string;
}

export interface CreateStoLinkRequest {
  symptomIds: number[];
  repairIds: number[];
  retrofitIds: number[];
  partIds: string[];
  expiresInDays: number;
}

export interface StoLink {
  path: string;
  expiresAt: string;
}

export interface CalendarFeedFilters {
  includeMaintenance: boolean;
  includeInsurance: boolean;
  includeWarranties: boolean;
  includeTires: boolean;
  includeTax: boolean;
}

export interface CalendarFeedState {
  active: boolean;
  carId: number | null;
  filters: CalendarFeedFilters;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CalendarFeedRequest {
  carId?: number | null;
  filters?: Partial<CalendarFeedFilters>;
}

export interface CalendarFeedResponse extends CalendarFeedState {
  path: string;
}

/** Sent when fetching the public dossier HTML. */
export interface DossierProxyHeaders {
  "X-Dossier-Token": string;
}

export interface HistoryTransferRequest {
  token: string;
}

export interface HistorySelectionRequest {
  recipientId: number;
  workIds: number[];
  readingIds: number[];
}

export interface HistoryRecord {
  kind: "service" | "repair" | "odometer";
  date: string;
  odometerKm: number | null;
  source: ServiceBookResponse["works"][number]["evidence"] | OdometerReading["source"] | "home_assistant";
  archived: boolean;
}

export interface HistoryTransferPreview {
  name?: string;
  records?: HistoryRecord[];
  signIn?: boolean;
  expiresAt?: number;
}

export interface TransferOfferScope {
  includeServiceHistory: boolean;
  includeMaintenancePlan: boolean;
  includeParts: boolean;
  includeWarranties: boolean;
  includeAmounts: boolean;
  includeNotes: boolean;
}

export interface TransferOfferRequest {
  includeServiceHistory?: boolean;
  includeMaintenancePlan?: boolean;
  includeParts?: boolean;
  includeWarranties?: boolean;
  includeAmounts?: boolean;
  includeNotes?: boolean;
}

export interface TransferOffer extends TransferOfferScope {
  id: number;
  carId: number;
  status: "active" | "accepted" | "revoked" | "expired";
  buyerUserId?: number;
  acceptedCarId?: number;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

export interface TransferOfferCreated extends TransferOffer {
  token: string;
}

export interface TransferOfferListResponse {
  offers: TransferOffer[];
}

export interface TransferOfferPreview {
  car: {
    name: string;
    spec: string;
    odometerKm: number;
    maskedVin: string;
  };
  scope: TransferOfferScope;
  status: string;
  createdAt: string;
  expiresAt: string;
  transparencyIndex: TransparencyIndex;
  totalAmountKopecks?: number;
}

export interface TransferOfferAcceptResponse {
  car: CarOption;
}

export interface ServiceBookResponse {
  car: Pick<
    CarResponse,
    | "name"
    | "spec"
    | "plate"
    | "odometerKm"
    | "odometerUpdatedAt"
    | "bodyCode"
    | "coverCatalogId"
    | "coverSource"
    | "coverUrl"
    | "coverShareUrl"
  > & { vin: string };
  works: (
    Pick<ServiceLog, "id" | "title" | "doneDate" | "odometerKm" | "amountKopecks" | "comment" | "supplies"> & {
      kind: Exclude<ServiceLogKind, "document">;
      expenseId?: number;
      handoverEligible?: boolean;
      operation?: PriceBreakdown["operation"];
      archived: boolean;
      evidence: "qr" | "receipt" | "attachment" | "none";
      parts: Pick<InstalledPart, "name" | "sku" | "manufacturer">[];
      attachments: Pick<Attachment, "id" | "originalName">[];
    }
  )[];
  readings: (Pick<OdometerReading, "id" | "odometerKm" | "recordedDate" | "source" | "captureSource" | "observedAt"> & { archived: boolean })[];
}

export interface CreateServiceLogRequest extends WorkInput {
  kind?: ServiceLogKind;
  title: string;
  maintenanceItemId?: number | null;
  zones?: ServiceZone[];
}

export interface CreateServiceLogResponse {
  log: ServiceLog;
  expense: Expense | null;
  car: CarResponse;
}

export interface CompleteMaintenanceResponse {
  item: MaintenanceItem;
  log: ServiceLog;
  expense: Expense | null;
  car: CarResponse;
}

export type IssueSeverity = "low" | "medium" | "high";

export type IssueStatus = "open" | "resolved";

export interface CarIssue {
  id: number;
  title: string;
  description: string;
  severity: IssueSeverity;
  status: IssueStatus;
  reportedDate: string;
  reportedOdometerKm: number | null;
  maintenanceItemId: number | null;
  resolvedAt: string | null;
  resolvedLogId: number | null;
  createdBy?: RecordAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface IssueListResponse {
  items: CarIssue[];
}

export interface InspectionTemplateInput {
  name: string;
  items: string[];
}

export interface InspectionTemplate extends InspectionTemplateInput {
  id: number;
}

export interface CreateInspectionRequest extends InspectionTemplateInput {
  templateId: number;
  failedIndexes: number[];
}

export interface Inspection extends InspectionTemplateInput {
  id: number;
  date: string;
  odometerKm: number | null;
  failedIndexes: number[];
  createdIssueIds: number[];
}

export interface CarHistoryResponse {
  year: string;
  availableYears: string[];
  expenses: Expense[];
  serviceLogs: ServiceLog[];
  readings: OdometerReading[];
  issues: CarIssue[];
  inspections: Inspection[];
  changeovers: TireChangeover[];
}

export type SymptomDrivingCondition = "cold_start" | "bumps" | "under_load" | "braking" | "idle" | "highway";

export type SymptomMediaKind = "audio" | "video" | "photo";

export interface Symptom {
  id: number;
  date: string;
  odometerKm: number | null;
  note: string;
  ambientTempC?: number | null;
  drivingConditions?: SymptomDrivingCondition[];
  contentType?: string;
  fileUrl?: string;
}

export interface SymptomAttachment {
  id: number;
  symptomId: number;
  mediaKind: SymptomMediaKind;
  contentType: string;
  durationSec: number | null;
  sizeBytes: number;
  createdAt: string;
  fileUrl: string;
}

export interface CreateSymptomRequest {
  note: string;
  zones?: ServiceZone[];
  date?: string;
  odometerKm?: number | null;
  ambientTempC?: number | null;
  drivingConditions?: SymptomDrivingCondition[];
  file?: File;
}

export interface UpdateSymptomRequest {
  note?: string;
  date?: string;
  odometerKm?: number | null;
  ambientTempC?: number | null;
  drivingConditions?: SymptomDrivingCondition[] | null;
}

export interface CreateSymptomAttachmentRequest {
  file: File;
  durationSec?: number | null;
}

export interface MechanicBriefAttachment {
  id: number;
  mediaKind: SymptomMediaKind;
  contentType: string;
  durationSec: number | null;
  sizeBytes: number;
  createdAt: string;
  fileUrl: string;
}

export interface MechanicBriefSymptom {
  id: number;
  date: string;
  odometerKm: number | null;
  note: string;
  ambientTempC: number | null;
  drivingConditions: SymptomDrivingCondition[];
  attachments: MechanicBriefAttachment[];
}

export interface MechanicBrief {
  generatedAt: string;
  car: {
    name: string;
    spec: string;
    odometerKm: number;
    powertrain?: string;
    vin?: string;
  };
  symptoms: MechanicBriefSymptom[];
  totals: {
    symptomCount: number;
    attachmentCount: number;
    earliestDate?: string;
    latestDate?: string;
  };
  costs?: {
    totalKopecks: number;
    expenseCount: number;
  };
  privateNotes?: {
    date: string;
    text: string;
  }[];
}

export interface CreateIssueRequest {
  title: string;
  zones?: ServiceZone[];
  description?: string;
  severity?: IssueSeverity;
  reportedDate?: string;
  reportedOdometerKm?: number | null;
  maintenanceItemId?: number | null;
}

export interface UpdateIssueRequest {
  title?: string;
  description?: string;
  severity?: IssueSeverity;
  reportedDate?: string;
  reportedOdometerKm?: number | null;
  maintenanceItemId?: number | null;
}

export interface ResolveIssueRequest extends WorkInput {
  /** Defaults to the issue’s linked item. Editors must own both records. */
  maintenanceItemId?: number | null;
  intervalMonths?: number | null;
  intervalKm?: number | null;
}

export interface ResolveIssueResponse {
  issue: CarIssue;
  log: ServiceLog;
  expense: Expense | null;
  maintenanceItem: MaintenanceItem | null;
  car: CarResponse;
}

export type ReminderStage = "due_soon" | "overdue";

export interface ReminderDelivery {
  id: number;
  maintenanceItemId: number;
  maintenanceTitle: string;
  stage: ReminderStage;
  dedupKey: string;
  dueDate: string | null;
  dueOdometerKm: number | null;
  sentAt: string;
}

export interface RemindersStatusResponse {
  botConfigured: boolean;
  publicUrlConfigured: boolean;
  recentDeliveries: ReminderDelivery[];
}

export interface ReminderCheckResponse {
  checked: number;
  sent: number;
  skipped: number;
}

export interface ReceiptItem {
  name: string;
  amountKopecks: number;
  category?: ExpenseCategory;
  personal?: boolean;
  litersMl?: number;
}

/** Send with a car-scoped Idempotency-Key reserved for this batch across expense creation routes. */
export interface CreateReceiptExpensesRequest {
  /** A positive tripId may select an active or finished trip on the same car. */
  items: Omit<CreateExpenseRequest, "templateId" | "inboundDraftId">[];
}

export interface ReceiptDraft {
  amountKopecks: number | null;
  date: string | null;
  source?: "qr";
  ofdFiscalKey?: string;
  items?: ReceiptItem[];
  needsReview?: boolean;
  ocrText?: string;
}

export interface ReceiptAIRequest {
  consent: true;
  text: string;
}

export interface ReceiptAIResult extends ReceiptDraft {
  parser: "ai";
  aiMetricId: number;
  category: ExpenseCategory;
  litersMl?: number;
  odometerKm?: number;
  comment?: string;
  warnings: string[];
}

export interface QRReceiptDraft extends ReceiptDraft {
  amountKopecks: number;
  date: string;
  source: "qr";
  /** Existing expense recorded for this car with the same fiscal key. */
  duplicateExpenseId?: number;
}

// Attachments, search, comparison analytics, and CSV import/export

export interface Attachment {
  id: number;
  expenseId: number | null;
  serviceLogId: number | null;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  /** Image preview or PDF download. Append ?download=1 to download the original. */
  fileUrl: string;
  createdAt: string;
}

export interface UploadAttachmentRequest {
  file: File;
  target: { expenseId: number } | { serviceLogId: number };
  /** Upload-only Idempotency-Key header. Reuse for the same target, file name and bytes. */
  idempotencyKey?: string;
}

export interface AttachmentListResponse {
  items: Attachment[];
}

export type SearchScope = "all" | "expenses" | "service_logs";

export interface SearchResponse {
  query: string;
  expenses: Expense[];
  serviceLogs: ServiceLog[];
  totalExpenseKopecks: number | string;
}

export interface PeriodTotals {
  from: string;
  to: string;
  totalKopecks: number;
  entryCount: number;
  fuelCount: number;
  totalLiters: number;
}

export interface CategoryComparison {
  category: ExpenseCategory;
  currentKopecks: number;
  previousKopecks: number;
  deltaKopecks: number;
  deltaPercent: number | null;
  currentCount: number;
  previousCount: number;
}

export interface MonthlyExpensePoint {
  month: string;
  totalKopecks: number;
  entryCount: number;
}

export interface MonthlyAnalyticsResponse {
  months: MonthlyExpensePoint[];
}

export interface PeriodCoverage {
  fromDate?: string;
  toDate?: string;
  complete: boolean;
}

export interface MonthlyFuel {
  fillCount: number;
  missingVolumeCount: number;
  totalLiters: number;
  consumptionLitersPer100Km?: number;
  consumptionIntervals: number;
}

export interface MonthlyExpenseItem {
  expenseId: number;
  date: string;
  category: ExpenseCategory;
  amountKopecks: number;
  comment?: string;
}

export interface MonthlyReportHistoryEntry {
  month: string;
  totalKopecks: number;
  entryCount: number;
  sent: boolean;
}

export interface MonthlyPlanItem {
  date: string;
  end?: string;
  title: string;
  amountKopecks?: number;
  targetType?: string;
  targetId?: number;
  season?: "summer" | "winter";
  estimated?: boolean;
}

export interface MonthlyPlan {
  asOf: string;
  items: MonthlyPlanItem[];
  knownKopecks: number;
  unknownCount: number;
}

export interface MonthlyReportResponse {
  month: string;
  completedMonth: string;
  currency: string;
  carName: string;
  current: PeriodTotals;
  previous: PeriodTotals;
  categoryChanges: CategoryComparison[];
  distanceKm: number | null;
  distanceCoverage: PeriodCoverage;
  fuel: MonthlyFuel;
  largest: MonthlyExpenseItem[];
  forecast: ForecastResult & { asOf: string };
  plan: MonthlyPlan;
  norm?: MonthlySummaryResponse["monthlyNorm"];
  history: MonthlyReportHistoryEntry[];
}

export interface AnnualWrappedCategory {
  category: ExpenseCategory;
  totalKopecks?: number;
  count: number;
  sharePercent: number;
}

export interface AnnualWrappedRepair {
  sourceId?: number;
  title?: string;
  amountKopecks?: number;
}

export interface AnnualWrappedWin {
  category: ExpenseCategory;
  changePercent: number;
  savedKopecks?: number;
}

export interface AnnualWrappedComparison {
  previousYear: number;
  available: boolean;
  distanceKm?: number;
  previousDistanceKm?: number;
  entryCount: number;
  previousEntryCount: number;
  fuelCount: number;
  previousFuelCount: number;
  totalLiters: number;
  previousTotalLiters: number;
  serviceVisitCount: number;
  previousServiceVisitCount: number;
  totalKopecks?: number;
  previousTotalKopecks?: number;
  totalChangePercent?: number;
}

export interface AnnualWrappedReport {
  year: number;
  currency: string;
  shareable: boolean;
  includeAmounts: boolean;
  distanceKm?: number;
  entryCount: number;
  fuelCount: number;
  totalLiters: number;
  serviceVisitCount: number;
  topFuelBrand?: string;
  topFuelStation?: string;
  fuelBrandRedacted?: boolean;
  topExpenseCategory?: AnnualWrappedCategory;
  totalKopecks?: number;
  costPerKmKopecks?: number;
  categories?: AnnualWrappedCategory[];
  biggestRepair?: AnnualWrappedRepair;
  biggestWin?: AnnualWrappedWin;
  yearOverYear?: AnnualWrappedComparison;
}

export interface AnnualWrappedShareRequest {
  includeAmounts?: boolean;
}

export interface AnnualWrappedShareResponse {
  token: string;
  path: string;
  includeAmounts: boolean;
  card: AnnualWrappedReport;
}

export type RecommendationKind = "overdue" | "upcoming" | "stale_mileage" | "fill_rhythm" | "seasonal" | "warranty" | "insurance";
export type RecommendationSeverity = "urgent" | "warning" | "notice" | "info";
export type RecommendationAction = "done" | "snooze" | "dismiss";

export interface Recommendation {
  key: string;
  carId?: number;
  kind: RecommendationKind;
  severity: RecommendationSeverity;
  title: string;
  dueDate?: string;
  daysRemaining?: number;
  dueOdometerKm?: number;
  kmRemaining?: number;
  estimatedDate?: string;
  odometerKm?: number;
  odometerUpdatedAt?: string;
  daysSinceOdometer?: number;
  medianIntervalDays?: number;
  windowStart?: string;
  windowEnd?: string;
  season?: "summer" | "winter";
  endDate?: string;
  endKm?: number;
  policyKind?: "osago" | "kasko" | "other";
  company?: string;
  policyNumber?: string;
  amountKopecks?: number;
  targetType?: string;
  targetId?: number;
  targetKey?: string;
}

export interface RecommendationListResponse {
  asOf: string;
  carId?: number;
  carName?: string;
  currency?: string;
  items: Recommendation[];
}

export interface FuelCompletion extends Expense {
  category: "fuel";
  missing: "liters" | "odometer" | "both";
  reconciled: boolean;
  afterKm?: number;
  beforeKm?: number;
}

export interface FuelHistoryResponse {
  prices: { expenseId: number; date: string; pricePerLiterKopecks: number }[];
  consumption: { expenseId: number; date: string; startDate?: string; litersPer100Km: number | null }[];
  completion?: FuelCompletion;
  guidance?: "nextFull" | "missed" | "odometer" | "multiple";
}

export interface CompareAnalyticsResponse {
  current: PeriodTotals;
  previous: PeriodTotals;
  deltaKopecks: number;
  deltaPercent: number | null;
  categoryFilter: ExpenseCategory | null;
  byCategory: CategoryComparison[];
}

export interface CsvImportRowError {
  field?: string;
  row: number;
  message: string;
}

export interface CsvImportResponse {
  imported: number;
  skipped: number;
}

export interface CsvValues {
  date: string;
  category: ExpenseCategory;
  amountKopecks: number;
  litersMl?: number;
  odometerKm?: number;
  comment: string;
  isFullTank: boolean;
  missedPrevious: boolean;
  datePrecision?: DatePrecision;
  tankStatus?: TankStatus;
  subcategory?: string;
  externalTransactionId?: string;
  refundOfExpenseId?: number;
  refundReason?: string;
}

export interface CsvPreviewRow {
  row: number;
  status: "ready" | "invalid" | "duplicate" | "possible";
  values?: CsvValues;
  error?: CsvImportRowError;
  matchRow?: number;
  match?: CsvValues;
  journalDifferences?: ("exchange" | "lineItems" | "metadata")[];
  reconciled?: boolean;
}

export interface CsvPreviewResponse {
  carId: number;
  token: string;
  columns: { header: string; label: string }[];
  headerErrors: string[];
  needsUnits: boolean;
  total: number;
  from: string;
  to: string;
  ready: number;
  totalKopecks: number;
  duplicates: number;
  possible: number;
  invalid: number;
  reconciledMonths: string[];
  rows: CsvPreviewRow[];
}

export type CsvImportMode = "csv" | "journal-transfer";

export interface CsvConfirmation {
  token: string;
  decisions: Record<number, "include" | "skip">;
  unitsConfirmed: boolean;
  removeReconciliation: boolean;
}

export interface CsvImportReport extends CsvImportResponse {
  invalid: number;
  totalKopecks: number;
  lastMonth: string;
  replayed: boolean;
}

// Recurring expense templates

export type TemplateRecurrenceKind = "" | "monthly" | "quarterly" | "yearly";

export interface ExpenseTemplateScheduleInput {
  recurrenceKind?: TemplateRecurrenceKind;
  recurrenceDay?: number | null;
  recurrenceMonth?: number | null;
}

export interface ExpenseTemplate extends ExpenseTemplateScheduleInput {
  nextDueDate?: string | null;
  lastConfirmedDate?: string | null;
  lastRemindedDate?: string | null;
  canManage?: boolean;
  id: number;
  name: string;
  category: ExpenseCategory;
  amountKopecks: number | null;
  liters: number | null;
  comment: string;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseTemplateListResponse {
  items: ExpenseTemplate[];
  serverDay?: string;
  serverDayRemainingMs?: number;
}

export interface CreateExpenseTemplateRequest extends ExpenseTemplateScheduleInput {
  name: string;
  category: ExpenseCategory;
  amountKopecks?: number | null;
  liters?: number | null;
  comment?: string;
}

export interface UpdateExpenseTemplateRequest extends ExpenseTemplateScheduleInput {
  postpone?: { dueDate: string; until: string };
  name?: string;
  category?: ExpenseCategory;
  amountKopecks?: number | null;
  liters?: number | null;
  comment?: string;
}

export interface RecurringTemplateActionRequest {
  dueDate?: string;
  existingExpenseId?: number;
}

export interface SkipRecurringTemplateRequest {
  dueDate: string;
}

export interface ConfirmRecurringTemplateResponse {
  expenseId: number;
}

// MCP access tokens

export type McpScope = "write" | "read" | "passport" | "manage" | "edit_expenses" | "edit_car" | "manage_cars" | "import_expenses" | "attachments" | "edit_records" | "manage_records" | "edit_passport";

export interface McpToken {
  oauthClientId?: string;
  id: number;
  name: string;
  scopes: McpScope[];
  lastUsedAt?: string;
  createdAt: string;
  expiresAt: string;
}

export interface McpTokenListResponse {
  items: McpToken[];
}

export interface CreateMcpTokenRequest {
  name: string;
  scopes?: McpScope[];
}

export interface CreateMcpTokenResponse {
  token: string;
  item: McpToken;
}

export type AutomationTokenScope = "fuel" | "odometer" | "watch" | "notice" | "widget" | "telemetry";

export type AutomationFuelTank = "full" | "partial";

export interface AutomationToken {
  id: number;
  name: string;
  scope: AutomationTokenScope;
  createdAt: string;
  expiresAt: string;
}

export interface AutomationTokenListResponse {
  items: AutomationToken[];
}

export interface CreateAutomationTokenRequest {
  name: string;
  scope: AutomationTokenScope;
}

export interface CreateAutomationTokenResponse {
  item: AutomationToken;
  token: string;
}

export type AutomationFuelHookRequest = (
  | { amountRub: string; ledgerCurrency?: never; amountMinor?: never }
  | { amountRub?: never; ledgerCurrency: string; amountMinor: string }
) & {
  liters: string;
  odometerKm: string;
  tank: AutomationFuelTank;
  /** Defaults to the server date on creation and reuses the saved date on retry. */
  date?: string;
};

export interface AutomationOdometerHookRequest {
  odometerKm: string;
  /** RFC 3339 observation time for the Home Assistant mileage pilot. */
  observedAt?: string;
  /** Defaults to the server date on creation and reuses the saved date on retry. */
  date?: string;
}

export interface AutomationHookResponse {
  id: number;
  created: boolean;
  message: string;
}

export interface OBDTripSample {
  timestamp: string;
  rpm?: number;
  speedKmh?: number;
  engineLoadPercent?: number;
  throttlePercent?: number;
  coolantTempC?: number;
  fuelLevelPercent?: number;
  moduleVoltage?: number;
  intakeAirTempC?: number;
  mapKPa?: number;
  mafGramsPerSec?: number;
  acceleratorPedalPercent?: number;
  oilTempC?: number;
  barometricPressureKPa?: number;
  latitude?: number;
  longitude?: number;
  odometerKm?: number;
  rawHex: Record<string, string>;
}

export interface OBDTripDTCSnapshot {
  timestamp: string;
  milOn: boolean;
  dtcCount: number;
  codes: string[];
  rawHex: string;
  capturedBeforeTripStart?: boolean;
}

export interface StoredOBDTrip {
  id: number;
  carId: number;
  externalId: string;
  startedAt: string;
  endedAt?: string;
  vin?: string;
  adapterName: string;
  isAutoDetected: boolean;
  durationSeconds: number;
  sampleCount: number;
  dtcCount: number;
  maxRpm?: number;
  maxSpeedKmh?: number;
  maxCoolantC?: number;
  minCoolantC?: number;
  avgVoltage?: number;
  odometerKm?: number;
  telemetryEventId?: number;
  createdAt: string;
  createdBy?: RecordAuthor;
}

export interface StoredOBDTripDetail extends StoredOBDTrip {
  samples: OBDTripSample[];
  dtcSnapshots: OBDTripDTCSnapshot[];
}

export interface OBDTripIngestRequest {
  id: string;
  startedAt: string;
  endedAt?: string | null;
  vin?: string | null;
  adapterName: string;
  isAutoDetected: boolean;
  durationSeconds: number;
  odometerKm?: number | null;
  samples: OBDTripSample[];
  dtcSnapshots: OBDTripDTCSnapshot[];
}

export interface AutomationBankNoticeHookRequest {
  /** Raw bank SMS or push notification text. Card/account details are never stored. */
  text: string;
  /** Optional non-future YYYY-MM-DD date used when the notification has no date. */
  date?: string;
}

export interface AutomationBankNoticeHookResponse {
  created: boolean;
  draft?: InboundEmailDraft;
  ignored?: string;
  message: string;
}

export type AutomationWidgetNextDueKind = "maintenance" | "payment";

export interface AutomationWidgetNextDue {
  kind: AutomationWidgetNextDueKind;
  title: string;
  date?: string;
  odometerKm?: number;
  amountKopecks?: number;
}

export interface AutomationWidgetSummaryResponse {
  carName: string;
  odometerKm: number;
  month: string;
  monthSpendKopecks: number;
  currency: string;
  nextDue: AutomationWidgetNextDue | null;
}

export type InboundEmailDraftStatus = "pending" | "saved" | "dismissed";

export interface InboundDraftMatch {
  expenseId: number;
  date: string;
  category: ExpenseCategory;
  description: string;
  merchantMatch: boolean;
  ambiguous: boolean;
}

export interface InboundEmailDraft {
  id: number;
  carId: number;
  date: string;
  amountKopecks: number;
  category: ExpenseCategory;
  merchant: string;
  liters: number | null;
  comment: string;
  sourceLabel: string;
  source?: "email" | "bank_notice";
  candidateMatches?: InboundDraftMatch[];
  status: InboundEmailDraftStatus;
  expenseId?: number | null;
  createdAt: string;
}

export interface InboundDraftConfirmOptions {
  category?: ExpenseCategory;
  odometerKm?: number;
  linkExpenseId?: number;
}

interface InboundDraftConfirmation {
  confirmationId: string;
  undoExpiresAt?: string;
}

export interface InboundDraftConfirmResponse extends Expense, InboundDraftConfirmation {
  created: boolean;
}

export interface InboundDraftUndoRequest {
  confirmationId: string;
}

export interface InboundDraftBatchItem extends InboundDraftConfirmOptions {
  draftId: number;
}

export interface InboundDraftBatchResponse {
  results: ({ draftId: number } & (
    | ({ status: "created" | "linked"; expense: Expense } & InboundDraftConfirmation)
    | { status: "error"; error: { code: string; message: string; field?: string } }
  ))[];
}

export interface InboundEmailStatusResponse {
  available: boolean;
  address: string;
  lastReceivedAt: string | null;
  pendingDrafts: InboundEmailDraft[];
}

export interface InboundEmailAddressResponse {
  address: string;
  createdAt: string;
}

export interface InboundEmailWebhookPayload {
  to: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  messageId?: string;
}

export interface InboundEmailIngestResponse {
  created: boolean;
  draft?: InboundEmailDraft;
  ignored?: string;
}

export type WatchEntryKind = "expense" | "fuel" | "odometer" | "symptom";

export type WatchEntryFieldKey = "category" | "amountRub" | "liters" | "odometerKm" | "tank" | "text";

export interface WatchParseRequest {
  text: string;
}

export interface WatchDraftResponse {
  carName: string;
  kind: WatchEntryKind;
  date: string;
  idempotencyKey: string;
  fields: {
    key: WatchEntryFieldKey;
    label: string;
    prompt: string;
    value: string;
    choices?: string[];
  }[];
}

export interface WatchPrepareRequest {
  kind: WatchEntryKind;
  date: string;
  fields: Partial<Record<WatchEntryFieldKey, string>>;
}

export interface WatchPendingResponse {
  pending?: {
    idempotencyKey: string;
    summary: string;
    saved: boolean;
  } | null;
}

export type WarrantyTarget = { expenseId: number } | { serviceLogId: number };

export type WarrantyInput = WarrantyTarget & {
  title: string;
  startDate: string;
  months: number;
  startKm: number | null;
  distanceKm: number | null;
};

export type Warranty = WarrantyInput & {
  attachmentCount: number;
  id: string;
  endDate: string;
  endKm: number | null;
  estimatedDate: string | null;
  expired: boolean;
  dueSoon: boolean;
};

export interface WarrantyListResponse {
  items: Warranty[];
}

export type BankSource = "tbank" | "alfa" | "sber" | "vtb" | "ozon" | "yandex_pay" | "raiffeisen" | "notice";

export interface BankItem {
  fingerprint: string;
  bank: BankSource;
  date: string;
  time?: string;
  amountKopecks: number;
  merchant: string;
  category: ExpenseCategory;
  remember?: boolean;
  linkExpenseId?: number;
  odometerKm?: number;
}

export interface BankEntry {
  receipt?: boolean;
  expenseId: number;
  date: string;
  amountKopecks: number;
  comment: string;
  category: ExpenseCategory;
  fingerprint?: string;
  time?: string;
  merchant?: string;
  bank?: BankSource;
}

export interface BankBatch {
  id: number;
  createdAt: string;
  imported: number;
  linked: number;
  reconciledMonth?: string;
}

export interface BankReconciliation {
  month: string;
  revision: number;
  existingFingerprint?: string;
}

export interface BankHistory {
  entries: BankEntry[];
  monthRevisions?: Record<string, number>;
  last: BankBatch | null;
  rules: Record<string, ExpenseCategory>;
}

export interface BankResult {
  batch: BankBatch;
  skipped: number;
}

export interface PilotPartner {
  id: string;
  name: string;
  kind: "service" | "shop" | "care";
  address: string;
  location?: { latitude: number; longitude: number };
}

export interface PilotNeed {
  name: string;
  unit: SupplyUnit;
  quantity: number;
  supplyId?: number;
  fromStock?: number;
}

export interface PilotDraft {
  kind: "maintenance" | "issue" | "wash" | "detailing";
  sourceId?: number;
  expectedTitle?: string;
  expectedVehicle?: string;
  scope?: string;
  class: string;
  note: string;
  needs: PilotNeed[];
  partners: string[];
  passId?: number;
}

export interface PilotPart {
  index: number;
  sku: string;
  original: boolean;
  compatible: boolean;
  priceKopecks: number;
}

export interface PilotOffer {
  id: number;
  partner: PilotPartner;
  slot: string;
  laborKopecks?: number;
  turnkeyKopecks?: number;
  turnkeyLaborKopecks?: number;
  deliveryKopecks?: number;
  unavailable?: "busy" | "expired";
  parts?: PilotPart[];
  discount?: number;
  visits?: number;
  details?: string;
}

export interface PilotPurchase extends PilotPart {
  offerId: number;
}

export interface PilotOption {
  offerId: number;
  mode: "turnkey" | "basket" | "original" | "pass";
  totalKopecks: number;
  purchases?: PilotPurchase[];
}

export interface PilotReport {
  date: string;
  amountKopecks: number;
  details: string;
  warrantyMonths: number;
}

export interface PilotRevision {
  id: number;
  amountKopecks: number;
  details: string;
}

export interface PilotPayment {
  expenseId?: number;
  amountKopecks: number;
  expectedMatches?: number;
}

export interface PilotRequest extends PilotDraft {
  id: number;
  title: string;
  vehicle: string;
  state: "open" | "booked" | "reported" | "confirmed" | "cancelled";
  offers: PilotOffer[];
  options: PilotOption[];
  declined?: string[];
  stockUnavailable?: boolean;
  booking?: PilotOption;
  revision?: PilotRevision;
  agreement?: PilotRevision;
  report?: PilotReport;
  payments?: PilotPayment[];
  logId?: number;
}

export interface PilotConfirm {
  odometerKm?: number;
  supplies: SupplyUse[];
  report: PilotReport;
  payments?: PilotPayment[];
  acceptChanges?: boolean;
}

export interface PilotBoard {
  partners: PilotPartner[];
  requests: PilotRequest[];
  washDay?: string;
}

export type FuelCheckoutStatus = "pending" | "authorized" | "dispensing" | "completed" | "partial" | "cancelled" | "failed";

export interface FuelCheckoutInitRequest {
  provider?: string;
  stationName: string;
  fuelGrade: string;
  authorizedMinor: number;
  volumeMl: number;
}

export interface FuelCheckoutReconcileRequest {
  status?: "pending" | "authorized" | "dispensing" | "completed" | "partial" | "cancelled" | "failed";
  settledMinor?: number;
  volumeMl?: number;
  ofdFiscalKey?: string;
}

export interface FuelCheckoutOrder {
  id: number;
  carId: number;
  provider: string;
  externalOrderId: string;
  status: FuelCheckoutStatus;
  authorizedMinor: number;
  settledMinor: number;
  volumeMl: number;
  fuelGrade: string;
  stationName: string;
  ofdFiscalKey?: string;
  linkedExpenseId?: number;
  createdAt: string;
  updatedAt: string;
}

export interface FuelCheckoutOrderListResponse {
  items: FuelCheckoutOrder[];
}

export type WebhookEvent =
  | "expense.created" | "expense.updated" | "expense.deleted"
  | "service.completed" | "odometer.updated"
  | "fuel_checkout.completed" | "fuel_checkout.partial" | "fuel_checkout.cancelled" | "fuel_checkout.failed";

export interface WebhookInput {
  carId?: number;
  url: string;
  events: WebhookEvent[];
  enabled?: boolean;
}

export interface WebhookPatch {
  url?: string;
  events?: WebhookEvent[];
  enabled?: boolean;
}

export interface Webhook {
  id: number;
  carId?: number;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookCreateResponse {
  webhook: Webhook;
  secret: string;
}

export interface WebhookListResponse {
  items: Webhook[];
}

export interface WebhookDelivery {
  id: number;
  webhookId: number;
  eventType: WebhookEvent;
  payload: unknown;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt?: string;
  lastStatusCode?: number;
  lastError?: string;
  createdAt: string;
  deliveredAt?: string;
}

export interface WebhookDeliveryListResponse {
  items: WebhookDelivery[];
}

export interface RetrofitItem {
  kind: "part" | "work";
  title: string;
  sku: string;
  plannedKopecks: number | null;
  done: boolean;
}

export interface RetrofitProjectInput {
  title: string;
  status: "planned" | "in_progress" | "completed";
  budgetKopecks: number | null;
  notes: string;
  items: RetrofitItem[];
  expenseIds: number[];
}

export interface RetrofitProject extends Omit<RetrofitProjectInput, "expenseIds"> {
  id: number;
  version: number;
  createdBy?: RecordAuthor;
  expenses: Expense[];
}

export interface PartPosition {
  zone: ServiceZone;
  name: string;
  side?: "left" | "right";
  axle?: "front" | "rear";
}

export interface WorkshopInput {
  name: string;
  masterName?: string;
  phone?: string;
  address?: string;
  notes?: string;
  rating?: number | null;
}

export interface WorkshopSummary extends Required<WorkshopInput> {
  id: number;
  visitCount: number;
  totalSpentKopecks: number;
  avgCheckKopecks: number | null;
  lastVisitDate: string | null;
  recurrenceCount: number;
  createdBy?: RecordAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface WorkshopsResponse {
  items: WorkshopSummary[];
}

export type PartTier = "" | "oem" | "brand" | "analog";

export interface PartCandidateInput extends PartPosition {
  manufacturer?: string;
  sku: string;
  purchaseUrl?: string;
  amountKopecks?: number | null;
  tier?: PartTier;
}

export interface PartCandidate extends PartCandidateInput {
  purchaseUrl: string;
  id: string;
  savedAt: string;
}

export interface PartInput extends Omit<PartCandidateInput, "tier"> {
  purchaseUrl: string;
  serviceLogId: number;
  amountKopecks: number | null;
}

export interface InstalledPart extends PartInput {
  id: string;
  expenseId: number | null;
  doneDate: string;
  odometerKm: number | null;
}

export interface AssistantStatus {
  available: boolean;
  provider?: string;
  visionAvailable?: boolean;
  estimateAuditAvailable?: boolean;
  receiptAIAvailable?: boolean;
  symptomDraftAvailable?: boolean;
  ownerDraftsAvailable?: boolean;
}

export type AssistantScenarioId = "trip_prep" | "fuel_spike_analysis" | "two_year_forecast" | "resale_readiness";

export interface AssistantScenarioDefinition {
  id: AssistantScenarioId;
  title: string;
  description: string;
}

export interface AssistantScenariosResponse {
  scenarios: AssistantScenarioDefinition[];
  aiAvailable: boolean;
  provider?: string;
}

export interface AssistantScenarioRunRequest {
  consent?: boolean;
}

export interface AssistantScenarioSource {
  sourceType: string;
  sourceId: number;
  label: string;
}

export interface AssistantScenarioInsight {
  text: string;
  source: AssistantScenarioSource;
}

export interface AssistantScenarioResult {
  scenarioId: AssistantScenarioId;
  title: string;
  summary: string;
  insights: AssistantScenarioInsight[];
  sources: AssistantScenarioSource[];
  provider: "local" | "ai";
}

export interface Wave2AIConsent {
  consent: true;
}

export interface SymptomDraftRequest extends Wave2AIConsent {
  text: string;
}

export interface SymptomDraftResult {
  note: string;
  zones: ServiceZone[];
  clarifyingQuestions: string[];
}

export interface WorkshopBriefResult {
  summary: string;
  checklist: string[];
  questionsForMaster: string[];
}

export interface BankCategorizeRequest extends Wave2AIConsent {
  items: { index: number; merchant: string; amountKopecks: number }[];
}

export interface BankCategorizeResult {
  items: { index: number; isAuto: boolean; category: ExpenseCategory; confidence: number }[];
}

export interface SaleListingResult {
  title: string;
  body: string;
  highlights: string[];
}

export type RepairSellVerdict = "keep" | "borderline" | "consider_sell";

export interface RepairVsSellAIRequest extends Wave2AIConsent {
  marketValueKopecks: number;
  annualCostKopecks: number;
  plannedRepairKopecks: number;
  forecast12mKopecks: number;
  repairRatioPercent: number;
  recommendationHint: RepairSellVerdict;
}

export interface RepairVsSellResult {
  verdict: RepairSellVerdict;
  summary: string;
  prosRepair: string[];
  prosSell: string[];
  watchouts: string[];
}

export interface PartsCompareAIRequest extends Wave2AIConsent, PartPosition {}

export interface PartsCompareResult {
  summary: string;
  bestValueLabel: string;
  tradeoffs: { label: string; pros: string; cons: string }[];
  checkBeforeOrder: string[];
}

export interface EstimateAuditRequest {
  consent: true;
  estimateText: string;
}

export interface EstimateAuditFlag {
  item: string;
  reason: string;
  severity: "high" | "medium" | "low";
}

export interface EstimateMarkupFlag {
  code: string;
  severity: string;
  line: number;
  message: string;
  question: string;
}

export interface EstimateDuplicateWorkFlag {
  code: string;
  severity: "high" | "medium" | "low";
  line: number;
  item: string;
  message: string;
  question: string;
  previousDate: string;
  previousOdometerKm?: number;
  daysAgo: number;
  kmSince?: number;
}

export interface EstimateAuditResult {
  summary: string;
  duplicates: EstimateAuditFlag[];
  priceAndScopeFlags: EstimateAuditFlag[];
  questionsForMaster: string[];
  markupFlags?: EstimateMarkupFlag[];
  duplicateWork?: EstimateDuplicateWorkFlag[];
}

export type HandoffStatus = "requested" | "estimated" | "approved" | "invoiced" | "confirmed" | "revoked";
export type HandoffConsentField = "symptoms" | "selected_tasks" | "vehicle_model_hint" | "vin" | "plate";
export type HandoffLineKind = "labor" | "parts";
export type HandoffLineDecision = "approved" | "deferred" | "rejected";

export interface HandoffConsentScope {
  scope: HandoffConsentField[];
  modelHint?: string;
  vin?: string;
  plate?: string;
  symptoms?: string[];
  selectedTasks?: string[];
}

export interface HandoffLine {
  lineId: string;
  kind: HandoffLineKind;
  title: string;
  amountKopecks: number;
}

export interface WorkshopHandoff {
  id: number;
  carId: number;
  workshopName: string;
  consentScope: HandoffConsentScope;
  status: HandoffStatus;
  estimateLines: HandoffLine[];
  approvedLines: HandoffLine[];
  invoiceLines: HandoffLine[];
  invoiceRef: string;
  serviceLogId: number | null;
  expenseId: number | null;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
  estimateTotalKopecks: number;
  approvedTotalKopecks: number;
  invoiceTotalKopecks: number;
  invoiceVarianceKopecks: number;
  estimateDigest?: string;
  invoiceLinesDigest?: string;
  invoiceDigest?: string;
  unapprovedLineIds?: string[];
}

export interface CreateHandoffInput {
  workshopName: string;
  consentScope: HandoffConsentField[];
  vehicleModelHint?: string;
  vin?: string;
  plate?: string;
  symptoms?: string[];
  selectedTasks?: string[];
  privateNotes?: string;
  historicalPriceKopecks?: number;
}

export interface HandoffDecisionInput {
  decisions?: Record<string, HandoffLineDecision>;
  approvedLineIds?: string[];
  deferredLineIds?: string[];
  rejectedLineIds?: string[];
  expectedDigest: string;
}

export interface HandoffConfirmInput {
  acceptUnapprovedLineIds?: string[];
  expectedInvoiceDigest: string;
}

export interface HandoffConfirmResult {
  handoff: WorkshopHandoff;
  serviceLog: ServiceLog | null;
  expense: Expense | null;
  replayed: boolean;
}

export interface AssistantTurn {
  question: string;
  answer: string;
}

export interface AssistantActionDraft {
  kind: "reminder" | "symptom" | "part_plan";
  label: string;
  title: string;
  note?: string;
  zone?: ServiceZone;
}

export interface AssistantRequest {
  consent: true;
  question: string;
  facts: string;
  history?: AssistantTurn[];
}

export interface AssistantResponse {
  answer: string;
  actions?: AssistantActionDraft[];
}

export interface VoiceStatusResponse {
  audioAvailable: boolean;
  aiParserAvailable: boolean;
  aiProvider?: string;
  externalHost?: string;
  consentKey?: string;
}

export interface VoiceParseTextRequest {
  text: string;
  useAi?: boolean;
}

export interface VoiceParsedExpenseDraft {
  category: ExpenseCategory;
  amountKopecks: number;
  litersMl?: number;
  odometerKm?: number;
  fullTank?: boolean;
  date: string;
  comment: string;
  warnings?: string[];
}

export interface VoiceParseResponse {
  transcript: string;
  parser: "local" | "ai";
  items: VoiceParsedExpenseDraft[];
  warnings: string[];
}

export interface BmwClubConsent {
  consent: true;
  variant: string;
  city: string;
}

export interface BmwClubMileageConsent {
  consent: true;
  variant: string;
}

/** owners is a lower bound, rounded down to a multiple of five. */
export interface BmwClubMean {
  owners: number;
  value: number;
}

export interface PriceBreakdown {
  /** Confirmed catalogue key from operations.json.
   * Each disc operation covers one axle pair without pads. Engine oil, ATF,
   * manual gearbox oil and differential oil are separate keys. */
  operation: string;
  laborKopecks: number;
  materialsKopecks: number;
  /** Explicit owner opt-in for this price only. Defaults to false. */
  share: boolean;
}

/** P25, P50 and P75 in kopecks, rounded to the nearest 100 roubles. */
export interface ClubRange {
  lowKopecks: number;
  medianKopecks: number;
  highKopecks: number;
}

export interface ClubPrice {
  operation: PriceBreakdown["operation"];
  /** Empty for the variant-wide sample, otherwise the eligible enrolled city. */
  city: string;
  /** At least ten distinct owners, rounded down to a multiple of five. */
  owners: number;
  withMaterials: boolean;
  labor: ClubRange;
  materials: ClubRange;
  /** Distribution of line totals, computed independently of both components. */
  total: ClubRange;
}

export interface BmwClubReport {
  variant: string;
  city: string;
  cities: string[];
  from: string;
  to: string;
  monthlyKopecks?: BmwClubMean;
  annualKopecks?: BmwClubMean;
  serviceKopecks?: BmwClubMean;
  cityServiceKopecks?: BmwClubMean;
  prices?: ClubPrice[];
  fuelTenths?: BmwClubMean;
  repairs?: { zone: ServiceZone; owners: number }[];
  issues?: { zone: ServiceZone; owners: number }[];
  shareIssueMileage?: boolean;
  issueForecast?: {
    startsInKm?: number;
    fromKm: number;
    toKm: number;
    zones?: { zone: ServiceZone; owners: number }[];
  }[];
  parts?: {
    category: string;
    installationKm?: BmwClubMean;
    brands?: { name: string; owners: number }[];
  }[];
}

export type RecognizeOrderFileRequest =
  | { expenseId: number; attachmentId: number; useAi?: boolean }
  | { text: string; useAi: true };

export interface EstimateAIItem {
  kind: "work" | "part";
  name: string;
  sku: string;
  quantity?: number;
  amountKopecks: number;
  operationCode: string;
  zone: ServiceZone | "";
}

export interface OdometerVisionResult {
  /** Displayed reading in the unit identified on the dashboard. */
  odometerKm: number;
  unit: "km" | "mi";
  confidence: "high" | "medium" | "low";
  warning?: string;
}

export interface EstimateDraft {
  scannedPages?: number;
  text: string;
  parser?: "local" | "ai";
  aiItems?: EstimateAIItem[];
  aiTotalKopecks?: number;
  aiOdometerKm?: number;
  aiDate?: string;
  aiWarnings?: string[];
  aiMetricId?: number;
}

export type EstimateSource = "entered" | "document" | "ai";

export interface SaveEstimateRequest {
  text: string;
  source?: EstimateSource;
  aiMetricId?: number;
  maintenanceItemId?: number;
  issueId?: number;
}

export interface AgreedEstimate {
  text: string;
  source?: EstimateSource;
  id: number;
  maintenanceItemId: number | null;
  issueId: number | null;
  expenseId: number | null;
  createdBy?: RecordAuthor;
  createdAt: string;
}

export interface WorkOrderLine {
  serviceLogId?: number;
  title: string;
  priceBreakdown?: PriceBreakdown;
  amountKopecks?: number | null;
  zones?: ServiceZone[];
  maintenanceItemId?: number;
  issueId?: number;
  parts?: Omit<PartInput, "serviceLogId">[];
  supplies?: SupplyUse[];
}

export interface VisitDecision {
  line: number;
  title: string;
  status: "approved" | "deferred";
}

export interface VisitRevision {
  text: string;
  decisions: VisitDecision[];
}

export interface VisitPlan {
  symptoms: string;
  questions: string;
  revisions: VisitRevision[];
  followUpIds?: number[];
}

export interface CommitWorkOrderRequest {
  aiMetricId?: number;
  expenseId: number;
  paidDate: string;
  paidKopecks: number;
  estimateId?: number;
  text?: string;
  odometerKm?: number | null;
  works: WorkOrderLine[];
  warranty?: { title: string; months: number; distanceKm?: number | null };
  newPayment?: { currency: string; comment: string; expectedMatches?: number };
  visit?: VisitPlan;
}

export interface WorkOrderResult {
  expenseId: number;
  logIds: number[];
  priceBreakdowns?: Record<string, PriceBreakdown>;
}

export interface WorkOrderRecord extends WorkOrderResult {
  estimateId: number | null;
  text: string;
  createdAt: string;
  visit?: VisitPlan;
}

export type ClientErrorSource = "web" | "miniapp";
export type ClientErrorKind = "error" | "unhandledrejection" | "render" | "api_5xx";

export interface ClientErrorRequest {
  source: ClientErrorSource;
  kind: ClientErrorKind;
}

export type ErrorIssueStatus = "open" | "resolved" | "ignored";

export interface ErrorIssue {
  id: number;
  fingerprint: string;
  source: string;
  level: string;
  title: string;
  sampleMessage: string;
  sampleStack?: string;
  sampleRoute?: string;
  sampleMeta?: string;
  status: ErrorIssueStatus;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastAlertedAt?: string | null;
}

export interface ErrorIssueListResponse {
  items: ErrorIssue[];
}

export interface UpdateErrorIssueRequest {
  status: ErrorIssueStatus;
}

export interface OperatorMetrics {
  reminderQueue?: {
    due: number;
    oldestLagSeconds: number;
    pending: number;
    sending: number;
    stuck: number;
    uncertain: number;
  };
  sqliteWalBytes?: number;
  ocrBusy: number;
  ocrCapacity: number;
}

export interface ReadinessResponse {
  status: "ok" | "unavailable";
}

export interface HostSnapshot {
  checkedAt: number;
  backupAt?: number;
  backupOK: boolean;
  supportOK: boolean;
  monitorOK?: boolean;
  activeAlerts: number;
  pendingAlerts: number;
  diskPercent: number;
  memoryPercent?: number;
  loadPerCore?: number;
  history: { at: number; requests: number; errors: number }[];
}

export interface AdminOpsResponse extends DeepHealthResponse {
  host?: HostSnapshot;
}

export interface DeepHealthResponse {
  goldenSignals?: {
    uptimeSeconds: number;
    totalRequests: number;
    errors5xxTotal: number;
    panicsTotal: number;
    window5mRequests: number;
    window5mErrors5xx: number;
    latencyP50Ms: number;
    latencyP95Ms: number;
    latencyP99Ms: number;
    inFlightRequests: number;
    heapAllocBytes: number;
  };
  operator: OperatorMetrics;
  status: "ok" | "degraded";
  checkedAt: string;
  sqlite: { status: string; latencyMs: number; journalMode?: string; error?: string };
  reminders: {
    enabled: boolean;
    running: boolean;
    inQuietHours: boolean;
    intervalSeconds?: number;
    lastBeatAt?: string;
    lastCheckAt?: string;
    lastSuccessAt?: string;
    lastError?: string;
    consecutiveErrors: number;
    stale: boolean;
  };
  telegramPoller: {
    enabled: boolean;
    running: boolean;
    lastPollAt?: string;
    lastUpdateAt?: string;
    updatesTotal: number;
    lastError?: string;
    consecutiveErrors: number;
    stale: boolean;
  };
  workers: {
    name: string;
    instanceId?: string;
    version?: string;
    enabled: boolean;
    running: boolean;
    status: string;
    lastBeatAt?: string;
    beatAgeSeconds?: number;
    maxStaleSeconds: number;
    lastError?: string;
    consecutiveErrors: number;
    restarts: number;
  }[];
  openErrorIssues: number;
  goroutines: number;
}

export type GarageRoleFilter = "all" | AccessRole;
export type GarageCohortMode = "all" | "equal_days" | "equal_km" | "month";

export interface GarageCoverageEnvelope {
  totalAccessibleCars: number;
  activeCars: number;
  archivedCars: number;
  excludedArchivedCars: number;
  cashIncludedCars: number;
  accrualIncludedCars: number;
  sinkingFundIncludedCars: number;
  sinkingFundCompleteCars: number;
  marketIncludedCars: number;
  missingOdometerCars: number;
}

export interface GaragePortfolioAccrual {
  fuelWashKopecks: number;
  otherKopecks: number;
  serviceKopecks: number;
  insuranceKopecks: number;
  tiresKopecks: number;
  marketKopecks: number | null;
  totalKopecks: number;
  totalWithMarketKopecks: number;
}

export interface GaragePortfolioSinkingFund {
  asOf: string;
  until: string;
  maintenance3mKopecks: number;
  insurance3mKopecks: number;
  total3mKopecks: number;
  monthlyReserveKopecks: number;
  unknownCount: number;
  incompleteCarIds: number[];
}

export interface GaragePortfolioCarRollup {
  carId: number;
  carName: string;
  accessRole: AccessRole;
  cashKopecks: number;
  accrualKopecks: number | null;
  marketKopecks: number | null;
  sinkingFund3mKopecks: number;
  sinkingFundMonthlyKopecks: number;
}

export interface GaragePortfolioRollup {
  month: string;
  cashTotalKopecks: number | null;
  accrual: GaragePortfolioAccrual | null;
  sinkingFund: GaragePortfolioSinkingFund | null;
  coverage: GarageCoverageEnvelope;
  cars: GaragePortfolioCarRollup[];
}

export type GarageCalendarSource = "maintenance" | "tire_season" | "tire_wear" | "insurance";
export type GarageCalendarTrigger = "overdue" | "date" | "mileage";

export interface GarageCalendarEvent {
  id: string;
  carId: number;
  carName: string;
  accessRole: AccessRole;
  source: GarageCalendarSource;
  trigger: GarageCalendarTrigger;
  date: string;
  title: string;
  detail?: string;
  amountKopecks: number | null;
  amountSource?: "plan" | "history" | "policy" | "unknown";
  kmRemaining?: number | null;
  daysRemaining?: number | null;
  wearPercent?: number | null;
}

export type GarageIncompleteKind =
  | "unscheduled"
  | "missing_target"
  | "calendar_only"
  | "stale_odometer"
  | "tire_mileage_missing";

export interface GarageCalendarIncompleteItem {
  carId: number;
  carName: string;
  accessRole: AccessRole;
  kind: GarageIncompleteKind;
  title: string;
  detail: string;
}

export interface GarageUnifiedCalendar {
  asOf: string;
  until: string;
  events: GarageCalendarEvent[];
  incomplete: GarageCalendarIncompleteItem[];
}

export interface GarageSparklinePoint {
  month: string;
  cashKopecks: number;
}

export interface GarageCarTcoBenchmark {
  carId: number;
  carName: string;
  spec: string;
  accessRole: AccessRole;
  archivedAt: string | null;
  rightCensored: boolean;
  from: string | null;
  through: string | null;
  days: number;
  distanceKm: number | null;
  fullDays: number;
  fullDistanceKm: number | null;
  cohortIncomplete: boolean;
  ownershipYears: number[];
  yearSpanLabel: string;
  priceBasis: "nominal";
  fixedInsuranceKopecks: number;
  fixedMarketKopecks: number | null;
  fixedTotalKopecks: number;
  fixedTotalWithMarketKopecks: number;
  fixedPerMonthKopecks: number | null;
  fixedPerMonthWithMarketKopecks: number | null;
  variableFuelWashKopecks: number;
  variableServiceKopecks: number;
  variableTiresKopecks: number;
  variableOtherKopecks: number;
  variableTotalKopecks: number;
  variablePerKmKopecks: number | null;
  totalKopecks: number;
  totalWithMarketKopecks: number;
  totalPerMonthKopecks: number | null;
  totalPerMonthWithMarketKopecks: number | null;
  totalPerKmKopecks: number | null;
  totalPerKmWithMarketKopecks: number | null;
  marketAvailable: boolean;
  tireMileageMissing: boolean;
  sparkline: GarageSparklinePoint[];
}

export interface GarageTcoRatioOfSums {
  includedCars: number;
  carsWithDistance: number;
  carsWithMarket: number;
  totalDays: number;
  totalDistanceKm: number;
  fixedTotalKopecks: number;
  fixedTotalWithMarketKopecks: number;
  fixedPerMonthKopecks: number | null;
  fixedPerMonthWithMarketKopecks: number | null;
  variableTotalKopecks: number;
  variablePerKmKopecks: number | null;
  totalKopecks: number;
  totalWithMarketKopecks: number;
  totalPerMonthKopecks: number | null;
  totalPerMonthWithMarketKopecks: number | null;
  totalPerKmKopecks: number | null;
  totalPerKmWithMarketKopecks: number | null;
}

export interface GarageTcoComparison {
  cohortMode: GarageCohortMode;
  cohortTargetDays: number | null;
  cohortTargetKm: number | null;
  nominalWarning: boolean;
  minYear: number | null;
  maxYear: number | null;
  sparklineSharedMaxKopecks: number | null;
  cars: GarageCarTcoBenchmark[];
  totals: GarageTcoRatioOfSums | null;
}

export interface GarageOverviewResponse {
  currenciesByCarId?: Record<number, string>;
  asOf: string;
  month: string;
  roleFilter: GarageRoleFilter;
  portfolio: GaragePortfolioRollup;
  calendar: GarageUnifiedCalendar;
  comparison: GarageTcoComparison;
}

export type FleetComplianceStatus = "ok" | "due_soon" | "overdue";

export interface FleetComplianceItem {
  id: string;
  title: string;
  dueDate?: string;
  dueOdometerKm?: number;
  daysRemaining?: number;
  kmRemaining?: number;
  status: FleetComplianceStatus;
}

export interface FleetComplianceGroup {
  status: FleetComplianceStatus;
  overdue: number;
  dueSoon: number;
  ok: number;
  items: FleetComplianceItem[];
}

export interface FleetComplianceRow {
  carId: number;
  carName: string;
  currency: string;
  accessRole: AccessRole;
  overall: FleetComplianceStatus;
  maintenance: FleetComplianceGroup;
  insurance: FleetComplianceGroup;
  documents: FleetComplianceGroup;
}

export interface FleetProfile {
  enabled: boolean;
  baseCurrency: string;
  companyName: string;
  taxId: string;
  updatedAt?: string;
}

export interface FleetProfileInput {
  enabled: boolean;
  baseCurrency: string;
  companyName: string;
  taxId: string;
}

export interface FleetCurrencySummary {
  currency: string;
  carCount: number;
  totalKopecks: number;
  distanceKm: number;
  costPerKmKopecks: number | null;
  byCategory: CategorySummary[];
}

export interface FleetOverviewResponse {
  asOf: string;
  fleetModeEligible: boolean;
  activeCarCount: number;
  profile: FleetProfile;
  matrix: FleetComplianceRow[];
  currencies: FleetCurrencySummary[];
}

export type TelemetrySource = "obd2" | "wican" | "starline" | "pandora" | "shortcut" | "manual";

export interface TelemetryEvent {
  source: TelemetrySource;
  observedAt: string;
  odometerKm?: number;
  batteryV?: number;
  fuelPct?: number;
  socPct?: number;
  sohPct?: number;
  dtcCodes?: string[];
  externalId?: string;
}

export interface TelemetryIngestRequest extends TelemetryEvent {
  carId: number;
}

export interface StoredTelemetryEvent extends Omit<TelemetryEvent, "source"> {
  source: TelemetrySource | "home_assistant";
  id: number;
  carId: number;
  createdAt: string;
  createdBy?: RecordAuthor;
}

export type TelemetryConnectorProvider = "starline" | "pandora" | "wican" | "obd2";

export interface TelemetryConnector {
  id: number;
  carId: number;
  provider: TelemetryConnectorProvider;
  label: string;
  enabled: boolean;
  hasCredentials: boolean;
  lastSyncAt: string | null;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

export interface TelemetryConnectorInput {
  provider: TelemetryConnectorProvider;
  label?: string;
  enabled?: boolean;
  credentials?: Record<string, string>;
}

export interface TelemetryConnectorListResponse {
  items: TelemetryConnector[];
}

export interface TelemetryConnectorSyncResponse {
  connector: TelemetryConnector;
  fetched: number;
  created: number;
}

export type DTCDraftStatus = "open" | "promoted" | "dismissed";
export type DTCDraftSeverity = "low" | "medium" | "high";

export interface DTCDraft {
  id: number;
  carId: number;
  dtcCode: string;
  title: string;
  severity: DTCDraftSeverity;
  status: DTCDraftStatus;
  symptomId: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface DTCDraftListResponse {
  items: DTCDraft[];
}

export interface PromoteDTCDraftResponse {
  draft: DTCDraft;
  symptom: Symptom | null;
}

export interface DismissDTCDraftResponse {
  draft: DTCDraft;
}

export interface CreateCarNoteRequest {
  kind: "note" | "issue";
  text: string;
}

export interface CarNote extends CreateCarNoteRequest {
  id: number;
  createdAt: string;
  fileName: string;
  mimeType: string;
}

export interface DocumentInboxResponse {
  expenses: { expense: Expense; attachmentId: number }[];
  serviceLogs: { serviceLog: ServiceLog; attachmentId: number }[];
}

export interface MobileRecords {
  notes: CarNote[];
  licenseExpiry: string | null;
  osagoExpiry: string | null;
  readEvents: string[];
}

export type FineKind = "fine" | "toll";
export type FineStatus = "unpaid" | "paid" | "dismissed";

export interface FineInput {
  kind: FineKind;
  uin: string;
  amountKopecks: number;
  discountAmountKopecks: number | null;
  discountUntil: string | null;
  issuedOn: string;
  notes: string;
}

export interface Fine extends FineInput {
  id: number;
  status: FineStatus;
  paidExpenseId: number | null;
  createdAt: string;
  updatedAt: string;
  discountEligible: boolean;
  discountDaysLeft: number | null;
  payableKopecks: number;
}

export interface FineChanges {
  kind?: FineKind;
  uin?: string;
  amountKopecks?: number;
  discountAmountKopecks?: number;
  discountUntil?: string;
  issuedOn?: string;
  notes?: string;
  status?: FineStatus;
  clearDiscount?: boolean;
}

export interface FineListResponse {
  items: Fine[];
}

export interface PayFineResponse {
  fine: Fine;
  expense: Expense | null;
}

export interface FinesSyncResponse {
  provider: string;
  enabled: boolean;
  imported: number;
}

export interface TaxProfileInput {
  regionCode: string;
  horsepower: number;
  luxuryCoeff?: number;
  ownershipMonths?: number;
  /** 0..13; -1 is the Bank of Russia M class. Omitted defaults to 3. */
  kbmClass?: number;
}

export interface TaxProfile {
  regionCode: string;
  regionLabel: string;
  horsepower: number;
  luxuryCoeff: number;
  ownershipMonths: number;
  kbmClass: number;
  kbmMultiplier: number;
  estimatedTaxKopecks: number;
  monthlyTaxKopecks: number;
  updatedAt: string;
}

export interface TaxProfileResponse {
  profile: TaxProfile | null;
}
export type ValuationSource = "manual" | "market";

export interface ValuationInput {
  valuedOn: string;
  amountKopecks: number;
  source?: ValuationSource;
  note?: string;
}

export interface CarValuation {
  id: number;
  valuedOn: string;
  amountKopecks: number;
  source: ValuationSource;
  note: string;
  createdAt: string;
}

export interface DepreciationSummary {
  purchasePriceKopecks: number | null;
  purchaseDate: string | null;
  latestValuationKopecks: number | null;
  latestValuedOn: string | null;
  latestValuationSource: ValuationSource | null;
  valuationCount: number;
  depreciationKopecks: number | null;
  annualizedDepreciationKopecks: number | null;
  ownershipDays: number;
  ownedDistanceKm: number;
  depreciationPerKmKopecks: number | null;
  operatingCostsKopecks: number;
  tcoWithoutDepreciationKopecks: number;
  tcoWithDepreciationKopecks: number | null;
  tcoPerKmWithoutDepreciationKopecks: number | null;
  tcoPerKmWithDepreciationKopecks: number | null;
}

export interface ValuationsResponse {
  items: CarValuation[];
  summary: DepreciationSummary;
}

export type FinancingKind = "loan" | "lease";
export type AmortizationScheduleType = "annuity" | "differentiated";

export interface FinancingExtraPayment {
  month: number;
  amountKopecks: number;
  recurring: boolean;
}

export interface FinancingInput {
  kind: FinancingKind;
  principalKopecks: number;
  annualRateBps: number;
  termMonths: number;
  startDate: string;
  scheduleType: AmortizationScheduleType;
  extraPayments?: FinancingExtraPayment[];
}

export interface CarFinancing {
  kind: FinancingKind;
  principalKopecks: number;
  annualRateBps: number;
  termMonths: number;
  startDate: string;
  scheduleType: AmortizationScheduleType;
  extraPayments: FinancingExtraPayment[];
  updatedAt: string;
}

export interface AmortizationEntry {
  month: number;
  date: string;
  paymentKopecks: number;
  interestKopecks: number;
  principalKopecks: number;
  extraKopecks: number;
  totalPaidKopecks: number;
  balanceKopecks: number;
}

export interface AmortizationSchedule {
  scheduleType: AmortizationScheduleType;
  principalKopecks: number;
  annualRateBps: number;
  termMonths: number;
  startDate: string;
  monthlyPaymentKopecks: number;
  firstPaymentKopecks: number;
  lastPaymentKopecks: number;
  totalInterestKopecks: number;
  totalPaidKopecks: number;
  payoffMonths: number;
  payoffDate: string;
  entries: AmortizationEntry[];
}

export interface FinancingResponse {
  financing: CarFinancing | null;
  schedule: AmortizationSchedule | null;
}

export interface EarlyPayoffSimulationRequest {
  lumpSumKopecks?: number;
  lumpSumMonth?: number;
  recurringExtraKopecks?: number;
  recurringStartMonth?: number;
}

export interface EarlyPayoffSimulation {
  baseline: AmortizationSchedule;
  simulated: AmortizationSchedule;
  interestSavedKopecks: number;
  totalPaidSavedKopecks: number;
  monthsReduced: number;
}

export interface MaintenanceTemplateItem {
  kind: MaintenanceKind;
  title: string;
  notes: string;
  normalIntervalMonths: number;
  normalIntervalKm: number;
  severeIntervalMonths: number;
  severeIntervalKm: number;
}

export interface MaintenanceTemplateCatalog {
  make: string;
  aliases: string[];
  templates: MaintenanceTemplateItem[];
}

export interface MaintenanceTemplatesResponse {
  make?: string;
  makes: string[];
  catalogs: MaintenanceTemplateCatalog[];
  templates?: MaintenanceTemplateItem[];
}

export interface VINDecodeResponse {
  vin: string;
  wmi: string;
  make: string;
  country: string;
  modelYear: number;
  modelYearCode: string;
  checkDigit: string;
  checkDigitValid: boolean;
}

export interface ApplyMaintenanceTemplateRequest {
  make: string;
  severe?: boolean;
  service?: "normal" | "severe";
}

export interface ApplyMaintenanceTemplateResponse {
  make: string;
  severe: boolean;
  created: MaintenanceItem[];
  skipped: string[];
}

export type PartQuoteKind = "oem" | "aftermarket";

export interface PartQuoteInput {
  partPlanId?: string | null;
  oemNumber: string;
  brand?: string;
  partNumber: string;
  kind: PartQuoteKind;
  seller?: string;
  priceKopecks: number;
  currency?: string;
  url?: string;
  quotedOn?: string;
}

export interface PartPriceQuote {
  id: number;
  partPlanId: string | null;
  oemNumber: string;
  brand: string;
  partNumber: string;
  kind: PartQuoteKind;
  seller: string;
  priceKopecks: number;
  currency: string;
  url: string;
  quotedOn: string;
  createdAt: string;
}

export interface PartQuoteListResponse {
  items: PartPriceQuote[];
}

export interface PartCrossRefInput {
  oemNumber: string;
  analogBrand: string;
  analogNumber: string;
  note?: string;
}

export interface PartCrossRef {
  id: number;
  oemNumber: string;
  analogBrand: string;
  analogNumber: string;
  note: string;
  createdAt: string;
}

export interface PartCrossRefListResponse {
  items: PartCrossRef[];
}

export interface PartComparisonResponse {
  oemNumber: string;
  currency: string;
  bestOem: PartPriceQuote | null;
  bestAftermarket: PartPriceQuote | null;
  savingsMinor: number | null;
}
