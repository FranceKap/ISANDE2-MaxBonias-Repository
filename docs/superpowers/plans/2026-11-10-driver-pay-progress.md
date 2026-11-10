# SDD ledger — plan: docs/superpowers/plans/2026-11-10-driver-pay.md

Execution authorized by user's “go for it” after design approval. Native inline execution; one fresh review at completion. Existing checkout retained per desktop instructions; use a feature branch.

Pre-flight: Tasks 2 and 3 consume Task 1 RPC and table/view contracts; Task 3 also consumes Task 2 shared UI helpers. Names and payloads agree.

Task 1: in progress.

Task 1 baseline: 13 tests RED (missing migration), then 13/13 GREEN in PGlite PostgreSQL. Initial fixture lacked service_role; corrected simulated Supabase role. Fingerprint comparison initially treated numeric 0 and 0.00 differently; normalized adjustment precision and verified immediate payment now succeeds.

Ruling: finalize a period after its first payment, protecting the entire pay run. Pending drivers must be fresh before the first payment; later implementation/tests will cover this. Existing policy snapshots remain unchanged even when all trips are moved/cancelled.

Task 1: complete — 20 database tests cover exact pay, snapshots, direct-write and helper grants, legacy preservation, stale amounts/adjustments/new drivers and idempotent create/payment. Whole-period freshness regression was RED then GREEN; duplicate create regression was RED then GREEN.

Task 2: complete — trip forms persist to PostgreSQL and reload; edits/cancellation, errors, text rendering and formula-safe CSV verified. Test adapter now serializes PostgreSQL date values like Supabase JSON, fixing a fixture mismatch rather than changing app date handling.

Task 3: in progress — payroll generation, selection, payment/reload, access errors and export pass with the real database. Hosted application is blocked: no .env, management credentials, database CLI, or database connector. Native browser access stopped because the computer-use tool could not identify the browser URL with confidence; no UI/database changes were attempted.

Final review: fresh reviewer identified eight critical/important gaps. Fixed each with RED→GREEN regression tests: reviewed payment version/amount; negative-net whole-period guard; removal of unadjusted zero-work records; future completed work/period checks using Manila date; related-table grants protecting FK history and paid adjustments; create retry payload conflicts; committed-payment/reload failure invalidation; explicit legacy period markers and unclassified-trip rejection. Fixture now includes actual Supabase-style default table grants. No critical/important finding was declined. Removed stale sample pay-period subtitle as straightforward text correction.

Ruling: simulated clock is fixed only inside the isolated test database by replacing the internal date function, retaining deterministic future-policy tests while production always uses statement_timestamp in Asia/Manila. No runtime test switches were added.

Final review boundaries: hosted deployment, true concurrent PostgreSQL connections and statutory coverage beyond the approved ordinary-day rules are unverified. These are documented limits rather than completion claims.

Task 3: complete — 39/39 tests pass; all updated page scripts pass syntax checks. Self-contained HTTP smoke check served both pages and all three scripts with 200; missing Supabase configuration correctly returns 503. Initial separate sandbox/host localhost attempts failed EACCES/timeout; running the test server and requests in the same approved process passed. Test server was stopped afterward.

## Hosted deployment — November 10, 2026

User connected Supabase and asked to retry. Confirmed healthy project MaxBonias (`zthgjppxrhpcxwfxkwcf`), PostgreSQL 17, with the expected first four migrations. Applied the reviewed 0005 SQL through Supabase apply_migration as `20261110103147_driver_pay`. Verified saved rates, RLS on the two new tables, staff RPC execute permission, and denied anonymous RPC/direct authenticated trip updates.

Confirmed existing data preservation by comparing before/after row hashes: all 23 trips and 8 payroll records match, normalizing only the widened numeric rate precision when hashing trips. Existing period is explicitly legacy. A rolled-back authenticated-staff transaction verified local nine-hour pay 872.97, outside nine-hour/150-km guarantee 960.27, generated base pay 960.27, and direct-update denial. Rollback left no new workday/trip/payroll test records. Identity sequences can advance during rolled-back database checks.

Created ignored local .env using the project's active publishable key and existing single admin profile email. No password or service-role key was retrieved or written. Verified local /api/supabase-config returns 200 for the intended project, and the hosted REST endpoint is reachable with no policy rows visible anonymously. The first REST smoke expectation wrongly required 401/403; corrected it to also accept the normal RLS-filtered 200/empty array. Latest npm test: 39/39 passed before deployment. Interactive admin sign-in and multi-connection concurrency remain untested.

Security advisors: baseline and post-deployment both flag an existing public `rls_auto_enable` event-trigger function and disabled leaked-password protection; these were not changed. The authenticated SECURITY DEFINER notices for staff helpers and the three new RPCs are intentional: RPCs require staff authorization internally and all browser direct financial writes/internal helper execution are restricted. No new anonymous privileged RPC was exposed.
