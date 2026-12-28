import { jsonRequest, postWithAttachment, request } from "./http.ts";
import type {
  CarIssue,
  CompleteMaintenanceRequest,
  CompleteMaintenanceResponse,
  CreateInspectionRequest,
  CreateIssueRequest,
  CreateMaintenanceItemRequest,
  CreateServiceLogRequest,
  CreateServiceLogResponse,
  CreateSupplyRequest,
  CreateSymptomAttachmentRequest,
  CreateSymptomRequest,
  Inspection,
  InspectionTemplate,
  InspectionTemplateInput,
  IssueListResponse,
  IssueStatus,
  MaintenanceItem,
  MaintenanceOverviewResponse,
  MechanicBrief,
  PostponeMaintenanceRequest,
  RemindersStatusResponse,
  ResolveIssueRequest,
  ResolveIssueResponse,
  ServiceBookResponse,
  DossierShareRequest,
  HistorySelectionRequest,
  ServiceBookLink,
  ServiceBookLinks,
  TransferOfferCreated,
  TransferOfferListResponse,
  TransferOfferRequest,
  StoLink,
  StoLinkState,
  CreateStoLinkRequest,
  ServiceLogListResponse,
  ServiceMapResponse,
  ZoneAssignment,
  PilotBoard,
  PilotConfirm,
  PilotDraft,
  PilotOption,
  PilotRequest,
  PilotRevision,
  SuppliesResponse,
  Supply,
  Symptom,
  SymptomAttachment,
  TireChangeoverInput,
  TireRotationInput,
  TireSeason,
  TireSetDetails,
  TireTreadLog,
  TireTreadLogInput,
  TireTreadLogsResponse,
  TiresResponse,
  WarrantyInput,
  WarrantyListResponse,
  UpdateIssueRequest,
  UpdateMaintenanceItemRequest,
  UpdateSymptomRequest
} from "@shared/types";

