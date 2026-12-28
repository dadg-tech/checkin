import { jsonRequest, request, UPLOAD_TIMEOUT_MS } from "./http.ts";
import type {
  AssistantRequest,
  AssistantResponse,
  AssistantScenariosResponse,
  AssistantScenarioId,
  AssistantScenarioResult,
  AssistantScenarioRunRequest,
  AssistantStatus,
  BmwClubConsent,
  BmwClubMileageConsent,
  BmwClubReport,
  EstimateDraft,
  RecognizeOrderFileRequest,
  AgreedEstimate,
  SaveEstimateRequest,
  CommitWorkOrderRequest,
  WorkOrderResult,
  WorkOrderRecord,
  InstalledPart,
  PartCandidate,
  PartCandidateInput,
  PartInput,
  RetrofitProject,
  RetrofitProjectInput,
  WorkshopInput,
  WorkshopSummary,
  WorkshopsResponse,
  MarketModel,
  MarketResponse,
  MarketSelection,
  EstimateAuditRequest,
  EstimateAuditResult,
  BankCategorizeRequest,
  BankCategorizeResult,
  SaleListingResult,
  RepairVsSellAIRequest,
  RepairVsSellResult,
  PartsCompareAIRequest,
  PartsCompareResult,
  SymptomDraftRequest,
  SymptomDraftResult,
  CreateHandoffInput,
  HandoffConfirmInput,
  HandoffConfirmResult,
  HandoffDecisionInput,
  HandoffLine,
  WorkshopHandoff,
  WorkshopBriefResult,
  Wave2AIConsent
} from "@shared/types";

