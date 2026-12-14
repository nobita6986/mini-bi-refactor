# Operational Runbook — Bot Telegram BI-Auto PostgreSQL DB Gate (`Option B2`)

> **Scope:** Operational activation, transport/firewall hardening, pre-activation privilege audit, emergency kill-switch, and n8n SQL integration contract for `bot_reporting.recruitment_summary_v1(date, date, text)`.
> **Migration:** `supabase/migrations/20261214110000_bot_reporting_recruitment_summary_v1.sql`
> **Security Rule:** NEVER commit passwords, private keys, certificates, or live host tokens to Git or shell history. Pass all credentials out-of-band via secret manager / `psql` variables.

---

## 1. Architecture Summary (`Option B2`)

The DB gate isolates the Telegram BI-Auto reader from all PII and operational tables at the PostgreSQL kernel level:

| Component | Configuration (Provisioned by Migration) | Security Boundary |
|---|---|---|
| `bot_reporting_owner` | `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` | Owns schema `bot_reporting` and `bot_reporting.recruitment_summary_v1`. Granted strictly column-level `SELECT` on 11 non-PII columns of `public.direct_entries` and 2 columns of `public.direct_entry_submissions`, constrained by 2 narrow `FOR SELECT` RLS policies (`FORCE ROW LEVEL SECURITY` remains enforced). Physically cannot read `worker_details`, `general_note`, `employee_code`, `direct_entry_app_users`, `worker_profiles`, or finance tables. |
| `n8n_bi_reader` | `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5` | Zero role memberships (`0` rows in `pg_auth_members`). Role GUCs pinned: `default_transaction_read_only = on`, `statement_timeout = '10s'`, `lock_timeout = '2s'`, `idle_in_transaction_session_timeout = '15s'`, `search_path = ''`, and `transaction_timeout = '15s'` (PG 17+). Granted ONLY `USAGE ON SCHEMA bot_reporting` and `EXECUTE ON FUNCTION bot_reporting.recruitment_summary_v1(date, date, text)`. |
| `bot_reporting` schema | Owned by `bot_reporting_owner`; revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` | **Do NOT add `bot_reporting` to `PGRST_DB_SCHEMAS`**. Remains invisible to PostgREST / Supabase HTTP APIs. |
| `bot_reporting.recruitment_summary_v1` | `STABLE SECURITY DEFINER`, `SET search_path = pg_catalog`, `SET statement_timeout = '10s'`, `SET lock_timeout = '2s'` | Function-header GUCs cannot be bypassed by client-side `SET statement_timeout = '0'`. Pure aggregate JSON v1 matching `public.direct_entry_reporting_overview->'hiring_pace'` with zero PII, UUIDs, or staff/project/team names. |

Rollout MUST be staged in order:
1. Apply migration & complete all hardening/audit checks on **TEST** first.
2. Sign off KPI parity & negative ACL tests on **TEST** using real `n8n_bi_reader` login over WireGuard + TLS.
3. Repeat network/TLS/audit hardening on **Production**; keep Production DB `LOGIN` activation as a separate gated step prior to publishing the n8n workflow.

---

## 2. Pre-Activation Network & Transport Hardening (T0-VPS)

Complete all 4 controls below BEFORE enabling `LOGIN` on `n8n_bi_reader`.

### 2.1 Dedicated WireGuard Tunnel per Environment

- Provision **separate WireGuard interfaces, keypairs, and `PresharedKey`s** for TEST and Production (NEVER reuse keys or peer configs between TEST and Production).
- Restrict peer `AllowedIPs` on the BI VPS strictly to the single n8n WireGuard tunnel IP (e.g., `10.77.<env_octet>.140/32`), never a broad subnet.
- On the n8n VPS, restrict routing/egress to the BI Postgres WireGuard endpoint strictly to the `hrp-n8n` stack; isolate other stacks (such as the OA bot stack `n8n-n8n-1`) so they cannot reach the BI Postgres tunnel port.

### 2.2 Docker Port Binding & `DOCKER-USER` Firewall

Because Docker manipulates `iptables` directly and bypasses `UFW` for published container ports, enforce BOTH bind-address restriction and explicit `DOCKER-USER` filtering:

1. Bind PostgreSQL ONLY to the host's WireGuard IP (NEVER `0.0.0.0`):
   ```yaml
   ports:
     - "10.77.<env_octet>.1:5433:5432"
   ```
2. Add fail-closed `DOCKER-USER` rules on the BI VPS allowing TCP `5432` to the Postgres container ONLY from the dedicated WireGuard interface and exact n8n peer IP:
   ```bash
   # Replace <WG_IFACE> (e.g. wg-bot-test / wg-bot-prod), <N8N_WG_IP>, and <PG_CONTAINER_IP>
   iptables -I DOCKER-USER 1 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
   iptables -I DOCKER-USER 2 -i <WG_IFACE> -s <N8N_WG_IP>/32 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -j RETURN
   iptables -I DOCKER-USER 3 ! -i docker0 -d <PG_CONTAINER_IP>/32 -p tcp --dport 5432 -j DROP
   ```
   Verify Docker-internal containers (`bi-app`, `bi-migrate`, Supabase services on the Compose bridge network) remain unaffected while external non-WireGuard probes to port `5433`/`5432` are dropped. Persist rules via `iptables-persistent` / systemd unit.

### 2.3 PostgreSQL TLS (`TLSv1.3`) & `scram-sha-256`

Default Docker Postgres deployments may run without TLS. Enable strict TLS BEFORE enforcing `pg_hba.conf hostssl`:

1. Mint a Private CA (offline root) and issue a server certificate with explicit **IP SAN** matching the WireGuard bind IP (e.g., `IP:10.77.<env_octet>.1`). Mount cert/key read-only into Postgres (`0600` owned by `postgres`).
2. Configure `postgresql.conf`:
   ```ini
   ssl = on
   ssl_cert_file = '/etc/postgresql/certs/server.crt'
   ssl_key_file = '/etc/postgresql/certs/server.key'
   ssl_ca_file = '/etc/postgresql/certs/ca.crt'
   ssl_min_protocol_version = 'TLSv1.3'
   password_encryption = 'scram-sha-256'
   ```
3. Reload/restart Postgres and verify existing `bi-app` and `bi-migrate` health checks remain 100% green before proceeding.

### 2.4 Verify `client_addr` (Docker MASQUERADE Check) & Lock `pg_hba.conf`

Docker userland proxy / NAT MASQUERADE may rewrite the source IP observed inside the Postgres container from `<N8N_WG_IP>` to the Docker bridge gateway (e.g., `172.x.x.1`). Always verify on TEST before locking `pg_hba.conf`:

1. Open a test connection over the WireGuard tunnel and inspect:
   ```sql
   SELECT usename, client_addr, ssl, version AS tls_version, cipher
     FROM pg_catalog.pg_stat_activity a
     JOIN pg_catalog.pg_stat_ssl s ON s.pid = a.pid
    WHERE usename = 'n8n_bi_reader';
   ```
   Confirm `ssl = true`, `tls_version = 'TLSv1.3'`, and record the verified `<VERIFIED_SRC_IP>/32` (prefer preserving the real WireGuard source IP via non-masqueraded routing / host network policy where supported).
2. Add the following rules **ABOVE** all broad/default rules in `pg_hba.conf` (replace `<BI_DB_NAME>` and `<VERIFIED_SRC_IP>`):
   ```text
   # Bot Telegram BI-Auto (fail-closed TLS + SCRAM-SHA-256 + explicit reject fallback)
   hostssl  <BI_DB_NAME>  n8n_bi_reader  <VERIFIED_SRC_IP>/32  scram-sha-256
   host     all           n8n_bi_reader  0.0.0.0/0             reject
   host     all           n8n_bi_reader  ::/0                  reject
   ```
3. Reload config (`SELECT pg_catalog.pg_reload_conf();`) and confirm:
   - Non-TLS connections (`sslmode=disable`) for `n8n_bi_reader` are rejected.
   - Connections from any unauthorized IP or database name are rejected.

---

## 3. Mandatory Live `PUBLIC` & Extension Privilege Audit (Pre-Activation Gate)

A newly activated `LOGIN` role inherits all privileges granted to `PUBLIC` (including Supabase extensions such as `pg_net`, `pg_stat_statements`, `vault`, `pgsodium`, `dblink`, or database `TEMP` privilege). Run **all 4 audit queries** below on **BOTH TEST and Production** BEFORE enabling `LOGIN` on `n8n_bi_reader`:

```sql
-- 1. Effective relation privileges (MUST return 0 rows)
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

