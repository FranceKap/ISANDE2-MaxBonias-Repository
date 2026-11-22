# Supabase Driver Pay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Save trips and generate accurate daily driver pay and persistent payroll through Supabase.

**Architecture:** PostgreSQL owns calculations, effective-dated daily policy snapshots, locking and authorization. Vanilla JavaScript pages call authenticated RPCs and render saved records. Test migrations in an isolated PostgreSQL-compatible runtime and exercise the actual page scripts against a DOM with an external-service adapter.

**Tech Stack:** Supabase PostgreSQL/Auth, browser JavaScript, Node test runner, PGlite and jsdom as development-only test dependencies.

**Spec:** docs/superpowers/specs/2026-11-10-driver-pay-design.md

## Global Constraints

- New policy starts November 10, 2026; preserve historical records and rates.
- PHP 94.375/hour, PHP 4/km, eight regular hours, 1.25 overtime multiplier, 10% outside premium.
- Daily totals per driver/Philippine date; mixed-day proportional guarantee; round final daily pay only.
- Ordinary daytime workdays only; multi-day trips entered separately per day; no new framework or browser secrets.

## Review Focus

- Direct REST mutations must not bypass calculated pay, paid locks or period integrity.
- Adding, editing, moving or cancelling a trip must invalidate pending payroll; stale payment must fail.
- Empty completed workdays must remove stale pending driver payroll while preserving manual adjustments.
- Failed requests, rapid repeated submissions and missing staff profiles must show errors without fake data or duplicate payments.
- Mixed days, policy updates and many fractional trips must retain daily precision and a single guarantee.

### Task 1: Database contracts and transactional calculations

**Files:** create supabase/migrations/20261110103147_driver_pay.sql, tests/database.test.mjs, tests/helpers/database.mjs; modify package.json and .gitignore for test dependencies.

**Interfaces:** authenticated RPCs `save_driver_trip(p_trip jsonb) -> bigint`, `generate_driver_payroll(p_start date,p_end date) -> bigint`, `pay_driver_payroll(p_record_id bigint,p_expected_version uuid,p_expected_net numeric) -> void`; read-only `driver_daily_pay` view. Trip payload includes optional id/entry_key, driver_id, trip_date, origin, destination, destination_area, distance_km, hours, status. Existing tables remain readable by staff. New `driver_pay_policies` and `driver_workdays` hold effective policies and daily snapshots.

- [x] Write database integration tests against migrations 0001–0005 using simulated Supabase auth roles; nine local hours = 872.97, 150 outside km = 960.27, 300 km = 1200, mixed 4 local + 5 outside hours/100 km = 921.47, two outside trips share one guarantee.
- [x] Run `node --test tests/database.test.mjs`; expect missing 0005 migration failure.
- [x] Implement precision migration, daily formula, snapshot creation, explicit new trip classification, authenticated RPC-only writes and transactional locking. Serialize financial writes using one transaction advisory lock for this small single-admin app; reject >24 hours, invalid completed work, missing policies, old-policy edits, finalized/paid period edits, backwards/missing dates, overlapping periods, and unauthorized calls.
- [x] Test generation, stale payment after changed inputs/adjustments, changed driver/date, paid locks, history, cancelled work, duplicate requests and direct writes; policy changes must not alter existing snapshots.
- [x] Run `node --test tests/database.test.mjs`; expect all pass, then record evidence.

### Task 2: Saved trip entry and daily breakdown

**Files:** create public/assets/js/data-ui.js, public/assets/js/trips.js, tests/pages.test.mjs; modify public/pages/trips_log.html and public/assets/css/dashboard.css.

**Interfaces:** `window.FleetDataUI` provides requireClient, currency, message, cell and CSV helpers; trips.js loads drivers/trips/daily pay and calls save_driver_trip. Treat numeric/date inputs as data, render text with textContent, and label raw trip earnings separately from final daily pay.

- [x] Write page tests for load without samples, save/reload, outside/local classification, edit/cancel, failure retention, daily breakdown and escaped CSV; run `node --test tests/pages.test.mjs` and observe missing behavior.
- [x] Replace sample rows and inline editing scripts with an accessible form, status region and daily breakdown. Retain existing navigation, search and CSV export. Populate drivers from Supabase; show precise policy summary and ordinary-day limitation; require daily entries for multi-day work.
- [x] Implement read/write requests, pending-state controls, validation and reload from database. Display historical trips read-only; display backend errors visibly.
- [x] Run `node --test tests/pages.test.mjs`; expect trip tests pass.

### Task 3: Persistent payroll and deployment documentation

**Files:** modify public/assets/js/payroll.js, public/pages/payroll.html, README.md; extend tests/pages.test.mjs and tests/database.test.mjs.

**Interfaces:** payroll loads `payroll_periods` and joined saved payroll_records; invokes generation and payment RPCs from Task 1. `source_fingerprint` guards pending records against stale totals/adjustments.

- [x] Add failing page tests for period selection, generation, payment persisted on reload, empty/error states, currency cents and CSV totals.
- [x] Replace sample periods/rows with saved data, date inputs, Generate/Refresh control, status messaging and RPC payment. Keep search, filters, summaries and export; disable conflicting controls during mutations.
- [x] Document migration order, verified rates, effective dates, staff profile requirements, ordinary-day scope and missing management-connection deployment steps. Never expose credentials or claim hosted deployment without evidence.
- [x] Run `npm test`, syntax checks and `git diff --check`; review source with a fresh code reviewer and fix important findings with regression tests.

## Execution record

User approved the design and instructed “go for it”; execute inline in the existing checkout on a feature branch. Preserve uncommitted design files. No additional execution-method approval is needed. Do not merge or deploy without verifying the target and available access. Track test results and material implementation decisions in docs/superpowers/plans/2026-11-10-driver-pay-progress.md.
