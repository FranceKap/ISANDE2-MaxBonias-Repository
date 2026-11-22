-- Multi-user staff access. Access is decided by an active staff profile, not by
-- a single allowed email. Admins grant, change and revoke access in the app.
-- Revoking deactivates the profile (never deletes it), so trips and payments
-- keep their "created by" / "paid by" attribution.
begin;

alter table public.profiles add column if not exists active boolean not null default true;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.role in ('admin', 'manager', 'finance'));
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.role = 'admin');
$$;

-- The signed-in user's own staff identity, or null when they have no active access.
create or replace function public.my_staff() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'username', p.username, 'role', p.role)
  from public.profiles p
  where p.id = auth.uid() and p.active and p.role in ('admin', 'manager', 'finance');
$$;

create or replace function public.list_staff() returns table (
  user_id uuid, email text, username text, role text, active boolean, last_sign_in_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can manage staff access.' using errcode = '42501';
  end if;
  return query
    select u.id, u.email::text, p.username, p.role, coalesce(p.active, false), u.last_sign_in_at
    from auth.users u left join public.profiles p on p.id = u.id
    order by (p.id is null), p.active desc nulls last, lower(u.email::text);
end $$;

create or replace function public.grant_staff_access(p_email text, p_username text, p_role text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(p_email));
  v_username text := btrim(p_username);
  v_user uuid;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can manage staff access.' using errcode = '42501';
  end if;
  if p_role not in ('admin', 'manager', 'finance') then
    raise exception 'Choose Admin, Manager or Finance.' using errcode = '22023';
  end if;
  if v_username is null or length(v_username) not between 2 and 40 then
    raise exception 'Enter a display name of 2 to 40 characters.' using errcode = '22023';
  end if;
  select id into v_user from auth.users where lower(email::text) = v_email;
  if v_user is null then
    raise exception 'No login exists for %. Create it first in Supabase: Authentication > Users > Add user.', v_email
      using errcode = '22023';
  end if;
  if v_user = auth.uid() and p_role <> 'admin' then
    raise exception 'You cannot remove your own admin role.' using errcode = '22023';
  end if;
  if exists (select 1 from public.profiles where lower(username) = lower(v_username) and id <> v_user) then
    raise exception 'Display name "%" is already used by another staff member.', v_username using errcode = '23505';
  end if;
  insert into public.profiles (id, username, role, active) values (v_user, v_username, p_role, true)
  on conflict (id) do update set username = excluded.username, role = excluded.role, active = true;
  return v_user;
end $$;

create or replace function public.revoke_staff_access(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can manage staff access.' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You cannot revoke your own access.' using errcode = '22023';
  end if;
  update public.profiles set active = false where id = p_user_id;
  if not found then raise exception 'That user has no staff access to revoke.'; end if;
end $$;

revoke all on function public.my_staff(), public.list_staff(), public.grant_staff_access(text, text, text),
  public.revoke_staff_access(uuid) from public, anon;
grant execute on function public.my_staff(), public.list_staff(), public.grant_staff_access(text, text, text),
  public.revoke_staff_access(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
