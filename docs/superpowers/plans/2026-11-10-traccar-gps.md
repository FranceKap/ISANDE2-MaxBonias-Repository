# Traccar GPS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development for independent receiver/UI tasks and native implementation for database/integration. Follow tests-first steps and record progress in the accompanying ledger.

**Goal:** Receive Traccar phone updates through a hosted authenticated endpoint and show truck locations/history in the existing app.

**Architecture:** PostgreSQL owns enrollment, credentials, assignments, ingestion ordering, throttling and retention. A dependency-free Deno Edge Function parses Traccar requests and calls a service-role-only ingestion RPC. Existing vanilla pages manage trucks and display a Leaflet map with 15-second polling.

**Tech stack:** Supabase PostgreSQL 17/Edge Functions, vanilla browser JS, pinned Leaflet 1.9.4, Node tests, PGlite/pgcrypto, jsdom.

**Spec:** docs/superpowers/specs/2026-11-10-traccar-gps-design.md (approved).

## Global constraints

- Private 256-bit device tokens; hashes only in private schema; no secrets in browser storage/logs/source.
- Admin-only enrollment and assignment; staff-only location reads; service-only ingestion.
- 30-day GPS retention, five-minute freshness, 120 uploads/device/minute, 16 KiB body limit.
- Preserve payroll, existing data and the running local project. No mobile app or automatic GPS payroll.
- Support old/new Traccar GET/form POST, documented units, offline replay and assignment boundaries.

## Shared contracts

### Database

`public.trucks`: id bigint, plate_number text (normalized unique), name text, is_active boolean, created_at timestamptz.

`public.gps_devices`: id bigint, identifier text unique (Traccar device identifier), label text, truck_id bigint, driver_id bigint nullable, enabled boolean, assignment_id bigint, created_at/updated_at timestamptz. No token/hash column is exposed here.

`public.gps_truck_status` security-invoker view: truck_id, plate_number, name, is_active, device_id, identifier, device_label, device_enabled, assigned_driver_id, driver_name, current_epoch_id, latest_epoch_id, latitude, longitude, recorded_at, received_at, speed_kmh, bearing, accuracy_m, battery_percent, tracking_status ('never_reported','recent','stale','disabled'). Assignment mismatch is stale; recent requires both timestamps within five minutes and a current matching assignment. Current positions are independent of retained history.

RPCs:

- `gps_save_truck(p_truck jsonb) -> bigint`: optional id plus plate_number/name/is_active; admin only.
- `gps_pair_device(p_device jsonb) -> jsonb`: optional device_id (existing row for rotation/reassignment), identifier,label,truck_id,driver_id nullable. Admin only. Returns `{device_id,epoch_id,token}` with the token once; assigns/enables device, rotates credential and closes prior epoch transactionally. Reject conflicting active truck assignments; do not silently steal a truck.
- `gps_disable_device(p_device_id bigint) -> void`: admin only; closes epoch/revokes uploads.
- `gps_ingest(p_identifier text,p_token text,p_fix jsonb) -> jsonb`: service_role only, database repeats token/device auth. Normalized fix `{valid,recorded_at,latitude,longitude,speed_kmh,bearing,altitude_m,accuracy_m,battery_percent}`. Returns `{status:'saved'|'duplicate'|'ignored'|'unauthorized'|'rate_limited',retry_after?:number}`. No raw credentials/errors in responses. Invalid fix data raises SQLSTATE22xxx, Edge returns400. Authentication failure returns generic401 through Edge. Replayed pre-assignment/expired/validfalse fixes acknowledge ignored. Reject conflicting same-timestamp coordinates; retries with identical timestamp/coordinates are duplicate.
- `gps_get_route(p_truck_id bigint,p_date date,p_offset integer default0) -> jsonb`: staff only; Philippine date, ordered points in batches of500. Returns `{points:[{id,recorded_at,latitude,longitude,speed_kmh,bearing,accuracy_m,battery_percent}],total_count,next_offset:number|null}`. UI uses Load more for remaining points, clearly labels partial routes, and splits polylines across gaps >5minutes rather than inventing continuity.

Private schema stores secrets (SHA256 hashes) and per-device minute buckets. GPS mutations share one transaction advisory lock, sufficient for the small fleet and preventing assignment/ingestion races. Device timestamps must be in current epoch; latest position only advances by recorded_at. Truck disable prevents ingestion. Assignment history records driver/truck snapshots.

### Edge receiver

Files `supabase/functions/gps-ingest/protocol.mjs`, `handler.mjs`, `index.ts`, `deno.json`.

