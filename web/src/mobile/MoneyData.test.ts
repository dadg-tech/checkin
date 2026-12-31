import assert from "node:assert/strict";
import test from "node:test";
import { formatLedgerFlow, signedMoneyAmount } from "./MoneyData.ts";

test("ledger flow labels outflows, both refund formats, and zero without negative zero", () => {
  const flow = (expense: Parameters<typeof signedMoneyAmount>[0]) => formatLedgerFlow(signedMoneyAmount(expense), "RUB");
  assert.match(flow({ amountKopecks: 95000 }), /^−950\s₽$/);
  assert.match(flow({ amountKopecks: 95000, isRefund: true }), /^\+950\s₽$/);
  assert.match(flow({ amountKopecks: -95000, refundOfExpenseId: 7 }), /^\+950\s₽$/);
  assert.match(flow({ amountKopecks: 0, isRefund: true }), /^0\s₽$/);
});
