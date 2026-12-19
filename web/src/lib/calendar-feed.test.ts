import assert from "node:assert/strict";
import test from "node:test";
import type { CalendarFeedResponse } from "@shared/types";
import {
  applyCalendarFeedCreated,
  applyCalendarFeedRevoked,
  buildCalendarFeedUrls,
  CALENDAR_FEED_CATEGORIES,
  DEFAULT_CALENDAR_FEED_FILTERS,
  toggleCalendarFeedDraft,
  toggleCalendarFeedFilter,
} from "./calendar-feed.ts";

test("buildCalendarFeedUrls normalizes origin and path for https", () => {
  assert.deepEqual(buildCalendarFeedUrls("https://checkin.example.com", "/cal/token.ics"), {
    httpsUrl: "https://checkin.example.com/cal/token.ics",
    webcalUrl: "webcal://checkin.example.com/cal/token.ics",
  });
  assert.deepEqual(buildCalendarFeedUrls("https://checkin.example.com/", "/cal/token.ics"), {
    httpsUrl: "https://checkin.example.com/cal/token.ics",
    webcalUrl: "webcal://checkin.example.com/cal/token.ics",
  });
  assert.deepEqual(buildCalendarFeedUrls("https://checkin.example.com", "cal/token.ics"), {
    httpsUrl: "https://checkin.example.com/cal/token.ics",
    webcalUrl: "webcal://checkin.example.com/cal/token.ics",
  });
});

test("buildCalendarFeedUrls handles http origin and trailing slashes", () => {
  assert.deepEqual(buildCalendarFeedUrls("http://localhost:3000/", "cal/abc.ics"), {
    httpsUrl: "http://localhost:3000/cal/abc.ics",
    webcalUrl: "webcal://localhost:3000/cal/abc.ics",
  });
  assert.deepEqual(buildCalendarFeedUrls("https://checkin.example.com///", "/cal/abc.ics"), {
    httpsUrl: "https://checkin.example.com/cal/abc.ics",
    webcalUrl: "webcal://checkin.example.com/cal/abc.ics",
  });
});

test("each calendar feed category can be toggled independently from the default filters", () => {
  const source = { ...DEFAULT_CALENDAR_FEED_FILTERS };
  assert.deepEqual(CALENDAR_FEED_CATEGORIES.find(({ key }) => key === "includeTax"), {
    key: "includeTax",
    label: "Транспортный налог (1 декабря)",
  });
  assert.equal(source.includeTax, true);
  const keys = CALENDAR_FEED_CATEGORIES.map(({ key }) => key);
  assert.deepEqual(keys.toSorted(), Object.keys(source).toSorted());
  for (const key of keys) {
    assert.equal(source[key], true);
    const next = toggleCalendarFeedFilter(source, key);
    assert.deepEqual(next, { ...DEFAULT_CALENDAR_FEED_FILTERS, [key]: false });
    assert.deepEqual(toggleCalendarFeedFilter(next, key), DEFAULT_CALENDAR_FEED_FILTERS);
  }
  assert.deepEqual(source, DEFAULT_CALENDAR_FEED_FILTERS);
});

test("toggleCalendarFeedDraft updates local draft when inactive and requests persist when active", () => {
  const inactive = {
    active: false,
    filters: { ...DEFAULT_CALENDAR_FEED_FILTERS },
    issuedPath: "",
  };
  const inactiveToggle = toggleCalendarFeedDraft(inactive, "includeTax");
  assert.equal(inactiveToggle.persist, false);
  assert.equal(inactiveToggle.state.active, false);
  assert.equal(inactiveToggle.state.filters.includeTax, false);

  const active = {
    active: true,
    filters: { ...DEFAULT_CALENDAR_FEED_FILTERS },
    issuedPath: "/cal/token.ics",
  };
  const activeToggle = toggleCalendarFeedDraft(active, "includeTax");
  assert.equal(activeToggle.persist, true);
  assert.equal(activeToggle.state.filters.includeTax, false);
  assert.equal(activeToggle.state.issuedPath, "/cal/token.ics");
});

test("applyCalendarFeedCreated stores path and state; revoke clears issued path", () => {
  const response: CalendarFeedResponse = {
    active: true,
    carId: null,
    filters: {
      includeMaintenance: true,
      includeInsurance: false,
      includeWarranties: true,
      includeTires: false,
      includeTax: false,
    },
    createdAt: "2026-12-16T10:00:00Z",
    updatedAt: "2026-12-16T10:00:00Z",
    path: "/cal/new-token.ics",
  };
  const created = applyCalendarFeedCreated(
    { active: false, filters: { ...DEFAULT_CALENDAR_FEED_FILTERS }, issuedPath: "" },
    response,
  );
  assert.equal(created.active, true);
  assert.equal(created.issuedPath, "/cal/new-token.ics");
  assert.deepEqual(created.filters, response.filters);

  const revoked = applyCalendarFeedRevoked(created);
  assert.equal(revoked.active, false);
  assert.equal(revoked.issuedPath, "");
  assert.deepEqual(revoked.filters, response.filters);

  const legacyPartial = applyCalendarFeedCreated(
    { active: false, filters: { ...DEFAULT_CALENDAR_FEED_FILTERS }, issuedPath: "" },
    {
      ...response,
      filters: {
        includeMaintenance: true,
        includeInsurance: false,
        includeWarranties: true,
        includeTires: false,
      } as CalendarFeedResponse["filters"],
    },
  );
  assert.equal(legacyPartial.filters.includeTax, true);
});

test("English subscriptions carry a language hint for both calendar clients", () => {
  assert.deepEqual(buildCalendarFeedUrls("https://checkin.example.com", "/cal/key.ics", "en"), {
    httpsUrl: "https://checkin.example.com/cal/key.ics?lang=en",
    webcalUrl: "webcal://checkin.example.com/cal/key.ics?lang=en",
  });
});
