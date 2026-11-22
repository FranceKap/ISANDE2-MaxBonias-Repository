insert into public.profiles (id, username, role, language)
select id, 'admin', 'admin', 'en'
from auth.users
where email = 'admin@gokyzer.ph.com'
on conflict (id) do update
  set username = excluded.username,
      role     = excluded.role,
      language = excluded.language;
