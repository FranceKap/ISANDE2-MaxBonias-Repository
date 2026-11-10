-- Approved 30-day GPS retention. Daily at 02:17 Philippine time (18:17 UTC).
-- This migration is for hosted PostgreSQL with the Supabase Cron extension.
begin;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('fleetflow-gps-history-retention','17 18 * * *','select private.gps_purge_history();');
commit;
