begin;

-- PostgREST hoists this limit for the auto-merge RPC only.
alter function public.worker_identity_auto_merge_legacy_holds(uuid, boolean, text)
  set statement_timeout = '60s';

notify pgrst, 'reload schema';

commit;

