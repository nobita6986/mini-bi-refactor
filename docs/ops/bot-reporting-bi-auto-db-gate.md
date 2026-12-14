# Operational Runbook — Bot Telegram BI-Auto PostgreSQL DB Gate (`Option B2`)

> **Scope:** Operational activation, transport/firewall hardening, pre-activation privilege & Zero-PII audit, emergency kill-switch, and n8n SQL integration contract for `bot_reporting.recruitment_summary_v1(date, date, text)` and `bot_reporting.executive_query_v1(text, jsonb)`.
> **Migrations:**
> - `#347`: `supabase/migrations/20261214110000_bot_reporting_recruitment_summary_v1.sql`
> - `#348`: `supabase/migrations/20261214153000_bot_reporting_executive_suite_v1.sql`
> **Security Rule:** NEVER commit passwords, private keys, certificates, or live host tokens to Git or shell history. Pass all credentials out-of-band via secret manager / `psql` variables.

---

## 1. Architecture Summary (`Option B2` — Zero Worker PII at Kernel Level)

The DB gate isolates the Telegram BI-Auto reader from all worker/candidate PII, raw GPS coordinates, bank accounts, and operational write paths at the PostgreSQL kernel level:

| Component | Configuration (Provisioned by `#347` + `#348`) | Security Boundary |
|---|---|---|
| `bot_reporting_owner` | `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` | Owns schema `bot_reporting`, `bot_reporting.recruitment_summary_v1`, `bot_reporting.executive_query_v1`, and private pure-SQL helpers (`bot_reporting._*`, `REVOKE ALL` from `PUBLIC`, API roles, and `n8n_bi_reader`). Granted strictly minimal column-level `SELECT` + explicit `FOR SELECT` RLS policies on `FORCE ROW LEVEL SECURITY` tables. Physically holds **`0` privileges** on `direct_entries.(worker_details, general_note, employee_code)`, `worker_profiles.(display_name*, national_id*, phone, address, date_of_birth)`, `direct_entry_payments`, `worker_accounts`, `salary_advance_requests.payment_destination_snapshot`, `crm_contacts.full_name*`, `crm_contact_phones`, `crm_conversation_messages`, `organization_persons.(phone, contact_email, address)`, raw GPS `latitude`/`longitude`, `recruitment_project_briefs.manager_phone`, and `recruitment_job_applications`. |
| `n8n_bi_reader` | `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5` | Zero role memberships (`0` rows in `pg_auth_members`). Role GUCs pinned: `default_transaction_read_only = on`, `statement_timeout = '10s'`, `lock_timeout = '2s'`, `idle_in_transaction_session_timeout = '15s'`, `search_path = ''`, and `transaction_timeout = '15s'` (PG 17+). Granted **`0` table/view/sequence privileges**, `USAGE` ONLY on schema `bot_reporting`, and `EXECUTE` ONLY on `bot_reporting.executive_query_v1(text, jsonb)` and `bot_reporting.recruitment_summary_v1(date, date, text)`. |
| `bot_reporting` schema | Owned by `bot_reporting_owner`; revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` | **Do NOT add `bot_reporting` to `PGRST_DB_SCHEMAS`**. Remains invisible to PostgREST / Supabase HTTP APIs (`406 PGRST106`). |
| `bot_reporting.executive_query_v1` | `STABLE SECURITY DEFINER`, `SET search_path = pg_catalog`, `SET statement_timeout = '10s'`, `SET lock_timeout = '2s'` | Zero dynamic SQL (`0` `EXECUTE` statements). Dispatches 100% static compiled queries across 7 allowlisted executive domains; rejects unknown domains, unexpected keys, invalid enums, or malformed date ranges with `SQLSTATE 22023` (`BOT_INVALID_*`). |

Rollout MUST be staged in order:
1. Apply migration & complete all hardening/audit checks on **UAT (`bi-green`)** first.
2. Sign off 7-domain data parity & negative ACL tests (`42501` & `22023`) on **UAT** using real `n8n_bi_reader` login over WireGuard + `TLSv1.3 verify-full`.
3. Repeat network/TLS/audit hardening on **Production** only after explicit Owner UAT sign-off.

---

## 2. Pre-Activation Network & Transport Hardening (T0-VPS)

Complete all 4 controls below BEFORE enabling `LOGIN` on `n8n_bi_reader`.

### 2.1 Dedicated WireGuard Tunnel per Environment

- Provision **separate WireGuard interfaces, keypairs, and `PresharedKey`s** for UAT and Production (NEVER reuse keys or peer configs between UAT and Production).
- Restrict peer `AllowedIPs` on the BI VPS strictly to the single n8n WireGuard tunnel IP (e.g., `10.77.<env_octet>.140/32`), never a broad subnet.
- On the n8n VPS, restrict routing/egress to the BI Postgres WireGuard endpoint strictly to the `hrp-n8n` stack; isolate other stacks (such as the OA bot stack `n8n-n8n-1`) so they cannot reach the BI Postgres tunnel port.

### 2.2 Docker Port Binding & `DOCKER-USER` Firewall

1. Bind PostgreSQL ONLY to the host's WireGuard IP (NEVER `0.0.0.0`):
   ```yaml
   ports:
     - "10.77.<env_octet>.1:5433:5432"
   ```
2. Add fail-closed `DOCKER-USER` rules on the BI VPS allowing TCP `5432` to the Postgres container ONLY from the dedicated WireGuard interface and exact n8n peer IP:
   ```bash
   iptables -I DOCKER-USER 1 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
   iptables -I DOCKER-USER 2 -i <WG_IFACE> -s <N8N_WG_IP>/32 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -j RETURN
   iptables -I DOCKER-USER 3 ! -i docker0 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -j DROP
   ```

### 2.3 PostgreSQL TLS (`TLSv1.3`) & `scram-sha-256`

1. Mint a Private CA (offline root) and issue a server certificate with explicit **IP SAN** matching the WireGuard bind IP (`IP:10.77.<env_octet>.1`). Mount cert/key read-only into Postgres (`0600` owned by `postgres`).
2. Configure `postgresql.conf`:
   ```ini
   ssl = on
   ssl_cert_file = '/etc/postgresql/certs/server.crt'
   ssl_key_file = '/etc/postgresql/certs/server.key'
   ssl_ca_file = '/etc/postgresql/certs/ca.crt'
   ssl_min_protocol_version = 'TLSv1.3'
   password_encryption = 'scram-sha-256'
   ```

### 2.4 Verify `client_addr` & Lock `pg_hba.conf`

1. Verify `ssl = true` and `version = 'TLSv1.3'` in `pg_stat_activity` + `pg_stat_ssl`.
2. Lock `pg_hba.conf` above broad rules:
   ```text
   hostssl  <BI_DB_NAME>  n8n_bi_reader  <VERIFIED_SRC_IP>/32  scram-sha-256
   host     all           n8n_bi_reader  0.0.0.0/0             reject
   host     all           n8n_bi_reader  ::/0                  reject
   ```

---

## 3. Mandatory Live `PUBLIC`, Extension & Zero-PII Privilege Audit

Run **all 5 audit queries** below on **BOTH UAT and Production**:

```sql
-- 1. Effective relation privileges for n8n_bi_reader (MUST return 0 rows)
SELECT n.nspname, c.relname, c.relkind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND n.nspname NOT LIKE 'pg_%'
   AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
   AND (
     (c.relkind <> 'S' AND (
       pg_catalog.has_table_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR pg_catalog.has_any_column_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
     ))
     OR (c.relkind = 'S' AND pg_catalog.has_sequence_privilege('n8n_bi_reader', c.oid, 'USAGE, SELECT, UPDATE'))
   )
 ORDER BY 1, 2;

