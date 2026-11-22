# ISANDE2-MaxBonias-Repository
Trucking Tracker Software Repository for ISANDE2

## Phone GPS tracking

Open **Trucks & GPS** from the dashboard to register a truck, enroll the device identifier shown in Traccar Client, and assign its driver. The page shows a private Server URL once; enter it in **Traccar Client**, grant background location access, enable offline buffering and start reporting. Rotation invalidates the old URL. Keep the complete URL private.

The receiver uses `https://zthgjppxrhpcxwfxkwcf.supabase.co/functions/v1/gps-ingest/<device-token>`. It accepts Traccar GET/form POST and uses device credentials rather than an admin login. Truck locations refresh every 15 seconds while the page is visible; fixes older than five minutes are stale. Route history uses Philippine calendar dates, pagination and visible gaps. GPS history is retained for 30 days; payroll is calculated separately.

Deployment requires the two timestamped `truck_gps` migrations and the `gps-ingest` Edge Function. Its gateway JWT check is disabled only because the function/database enforce per-device authentication. The local `supabase/config.toml` records this setting. The hosted deployment status is recorded in the GPS progress document. Actual phone/background delivery must be verified on the installed client.

## Project structure

```text
.env                Server-only environment variables (never public)
public/             Files served to the browser
  index.html         Login entry page
  pages/             Application pages (dashboard, trips, drivers, payroll)
  assets/css/        Page stylesheets
  assets/js/         Browser scripts
server/              Local development server and configuration endpoint
config/ide/          IDE-specific project metadata
```

## Local development

Run `npm run dev`, then open `http://127.0.0.1:3000`. The local server serves the `public` folder and makes the browser-safe Supabase configuration available to the front end.

## Supabase configuration

Keep the real values in the root `.env` file, using `.env.example` as the template. `SUPABASE_URL` should be the project base URL (`https://your-project-ref.supabase.co`); the local server also safely normalizes an existing URL ending in `/rest/v1`. This project supports `SUPABASE_PUBLISHABLE_KEY` (preferred) and the existing legacy `SUPABASE_ANON_KEY`.

Never add `SUPABASE_SERVICE_ROLE_KEY` or any secret key to the browser, `public/`, or this repository. Configure Row Level Security policies for every database table before querying it from the app.

## Staff sign-in and access

This app has no public sign-up. Keep **Allow new users to sign up** disabled in the Supabase project's Authentication settings.

Access is decided by an **active staff profile** in the database (the same rule row-level security enforces), not by an email in `.env`:

1. Create the person's login in Supabase Dashboard under **Authentication > Users > Add user**.
2. An admin opens **Staff** in the app sidebar and grants access to that email as **Admin**, **Manager** or **Finance**.
3. Revoking access deactivates the profile; it is never deleted, so past trips and payments keep their attribution.

Only admins see the Staff page and delete buttons, and the database rejects non-admin changes regardless. The first admin profile is created by `20251106000400_admin_profile.sql`. Never put passwords in source control or `.env`.

## Supabase driver pay and payroll

The Trips and Payroll pages read saved Supabase data. Trips are created/edited through `save_driver_trip`; payroll generation uses `generate_driver_payroll`; Mark Paid calls `pay_driver_payroll`. These functions validate staff access and calculate money in PostgreSQL. They record payout status; they do not transfer money to a driver.

### Apply the database migrations

Use the SQL Editor in the **intended Supabase project**. Apply migrations in numerical order, once each, if they have not already been applied:

1. `supabase/migrations/20251106000100_init_schema.sql`: base tables, RLS and staff helpers.
2. `supabase/migrations/20251106000200_seed_payroll_demo.sql`: **optional demonstration data**, including historical trips/payroll. Skip this on a production database that should start empty.
3. `supabase/migrations/20251106000300_harden_helper_function_grants.sql`: helper permissions.
4. `supabase/migrations/20251106000400_admin_profile.sql`: links the original sample admin email. For another admin email, use the profile-link SQL below instead.
5. `supabase/migrations/20261110103147_driver_pay.sql`: exact rate precision, effective-dated policies, daily snapshots, daily pay view and financial RPCs.

For a database that already has migrations 0001–0004, run **only 0005**. It preserves existing trips, payroll, allowances and deductions. It replaces direct browser writes to financial tables with validated RPCs. PostgreSQL 15 or later is required.

Sign-in needs both the Auth user and a matching staff profile. Replace `YOUR_ADMIN_EMAIL` with the same email configured in `.env`, then run this in the SQL Editor:

```sql
insert into public.profiles (id, username, role, language)
select id, 'admin', 'admin', 'en'
from auth.users
where lower(email) = lower('YOUR_ADMIN_EMAIL')
on conflict (id) do update set role = excluded.role;
```

If no row is inserted, first create the Auth user. Use a unique username if `admin` is already taken. Add active driver records through your database administration workflow if the database is empty; the trip form lists active drivers. Reload the app after the migration. A browser publishable/anon key cannot apply schema migrations. Applying local SQL files or changing page code does **not** update the hosted database.

