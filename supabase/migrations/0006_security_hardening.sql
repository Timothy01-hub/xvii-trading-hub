-- 0006: Security hardening (Supabase security advisor fixes)
-- The app server talks to Supabase only with the service_role key, so the
-- SECURITY DEFINER helpers are locked to service_role. Trigger functions keep
-- firing because triggers do not need EXECUTE grants.

-- 1) RLS on every public table (idempotency_keys was missing it; no policies = service_role only)
alter table public.idempotency_keys enable row level security;

-- 2) Fixed search_path on helper functions flagged as mutable
alter function public.has_active_signals_membership(uuid) set search_path = public, pg_temp;
alter function public.can_access_signal(uuid, uuid) set search_path = public, pg_temp;

-- 3) SECURITY DEFINER functions: no anon/authenticated execution via /rest/v1/rpc
revoke execute on function public.can_access_lesson(uuid, uuid) from public, anon, authenticated;
grant execute on function public.can_access_lesson(uuid, uuid) to service_role;
revoke execute on function public.can_access_signal(uuid, uuid) from public, anon, authenticated;
grant execute on function public.can_access_signal(uuid, uuid) to service_role;
revoke execute on function public.can_delegate_permission(uuid, uuid) from public, anon, authenticated;
grant execute on function public.can_delegate_permission(uuid, uuid) to service_role;
revoke execute on function public.current_account_id() from public, anon, authenticated;
grant execute on function public.current_account_id() to service_role;
revoke execute on function public.enforce_permission_delegation() from public, anon, authenticated;
grant execute on function public.enforce_permission_delegation() to service_role;
revoke execute on function public.get_user_role_slug(uuid) from public, anon, authenticated;
grant execute on function public.get_user_role_slug(uuid) to service_role;
revoke execute on function public.has_active_learning_membership(uuid) from public, anon, authenticated;
grant execute on function public.has_active_learning_membership(uuid) to service_role;
revoke execute on function public.has_active_signals_membership(uuid) from public, anon, authenticated;
grant execute on function public.has_active_signals_membership(uuid) to service_role;
revoke execute on function public.has_permission(uuid, text) from public, anon, authenticated;
grant execute on function public.has_permission(uuid, text) to service_role;
revoke execute on function public.is_developer(uuid) from public, anon, authenticated;
grant execute on function public.is_developer(uuid) to service_role;

-- 4) Future functions in public are not executable by anon/authenticated by default
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- 5) Move citext out of the public schema
create schema if not exists extensions;
alter extension citext set schema extensions;