-- 2. Effective executable routines across ALL non-system schemas
--    (MUST return ONLY bot_reporting.recruitment_summary_v1(date,date,text))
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

-- 3. Dangerous extension schemas / PUBLIC exposure check (pg_net, vault, pgsodium, dblink, pg_stat_statements)
SELECT n.nspname AS schema_name,
       pg_catalog.has_schema_privilege('n8n_bi_reader', n.oid, 'USAGE') AS reader_can_use_schema,
       pg_catalog.has_schema_privilege('public', n.oid, 'USAGE') AS public_can_use_schema
  FROM pg_catalog.pg_namespace n
 WHERE n.nspname IN ('net', 'vault', 'pgsodium', 'extensions', 'graphql', 'graphql_public', 'realtime', 'storage', 'auth', 'public', 'bot_reporting')
 ORDER BY 1;

-- 4. Database TEMP & role membership check
--    (reader_has_temp SHOULD be false; membership_count MUST be 0)
SELECT pg_catalog.current_database() AS db_name,
       pg_catalog.has_database_privilege('n8n_bi_reader', pg_catalog.current_database(), 'TEMP') AS reader_has_temp,
       (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member = 'n8n_bi_reader'::pg_catalog.regrole) AS membership_count;
```

### Remediation Before Activation (If Audit Finds Exposure)

- If any dangerous extension schema (`net`, `vault`, `pgsodium`, etc.) or `PUBLIC` routine (e.g., `pg_net` HTTP SSRF functions, `pg_stat_statements`, `dblink`) is reachable by `PUBLIC` / `n8n_bi_reader`, revoke `PUBLIC` access explicitly (preserving existing app/Supabase service roles as required):
  ```sql
  -- Example: revoke PUBLIC usage on sensitive extension schemas and TEMP on database
  REVOKE USAGE ON SCHEMA net FROM PUBLIC;
  REVOKE USAGE ON SCHEMA vault FROM PUBLIC;
  REVOKE USAGE ON SCHEMA pgsodium FROM PUBLIC;
  REVOKE TEMP ON DATABASE <BI_DB_NAME> FROM PUBLIC;
  ```
- Re-run all 4 audit queries and archive the clean output in the release ticket before enabling `LOGIN`.

---

## 4. Activation Procedure (Per Environment, Out-of-Band Secret)

1. Generate a unique, random 32+ character password in the password manager (distinct per environment; NEVER paste into Git, chat logs, or shell history).
2. Connect to Postgres as DBA/owner and pass the secret via `psql` variable (using `HISTCONTROL=ignorespace` or secret file piped via stdin):
   ```sql
   -- Set :bot_password and :valid_until_iso (e.g. 90-day rotation window) via psql -v
   ALTER ROLE n8n_bi_reader
     LOGIN
     PASSWORD :'bot_password'
     VALID UNTIL :'valid_until_iso';

   GRANT CONNECT ON DATABASE <BI_DB_NAME> TO n8n_bi_reader;
   ```
3. Verify login over WireGuard + TLS (`sslmode=verify-full`, pinned Private CA):
   ```sql
   SELECT bot_reporting.recruitment_summary_v1('2026-10-01'::date, '2026-10-20'::date, 'all') AS result;
   ```
4. Verify negative checks using the same `n8n_bi_reader` session:
   - `SELECT * FROM public.direct_entries LIMIT 1;` -> `42501` (`permission denied`)
   - `SELECT * FROM public.direct_entry_app_users LIMIT 1;` -> `42501`
   - `CREATE TEMP TABLE probe(x int);` -> `25006` (`read-only transaction`) or `42501` (`permission denied`)
   - `SELECT bot_reporting.recruitment_summary_v1('2026-10-20'::date, '2026-10-01'::date, 'all');` -> `22023` (`BOT_INVALID_DATE_RANGE`)
5. Cross-check totals and daily counts against BI Dashboard (`direct_entry_reporting_overview`) for at least one active period and one empty period.

---

## 5. Emergency Kill-Switch & Immediate Revocation (Zero BI App Impact)

If credential leakage, prompt-injection abuse, or unexpected load occurs, disable the bot gate immediately without touching `service_role`, `bi-app`, or any operational schema:

```sql
ALTER ROLE n8n_bi_reader NOLOGIN;
REVOKE CONNECT ON DATABASE <BI_DB_NAME> FROM n8n_bi_reader;

