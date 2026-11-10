# Traccar phone GPS integration

## Intent and chosen approach

Drivers install the existing free Traccar Client app on their phones. This project receives its updates, associates each phone with a truck, stores position history in Supabase and displays truck tracking to signed-in staff. The user selected Traccar Client and a hosted Supabase Edge Function; no mobile app is being built.

Approaches considered:

1. Add a GPS route to the local Node server. This fits the repository but phones cannot reach localhost, and tracking would depend on the laptop staying online. Rejected in favor of a hosted receiver.
2. Host a compatible receiver as a Supabase Edge Function with database ingestion and the existing dashboard as the viewer. Selected by the user; it reuses the connected project without deploying a separate tracking server.
3. Operate a full Traccar server and integrate its API. Offers broader fleet features, but introduces separate hosting and administration beyond the requested endpoint. Not needed for this integration.

## Existing state and boundaries

The repository uses vanilla HTML/JavaScript and Supabase Auth for one configured admin. Database staff profiles and RLS already exist. The dashboard map is a static Google Maps iframe with GPS pending; there are no truck/device/location tables. Preserve the existing payroll implementation and all historical driver/payroll data.

This is a small project spanning ingestion, data storage, administration and map display. Scope includes current positions and route history. It does not include a phone app, a full Traccar server, dispatch, geofences, fuel/engine telemetry, guaranteed continuous tracking, or automatic payroll changes from GPS distance. Phone GPS only supplies what the app reports; signal gaps are shown rather than filled with invented positions.

## Truck and device administration

Add a Trucks & GPS page accessible from the dashboard. An admin can create a truck with a unique normalized plate number and display name, enroll the device identifier shown in Traccar Client, and assign the phone to a truck and optionally an existing driver.

Only one active phone can be assigned to a truck at a time; each phone can have one active truck assignment. Changing assignment or rotating its token begins a new assignment epoch and closes the old one. Snapshot truck/driver/epoch on every saved position so historical routes cannot migrate to another truck. Old buffered positions predating the current assignment start must be acknowledged as ignored, not attributed to the new truck.

Admin-only RPCs perform enrollment, assignment, rotation and disabling. Staff can read the truck list, positions and device metadata, but cannot retrieve device secrets or write location records directly. Preserve truck/device/assignment records rather than deleting them through the UI. A disabled truck/device stops accepting uploads. Revoking/rotating a device credential takes effect immediately.

Show the device identifier and a copyable Server URL after enrollment or rotation. The per-device token is randomly generated with at least 256 bits of entropy; display it once in that URL and do not place it in localStorage, source control, normal logs, or readable metadata tables. Store only its SHA-256 hash in a non-exposed private table. Losing the URL requires rotation. No administrator password, JWT or service-role key is supplied to a phone.

## Hosted endpoint

Proposed public address:

`https://zthgjppxrhpcxwfxkwcf.supabase.co/functions/v1/gps-ingest?token=<device-secret>`

Traccar Client sends its own device identifier and position parameters to this Server URL. Query-string credentials are needed for compatibility with the app's editable Server URL; treat the complete URL as a credential, use HTTPS only, and avoid logging request URLs. Verify query-string preservation with an actual phone before claiming real-device compatibility.

Implement the documented OsmAnd/Traccar format: GET query parameters and POST application/x-www-form-urlencoded, with optional JSON for controlled endpoint tests. Accept `id`/`deviceid`, `lat`/`lon` or `location`, `timestamp`, `valid`, `speed`, `speedUnit`, `bearing`/`heading`, `altitude`, `accuracy` and `batt`. Reject ambiguous/conflicting duplicate fields. Normalize timestamp variants explicitly (epoch seconds/milliseconds, ISO-8601, and UTC date-time string); do not rely on locale parsing. Speed defaults to knots per Traccar documentation and is stored/displayed as km/h. Ignore unsupported telemetry instead of storing arbitrary personal attributes.

Authenticate the token and device ID together; a valid phone cannot write another device's data. Disable gateway JWT verification only for this receiver, since it authenticates every upload with a per-device credential. Privileged database credentials remain inside the Edge Function runtime. Restrict ingestion RPC execution to the server role, with token validation also enforced in the database transaction.