`createHandler({ingest}) -> async(Request)->Response`, where injected `ingest(identifier,token,fix)` returns the RPC data object or throws a sanitized error with optional SQL code. `index.ts` supplies a fetch-based REST RPC adapter using runtime SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; no npm/JSR dependencies required. Never log request URLs or errors containing payloads.

Server URL is projectURL + `/functions/v1/gps-ingest?token=<secret>`. Token may be URL query value while fix is in form body. Reject conflicting aliases/duplicate values, bad timestamps and unsupported media types. Speed defaults to knots (×1.852), supports explicitly documented unit names. Unknown telemetry ignored. Bound streamed body size, not only Content-Length. GET/query URL also bounded to16KiB. 200 for saved/duplicate/ignored,401 unauthorized,429 throttled with Retry-After,400/422 input,405 method,413 size,415 media,503 unexpected backend outage. Responses no-store and contain no secrets or position reflection.

### UI

New `public/pages/tracking.html` management/current/history page, `public/assets/js/gps-ui.js` shared browser utilities/map/polling, `public/assets/js/tracking.js`, `public/assets/js/gps-dashboard.js`, and `public/assets/css/tracking.css`. Modify dashboard.html tracker area, add a Trucks & GPS link. Do not edit payroll/trip files or shared data-ui helpers unnecessarily.

Use existing `FleetDataUI.requireClient/allRows/message/cell/today`. Supabase client has `supabaseUrl`; use it for Server URL after validating HTTPS/project origin. UI pairing URL displayed once, copyable, clearable; never storage. Admin controls use profiles.role; backend remains authoritative. Forms for create/disable truck, pair/rotate/reassign phone, disable phone. Show setup instructions. Route selection truck/date with bounded Load more. Recent state based on view plus browser clock aging; pause hidden polling, no overlap, explicit errors. Map failure leaves table usable. Library assets vendored under public/assets/vendor/leaflet, local JS/CSS URLs; OSM tiles with attribution, no bulk/prefetch.

## Review focus

- Credential rotation/reassignment cannot attach buffered fixes to the wrong truck or revive disabled devices.
- Invalid credentials, direct REST writes and default Supabase grants cannot bypass ingestion/secret access.
- Duplicate/out-of-order packets do not duplicate history or rewind markers; throttles remain effective across retries.
- Longitude/latitude zero, malformed dates, conflicting aliases and huge streaming bodies are correctly handled.
- UI retains errors, clears one-time secrets, does not show stale positions as live, and survives map/network failure.

## Task 1: Database/retention (root)

- [ ] Add tests/gps-database.test.mjs using real pgcrypto/PGlite and simulated Supabase defaults; watch tests fail before migration exists.
- [ ] Create migration using Supabase CLI migration new (discover CLI help first). Build tables, policies, views, RPCs and private cleanup function. Database tests load only GPS schema migration; a separate hosted migration enables pg_cron and schedules daily retention.
- [ ] Verify tokens stored hashed/private, admin/staff/anon roles, rotation/disable/epochs, conflicts, replay, stale/current view, boundary ranges, throttle and retention/latest separation. Re-run payroll suite.

## Task 2: Receiver (delegated independent task)

- [ ] Write tests/gps-endpoint.test.mjs, observe RED; implement parser/handler/entrypoint against the exact shared contract.
- [ ] Verify real Request/Response behavior for Traccar query/form fixtures, streaming limits, aliases/UTC formats/units, validfalse auth, sanitized errors and status mapping.
- [ ] Scoped read-only review after task completion; root integrates actual Postgres adapter for contract verification.

## Task 3: UI (delegated independent task)

- [ ] Write tests/gps-ui.test.mjs, observe RED, implement owned UI files and dashboard integration against exact contracts. Use own fixtures rather than editing existing test helpers owned by root.
- [ ] Verify enrollment, assignment/rotation/disable error paths, one-time credential display, list/map fallback, freshness and history pagination.
- [ ] Scoped read-only review after completion; root runs integrated UI/database tests and full suite.

## Task 4: Review and deployment (root)

- [ ] Fresh whole-change review, fix important findings with regression tests, full suite and syntax/diff checks.
- [ ] Inspect current remote migrations/functions, apply new GPS schema, enable/schedule approved30-day retention, deploy new gps-ingest with verify_jwt=false because internal device auth is mandatory.
- [ ] Verify HTTP missing/invalid token and real controlled credential through endpoint; controlled test fixture must be labeled and disabled after checks. Confirm existing trip/payroll hashes preserved.
- [ ] Update README with actual endpoint, pairing and phone setup, key handling, freshness/retention, runtime limitations and test evidence. Keep local server available for user review. Actual phone background delivery remains user's final device verification.