-- 2. Effective executable routines for n8n_bi_reader across ALL non-system schemas
--    (MUST return ONLY 2 rows:
--       bot_reporting.executive_query_v1(text,jsonb)
--       bot_reporting.recruitment_summary_v1(date,date,text))
SELECT n.nspname,
       p.oid::pg_catalog.regprocedure::text AS routine_signature,
       p.prosecdef
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND n.nspname NOT LIKE 'pg_%'
   AND pg_catalog.has_schema_privilege('n8n_bi_reader', n.oid, 'USAGE')
   AND pg_catalog.has_function_privilege('n8n_bi_reader', p.oid, 'EXECUTE')
 ORDER BY 1, 2;

-- 3. Schema exposure check (reader_can_use_schema MUST be true ONLY on bot_reporting)
SELECT n.nspname AS schema_name,
       pg_catalog.has_schema_privilege('n8n_bi_reader', n.oid, 'USAGE') AS reader_can_use_schema,
       pg_catalog.has_schema_privilege('public', n.oid, 'USAGE') AS public_can_use_schema
  FROM pg_catalog.pg_namespace n
 WHERE n.nspname IN ('net', 'vault', 'pgsodium', 'extensions', 'graphql', 'graphql_public', 'realtime', 'storage', 'auth', 'public', 'bot_reporting')
 ORDER BY 1;

