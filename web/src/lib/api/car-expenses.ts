import { jsonRequest, postWithAttachment, request } from "./http.ts";
import type {
  BankHistory,
  BankItem,
  BankReconciliation,
  BankResult,
  AnnualWrappedReport,
  AnnualWrappedShareRequest,
  AnnualWrappedShareResponse,
  Attachment,
  AttachmentListResponse,
  UploadAttachmentRequest,
  CompareAnalyticsResponse,
  CreateExpenseRequest,
  CreateExpenseTemplateRequest,
  ConfirmRecurringTemplateResponse,
  RecurringTemplateActionRequest,
  SkipRecurringTemplateRequest,
  CreateReceiptExpensesRequest,
  CsvConfirmation,
  CsvImportMode,
  CsvImportReport,
  CsvPreviewResponse,
  Expense,
  ExpenseCategory,
  ExpenseListResponse,
  ExpenseSummaryPeriod,
  ExpenseTemplate,
  ExpenseTemplateListResponse,
  FuelHistoryResponse,
  MonthlyAnalyticsResponse,
  MonthlyReportResponse,
  MonthlySummaryResponse,
  QRReceiptDraft,
  ReceiptDraft,
  ReceiptAIRequest,
  RecommendationAction,
  RecommendationListResponse,
  ReceiptAIResult,
  SearchResponse,
  SearchScope,
  UpdateExpenseRequest,
  UpdateExpenseTemplateRequest,
  VoiceParseResponse,
  VoiceParseTextRequest,
  VoiceStatusResponse
} from "@shared/types";

