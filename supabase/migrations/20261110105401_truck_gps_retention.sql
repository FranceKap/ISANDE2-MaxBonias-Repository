begin;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('fleetflow-gps-history-retention','17 18 * * *','select private.gps_purge_history();');
commit;