Validate body size (16 KiB), finite numeric values, latitude/longitude ranges, battery 0–100, nonnegative speed/accuracy and bearing 0–360. Require a timestamp and valid coordinates for saved fixes. Reject timestamps more than five minutes ahead; accept buffered positions up to 30 days old only within the current assignment epoch. Invalid fixes explicitly marked `valid=false` are acknowledged without storing a position, avoiding endless retries of unusable fixes. Invalid credentials return a generic 401, malformed input 400/422, and transient server errors 5xx; successful saved, duplicate and intentionally ignored uploads return 200.

Protect ingestion with a per-device transactional throttle (proposed 120 requests/minute), bounded request size and indexed credential/device lookup. Count retry traffic against an appropriately documented limit; return 429 with retry guidance. No paid gateway or new billing tier is authorized. Hosting uses the existing project's quotas; do not promise unlimited or cost-free server usage.

## Position history and current state

Create trucks, GPS devices, assignment epochs and position-history tables. Use server-generated receipt times alongside the phone's recorded time. Index device/time and truck/time queries. Enforce RLS on public tables and keep secrets/internal ingestion details private.

Deduplicate retried fixes using device, assignment epoch, recorded timestamp and coordinates. Older buffered uploads may fill route history but must never move a truck's latest marker backward. Reject or flag conflicting same-time fixes deterministically. Protect assignment changes and ingestion using the same locking order so an upload cannot race a reassignment.

Proposed retention: 30 days of detailed GPS history, automatically cleaned daily using a Supabase-supported database schedule. This policy needs the user's design approval before activation. Keep latest-position metadata independent of history cleanup, with old timestamps visibly stale. Administrative truck/device records and payroll are not affected by GPS retention.

## Dashboard and history view

Replace the static tracker iframe with an interactive map showing trucks that have received positions. Use a maintained map library and appropriately attributed tile provider; keep the current dashboard styling. A list remains usable if the map library or tile service fails.

For each truck show plate/name, assigned driver when present, position time, last receipt time, accuracy, speed, battery if supplied, and reporting status. Proposed statuses: never reported, recent (fix and receipt within five minutes), stale, and disabled. A queued old fix received now must remain stale. Treat this as reported GPS freshness, not proof a truck or driver is working.

Refresh current positions every 15 seconds while the page is visible, pause hidden-page polling and resume on return. This is an implementation choice favoring simpler predictable reads over configuring Realtime initially. Avoid overlapping requests and preserve visible error/staleness indicators.

Allow selecting a truck and Philippine date to load its ordered route and points. A route includes only recorded fixes and displays gaps/accuracy; any distance is labeled a GPS estimate and is not used to change payroll. Query history by truck/date with bounded pagination rather than loading the full fleet's month of data into the browser. Do not render future fixes as current or include fake demonstration truck positions in production.

## Phone setup and verification

Document installing **Traccar Client** (not Traccar Manager), finding the device identifier, entering the generated Server URL, granting location/background permissions, enabling offline buffering, and starting reporting. Recommend an initial interval of about 60 seconds / suitable movement distance, while noting phone battery controls affect delivery and timing.

Use failing tests first for normalization, authentication, bounds, duplicate retries, stale/out-of-order data, assignment epochs, throttling and role privileges. Test page enrollment/error states, one-time secret handling, truck selection and route/current-state display. Re-run the existing payroll suite.

Before hosted changes, inspect current schema/functions and migration history. Apply a forward migration and deploy `gps-ingest`; do not replace an unrelated function. Verify anonymous/invalid-token rejection and a controlled test device end-to-end without fabricating driver activity. Label test fixtures and remove/disable them using an agreed reversible test workflow; do not persist precise real phone positions during automated tests.

Code and hosted endpoint verification can proceed without the driver's phone. Final device delivery verification requires the user to install/configure Traccar Client and send a real fix. Report this boundary clearly; endpoint tests alone are not proof that the phone's OS/background settings are correct.

## Sources

- Traccar Client: https://www.traccar.org/client/
- Receiver fields and units: https://www.traccar.org/osmand/
- Phone configuration/buffering: https://www.traccar.org/client-configuration/
- Supabase custom Edge Function authentication: https://supabase.com/docs/guides/functions/auth