export function createCarExpensesApi(path: string) {
  return {
    voiceStatus(signal?: AbortSignal): Promise<VoiceStatusResponse> {
      return request<VoiceStatusResponse>(`${path}/voice/status`, { signal });
    },

    parseVoiceText(body: VoiceParseTextRequest): Promise<VoiceParseResponse> {
      return jsonRequest<VoiceParseResponse>(`${path}/voice/parse`, "POST", body);
    },

    parseVoiceAudio(
      audio: Blob,
      filename: string,
      opts?: { consentKey?: string },
    ): Promise<VoiceParseResponse> {
      // Audio uploads always parse locally first; AI parsing is an explicit text follow-up.
      const body = new FormData();
      body.append("audio", audio, filename);
      if (opts?.consentKey) body.append("consentKey", opts.consentKey);
      return request<VoiceParseResponse>(`${path}/voice/parse`, { method: "POST", body });
    },

    getExpenses(month: string, signal: AbortSignal): Promise<ExpenseListResponse> {
      const query = month ? `?month=${encodeURIComponent(month)}` : "";
      return request<ExpenseListResponse>(`${path}/expenses${query}`, { signal });
    },

    getAllExpenses(signal: AbortSignal): Promise<ExpenseListResponse> {
      return request<ExpenseListResponse>(`${path}/expenses/export/all`, { signal });
    },

    getExpense(id: number, signal?: AbortSignal): Promise<Expense> {
      return request<Expense>(`${path}/expenses/${id}`, { signal });
    },

    getExpenseByKey(idempotencyKey: string): Promise<Expense> {
      return request<Expense>(`${path}/expenses/creation/status`, { headers: { "Idempotency-Key": idempotencyKey } });
    },

    bankHistory(signal: AbortSignal, range?: { from: string; to: string }): Promise<BankHistory> {
      const query = range ? "?" + new URLSearchParams(range) : "";
      return request(`${path}/bank-imports${query}`, { signal });
    },

    importBank(items: BankItem[], idempotencyKey: string, reconciliation?: BankReconciliation): Promise<BankResult> {
      return jsonRequest(`${path}/bank-imports`, "POST", { items, reconciliation }, { "Idempotency-Key": idempotencyKey });
    },

    undoBank(id: number): Promise<void> {
      return request(`${path}/bank-imports/${id}`, { method: "DELETE" });
    },

    createExpense(body: CreateExpenseRequest, idempotencyKey: string, file?: File | null): Promise<Expense> {
      return postWithAttachment(`${path}/expenses`, body, idempotencyKey, file);
    },

    createReceiptExpenses(body: CreateReceiptExpensesRequest, idempotencyKey: string): Promise<ExpenseListResponse> {
      return jsonRequest<ExpenseListResponse>(`${path}/receipts/expenses`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    updateExpense(id: number, body: UpdateExpenseRequest): Promise<Expense> {
      return jsonRequest<Expense>(`${path}/expenses/${id}`, "PATCH", body);
    },

    deleteExpense(id: number): Promise<void> {
      return request<void>(`${path}/expenses/${id}`, { method: "DELETE" });
    },

    getSummary(month: string, period: ExpenseSummaryPeriod = "month", signal?: AbortSignal): Promise<MonthlySummaryResponse> {
      const params = new URLSearchParams({ month });
      if (period !== "month") params.set("period", period);
      return request<MonthlySummaryResponse>(`${path}/summary?${params}`, { signal });
    },

    getMonthlyReport(month: string | undefined, signal: AbortSignal): Promise<MonthlyReportResponse> {
      const query = month ? "?" + new URLSearchParams({ month }) : "";
      return request<MonthlyReportResponse>(`${path}/monthly-report${query}`, { signal });
    },

    getAnnualWrapped(year: number, signal: AbortSignal): Promise<AnnualWrappedReport> {
      return request<AnnualWrappedReport>(`${path}/wrapped/${year}`, { signal });
    },

    shareAnnualWrapped(year: number, body: AnnualWrappedShareRequest = {}): Promise<AnnualWrappedShareResponse> {
      return jsonRequest<AnnualWrappedShareResponse>(`${path}/wrapped/${year}/share`, "POST", body);
    },

    getRecommendations(signal: AbortSignal): Promise<RecommendationListResponse> {
      return request<RecommendationListResponse>(`${path}/recommendations`, { signal });
    },

    actRecommendation(key: string, action: RecommendationAction): Promise<RecommendationListResponse> {
      return jsonRequest<RecommendationListResponse>(`${path}/recommendations/action`, "POST", { key, action });
    },

    attachmentDownloadUrl: (id: number) => `${path}/attachments/${id}/file?download=1`,

    getAttachments(target: { expenseId: number } | { serviceLogId: number }, signal: AbortSignal): Promise<AttachmentListResponse> {
      const query = "expenseId" in target
        ? `expenseId=${target.expenseId}`
        : `serviceLogId=${target.serviceLogId}`;
      return request<AttachmentListResponse>(`${path}/attachments?${query}`, { signal });
    },

    recognizeReceipt(file: File, signal: AbortSignal, includeOcrText = false): Promise<ReceiptDraft> {
      const body = new FormData();
      body.append("file", file);
      if (includeOcrText) body.append("includeOcrText", "true");
      return request<ReceiptDraft>(`${path}/receipts/recognize`, { method: "POST", body, signal });
    },

    recognizeReceiptAI(body: ReceiptAIRequest, signal: AbortSignal): Promise<ReceiptAIResult> {
      return jsonRequest(`${path}/receipts/recognize-ai`, "POST", body, undefined, signal, 20_000);
    },

    parseReceiptQR(text: string, signal: AbortSignal): Promise<QRReceiptDraft> {
      return jsonRequest<QRReceiptDraft>(`${path}/receipts/parse-qr`, "POST", { text }, undefined, signal);
    },

    uploadAttachment(file: File, target: UploadAttachmentRequest["target"], idempotencyKey?: string): Promise<Attachment> {
      const formData = new FormData();
      formData.append("file", file);
      if ("expenseId" in target) {
        formData.append("expenseId", String(target.expenseId));
      } else {
        formData.append("serviceLogId", String(target.serviceLogId));
      }
      return request<Attachment>(`${path}/attachments`, {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        body: formData,
      });
    },

    deleteAttachment(id: number): Promise<void> {
      return request<void>(`${path}/attachments/${id}`, { method: "DELETE" });
    },

    search(params: {
      q?: string;
      category?: ExpenseCategory;
      from?: string;
      to?: string;
      type?: SearchScope;
    }, signal: AbortSignal): Promise<SearchResponse> {
      const qs = new URLSearchParams();
      if (params.q?.trim()) qs.set("q", params.q.trim());
      if (params.category) qs.set("category", params.category);
      if (params.from) qs.set("from", params.from);
      if (params.to) qs.set("to", params.to);
      if (params.type) qs.set("type", params.type);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return request<SearchResponse>(`${path}/search${suffix}`, { signal });
    },

    monthlyAnalytics(month: string, signal: AbortSignal): Promise<MonthlyAnalyticsResponse> {
      return request(`${path}/analytics/monthly?${new URLSearchParams({ month })}`, { signal });
    },

    fuelHistory(month: string, signal: AbortSignal): Promise<FuelHistoryResponse> {
      return request(`${path}/analytics/fuel?${new URLSearchParams({ month })}`, { signal });
    },

    compareAnalytics(params: {
      from: string;
      to: string;
      compareFrom?: string;
      compareTo?: string;
      category?: ExpenseCategory;
    }, signal: AbortSignal): Promise<CompareAnalyticsResponse> {
      const qs = new URLSearchParams({ from: params.from, to: params.to });
      if (params.compareFrom) qs.set("compareFrom", params.compareFrom);
      if (params.compareTo) qs.set("compareTo", params.compareTo);
      if (params.category) qs.set("category", params.category);
      return request<CompareAnalyticsResponse>(`${path}/analytics/compare?${qs.toString()}`, { signal });
    },

    exportExpensesCsvUrl(params?: {
      month?: string;
      from?: string;
      to?: string;
      category?: ExpenseCategory;
    }): string {
      const qs = new URLSearchParams();
      if (params?.month) qs.set("month", params.month);
      if (params?.from) qs.set("from", params.from);
      if (params?.to) qs.set("to", params.to);
      if (params?.category) qs.set("category", params.category);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return `${path}/expenses/csv/export${suffix}`;
    },

    previewExpensesCsv(file: File, signal: AbortSignal, mode: CsvImportMode = "csv"): Promise<CsvPreviewResponse> {
      const body = new FormData();
      body.append("file", file);
      const query = mode === "journal-transfer" ? "?mode=journal-transfer" : "";
      return request<CsvPreviewResponse>(`${path}/expenses/csv/preview${query}`, { method: "POST", body, signal });
    },

    confirmExpensesCsv(file: File, confirmation: CsvConfirmation, mode: CsvImportMode = "csv"): Promise<CsvImportReport> {
      const body = new FormData();
      body.append("file", file);
      body.append("confirmation", JSON.stringify(confirmation));
      const query = mode === "journal-transfer" ? "?mode=journal-transfer" : "";
      return request<CsvImportReport>(`${path}/expenses/csv/confirm${query}`, { method: "POST", body });
    },

    getTemplates(signal: AbortSignal): Promise<ExpenseTemplateListResponse> {
      return request<ExpenseTemplateListResponse>(`${path}/templates`, { signal });
    },

    createTemplate(body: CreateExpenseTemplateRequest, idempotencyKey: string): Promise<ExpenseTemplate> {
      return jsonRequest<ExpenseTemplate>(`${path}/templates`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    updateTemplate(id: number, body: UpdateExpenseTemplateRequest): Promise<ExpenseTemplate> {
      return jsonRequest<ExpenseTemplate>(`${path}/templates/${id}`, "PATCH", body);
    },

    confirmRecurringTemplate(id: number, body: RecurringTemplateActionRequest, idempotencyKey: string) {
      return jsonRequest<ConfirmRecurringTemplateResponse>(`${path}/templates/${id}/confirm`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    skipRecurringTemplate(id: number, body: SkipRecurringTemplateRequest) {
      return jsonRequest<ExpenseTemplate>(`${path}/templates/${id}/skip`, "POST", body);
    },

    deleteTemplate(id: number): Promise<void> {
      return request<void>(`${path}/templates/${id}`, { method: "DELETE" });
    },
  };
}
