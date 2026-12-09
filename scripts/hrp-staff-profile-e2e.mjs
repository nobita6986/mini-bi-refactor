#!/usr/bin/env node
/**
 * HRP Staff Profile Phase 4 — Real Chromium Browser E2E Acceptance Suite.
 *
 * Boots:
 *   1. Ephemeral PostgreSQL 18 cluster (`LC_COLLATE='C'`, `LC_CTYPE='C'`, all migrations applied)
 *   2. Local Supabase-compatible HTTP shim (`/auth/v1/*` + `/rest/v1/rpc/*`) over real `pg.Pool`
 *   3. Real compiled Next.js production server (`next start`)
 *   4. Real headless Chromium/Edge via zero-dep Node 24 built-in WebSocket CDP
 *
 * Writes ALL screenshots & `e2e-summary.json` strictly outside the git repository
 * (defaults to `<os.tmpdir()>/hrp-profile-e2e-evidence`, override via
 * `HRP_PROFILE_E2E_EVIDENCE_DIR`).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..");
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const DEFAULT_EVIDENCE_DIR = path.join(os.tmpdir(), "hrp-profile-e2e-evidence");
const EVIDENCE_DIR = process.env.HRP_PROFILE_E2E_EVIDENCE_DIR || DEFAULT_EVIDENCE_DIR;

const JWT_SECRET = "hrp-profile-p4-e2e-local-jwt-secret";
const PASSWORD = "HrpProfileP4!Password";
const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

let seq = 1;
let empSeq = 500001;
const nextUuid = () => `d8410000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBinary(name, extraDirs = []) {
  const ext = process.platform === "win32" ? ".exe" : "";
  const candidates = [...extraDirs.map((dir) => path.join(dir, `${name}${ext}`)), name];
  for (const c of candidates) {
    const res = spawnSync(c, ["--version"], { encoding: "utf8", windowsHide: true });
    if (!res.error && res.status === 0) return c;
  }
  return null;
}

function findPgBinary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  return findBinary(name, binDir ? [binDir] : []);
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error("No Chromium/Edge executable found on host");
}

function runBin(file, args) {
  const res = spawnSync(file, args, { encoding: "utf8", windowsHide: true, stdio: "ignore" });
  if (res.status !== 0) {
    throw new Error(`${path.basename(file)} failed (${res.status})`);
  }
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

function readStreamBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function signHs256Jwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

function formatHalfDayUnitsLocal(units) {
  const days = units / 2;
  return Number.isInteger(days) ? `${days} ngày` : `${days.toFixed(1).replace(".", ",")} ngày`;
}

function createPgSupabaseRpc(pool) {
  const metaCache = new Map();

  async function loadOverloads(client, fnName) {
    if (metaCache.has(fnName)) return metaCache.get(fnName);
    const { rows } = await client.query(
      `select p.oid,
              p.proargnames,
              p.proargmodes,
              array(
                select pg_catalog.format_type(t, null)
                  from unnest(p.proargtypes) with ordinality as u(t, ord)
                 order by ord
              ) as arg_types,
              p.pronargs,
              p.pronargdefaults,
              p.proretset
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = $1`,
      [fnName],
    );
    const parsed = rows.map((row) => {
      const names = [];
      const rawNames = row.proargnames ?? [];
      const rawModes = row.proargmodes ?? null;
      for (let i = 0; i < rawNames.length; i += 1) {
        if (!rawModes || rawModes[i] === "i" || rawModes[i] === "b") {
          names.push(rawNames[i]);
        }
      }
      const types = new Map();
      const requiredCount = row.pronargs - row.pronargdefaults;
      const requiredNames = new Set();
      for (let i = 0; i < names.length; i += 1) {
        types.set(names[i], row.arg_types[i]);
        if (i < requiredCount) requiredNames.add(names[i]);
      }
      return { types, requiredNames, proretset: row.proretset };
    });
    metaCache.set(fnName, parsed);
    return parsed;
  }

  return async (fnName, argsObj = {}) => {
    const entries = Object.entries(argsObj ?? {}).filter(([, v]) => v !== undefined);
    const client = await pool.connect();
    try {
      const overloads = await loadOverloads(client, fnName);
      const match =
        overloads.find(
          (ov) =>
            entries.every(([k]) => ov.types.has(k)) &&
            [...ov.requiredNames].every((req) => entries.some(([k]) => k === req)),
        ) ?? overloads[0];
      if (!match) {
        return {
          data: null,
          error: {
            code: "PGRST202",
            message: `Could not find the function public.${fnName} in the schema cache`,
            details: null,
            hint: null,
          },
        };
      }

      const placeholders = [];
      const values = [];
      for (let i = 0; i < entries.length; i += 1) {
        const [key, val] = entries[i];
        const pgType = match.types.get(key);
        if (pgType === "jsonb" || pgType === "json") {
          values.push(val === null ? null : typeof val === "string" ? val : JSON.stringify(val));
        } else {
          values.push(val);
        }
        placeholders.push(pgType ? `${key} => $${i + 1}::${pgType}` : `${key} => $${i + 1}`);
      }

      const sql = match.proretset
        ? `select * from public.${fnName}(${placeholders.join(", ")})`
        : `select public.${fnName}(${placeholders.join(", ")}) as data`;

      await client.query(
        "begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role service_role",
      );
      try {
        const res = await client.query(sql, values);
        await client.query("commit");
        return { data: match.proretset ? res.rows : (res.rows[0]?.data ?? null), error: null };
      } catch (err) {
        await client.query("rollback").catch(() => {});
        return {
          data: null,
          error: {
            code: err?.code ?? "P0001",
            message: err?.message ?? String(err),
            details: err?.detail ?? null,
            hint: err?.hint ?? null,
          },
        };
      }
    } finally {
      client.release();
    }
  };
}

function pgErrorToHttpStatus(code) {
  if (!code) return 400;
  if (code === "23505" || code === "PT409") return 409;
  if (code === "42501" || code === "PT403") return 403;
  if (code === "PT404" || code === "PGRST202") return 404;
  if (code === "PT401") return 401;
  return 400;
}

async function startSupabaseShim(pool, pgRpc) {
  const accountsByEmail = new Map();
  const adminUsersById = new Map();
  const sessionsByToken = new Map();
  const refreshTokens = new Map();

  function registerAccount({ email, password = PASSWORD, authSubject, workerAccountId = null }) {
    const normalizedEmail = email.toLowerCase();
    accountsByEmail.set(normalizedEmail, {
      email: normalizedEmail,
      password,
      authSubject,
      workerAccountId,
    });
    const nowIso = new Date().toISOString();
    adminUsersById.set(authSubject, {
      id: authSubject,
      aud: "authenticated",
      role: "authenticated",
      email: normalizedEmail,
      email_confirmed_at: nowIso,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: nowIso,
      updated_at: nowIso,
    });
  }

  async function mintSession(account) {
    const sessionId = randomUUID();
    let workerAccountId = account.workerAccountId;
    if (!workerAccountId) {
      const {
        rows: [waRow],
      } = await pool.query(
        `select wa.worker_account_id::text
           from public.worker_accounts wa
           join public.direct_entry_app_users u on u.app_user_id = wa.app_user_id
          where u.auth_subject = $1::uuid`,
        [account.authSubject],
      );
      if (waRow) workerAccountId = waRow.worker_account_id;
    }
    if (workerAccountId) {
      await pool.query(
        `insert into auth.sessions (id, user_id, created_at, not_after)
         select $1::uuid, $2::uuid, greatest(coalesce(wa.session_revoked_before, pg_catalog.clock_timestamp()), pg_catalog.clock_timestamp()), null
           from public.worker_accounts wa where wa.worker_account_id = $3::uuid`,
        [sessionId, account.authSubject, workerAccountId],
      );
    } else {
      await pool.query(
        `insert into auth.sessions (id, user_id, created_at, not_after)
         values ($1::uuid, $2::uuid, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '1 day')`,
        [sessionId, account.authSubject],
      );
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + 3600;
    const accessToken = signHs256Jwt({
      sub: account.authSubject,
      aud: "authenticated",
      role: "authenticated",
      email: account.email,
      session_id: sessionId,
      iat: nowSec,
      exp: expSec,
    });
    const refreshToken = `rt_${randomUUID()}`;
    const nowIso = new Date().toISOString();
    const userObj = {
      id: account.authSubject,
      aud: "authenticated",
      role: "authenticated",
      email: account.email,
      email_confirmed_at: nowIso,
      last_sign_in_at: nowIso,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: nowIso,
      updated_at: nowIso,
    };
    const record = { account, sessionId, accessToken, refreshToken, userObj };
    sessionsByToken.set(accessToken, record);
    refreshTokens.set(refreshToken, record);
    return {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: expSec,
      refresh_token: refreshToken,
      user: userObj,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const method = req.method ?? "GET";

      if (pathname === "/auth/v1/token" && method === "POST") {
        const grantType = url.searchParams.get("grant_type") ?? "password";
        const raw = await readStreamBody(req);
        const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        if (grantType === "password") {
          const email = String(body.email ?? "").trim().toLowerCase();
          const password = String(body.password ?? "");
          const acct = accountsByEmail.get(email);
          if (!acct || acct.password !== password) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials" }));
            return;
          }
          const session = await mintSession(acct);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(session));
          return;
        }
        if (grantType === "refresh_token") {
          const prev = refreshTokens.get(String(body.refresh_token ?? ""));
          if (!prev) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant", error_description: "Invalid refresh token" }));
            return;
          }
          const session = await mintSession(prev.account);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(session));
          return;
        }
      }

      if (pathname === "/auth/v1/user" && method === "GET") {
        const authHeader = String(req.headers.authorization ?? "");
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        const rec = sessionsByToken.get(token);
        if (!rec) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: 401, error_code: "bad_jwt", msg: "Invalid JWT" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(rec.userObj));
        return;
      }

      if (pathname === "/auth/v1/logout" && method === "POST") {
        const authHeader = String(req.headers.authorization ?? "");
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        const rec = sessionsByToken.get(token);
        if (rec) {
          sessionsByToken.delete(token);
          refreshTokens.delete(rec.refreshToken);
        }
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === "/auth/v1/admin/users" && method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ users: [...adminUsersById.values()], aud: "authenticated" }));
        return;
      }

      if (pathname.startsWith("/auth/v1/admin/users/") && method === "GET") {
        const userId = decodeURIComponent(pathname.slice("/auth/v1/admin/users/".length));
        const existingUser = adminUsersById.get(userId);
        if (!existingUser) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "user_not_found", msg: "User not found" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(existingUser));
        return;
      }

      if (pathname.startsWith("/rest/v1/rpc/") && method === "POST") {
        const fnName = decodeURIComponent(pathname.slice("/rest/v1/rpc/".length));
        const raw = await readStreamBody(req);
        const args = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        const { data, error } = await pgRpc(fnName, args);
        if (error) {
          res.writeHead(pgErrorToHttpStatus(error.code), { "content-type": "application/json" });
          res.end(JSON.stringify(error));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", path: pathname, method }));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "500", message: err instanceof Error ? err.message : String(err) }));
    }
  });

  const port = await freePort();
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    registerAccount,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function startNextServer({ supabaseUrl }) {
  const buildIdPath = path.join(ROOT, ".next", "BUILD_ID");
  if (!existsSync(buildIdPath)) {
    throw new Error("Missing .next/BUILD_ID — run pnpm build before running HRP Profile E2E");
  }
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const port = await freePort();
  const logs = [];
  const child = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "hrp-p4-e2e-publishable-key",
      SUPABASE_SECRET_KEY: "hrp-p4-e2e-secret-key",
      SUPABASE_SERVICE_ROLE_KEY: "hrp-p4-e2e-secret-key",
      DIRECT_ENTRY_API_ENABLED: "true",
      DIRECT_ENTRY_UI_ENABLED: "true",
      WORKER_PORTAL_ENABLED: "true",
      PUBLIC_JOBS_PREVIEW_HOST: "localhost",
    },
  });
  child.stdout?.on("data", (d) => logs.push(d.toString("utf8")));
  child.stderr?.on("data", (d) => logs.push(d.toString("utf8")));

  const baseUrl = `http://127.0.0.1:${port}`;
  const workerBaseUrl = `http://localhost:${port}`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Next.js exited prematurely (${child.exitCode}): ${logs.join("")}`);
    }
    try {
      const res = await fetch(`${baseUrl}/login`, { redirect: "manual" });
      if (res.status >= 200 && res.status < 500) {
        return { port, baseUrl, workerBaseUrl, logs, stop: () => killProcessTree(child) };
      }
    } catch {
      // retry
    }
    await sleep(250);
  }
  killProcessTree(child);
  throw new Error(`Timed out waiting for Next.js on ${baseUrl}: ${logs.join("")}`);
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Set();

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) {
            p.reject(new Error(`CDP ${p.method} failed: ${msg.error.message} (${msg.error.code})`));
          } else {
            p.resolve(msg.result ?? {});
          }
        }
        return;
      }
      for (const fn of this.eventListeners) fn(msg);
    });
    ws.addEventListener("close", () => {
      for (const [, p] of this.pending) p.reject(new Error("CDP WebSocket closed"));
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
    });
  }
  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }
  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchBrowser(tmpDir) {
  const exe = findBrowserExecutable();
  const userDataDir = path.join(tmpDir, "chrome-profile");
  await mkdir(userDataDir, { recursive: true });

  const child = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-default-apps",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );

  const stderrChunks = [];
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Browser DevTools startup timeout: ${stderrChunks.join("")}`));
    }, 20_000);
    child.stderr?.on("data", (buf) => {
      const text = buf.toString("utf8");
      stderrChunks.push(text);
      const m = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early (${code}): ${stderrChunks.join("")}`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const cdp = new CdpConnection(ws);

  const contexts = [];
  const telemetry = {
    pageErrors: [],
    consoleErrors: [],
    http5xx: [],
  };

  async function newPage({ width = 1440, height = 900, mobile = false } = {}) {
    const { browserContextId } = await cdp.send("Target.createBrowserContext");
    contexts.push(browserContextId);
    const { targetId } = await cdp.send("Target.createTarget", {
      url: "about:blank",
      browserContextId,
      width,
      height,
    });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params = {}) => cdp.send(method, params, sessionId);

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
    if (mobile) {
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await send("Emulation.setUserAgentOverride", { userAgent: MOBILE_UA });
    }

    const unsub = cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Runtime.exceptionThrown") {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ??
          msg.params?.exceptionDetails?.text ??
          "Unhandled page exception";
        telemetry.pageErrors.push(desc);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const argsText = (msg.params.args ?? [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(" ");
        telemetry.consoleErrors.push(argsText);
      } else if (msg.method === "Network.responseReceived") {
        const status = msg.params?.response?.status ?? 0;
        const url = msg.params?.response?.url ?? "";
        if (status >= 500) {
          telemetry.http5xx.push(`${status} ${url}`);
        }
      }
    });

    async function evaluate(fnSource, arg = undefined) {
      const expr = arg === undefined ? `(${fnSource})()` : `(${fnSource})(${JSON.stringify(arg)})`;
      const res = await send("Runtime.evaluate", {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(
          `Page eval error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
        );
      }
      return res.result?.value;
    }

    async function waitFor(fnSource, arg, { timeoutMs = 15_000, label = "condition" } = {}) {
      const start = Date.now();
      let lastVal = null;
      while (Date.now() - start < timeoutMs) {
        lastVal = await evaluate(fnSource, arg);
        if (lastVal) return lastVal;
        await sleep(80);
      }
      const snapshot = await evaluate(() => ({
        url: location.href,
        title: document.title,
        textPreview: (document.body?.innerText ?? "").slice(0, 800),
      }));
      throw new Error(
        `Timed out waiting for ${label} (${timeoutMs}ms). lastVal=${JSON.stringify(lastVal)} url=${snapshot.url}\nBody:\n${snapshot.textPreview}`,
      );
    }

    const page = {
      send,
      evaluate,
      waitFor,
      async setViewport({ width: w, height: h, mobile: m }) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: w,
          height: h,
          deviceScaleFactor: m ? 2 : 1,
          mobile: m,
        });
        await send("Emulation.setTouchEmulationEnabled", { enabled: Boolean(m), maxTouchPoints: m ? 5 : 1 });
        await sleep(150);
      },
      async goto(url) {
        await send("Page.navigate", { url });
        await waitFor(() => document.readyState === "complete", undefined, {
          timeoutMs: 20_000,
          label: `page load ${url}`,
        });
        await sleep(200);
      },
      async reload() {
        await send("Page.reload", { ignoreCache: false });
        await waitFor(() => document.readyState === "complete", undefined, {
          timeoutMs: 20_000,
          label: "page reload",
        });
        await sleep(250);
      },
      async url() {
        return evaluate(() => location.href);
      },
      async waitForSelector(selector, timeoutMs = 15_000) {
        await waitFor((sel) => Boolean(document.querySelector(sel)), selector, {
          timeoutMs,
          label: `selector ${selector}`,
        });
      },
      async waitForText(text, selector = "body", timeoutMs = 15_000) {
        await waitFor(
          ({ sel, txt }) => {
            const el = document.querySelector(sel);
            return Boolean(el && el.textContent && el.textContent.includes(txt));
          },
          { sel: selector, txt: text },
          { timeoutMs, label: `text "${text}" in ${selector}` },
        );
      },
      async textContent(selector = "body") {
        return evaluate((sel) => document.querySelector(sel)?.textContent ?? "", selector);
      },
      async click(selector) {
        await page.waitForSelector(selector);
        const ok = await evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          el.scrollIntoView({ block: "center", inline: "nearest" });
          el.click();
          return true;
        }, selector);
        assert.equal(ok, true, `Failed to click ${selector}`);
      },
      async mouseClick(selector) {
        await page.waitForSelector(selector);
        const pt = await evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "nearest" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, selector);
        assert.ok(pt, `Failed to locate ${selector} for mouseClick`);
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      },
      async clickButtonByText(text, containerSelector = "body") {
        const clicked = await evaluate(
          ({ sel, txt }) => {
            const root = document.querySelector(sel);
            if (!root) return false;
            const els = [...root.querySelectorAll("button, a, [role='menuitem']")];
            const match = els.find((el) => (el.textContent ?? "").trim() === txt || (el.textContent ?? "").includes(txt));
            if (!match) return false;
            match.scrollIntoView({ block: "center", inline: "nearest" });
            match.click();
            return true;
          },
          { sel: containerSelector, txt: text },
        );
        assert.equal(clicked, true, `Button/link "${text}" not found in ${containerSelector}`);
      },
      async fill(selector, value) {
        await page.waitForSelector(selector);
        const ok = await evaluate(
          ({ sel, val }) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            el.scrollIntoView({ block: "center", inline: "nearest" });
            el.focus();
            const proto =
              el.tagName === "TEXTAREA"
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          },
          { sel: selector, val: value },
        );
        assert.equal(ok, true, `Failed to fill ${selector}`);
      },
      async loginViaUi(identifier, { password = PASSWORD, modeLabel = null, expectedUrlPart = null } = {}) {
        await page.waitForSelector("#login-email");
        if (modeLabel) {
          await page.clickButtonByText(modeLabel, "form");
          await sleep(100);
        }
        await page.fill("#login-email", identifier);
        await page.fill("#login-password", password);
        await page.click('button[type="submit"]');
        await waitFor(
          (part) => !location.pathname.startsWith("/login") && (!part || location.href.includes(part)),
          expectedUrlPart,
          { timeoutMs: 15_000, label: `login redirect for ${identifier}` },
        );
        await sleep(250);
      },
      async browserFetchJson(urlPath, { method = "GET", body = undefined } = {}) {
        return evaluate(
          async ({ p, m, b }) => {
            const res = await fetch(p, {
              method: m,
              credentials: "same-origin",
              headers: b !== undefined ? { "content-type": "application/json" } : {},
              ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
            });
            const text = await res.text();
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
            return { status: res.status, json, text };
          },
          { p: urlPath, m: method, b: body },
        );
      },
      async getCookieHeader(urls) {
        const { cookies } = await send("Network.getCookies", { urls });
        return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      },
      async measureOverflow(surfaceName) {
        await sleep(150);
        const metrics = await evaluate(() => ({
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        }));
        assert.equal(
          metrics.overflowPx,
          0,
          `Horizontal overflow on ${surfaceName} (${metrics.innerWidth}x${metrics.innerHeight}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
        return { surface: surfaceName, ...metrics };
      },
      async screenshot(filename) {
        const target = path.join(EVIDENCE_DIR, filename);
        const { data } = await send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
        });
        await writeFile(target, Buffer.from(data, "base64"));
        return filename;
      },
      async close() {
        unsub();
        await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      },
    };
    return page;
  }

  return {
    newPage,
    telemetry,
    async close() {
      for (const id of contexts) {
        await cdp.send("Target.disposeBrowserContext", { browserContextId: id }).catch(() => {});
      }
      cdp.close();
      killProcessTree(child);
    },
  };
}

function workerDetails(displayName) {
  return {
    display_name: displayName,
    date_of_birth: { state: "unknown" },
    national_id: { state: "unknown" },
    address: { state: "unknown" },
    phone: { state: "unknown" },
  };
}

async function main() {
  const initdb = findPgBinary("initdb");
  const pgCtl = findPgBinary("pg_ctl");
  assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

  await mkdir(EVIDENCE_DIR, { recursive: true });
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-p4-e2e-"));
  const pgData = path.join(tmpDir, "data");
  const pgLog = path.join(tmpDir, "pg.log");

  let pgStarted = false;
  let pool = null;
  let supabaseShim = null;
  let nextServer = null;
  let browser = null;

  const screenshots = [];
  const overflowChecks = [];
  const caseResults = [];

  try {
    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    const pgPort = await freePort();
    runBin(pgCtl, [
      "-D",
      pgData,
      "-l",
      pgLog,
      "-o",
      `-F -h 127.0.0.1 -p ${pgPort} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
      "-w",
      "start",
    ]);
    pgStarted = true;

    const databaseUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
    const setupClient = new Client({ connectionString: databaseUrl, application_name: "hrp_p4_e2e_setup" });
    await setupClient.connect();
    try {
      await setupClient.query(
        "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
          " create schema auth;" +
          " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
          " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
      );
      await runMigrationApply({
        directory: MIGRATION_DIR,
        loadConfig: async () => ({ databaseUrl, projectRef: "hrpp4e2e", usesPooler: false }),
        createClient: (url) => new Client({ connectionString: url }),
        log: () => {},
        errorLog: (m) => console.error(m),
      });
    } finally {
      await setupClient.end();
    }

    pool = new Pool({ connectionString: databaseUrl, max: 12 });
    const pgRpc = createPgSupabaseRpc(pool);
    supabaseShim = await startSupabaseShim(pool, pgRpc);

    // Seed synthetic E2E actors & domain data
    const {
      rows: [dt],
    } = await pool.query(
      "select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as today_vn, extract(year from (now() at time zone 'Asia/Ho_Chi_Minh'))::int as yr",
    );
    const todayVn = dt.today_vn;
    const currentYear = dt.yr;

    const { rows: depts } = await pool.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await pool.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    async function seedInternal(emailPrefix, displayName) {
      const auth = nextUuid();
      const app = nextUuid();
      const email = `${emailPrefix}@hrpartner.vn`;
      await pool.query("insert into auth.users(id, email) values ($1::uuid, $2)", [auth, email]);
      await pool.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [app, auth, displayName],
      );
      supabaseShim.registerAccount({ email, authSubject: auth });
      return { auth, app, email, loginId: emailPrefix.toLowerCase(), name: displayName };
    }

    // 1. Full Admin
    const ADMIN = await seedInternal("admin.e2e", "Quản trị viên E2E");
    const adminPersonId = nextUuid();
    await pool.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, 'EMP-E2E-ADMIN', $2, '2024-01-10', 'ACTIVE', 1)`,
      [adminPersonId, ADMIN.name],
    );
    await pool.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2024-01-10T00:00:00Z', 'Seed admin E2E')`,
      [ADMIN.app, adminPersonId],
    );
    await pool.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2024-01-10T00:00:00Z', 'Seed admin dept')`,
      [adminPersonId, deptByKey.MANAGEMENT_BOD],
    );
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed E2E Admin', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    // 2. Linked HRP Staff (with KPI + Leave balance + Dates + Contact fields)
    const STAFF = await seedInternal("staff.khoi.e2e", "Nguyễn Minh Khôi");
    const staffRecGroupId = nextUuid();
    await pool.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, active)
       values ($1::uuid, 'E2E_REC_STAFF', 'Nhóm Tuyển dụng E2E', $2::uuid, true)`,
      [staffRecGroupId, deptByKey.RECRUITMENT],
    );
    await pool.query(
      `insert into public.authz_user_group_capabilities (group_id, capability)
       values ($1::uuid, 'entry_own')`,
      [staffRecGroupId],
    );
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, assigned_by_app_user_id)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed E2E staff group', $3::uuid)`,
      [staffRecGroupId, STAFF.app, ADMIN.app],
    );

    const teamId = nextUuid();
    await pool.query(
      `insert into public.teams (team_id, code, display_name, active, version)
       values ($1::uuid, 'TEAM_E2E_MB', 'Nhóm Tuyển dụng Miền Bắc', true, 1)`,
      [teamId],
    );
    await pool.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ('PRJ-E2E-ALPHA', 'Dự án E2E Alpha', true, 1)`,
    );
    await pool.query(
      `insert into public.collaborators (collaborator_id, display_name, active, version)
       values ('CTV_E2E_01', 'CTV E2E Mẫu 01', true, 1)`,
    );

    const staffRecruiterId = nextUuid();
    await pool.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active, version)
       values ($1::uuid, $2, 'REC-E2E-KHOI', 'STAFF', true, 1)`,
      [staffRecruiterId, STAFF.name],
    );
    await pool.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-02-15', true)`,
      [staffRecruiterId],
    );
    await pool.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-02-15', true)`,
      [staffRecruiterId, teamId],
    );
    await pool.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current, suspended_by_account_disable)
       values ($1::uuid, $2::uuid, true, '2025-02-15', true, false)`,
      [STAFF.app, staffRecruiterId],
    );

    const staffPersonId = nextUuid();
    await pool.query(
      `insert into public.organization_persons (
         person_id, employee_code, full_name, joined_on, status, recruiter_id,
         phone, contact_email, address, job_title, version
       ) values (
         $1::uuid, 'EMP-E2E-STAFF', $2, '2025-02-15', 'ACTIVE', $3::uuid,
         '0901234567', 'khoi.contact@hrpartner.vn', 'Quận 1, TP. Hồ Chí Minh', 'Chuyên viên Tuyển dụng', 1
       )`,
      [staffPersonId, STAFF.name, staffRecruiterId],
    );
    await pool.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-02-15T00:00:00Z', 'Seed linked E2E staff')`,
      [STAFF.app, staffPersonId],
    );
    await pool.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-02-15T00:00:00Z', 'Seed E2E recruitment dept')`,
      [staffPersonId, deptByKey.RECRUITMENT],
    );
    await pool.query(
      `insert into public.leave_employee_profiles (
         app_user_id, employment_status, work_start_date, official_effective_date
       ) values ($1::uuid, 'OFFICIAL', '2025-02-15', '2025-04-15')`,
      [STAFF.app],
    );
    // Add an explicit opening leave lot so leave balance is non-zero & clearly verifiable
    await pool.query(
      `insert into public.leave_lots (
         lot_id, app_user_id, leave_year, lot_kind, granted_units, reserved_units, consumed_units, expired_units,
         usable_from_date, expires_after_date, source_ref
       ) values (
         $1::uuid, $2::uuid, $3, 'OPENING_CURRENT_YEAR', 6, 0, 2, 0,
         make_date($3, 1, 1), make_date($3, 12, 31), 'E2E_SEED_OPENING'
       )`,
      [nextUuid(), STAFF.app, currentYear],
    );

    // Seed 2 confirmed direct entries for STAFF in current VN month (1 direct + 1 CTV)
    const yr = todayVn.slice(0, 4);
    for (const item of [
      { name: "Lao động E2E 01", collaboratorId: null },
      { name: "Lao động E2E 02", collaboratorId: "CTV_E2E_01" },
    ]) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        const entryId = nextUuid();
        const subId = nextUuid();
        const candId = nextUuid();
        await c.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await c.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
           values ($1::uuid, $2::uuid, 'DRAFT', null, 1)`,
          [subId, STAFF.app],
        );
        await c.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
             employee_code, worker_details, recruiter_id, team_id, provider_type, collaborator_id,
             labor_type, intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PRJ-E2E-ALPHA', $5::date,
             $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', $10,
             'TEMPORARY', 'CONFIRMED', ($5::text || 'T04:00:00Z')::timestamptz, false
           )`,
          [
            entryId,
            subId,
            candId,
            STAFF.app,
            todayVn,
            `hrp-${yr}-${String(empSeq++).padStart(6, "0")}`,
            JSON.stringify(workerDetails(item.name)),
            staffRecruiterId,
            teamId,
            item.collaboratorId,
          ],
        );
        await c.query(
          `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid`,
          [subId],
        );
        await c.query("commit");
      } catch (err) {
        await c.query("rollback").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
    }

    // 3. Unlinked Old HRP Account
    const UNLINKED = await seedInternal("unlinked.old.e2e", "Tài khoản Cũ Chưa Liên Kết");
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, assigned_by_app_user_id)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed E2E unlinked group', $3::uuid)`,
      [staffRecGroupId, UNLINKED.app, ADMIN.app],
    );

    // 4. External Partner Account (Vendor)
    const PARTNER_CODE = "VND_E2E_EXT";
    const PARTNER_USERNAME = PARTNER_CODE.toLowerCase();
    const PARTNER = await seedInternal(PARTNER_USERNAME, "Đối tác Vendor E2E");
    await pool.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ($1, $2, true, 1)`,
      [PARTNER_CODE, PARTNER.name],
    );
    await pool.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid, username = $2, account_state = 'ACTIVE',
              activated_at = now(), must_change_password = false
        where vendor_id = $3`,
      [PARTNER.app, PARTNER_USERNAME, PARTNER_CODE],
    );

    // 5. External Worker Portal Account
    const WORKER_CCCD = "001095998877";
    const WORKER_LOGIN_CODE = `nld_${sha256(`worker:${WORKER_CCCD}`).slice(0, 32)}`;
    const WORKER = await seedInternal(WORKER_LOGIN_CODE, "Người lao động E2E");
    const {
      rows: [waRow],
    } = await pool.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at, must_change_password
       ) values ($1, right($1, 4), $2, $3::uuid, $4, 'ACTIVE', now(), false)
       returning worker_account_id::text`,
      [WORKER_CCCD, WORKER_LOGIN_CODE, WORKER.app, WORKER.name],
    );
    supabaseShim.registerAccount({
      email: WORKER.email,
      authSubject: WORKER.auth,
      workerAccountId: waRow.worker_account_id,
    });

    // Boot real Next.js server & headless Chromium
    nextServer = await startNextServer({ supabaseUrl: supabaseShim.url });
    browser = await launchBrowser(tmpDir);

    // =========================================================================
    // CASE 1: Linked HRP user -> UserSessionControl -> "Hồ sơ của tôi" (/profile)
    //         5 sections, dd/mm/yyyy + badges, 0 edit buttons, KPI & Leave parity,
    //         0px overflow Desktop & Mobile
    // =========================================================================
    const staffPage = await browser.newPage({ width: 1440, height: 900 });
    try {
      await staffPage.goto(`${nextServer.baseUrl}/login`);
      await staffPage.loginViaUi(STAFF.email);

      // Open account dropdown (`UserSessionControl`) and click "Hồ sơ của tôi"
      await staffPage.waitForSelector('button[aria-label^="Tài khoản:"]');
      await staffPage.mouseClick('button[aria-label^="Tài khoản:"]');
      await staffPage.waitForSelector('a[href="/profile"]');
      await staffPage.click('a[href="/profile"]');
      await staffPage.waitFor(() => location.pathname === "/profile", undefined, {
        label: "navigation to /profile",
      });
      await staffPage.waitForSelector('[data-testid="hrp-profile-section-personal"]');
      await staffPage.waitForSelector('[data-testid="hrp-profile-section-org"]');
      await staffPage.waitForSelector('[data-testid="hrp-profile-section-kpi"]');
      await staffPage.waitForSelector('[data-testid="hrp-profile-section-work"]');
      await staffPage.waitForSelector('[data-testid="hrp-profile-section-history"]');

      // Verify unified 2-card dd/mm/yyyy dates + zero legacy split badges + zero edit buttons
      const personalText = await staffPage.textContent('[data-testid="hrp-profile-section-personal"]');
      assert.ok(personalText.includes("Ngày vào làm"), "Expected unified 'Ngày vào làm' date card");
      assert.ok(personalText.includes("Ngày chính thức"), "Expected 'Ngày chính thức' date card");
      assert.ok(personalText.includes("Chính thức"), "Expected 'Chính thức' employment status badge");
      assert.ok(personalText.includes("15/02/2025"), "Expected dd/mm/yyyy 15/02/2025 in personal section");
      assert.ok(personalText.includes("15/04/2025"), "Expected dd/mm/yyyy 15/04/2025 in personal section");
      assert.equal(personalText.includes("Hồ sơ tổ chức"), false, "Legacy 'Hồ sơ tổ chức' split badge must not appear");
      assert.equal(personalText.includes("Hồ sơ nghỉ phép"), false, "Legacy 'Hồ sơ nghỉ phép' split badge must not appear");
      assert.equal(personalText.includes("Ngày bắt đầu làm việc"), false, "Legacy 'Ngày bắt đầu làm việc' label must not appear");
      const dateCardInfo = await staffPage.evaluate(() => ({
        total: document.querySelectorAll('[data-testid^="hrp-profile-date-card-"]').length,
        hasJoinedOn: Boolean(document.querySelector('[data-testid="hrp-profile-date-card-joined-on"]')),
        hasOfficial: Boolean(document.querySelector('[data-testid="hrp-profile-date-card-official"]')),
      }));
      assert.deepEqual(
        dateCardInfo,
        { total: 2, hasJoinedOn: true, hasOfficial: true },
        "Personal section must render exactly 2 unified date cards (joined-on + official)",
      );
      const editBtnCount = await staffPage.evaluate(
        () => document.querySelectorAll('[data-testid="hrp-profile-edit-btn"]').length,
      );
      assert.equal(editBtnCount, 0, "Self mode (/profile) must show 0 edit buttons");

      // Verify KPI & Leave values on /profile
      const profileKpiText = (await staffPage.textContent('[data-testid="hrp-kpi-hired-confirmed"]')).trim();
      assert.equal(profileKpiText, "2", "Expected KPI hired_confirmed_count = 2 on /profile");

      const myProfileApi = await staffPage.browserFetchJson("/api/hrp-profiles/me");
      assert.equal(myProfileApi.status, 200);
      const profileAvailUnits = myProfileApi.json.profile.attendance_leave_work.leave.balance.available_units;
      const expectedAvailLabel = formatHalfDayUnitsLocal(profileAvailUnits);
      const workText = await staffPage.textContent('[data-testid="hrp-profile-section-work"]');
      assert.ok(
        workText.includes(expectedAvailLabel),
        `Expected leave balance "${expectedAvailLabel}" in /profile work section`,
      );

      // Desktop 1440x900 overflow & screenshot
      overflowChecks.push(await staffPage.measureOverflow("linked-self-profile-desktop"));
      screenshots.push(await staffPage.screenshot("01-linked-self-profile-desktop.png"));

      // Mobile 390x844 overflow & screenshot
      await staffPage.setViewport({ width: 390, height: 844, mobile: true });
      overflowChecks.push(await staffPage.measureOverflow("linked-self-profile-mobile"));
      screenshots.push(await staffPage.screenshot("02-linked-self-profile-mobile.png"));
      await staffPage.setViewport({ width: 1440, height: 900, mobile: false });

      // Cross-check KPI against /dashboard AND /api/reporting/overview
      const monthStart = `${todayVn.slice(0, 7)}-01`;
      const overviewApi = await staffPage.browserFetchJson(
        `/api/reporting/overview?from=${monthStart}&to=${todayVn}&provider=all`,
      );
      assert.equal(overviewApi.status, 200);
      assert.equal(
        overviewApi.json.data.kpi.hired_in_period_count,
        Number(profileKpiText),
        "/profile KPI must match /api/reporting/overview",
      );
      await staffPage.goto(`${nextServer.baseUrl}/dashboard?from=${monthStart}&to=${todayVn}`);
      await staffPage.waitForText("Tổng quan tuyển dụng");
      const dashText = await staffPage.textContent("main");
      assert.ok(dashText.includes("2"), "/dashboard must render matching KPI count 2");

      // Cross-check Leave balance against /leave AND /api/leave/me
      const leaveApi = await staffPage.browserFetchJson(`/api/leave/me?year=${currentYear}`);
      assert.equal(leaveApi.status, 200);
      assert.equal(
        leaveApi.json.data.balance.available_units,
        profileAvailUnits,
        "/profile read-only leave balance must match /api/leave/me 100%",
      );
      await staffPage.goto(`${nextServer.baseUrl}/leave`);
      await staffPage.waitForText(expectedAvailLabel);

      // CASE 4a: Non-admin HRP denied on /admin/organization/persons/[otherId] and APIs
      await staffPage.goto(`${nextServer.baseUrl}/admin/organization/persons/${adminPersonId}`);
      await staffPage.waitForSelector('[role="alert"]');
      const deniedUnifiedCount = await staffPage.evaluate(
        () => document.querySelectorAll('[data-testid="hrp-profile-unified-view"]').length,
      );
      assert.equal(deniedUnifiedCount, 0, "Non-admin must NOT see unified profile on another person's admin URL");

      const getOtherRes = await staffPage.browserFetchJson(`/api/hrp-profiles/${adminPersonId}`);
      assert.equal(getOtherRes.status, 403, "Non-admin GET /api/hrp-profiles/[otherId] must return 403");

      const patchOwnRes = await staffPage.browserFetchJson(`/api/hrp-profiles/${staffPersonId}`, {
        method: "PATCH",
        body: {
          expected_version: 1,
          phone: "0909998877",
          contact_email: null,
          address: null,
          job_title: null,
          reason: "Non-admin self patch attempt",
          idempotency_key: "e2e-nonadmin-patch-1",
        },
      });
      assert.equal(patchOwnRes.status, 403, "Non-admin PATCH /api/hrp-profiles/[ownId] must return 403");

      caseResults.push({
        id: "C1_LINKED_SELF_AND_NONADMIN_AUTHZ",
        status: "PASS",
        kpiMatched: 2,
        leaveAvailableUnitsMatched: profileAvailUnits,
      });
    } finally {
      await staffPage.close();
    }

    // =========================================================================
    // CASE 2: Unlinked old HRP account -> /profile -> UNLINKED_ACCOUNT banner
    //         & guidance (no fake person fields), 0px overflow Desktop & Mobile
    // =========================================================================
    const unlinkedPage = await browser.newPage({ width: 1440, height: 900 });
    try {
      await unlinkedPage.goto(`${nextServer.baseUrl}/login`);
      await unlinkedPage.loginViaUi(UNLINKED.email);
      await unlinkedPage.goto(`${nextServer.baseUrl}/profile`);
      await unlinkedPage.waitForSelector('[data-testid="hrp-profile-state-banner"]');
      const bannerText = await unlinkedPage.textContent('[data-testid="hrp-profile-state-banner"]');
      assert.ok(bannerText.length > 20, "UNLINKED_ACCOUNT banner must show clear guidance");
      const unlinkedApi = await unlinkedPage.browserFetchJson("/api/hrp-profiles/me");
      assert.equal(unlinkedApi.status, 200);
      assert.equal(unlinkedApi.json.profile.profile_state, "UNLINKED_ACCOUNT");
      assert.equal(unlinkedApi.json.profile.person, null);
      const editCount = await unlinkedPage.evaluate(
        () => document.querySelectorAll('[data-testid="hrp-profile-edit-btn"]').length,
      );
      assert.equal(editCount, 0);

      overflowChecks.push(await unlinkedPage.measureOverflow("unlinked-self-profile-desktop"));
      screenshots.push(await unlinkedPage.screenshot("03-unlinked-self-profile-desktop.png"));

      await unlinkedPage.setViewport({ width: 390, height: 844, mobile: true });
      overflowChecks.push(await unlinkedPage.measureOverflow("unlinked-self-profile-mobile"));
      screenshots.push(await unlinkedPage.screenshot("04-unlinked-self-profile-mobile.png"));

      caseResults.push({ id: "C2_UNLINKED_SELF_PROFILE", status: "PASS" });
    } finally {
      await unlinkedPage.close();
    }

    // =========================================================================
    // CASE 3 & 4d: Full Admin -> /admin/organization/persons/[personId]
    //              inline edit + reload persistence + history + 409 conflict recovery
    //              + /admin/organization/persons directory excludes Partner & Worker
    // =========================================================================
    const adminPage = await browser.newPage({ width: 1440, height: 900 });
    try {
      await adminPage.goto(`${nextServer.baseUrl}/login`);
      await adminPage.loginViaUi(ADMIN.email);

      await adminPage.goto(`${nextServer.baseUrl}/admin/organization/persons/${staffPersonId}`);
      await adminPage.waitForSelector('[data-testid="hrp-profile-unified-view"]');
      await adminPage.waitForSelector('[data-testid="hrp-profile-edit-btn"]');

      // Edit all 4 fields + reason -> save
      await adminPage.click('[data-testid="hrp-profile-edit-btn"]');
      await adminPage.waitForSelector('[data-testid="hrp-profile-edit-form"]');
      await adminPage.fill('[data-testid="hrp-profile-input-job-title"]', "Trưởng nhóm Tuyển dụng");
      await adminPage.fill('[data-testid="hrp-profile-input-phone"]', "0908887766");
      await adminPage.fill('[data-testid="hrp-profile-input-contact-email"]', "khoi.updated@hrpartner.vn");
      await adminPage.fill('[data-testid="hrp-profile-input-address"]', "Quận 3, TP. Hồ Chí Minh");
      await adminPage.fill('[data-testid="hrp-profile-input-reason"]', "Cập nhật thông tin liên hệ qua E2E Phase 4");
      await adminPage.click('[data-testid="hrp-profile-save-btn"]');

      // Wait until edit form closes after save
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="hrp-profile-edit-form"]'),
        undefined,
        { label: "edit form closes after successful save" },
      );

      // Reload & assert persistence + audit history entry
      await adminPage.reload();
      await adminPage.waitForSelector('[data-testid="hrp-profile-section-personal"]');
      await adminPage.waitForText("Trưởng nhóm Tuyển dụng", '[data-testid="hrp-profile-section-personal"]');
      const persistedPersonal = await adminPage.textContent('[data-testid="hrp-profile-section-personal"]');
      assert.ok(persistedPersonal.includes("0908887766"));
      assert.ok(persistedPersonal.includes("khoi.updated@hrpartner.vn"));
      assert.ok(persistedPersonal.includes("Quận 3, TP. Hồ Chí Minh"));
      const historyText = await adminPage.textContent('[data-testid="hrp-profile-section-history"]');
      assert.ok(
        historyText.includes("Cập nhật thông tin liên hệ qua E2E Phase 4"),
        "Updated audit reason must appear in hrp-profile-section-history",
      );

      overflowChecks.push(await adminPage.measureOverflow("admin-person-detail-saved-desktop"));
      screenshots.push(await adminPage.screenshot("05-admin-person-detail-saved-desktop.png"));

      // Simulate stale version / concurrent edit returning real 409 VERSION_CONFLICT
      await adminPage.click('[data-testid="hrp-profile-edit-btn"]');
      await adminPage.waitForSelector('[data-testid="hrp-profile-edit-form"]');

      // Concurrent backend edit bumps version from 2 -> 3 while browser holds baseline v2
      const { error: concurrentErr } = await pgRpc("hrp_profile_update_fields_admin", {
        p_auth_subject: ADMIN.auth,
        p_app_user_id: ADMIN.app,
        p_person_id: staffPersonId,
        p_expected_version: 2,
        p_phone: "0908887766",
        p_contact_email: "khoi.updated@hrpartner.vn",
        p_address: "Quận 3, TP. Hồ Chí Minh",
        p_job_title: "Quản lý Tuyển dụng (Đồng thời)",
        p_reason: "Cập nhật đồng thời từ phiên khác",
        p_idempotency_key: "e2e-concurrent-bump-v3",
      });
      assert.equal(concurrentErr, null, `Concurrent DB bump failed: ${JSON.stringify(concurrentErr)}`);

      await adminPage.fill('[data-testid="hrp-profile-input-job-title"]', "Giá trị xung đột v2");
      await adminPage.fill('[data-testid="hrp-profile-input-reason"]', "Thử lưu với phiên bản cũ");
      await adminPage.click('[data-testid="hrp-profile-save-btn"]');

      // Expect 409 conflict alert + reload button
      await adminPage.waitForSelector('[data-testid="hrp-profile-reload-btn"]');
      const conflictText = await adminPage.textContent('[data-testid="hrp-profile-edit-form"]');
      assert.ok(conflictText.includes("409") || conflictText.includes("Xung đột"), "Expected 409 conflict alert");
      screenshots.push(await adminPage.screenshot("06-admin-person-detail-conflict-409-desktop.png"));

      // Recover cleanly via hrp-profile-reload-btn
      await adminPage.click('[data-testid="hrp-profile-reload-btn"]');
      await adminPage.waitForText(
        "Quản lý Tuyển dụng (Đồng thời)",
        '[data-testid="hrp-profile-section-personal"]',
      );

      // Mobile check on admin person detail
      await adminPage.setViewport({ width: 390, height: 844, mobile: true });
      overflowChecks.push(await adminPage.measureOverflow("admin-person-detail-mobile"));
      screenshots.push(await adminPage.screenshot("07-admin-person-detail-mobile.png"));
      await adminPage.setViewport({ width: 1440, height: 900, mobile: false });

      // Directory isolation check: Partner & Worker MUST NOT appear in /admin/organization/persons
      await adminPage.goto(`${nextServer.baseUrl}/admin/organization/persons`);
      await adminPage.waitForText("Nguyễn Minh Khôi");
      const dirText = await adminPage.textContent("main");
      assert.ok(!dirText.includes(PARTNER.name), "External Vendor Partner must NOT appear in /admin/organization/persons");
      assert.ok(!dirText.includes(PARTNER_USERNAME), "External Vendor username must NOT appear in /admin/organization/persons");
      assert.ok(!dirText.includes(WORKER.name), "External Worker Portal user must NOT appear in /admin/organization/persons");
      assert.ok(!dirText.includes(WORKER_CCCD), "External Worker CCCD must NOT appear in /admin/organization/persons");
      overflowChecks.push(await adminPage.measureOverflow("admin-persons-directory-desktop"));
      screenshots.push(await adminPage.screenshot("08-admin-persons-directory-isolation-desktop.png"));

      caseResults.push({ id: "C3_ADMIN_EDIT_OCC_409_AND_DIRECTORY_ISOLATION", status: "PASS" });
    } finally {
      await adminPage.close();
    }

    // =========================================================================
    // CASE 4b: External Partner account -> /profile redirects to /partner/profile,
    //          GET /api/hrp-profiles/me returns 403
    // =========================================================================
    const partnerPage = await browser.newPage({ width: 1440, height: 900 });
    try {
      await partnerPage.goto(`${nextServer.baseUrl}/login`);
      await partnerPage.loginViaUi(PARTNER_USERNAME, {
        modeLabel: "Vendor/CTV",
        expectedUrlPart: "/partner",
      });
      await partnerPage.goto(`${nextServer.baseUrl}/profile`);
      await partnerPage.waitFor(() => location.pathname === "/partner/profile", undefined, {
        label: "Partner redirect from /profile to /partner/profile",
      });
      const partnerApi = await partnerPage.browserFetchJson("/api/hrp-profiles/me");
      assert.equal(partnerApi.status, 403, "Partner GET /api/hrp-profiles/me must return 403");
      assert.equal(partnerApi.json?.code, "EXTERNAL_ACCOUNT_FORBIDDEN");
      overflowChecks.push(await partnerPage.measureOverflow("partner-redirect-profile-desktop"));
      screenshots.push(await partnerPage.screenshot("09-partner-redirect-profile-desktop.png"));

      caseResults.push({ id: "C4B_PARTNER_ISOLATION_AND_REDIRECT", status: "PASS" });
    } finally {
      await partnerPage.close();
    }

    // =========================================================================
    // CASE 4c: External Worker Portal account -> /profile redirects to /worker/profile,
    //          GET /api/hrp-profiles/me returns 403
    // =========================================================================
    const workerPage = await browser.newPage({ width: 1440, height: 900 });
    try {
      await workerPage.goto(`${nextServer.workerBaseUrl}/login`);
      await workerPage.loginViaUi(WORKER_CCCD, { expectedUrlPart: "/worker" });

      // Verify BI-host /profile redirects Worker -> /worker/profile (307) & API returns 403
      const workerCookie = await workerPage.getCookieHeader([nextServer.workerBaseUrl]);
      assert.ok(workerCookie.length > 10, "Expected real Worker session cookies");

      const workerProfileRedirect = await fetch(`${nextServer.baseUrl}/profile`, {
        headers: { cookie: workerCookie },
        redirect: "manual",
      });
      assert.ok(
        workerProfileRedirect.status >= 300 && workerProfileRedirect.status < 400,
        `Expected 3xx redirect for Worker visiting /profile, got ${workerProfileRedirect.status}`,
      );
      assert.ok(
        String(workerProfileRedirect.headers.get("location") ?? "").endsWith("/worker/profile"),
        `Expected redirect to /worker/profile, got ${workerProfileRedirect.headers.get("location")}`,
      );

      const workerApiRes = await fetch(`${nextServer.baseUrl}/api/hrp-profiles/me`, {
        headers: { cookie: workerCookie },
      });
      assert.equal(workerApiRes.status, 403, "Worker GET /api/hrp-profiles/me must return 403");
      const workerApiJson = await workerApiRes.json();
      assert.equal(workerApiJson.code, "EXTERNAL_ACCOUNT_FORBIDDEN");

      // Render destination /worker/profile in real Chromium and verify 0 errors & 0 overflow
      await workerPage.goto(`${nextServer.workerBaseUrl}/worker/profile`);
      await workerPage.waitForText(WORKER.name);
      overflowChecks.push(await workerPage.measureOverflow("worker-redirect-profile-desktop"));
      screenshots.push(await workerPage.screenshot("10-worker-redirect-profile-desktop.png"));

      caseResults.push({ id: "C4C_WORKER_ISOLATION_AND_REDIRECT", status: "PASS" });
    } finally {
      await workerPage.close();
    }

    // =========================================================================
    // CASE 5: Zero pageerror, zero console.error, zero unexpected HTTP 5xx
    // =========================================================================
    assert.deepEqual(browser.telemetry.pageErrors, [], `Unexpected pageerrors: ${browser.telemetry.pageErrors.join("; ")}`);
    assert.deepEqual(browser.telemetry.consoleErrors, [], `Unexpected console.errors: ${browser.telemetry.consoleErrors.join("; ")}`);
    assert.deepEqual(browser.telemetry.http5xx, [], `Unexpected HTTP 5xx: ${browser.telemetry.http5xx.join("; ")}`);

    const summary = {
      suite: "hrp-staff-profile-phase4-e2e",
      executed_at_utc: new Date().toISOString(),
      status: "PASS",
      evidence_dir: EVIDENCE_DIR,
      cases: caseResults,
      overflow_checks: overflowChecks,
      screenshots,
      telemetry: {
        page_error_count: browser.telemetry.pageErrors.length,
        console_error_count: browser.telemetry.consoleErrors.length,
        http_5xx_count: browser.telemetry.http5xx.length,
      },
    };
    const summaryPath = path.join(EVIDENCE_DIR, "e2e-summary.json");
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (nextServer) nextServer.stop();
    if (supabaseShim) await supabaseShim.close().catch(() => {});
    if (pool) await pool.end().catch(() => {});
    if (pgStarted) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
