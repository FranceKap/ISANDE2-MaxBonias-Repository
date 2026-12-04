# FleetFlow
Trucking management system for GoKyzer Trucking (ISANDE2)

## Phone GPS tracking

Open **Trucks & GPS** from the dashboard to register a truck, enroll the device identifier shown in Traccar Client, and assign its driver. A driver is required every time a phone is enrolled or reassigned; phones saved earlier without one keep reporting until their next save. The page shows a private Server URL once; enter it in **Traccar Client**, grant background location access, enable offline buffering and start reporting. Rotation invalidates the old URL. Keep the complete URL private.

The receiver uses `https://zthgjppxrhpcxwfxkwcf.supabase.co/functions/v1/gps-ingest/<device-token>`. It accepts Traccar GET/form POST and uses device credentials rather than an admin login. Truck locations refresh every 15 seconds while the page is visible; fixes older than five minutes are stale. Route history uses Philippine calendar dates, pagination and visible gaps. GPS history is retained for 30 days; payroll is calculated separately.

Phones are set up in Traccar Client with a **1 meter** distance and **High** accuracy, so a fix is sent for every meter the truck moves (about once a second at road speed), with a 60-second frequency as a fallback while parked. This uses more battery and data than the earlier 60-meter setting. The receiver accepts up to 120 fixes per phone per minute, which covers this rate. The setting lives on each phone, so existing phones must be changed by hand.

Each truck can have an optional fuel-consumption rate (km per litre). When a route is loaded, the recorded GPS distance for that Philippine date (fixes within 100 m accuracy) is divided by the rate to show an estimated fuel use in the **Recorded route** panel. Trucks without a rate show the recorded distance and a hint to set one.

The panel also shows an **expected fuel range and diesel cost range**, so owners can judge a driver's fuel request. Estimated litres are widened by a usage allowance (default ±15%, set by an admin under **Fuel estimate**) for traffic, idling and load. The low litres are priced at the week's lowest Metro Manila diesel price and the high litres at the highest, with a typical cost at DOE's common price. Prices come from the Department of Energy's weekly **NCR price monitoring** report (doe.gov.ph → Retail Pump Prices → NCR). Each route uses the DOE week it falls in. When someone loads a route and the stored prices no longer cover today, the page calls the `diesel-prices` Edge Function. At most once every six hours, it finds the newest NCR report, reads the Diesel row of its summary table (overall low, high and common price) and stores it. If DOE cannot be reached, the last known week is shown and labelled. The 24–30 November 2026 report is included so estimates work immediately. Admins can also set the diesel price themselves under **Diesel price** on the same page: a lowest, highest and optional typical price per litre, applied for seven days from a chosen date. A price set this way is used instead of DOE's from its start date until a newer price begins, and stops the automatic DOE check while it covers today. Removing it goes back to DOE prices. The form lists recent prices with their source, and every change appears in the audit log.

Deployment requires the two timestamped `truck_gps` migrations and the `gps-ingest` Edge Function. The diesel cost range also needs the `diesel-prices` Edge Function (`npx supabase functions deploy diesel-prices`), which keeps its gateway JWT check: only signed-in staff can trigger a DOE check. Its gateway JWT check is disabled only because the function/database enforce per-device authentication. The local `supabase/config.toml` records this setting. Actual phone/background delivery must be verified on the installed client.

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

Financial mutations share a PostgreSQL transaction advisory lock, appropriate for this small app. Staff have read access through RLS but cannot bypass the RPCs to overwrite pay amounts or unlock paid periods. Trucks can be deleted only while they have no history. Deleting a phone that has reported locations archives it: it stops uploading and leaves the phone list, its recorded routes are kept, and its Traccar identifier can be enrolled again. Trips, payroll, GPS positions and deducted cash advances are always kept. Drivers are archived rather than hard-deleted: set them Inactive first, then delete, and they leave the roster while their full record is written to the audit log. An archived driver cannot be edited or reactivated, and their employee ID becomes free for a new driver.

