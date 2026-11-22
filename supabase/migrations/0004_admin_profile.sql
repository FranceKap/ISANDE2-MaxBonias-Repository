-- Admin profile: creates/refreshes the profiles row for the FleetFlow admin.
-- Idempotent — keyed off auth.users email, so it survives re-runs and
-- recreates the row if the auth user is re-created with a different id.
insert into public.profiles (id, username, role, language)
select id, 'admin', 'admin', 'en'
from auth.users
where email = 'admin@gokyzer.ph.com'
on conflict (id) do update
  set username = excluded.username,
      role     = excluded.role,
      language = excluded.language;