-- 4. Database TEMP & role membership check
--    (reader_has_temp MUST be false; membership_count MUST be 0)
SELECT pg_catalog.current_database() AS db_name,
       pg_catalog.has_database_privilege('n8n_bi_reader', pg_catalog.current_database(), 'TEMP') AS reader_has_temp,
       (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member = 'n8n_bi_reader'::pg_catalog.regrole) AS membership_count;

-- 5. Kernel Zero-PII column grant audit on bot_reporting_owner (MUST return 0 rows)
SELECT table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE grantee = 'bot_reporting_owner'
   AND (
     (table_name = 'direct_entries' AND column_name IN ('worker_details', 'general_note', 'employee_code'))
     OR (table_name = 'worker_profiles' AND column_name IN ('display_name', 'display_name_norm', 'national_id_normalized', 'national_id_kind', 'phone', 'address', 'date_of_birth'))
     OR table_name IN ('direct_entry_payments', 'worker_accounts', 'crm_contact_phones', 'crm_conversation_messages', 'recruitment_job_applications')
     OR (table_name = 'salary_advance_requests' AND column_name IN ('worker_entry_id', 'initial_content', 'payment_destination_snapshot'))
     OR (table_name = 'crm_contacts' AND column_name IN ('full_name', 'full_name_norm', 'full_name_folded', 'birth_year', 'area_text', 'demand_note'))
     OR (table_name = 'organization_persons' AND column_name IN ('phone', 'contact_email', 'address'))
     OR (table_name IN ('attendance_checkins', 'attendance_branches') AND column_name IN ('latitude', 'longitude', 'address_hint', 'address'))
     OR (table_name = 'direct_entry_projects' AND column_name IN ('location_latitude', 'location_longitude', 'operational_notes'))
     OR (table_name = 'recruitment_project_briefs' AND column_name = 'manager_phone')
   );
```

---

## 4. Activation & Emergency Kill-Switch

### Activation (Per Environment, Out-of-Band Secret)
```sql
REVOKE TEMP ON DATABASE <BI_DB_NAME> FROM PUBLIC;
ALTER ROLE n8n_bi_reader
  LOGIN
  PASSWORD :'bot_password'
  VALID UNTIL :'valid_until_iso';
GRANT CONNECT ON DATABASE <BI_DB_NAME> TO n8n_bi_reader;
```

### Emergency Kill-Switch (Zero BI App Impact)
```sql
ALTER ROLE n8n_bi_reader NOLOGIN;
REVOKE CONNECT ON DATABASE <BI_DB_NAME> FROM n8n_bi_reader;
SELECT pg_catalog.pg_terminate_backend(pid)
  FROM pg_catalog.pg_stat_activity
 WHERE usename = 'n8n_bi_reader'
   AND pid <> pg_catalog.pg_backend_pid();
