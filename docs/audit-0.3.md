# Check-in 0.3 release audit

The baseline was v0.2.0. All checks used synthetic garages. Production usage and retention were not measured.

| Area | Finding | Release check |
| --- | --- | --- |
| First use | Document scanning appeared before the required car name. Manual expense entry was mostly below the fold on a 320 × 640 screen. | Enter only the car name. Save an expense without documents or mileage, reload and verify one stored record and the monthly total. |
| Offline reliability | A stale retry could recreate a deleted write. A UI refresh failure could make a committed write look unsuccessful. | Check queue identity and status in the IndexedDB transaction. Exercise response loss, reload, sign-out cancellation and retry. |
| Product analytics | The funnel lacked a time limit for the first useful action. | Compare registrations followed by a useful action within five minutes with eligible registrations. Exclude incomplete windows. Count useful activity on a later UTC day within 7, 14, 30 and 90 days. |
| Self-hosting | A healthy container could have no usable sign-in. Earlier recovery CI covered one release and no receipt files. | Check configuration before startup. Verify upgrades and encrypted recovery from 0.1 and 0.2 with an attached receipt. |
| Internationalization | Calendar controls, reauthentication and several date labels stayed in Russian after switching languages. | Exercise English calendar settings, access errors, link creation and revocation. Preserve Russian defaults. |

Admin analytics use the operator's existing SQLite events. The five-minute clock starts at account creation. Startup can provision the Telegram owner and allowlisted accounts before their first visit. This metric does not measure time from first sign-in. Personal-key users are non-admin. Empty groups and immature cohorts cannot establish a trend. Compare equivalent registration periods only after the return windows close.

Remaining work includes regional measurement units, base currencies, localized calendar event content and more complete offline history. See the [roadmap](../ROADMAP.md).
