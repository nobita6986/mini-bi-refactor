-- =============================================================================
-- Migration #396: Retire Default Excluded Leave-Reason Keywords in Policy
--
-- Changes:
--   1. public.crm_policy_settings:
--      - Set column default of excluded_leave_reason_keywords to empty array '{}'.
--      - Clear excluded_leave_reason_keywords = '{}' on the DEFAULT policy row
--        and ensure auto_assign_vendor_offboarding_to_pm = false.
-- (append-only forward migration; strict LF; zero RPC changes)
-- =============================================================================

begin;

alter table public.crm_policy_settings
  alter column excluded_leave_reason_keywords set default array[]::text[];

update public.crm_policy_settings
   set excluded_leave_reason_keywords = array[]::text[],
       auto_assign_vendor_offboarding_to_pm = false
 where policy_key = 'DEFAULT';

commit;