```

---

## 5. n8n 7-Domain Executive Suite Contract (`bot_reporting.executive_query_v1`)

### 5.1 Static Parameterized SQL Bind Contract
Workflow `lTBzU9L7COPPVQbT` executes ONLY:
```sql
SELECT bot_reporting.executive_query_v1($1::text, $2::jsonb) AS result;
```
(`sslmode=verify-full` with pinned Private CA, `maxConnections: 2`, `queryTimeout: 12000` ms; legacy `bot_reporting.recruitment_summary_v1(date, date, text)` remains intact for backward compatibility).

### 5.2 Allowlisted `p_domain` & `p_params` Schemas

All dates use `YYYY-MM-DD` in `Asia/Ho_Chi_Minh` (`from_date <= to_date`, inclusive span `<= 366` days). Fuzzy `search` (`<= 120` chars, zero control chars) folds Vietnamese diacritics, separates letter/digit tokens (`"Team 1"` never false-matches `"Team 10"`), and canonicalizes common factory/team aliases (`"compal"` -> `"Compal"`, `"wisum"` / `"we sum"` / `"wesum"` -> `"We Sum"` / `"Wesum"`, `"tem 5"` / `"nhóm 5"` -> `"Team 5"`). Any unknown domain, unexpected parameter key, wrong value type, or out-of-range value raises `SQLSTATE = '22023'` (`BOT_INVALID_*` / `BOT_UNKNOWN_PARAM_KEY` / `BOT_DATE_RANGE_EXCEEDED`).

1. **`recruitment_analytics`**
   - Allowed keys: `from_date?`, `to_date?` (must be provided together if either is set; defaults to `[month_start_vn, today_vn]`), `provider?` (`'all'|'hrp_direct'|'hrp_ctv'|'vendor'`), `group_by?` (`'summary'|'date'|'project'|'team'|'recruiter'|'vendor'|'labor_type'`), `search?`, `include_zero?` (`bool`), `compare_previous_period?` (`bool`), `limit?` (`1..100`, default `25`).
   - Returns: `summary` (`total_hired`, `active_days_count`, `avg_daily_count`, `peak_daily_count`, `peak_date`, `temporary_loan_hired_count`, `by_channel`, `entities_with_hires_count`, `zero_hire_entities_count`), `previous_period` (when `compare_previous_period = true`), `daily_series`, `items`, and `zero_hire_items` (when `include_zero = true`).

2. **`workforce_snapshot`**
   - Allowed keys: `search?`, `group_by?` (`'project'|'team'|'provider'|'multi_project_workers'`, default `'project'`), `from_date?`, `to_date?`, `limit?` (`1..100`, default `25`).
   - Returns: `summary` (`working_on_total`, `working_on_confirmed`, `working_on_pending_confirmation`, `working_temporary_loan`, `unconfirmed_waiting`, `off_in_period`, `off_total_as_of`, `multi_project_workers_count`, `leave_reasons_in_period`), `items` (for `project`, `provider`, or `multi_project_workers` with `worker_code` `NLD-...` + project names only), plus BOTH `by_managed_or_scoped_projects` AND `by_team_recruiters` when `group_by = 'team'`.

3. **`org_and_project_directory`**
   - Allowed keys: `topic?` (`'projects'|'managers'|'teams'|'vendors'|'recruitment_posts'`, default `'projects'`), `search?`, `from_date?`, `to_date?`, `limit?` (`1..100`, default `25`).
   - Returns: `summary` + `items` with PM assignments, managed project effectiveness (`working_on_count`, `period_hired_count`, `off_in_period_count`), team leaders & members with hire counts, active vendors, or open recruitment posts (zero `manager_phone` / applicant PII).

4. **`hrp_attendance_and_leave`**
   - Allowed keys: `date?` (`YYYY-MM-DD`, default `today_vn`), `late_after_hhmm?` (`HH:MM`, default `'08:00'`), `search?`, `include_leave?` (`bool`, default `true`), `limit?` (`1..100`, default `25`).
   - Returns: `summary`, `checked_in_items`, `late_items`, `missing_checkin_items`, `staff_latest_checkins` (when `search` is provided — branch/HQ location & distance validation status, zero raw GPS coordinates), `leave_on_date_items`, and `pending_leave_requests`.

5. **`work_reports_digest`**
   - Allowed keys: `date?`, `from_date?`, `to_date?`, `search?`, `mode?` (`'overview'|'staff_detail'`, default `'overview'`), `limit?` (`1..50`, default `20`).
   - Returns: `summary` (`total_obligations`, `submitted_total_count`, `submitted_on_time_count`, `submitted_late_count`, `missing_total_count`, `overdue_missing_count`, `pending_not_due_yet_count`), `submitted_items`, `missing_items`, and `staff_reports` (when `mode = 'staff_detail'`, with sanitized `summary_snippet <= 500` chars).

6. **`crm_funnel_summary`**
   - Allowed keys: `from_date?`, `to_date?`, `source_channel?` (`'all'|'FACEBOOK'|'ZALO_OA'|'WEB_PORTAL'|'OFFBOARDING'|'OTHER'`, default `'all'`), `search?`, `limit?` (`1..100`, default `20`).
   - Returns: `new_leads_in_period` (`by_source_channel`), `pool_and_queue_live` (`common_pool_queued_count`, `vendor_pool_queued_count`, `overdue_care_count`), `funnel_in_period` (`ads_hired_in_period`), `omnichannel_inbox_in_period`, `by_staff`, and `by_team` (zero candidate PII).

7. **`finance_executive_summary`**
   - Allowed keys: `topic?` (`'all'|'vendor_finance'|'salary_advance'`, default `'all'`), `from_date?`, `to_date?`, `search?`, `limit?` (`1..50`, default `20`).
   - Returns: `currency: "VND"`, `vendor_finance` (`summary`, `by_subledger`, `by_accounting_period`), and `salary_advance` (`live_queue_summary`, `period_summary`, `by_project`, `by_state_matrix`) with zero worker bank accounts or worker PII.
