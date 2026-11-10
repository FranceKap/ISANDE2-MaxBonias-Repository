# Supabase driver pay design

## Intent and agreed rules

Replace sample trip and payroll data with authenticated Supabase records and daily calculations. The user selected a database-connected implementation rather than updating sample screens.

- Local destinations: PHP 755 per eight working hours, or PHP 94.375 per hour; ordinary-day hours over eight use a 1.25 multiplier.
- Destinations outside Metro Manila: PHP 4 per kilometre of the entire trip. The distance rate and a 10% premium are company settings, not statutory kilometre rates.
- Nine actual working hours produce PHP 872.97 local pay, or an outside time-based guarantee of PHP 960.27.
- Pay is calculated per driver and Philippine calendar workday, not per trip. Round final daily amounts to centavos, retaining exact intermediate values.
- Preserve existing historical rates and payroll; new policy starts November 10, 2026 (implementation choice). Historical sample records are not rewritten to use current wages.

## Approaches

1. Update sample screens: smaller change but no reliable persistence or payroll history.
2. Supabase-backed trips, daily calculation, and payroll: selected by the user because entries and payments must persist. Keep the existing vanilla JavaScript pages and Supabase Auth/RLS.

## Scope and user workflow

Trips page loads saved trips and offers an add/edit form: driver, work date, origin, destination, destination area (Metro Manila or outside), entire trip distance, actual working hours, and status. Area is an explicit selection rather than a guess from free text. Pay basis follows the area and cannot be freely edited. Split a multi-day journey into daily entries with that day's distance and hours; show this instruction in the form.

Display trip earnings before daily adjustments and a separate daily breakdown for each driver/date: hours, regular pay, overtime, distance earnings, guarantee top-up, and final pay. Do not label raw trip earnings as final payroll.

Payroll page offers a date-range selector, generates or refreshes pending payroll using completed trips, displays saved totals and existing allowances/deductions, exports CSV, and saves Mark Paid to Supabase. Do not generate overlapping payroll periods. Paid records and trips included in a finalized/paid period are protected against changes. No silent fallback to sample data on errors. Show loading, empty and error states; prevent duplicate submissions.

Driver profile/roster redesign and automatic statutory deduction calculations are outside this change. Existing allowance and deduction amounts are preserved on recalculation; a full adjustments editor is separate work.

## Daily calculation details (implementation proposals)

Let H be total completed working hours per driver/date, L local hours, O outside hours, K outside kilometres, R the day's snapshotted regular hourly rate, and D its distance rate.

Regular time-based entitlement T = min(H,8)*R + max(H-8,0)*R*1.25.

- Local-only day: final pay = T.
- Outside-only day: final pay = max(K*D, T*1.10).
- Mixed day: allocate T in proportion to hours: local share = T*L/H; outside time share = T*O/H. Final pay = local share + max(K*D, outside time share*1.10). This avoids paying two whole-day guarantees. Proportional allocation is the proposed policy for mixed days, which the user has not specifically chosen.

Use actual hours for short/long days rather than granting nine hours to each trip. Require positive hours for completed work, positive distance for outside work, and at most 24 total recorded working hours per driver/date. Trips with scheduled, in-progress, or cancelled status do not earn payroll. No hours means no guarantee. Rates must exist for the date; no current-rate fallback for missing historical policy.

Use one policy snapshot per driver/date so all trips use the same daily rates. Changing rate settings affects future workdays only; editing trips on an existing unpaid workday retains its policy snapshot.

## Database and security

Add a forward migration; do not edit old migrations. Widen rate precision to retain 94.375 exactly. Add effective-dated policy records (hourly rate, distance rate, regular hours, overtime multiplier, outside premium), daily snapshots, and explicit destination area for new-policy trips. Preserve legacy trips as legacy rather than infer their area from inconsistent sample pay bases.

Use transactional database functions for saving trips, calculating daily totals, generating payroll and marking paid. Compute amounts on the database, not from browser-submitted totals. Use authenticated staff checks and existing profile roles, restricted function grants, fixed search paths, and RLS. Protect invariant fields and paid records against direct table writes as well as RPC calls. Serialize conflicting saves/generation/payment for a driver/workday or period to prevent duplicate guarantees, overlapping payroll and stale payouts. Recalculating a period replaces computed totals but preserves its allowances/deductions. Reject payment if underlying pending totals have changed; require regeneration first.

For historical periods, preserve saved records; do not recalculate legacy sample trips using the new policy. Show existing saved historical payroll read-only except for an authorized pending-to-paid action. New generation is restricted to dates on/after the new policy start.

Keep the browser on the publishable/anon key and signed-in session. Never expose a service-role key. If the admin has no staff profile, show an actionable access error rather than inventing a role.

## Boundaries and deployment

These formulas cover ordinary daytime workdays. Holiday/rest-day premiums and night differential are not implemented in this scope; the UI must identify this limitation rather than claim comprehensive statutory payroll compliance.

Prepare the migration and apply it to the connected Supabase project if an authenticated database management connection is available. Browser configuration alone is insufficient for schema changes. If no such connection exists, deliver the exact migration and application instructions and report live deployment as outstanding. Do not claim that local code changes update the hosted schema.

## Verification

Test exact local nine-hour pay, outside distances below/above the guarantee, fractional hours, mixed days, multiple trips sharing one guarantee, daily overtime, rounding, invalid input and cancelled trips. Exercise database authorization, historical protection, paid-period locks, overlapping periods and conflicting mutations against a local/test PostgreSQL database when available. Verify page loading, form save/reload, error handling, period generation, persisted payment and CSV against an available Supabase test connection. Report which integration checks cannot run without a database connection.

## Calls left to implementation

Keep existing visual styling; use accessible labeled forms and precise currency display. Add focused tests for money calculations and database invariants. No new framework is needed. Document migration order, policy start date and how to add future rates.
