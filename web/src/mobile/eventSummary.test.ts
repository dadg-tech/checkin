import assert from "node:assert/strict";
import test from "node:test";
import { language } from "../lib/i18n.ts";
import { documentSummary, mostUrgent, newNotification, type EventTiming } from "./eventSummary.ts";

const parked: EventTiming = { key: "parking:2", urgency: "activity" };
const service: EventTiming = { key: "maintenance:3", urgency: "due_soon", days: null };
const policy: EventTiming = { key: "expiry:osago:2026-12-17", urgency: "due_soon", days: 5 };
const overdue: EventTiming = { key: "maintenance:4", urgency: "overdue" };
const issue: EventTiming = { key: "issue:5", urgency: "high" };

test("the drawer picks the most urgent active item without changing the full list", () => {
  const rows = [parked, service, policy];
  assert.equal(mostUrgent([]), undefined);
  assert.equal(mostUrgent(rows), policy);
  assert.equal(mostUrgent([...rows, { ...policy, days: 1 }])?.days, 1);
  assert.equal(mostUrgent([...rows, overdue]), overdue);
  assert.equal(mostUrgent([...rows, overdue, issue]), issue);
  assert.deepEqual(rows, [parked, service, policy]);
});

test("initial load, read changes and repeated occurrences do not replay a preview", () => {
  const rows = [parked, issue, policy];
  const unread = new Set(rows.map(event => event.key));
  assert.equal(newNotification(rows, null, unread), undefined);
  assert.equal(newNotification(rows, new Set(unread), unread), undefined);
  assert.equal(newNotification(rows, new Set(), new Set()), undefined);
  assert.equal(newNotification(rows, new Set([issue.key]), unread), policy);
  assert.equal(newNotification([...rows, overdue], new Set(unread), new Set([overdue.key])), overdue);
});

test("document summaries distinguish today, expired documents and future deadlines", () => {
  assert.equal(documentSummary("osago", 5), language === "ru" ? "ОСАГО истекает через 5 дней" : "OSAGO expires in 5 days");
  assert.equal(documentSummary("osago", 0), language === "ru" ? "ОСАГО истекает сегодня" : "OSAGO expires today");
  assert.equal(documentSummary("license", -1), language === "ru" ? "Водительские права просрочены" : "Driver’s license expired");
});