Mark Paid submits the saved `payment_version` and reviewed net amount as well as the record ID. Recalculation in another tab invalidates that review. Every pending driver's net pay must be nonnegative before the first payment. A successful payment followed by a failed reload clears stale totals and disables actions/export until the page is reloaded.

Pre-existing periods receive `calculation_mode = 'legacy'` during migration, even when their dates are after the policy start. They are preserved and paid as saved. New generation refuses ranges containing unclassified completed legacy trips. Cancelling or moving the last completed trip removes an unadjusted pending payroll row; adjustment-only rows remain. Future work can be scheduled, but cannot be marked completed or included in a future-ended payroll run/settlement. These date checks use Philippine time on the database server.

### Cash advances, pay rates and payslips

- **Cash advances** (Payroll page): record an advance for an active driver. The next time payroll is generated or refreshed, outstanding advances are deducted oldest first, only as far as that period's pay allows, so net pay never goes negative; the rest carries over. Refreshing never deducts an advance twice. An advance can be removed only until it has been deducted.
- **Pay rates** (Payroll page, admin only): schedule a new rate from a future date. Past and current rates cannot be changed, and a scheduled rate can be cancelled until it is used. A driver's first entry on a work date snapshots the rate in effect that day.
- **Payslips**: select a saved period and choose **Print payslips** for one printable page per driver, with itemised cash advances.

Statutory deductions (SSS, PhilHealth, Pag-IBIG, withholding tax) are intentionally not calculated.

### Audit log

Database triggers record every insert, change and delete on drivers, trips, payroll periods and records, cash advances, pay rates, trucks, GPS phones and staff access: who did it, when, and the fields that changed. Admins view it on **Audit log**; nobody can edit or delete entries from the app. Deleting an inactive driver archives it and writes a full snapshot (identity, license, hire date, and lifetime trip count, distance and net pay) so the driver's record stays available for record-keeping. Deleting a GPS phone likewise writes one entry of its own: the phone's identifier, label, truck, driver, how many fixes it recorded and when, and whether it was archived with its routes kept or removed because it never reported. Each driver or phone deletion appears once, as **Deleted**, with an outcome line; filter by **Action: Deleted** to list them all. The dashboard also listens to Supabase Realtime and refreshes within seconds of a change (with a 30-second fallback).

### Verification

Run `npm ci`, then `npm test`. The development-only PGlite dependency runs the migrations and financial functions in an isolated PostgreSQL-compatible database; jsdom exercises the actual form and page scripts with that database behind a Supabase transport adapter. The fixture simulates Supabase's default table grants and fixes the test database's work date to November 20, 2026, so rate-change and future-date tests remain repeatable. No test writes to hosted Supabase or transfers money. The tests cover money precision, guarantees, mixed workdays, history, stale payment, access controls, trip edits/cancellation, reload persistence and CSV escaping. These checks do not replace a hosted Supabase/PostgREST integration check or a multi-connection PostgreSQL concurrency test.

## Hosting

The site is static; Supabase is the backend. To publish it:

1. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (in `.env` or the host's build environment) and run `npm run build`. This writes `dist/`, including `dist/api/supabase-config` with the URL and the publishable key (both are meant for browsers) and a `_headers` file for hosts that support it. The build refuses secret or service-role keys.
2. Deploy `dist/` to any static host (Netlify, Cloudflare Pages, Vercel, GitHub Pages, …). With Netlify or Cloudflare Pages, use build command `npm ci && npm run build` and output directory `dist`.
3. In Supabase: **Authentication → URL Configuration**, set the Site URL to the hosted address. Also consider enabling leaked-password protection under **Authentication → Providers → Email**.
4. The GPS endpoint is the `gps-ingest` Edge Function on Supabase and is unaffected by where the site is hosted.