### Approved ordinary-workday policy

The initial policy takes effect **November 10, 2026**, with these values:

| Setting | Value |
| --- | ---: |
| Local regular hourly rate | PHP 94.375 |
| Regular hours per workday | 8 |
| Ordinary overtime multiplier | 1.25 |
| Outside-Metro-Manila distance rate | PHP 4/km |
| Outside time-based guarantee premium | 10% |

The hourly baseline derives from PHP 755 divided by eight hours. The published NCR non-agricultural wage baseline was checked against the [NWPC NCR wage page](https://nwpc.dole.gov.ph/ncr/); ordinary overtime rules are described in [DOLE Book III](https://dole.gov.ph/book-3-conditions-of-employment/). The PHP 4/km rate and 10% premium are agreed company settings, not official kilometre wage rates. The employer's applicable wage category and overtime coverage still determine legal obligations.

For each driver and Philippine calendar date, only completed trips earn pay. Local-only pay is `min(hours, 8) × 94.375 + max(hours − 8, 0) × 94.375 × 1.25`. Outside-only pay is the greater of **the entire outside trips' distance × PHP 4** and **time-based pay × 1.10**. Mixed days split time-based pay proportionally between local/outside hours, then compare the outside share's guarantee with outside distance earnings. Round final daily totals once to two decimals; payroll sums those daily totals.

Examples for nine actual working hours:

| Work | Daily pay |
| --- | ---: |
| All local | PHP 872.97 |
| All outside, 150 km | PHP 960.27 |
| All outside, 250 km | PHP 1,000.00 |
| All outside, 300 km | PHP 1,200.00 |
| Four local hours and five outside hours / 100 outside km | PHP 921.47 |

Choose destination area explicitly; the app does not infer Metro Manila boundaries from typed place names. Split multi-day work into daily entries with each day's actual hours and distance. Completed outside work requires positive distance and hours; total completed hours cannot exceed 24 per driver/date. Trips before the policy start and unclassified legacy trips are read-only.

This scope handles **ordinary daytime workdays**. Holiday/rest-day premiums, night differential and automatic statutory deductions are not implemented. Existing allowances and deductions are retained during recalculation; maintain them through an authorized administration workflow until an adjustments editor is added.

### Payroll workflow and history

1. Log completed daily trips and check the daily breakdown.
2. Select a saved payroll period, or enter a new non-overlapping range, and choose **Generate / Refresh payroll**.
3. Review base pay, allowances, deductions and net pay, then use **Mark Paid** when payment has actually been settled outside the app.

Trip changes invalidate pending payroll; refresh before payment. The first payment verifies that **all drivers** in the period are up to date, then locks that period against trip changes and regeneration. Remaining saved pending records can still be marked paid. Repeating a payment request does not duplicate the payment. Create requests carry an entry key so a retry does not create a second trip. Historical payroll is displayed and paid as saved, never recalculated using current rates.

Financial mutations share a PostgreSQL transaction advisory lock, appropriate for this small single-admin app. Staff have read access through RLS but cannot bypass the RPCs to overwrite pay amounts or unlock paid periods. Browser deletion of drivers/profiles and browser writes to adjustment/cash-advance tables are also restricted to protect payment history and attribution; maintain those through database administration until dedicated validated workflows exist.

Mark Paid submits the saved `payment_version` and reviewed net amount as well as the record ID. Recalculation in another tab invalidates that review. Every pending driver's net pay must be nonnegative before the first payment. A successful payment followed by a failed reload clears stale totals and disables actions/export until the page is reloaded.

Pre-existing periods receive `calculation_mode = 'legacy'` during migration, even when their dates are after the policy start. They are preserved and paid as saved. New generation refuses ranges containing unclassified completed legacy trips. Cancelling or moving the last completed trip removes an unadjusted pending payroll row; adjustment-only rows remain. Future work can be scheduled, but cannot be marked completed or included in a future-ended payroll run/settlement. These date checks use Philippine time on the database server.

To add a future rate, insert a new effective-dated row in `public.driver_pay_policies` through the SQL Editor. Do not overwrite old policies or daily snapshots. A driver's first entry on a work date snapshots the applicable policy; subsequent edits on that workday retain it. Update policies before recording future workdays. The existing legacy `pay_rates` table is preserved for history; new calculations use `driver_pay_policies`.

### Verification

Run `npm ci`, then `npm test`. The development-only PGlite dependency runs the migrations and financial functions in an isolated PostgreSQL-compatible database; jsdom exercises the actual form and page scripts with that database behind a Supabase transport adapter. The fixture simulates Supabase's default table grants and fixes the test database's work date to November 20, 2026, so rate-change and future-date tests remain repeatable. No test writes to hosted Supabase or transfers money. The tests cover money precision, guarantees, mixed workdays, history, stale payment, access controls, trip edits/cancellation, reload persistence and CSV escaping. These checks do not replace a hosted Supabase/PostgREST integration check or a multi-connection PostgreSQL concurrency test.
