# ISANDE2-MaxBonias-Repository
Trucking Tracker Software Repository for ISANDE2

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
