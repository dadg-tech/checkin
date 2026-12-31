import { t } from "./i18n.ts";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const allowedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export const statementMessage = t("ReceiptFilePicker.thisIsABankStatementUploadItUnder");

export async function inspectDocument(file: File, onPages?: (count: number) => void) {
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name) && await file.slice(0, 5).text() !== "%PDF-") return "other";
  const { inspectReceiptPdf } = await import("./bank-pdf.ts");
  return inspectReceiptPdf(new Uint8Array(await file.arrayBuffer()), onPages);
}

export async function orderFileError(file: File, onPages?: (count: number) => void) {
  const invalid = attachmentError(file);
  if (invalid) return invalid;
  try {
    return await inspectDocument(file, onPages) === "statement" ? statementMessage : "";
  } catch {
    return t("ReceiptFilePicker.couldNotCheckTheFileChooseItAgain");
  }
}

export function attachmentError(file: File) {
  if (/выписк|vypisk|statement|история.?операц|реестр.?операц/i.test(file.name)) {
    return statementMessage;
  }
  if (file.type && !allowedTypes.includes(file.type)) {
    return t("ReceiptFilePicker.unsupportedFormatChooseAPhotoOrPDF");
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return t("ReceiptFilePicker.fileExceeds10MBChooseASmallerFile");
  }
  return file.size === 0 ? t("ReceiptFilePicker.emptyFileChooseAnotherFileOrTakeA") : "";
}
