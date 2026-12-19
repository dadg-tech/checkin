import type { BankEntry, BankSource, ExpenseCategory } from "@shared/types";

export interface BankRow {
  date: string;
  time?: string;
  amountKopecks: number;
  merchant: string;
  mcc?: string;
  categoryHint?: string;
  reference?: string;
  direction: "debit" | "refund";
}

export interface BankStatement {
  bank: BankSource;
  rows: BankRow[];
  totalRows: number;
  skipped: number;
  warnings: string[];
}

export interface BankCandidate {
  row: BankRow;
  fingerprint: string;
  merchant: string;
  category?: ExpenseCategory;
  state: "new" | "review" | "matched" | "changed" | "duplicate" | "other" | "refund";
  existing?: BankEntry;
  autoLink?: boolean;
  reason?: string;
}