export function createCarMaintenanceApi(path: string) {
  return {
    getTires(signal?: AbortSignal): Promise<TiresResponse> {
      return request<TiresResponse>(`${path}/tires`, { signal });
    },

    updateTireSet(season: TireSeason, body: TireSetDetails): Promise<void> {
      return jsonRequest(`${path}/tires/sets/${season}`, "PUT", body);
    },

    saveTireChangeover(body: TireChangeoverInput, id?: number): Promise<void> {
      return id === undefined
        ? jsonRequest(`${path}/tires/changeovers`, "POST", body)
        : jsonRequest(`${path}/tires/changeovers/${id}`, "PUT", body);
    },

    getTireTreadLogs(signal?: AbortSignal): Promise<TireTreadLogsResponse> {
      return request<TireTreadLogsResponse>(`${path}/tires/tread-logs`, { signal });
    },

    createTireTreadLog(body: TireTreadLogInput): Promise<TireTreadLog> {
      return jsonRequest<TireTreadLog>(`${path}/tires/tread-logs`, "POST", body);
    },

    deleteTireTreadLog(id: number): Promise<void> {
      return request<void>(`${path}/tires/tread-logs/${id}`, { method: "DELETE" });
    },

    rotateTires(body: TireRotationInput = {}): Promise<void> {
      return jsonRequest(`${path}/tires/rotate`, "POST", body);
    },

    getMaintenance(signal: AbortSignal): Promise<MaintenanceOverviewResponse> {
      return request<MaintenanceOverviewResponse>(`${path}/maintenance`, { signal });
    },

    getPilot(signal: AbortSignal): Promise<PilotBoard> {
      return request(`${path}/pilot`, { signal });
    },

    createPilot(body: PilotDraft, key: string): Promise<PilotRequest> {
      return jsonRequest(`${path}/pilot`, "POST", body, { "Idempotency-Key": key });
    },

    pilotAction(id: number, action: "book" | "confirm" | "cancel" | "reject" | "agree", body?: PilotOption | PilotConfirm | { revision: PilotRevision }): Promise<PilotRequest> {
      return jsonRequest(`${path}/pilot/${id}/${action}`, "POST", body ?? {});
    },

    getSupplies(signal: AbortSignal): Promise<SuppliesResponse> {
      return request<SuppliesResponse>(`${path}/supplies`, { signal });
    },

    createSupply(body: CreateSupplyRequest, idempotencyKey: string): Promise<Supply> {
      return jsonRequest<Supply>(`${path}/supplies`, "POST", body, { "Idempotency-Key": idempotencyKey });
    },

    createMaintenanceItem(body: CreateMaintenanceItemRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance`, "POST", body);
    },

    updateMaintenanceItem(id: number, body: UpdateMaintenanceItemRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance/${id}`, "PATCH", body);
    },

    deleteMaintenanceItem(id: number): Promise<void> {
      return request<void>(`${path}/maintenance/${id}`, { method: "DELETE" });
    },

    completeMaintenanceItem(
      id: number,
      body: CompleteMaintenanceRequest,
      idempotencyKey: string,
      file: File | null,
    ): Promise<CompleteMaintenanceResponse> {
      return postWithAttachment(`${path}/maintenance/${id}/complete`, body, idempotencyKey, file);
    },

    postponeMaintenanceItem(id: number, body: PostponeMaintenanceRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance/${id}/postpone`, "POST", body);
    },

    getIssues(status: IssueStatus | "all", signal: AbortSignal): Promise<IssueListResponse> {
      return request<IssueListResponse>(`${path}/issues?status=${status}`, { signal });
    },

    getInspectionTemplates(signal: AbortSignal): Promise<{ items: InspectionTemplate[] }> {
      return request(`${path}/inspection-templates`, { signal });
    },

    saveInspectionTemplate(body: InspectionTemplateInput, key: string, id?: number): Promise<InspectionTemplate> {
      return id === undefined
        ? jsonRequest(`${path}/inspection-templates`, "POST", body, { "Idempotency-Key": key })
        : jsonRequest(`${path}/inspection-templates/${id}`, "PUT", body);
    },

    deleteInspectionTemplate(id: number): Promise<void> {
      return request(`${path}/inspection-templates/${id}`, { method: "DELETE" });
    },

    getInspections(signal: AbortSignal): Promise<{ items: Inspection[] }> {
      return request(`${path}/inspections`, { signal });
    },

    createInspection(body: CreateInspectionRequest, key: string): Promise<Inspection> {
      return jsonRequest(`${path}/inspections`, "POST", body, { "Idempotency-Key": key });
    },

    getSymptoms(signal: AbortSignal): Promise<{ items: Symptom[] }> {
      return request(`${path}/symptoms`, { signal });
    },

    createSymptom({ note, file, zones, date, odometerKm, ambientTempC, drivingConditions }: CreateSymptomRequest, key: string): Promise<Symptom> {
      const body = new FormData();
      body.set("note", note);
      for (const zone of zones ?? []) body.append("zone", zone);
      for (const condition of drivingConditions ?? []) body.append("drivingConditions", condition);
      if (date) body.set("date", date);
      if (odometerKm != null) body.set("odometerKm", String(odometerKm));
      if (ambientTempC != null) body.set("ambientTempC", String(ambientTempC));
      if (file) body.set("file", file);
      return request(`${path}/symptoms`, { method: "POST", body, headers: { "Idempotency-Key": key } });
    },

    updateSymptom(id: number, body: UpdateSymptomRequest): Promise<Symptom> {
      return jsonRequest<Symptom>(`${path}/symptoms/${id}`, "PATCH", body);
    },

    deleteSymptom(id: number): Promise<void> {
      return request(`${path}/symptoms/${id}`, { method: "DELETE" });
    },

    getSymptomAttachments(symptomId: number, signal?: AbortSignal): Promise<{ items: SymptomAttachment[] }> {
      return request(`${path}/symptoms/${symptomId}/attachments`, { signal });
    },

    uploadSymptomAttachment(symptomId: number, { file, durationSec }: CreateSymptomAttachmentRequest): Promise<SymptomAttachment> {
      const body = new FormData();
      body.set("file", file);
      if (durationSec != null) body.set("durationSec", String(durationSec));
      return request(`${path}/symptoms/${symptomId}/attachments`, { method: "POST", body });
    },

    deleteSymptomAttachment(symptomId: number, attachmentId: number): Promise<void> {
      return request(`${path}/symptoms/${symptomId}/attachments/${attachmentId}`, { method: "DELETE" });
    },

    getMechanicBrief(include?: ("vin" | "costs" | "notes")[], signal?: AbortSignal): Promise<MechanicBrief> {
      const query = include?.length ? `?include=${encodeURIComponent(include.join(","))}` : "";
      return request(`${path}/symptoms/mechanic-brief${query}`, { signal });
    },

    symptomReportUrl: `${path}/symptom-report`,

    createIssue(body: CreateIssueRequest): Promise<CarIssue> {
      return jsonRequest<CarIssue>(`${path}/issues`, "POST", body);
    },

    updateIssue(id: number, body: UpdateIssueRequest): Promise<CarIssue> {
      return jsonRequest<CarIssue>(`${path}/issues/${id}`, "PATCH", body);
    },

    deleteIssue(id: number): Promise<void> {
      return request<void>(`${path}/issues/${id}`, { method: "DELETE" });
    },

    resolveIssue(
      id: number,
      body: ResolveIssueRequest,
      idempotencyKey: string,
    ): Promise<ResolveIssueResponse> {
      return jsonRequest<ResolveIssueResponse>(`${path}/issues/${id}/resolve`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    getServiceLogs(signal: AbortSignal): Promise<ServiceLogListResponse> {
      return request<ServiceLogListResponse>(`${path}/service-logs`, { signal });
    },

    getServiceMap(signal: AbortSignal): Promise<ServiceMapResponse> {
      return request(`${path}/service-map`, { signal });
    },

    setZones({ target, id, zones }: ZoneAssignment): Promise<void> {
      return jsonRequest(`${path}/service-map/${target}/${id}`, "PUT", { zones });
    },

    createServiceLog(body: CreateServiceLogRequest, key: string): Promise<CreateServiceLogResponse> {
      return jsonRequest(`${path}/service-logs`, "POST", body, { "Idempotency-Key": key });
    },

    getServiceBook(signal: AbortSignal): Promise<ServiceBookResponse> {
      return request<ServiceBookResponse>(`${path}/service-book`, { signal });
    },
    getBookLinks(signal: AbortSignal) {
      return request<ServiceBookLinks>(`${path}/service-book/links`, { signal });
    },
    dossierPreviewPath(hideAmounts: boolean) {
      return `${path}/service-book/share-preview?hideAmounts=${hideAmounts}`;
    },
    shareDossier(body: DossierShareRequest) {
      return jsonRequest<ServiceBookLink>(`${path}/service-book/share`, "POST", body);
    },
    revokeDossier() {
      return request<void>(`${path}/service-book/share`, { method: "DELETE" });
    },
    createHistoryTransfer(input: HistorySelectionRequest) {
      return jsonRequest<ServiceBookLink>(`${path}/service-book/transfer`, "POST", input);
    },
    revokeHistoryTransfer() {
      return request<void>(`${path}/service-book/transfer`, { method: "DELETE" });
    },
    createTransferOffer(body: TransferOfferRequest) {
      return jsonRequest<TransferOfferCreated>(`${path}/transfer-offers`, "POST", body);
    },
    getTransferOffers(signal?: AbortSignal) {
      return request<TransferOfferListResponse>(`${path}/transfer-offers`, { signal });
    },
    revokeTransferOffer(offerId: number) {
      return request<void>(`${path}/transfer-offers/${offerId}`, { method: "DELETE" });
    },
    getStoLink(signal: AbortSignal) {
      return request<StoLinkState>(`${path}/sto-link`, { signal });
    },
    createStoLink(body: CreateStoLinkRequest) {
      return jsonRequest<StoLink>(`${path}/sto-link`, "POST", body);
    },
    revokeStoLink() {
      return request<void>(`${path}/sto-link`, { method: "DELETE" });
    },

    deleteServiceLog(id: number): Promise<void> {
      return request<void>(`${path}/service-logs/${id}`, { method: "DELETE" });
    },

    getReminders(signal: AbortSignal): Promise<RemindersStatusResponse> {
      return request<RemindersStatusResponse>(`${path}/reminders`, { signal });
    },

    getWarranties(signal: AbortSignal): Promise<WarrantyListResponse> {
      return request(`${path}/warranties`, { signal });
    },

    saveWarranty(id: string, body: WarrantyInput): Promise<void> {
      return jsonRequest(`${path}/warranties/${id}`, "PUT", body);
    },

    deleteWarranty(id: string): Promise<void> {
      return request(`${path}/warranties/${id}`, { method: "DELETE" });
    },
  };
}
