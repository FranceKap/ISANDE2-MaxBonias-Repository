# SDD ledger — plan: docs/superpowers/plans/2026-11-10-traccar-gps.md

Approved design; execute continuously without another method/plan approval. Reuse codex/driver-pay checkout and preserve all earlier work.

| Tasks | Shared file/interface | Preflight finding |
| --- | --- | --- |
|1/2|gps_ingest normalizedfix and status contract|Names/types and units agree; receiver independent through injected ingest.|
|1/3|public metadata/status and admin/route RPCs|Named parameters fixed in plan; UI tests own fixtures, integration checked by root.|
|2/3|Server URL/device identifier|URLtoken and separate Traccaridentifier agree.|
|1|Test scope/migration|PGlite supports real pgcrypto; pg_cron schedule separately tested on hosted Supabase.|
|2|Test/implementation|Node Request/Response and dependency-free Deno entrypoint agree.|
|3|Test/implementation|Leaflet is optional for usable table; map assets vendored, tests can exercise fallback.|
|4|Deployment|User approved hosted endpoint and30-day retention. No paid project or tier authorized.|

Ruling: use one GPS mutation advisory lock for small fleet reliability, independent of existing payroll lock. Cost if scale exceeds this assumption: ingestion throughput may require a later per-device locking redesign.

Tasks1–3: in progress.

Task1 RED:17 tests failed on absent GPS tables. GREEN:17/17 on schema implementation using real pgcrypto and existing Supabase-style default privileges. CLI generated schema migration20261110104936_truck_gps.sql and separate scheduler migration20261110105401_truck_gps_retention.sql; no hosted changes yet.

Task1 scoped review: fixed six important issues. Sample all effective epoch/receipt times after the transaction lock; return invalid-status instead of raising so rejected authenticated fixes retain rate counts; revoke GPS identity sequence access; preserve prior eligible marker under small future skew and omit future route points; freeze route inserts with snapshot_id/as_of; remove invalid offset cap. Regression tests observed RED then21/21 GREEN. Clock sampling placement was corrected by inspection; true multi-connection queue timing is still untested.

Ruling: route RPC gains optional p_snapshot_id/p_as_of parameters and response snapshot_id/as_of, maintaining the original offset contract while preventing offline replay from shifting pages. Cost if wrong: route reload required; no writes or payroll effects.

Ruling: credential goes in the Server URL path, retaining query-token compatibility. Primary legacy iOS code replaces the whole query but preserves the path; Android and current SDK preserve path too. Cost if wrong: phone reports fail until URL corrected; token auth remains mandatory. Never log the full URL.

Receiver review: legacy empty-body POST/queryfix and current no-coordinate heartbeats require compatibility fixes. Implementer is adding tests and support, preserving authentication for ignored heartbeats and rejecting partial/malformed positions. Optional JSON is intentionally rejected415.

Leaflet1.9.4 installed exactly and vendored locally with license. OSM tiles requested only as needed and attributed. CLI cache ignored; existing payroll work preserved.

User explicitly requested stopping further checks and pushing to GitHub to conserve tokens. Extra review/testing halted. Last completed full suite:147/147 passed; subsequent receiver compatibility edits are documented by implementer. UI20 tests and scoped syntax checks passed. Hosted GPS deployment/physical phone verification will be reported separately rather than inferred from local tests.