SELECT pg_catalog.pg_terminate_backend(pid)
  FROM pg_catalog.pg_stat_activity
 WHERE usename = 'n8n_bi_reader'
   AND pid <> pg_catalog.pg_backend_pid();
```

Post-revocation verification:
```sql
SELECT r.rolname,
       r.rolcanlogin,
       pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CONNECT') AS can_connect,
       (SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE usename = r.rolname) AS active_sessions
  FROM pg_catalog.pg_roles r
 WHERE r.rolname = 'n8n_bi_reader';
```
Expected result: `rolcanlogin = false`, `can_connect = false`, `active_sessions = 0`. Confirm BI web/mobile health checks remain 100% green.

---

## 6. n8n Workflow Integration & Prompt-Injection Guardrails (T1-n8n)

Applies to workflow `lTBzU9L7COPPVQbT` (deploy ONLY after TEST sign-off):

1. **Telegram Allowlist & Rate Limit BEFORE LLM:**
   - Enforce hardcoded allowlists on `message.from.id` and `message.chat.id` plus per-`chat_id` rate limiting (recommended `<= 10 requests / minute`) BEFORE invoking DeepSeek.
2. **Local Static `get_catalog`:**
   - Serve tool metadata from static JSON inside n8n; NEVER query `information_schema`, `pg_catalog`, or deprecated `/api/integrations/n8n/v1/*` routes.
3. **Deterministic JS Validation Node BEFORE Postgres Node:**
   - Reject any unexpected/extra keys.
   - Validate `from_date` and `to_date` against `/^\d{4}-\d{2}-\d{2}$/` AND real calendar date round-trip.
   - Validate `from_date <= to_date` and inclusive span `<= 366` days.
   - Validate `provider` strictly against allowlist `["all", "hrp_direct", "hrp_ctv", "vendor"]` (default `"all"`).
4. **Static Parameterized SQL Bind Contract (ONLY Permitted Query):**
   ```sql
   SELECT bot_reporting.recruitment_summary_v1($1::date, $2::date, $3::text) AS result;
   ```
   - Connection settings: `sslmode=verify-full` with pinned Private CA certificate, `maxConnections: 2`, `queryTimeout: 12000` (ms).
5. **Output Contract (`bot_reporting.recruitment_summary.v1`):**
   ```json
   {
     "schema_version": "bot_reporting.recruitment_summary.v1",
     "period": {
       "from_date": "2026-10-01",
       "to_date": "2026-10-20",
       "period_days": 20,
       "timezone": "Asia/Ho_Chi_Minh",
       "provider": "all"
     },
     "kpi_definition": {
       "entity": "eligible_submitted_direct_entries",
       "hired_rule": "confirmed_and_counts_for_recruitment_kpi_v2"
     },
     "summary": {
       "total_hired": 7,
       "active_days_count": 5,
       "avg_daily_count": 0.35,
       "peak_daily_count": 2,
       "peak_date": "2026-10-05"
     },
     "daily_series": [
       { "date": "2026-10-01", "count": 1 },
       { "date": "2026-10-05", "count": 2 }
     ]
   }
   ```
   - Empty period returns `daily_series: []`, `total_hired: 0`, `active_days_count: 0`, `avg_daily_count: 0`, `peak_daily_count: 0`, `peak_date: null`.
6. **Error Mapping & Audit Logging:**
   - **NEVER** forward raw PostgreSQL error text, stack traces, or schema details to Telegram. Map strictly by `SQLSTATE`:
     - `22023` (`BOT_INVALID_DATE_RANGE`, `BOT_DATE_RANGE_EXCEEDED`, `BOT_INVALID_PROVIDER`) -> user-friendly parameter validation message.
     - `57014` (`query_canceled` / statement timeout) -> temporary timeout message asking user to narrow the date range.
     - Any other code -> generic unavailable message.
   - Log metadata ONLY: `ts`, `request_id`, `user_hash`, `from_date`, `to_date`, `provider`, `duration_ms`, `rows`, `outcome`, `sqlstate`. NEVER log passwords, DSNs, raw user prompts, or full response payloads.
