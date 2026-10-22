# ISANDE2-MaxBonias-Repository
Trucking Tracker Software Repository for ISANDE2

## Project structure

```text
.env                Server-only environment variables (never public)
public/             Files served to the browser
  index.html         Login entry page
  pages/             Application pages (dashboard, trips, drivers)
  assets/css/        Page stylesheets
  assets/js/         Browser scripts
config/ide/          IDE-specific project metadata
```

For local development, serve the `public` folder and open `index.html` from that folder.