export function createCarOwnershipApi(path: string) {
  return {
    getWorkshops(signal: AbortSignal): Promise<WorkshopsResponse> {
      return request(`${path}/workshops`, { signal });
    },

    createWorkshop(body: WorkshopInput): Promise<WorkshopSummary> {
      return jsonRequest(`${path}/workshops`, "POST", body);
    },

    updateWorkshop(id: number, body: Partial<WorkshopInput>): Promise<WorkshopSummary> {
      return jsonRequest(`${path}/workshops/${id}`, "PATCH", body);
    },

    deleteWorkshop(id: number): Promise<void> {
      return request(`${path}/workshops/${id}`, { method: "DELETE" });
    },

    getRetrofitProjects(signal: AbortSignal): Promise<{ items: RetrofitProject[] }> {
      return request(`${path}/retrofit-projects`, { signal });
    },

    createRetrofitProject(body: RetrofitProjectInput, key: string): Promise<RetrofitProject> {
      return jsonRequest(`${path}/retrofit-projects`, "POST", body, { "Idempotency-Key": key });
    },

    updateRetrofitProject(id: number, body: RetrofitProjectInput & { version: number }): Promise<RetrofitProject> {
      return jsonRequest(`${path}/retrofit-projects/${id}`, "PUT", body);
    },

    deleteRetrofitProject(id: number): Promise<void> {
      return request(`${path}/retrofit-projects/${id}`, { method: "DELETE" });
    },

    getParts(signal: AbortSignal): Promise<{ items: InstalledPart[] }> {
      return request(`${path}/parts`, { signal });
    },

    savePart(id: string, body: PartInput): Promise<void> {
      return jsonRequest(`${path}/parts/${encodeURIComponent(id)}`, "PUT", body);
    },

    deletePart(id: string): Promise<void> {
      return request(`${path}/parts/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    getPartsPlan(signal: AbortSignal): Promise<{ items: PartCandidate[] }> {
      return request(`${path}/parts-plan`, { signal });
    },

    savePartCandidate(id: string, body: PartCandidateInput): Promise<void> {
      return jsonRequest(`${path}/parts-plan/${encodeURIComponent(id)}`, "PUT", body);
    },

    deletePartCandidate(id: string): Promise<void> {
      return request(`${path}/parts-plan/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    getAssistant(signal: AbortSignal): Promise<AssistantStatus> {
      return request(`${path}/assistant`, { signal });
    },

    askAssistant(body: AssistantRequest, signal: AbortSignal): Promise<AssistantResponse> {
      return request(`${path}/assistant`, {
        method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
        signal, timeoutMs: 30_000,
      });
    },

    getAssistantScenarios(signal?: AbortSignal): Promise<AssistantScenariosResponse> {
      return request<AssistantScenariosResponse>(`${path}/assistant/scenarios`, { signal });
    },

    runAssistantScenario(
      scenarioId: AssistantScenarioId,
      body: AssistantScenarioRunRequest,
      signal?: AbortSignal,
    ): Promise<AssistantScenarioResult> {
      return request<AssistantScenarioResult>(`${path}/assistant/scenarios/${encodeURIComponent(scenarioId)}/run`, {
        method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
        signal, timeoutMs: 30_000,
      });
    },

    getEstimates(signal: AbortSignal): Promise<{ items: AgreedEstimate[] }> {
      return request(`${path}/estimates`, { signal });
    },

    saveEstimate(body: SaveEstimateRequest, key: string): Promise<AgreedEstimate> {
      return jsonRequest(`${path}/estimates`, "POST", body, { "Idempotency-Key": key });
    },

    commitWorkOrder(body: CommitWorkOrderRequest, key: string): Promise<WorkOrderResult> {
      return jsonRequest(`${path}/work-orders`, "POST", body, { "Idempotency-Key": key });
    },

    getWorkOrder(expenseId: number, signal: AbortSignal): Promise<WorkOrderRecord> {
      return request(`${path}/work-orders/${expenseId}`, { signal });
    },

    recognizeOrderFile(target: Extract<RecognizeOrderFileRequest, { expenseId: number }>, signal: AbortSignal): Promise<EstimateDraft> {
      return request(`${path}/estimates/recognize`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
        timeoutMs: UPLOAD_TIMEOUT_MS, signal,
      });
    },

    parseEstimateWithAI(text: string, signal: AbortSignal): Promise<EstimateDraft> {
      const body: RecognizeOrderFileRequest = { text, useAi: true };
      return request(`${path}/estimates/recognize`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        timeoutMs: UPLOAD_TIMEOUT_MS, signal,
      });
    },

    recognizeEstimate(file: File, signal: AbortSignal): Promise<EstimateDraft> {
      const body = new FormData();
      body.append("file", file);
      return request(`${path}/estimates/recognize`, { method: "POST", body, signal });
    },

    recognizeEstimateVision(file: File, signal: AbortSignal): Promise<EstimateDraft> {
      const body = new FormData();
      body.append("file", file);
      body.append("consent", "1");
      return request(`${path}/estimates/recognize-vision`, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS, signal });
    },

    getClub(signal: AbortSignal): Promise<BmwClubReport> {
      return request(`${path}/bmw-club`, { signal });
    },

    joinClub(body: BmwClubConsent): Promise<void> {
      return jsonRequest(`${path}/bmw-club`, "PUT", body);
    },

    setClubIssueMileage(body: BmwClubMileageConsent | null): Promise<void> {
      const endpoint = `${path}/bmw-club/issue-mileage`;
      return body ? jsonRequest(endpoint, "PUT", body) : request(endpoint, { method: "DELETE" });
    },

    leaveClub(): Promise<void> {
      return request(`${path}/bmw-club`, { method: "DELETE" });
    },

    getMarket(signal: AbortSignal): Promise<MarketResponse> {
      return request(`${path}/market`, { signal });
    },

    getMarketModels(signal: AbortSignal): Promise<{ items: MarketModel[] }> {
      return request(`${path}/market/models`, { signal });
    },

    async setMarket(selection: MarketSelection | null): Promise<MarketResponse> {
      if (selection) return jsonRequest(`${path}/market`, "PUT", selection);
      await request<void>(`${path}/market`, { method: "DELETE" });
      return { watch: null };
    },

    auditEstimate(body: EstimateAuditRequest, signal: AbortSignal): Promise<EstimateAuditResult> {
      return jsonRequest(`${path}/estimates/audit`, "POST", body, undefined, signal, 30_000);
    },

    getHandoffs(signal: AbortSignal): Promise<{ items: WorkshopHandoff[] }> {
      return request(`${path}/handoffs`, { signal });
    },

    createHandoff(body: CreateHandoffInput): Promise<WorkshopHandoff> {
      return jsonRequest(`${path}/handoffs`, "POST", body);
    },

    submitHandoffEstimate(id: number, lines: HandoffLine[]): Promise<WorkshopHandoff> {
      return jsonRequest(`${path}/handoffs/${id}/estimate`, "POST", { lines });
    },

    approveHandoff(id: number, body: HandoffDecisionInput): Promise<WorkshopHandoff> {
      return jsonRequest(`${path}/handoffs/${id}/approve`, "POST", body);
    },

    submitHandoffInvoice(id: number, invoiceRef: string, lines: HandoffLine[]): Promise<WorkshopHandoff> {
      return jsonRequest(`${path}/handoffs/${id}/invoice`, "POST", { invoiceRef, lines });
    },

    confirmHandoff(
      id: number,
      body: HandoffConfirmInput,
      idempotencyKey: string,
    ): Promise<HandoffConfirmResult> {
      return jsonRequest(`${path}/handoffs/${id}/confirm`, "POST", body, { "Idempotency-Key": idempotencyKey });
    },

    revokeHandoff(id: number): Promise<WorkshopHandoff> {
      return jsonRequest(`${path}/handoffs/${id}/revoke`, "POST", {});
    },

    draftSymptomAI(body: SymptomDraftRequest): Promise<SymptomDraftResult> {
      return jsonRequest(`${path}/symptoms/draft-ai`, "POST", body, undefined, undefined, 30_000);
    },

    workshopBriefAI(body: Wave2AIConsent): Promise<WorkshopBriefResult> {
      return jsonRequest(`${path}/symptoms/workshop-brief-ai`, "POST", body, undefined, undefined, 30_000);
    },

    categorizeBankAI(body: BankCategorizeRequest): Promise<BankCategorizeResult> {
      return jsonRequest(`${path}/bank-imports/categorize-ai`, "POST", body, undefined, undefined, 30_000);
    },

    saleListingAI(body: Wave2AIConsent): Promise<SaleListingResult> {
      return jsonRequest(`${path}/service-book/sale-listing-ai`, "POST", body, undefined, undefined, 30_000);
    },

    repairVsSellAI(body: RepairVsSellAIRequest): Promise<RepairVsSellResult> {
      return jsonRequest(`${path}/analytics/repair-vs-sell-ai`, "POST", body, undefined, undefined, 30_000);
    },

    comparePartsAI(body: PartsCompareAIRequest): Promise<PartsCompareResult> {
      return jsonRequest(`${path}/parts-plan/compare-ai`, "POST", body, undefined, undefined, 30_000);
    },
  };
}
