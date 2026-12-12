/**
 * Phase 6.2 Worker Identity — Real Browser E2E Acceptance Suite
 *
 * Boots:
 *   1. Ephemeral PostgreSQL 18 cluster (`LC_COLLATE='C'`, `LC_CTYPE='C'`, all 299 migrations)
 *   2. Local Supabase-compatible HTTP shim (`/auth/v1/*` + `/rest/v1/rpc/*`) over real `pg.Pool`
 *   3. Local mock HRP transfer webhook server + local self-signed HTTPS S3 mock (Attendance #75)
 *   4. Real compiled Next.js 16 production server (`next start`)
 *   5. Real headless Chromium/Edge via zero-dep Node 24 built-in WebSocket CDP
 *
 * Exercises AT-01..AT-14, S3-01..S3-09, extra Phase 6 cases, Desktop (1440x900) &
 * Mobile (390x844) layout overflow checks, and 0 pageerror / console.error / 5xx gates.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { Client, Pool } from "pg";
import sharp from "sharp";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..");
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const DEFAULT_EVIDENCE_DIR =
  "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\0f650108-ab10-4c4d-b7ce-8cc87d3f3302\\phase6_e2e_evidence";
const EVIDENCE_DIR = process.env.PHASE6_E2E_SCREENSHOT_DIR || DEFAULT_EVIDENCE_DIR;

const CRON_SECRET = "phase6-e2e-cron-secret-minimum-32-chars-ok";
const JWT_SECRET = "phase6-e2e-local-jwt-secret-only";
const PASSWORD = "Phase6E2e!Password";

const PRJ_A = "prj_wid_p6_a";
const PRJ_B = "prj_wid_p6_b";
const PRJ_C = "prj_wid_p6_c";
const PRJ_RPT_A = "prj_wid_p6_rpt_a";
const PRJ_RPT_B = "prj_wid_p6_rpt_b";

const TEAM_MAIN = "98600000-0000-4000-8000-000000000001";
const TEAM_RPT = "98600000-0000-4000-8000-000000000002";
const VENDOR_RPT = "V_WID6_RPT";

const SITE_A = { lat: 21.028511, lon: 105.804817 };
const SITE_B = { lat: 10.776889, lon: 106.700806 };
const SITE_C = { lat: 16.047079, lon: 108.20623 };

// Minimal valid 1x1 PNG (not a QR code) & minimal JPEG for Attendance #75 punch upload
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAADklEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==",
  "base64",
);
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

let seq = 1;
const nextUuid = () => `98610000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextKey = (prefix) => `wid_p6_${prefix}_${seq++}`;
const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function formatDdmm(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function encodeQrVersion5LMatrix(utf8Text) {
  const payloadBytes = Buffer.from(utf8Text, "utf8");
  assert.ok(payloadBytes.length <= 106, "Version 5-L supports up to 106 UTF-8 bytes");
  const dataWords = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const pushBits = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) {
      bitBuffer = (bitBuffer << 1) | ((value >>> i) & 1);
      bitCount += 1;
      if (bitCount === 8) {
        dataWords.push(bitBuffer & 0xff);
        bitBuffer = 0;
        bitCount = 0;
      }
    }
  };
  pushBits(0b0100, 4);
  pushBits(payloadBytes.length, 8);
  for (const b of payloadBytes) pushBits(b, 8);
  const remainingDataBits = 108 * 8 - (dataWords.length * 8 + bitCount);
  pushBits(0, Math.min(4, Math.max(0, remainingDataBits)));
  if (bitCount > 0) pushBits(0, 8 - bitCount);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataWords.length < 108) {
    dataWords.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }
  const gfExp = new Uint8Array(512);
  const gfLog = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    gfExp[i] = x;
    gfLog[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) gfExp[i] = gfExp[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);
  const ecCount = 26;
  let poly = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = gfExp[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  const ecWords = new Array(ecCount).fill(0);
  for (const byte of dataWords) {
    const factor = byte ^ ecWords[0];
    ecWords.shift();
    ecWords.push(0);
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) ecWords[j] ^= gfMul(poly[j + 1], factor);
    }
  }
  const allCodewords = [...dataWords, ...ecWords];
  const size = 37;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFunctionModule = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = Boolean(dark);
    isFunction[r][c] = true;
  };
  const placeFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const onBorder = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCore = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFunctionModule(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);
  for (let i = 8; i < size - 8; i += 1) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      setFunctionModule(30 + dy, 30 + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
    }
  }
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(8, i, false);
      setFunctionModule(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunctionModule(8, size - 1 - i, false);
    setFunctionModule(size - 1 - i, 8, false);
  }
  setFunctionModule(size - 8, 8, true);
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFunction[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byte = allCodewords[bitIdx >>> 3];
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        modules[r][c] = dark;
      }
    }
  }
  const formatBits = 0x77c4;
  const getFormatBit = (i) => ((formatBits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) setFunctionModule(8, i, getFormatBit(i));
  setFunctionModule(8, 7, getFormatBit(6));
  setFunctionModule(8, 8, getFormatBit(7));
  setFunctionModule(7, 8, getFormatBit(8));
  for (let i = 9; i < 15; i += 1) setFunctionModule(14 - i, 8, getFormatBit(i));
  for (let i = 0; i < 8; i += 1) setFunctionModule(8, size - 1 - i, getFormatBit(i));
  for (let i = 8; i < 15; i += 1) setFunctionModule(size - 15 + i, 8, getFormatBit(i));
  setFunctionModule(size - 8, 8, true);
  return modules;
}

async function renderQrPngBuffer(utf8Text, { moduleScale = 8, marginModules = 4 } = {}) {
  const matrix = encodeQrVersion5LMatrix(utf8Text);
  const matrixSize = matrix.length;
  const totalModules = matrixSize + marginModules * 2;
  const pixelSize = totalModules * moduleScale;
  const raw = Buffer.alloc(pixelSize * pixelSize * 3, 255);
  for (let r = 0; r < matrixSize; r += 1) {
    for (let c = 0; c < matrixSize; c += 1) {
      if (!matrix[r][c]) continue;
      const startY = (r + marginModules) * moduleScale;
      const startX = (c + marginModules) * moduleScale;
      for (let py = 0; py < moduleScale; py += 1) {
        for (let px = 0; px < moduleScale; px += 1) {
          const offset = ((startY + py) * pixelSize + (startX + px)) * 3;
          raw[offset] = 0;
          raw[offset + 1] = 0;
          raw[offset + 2] = 0;
        }
      }
    }
  }
  return sharp(raw, { raw: { width: pixelSize, height: pixelSize, channels: 3 } }).png().toBuffer();
}

function findBinary(name, extraDirs = []) {
  const ext = process.platform === "win32" ? ".exe" : "";
  const candidates = [
    ...extraDirs.map((dir) => path.join(dir, `${name}${ext}`)),
    name,
  ];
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
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error("No Chromium/Edge executable found on host");
}

function findOpenSsl() {
  const candidates = [
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\PostgreSQL\\18\\bin\\openssl.exe",
    "openssl",
  ];
  for (const c of candidates) {
    const res = spawnSync(c, ["version"], { encoding: "utf8", windowsHide: true });
    if (!res.error && res.status === 0) return c;
  }
  throw new Error("OpenSSL binary not found for ephemeral HTTPS S3 mock");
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

  function registerAccount({
    email,
    password = PASSWORD,
    authSubject,
    workerAccountId = null,
    appMetadata = {},
  }) {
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
      app_metadata: { provider: "email", providers: ["email"], ...appMetadata },
      user_metadata: {},
      created_at: nowIso,
      updated_at: nowIso,
    });
  }

  async function mintSession(account) {
    const sessionId = randomUUID();
    let workerAccountId = account.workerAccountId;
    if (!workerAccountId) {
      const { rows: [waRow] } = await pool.query(
        `select wa.worker_account_id::text
           from public.worker_accounts wa
           join public.direct_entry_app_users u on u.app_user_id = wa.app_user_id
          where u.auth_subject = $1::uuid`,
        [account.authSubject],
      );
      if (waRow) {
        workerAccountId = waRow.worker_account_id;
      }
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

      if (pathname === "/auth/v1/admin/users" && method === "POST") {
        const raw = await readStreamBody(req);
        const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        const email = String(body.email ?? "").trim().toLowerCase();
        if (!email) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "validation_failed", msg: "Email required" }));
          return;
        }
        if (accountsByEmail.has(email)) {
          res.writeHead(422, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "email_exists", msg: "User already registered" }));
          return;
        }
        const authSubject = randomUUID();
        await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
          authSubject,
          email,
        ]);
        registerAccount({
          email,
          password: String(body.password ?? PASSWORD),
          authSubject,
          appMetadata:
            body.app_metadata && typeof body.app_metadata === "object" ? body.app_metadata : {},
        });
        const createdUser = adminUsersById.get(authSubject);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(createdUser));
        return;
      }

      if (pathname === "/auth/v1/admin/users" && method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ users: [...adminUsersById.values()], aud: "authenticated" }));
        return;
      }

      if (pathname.startsWith("/auth/v1/admin/users/") && (method === "GET" || method === "PUT")) {
        const userId = decodeURIComponent(pathname.slice("/auth/v1/admin/users/".length));
        const existingUser = adminUsersById.get(userId);
        if (!existingUser) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "user_not_found", msg: "User not found" }));
          return;
        }
        if (method === "PUT") {
          const raw = await readStreamBody(req);
          const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
          if (typeof body.password === "string") {
            const acct = accountsByEmail.get(existingUser.email);
            if (acct) acct.password = body.password;
          }
          if (body.app_metadata && typeof body.app_metadata === "object") {
            existingUser.app_metadata = { ...existingUser.app_metadata, ...body.app_metadata };
          }
          existingUser.updated_at = new Date().toISOString();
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

async function startWebhookMock() {
  const deliveries = [];
  const server = http.createServer(async (req, res) => {
    const raw = await readStreamBody(req);
    const text = raw.toString("utf8");
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const id = `hrp-webhook-msg-${deliveries.length + 1}`;
    deliveries.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      rawText: text,
      body: json,
      messageId: id,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, message_id: id }));
  });
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port,
    url: `http://127.0.0.1:${port}/transfer`,
    deliveries,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function startHttpsS3Mock(tmpDir) {
  const openssl = findOpenSsl();
  const keyPath = path.join(tmpDir, "s3-mock.key");
  const certPath = path.join(tmpDir, "s3-mock.crt");
  runBin(openssl, [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath,
    "-days", "1", "-subj", "/CN=127.0.0.1",
  ]);
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  const objects = new Map();

  const server = https.createServer({ key, cert }, async (req, res) => {
    const url = new URL(req.url ?? "/", "https://127.0.0.1");
    const objKey = url.pathname;
    if (req.method === "PUT") {
      const body = await readStreamBody(req);
      objects.set(objKey, {
        bytes: body,
        contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
      });
      res.writeHead(200, { ETag: `"${sha256(body).slice(0, 32)}"` });
      res.end();
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const found = objects.get(objKey);
      if (!found) {
        res.writeHead(404, { "content-type": "application/xml" });
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      res.writeHead(200, {
        "content-type": found.contentType,
        "content-length": String(found.bytes.byteLength),
      });
      res.end(req.method === "HEAD" ? undefined : found.bytes);
      return;
    }
    if (req.method === "DELETE") {
      objects.delete(objKey);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });

  const port = await freePort();
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port,
    endpoint: `https://127.0.0.1:${port}`,
    objects,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function startNextServer({ supabaseUrl, webhookUrl, s3Endpoint }) {
  const buildIdPath = path.join(ROOT, ".next", "BUILD_ID");
  if (!existsSync(buildIdPath)) {
    throw new Error("Missing .next/BUILD_ID — run pnpm build before running Phase 6 E2E");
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
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "phase6-e2e-publishable-key",
      SUPABASE_SECRET_KEY: "phase6-e2e-secret-key",
      SUPABASE_SERVICE_ROLE_KEY: "phase6-e2e-secret-key",
      DIRECT_ENTRY_API_ENABLED: "true",
      DIRECT_ENTRY_UI_ENABLED: "true",
      WORKER_PORTAL_ENABLED: "true",
      WORKER_ATTENDANCE_ENABLED: "true",
      WORKER_PORTAL_ATTENDANCE_ENABLED: "true",
      PUBLIC_JOBS_PREVIEW_HOST: "localhost",
      CRON_SECRET,
      HRP_TRANSFER_NOTIFY_WEBHOOK_URL: webhookUrl,
      WORKER_ATTENDANCE_VPSTTT_ENDPOINT: s3Endpoint,
      WORKER_ATTENDANCE_VPSTTT_REGION: "ap-southeast-1",
      WORKER_ATTENDANCE_VPSTTT_ACCESS_KEY_ID: "e2etestaccesskey",
      WORKER_ATTENDANCE_VPSTTT_SECRET_ACCESS_KEY: "e2etestsecretaccesskey1234",
      WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-worker-attendance-preview",
      WORKER_ATTENDANCE_STORAGE_ENVIRONMENT: "preview",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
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
        return {
          port,
          baseUrl,
          workerBaseUrl,
          logs,
          stop: () => killProcessTree(child),
        };
      }
    } catch {
      // retry until ready
    }
    await sleep(250);
  }
  killProcessTree(child);
  throw new Error(`Timed out waiting for Next.js on ${baseUrl}: ${logs.join("")}`);
}

/* ============================================================================
 * Zero-dep Chrome CDP client (Node 24 built-in WebSocket)
 * ========================================================================== */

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
      for (const fn of this.eventListeners) {
        fn(msg);
      }
    });

    ws.addEventListener("close", () => {
      for (const [, p] of this.pending) {
        p.reject(new Error("CDP WebSocket closed"));
      }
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
    const onData = (buf) => {
      const text = buf.toString("utf8");
      stderrChunks.push(text);
      const m = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stderr?.on("data", onData);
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
    allowExpectedErrorDepth: 0,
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
    await send("DOM.enable");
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

    let fetchHandler = null;
    const networkRequests = [];
    const unsub = cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Page.javascriptDialogOpening" && msg.params?.type === "beforeunload") {
        void send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      } else if (msg.method === "Runtime.exceptionThrown") {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ??
          msg.params?.exceptionDetails?.text ??
          "Unhandled page exception";
        if (telemetry.allowExpectedErrorDepth === 0) {
          telemetry.pageErrors.push(desc);
        }
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const argsText = (msg.params.args ?? [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(" ");
        if (telemetry.allowExpectedErrorDepth === 0) {
          telemetry.consoleErrors.push(argsText);
        }
      } else if (msg.method === "Network.requestWillBeSent") {
        const req = msg.params?.request;
        if (req?.url) {
          networkRequests.push({
            method: req.method ?? "GET",
            url: req.url,
            postData: typeof req.postData === "string" ? req.postData : null,
          });
        }
      } else if (msg.method === "Network.responseReceived") {
        const status = msg.params?.response?.status ?? 0;
        const url = msg.params?.response?.url ?? "";
        if (status >= 500 && telemetry.allowExpectedErrorDepth === 0) {
          telemetry.http5xx.push(`${status} ${url}`);
        }
      } else if (msg.method === "Fetch.requestPaused" && fetchHandler) {
        Promise.resolve(fetchHandler(msg.params)).catch(async () => {
          await send("Fetch.continueRequest", { requestId: msg.params.requestId }).catch(() => {});
        });
      }
    });

    async function evaluate(fnSource, arg = undefined) {
      const expr =
        arg === undefined
          ? `(${fnSource})()`
          : `(${fnSource})(${JSON.stringify(arg)})`;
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
        textPreview: (document.body?.innerText ?? "").slice(0, 700),
      }));
      throw new Error(
        `Timed out waiting for ${label} (${timeoutMs}ms). lastVal=${JSON.stringify(lastVal)} url=${snapshot.url}\nBody preview:\n${snapshot.textPreview}`,
      );
    }

    const page = {
      sessionId,
      send,
      evaluate,
      waitFor,
      async goto(url) {
        await send("Page.navigate", { url });
        await waitFor(() => document.readyState === "complete", undefined, {
          timeoutMs: 20_000,
          label: `page load ${url}`,
        });
        await sleep(150);
      },
      async reload() {
        await send("Page.reload", { ignoreCache: false });
        await waitFor(() => document.readyState === "complete", undefined, {
          timeoutMs: 20_000,
          label: "page reload",
        });
        await sleep(200);
      },
      async goBack() {
        await evaluate(() => window.history.back());
        await sleep(350);
      },
      async goForward() {
        await evaluate(() => window.history.forward());
        await sleep(350);
      },
      async url() {
        return evaluate(() => location.href);
      },
      clearNetworkRequests() {
        networkRequests.length = 0;
      },
      getNetworkRequests() {
        return networkRequests.slice();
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
          let r = el.getBoundingClientRect();
          if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
            el.scrollIntoView({ block: "center", inline: "nearest" });
            r = el.getBoundingClientRect();
          }
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, selector);
        assert.ok(pt, `Failed to locate ${selector} for mouseClick`);
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      },
      async dblClick(selector) {
        await page.waitForSelector(selector);
        const pt = await evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "nearest" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, selector);
        assert.ok(pt, `Failed to locate ${selector} for dblClick`);
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 2 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 2 });
      },
      async pressKey(key, code, vk) {
        await send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
      },
      async clickButtonByText(text, containerSelector = "body") {
        const clicked = await evaluate(
          ({ sel, txt }) => {
            const root = document.querySelector(sel);
            if (!root) return false;
            const buttons = [...root.querySelectorAll("button, a")];
            const btn = buttons.find((b) => (b.textContent ?? "").trim() === txt || (b.textContent ?? "").includes(txt));
            if (!btn) return false;
            btn.scrollIntoView({ block: "center", inline: "nearest" });
            btn.click();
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
                : el.tagName === "SELECT"
                  ? HTMLSelectElement.prototype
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
      async fillDdmm(ariaLabel, isoDate) {
        const sel = `input[aria-label="${ariaLabel}"]`;
        await page.waitForSelector(sel);
        const ddmm = formatDdmm(isoDate);
        const ok = await evaluate(
          ({ sel: s, val }) => {
            const el = document.querySelector(s);
            if (!el) return false;
            el.scrollIntoView({ block: "center", inline: "nearest" });
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            setter?.call(el, val);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.blur();
            return true;
          },
          { sel, val: ddmm },
        );
        assert.equal(ok, true, `Failed to fill DdmmDateInput "${ariaLabel}"`);
      },
      async selectOption(selector, value) {
        await page.waitForSelector(selector);
        const isCombobox = await evaluate(
          ({ sel }) => document.querySelector(sel)?.getAttribute("role") === "combobox",
          { sel: selector },
        );
        if (isCombobox) {
          if (value === "") {
            const cleared = await evaluate(
              ({ sel }) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const testId = el.getAttribute("data-testid");
                const clearBtn = testId
                  ? document.querySelector(`[data-testid="${testId}-clear"]`)
                  : null;
                if (clearBtn) {
                  clearBtn.click();
                  return true;
                }
                return (el.getAttribute("data-selected-value") ?? "") === "";
              },
              { sel: selector },
            );
            assert.equal(cleared, true, `Failed to clear combobox ${selector}`);
            await waitFor(
              ({ sel }) => (document.querySelector(sel)?.getAttribute("data-selected-value") ?? "") === "",
              { sel: selector },
              { label: `combobox "${selector}" cleared` },
            );
            return;
          }
          await page.mouseClick(selector);
          const listId = await evaluate(
            ({ sel }) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              el.focus();
              return el.getAttribute("aria-controls") || (el.id ? `${el.id}-listbox` : null);
            },
            { sel: selector },
          );
          assert.ok(listId, `Combobox ${selector} missing aria-controls/listbox id`);
          await waitFor(
            ({ lid, val }) => {
              const list = document.getElementById(lid);
              if (!list) return false;
              return [...list.querySelectorAll('[role="option"]')].some(
                (opt) => opt.getAttribute("data-option-value") === val,
              );
            },
            { lid: listId, val: value },
            { label: `combobox option "${value}" in ${selector}` },
          );
          const clicked = await evaluate(
            ({ lid, val }) => {
              const list = document.getElementById(lid);
              const opt = list
                ? [...list.querySelectorAll('[role="option"]')].find(
                    (o) => o.getAttribute("data-option-value") === val,
                  )
                : null;
              if (!opt) return false;
              opt.scrollIntoView({ block: "nearest", inline: "nearest" });
              opt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
              opt.click();
              return true;
            },
            { lid: listId, val: value },
          );
          assert.equal(clicked, true, `Failed to click option "${value}" in combobox ${selector}`);
          await waitFor(
            ({ sel, val }) =>
              document.querySelector(sel)?.getAttribute("data-selected-value") === val,
            { sel: selector, val: value },
            { label: `combobox "${selector}" committed "${value}"` },
          );
          return;
        }
        const ok = await evaluate(
          ({ sel, val }) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
            setter?.call(el, val);
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return el.value === val;
          },
          { sel: selector, val: value },
        );
        assert.equal(ok, true, `Failed to select "${value}" in ${selector}`);
      },
      async setFileInputFiles(selector, files) {
        await page.waitForSelector(selector);
        const { root } = await send("DOM.getDocument", { depth: -1 });
        const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
        assert.ok(nodeId, `DOM.querySelector failed for ${selector}`);
        await send("DOM.setFileInputFiles", { nodeId, files });
      },
      async pressEscape() {
        await send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        });
      },
      async pressEnter() {
        await send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
        await send("Input.dispatchKeyEvent", {
          type: "char",
          text: "\r",
          unmodifiedText: "\r",
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      },
      async setInterceptor(patterns, handler) {
        fetchHandler = handler;
        if (patterns && handler) {
          await send("Fetch.enable", { patterns });
        } else {
          await send("Fetch.disable").catch(() => {});
        }
      },
      async screenshot(filename) {
        const target = path.join(EVIDENCE_DIR, filename);
        const { data } = await send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
        });
        await writeFile(target, Buffer.from(data, "base64"));
        return target;
      },
      async measureOverflow(surfaceName) {
        await sleep(150);
        const metrics = await evaluate(() => ({
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        }));
        assert.ok(
          metrics.scrollWidth <= metrics.innerWidth,
          `Horizontal overflow on ${surfaceName} (${metrics.innerWidth}x${metrics.innerHeight}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
        return { surface: surfaceName, ...metrics };
      },
      async loginViaUi(email, password = PASSWORD, expectedUrlPart = null) {
        await page.waitForSelector("#login-email");
        await page.fill("#login-email", email);
        await page.fill("#login-password", password);
        await page.click('button[type="submit"]');
        await waitFor(
          (part) => !location.pathname.startsWith("/login") && (!part || location.href.includes(part)),
          expectedUrlPart,
          { timeoutMs: 15_000, label: `login redirect for ${email}` },
        );
        await sleep(250);
      },
      async browserFetchJson(urlPath, { method = "GET", body = undefined, headers = {} } = {}) {
        return evaluate(
          async ({ p, m, b, h }) => {
            const init = {
              method: m,
              credentials: "same-origin",
              headers: {
                ...(b !== undefined ? { "content-type": "application/json" } : {}),
                ...h,
              },
              ...(b !== undefined ? { body: JSON.stringify(b) } : {}),
            };
            const res = await fetch(p, init);
            const text = await res.text();
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
            return { status: res.status, json, text };
          },
          { p: urlPath, m: method, b: body, h: headers },
        );
      },
      async browserFetchBinaryBase64(urlPath, { method = "POST", body = undefined } = {}) {
        return evaluate(
          async ({ p, m, b }) => {
            const res = await fetch(p, {
              method: m,
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: b !== undefined ? JSON.stringify(b) : undefined,
            });
            const buf = new Uint8Array(await res.arrayBuffer());
            let bin = "";
            for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
            return {
              status: res.status,
              contentType: res.headers.get("content-type"),
              base64: btoa(bin),
            };
          },
          { p: urlPath, m: method, b: body },
        );
      },
      async close() {
        fetchHandler = null;
        unsub();
        await send("Fetch.disable").catch(() => {});
        await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      },
    };
    return page;
  }

  return {
    newPage,
    telemetry,
    async withExpectedErrors(fn) {
      telemetry.allowExpectedErrorDepth += 1;
      try {
        return await fn();
      } finally {
        telemetry.allowExpectedErrorDepth -= 1;
      }
    },
    async close() {
      for (const id of contexts) {
        await cdp.send("Target.disposeBrowserContext", { browserContextId: id }).catch(() => {});
      }
      cdp.close();
      killProcessTree(child);
    },
  };
}

function assertAndroidOverviewInvariants(ov, label) {
  assert.ok(
    ov.meta.dedupe_key === undefined || ov.meta.dedupe_key === "entry_id",
    `${label}: meta.dedupe_key must be omitted or 'entry_id'`,
  );
  assert.equal(
    ov.kpi.working_count + ov.kpi.waiting_count + ov.kpi.left_count + ov.kpi.unknown_count,
    ov.kpi.eligible_episode_total,
    `${label}: working + waiting + left + unknown == eligible_episode_total`,
  );
  assert.equal(
    ov.hiring_pace.total_hired,
    ov.kpi.hired_in_period_count,
    `${label}: hiring_pace.total_hired == kpi.hired_in_period_count`,
  );
  const dailySum = ov.hiring_pace.daily_series.reduce((sum, d) => sum + d.count, 0);
  assert.equal(dailySum, ov.kpi.hired_in_period_count, `${label}: daily_series sum == hired_in_period_count`);
  for (const ch of ov.breakdowns.by_channel) {
    assert.ok(["hrp_direct", "hrp_ctv", "vendor"].includes(ch.key), `${label}: invalid channel ${ch.key}`);
  }
  if (ov.period_balance.applicable) {
    const pb = ov.period_balance;
    assert.equal(pb.opening_eligible_total + pb.new_episode_total, pb.closing_eligible_total, `${label}: closing eq`);
    assert.equal(pb.transition_inflow_total, pb.transition_outflow_total, `${label}: transition eq`);
    for (const st of ["on", "unconfirmed", "off", "unknown"]) {
      const row = pb.by_status[st];
      assert.equal(
        row.opening_count + row.new_episode_inflow_count + row.transition_inflow_count - row.outflow_count,
        row.closing_count,
        `${label}: period_balance.${st} row equation`,
      );
    }
  }
}

/* ============================================================================
 * Main E2E Orchestrator
 * ========================================================================== */

async function main() {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p6-e2e-"));

  const initdb = findPgBinary("initdb");
  const pgCtl = findPgBinary("pg_ctl");
  assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb & pg_ctl binaries are required");

  let pgStarted = false;
  let pgData = "";
  let pool = null;
  let supabaseShim = null;
  let webhookMock = null;
  let s3Mock = null;
  let nextServer = null;
  let browser = null;

  const caseResults = [];
  const screenshots = [];
  const desktopLayouts = [];
  const mobileLayouts = [];

  async function recordCase(id, title, fn, { pageForFailureSnap = null } = {}) {
    const t0 = Date.now();
    const errStart = browser ? browser.telemetry.pageErrors.length : 0;
    const conStart = browser ? browser.telemetry.consoleErrors.length : 0;
    try {
      const detail = (await fn()) ?? "PASS";
      const ms = Date.now() - t0;
      caseResults.push({ id, title, status: "PASS", ms, detail });
      console.log(`[PASS] ${id} (${ms}ms) — ${title}: ${detail}`);
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      const newPageErrs = browser ? browser.telemetry.pageErrors.slice(errStart) : [];
      const newConErrs = browser ? browser.telemetry.consoleErrors.slice(conStart) : [];
      let failShot = null;
      if (pageForFailureSnap) {
        const fname = `FAIL-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.png`;
        failShot = await pageForFailureSnap.screenshot(fname).catch(() => null);
      }
      caseResults.push({ id, title, status: "FAIL", ms, detail: msg, pageErrors: newPageErrs, consoleErrors: newConErrs, failShot });
      console.error(`[FAIL] ${id} (${ms}ms) — ${title}: ${msg}`);
      if (newPageErrs.length) console.error(`  pageErrors:`, newPageErrs);
      if (newConErrs.length) console.error(`  consoleErrors:`, newConErrs);
      if (failShot) console.error(`  failScreenshot: ${failShot}`);
      if (process.env.PHASE6_E2E_CONTINUE_ON_ERROR !== "1") {
        throw err;
      }
    }
  }

  async function snap(page, filename) {
    const saved = await page.screenshot(filename);
    screenshots.push(filename);
    return saved;
  }

  const cleanup = async () => {
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
    if (nextServer) {
      nextServer.stop();
      nextServer = null;
    }
    if (supabaseShim) {
      await supabaseShim.close().catch(() => {});
      supabaseShim = null;
    }
    if (webhookMock) {
      await webhookMock.close().catch(() => {});
      webhookMock = null;
    }
    if (s3Mock) {
      await s3Mock.close().catch(() => {});
      s3Mock = null;
    }
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
    if (pgStarted && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
      pgStarted = false;
    }
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };

  process.on("SIGINT", async () => {
    await cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(143);
  });

  try {
    // 1. Boot ephemeral PG18 cluster (LC_COLLATE='C', all 295 migrations)
    pgData = path.join(tmpDir, "pgdata");
    const pgLog = path.join(tmpDir, "postgres.log");
    const pgPort = await freePort();
    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"]);
    runBin(pgCtl, [
      "-D", pgData, "-l", pgLog, "-w",
      "-o", `-F -h 127.0.0.1 -p ${pgPort} -c deadlock_timeout=100ms -c log_min_messages=warning`,
      "start",
    ]);
    pgStarted = true;

    pool = new Pool({
      host: "127.0.0.1",
      port: pgPort,
      user: "postgres",
      database: "postgres",
      max: 15,
      connectionTimeoutMillis: 5000,
    });
    await pool.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18widp6e2e", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length, "All migrations must apply");
    assert.equal(applyRes.appliedCount, allMigs.length);
    const { rows: [locale] } = await pool.query(
      "select datcollate, datctype from pg_catalog.pg_database where datname = current_database()",
    );
    assert.equal(locale.datcollate, "C");
    assert.equal(locale.datctype, "C");
    console.log(`[INFRA] PG18 ready on :${pgPort} (${applyRes.appliedCount} migrations, LC_COLLATE=C)`);

    const pgRpc = createPgSupabaseRpc(pool);
    async function mustRpc(name, args) {
      const { data, error } = await pgRpc(name, args);
      assert.equal(error, null, `RPC ${name} failed: ${JSON.stringify(error)}`);
      return data;
    }

    // 2. Start local Supabase shim, Mock Webhook, Mock HTTPS S3, and Real Next.js server
    supabaseShim = await startSupabaseShim(pool, pgRpc);
    webhookMock = await startWebhookMock();
    s3Mock = await startHttpsS3Mock(tmpDir);
    nextServer = await startNextServer({
      supabaseUrl: supabaseShim.url,
      webhookUrl: webhookMock.url,
      s3Endpoint: s3Mock.endpoint,
    });
    console.log(
      `[INFRA] Next.js ready on ${nextServer.baseUrl} | Supabase shim :${supabaseShim.port} | Webhook :${webhookMock.port} | S3 :${s3Mock.port}`,
    );

    // 3. Seed realistic actors, projects, recruiters, vendor, historical episodes & edge scenarios
    const { rows: [dates] } = await pool.query(
      `with d as (select public.direct_entry_authorization_date() as today_vn)
       select d.today_vn::text as today_vn,
              (d.today_vn - 1)::text as yesterday_vn,
              (d.today_vn - 2)::text as two_days_ago_vn,
              (d.today_vn + 3)::text as future_3d_vn,
              date_trunc('month', d.today_vn)::date::text as cur_month_start,
              ((date_trunc('month', d.today_vn) + interval '1 month' - interval '1 day')::date)::text as cur_month_end,
              (date_trunc('month', d.today_vn) - interval '1 month')::date::text as prev_month_start,
              (date_trunc('month', d.today_vn)::date - 1)::text as prev_month_end,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 4)::text as prev_month_a_start,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 9)::text as prev_month_hist_date,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 24)::text as prev_month_transfer_date
         from d`,
    );
    const TODAY_VN = dates.today_vn;
    const YESTERDAY_VN = dates.yesterday_vn;
    const TWO_DAYS_AGO_VN = dates.two_days_ago_vn;
    const FUTURE_3D_VN = dates.future_3d_vn;
    const CUR_MONTH_START = dates.cur_month_start;
    const CUR_MONTH_END = dates.cur_month_end;
    const PREV_MONTH_START = dates.prev_month_start;
    const PREV_MONTH_END = dates.prev_month_end;
    const PREV_MONTH_A_START = dates.prev_month_a_start;
    const PREV_MONTH_HIST_DATE = dates.prev_month_hist_date;
    const PREV_MONTH_TRANSFER_DATE = dates.prev_month_transfer_date;

    const { rows: depts } = await pool.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await pool.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    await pool.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án P6 A (Hà Nội)', true, 1),
              ($2, 'Dự Án P6 B (TP.HCM)', true, 1),
              ($3, 'Dự Án P6 C (Đà Nẵng)', true, 1),
              ($4, 'Dự Án Báo Cáo P6 A', true, 1),
              ($5, 'Dự Án Báo Cáo P6 B', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C, PRJ_RPT_A, PRJ_RPT_B],
    );
    await pool.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'TEAM_WID6_MAIN', 'Team WID6 Main', true),
              ($2::uuid, 'TEAM_WID6_RPT', 'Team WID6 Reporting', true)`,
      [TEAM_MAIN, TEAM_RPT],
    );

    async function seedPerson({ slug, displayName, deptId }) {
      const auth = nextUuid();
      const app = nextUuid();
      const personId = nextUuid();
      const email = `${slug}@hrpartner.local`;
      await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
      await pool.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [app, auth, displayName],
      );
      if (deptId) {
        await pool.query(
          `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
           values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
          [personId, `EMP-WID6-${slug.toUpperCase()}-${seq}`, displayName],
        );
        await pool.query(
          `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
          [app, personId],
        );
        await pool.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
          [personId, deptId],
        );
      }
      supabaseShim.registerAccount({ email, authSubject: auth });
      return { auth, app, email, name: displayName };
    }

    async function seedGroup(code, name, deptId, capabilities, teamId = null) {
      const groupId = nextUuid();
      await pool.query(
        `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
         values ($1::uuid, $2, $3, 'Phase 6 E2E group', $4::uuid, $5::uuid, false, true, 1)`,
        [groupId, code, name, deptId, teamId],
      );
      for (const cap of capabilities) {
        await pool.query(
          `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
           values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
          [groupId, cap],
        );
      }
      return groupId;
    }

    async function addGroupMember(groupId, appUserId) {
      await pool.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed member')`,
        [groupId, appUserId],
      );
    }

    async function seedRecruiterAndPm({ name, appUserId, teamId = TEAM_MAIN, projectIds = [] }) {
      const recId = nextUuid();
      const personnelCode = `HRP-P6-${String(seq++).padStart(3, "0")}`;
      await pool.query(
        "insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version) values ($1::uuid, $2, $3, true, 1)",
        [recId, name, personnelCode],
      );
      await pool.query(
        "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2024-01-01', true)",
        [recId],
      );
      await pool.query(
        "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2024-01-01', true)",
        [recId, teamId],
      );
      if (appUserId) {
        await pool.query(
          `insert into public.direct_entry_app_user_recruiter_links
             (app_user_id, recruiter_id, verified, is_current, valid_from, suspended_by_account_disable)
           values ($1::uuid, $2::uuid, true, true, '2024-01-01', false)`,
          [appUserId, recId],
        );
        for (const prjId of projectIds) {
          await pool.query(
            `insert into public.direct_entry_project_manager_assignments
               (project_id, manager_recruiter_id, is_current, valid_from)
             values ($1, $2::uuid, true, '2024-01-01')`,
            [prjId, recId],
          );
        }
      }
      return recId;
    }

    const OPS_ADMIN = await seedPerson({ slug: "ops_admin", displayName: "Ops Admin P6", deptId: deptByKey.MANAGEMENT_BOD });
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OPS_ADMIN.app],
    );
    const OPS_ADMIN_2 = await seedPerson({ slug: "ops_admin_2", displayName: "Ops Admin 2 P6", deptId: deptByKey.MANAGEMENT_BOD });
    await addGroupMember(grpByCode.SYSTEM_ADMIN, OPS_ADMIN_2.app);

    for (const [prjId, label, site] of [
      [PRJ_A, "Site A Hanoi", SITE_A],
      [PRJ_B, "Site B HCMC", SITE_B],
      [PRJ_C, "Site C Danang", SITE_C],
    ]) {
      await mustRpc("direct_entry_update_project_location", {
        p_auth_subject: OPS_ADMIN.auth,
        p_app_user_id: OPS_ADMIN.app,
        p_project_id: prjId,
        p_expected_version: 1,
        p_address: label,
        p_latitude: site.lat,
        p_longitude: site.lon,
        p_radius_meters: 200,
        p_clear: false,
        p_reason: `Coords ${label}`,
        p_idempotency_key: nextUuid(),
      });
    }

    const grpOps = await seedGroup("GRP_WID6_OPS", "Phase 6 Ops", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);
    const grpViewer = await seedGroup(
      "GRP_WID6_VIEWER",
      "Phase 6 ReadOnly Viewer",
      deptByKey.RECRUITMENT,
      ["change_review"],
      TEAM_MAIN,
    );

    const PM_A = await seedPerson({ slug: "pm_a", displayName: "PM Dự Án A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A.app);
    const REC_PM_A = await seedRecruiterAndPm({ name: "Recruiter PM A", appUserId: PM_A.app, projectIds: [PRJ_A] });

    const PM_A_NEW = await seedPerson({ slug: "pm_a_new", displayName: "PM Dự Án A Mới", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A_NEW.app);
    const REC_PM_A_NEW = await seedRecruiterAndPm({ name: "Recruiter PM A New", appUserId: PM_A_NEW.app, projectIds: [] });

    const PM_B = await seedPerson({ slug: "pm_b", displayName: "PM Dự Án B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_B.app);
    const REC_PM_B = await seedRecruiterAndPm({ name: "Recruiter PM B", appUserId: PM_B.app, projectIds: [PRJ_B] });

    const RECRUITER_B = await seedPerson({ slug: "recruiter_b", displayName: "Recruiter B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, RECRUITER_B.app);
    const REC_B = await seedRecruiterAndPm({ name: "Recruiter Tuyển B", appUserId: RECRUITER_B.app, projectIds: [] });

    const PM_C = await seedPerson({ slug: "pm_c", displayName: "PM Dự Án C", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_C.app);
    const REC_PM_C = await seedRecruiterAndPm({ name: "Recruiter PM C", appUserId: PM_C.app, projectIds: [PRJ_C] });

    const READONLY_VIEWER = await seedPerson({ slug: "readonly_viewer", displayName: "ReadOnly Viewer", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpViewer, READONLY_VIEWER.app);

    const grpTeamReview = await seedGroup(
      "GRP_WID6_TEAM_REVIEW",
      "Phase 6 Team Review",
      deptByKey.RECRUITMENT,
      ["change_review"],
      TEAM_MAIN,
    );
    const grpAllFormManage = await seedGroup(
      "GRP_WID6_ALL_FORM",
      "Phase 6 All Form Manage",
      deptByKey.RECRUITMENT,
      ["report_form_manage"],
      null,
    );
    const REVOKED_REVIEWER = await seedPerson({
      slug: "revoked_reviewer",
      displayName: "Revoked Reviewer P6",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(grpOps, REVOKED_REVIEWER.app);
    await addGroupMember(grpByCode.SYSTEM_ADMIN, REVOKED_REVIEWER.app);
    await addGroupMember(grpTeamReview, REVOKED_REVIEWER.app);
    await addGroupMember(grpAllFormManage, REVOKED_REVIEWER.app);

    const REC_RPT_A = await seedRecruiterAndPm({ name: "Recruiter RPT A", appUserId: null, teamId: TEAM_MAIN });
    await mustRpc("direct_entry_create_vendor", {
      p_auth_subject: OPS_ADMIN.auth,
      p_app_user_id: OPS_ADMIN.app,
      p_expected_version: 0,
      p_vendor_id: VENDOR_RPT,
      p_display_name: "Vendor P6 RPT",
      p_valid_from: "2025-01-01",
      p_reason: "Seed P6 vendor",
      p_idempotency_key: nextKey("cv_rpt"),
    });
    const { rows: [vndRec] } = await pool.query(
      "select recruiter_id::text from public.recruiter_provider_memberships where vendor_id = $1 and is_current = true",
      [VENDOR_RPT],
    );
    const REC_RPT_VND = vndRec.recruiter_id;

    // Seed active CTV collaborators for Req 3 (legacy grid & quick edit) & Req 4 (two-step intake)
    const CTV_01_ID = "CTV_E2E_01";
    const CTV_01_NAME = "Trần Thị CTV E2E";
    await mustRpc("direct_entry_create_collaborator", {
      p_auth_subject: OPS_ADMIN.auth,
      p_app_user_id: OPS_ADMIN.app,
      p_expected_version: 0,
      p_collaborator_id: CTV_01_ID,
      p_display_name: CTV_01_NAME,
      p_reason: "Seed P6 CTV 01",
      p_idempotency_key: nextKey("ctv_01"),
    });
    await mustRpc("direct_entry_create_collaborator", {
      p_auth_subject: OPS_ADMIN.auth,
      p_app_user_id: OPS_ADMIN.app,
      p_expected_version: 0,
      p_collaborator_id: "CTV_E2E_02",
      p_display_name: "Lê Văn CTV E2E 02",
      p_reason: "Seed P6 CTV 02",
      p_idempotency_key: nextKey("ctv_02"),
    });

    // Helper: create canonical profile & episode via real PG18 RPCs for clean seed baseline
    async function seedWorkerProfile({
      actor = OPS_ADMIN,
      cccd,
      displayName,
      phone = "0904111222",
      dateOfBirth = "1995-05-15",
      nationalIdIssuedAt = null,
      nationalIdIssuedPlace = null,
    }) {
      const payload = {
        national_id: cccd,
        display_name: displayName,
        date_of_birth: dateOfBirth,
        gender: "MALE",
        phone,
        address: "Hà Nội",
      };
      if (nationalIdIssuedAt) payload.national_id_issued_at = nationalIdIssuedAt;
      if (nationalIdIssuedPlace) payload.national_id_issued_place = nationalIdIssuedPlace;
      const res = await mustRpc("worker_identity_create_profile", {
        p_auth_subject: actor.auth,
        p_app_user_id: actor.app,
        p_payload: payload,
        p_idempotency_key: nextKey("seed_wp"),
      });
      return {
        cccd,
        workerId: res.profile.worker_id,
        workerCode: res.profile.worker_code,
        version: res.profile.version,
      };
    }

    async function seedAttachProject({
      actor = OPS_ADMIN,
      workerId,
      projectId,
      firstWorkDate = YESTERDAY_VN,
      recruiterId = REC_PM_A,
      submissionState = "SUBMITTED",
      employmentStatus = "ON",
    }) {
      return mustRpc("worker_identity_attach_project", {
        p_auth_subject: actor.auth,
        p_app_user_id: actor.app,
        p_worker_id: workerId,
        p_payload: {
          project_id: projectId,
          first_work_date: firstWorkDate,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          submission_state: submissionState,
          employment_status: employmentStatus,
        },
        p_idempotency_key: nextKey("seed_att"),
      });
    }

    async function readEntryState(entryId) {
      const { rows: [row] } = await pool.query(
        `select e.entry_id::text, e.version, e.worker_id::text, e.project_id, e.employee_code,
                e.intake_confirmation_status, e.intake_confirmed_at,
                e.transfer_source_entry_id::text, e.voided_at,
                (select ev.status from public.direct_entry_employment_status_events ev
                  where ev.entry_id = e.entry_id
                    and not exists (select 1 from public.direct_entry_employment_status_events sup where sup.supersedes_event_id = ev.event_id)
                  order by ev.effective_date desc, ev.version desc limit 1) as latest_status
           from public.direct_entries e
          where e.entry_id = $1::uuid`,
        [entryId],
      );
      return row;
    }

    // Seed core fixture profiles:
    // (1) AT-01/AT-02/AT-08/AT-10 leading-zero CCCD 001234567890
    const LEAD_ZERO_CCCD = "001234567890";
    const wLead = await seedWorkerProfile({
      actor: PM_A,
      cccd: LEAD_ZERO_CCCD,
      displayName: "Nguyễn Văn Minh LeadingZero",
      phone: "0904000890",
    });
    const epLead = await seedAttachProject({
      actor: PM_A,
      workerId: wLead.workerId,
      projectId: PRJ_A,
      firstWorkDate: TWO_DAYS_AGO_VN,
      recruiterId: REC_PM_A,
    });

    // (2) AT-03 worker whose CCCD will be corrected via Privileged Edit (keeps same NLD-)
    const AT03_OLD_CCCD = "001222333444";
    const AT03_NEW_CCCD = "001999888777";
    const wAt03 = await seedWorkerProfile({
      actor: OPS_ADMIN,
      cccd: AT03_OLD_CCCD,
      displayName: "Trần Thị Sửa CCCD AT03",
      phone: "0904222444",
    });
    const epAt03 = await seedAttachProject({
      actor: OPS_ADMIN,
      workerId: wAt03.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });

    // (3) AT-05 unmapped legacy entry (worker_id IS NULL) -> NEEDS_RECONCILIATION
    const RECON_CCCD = "005095000005";
    {
      const tx = await pool.connect();
      try {
        await tx.query("begin");
        const candId = nextUuid();
        const subId = nextUuid();
        const entryId = nextUuid();
        await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await tx.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
          [subId, OPS_ADMIN.app],
        );
        await tx.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
             employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
           ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, 'hrp-2025-000605', $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
          [
            entryId, subId, candId, OPS_ADMIN.app, PRJ_A, YESTERDAY_VN,
            JSON.stringify({
              display_name: "Lê Chưa Đối Chiếu AT05",
              national_id: { state: "provided", value: RECON_CCCD },
              date_of_birth: { state: "unknown" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            }),
            REC_PM_A, TEAM_MAIN,
          ],
        );
        await tx.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
          [subId],
        );
        const { rows: [rr] } = await tx.query(
          "insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text) values ($1::uuid, 'Seed AT05') returning reason_id::text",
          [OPS_ADMIN.app],
        );
        await tx.query(
          `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
           values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
          [entryId, YESTERDAY_VN, OPS_ADMIN.app, rr.reason_id],
        );
        await tx.query("commit");
      } catch (e) {
        await tx.query("rollback").catch(() => {});
        throw e;
      } finally {
        tx.release();
      }
    }

    // (4) Worker_Account linked worker (serves BOTH AT-03 cccd_locked AND Attendance #75!)
    const WORKER_ACC_CCCD = "001777888999";
    const wLockedAtt = await seedWorkerProfile({
      actor: OPS_ADMIN,
      cccd: WORKER_ACC_CCCD,
      displayName: "Đặng Tài Khoản Khóa CCCD",
      phone: "0904777999",
    });
    const epLockedA = await seedAttachProject({
      actor: OPS_ADMIN,
      workerId: wLockedAtt.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const waBeg = await mustRpc("worker_account_provision_begin", {
      p_auth_subject: OPS_ADMIN.auth,
      p_actor_app_user_id: OPS_ADMIN.app,
      p_entry_id: epLockedA.entry_id,
      p_expected_entry_version: 1,
      p_reason: "Provision P6 worker account",
      p_idempotency_key: nextKey("wa_beg"),
    });
    const workerAuth = nextUuid();
    const workerLoginEmail = `${waBeg.internal_login_code}@hrpartner.vn`;
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [workerAuth, workerLoginEmail]);
    const waFin = await mustRpc("worker_account_provision_finalize", {
      p_auth_subject: OPS_ADMIN.auth,
      p_actor_app_user_id: OPS_ADMIN.app,
      p_entry_id: epLockedA.entry_id,
      p_intent_id: waBeg.intent_id,
      p_intent_token: waBeg.intent_token,
      p_created_auth_subject: workerAuth,
      p_idempotency_key: nextKey("wa_fin"),
    });
    supabaseShim.registerAccount({
      email: workerLoginEmail,
      authSubject: workerAuth,
      workerAccountId: waFin.worker_account_id,
    });

    // (5) S3-01..S3-05 Transfer worker (active at PRJ_A; will be attached to PRJ_B in browser!)
    const S3_CCCD = "001333222111";
    const wTransfer = await seedWorkerProfile({
      actor: PM_A,
      cccd: S3_CCCD,
      displayName: "Nguyễn Chuyển Dự Án S3",
      phone: "0904333111",
    });
    const epTransferA = await seedAttachProject({
      actor: PM_A,
      workerId: wTransfer.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });

    // (6) S3-04 dedicated authz test entry + S3-09 version conflict entry at PRJ_A
    const wAuthz = await seedWorkerProfile({
      actor: PM_A,
      cccd: "001304000001",
      displayName: "Vũ Kiểm Tra Quyền PM S304",
    });
    const epAuthzA = await seedAttachProject({
      actor: PM_A,
      workerId: wAuthz.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });

    const wConflict = await seedWorkerProfile({
      actor: PM_A,
      cccd: "001309000001",
      displayName: "Bùi Xung Đột Phiên Bản S309",
    });
    const epConflictA = await seedAttachProject({
      actor: PM_A,
      workerId: wConflict.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });

    // (7) Same-project same-day duplicate CCCD self-withdraw UI was retired in 20261210083000.

    // (8) A/B/C ambiguous hold worker for <WorkerReviewHoldsPanel /> UI resolution
    const wHoldAbc = await seedWorkerProfile({
      actor: OPS_ADMIN,
      cccd: "001610000777",
      displayName: "Ngô Song Song ABC Hold P6",
    });
    const epHoldA = await seedAttachProject({ actor: OPS_ADMIN, workerId: wHoldAbc.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epHoldB = await seedAttachProject({ actor: OPS_ADMIN, workerId: wHoldAbc.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const epHoldC = await seedAttachProject({ actor: OPS_ADMIN, workerId: wHoldAbc.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(epHoldA.entry_id && epHoldB.entry_id && epHoldC.reconciliation_hold_id, "A/B/C seed must open AMBIGUOUS_MULTI_SOURCE_TRANSFER hold");

    const invalidQrImagePath = path.join(tmpDir, "invalid-qr.png");
    await writeFile(invalidQrImagePath, BLANK_PNG);
    const validLeadZeroQrPath = path.join(tmpDir, "valid-lead-zero-cccd-qr.png");
    await writeFile(
      validLeadZeroQrPath,
      await renderQrPngBuffer(
        `${LEAD_ZERO_CCCD}||Nguyễn Văn Minh LeadingZero|15051995|Nam|Hà Nội|20102021`,
      ),
    );
    const wFuzzyAnh = await seedWorkerProfile({
      actor: PM_A,
      cccd: "001095000808",
      displayName: "Nguyễn Văn Ánh",
      phone: "0904000808",
    });

    // 4. Launch real headless Chrome via CDP
    browser = await launchBrowser(tmpDir);
    console.log("[INFRA] Headless Chromium CDP ready");

    // Create Desktop (1440x900) authenticated pages for PM_A, Ops_Admin, PM_B, ReadOnly_Viewer
    const adminPage = await browser.newPage({ width: 1440, height: 900 });
    await adminPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
    await adminPage.loginViaUi(OPS_ADMIN.email);

    const pmAPage = await browser.newPage({ width: 1440, height: 900 });
    await pmAPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
    await pmAPage.loginViaUi(PM_A.email);

    const pmBPage = await browser.newPage({ width: 1440, height: 900 });
    await pmBPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
    await pmBPage.loginViaUi(PM_B.email);

    const viewerPage = await browser.newPage({ width: 1440, height: 900 });
    await viewerPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry%2Fworkers`);
    await viewerPage.loginViaUi(READONLY_VIEWER.email);

    // =========================================================================
    // PART 1: Step 1 Lookup / Create / Edit / Guards (AT-01..AT-07)
    // =========================================================================

    await recordCase("AT-01", "Leading-zero 12-digit CCCD auto-lookup + invalid QR fallback", async () => {
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
      desktopLayouts.push(await pmAPage.measureOverflow("desktop:/direct-entry"));

      // Auto-lookup on 12-digit leading-zero CCCD (without clicking lookup button)
      await pmAPage.fill('[data-testid="intake-cccd-input"]', LEAD_ZERO_CCCD);
      await pmAPage.waitForSelector('[data-testid="intake-existing-profile-card"]');
      const cccdText = (await pmAPage.textContent('[data-testid="intake-existing-cccd"]')).trim();
      assert.equal(cccdText, LEAD_ZERO_CCCD, "Full leading-zero CCCD must be displayed");

      // Invalid QR image upload fallback -> exact copy
      await pmAPage.setFileInputFiles('[data-testid="intake-qr-file-input"]', [invalidQrImagePath]);
      await pmAPage.waitForText(
        "Không đọc được mã. Vui lòng nhập số CCCD.",
        '[data-testid="intake-qr-message"]',
      );
      await snap(pmAPage, "01-desktop-step1-lookup-full-cccd.png");
      return `auto-lookup=${LEAD_ZERO_CCCD}, qr-fallback=OK`;
    });

    await recordCase("AT-02", "EXISTING_PROFILE unmasked CCCD, inline edit read-only CCCD, viewer masking, reset", async () => {
      const workerCode = (await pmAPage.textContent('[data-testid="intake-existing-worker-code"]')).trim();
      assert.equal(workerCode, wLead.workerCode);
      const displayedCccd = (await pmAPage.textContent('[data-testid="intake-existing-cccd"]')).trim();
      assert.equal(displayedCccd, LEAD_ZERO_CCCD, "Intake actor must see unmasked 12-digit CCCD");

      // Verify ReadOnly_Viewer receives masked CCCD (national_id: null)
      const viewerLookup = await viewerPage.browserFetchJson("/api/direct-entry/worker-profiles/lookup", {
        method: "POST",
        body: { national_id: LEAD_ZERO_CCCD },
      });
      assert.equal(viewerLookup.status, 200);
      assert.equal(viewerLookup.json.national_id, null, "ReadOnly viewer must not receive raw CCCD");
      assert.equal(viewerLookup.json.national_id_masked, "001******890");

      // Open inline edit -> CCCD input must be readOnly & disabled
      await pmAPage.click('[data-testid="intake-inline-edit-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-inline-edit-form"]');
      const cccdReadonlyState = await pmAPage.evaluate(() => {
        const el = document.querySelector('[data-testid="intake-inline-edit-cccd-readonly"]');
        return el ? { readOnly: el.readOnly, disabled: el.disabled, value: el.value } : null;
      });
      assert.equal(cccdReadonlyState?.readOnly, true);
      assert.equal(cccdReadonlyState?.disabled, true);
      assert.equal(cccdReadonlyState?.value, LEAD_ZERO_CCCD);

      // Update phone via inline edit & save -> verify DB revision increments
      await pmAPage.fill('[data-testid="intake-inline-edit-form"] input[type="tel"]', "0904999890");
      await pmAPage.click('[data-testid="intake-inline-edit-save-btn"]');
      await pmAPage.waitForText(
        "Đã cập nhật thông tin cá nhân và ghi lịch sử chỉnh sửa.",
        '[data-testid="intake-existing-profile-card"]',
      );

      const { rows: [revRow] } = await pool.query(
        "select count(*)::int as cnt from public.worker_profile_revisions where worker_id = $1::uuid and source_flow = 'INTAKE_UPDATE'",
        [wLead.workerId],
      );
      assert.ok(revRow.cnt >= 1, "Inline intake edit must record INTAKE_UPDATE revision");

      // Req 4: zero "Đổi số tìm kiếm" buttons & editing search input clears stale lookup immediately
      const resetBtnCount = await pmAPage.evaluate(
        () =>
          document.querySelectorAll('[data-testid="intake-reset-lookup-btn"]').length +
          [...document.querySelectorAll("button")].filter(
            (b) => (b.textContent ?? "").trim() === "Đổi số tìm kiếm",
          ).length,
      );
      assert.equal(resetBtnCount, 0, 'Must have 0 "Đổi số tìm kiếm" buttons');
      await pmAPage.fill('[data-testid="intake-cccd-input"]', "0012345");
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="intake-existing-profile-card"]'),
        undefined,
        { label: "existing profile card cleared immediately when editing search text" },
      );
      return `worker=${workerCode}, inlineRevisions=${revRow.cnt}, viewerMasked=001******890`;
    }, { pageForFailureSnap: pmAPage });

    await recordCase("AT-03", "Unified edit (PATCH personal info + Đổi số CCCD privileged-edit) keeps NLD-, rejects 409 dup, enforces cccd_locked, shows in Admin history", async () => {
      // Open Workers directory as Ops_Admin focusing epAt03
      await adminPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=all&project_id=${PRJ_A}&entry_id=${epAt03.entry_id}`,
      );
      await adminPage.waitForText(wAt03.workerCode);
      await adminPage.clickButtonByText("Xem chi tiết");
      await adminPage.waitForSelector('[data-testid="worker-detail-dialog"]');
      desktopLayouts.push(await adminPage.measureOverflow("desktop:WorkerDetailDialog"));

      await adminPage.waitForSelector('[data-testid="worker-detail-edit-btn"]');

      // Assert unified single button ("Sửa thông tin NLĐ") and legacy 2-button split is absent
      const editBtnCheck = await adminPage.evaluate(() => ({
        unified: document.querySelectorAll('[data-testid="worker-detail-edit-btn"]').length,
        legacyIntake: document.querySelectorAll('[data-testid="worker-detail-intake-edit-btn"]').length,
        legacyPriv: document.querySelectorAll('[data-testid="worker-detail-privileged-edit-btn"]').length,
      }));
      assert.equal(editBtnCheck.unified, 1, "Must render unified worker-detail-edit-btn");
      assert.equal(editBtnCheck.legacyIntake, 0, "worker-detail-intake-edit-btn must NOT render");
      assert.equal(editBtnCheck.legacyPriv, 0, "worker-detail-privileged-edit-btn must NOT render");

      await adminPage.click('[data-testid="worker-detail-edit-btn"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-edit-form"]');

      // Personal-info edit via PATCH (reason hidden, CCCD read-only until Đổi số CCCD is clicked)
      const initialFormCheck = await adminPage.evaluate(() => ({
        reasonVisible: document.querySelectorAll('[data-testid="root-edit-reason"]').length,
        changeCccdBtn: document.querySelectorAll('[data-testid="root-edit-change-cccd-btn"]').length,
        readOnlyCccd:
          document.querySelector('[data-testid="root-edit-national-id-readonly"]')?.textContent?.trim() ?? "",
      }));
      assert.equal(initialFormCheck.reasonVisible, 0, "Reason field must stay hidden for personal-info edit");
      assert.equal(initialFormCheck.changeCccdBtn, 1, "Authorized admin must see Đổi số CCCD");
      assert.equal(initialFormCheck.readOnlyCccd, AT03_OLD_CCCD);

      await adminPage.fill('[data-testid="root-edit-phone"]', "0904222555");
      await adminPage.click('[data-testid="root-edit-submit"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-edit-notice"]');
      await adminPage.waitForText("0904222555", '[data-testid="worker-detail-dialog"]');

      // Re-open unified edit -> click Đổi số CCCD -> reveals editable CCCD + mandatory reason
      await adminPage.click('[data-testid="worker-detail-edit-btn"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-edit-form"]');
      await adminPage.click('[data-testid="root-edit-change-cccd-btn"]');
      await adminPage.waitForSelector('[data-testid="root-edit-national-id"]');
      await adminPage.waitForSelector('[data-testid="root-edit-reason"]');

      // 1) Duplicate CCCD rejected with 409 error
      await adminPage.fill('[data-testid="root-edit-national-id"]', LEAD_ZERO_CCCD);
      await adminPage.fill('[data-testid="root-edit-reason"]', "Thử đổi trùng CCCD");
      await adminPage.click('[data-testid="root-edit-submit"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-edit-error"]');
      const dupErr = await adminPage.textContent('[data-testid="worker-detail-edit-error"]');
      assert.ok(dupErr.length > 0, "Duplicate CCCD must render clear error");

      // 2) Valid CCCD change preserves NLD- code
      await adminPage.fill('[data-testid="root-edit-national-id"]', AT03_NEW_CCCD);
      await adminPage.fill('[data-testid="root-edit-reason"]', "Sửa lỗi nhập sai số CCCD theo bản gốc");
      await adminPage.click('[data-testid="root-edit-submit"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-edit-notice"]');
      const codeAfter = (await adminPage.textContent('[data-testid="worker-detail-worker-code"]')).trim();
      assert.equal(codeAfter, wAt03.workerCode, "Privileged CCCD edit MUST preserve NLD- code");

      // 3) Verify cccd_locked banner on Worker_Account-linked worker
      await adminPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=all&project_id=${PRJ_A}&entry_id=${epLockedA.entry_id}`,
      );
      await adminPage.waitForText(wLockedAtt.workerCode);
      await adminPage.clickButtonByText("Xem chi tiết");
      await adminPage.waitForSelector('[data-testid="worker-detail-dialog"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-cccd-locked-banner"]');
      await snap(adminPage, "02-desktop-worker-detail-cccd-locked.png");

      // Direct API verification that locked CCCD edit returns 409 WORKER_CCCD_LOCKED_BY_ACCOUNT
      const lockedApi = await adminPage.browserFetchJson(
        `/api/direct-entry/worker-profiles/${wLockedAtt.workerId}/privileged-edit`,
        {
          method: "POST",
          headers: { "idempotency-key": nextKey("at03_locked") },
          body: {
            expected_version: 1,
            patch: { national_id: "001777888000" },
            reason: "Thử đổi CCCD đã khóa",
          },
        },
      );
      assert.equal(lockedApi.status, 409);
      assert.equal(lockedApi.json?.code, "WORKER_CCCD_LOCKED_BY_ACCOUNT");

      // 4) Admin edit history by NLD- code shows "CCCD: <old> → <new>"
      const histApiProbe = await adminPage.browserFetchJson(
        `/api/admin/worker-edit-history?page_size=50&from_date=${PREV_MONTH_START}&to_date=${TODAY_VN}&employee_code=${encodeURIComponent(wAt03.workerCode)}`,
      );
      if (histApiProbe.status !== 200) {
        throw new Error(`GET /api/admin/worker-edit-history returned ${histApiProbe.status}: ${histApiProbe.text}`);
      }
      await adminPage.goto(`${nextServer.baseUrl}/admin/worker-edit-history`);
      await adminPage.waitForSelector("#worker-edit-history-employee-code");
      await adminPage.fill("#worker-edit-history-employee-code", wAt03.workerCode);
      await adminPage.clickButtonByText("Tải lịch sử");
      await adminPage.waitForText("Lịch sử chỉnh sửa hồ sơ gốc NLĐ", "main");
      await adminPage.waitForText(AT03_NEW_CCCD, "main");
      const histText = await adminPage.textContent("main");
      assert.ok(
        histText.includes("CCCD:") && histText.includes(AT03_OLD_CCCD) && histText.includes(AT03_NEW_CCCD),
        `Admin NLD history must show CCCD before->after; got: ${histText}`,
      );
      assert.ok(histText.includes("0904222555"), "Admin NLD history must also record PATCH personal-info edit");
      assert.ok(!histText.includes("Thông tin khác"), "Must not leak raw 'Thông tin khác' for CCCD");
      desktopLayouts.push(await adminPage.measureOverflow("desktop:/admin/worker-edit-history"));
      await snap(adminPage, "03-desktop-admin-nld-edit-history.png");
      return `kept=${wAt03.workerCode}, ${AT03_OLD_CCCD}->${AT03_NEW_CCCD}, cccd_locked=409+banner, history=OK`;
    }, { pageForFailureSnap: adminPage });

    const ZERO_EP_CCCD = "001888000004";
    let zeroEpWorkerCode = "";
    let zeroEpWorkerId = "";

    await recordCase("AT-04", "NOT_FOUND create 0-episode profile, searchable in Step 2 picker & /direct-entry/workers", async () => {
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await pmAPage.fill('[data-testid="intake-cccd-input"]', ZERO_EP_CCCD);
      await pmAPage.waitForSelector('[data-testid="intake-create-profile-form"]');
      await pmAPage.fill('[data-testid="intake-create-name-input"]', "Nguyễn Văn Hồ Sơ Trống");
      await pmAPage.click('[data-testid="intake-create-profile-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-profile-created-banner"]');
      const bannerText = await pmAPage.textContent('[data-testid="intake-profile-created-banner"]');
      assert.ok(bannerText.includes("Đã lưu hồ sơ. Chưa vào dự án."), `Missing banner copy: ${bannerText}`);
      const m = bannerText.match(/NLD-\d+/);
      assert.ok(m, `Missing NLD- code in banner: ${bannerText}`);
      zeroEpWorkerCode = m[0];

      const { rows: [wpRow] } = await pool.query(
        "select worker_id::text from public.worker_profiles where worker_code = $1",
        [zeroEpWorkerCode],
      );
      zeroEpWorkerId = wpRow.worker_id;

      // Click "Để sau" -> search in unified Step-1 search box
      await pmAPage.click('[data-testid="intake-defer-step2-btn"]');
      await pmAPage.fill('[data-testid="intake-cccd-input"]', zeroEpWorkerCode);
      await pmAPage.click('[data-testid="intake-cccd-lookup-btn"]');
      await pmAPage.waitForText("Nguyễn Văn Hồ Sơ Trống", '[data-testid="intake-person-search-results"]');

      // Also searchable in /direct-entry/workers "Hồ sơ NLĐ / Chưa vào dự án" (has ONLY NLD-, no hrp-)
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry/workers`);
      await pmAPage.click('[data-testid="workers-page-tab-profiles"]');
      await pmAPage.waitForSelector('[data-testid="root-profile-load-unassigned"]');
      await pmAPage.click('[data-testid="root-profile-load-unassigned"]');
      await pmAPage.waitForText(zeroEpWorkerCode, `[data-testid="root-profile-item-${zeroEpWorkerCode}"]`);
      const zeroEpItemText = await pmAPage.textContent(`[data-testid="root-profile-item-${zeroEpWorkerCode}"]`);
      assert.ok(zeroEpItemText.includes("Chưa vào dự án"), `Expected 'Chưa vào dự án' badge on 0-episode item: ${zeroEpItemText}`);
      assert.equal(/hrp-\d{4}-\d+/i.test(zeroEpItemText), false, `0-episode profile must have ONLY NLD- (no hrp-): ${zeroEpItemText}`);
      await pmAPage.click('[data-testid="root-profile-only-unassigned"]');
      await pmAPage.fill('[data-testid="root-profile-search-input"]', zeroEpWorkerCode);
      await pmAPage.click('[data-testid="root-profile-search-submit"]');
      await pmAPage.waitForText(zeroEpWorkerCode, `[data-testid="root-profile-item-${zeroEpWorkerCode}"]`);
      return `created=${zeroEpWorkerCode} (0 episodes, NLD- only, searchable in picker & Hồ sơ NLĐ)`;
    });

    await recordCase("AT-05", "NEEDS_RECONCILIATION blocks creation & gates review-holds CTA by authority", async () => {
      // Non-reviewer/non-admin PM session: guidance shown, review-holds CTA completely absent
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await pmAPage.fill('[data-testid="intake-cccd-input"]', RECON_CCCD);
      await pmAPage.waitForSelector('[data-testid="intake-needs-reconciliation"]');
      const pmReconText = await pmAPage.textContent('[data-testid="intake-needs-reconciliation"]');
      assert.ok(pmReconText.includes("Cần đối chiếu hồ sơ"), `Missing reconciliation copy: ${pmReconText}`);
      const pmBlocked = await pmAPage.evaluate(() => ({
        createForm: document.querySelectorAll('[data-testid="intake-create-profile-form"]').length,
        continueStep2: document.querySelectorAll('[data-testid="intake-continue-step2-btn"]').length,
        step2Submit: document.querySelectorAll('[data-testid="intake-step2-submit-btn"]').length,
        holdsLink: document.querySelectorAll('[data-testid="intake-reconciliation-holds-link"]').length,
        reviewHoldsHref: document.querySelectorAll('a[href*="tab=review-holds"]').length,
        holdsButtonOrLinkText: [...document.querySelectorAll("button, a")].filter((el) =>
          (el.textContent ?? "").includes("Mở danh sách cần đối chiếu"),
        ).length,
      }));
      assert.equal(pmBlocked.createForm, 0, "Create form must remain blocked on NEEDS_RECONCILIATION (PM)");
      assert.equal(pmBlocked.continueStep2, 0, "Continue Step 2 CTA must remain absent on NEEDS_RECONCILIATION (PM)");
      assert.equal(pmBlocked.step2Submit, 0, "Step 2 submit CTA must remain absent on NEEDS_RECONCILIATION (PM)");
      await pmAPage.waitForSelector('[data-testid="intake-reconciliation-guidance"]');
      const guidanceText = (await pmAPage.textContent('[data-testid="intake-reconciliation-guidance"]')).trim();
      assert.equal(
        guidanceText,
        "Liên hệ người có quyền đối chiếu để xử lý hồ sơ này.",
        `Unexpected guidance copy: ${guidanceText}`,
      );
      assert.equal(pmBlocked.holdsLink, 0, "PM without review-hold authority must not see holds-link");
      assert.equal(pmBlocked.reviewHoldsHref, 0, "PM without review-hold authority must not see tab=review-holds link");
      assert.equal(pmBlocked.holdsButtonOrLinkText, 0, "PM without review-hold authority must not see Mở danh sách cần đối chiếu");
      await snap(pmAPage, "25-desktop-at05-pm-reconciliation-guidance.png");

      // Admin/reviewer OPS_ADMIN session: review-holds CTA shown, guidance absent, navigates to review-holds tab
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await adminPage.fill('[data-testid="intake-cccd-input"]', RECON_CCCD);
      await adminPage.waitForSelector('[data-testid="intake-needs-reconciliation"]');
      const adminReconText = await adminPage.textContent('[data-testid="intake-needs-reconciliation"]');
      assert.ok(adminReconText.includes("Cần đối chiếu hồ sơ"), `Missing reconciliation copy (admin): ${adminReconText}`);
      const adminChecks = await adminPage.evaluate(() => ({
        createForm: document.querySelectorAll('[data-testid="intake-create-profile-form"]').length,
        guidance: document.querySelectorAll('[data-testid="intake-reconciliation-guidance"]').length,
      }));
      assert.equal(adminChecks.createForm, 0, "Create form must remain blocked on NEEDS_RECONCILIATION (Admin)");
      assert.equal(adminChecks.guidance, 0, "Admin with review-hold authority must not see non-authorized guidance");
      await adminPage.waitForSelector('[data-testid="intake-reconciliation-holds-link"]');
      const holdsLinkText = (await adminPage.textContent('[data-testid="intake-reconciliation-holds-link"]')).trim();
      assert.ok(holdsLinkText.includes("Mở danh sách cần đối chiếu"), `Unexpected holds link text: ${holdsLinkText}`);
      await snap(adminPage, "26-desktop-at05-admin-reconciliation-link.png");

      await adminPage.click('[data-testid="intake-reconciliation-holds-link"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      const navResult = await adminPage.evaluate(() => ({
        pathname: window.location.pathname,
        search: window.location.search,
        tabSelected: document.querySelector('[data-testid="workers-page-tab-review-holds"]')?.getAttribute("aria-selected"),
      }));
      assert.equal(navResult.pathname, "/direct-entry/workers", `Expected /direct-entry/workers, got ${navResult.pathname}`);
      assert.ok(navResult.search.includes("tab=review-holds"), `Expected tab=review-holds in ${navResult.search}`);
      assert.equal(navResult.tabSelected, "true", "Review-holds tab must be selected after navigating from CTA");

      // Session 3: Global review-hold grant revoked mid-session while leaving team change_review + global report_view -> /api/direct-entry/session returns 200 & Step 1 hides CTA and shows contact guidance without reload
      const revokedPage = await browser.newPage({ width: 1440, height: 900 });
      try {
        await revokedPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
        await revokedPage.loginViaUi(REVOKED_REVIEWER.email);
        await revokedPage.waitForSelector('[data-testid="intake-cccd-input"]');
        await revokedPage.fill('[data-testid="intake-cccd-input"]', RECON_CCCD);
        await revokedPage.waitForSelector('[data-testid="intake-reconciliation-holds-link"]');
        const initialGuidanceCount = await revokedPage.evaluate(
          () => document.querySelectorAll('[data-testid="intake-reconciliation-guidance"]').length,
        );
        assert.equal(initialGuidanceCount, 0, "Guidance must stay hidden before global review revocation");

        // Revoke only the global SYSTEM_ADMIN membership while page stays open (keeping team change_review + all report_form_manage)
        await pool.query(
          `update public.authz_user_group_members
              set ended_at = pg_catalog.clock_timestamp(),
                  ended_reason = 'Revoke global review hold for AT-05 regression',
                  ended_by_app_user_id = $3::uuid
            where group_id = $1::uuid
              and app_user_id = $2::uuid
              and ended_at is null`,
          [grpByCode.SYSTEM_ADMIN, REVOKED_REVIEWER.app, OPS_ADMIN.app],
        );

        const refreshedSession = await revokedPage.browserFetchJson("/api/direct-entry/session");
        assert.equal(refreshedSession.status, 200, "Session API must remain 200 OK after revoking global review hold membership");
        assert.equal(refreshedSession.json?.ok, true);
        assert.equal(refreshedSession.json?.actor?.capabilities?.includes("change_review"), true);
        assert.equal(refreshedSession.json?.actor?.capabilities?.includes("report_form_manage"), true);
        assert.equal(
          refreshedSession.json?.actor?.scopes?.some((scope) => scope?.kind === "team"),
          true,
        );
        assert.equal(
          refreshedSession.json?.actor?.scopes?.some((scope) => scope?.kind === "all"),
          true,
        );
        assert.equal(
          refreshedSession.json?.actor?.can_manage_worker_review_holds,
          false,
          "Server-computed can_manage_worker_review_holds must flip to false despite team change_review + global report_view",
        );

        // Re-trigger Step 1 lookup on the same open page (no page reload)
        await revokedPage.click('[data-testid="intake-cccd-lookup-btn"]');
        await revokedPage.waitForSelector('[data-testid="intake-reconciliation-guidance"]');
        const revokedGuidanceText = (
          await revokedPage.textContent('[data-testid="intake-reconciliation-guidance"]')
        ).trim();
        assert.equal(
          revokedGuidanceText,
          "Liên hệ người có quyền đối chiếu để xử lý hồ sơ này.",
          `Unexpected guidance after mid-session revocation: ${revokedGuidanceText}`,
        );
        const revokedUiChecks = await revokedPage.evaluate(() => ({
          createForm: document.querySelectorAll('[data-testid="intake-create-profile-form"]').length,
          holdsLink: document.querySelectorAll('[data-testid="intake-reconciliation-holds-link"]').length,
          reviewHoldsHref: document.querySelectorAll('a[href*="tab=review-holds"]').length,
          holdsButtonOrLinkText: [...document.querySelectorAll("button, a")].filter((el) =>
            (el.textContent ?? "").includes("Mở danh sách cần đối chiếu"),
          ).length,
        }));
        assert.equal(revokedUiChecks.createForm, 0, "Create form must stay blocked after revocation");
        assert.equal(revokedUiChecks.holdsLink, 0, "Review-holds link must disappear after mid-session revocation");
        assert.equal(revokedUiChecks.reviewHoldsHref, 0, "No tab=review-holds anchor may remain after revocation");
        assert.equal(revokedUiChecks.holdsButtonOrLinkText, 0, "Mở danh sách cần đối chiếu text must disappear after revocation");
        await snap(revokedPage, "27-desktop-at05-revoked-reviewer-guidance.png");
      } finally {
        await revokedPage.close();
      }
      return `blocked=${RECON_CCCD}, pm-guidance-only=ok, admin-holds-cta-nav=ok, revoked-all-review-200-guidance=ok`;
    });

    await recordCase("AT-06", "Slow network A -> B race guard prevents late A from overwriting B", async () => {
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');

      await pmAPage.setInterceptor(
        [{ urlPattern: "*/api/direct-entry/worker-profiles/lookup*", requestStage: "Request" }],
        async (params) => {
          const postData = params.request?.postData ?? "";
          if (postData.includes(LEAD_ZERO_CCCD)) {
            await sleep(1100);
          }
          await pmAPage.send("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
        },
      );
      try {
        await pmAPage.fill('[data-testid="intake-cccd-input"]', LEAD_ZERO_CCCD);
        await sleep(120);
        await pmAPage.fill('[data-testid="intake-cccd-input"]', ZERO_EP_CCCD);
        await pmAPage.waitForText(zeroEpWorkerCode, '[data-testid="intake-existing-worker-code"]');
        await sleep(1300);
        const finalCode = (await pmAPage.textContent('[data-testid="intake-existing-worker-code"]')).trim();
        assert.equal(finalCode, zeroEpWorkerCode, "Late lookup A must NEVER overwrite lookup B");
      } finally {
        await pmAPage.setInterceptor(null, null);
      }
      return `kept B=${zeroEpWorkerCode} after late A (${LEAD_ZERO_CCCD})`;
    });

    await recordCase("AT-07", "Simulated 503/offline retains entered CCCD & shows 'Chưa kiểm tra được CCCD'", async () => {
      await browser.withExpectedErrors(async () => {
        await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
        await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
        await pmAPage.setInterceptor(
          [{ urlPattern: "*/api/direct-entry/worker-profiles/lookup*", requestStage: "Request" }],
          async (params) => {
            await pmAPage.send("Fetch.fulfillRequest", {
              requestId: params.requestId,
              responseCode: 503,
              responseHeaders: [{ name: "content-type", value: "application/json" }],
              body: Buffer.from(JSON.stringify({ ok: false, code: "SERVICE_UNAVAILABLE" })).toString("base64"),
            });
          },
        );
        try {
          await pmAPage.fill('[data-testid="intake-cccd-input"]', "001777666555");
          await pmAPage.waitForSelector('[data-testid="intake-lookup-error"]');
          const errText = await pmAPage.textContent('[data-testid="intake-lookup-error"]');
          assert.ok(errText.includes("Chưa kiểm tra được CCCD"), `Wrong error text: ${errText}`);
          assert.ok(!errText.includes("Chưa có hồ sơ"), "503 must NEVER show 'Chưa có hồ sơ'");
          const retainedVal = await pmAPage.evaluate(
            () => document.querySelector('[data-testid="intake-cccd-input"]')?.value,
          );
          assert.equal(retainedVal, "001777666555", "Input value must be retained on 503");
          const hasCreateForm = await pmAPage.evaluate(() =>
            Boolean(document.querySelector('[data-testid="intake-create-profile-form"]')),
          );
          assert.equal(hasCreateForm, false, "Create form must NOT open on 503");
        } finally {
          await pmAPage.setInterceptor(null, null);
        }
      });
      return "503 -> 'Chưa kiểm tra được CCCD', input retained, create blocked";
    });

    // =========================================================================
    // PART 2: Step 2 Attach, Excel, Concurrency, Idempotency (AT-08..AT-14)
    // =========================================================================

    await recordCase("AT-08", "Unified Step-1 search (CCCD+QR leading-0 / NLD- / hrp- / fuzzy VN name), ?project_id prefill, ?worker_id jump, save & Xem đợt làm việc", async () => {
      // 1) Unified Step-1 single search box: exact 12-digit leading-0 CCCD + QR image preserving leading 0
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
      const hasLegacySecondInput = await pmAPage.evaluate(() =>
        Boolean(document.querySelector('[data-testid="intake-person-search-input"]')),
      );
      assert.equal(hasLegacySecondInput, false, "Step 1 must have ONE unified search box (no legacy second input)");

      await pmAPage.fill('[data-testid="intake-cccd-input"]', LEAD_ZERO_CCCD);
      await pmAPage.click('[data-testid="intake-cccd-lookup-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-existing-profile-card"]');
      assert.equal(
        (await pmAPage.textContent('[data-testid="intake-existing-cccd"]')).trim(),
        LEAD_ZERO_CCCD,
        "Unified Step-1 exact 12-digit CCCD must preserve leading zero",
      );

      // Clear search input (invalidates previous lookup card) & verify valid QR PNG upload preserves leading 0 and finds profile
      await pmAPage.fill('[data-testid="intake-cccd-input"]', "");
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="intake-existing-profile-card"]'),
        undefined,
        { label: "existing profile card cleared on empty search" },
      );
      await pmAPage.setFileInputFiles('[data-testid="intake-qr-file-input"]', [validLeadZeroQrPath]);
      await pmAPage.waitForSelector('[data-testid="intake-existing-profile-card"]');
      const qrInputVal = await pmAPage.evaluate(
        () => document.querySelector('[data-testid="intake-cccd-input"]')?.value,
      );
      assert.equal(qrInputVal, LEAD_ZERO_CCCD, "Valid QR scan must preserve leading 0 in unified search box");
      assert.equal(
        (await pmAPage.textContent('[data-testid="intake-existing-worker-code"]')).trim(),
        wLead.workerCode,
      );

      // Unified Step-1 search by NLD-, hrp-, and accentless Vietnamese fuzzy name ("nguyen van anh" -> "Nguyễn Văn Ánh")
      for (const [label, q, expectSub] of [
        ["NLD-", wLead.workerCode, "Nguyễn Văn Minh LeadingZero"],
        ["hrp-", epLead.employee_code, wLead.workerCode],
        ["fuzzy-vn-name", "nguyen van anh", wFuzzyAnh.workerCode],
      ]) {
        await pmAPage.fill('[data-testid="intake-cccd-input"]', q);
        await pmAPage.click('[data-testid="intake-cccd-lookup-btn"]');
        await pmAPage.waitForText(expectSub, '[data-testid="intake-person-search-results"]');
        if (label === "fuzzy-vn-name") {
          await pmAPage.waitForText("Nguyễn Văn Ánh", '[data-testid="intake-person-search-results"]');
          await snap(pmAPage, "13-desktop-step1-unified-fuzzy-search.png");
        }
      }

      // 2) /direct-entry?project_id=PRJ_B prefill
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry?project_id=${PRJ_B}`);
      await adminPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await adminPage.fill('[data-testid="intake-cccd-input"]', ZERO_EP_CCCD);
      await adminPage.waitForSelector('[data-testid="intake-use-existing-btn"]');
      await adminPage.click('[data-testid="intake-use-existing-btn"]');
      await adminPage.waitForSelector('[data-testid="intake-step-2"]');
      const prefilledPrj = await adminPage.evaluate(
        () =>
          document.querySelector('[data-testid="intake-step2-project"]')?.getAttribute("data-selected-value") ??
          document.querySelector('[data-testid="intake-step2-project"]')?.value,
      );
      assert.equal(prefilledPrj, PRJ_B, "?project_id=PRJ_B must prefill Step 2 project");

      // 3) /direct-entry?worker_id=<W> jumps directly to Step 2
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry?worker_id=${zeroEpWorkerId}`);
      await adminPage.waitForSelector('[data-testid="intake-step-2"]');
      await adminPage.waitForText(zeroEpWorkerCode, '[data-testid="intake-step-2"]');

      // Fill Step 2 & submit -> success + "Xem đợt làm việc"
      await adminPage.selectOption('[data-testid="intake-step2-project"]', PRJ_A);
      await adminPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);
      await adminPage.selectOption('[data-testid="intake-step2-provider"]', "hrp");
      await adminPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_PM_A);
      await adminPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");
      await adminPage.click('[data-testid="intake-step2-submit-btn"]');
      await adminPage.waitForSelector('[data-testid="intake-step2-success"]');
      const okText = await adminPage.textContent('[data-testid="intake-step2-success"]');
      assert.ok(okText.includes(zeroEpWorkerCode) && okText.includes("Đã gửi chính thức"));
      await adminPage.waitForSelector('[data-testid="intake-view-episode-link"]');

      // Regression check (P1 #2): F5 right after attach opens clean Step 1 (draft cleared!)
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="intake-step-1"]');
      return `unified 4/4 (CCCD+QR leading-0, NLD-, hrp-, 'nguyen van anh'->Nguyễn Văn Ánh), prefill=${PRJ_B}, jump=${zeroEpWorkerCode}, attach+F5-clean=OK`;
    });

    await recordCase("AT-09", "Duplicate (worker_id, project_id, first_work_date) blocked with EXISTING_EPISODE link", async () => {
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry?worker_id=${zeroEpWorkerId}`);
      await adminPage.waitForSelector('[data-testid="intake-step-2"]');
      await adminPage.selectOption('[data-testid="intake-step2-project"]', PRJ_A);
      await adminPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);
      await adminPage.selectOption('[data-testid="intake-step2-provider"]', "hrp");
      await adminPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_PM_A);
      await adminPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");
      await adminPage.click('[data-testid="intake-step2-submit-btn"]');
      await adminPage.waitForSelector('[data-testid="intake-existing-episode"]');
      await adminPage.waitForSelector('[data-testid="intake-existing-episode-link"]');
      const href = await adminPage.evaluate(
        () => document.querySelector('[data-testid="intake-existing-episode-link"]')?.getAttribute("href"),
      );
      assert.ok(href && href.includes("/direct-entry/workers"), `Expected existing episode link, got ${href}`);
      return `EXISTING_EPISODE blocked with link=${href}`;
    });

    await recordCase("AT-10", "Excel mixed paste preview + valid-only atomic commit + Export .xlsx -> Re-import roundtrip", async () => {
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="open-excel-import-dialog"]');
      await adminPage.click('[data-testid="open-excel-import-dialog"]');
      await adminPage.waitForSelector('[data-testid="worker-batch-import-dialog"]');

      // Mixed 5 rows: USE_EXISTING, CREATE_NEW (leading-zero), NEEDS_RECONCILIATION, DUPLICATE_EPISODE, INVALID_CCCD
      const header = [
        "CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc",
        "Người tuyển / Vendor", "Loại hình LĐ", "Trạng thái làm việc",
      ].join("\t");
      const rowsTsv = [
        header,
        [LEAD_ZERO_CCCD, "Nguyễn Văn Minh LeadingZero", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ", "Đang làm"].join("\t"),
        ["001666555444", "Hoàng Tạo Mới Excel P6", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ", "Đang làm"].join("\t"),
        [RECON_CCCD, "Lê Chưa Đối Chiếu AT05", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ", "Đang làm"].join("\t"),
        [ZERO_EP_CCCD, "Nguyễn Văn Hồ Sơ Trống", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ", "Đang làm"].join("\t"),
        ["12345", "Người CCCD Lỗi", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ", "Đang làm"].join("\t"),
      ].join("\n");

      await adminPage.fill('[data-testid="batch-paste-textarea"]', rowsTsv);
      await adminPage.waitForSelector('[data-testid="batch-preview-table"]');
      await adminPage.waitForText("Dùng hồ sơ đã có", '[data-testid="batch-row-badges-0"]');
      await adminPage.waitForText("Tạo hồ sơ mới", '[data-testid="batch-row-badges-1"]');
      await adminPage.waitForText("Cần đối chiếu", '[data-testid="batch-row-badges-2"]');
      await adminPage.waitForText("Đã có đợt này", '[data-testid="batch-row-badges-3"]');
      await adminPage.waitForText("CCCD không hợp lệ", '[data-testid="batch-row-badges-4"]');
      desktopLayouts.push(await adminPage.measureOverflow("desktop:ExcelImportDialog"));
      await snap(adminPage, "04-desktop-excel-mixed-preview.png");

      // Commit valid rows only (row 0 USE_EXISTING + row 1 CREATE_NEW)
      await adminPage.click('[data-testid="batch-commit-submitted"]');
      await adminPage.waitForSelector('[data-testid="batch-commit-result"]');
      await sleep(500);
      // P1 #1 regression check: committed rows stay on success screen, NOT flipped to "Đã có đợt này"
      const commitSummary = await adminPage.textContent('[data-testid="batch-commit-result"]');
      assert.ok(commitSummary.includes("2") && commitSummary.includes("001666555444") === false, "Commit result visible");
      const row0AfterCommit = await adminPage.textContent('[data-testid="batch-row-badges-0"]');
      assert.ok(!row0AfterCommit.includes("Đã có đợt này"), "Post-commit must NOT re-fire batch-preview flipping rows red");
      await adminPage.click('[data-testid="batch-close-footer"]');

      // Export .xlsx from REAL Next.js + PG18 (`20261206140000`) -> verify separate Mã NLĐ & Mã nhân viên + leading-zero CCCD -> re-import!
      const exportRes = await adminPage.browserFetchBinaryBase64("/api/direct-entry/workers/export", {
        method: "POST",
        body: {
          scope: "all",
          project_id: PRJ_A,
          recruiter_id: null,
          employment_status: null,
          search: null,
          first_work_date_from: null,
          first_work_date_to: null,
          provider_type: null,
          labor_type: null,
          reason: "Phase 6 E2E roundtrip",
        },
      });
      assert.equal(exportRes.status, 200, "Export .xlsx must return 200");
      const xlsxBuf = Buffer.from(exportRes.base64, "base64");
      const exportedPath = path.join(tmpDir, "exported-workers-p6.xlsx");
      await writeFile(exportedPath, xlsxBuf);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxBuf);
      const ws = wb.worksheets[0];
      const headers = ws.getRow(1).values.slice(1);
      assert.equal(headers[0], "Mã NLĐ", "Col 1 must be Mã NLĐ");
      assert.equal(headers[1], "Mã nhân viên", "Col 2 must be Mã nhân viên");
      let foundLeadRow = false;
      ws.eachRow((row, idx) => {
        if (idx === 1) return;
        const cccdVal = row.getCell(5).value;
        if (cccdVal === LEAD_ZERO_CCCD) {
          foundLeadRow = true;
          assert.equal(typeof cccdVal, "string", "Leading-zero CCCD must be text string in .xlsx");
          assert.equal(row.getCell(1).value, wLead.workerCode, "Exported Mã NLĐ must match canonical NLD-");
          assert.match(String(row.getCell(2).value), /^hrp-/, "Exported Mã nhân viên must be separate hrp- code");
        }
      });
      assert.equal(foundLeadRow, true, "Exported .xlsx must include leading-zero CCCD row with NLD- & hrp-");

      // Re-import exported .xlsx into Excel Import Dialog via real file input!
      await adminPage.click('[data-testid="open-excel-import-dialog"]');
      await adminPage.waitForSelector('[data-testid="batch-upload-xlsx"]');
      await adminPage.setFileInputFiles('[data-testid="batch-upload-xlsx"]', [exportedPath]);
      await adminPage.waitForSelector('[data-testid="batch-preview-table"]');
      await adminPage.waitForText(LEAD_ZERO_CCCD, '[data-testid="batch-preview-table"]');
      await adminPage.waitForText(wLead.workerCode, '[data-testid="batch-preview-table"]');
      await adminPage.click('[data-testid="batch-close-footer"]');
      return `mixed 5/5 badges, valid-only commit=2, export->reimport roundtrip (${wLead.workerCode} + ${LEAD_ZERO_CCCD}) OK`;
    });

    await recordCase("AT-11", "Concurrent create collision shows typed vs existing comparison -> Dùng hồ sơ này", async () => {
      const COLLISION_CCCD = "001555444333";
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await pmAPage.fill('[data-testid="intake-cccd-input"]', COLLISION_CCCD);
      await pmAPage.waitForSelector('[data-testid="intake-create-profile-form"]');
      await pmAPage.fill('[data-testid="intake-create-name-input"]', "Trần Nhập Song Song B");

      // Second actor concurrently creates the same CCCD first!
      const raceRes = await adminPage.browserFetchJson("/api/direct-entry/worker-profiles", {
        method: "POST",
        headers: { "idempotency-key": nextKey("at11_winner") },
        body: { national_id: COLLISION_CCCD, display_name: "Trần Đã Lưu Trước A" },
      });
      assert.equal(raceRes.status, 201);
      const winnerCode = raceRes.json.profile.worker_code;

      // Now PM_A submits -> collision card shows typed vs existing!
      await pmAPage.click('[data-testid="intake-create-profile-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-duplicate-collision"]');
      const colText = await pmAPage.textContent('[data-testid="intake-duplicate-collision"]');
      assert.ok(colText.includes("CCCD này đã có hồ sơ"), `Missing collision title: ${colText}`);
      assert.ok(colText.includes("Trần Nhập Song Song B") && colText.includes("Trần Đã Lưu Trước A"), "Must show typed vs existing");
      await pmAPage.click('[data-testid="intake-collision-use-existing-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-step-2"]');
      await pmAPage.waitForText(winnerCode, '[data-testid="intake-step-2"]');
      return `collision handled -> adopted ${winnerCode}`;
    });

    await recordCase("AT-12..14", "Dropped response on Step 1 & Step 2 -> Đang kiểm tra kết quả lưu + idempotent replay (1 NLD-, 1 episode)", async () => {
      const IDEM_CCCD = "001444333222";
      let step1Dropped = false;
      let step2Dropped = false;

      await browser.withExpectedErrors(async () => {
        await adminPage.evaluate(() => window.sessionStorage.clear());
        await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
        await adminPage.waitForSelector('[data-testid="intake-cccd-input"]');
        await adminPage.fill('[data-testid="intake-cccd-input"]', IDEM_CCCD);
        await adminPage.waitForSelector('[data-testid="intake-create-profile-form"]');
        await adminPage.fill('[data-testid="intake-create-name-input"]', "Phạm Mất Mạng Idempotent");

        // Intercept Step 1 POST at Response stage (server ALREADY committed!) and drop network response
        await adminPage.setInterceptor(
          [{ urlPattern: "*/api/direct-entry/worker-profiles", requestStage: "Response" }],
          async (params) => {
            if (!step1Dropped && params.request?.method === "POST") {
              step1Dropped = true;
              await adminPage.send("Fetch.failRequest", {
                requestId: params.requestId,
                errorReason: "ConnectionClosed",
              });
              return;
            }
            await adminPage.send("Fetch.continueResponse", { requestId: params.requestId }).catch(() => {});
          },
        );
        try {
          await adminPage.click('[data-testid="intake-create-profile-btn"]');
          await adminPage.waitForSelector('[data-testid="intake-step1-error"]');
          const err1 = await adminPage.textContent('[data-testid="intake-step1-error"]');
          assert.ok(err1.includes("Đang kiểm tra kết quả lưu"), `Expected indeterminate copy on Step 1: ${err1}`);
        } finally {
          await adminPage.setInterceptor(null, null);
        }

        // Retry Step 1 -> idempotent replay returns same NLD- without duplicate!
        await adminPage.click('[data-testid="intake-step1-retry-btn"]');
        await adminPage.waitForSelector('[data-testid="intake-profile-created-banner"]');
        const banner1 = await adminPage.textContent('[data-testid="intake-profile-created-banner"]');
        const nldMatch = banner1.match(/NLD-\d+/);
        assert.ok(nldMatch, `Missing NLD- after Step 1 replay: ${banner1}`);
        const idemNld = nldMatch[0];

        // Proceed to Step 2 and drop Step 2 POST response AFTER server commit!
        await adminPage.click('[data-testid="intake-continue-step2-btn"]');
        await adminPage.waitForSelector('[data-testid="intake-step-2"]');
        await adminPage.selectOption('[data-testid="intake-step2-project"]', PRJ_A);
        await adminPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);
        await adminPage.selectOption('[data-testid="intake-step2-provider"]', "hrp");
        await adminPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_PM_A);
        await adminPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");

        await adminPage.setInterceptor(
          [{ urlPattern: "*/api/direct-entry/worker-profiles/*/projects", requestStage: "Response" }],
          async (params) => {
            if (!step2Dropped && params.request?.method === "POST") {
              step2Dropped = true;
              await adminPage.send("Fetch.failRequest", {
                requestId: params.requestId,
                errorReason: "ConnectionClosed",
              });
              return;
            }
            await adminPage.send("Fetch.continueResponse", { requestId: params.requestId }).catch(() => {});
          },
        );
        try {
          await adminPage.click('[data-testid="intake-step2-submit-btn"]');
          await adminPage.waitForSelector('[data-testid="intake-step2-error"]');
          const err2 = await adminPage.textContent('[data-testid="intake-step2-error"]');
          assert.ok(err2.includes("Đang kiểm tra kết quả lưu"), `Expected indeterminate copy on Step 2: ${err2}`);
        } finally {
          await adminPage.setInterceptor(null, null);
        }

        // Retry Step 2 -> replays ONLY Step 2 keeping the exact same NLD-!
        await adminPage.click('[data-testid="intake-step2-retry-btn"]');
        await adminPage.waitForSelector('[data-testid="intake-step2-success"]');
        const step2Ok = await adminPage.textContent('[data-testid="intake-step2-success"]');
        assert.ok(step2Ok.includes(idemNld), "Step 2 replay must keep exact NLD-");
      });

      const { rows: [dbCheck] } = await pool.query(
        `select count(distinct wp.worker_id)::int as profiles,
                count(distinct e.entry_id)::int as episodes
           from public.worker_profiles wp
           left join public.direct_entries e on e.worker_id = wp.worker_id and e.voided_at is null
          where wp.national_id_normalized = $1`,
        [IDEM_CCCD],
      );
      assert.equal(dbCheck.profiles, 1, "Must have strictly 1 worker_profile after Step 1 replay");
      assert.equal(dbCheck.episodes, 1, "Must have strictly 1 episode after Step 2 replay");
      return `step1Drop=${step1Dropped}, step2Drop=${step2Dropped}, DB profiles=1 episodes=1`;
    });

    // =========================================================================
    // PART 3: Cross-Project Transfer, PM Deep-Link, Offboarding, Reporting,
    //         Attendance #75, Holds, Rút trùng (S3-01..S3-09 + Extra)
    // =========================================================================

    let epTransferBId = "";
    let hiredBeforeS3 = 0;

    await recordCase("S3-01", "Attach B while A is ON -> Đang làm · Chờ xác nhận, +0 hire, PM bell + cron webhook (0 CCCD)", async () => {
      const ovBefore = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovBefore.status, 200);
      hiredBeforeS3 = ovBefore.json.data.kpi.hired_in_period_count;

      // PM_B looks up wTransfer by CCCD in Step 1 -> "Dùng hồ sơ này" -> attaches to PRJ_B while epTransferA is ON at PRJ_A
      await pmBPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmBPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await pmBPage.fill('[data-testid="intake-cccd-input"]', S3_CCCD);
      await pmBPage.waitForSelector('[data-testid="intake-use-existing-btn"]');
      await pmBPage.click('[data-testid="intake-use-existing-btn"]');
      await pmBPage.waitForSelector('[data-testid="intake-step-2"]');
      await pmBPage.selectOption('[data-testid="intake-step2-project"]', PRJ_B);
      await pmBPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);
      await pmBPage.selectOption('[data-testid="intake-step2-provider"]', "hrp");
      await pmBPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_B);
      await pmBPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");
      await pmBPage.click('[data-testid="intake-step2-submit-btn"]');
      await pmBPage.waitForSelector('[data-testid="intake-step2-success"]');
      const s3Ok = await pmBPage.textContent('[data-testid="intake-step2-success"]');
      assert.ok(s3Ok.includes("Đang làm · Chờ xác nhận"), `Expected transfer pending label: ${s3Ok}`);
      await snap(pmBPage, "05-desktop-step2-transfer-pending.png");

      const { rows: [bRow] } = await pool.query(
        "select entry_id::text, intake_confirmation_status from public.direct_entries where worker_id = $1::uuid and project_id = $2",
        [wTransfer.workerId, PRJ_B],
      );
      epTransferBId = bRow.entry_id;
      assert.equal(bRow.intake_confirmation_status, "PENDING");

      // Reporting overview: +0 hire while PENDING
      const ovDuring = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovDuring.status, 200);
      assertAndroidOverviewInvariants(ovDuring.json.data, "s3_01_pending");
      assert.equal(ovDuring.json.data.kpi.hired_in_period_count, hiredBeforeS3, "PENDING transfer must credit +0 hire");

      // Trigger real cron endpoint -> delivers to mock HRP webhook with ZERO raw CCCD!
      const cronRes = await fetch(`${nextServer.baseUrl}/api/cron/worker-identity`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cron-secret": CRON_SECRET,
        },
        body: JSON.stringify({ as_of_date: TODAY_VN, limit: 50 }),
      });
      assert.equal(cronRes.status, 200);
      const cronJson = await cronRes.json();
      assert.equal(cronJson.ok, true);
      assert.ok(cronJson.delivery.delivered >= 1, `Expected webhook delivery >= 1: ${JSON.stringify(cronJson)}`);
      assert.ok(webhookMock.deliveries.length >= 1, "Mock webhook must receive transfer alert");
      for (const d of webhookMock.deliveries) {
        assert.ok(!d.rawText.includes(S3_CCCD), "Outbound webhook MUST contain zero raw CCCD");
      }
      return `entryB=${epTransferBId} PENDING, +0 hire, webhook delivered=${cronJson.delivery.delivered} (0 CCCD)`;
    });

    const deepLinkPath = `/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epTransferA.entry_id}`;
    const pmADeepPage = await browser.newPage({ width: 1440, height: 900 });

    await recordCase("S3-02/03", "Unauthenticated PM deep-link -> /login?next=... -> exact 1 row -> F5 preserves -> Back clears", async () => {
      // Unauthenticated open of deep-link -> redirects to /login?next=...
      await pmADeepPage.goto(`${nextServer.baseUrl}${deepLinkPath}`);
      await pmADeepPage.waitForSelector("#login-email");
      const loginUrl = await pmADeepPage.url();
      assert.ok(loginUrl.includes("/login") && loginUrl.includes("entry_id"), `Expected preserved next URL, got ${loginUrl}`);

      // Login as PM_A -> lands on exact filtered 1 row/card entryA
      await pmADeepPage.loginViaUi(PM_A.email, PASSWORD, `entry_id=${epTransferA.entry_id}`);
      await pmADeepPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      const rowCountBeforeF5 = await pmADeepPage.evaluate(() => document.querySelectorAll("tbody tr").length);
      assert.equal(rowCountBeforeF5, 1, `Expected exact 1 focused row, got ${rowCountBeforeF5}`);

      // Verify PM transfer bell shows unread badge & open dropdown (Radix opens on pointerdown!)
      await pmADeepPage.waitForSelector('[data-testid="transfer-notifications-trigger"]');
      await pmADeepPage.waitForSelector('[data-testid="transfer-notifications-badge"]');
      await pmADeepPage.mouseClick('[data-testid="transfer-notifications-trigger"]');
      await pmADeepPage.waitForSelector('[data-testid="transfer-notifications-menu"]');
      desktopLayouts.push(await pmADeepPage.measureOverflow("desktop:/direct-entry/workers-deeplink"));
      await snap(pmADeepPage, "06-desktop-pm-bell-deeplink-cho-nghi.png");
      // Click PM transfer notification item (Radix DropdownMenu.Item selects via mouseClick) -> opens Tab 1 filtered to exact source entry_id
      const notifRes = await pmADeepPage.browserFetchJson("/api/direct-entry/worker-profiles/notifications");
      assert.equal(notifRes.status, 200);
      const targetNotif = (notifRes.json?.items ?? []).find((it) =>
        typeof it.deep_link_path === "string" && it.deep_link_path.includes(epTransferA.entry_id),
      );
      assert.ok(targetNotif, `Expected transfer notification for ${epTransferA.entry_id}`);
      await pmADeepPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=managed&tab=profiles`);
      await pmADeepPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      await pmADeepPage.waitForSelector('[data-testid="transfer-notifications-badge"]');
      await pmADeepPage.mouseClick('[data-testid="transfer-notifications-trigger"]');
      const notifSel = `[data-testid="transfer-notification-item-${targetNotif.notification_id}"]`;
      await pmADeepPage.waitFor(
        (sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top > 30 && r.bottom < window.innerHeight;
        },
        notifSel,
        { label: "positioned transfer notification item" },
      );
      await sleep(150);
      await pmADeepPage.mouseClick(notifSel);
      await pmADeepPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      assert.ok((await pmADeepPage.url()).includes(`entry_id=${epTransferA.entry_id}`), "Bell notification must navigate to source entry_id");
      assert.equal(
        await pmADeepPage.evaluate(() => document.querySelector('[data-testid="workers-page-tab-workers"]')?.getAttribute("aria-selected")),
        "true",
        "Bell notification deep-link must open Tab 1 (Đợt làm việc)",
      );
      assert.ok(
        (await pmADeepPage.textContent('[data-testid="workers-page-tab-workers"]')).includes("Đợt làm việc"),
        "Tab 1 label must be Đợt làm việc",
      );
      assert.equal(await pmADeepPage.evaluate(() => document.querySelectorAll("tbody tr").length), 1);

      // F5 reload preserves exact row & filter
      await pmADeepPage.reload();
      await pmADeepPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      const rowCountAfterF5 = await pmADeepPage.evaluate(() => document.querySelectorAll("tbody tr").length);
      assert.equal(rowCountAfterF5, 1, "F5 reload must preserve exact 1 focused row");
      assert.ok((await pmADeepPage.url()).includes(`entry_id=${epTransferA.entry_id}`));

      // Browser Back from deep-link to unfiltered /direct-entry/workers?scope=managed clears filter cleanly (P1 #3!)
      await pmADeepPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=managed`);
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      await pmADeepPage.evaluate((target) => {
        window.history.pushState({}, "", target);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, deepLinkPath);
      await pmADeepPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      await pmADeepPage.goBack();
      await pmADeepPage.waitFor(
        () => !document.querySelector('[data-testid="worker-entry-focus-banner"]') && !location.search.includes("entry_id="),
        undefined,
        { label: "Browser Back clears entry_id filter" },
      );
      // Re-open deep-link for S3-05
      await pmADeepPage.goto(`${nextServer.baseUrl}${deepLinkPath}`);
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      return "login?next roundtrip=OK, rows=1, F5=preserved, Back=cleared, PM bell unread=OK";
    });

    await recordCase("S3-04", "Offboarding AuthZ: PM_B & revoked PM_A -> 403; active PM_A_new -> 200", async () => {
      // PM_B attempts to offboard PRJ_A entry -> 403
      const pmBAttempt = await pmBPage.browserFetchJson(
        `/api/direct-entry/entries/${epAuthzA.entry_id}/privileged-edit`,
        {
          method: "POST",
          headers: { "idempotency-key": nextKey("s304_pmb") },
          body: {
            expected_entry_version: 1,
            patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "Unauthorized PM_B" } },
            reason: "PM_B attempt",
          },
        },
      );
      assert.equal(pmBAttempt.status, 403, `PM_B must receive 403, got ${pmBAttempt.status}`);

      // Revoke PM_A on PRJ_A & assign PM_A_new -> revoked PM_A gets 403, PM_A_new gets 200!
      await pool.query(
        `update public.direct_entry_project_manager_assignments
            set is_current = false, valid_to = $2::date, revoked_at = now()
          where project_id = $1 and manager_recruiter_id = $3::uuid and is_current = true`,
        [PRJ_A, YESTERDAY_VN, REC_PM_A],
      );
      await pool.query(
        `insert into public.direct_entry_project_manager_assignments
           (project_id, manager_recruiter_id, is_current, valid_from)
         values ($1, $2::uuid, true, $3::date)`,
        [PRJ_A, REC_PM_A_NEW, TODAY_VN],
      );

      const pmANewPage = await browser.newPage({ width: 1440, height: 900 });
      try {
        const revokedAttempt = await pmAPage.browserFetchJson(
          `/api/direct-entry/entries/${epAuthzA.entry_id}/privileged-edit`,
          {
            method: "POST",
            headers: { "idempotency-key": nextKey("s304_revoked") },
            body: {
              expected_entry_version: 1,
              patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "Revoked PM_A" } },
              reason: "Revoked PM_A attempt",
            },
          },
        );
        assert.equal(revokedAttempt.status, 403, `Revoked PM_A must receive 403, got ${revokedAttempt.status}`);

        await pmANewPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry%2Fworkers`);
        await pmANewPage.loginViaUi(PM_A_NEW.email);
        const pmANewOk = await pmANewPage.browserFetchJson(
          `/api/direct-entry/entries/${epAuthzA.entry_id}/privileged-edit`,
          {
            method: "POST",
            headers: { "idempotency-key": nextKey("s304_pmanew") },
            body: {
              expected_entry_version: 1,
              patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "PM_A_new offboard" } },
              reason: "PM_A_new authorized",
            },
          },
        );
        assert.equal(pmANewOk.status, 200, `PM_A_new must receive 200, got ${pmANewOk.status}`);
      } finally {
        await pmANewPage.close();
        // Restore PM_A assignment on PRJ_A so S3-05 UI click works as PM_A
        await pool.query(
          `delete from public.direct_entry_project_manager_assignments
            where project_id = $1 and manager_recruiter_id = $2::uuid`,
          [PRJ_A, REC_PM_A_NEW],
        );
        await pool.query(
          `update public.direct_entry_project_manager_assignments
              set is_current = true, valid_to = null, revoked_at = null
            where project_id = $1 and manager_recruiter_id = $2::uuid`,
          [PRJ_A, REC_PM_A],
        );
      }
      return "PM_B=403, revoked PM_A=403, active PM_A_new=200";
    });

    await recordCase("S3-05", "Quick-offboard A -> auto-confirms B -> +1 hire credited", async () => {
      await pmADeepPage.click('[data-testid="worker-quick-offboarding-start"]');
      await pmADeepPage.waitForSelector('tbody tr input[type="checkbox"]');
      await pmADeepPage.click('tbody tr input[type="checkbox"]');
      await pmADeepPage.click('[data-testid="worker-quick-offboarding-submit"]');
      await pmADeepPage.waitForSelector("#worker-quick-offboarding-reason");
      await pmADeepPage.fill("#worker-quick-offboarding-reason", "NLĐ đã sang Dự Án B");
      await pmADeepPage.clickButtonByText("Xác nhận cho nghỉ", '[role="dialog"]');
      await pmADeepPage.waitForText("Đã nghỉ", '[data-testid="worker-row-status-group"]');

      const stA = await readEntryState(epTransferA.entry_id);
      const stB = await readEntryState(epTransferBId);
      assert.equal(stA.latest_status, "OFF");
      assert.equal(stB.intake_confirmation_status, "CONFIRMED");
      assert.ok(stB.intake_confirmed_at);

      // Verify UI shows "Đã xác nhận" for entryB
      await pmBPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=managed&project_id=${PRJ_B}&entry_id=${epTransferBId}`);
      await pmBPage.waitForText("Đã xác nhận", '[data-testid="worker-row-status-group"]');

      const ovAfter = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovAfter.status, 200);
      assertAndroidOverviewInvariants(ovAfter.json.data, "s3_05_confirmed");
      assert.equal(ovAfter.json.data.kpi.hired_in_period_count, hiredBeforeS3 + 1, "Confirmed B must credit +1 hire");
      return `entryA=OFF, entryB=CONFIRMED (Đã xác nhận), hires ${hiredBeforeS3}->${hiredBeforeS3 + 1}`;
    });

    await recordCase("S3-06/07", "Future leave date rejected & cross-month transfer credits confirmed month (+1) not start month (0)", async () => {
      // S3-06: Future leave date rejected by live API
      const futRes = await pmAPage.browserFetchJson(
        `/api/direct-entry/entries/${epConflictA.entry_id}/privileged-edit`,
        {
          method: "POST",
          headers: { "idempotency-key": nextKey("s306_fut") },
          body: {
            expected_entry_version: 1,
            patch: { employment_status: { status: "OFF", effective_date: FUTURE_3D_VN, leave_reason: "Ngày nghỉ tương lai" } },
            reason: "Test future date",
          },
        },
      );
      assert.equal(futRes.status, 400, `Future leave date must be rejected (400), got ${futRes.status}`);

      // S3-07: Cross-month transfer (prev month first_work_date, confirmed in current month)
      const wHist = await seedWorkerProfile({ cccd: "001307000001", displayName: "Báo Cáo Baseline Tháng Trước" });
      await seedAttachProject({ workerId: wHist.workerId, projectId: PRJ_RPT_B, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_RPT_VND });

      const wCross = await seedWorkerProfile({ cccd: "001307000002", displayName: "Báo Cáo Chuyển Tháng S307" });
      const aCross = await seedAttachProject({ workerId: wCross.workerId, projectId: PRJ_RPT_A, firstWorkDate: PREV_MONTH_A_START, recruiterId: REC_RPT_A });
      const bCross = await seedAttachProject({ workerId: wCross.workerId, projectId: PRJ_RPT_B, firstWorkDate: PREV_MONTH_TRANSFER_DATE, recruiterId: REC_RPT_VND });
      assert.equal(bCross.intake_confirmation_status, "PENDING");

      const prevBefore = await adminPage.browserFetchJson(`/api/reporting/overview?from=${PREV_MONTH_START}&to=${PREV_MONTH_END}&provider=vendor`);
      const curBefore = await adminPage.browserFetchJson(`/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`);
      assert.equal(prevBefore.json.data.kpi.hired_in_period_count, 1);
      assert.equal(curBefore.json.data.kpi.hired_in_period_count, 0);

      // Offboard A today (current month) -> B auto-confirms in current month
      const offCross = await adminPage.browserFetchJson(
        `/api/direct-entry/entries/${aCross.entry_id}/privileged-edit`,
        {
          method: "POST",
          headers: { "idempotency-key": nextKey("s307_off") },
          body: {
            expected_entry_version: 1,
            patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "Chuyển tháng" } },
            reason: "Offboard cross month",
          },
        },
      );
      assert.equal(offCross.status, 200);

      const prevAfter = await adminPage.browserFetchJson(`/api/reporting/overview?from=${PREV_MONTH_START}&to=${PREV_MONTH_END}&provider=vendor`);
      const curAfter = await adminPage.browserFetchJson(`/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`);
      assertAndroidOverviewInvariants(prevAfter.json.data, "s307_prev_after");
      assertAndroidOverviewInvariants(curAfter.json.data, "s307_cur_after");
      assert.equal(prevAfter.json.data.kpi.hired_in_period_count, 1, "Start month (prev) stays +0 for confirmed cross-month B");
      assert.equal(curAfter.json.data.kpi.hired_in_period_count, 1, "Confirmed month (current) credits +1");
      return `futureLeave=400, prevMonth=${prevAfter.json.data.kpi.hired_in_period_count} (+0), curMonth=${curAfter.json.data.kpi.hired_in_period_count} (+1)`;
    });

    await recordCase("S3-08/09", "Stale deep-link shows Đã nghỉ status & 409 VERSION_CONFLICT handled cleanly", async () => {
      // S3-08: Stale deep-link after offboarding shows Đã nghỉ status (and no row offboard/already-off buttons)
      await pmADeepPage.reload();
      await pmADeepPage.waitForText("Đã nghỉ", '[data-testid="worker-row-status-group"]');
      const staleState = await pmADeepPage.evaluate(() => ({
        alreadyOffBtnCount: document.querySelectorAll('[data-testid="worker-row-already-off"]').length,
        hasActiveOffboardBtn: Boolean(document.querySelector('[data-testid="worker-row-offboard-btn"]')),
      }));
      assert.equal(staleState.alreadyOffBtnCount, 0);
      assert.equal(staleState.hasActiveOffboardBtn, false);

      // S3-09: 409 VERSION_CONFLICT in Sửa thông tin (ProposeDrawer)
      await pmADeepPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epConflictA.entry_id}`,
      );
      await pmADeepPage.waitForSelector('[data-testid="worker-row-worker-code"]');
      await pmADeepPage.clickButtonByText("Sửa thông tin", "tbody tr");
      await pmADeepPage.waitForSelector("#worker-target-status");
      await pmADeepPage.selectOption("#worker-target-status", "OFF");
      await pmADeepPage.waitForSelector("#worker-leave-reason");
      await pmADeepPage.fill("#worker-leave-reason", "Cho nghỉ kiểm tra OCC");

      // Concurrently bump version on epConflictA via Ops_Admin before PM_A submits
      const bump = await adminPage.browserFetchJson(
        `/api/direct-entry/entries/${epConflictA.entry_id}/privileged-edit`,
        {
          method: "POST",
          headers: { "idempotency-key": nextKey("s309_bump") },
          body: {
            expected_entry_version: 1,
            patch: { first_work_date: TWO_DAYS_AGO_VN },
            reason: "Simulate OCC conflict",
          },
        },
      );
      assert.equal(bump.status, 200, `bump failed: ${bump.text}`);

      await pmADeepPage.clickButtonByText("Lưu chỉnh sửa trực tiếp", '[role="dialog"]');
      await pmADeepPage.waitForText("Dữ liệu đã thay đổi ở nơi khác", '[role="alert"]');
      return "stale-link=Đã nghỉ, 409 VERSION_CONFLICT handled cleanly";
    });

    await recordCase("EXTRA-B-WORKED-OFF", "B worked then went OFF before A leaves -> +1 hire while staying OFF", async () => {
      const wOff = await seedWorkerProfile({ cccd: "001620000001", displayName: "B Nghỉ Trước A P6" });
      const aOff = await seedAttachProject({ workerId: wOff.workerId, projectId: PRJ_RPT_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_RPT_A });
      const bOff = await seedAttachProject({ workerId: wOff.workerId, projectId: PRJ_RPT_B, firstWorkDate: TODAY_VN, recruiterId: REC_RPT_VND });

      const offB = await adminPage.browserFetchJson(`/api/direct-entry/entries/${bOff.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("ext_off_b") },
        body: {
          expected_entry_version: 1,
          patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "Nghỉ sớm ở B" } },
          reason: "B off before A",
        },
      });
      assert.equal(offB.status, 200);

      const mid = await adminPage.browserFetchJson(`/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`);
      assert.equal(mid.json.data.kpi.hired_in_period_count, 1, "OFF + PENDING B stays +0 before A leaves");

      const offA = await adminPage.browserFetchJson(`/api/direct-entry/entries/${aOff.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("ext_off_a") },
        body: {
          expected_entry_version: 1,
          patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "A nghỉ" } },
          reason: "A off",
        },
      });
      assert.equal(offA.status, 200);

      const stBFinal = await readEntryState(bOff.entry_id);
      assert.equal(stBFinal.intake_confirmation_status, "CONFIRMED");
      assert.equal(stBFinal.latest_status, "OFF");

      const after = await adminPage.browserFetchJson(`/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`);
      assertAndroidOverviewInvariants(after.json.data, "extra_b_worked_off");
      assert.equal(after.json.data.kpi.hired_in_period_count, 2, "Worked-then-OFF B credits +1 while staying OFF");
      return "B=CONFIRMED+OFF, vendor hires 1->2";
    });

    await recordCase("EXTRA-B-VOIDED", "B voided before A leaves -> stays +0 hire after A leaves", async () => {
      const wVoid = await seedWorkerProfile({ cccd: "001620000002", displayName: "B Bị Hủy Trước A P6" });
      const aVoid = await seedAttachProject({ workerId: wVoid.workerId, projectId: PRJ_RPT_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_RPT_A });
      const bVoid = await seedAttachProject({ actor: OPS_ADMIN_2, workerId: wVoid.workerId, projectId: PRJ_RPT_B, firstWorkDate: TODAY_VN, recruiterId: REC_RPT_VND });

      const voidCr = await mustRpc("direct_entry_create_change_request", {
        p_auth_subject: OPS_ADMIN_2.auth,
        p_app_user_id: OPS_ADMIN_2.app,
        p_items: [{ entry_id: bVoid.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }],
        p_reason: "Hủy nhầm đợt B",
        p_idempotency_key: nextKey("void_b_cr"),
      });
      await mustRpc("direct_entry_approve_change_request", {
        p_auth_subject: OPS_ADMIN.auth,
        p_app_user_id: OPS_ADMIN.app,
        p_request_id: voidCr.request_id,
        p_expected_version: 1,
        p_reason: "Duyệt hủy đợt B",
        p_idempotency_key: nextKey("void_b_app"),
      });

      const offA = await adminPage.browserFetchJson(`/api/direct-entry/entries/${aVoid.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("void_off_a") },
        body: {
          expected_entry_version: 1,
          patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "A nghỉ sau khi B hủy" } },
          reason: "A off after B void",
        },
      });
      assert.equal(offA.status, 200);

      const after = await adminPage.browserFetchJson(`/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`);
      assertAndroidOverviewInvariants(after.json.data, "extra_b_voided");
      assert.equal(after.json.data.kpi.hired_in_period_count, 2, "Voided B must contribute +0 hire");
      return "voided B stays +0 (vendor hires=2)";
    });

    await recordCase("EXTRA-ABC-HOLD", "A/B/C hold: CONFIRMED_TARGET blocked while ON, KEPT_PENDING stays OPEN, ASSIGN_SOURCE -> PM A notified -> offboard A confirms C (+1 hire)", async () => {
      const prjCHiresFrom = (ovRes) =>
        ovRes.json.data.breakdowns.by_project.find((p) => p.project_id === PRJ_C)?.count ?? 0;

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=review-holds`);
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      const holdItemSel = `[data-testid="worker-review-hold-item-${epHoldC.reconciliation_hold_id}"]`;
      await adminPage.waitForSelector(holdItemSel);
      await adminPage.click(`[data-testid="worker-review-hold-resolve-btn-${epHoldC.reconciliation_hold_id}"]`);
      await adminPage.waitForSelector('[data-testid="worker-review-hold-resolve-dialog"]');

      // 1) Assert "Xác nhận tiếp nhận" option is disabled while A & B are ON + direct POST returns 409 REVIEW_HOLD_SOURCE_STILL_ACTIVE
      const confirmDisabledState = await adminPage.evaluate(() => {
        const opt = document.querySelector(
          '[data-testid="worker-review-hold-resolution-select"] option[value="CONFIRMED_TARGET"]',
        );
        const hint = document.querySelector('[data-testid="worker-review-hold-confirm-disabled-hint"]');
        return {
          exists: Boolean(opt),
          disabled: Boolean(opt?.disabled),
          label: opt?.textContent?.trim() ?? "",
          hintText: hint?.textContent?.trim() ?? "",
        };
      });
      assert.equal(confirmDisabledState.exists, true, "CONFIRMED_TARGET option must exist");
      assert.equal(confirmDisabledState.disabled, true, "CONFIRMED_TARGET option must be disabled while A & B are ON");
      assert.equal(confirmDisabledState.label, "Xác nhận tiếp nhận");
      assert.ok(confirmDisabledState.hintText.includes("Còn đợt nguồn đang làm"), `Unexpected disabled hint: ${confirmDisabledState.hintText}`);

      const directEarlyConfirm = await adminPage.browserFetchJson(
        `/api/direct-entry/worker-profiles/review-holds/${epHoldC.reconciliation_hold_id}/resolve`,
        {
          method: "POST",
          body: {
            resolution: "CONFIRMED_TARGET",
            confirm_target_entry: true,
            note: "Thử xác nhận khi nguồn A/B còn ON",
          },
        },
      );
      assert.equal(directEarlyConfirm.status, 409, `Expected 409 on early CONFIRMED_TARGET, got ${directEarlyConfirm.status}`);
      assert.equal(directEarlyConfirm.json?.code, "REVIEW_HOLD_SOURCE_STILL_ACTIVE");

      // 2) Select KEPT_PENDING ("Giữ chờ xác nhận") with note -> hold remains OPEN with saved note
      const keptNote = "Chờ xác minh đợt nguồn A/B trước khi gắn";
      await adminPage.selectOption('[data-testid="worker-review-hold-resolution-select"]', "KEPT_PENDING");
      assert.equal(
        (await adminPage.textContent('[data-testid="worker-review-hold-submit"]')).trim(),
        "Giữ chờ xác nhận",
      );
      await adminPage.fill('[data-testid="worker-review-hold-note"]', keptNote);
      await adminPage.click('[data-testid="worker-review-hold-submit"]');
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-review-hold-resolve-dialog"]'),
        undefined,
        { label: "resolve dialog closed after KEPT_PENDING" },
      );
      await adminPage.waitForSelector(holdItemSel);
      const openNoteSel = `[data-testid="worker-review-hold-open-note-${epHoldC.reconciliation_hold_id}"]`;
      await adminPage.waitForText(keptNote, openNoteSel);

      // 3) Reopen dialog, select source A & click "Gắn đợt nguồn" (ASSIGN_SOURCE)
      const ovBefore = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovBefore.status, 200);
      const hiresCBefore = prjCHiresFrom(ovBefore);

      await adminPage.click(`[data-testid="worker-review-hold-resolve-btn-${epHoldC.reconciliation_hold_id}"]`);
      await adminPage.waitForSelector('[data-testid="worker-review-hold-resolve-dialog"]');
      await adminPage.selectOption('[data-testid="worker-review-hold-resolution-select"]', "ASSIGN_SOURCE");
      await adminPage.selectOption('[data-testid="worker-review-hold-source-select"]', epHoldA.entry_id);
      assert.equal(
        (await adminPage.textContent('[data-testid="worker-review-hold-submit"]')).trim(),
        "Gắn đợt nguồn",
      );
      await adminPage.fill('[data-testid="worker-review-hold-note"]', "Gắn nguồn Dự Án P6 A để PM A cho nghỉ");
      await adminPage.click('[data-testid="worker-review-hold-submit"]');
      await adminPage.waitFor(
        (sel) => !document.querySelector(sel),
        holdItemSel,
        { label: "assigned hold removed from OPEN list" },
      );
      await adminPage.selectOption('[data-testid="worker-review-holds-status-filter"]', "RESOLVED");
      await adminPage.waitForSelector(holdItemSel);
      await snap(adminPage, "07-desktop-review-holds-resolved.png");

      // C stays PENDING (+0 hire) linked to A, and PM of A is notified
      const stCMid = await readEntryState(epHoldC.entry_id);
      assert.equal(stCMid.intake_confirmation_status, "PENDING", "C must stay PENDING while assigned source A is ON");
      assert.equal(stCMid.transfer_source_entry_id, epHoldA.entry_id, "C must be linked to assigned source A");

      const ovMid = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovMid.status, 200);
      assertAndroidOverviewInvariants(ovMid.json.data, "extra_abc_assign_source");
      assert.equal(prjCHiresFrom(ovMid), hiresCBefore, "C must contribute +0 hire before source A offboards");

      const pmANotifs = await pmAPage.browserFetchJson(
        "/api/direct-entry/worker-profiles/notifications?include_resolved=false&limit=50",
      );
      assert.equal(pmANotifs.status, 200);
      const assignedAlert = (pmANotifs.json?.items ?? []).find(
        (item) => item.source_entry_id === epHoldA.entry_id && item.target_entry_id === epHoldC.entry_id,
      );
      assert.ok(assignedAlert, "PM of A must receive active transfer notification for assigned target C");

      // Offboard A -> C auto-confirms (CONFIRMED, +1 hire)
      const stABefore = await readEntryState(epHoldA.entry_id);
      const offA = await pmAPage.browserFetchJson(`/api/direct-entry/entries/${epHoldA.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("abc_off_a") },
        body: {
          expected_entry_version: stABefore.version,
          patch: { employment_status: { status: "OFF", effective_date: TODAY_VN, leave_reason: "PM A cho nghỉ sau khi gắn nguồn ABC" } },
          reason: "PM A offboard assigned source A",
        },
      });
      assert.equal(offA.status, 200, `PM A offboard of epHoldA failed: ${JSON.stringify(offA)}`);

      const stCFinal = await readEntryState(epHoldC.entry_id);
      assert.equal(stCFinal.intake_confirmation_status, "CONFIRMED", "C must auto-confirm once assigned source A goes OFF");

      const ovAfter = await adminPage.browserFetchJson(
        `/api/reporting/overview?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`,
      );
      assert.equal(ovAfter.status, 200);
      assertAndroidOverviewInvariants(ovAfter.json.data, "extra_abc_after_off_a");
      assert.equal(prjCHiresFrom(ovAfter), hiresCBefore + 1, "C must credit +1 hire once source A offboards");

      return `earlyConfirm=409(REVIEW_HOLD_SOURCE_STILL_ACTIVE), KEPT_PENDING=OPEN+note, ASSIGN_SOURCE=A(PM_A notified, C=PENDING +0), offboardA->C=CONFIRMED(PRJ_C hires ${hiresCBefore}->${hiresCBefore + 1})`;
    });

    await recordCase("EXTRA-CCCD-OUTSIDE-URL", "Main /direct-entry/workers search resolves 12-digit CCCD via POST JSON + worker_id (0 raw CCCD in GET URLs)", async () => {
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all`);
      await adminPage.waitForText("Tổng số NLĐ:", '[data-testid="worker-filter-summary"]');
      adminPage.clearNetworkRequests();

      const mainSearchSel = 'input[type="search"]:not([data-testid="root-profile-search-input"])';
      await adminPage.fill(mainSearchSel, LEAD_ZERO_CCCD);
      await adminPage.waitForText(wLead.workerCode, '[data-testid="worker-cccd-search-match"]');
      await adminPage.waitForText("Tổng số NLĐ:", '[data-testid="worker-filter-summary"]');
      await adminPage.waitForText(wLead.workerCode, "table");

      const reqs = adminPage.getNetworkRequests();
      const workerGets = reqs.filter((r) => r.method === "GET" && r.url.includes("/api/direct-entry/workers"));
      const leakedGets = workerGets.filter((r) => {
        let decoded = r.url;
        try {
          decoded = decodeURIComponent(r.url);
        } catch {
          // keep raw URL
        }
        return r.url.includes(LEAD_ZERO_CCCD) || decoded.includes(LEAD_ZERO_CCCD);
      });
      assert.deepEqual(leakedGets, [], `Raw 12-digit CCCD leaked into GET /api/direct-entry/workers URL(s): ${JSON.stringify(leakedGets)}`);

      const postSearches = reqs.filter(
        (r) =>
          r.method === "POST" &&
          r.url.includes("/api/direct-entry/worker-profiles/search") &&
          typeof r.postData === "string" &&
          r.postData.includes(LEAD_ZERO_CCCD),
      );
      assert.ok(postSearches.length >= 1, "Expected POST /api/direct-entry/worker-profiles/search carrying CCCD in JSON body");

      const workerIdGets = workerGets.filter((r) => r.url.includes(`worker_id=${wLead.workerId}`));
      assert.ok(workerIdGets.length >= 1, `Expected GET /api/direct-entry/workers?...&worker_id=${wLead.workerId}`);

      const currentUrl = await adminPage.url();
      assert.equal(currentUrl.includes(LEAD_ZERO_CCCD), false, `Browser address bar must not contain raw CCCD: ${currentUrl}`);

      return `POST search=${postSearches.length}, GET worker_id=${workerIdGets.length}, leakedGETs=0, displayed=${wLead.workerCode}`;
    });

    await recordCase("EXTRA-ATTENDANCE-75", "Attendance #75 mid-shift transfer via live Next.js worker host + PG18", async () => {
      // Login as Worker_Account on PUBLIC_JOBS_PREVIEW_HOST (http://localhost:<port>)
      const loginRes = await fetch(`${nextServer.workerBaseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: nextServer.workerBaseUrl,
        },
        body: JSON.stringify({
          email: WORKER_ACC_CCCD,
          password: PASSWORD,
          login_mode: "worker",
        }),
      });
      assert.equal(loginRes.status, 200, `Worker login failed: ${await loginRes.clone().text()}`);
      const setCookies = loginRes.headers.getSetCookie?.() ?? [];
      const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
      assert.ok(cookieHeader.length > 0, "Worker login must issue session cookies");

      async function workerPunch(metadata) {
        const form = new FormData();
        form.append("metadata", JSON.stringify(metadata));
        form.append("photo", new File([VALID_JPEG], "punch.jpg", { type: "image/jpeg" }));
        const res = await fetch(`${nextServer.workerBaseUrl}/api/worker/attendance/punch`, {
          method: "POST",
          headers: { origin: nextServer.workerBaseUrl, cookie: cookieHeader },
          body: form,
        });
        return { status: res.status, body: await res.json() };
      }

      const nowIso = async () => {
        const { rows: [r] } = await pool.query("select pg_catalog.clock_timestamp() as ts");
        return new Date(r.ts).toISOString();
      };

      // 1) Check-in at PRJ_A
      const ciA = await workerPunch({
        client_request_id: nextUuid(),
        punch_type: "CHECK_IN",
        entry_id: epLockedA.entry_id,
        latitude: SITE_A.lat,
        longitude: SITE_A.lon,
        accuracy_meters: 10,
        gps_captured_at: await nowIso(),
      });
      assert.equal(ciA.status, 200, `Check-in A failed: ${JSON.stringify(ciA)}`);
      const checkinAId = ciA.body.event_id;

      // 2) Transfer worker to PRJ_B (ON+PENDING) and unrelated PRJ_C
      const epLockedB = await seedAttachProject({
        workerId: wLockedAtt.workerId,
        projectId: PRJ_B,
        firstWorkDate: TODAY_VN,
        recruiterId: REC_PM_B,
      });
      const epLockedC = await seedAttachProject({
        workerId: wLockedAtt.workerId,
        projectId: PRJ_C,
        firstWorkDate: TODAY_VN,
        recruiterId: REC_PM_C,
      });

      // 3) GET /api/worker/attendance/context
      const ctxRes = await fetch(`${nextServer.workerBaseUrl}/api/worker/attendance/context`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(ctxRes.status, 200);
      const ctxBody = await ctxRes.json();
      assert.equal(ctxBody.open_shift, null);
      assert.equal(ctxBody.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
      assert.deepEqual(ctxBody.eligible_episodes.map((e) => e.entry_id), [epLockedB.entry_id]);
      assert.equal(
        ctxBody.ineligible_episodes.find((e) => e.entry_id === epLockedC.entry_id)?.reason,
        "OPEN_SHIFT_PROJECT_MISMATCH",
      );

      // 4) Out-of-radius GPS failure at B leaves A's shift OPEN
      const badGps = await workerPunch({
        client_request_id: nextUuid(),
        punch_type: "CHECK_IN",
        entry_id: epLockedB.entry_id,
        latitude: SITE_A.lat,
        longitude: SITE_A.lon,
        accuracy_meters: 10,
        gps_captured_at: await nowIso(),
      });
      assert.equal(badGps.status, 400);
      assert.equal(badGps.body.code, "WORKER_ATTENDANCE_OUT_OF_RADIUS");

      // 5) Unrelated Project C blocked (409)
      const blockC = await workerPunch({
        client_request_id: nextUuid(),
        punch_type: "CHECK_IN",
        entry_id: epLockedC.entry_id,
        latitude: SITE_C.lat,
        longitude: SITE_C.lon,
        accuracy_meters: 10,
        gps_captured_at: await nowIso(),
      });
      assert.equal(blockC.status, 409);

      // 6) Valid punch at B closes A's shift atomically (PROJECT_CHANGED_MID_SHIFT) while A stays ON
      const ciB = await workerPunch({
        client_request_id: nextUuid(),
        punch_type: "CHECK_IN",
        entry_id: epLockedB.entry_id,
        latitude: SITE_B.lat,
        longitude: SITE_B.lon,
        accuracy_meters: 10,
        gps_captured_at: await nowIso(),
      });
      assert.equal(ciB.status, 200, `Check-in B failed: ${JSON.stringify(ciB)}`);
      const { rows: [evB] } = await pool.query(
        "select auto_closed_prior_checkin_id::text, auto_closed_prior_reason from public.worker_attendance_events where event_id = $1::uuid",
        [ciB.body.event_id],
      );
      assert.equal(evB.auto_closed_prior_checkin_id, checkinAId);
      assert.equal(evB.auto_closed_prior_reason, "PROJECT_CHANGED_MID_SHIFT");
      assert.equal((await readEntryState(epLockedA.entry_id)).latest_status, "ON", "A employment_status MUST stay ON");
      return `checkinA=${checkinAId} auto-closed by checkinB=${ciB.body.event_id}, A stays ON, C=409, badGPS=400`;
    });

    // =========================================================================
    // PART 3B: PR #87 UAT Hotfix Browser Acceptance (30/30 suite)
    // =========================================================================

    await recordCase("HOTFIX-HOLD-PAGINATION-MERGE", "55 OPEN holds pagination (1-50/55 -> 51-55/55), clean VN summary, partial legacy merge keeps OPEN (0 links) -> prefilled USE_EXISTING closes RESOLVED + 2 VERIFIED account links + 55->54", async () => {
      async function seedLegacyUnlinkedEntry({
        cccd,
        projectId,
        firstWorkDate,
        employeeCode,
        displayName,
        dob = "1994-09-07",
        gender = "FEMALE",
        phone = "0905559001",
        address = "12 Lý Thường Kiệt, Hà Nội",
        issuedAt = "2021-07-09",
        issuedPlace = "Cục CS QLHC",
        status = "ON",
        leaveDate = null,
        createdAt = null,
      }) {
        const candId = nextUuid();
        const subId = nextUuid();
        const entryId = nextUuid();
        const reasonId = nextUuid();
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
          await tx.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at) values ($1::uuid, $2::uuid, 'SUBMITTED', coalesce($3::timestamptz, now()))",
            [subId, OPS_ADMIN.app, createdAt],
          );
          await tx.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id,
               project_id, first_work_date, employee_code, worker_details,
               recruiter_id, team_id, provider_type, labor_type, version,
               intake_confirmation_status, intake_confirmed_at, created_at, updated_at
             ) values (
               $1::uuid, $2::uuid, $3::uuid, $4::uuid,
               $5, $6::date, $7, $8::jsonb,
               $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1,
               'CONFIRMED', coalesce($11::timestamptz, now()), coalesce($11::timestamptz, now()), coalesce($11::timestamptz, now())
             )`,
            [
              entryId,
              subId,
              candId,
              OPS_ADMIN.app,
              projectId,
              firstWorkDate,
              employeeCode,
              JSON.stringify({
                display_name: displayName,
                national_id: { state: "provided", value: cccd },
                date_of_birth: dob ? { state: "provided", value: dob } : { state: "omitted" },
                gender: gender ? { state: "provided", value: gender } : { state: "omitted" },
                phone: phone ? { state: "provided", value: phone } : { state: "omitted" },
                address: address ? { state: "provided", value: address } : { state: "omitted" },
                national_id_issued_at: issuedAt ? { state: "provided", value: issuedAt } : { state: "omitted" },
                national_id_issued_place: issuedPlace ? { state: "provided", value: issuedPlace } : { state: "omitted" },
              }),
              REC_PM_A,
              TEAM_MAIN,
              createdAt,
            ],
          );
          await tx.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Seed hotfix legacy hold')",
            [reasonId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
             values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
            [entryId, firstWorkDate, OPS_ADMIN.app, reasonId],
          );
          if (status === "OFF") {
            const offDate = leaveDate ?? firstWorkDate;
            await tx.query(
              `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id, leave_date, leave_reason_text)
               values ($1::uuid, 'OFF', $2::date, 2, $3::uuid, $4::uuid, $2::date, 'Nghỉ việc trước khi hợp nhất')`,
              [entryId, offDate, OPS_ADMIN.app, reasonId],
            );
          }
          await tx.query("commit");
        } catch (err) {
          await tx.query("rollback").catch(() => {});
          throw err;
        } finally {
          tx.release();
        }
        return { entryId, employeeCode };
      }

      const { rows: [existingOpenRow] } = await pool.query(
        "select count(*)::int as cnt from public.worker_identity_review_holds where hold_status = 'OPEN'",
      );
      const targetTotalOpen = 55;
      const extraFillerCount = Math.max(0, targetTotalOpen - existingOpenRow.cnt - 1);

      // Seed filler OPEN holds older than our target legacy hold so target hold sits at the top of page 1
      for (let i = 0; i < extraFillerCount; i += 1) {
        const fillerCccd = `001955${String(100000 + i)}`;
        await pool.query(
          `insert into public.worker_identity_review_holds (
             national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
           ) values ($1, 'OPEN', 'LEGACY_MISSING_DOB', '{}'::uuid[], now() - ($2 || ' seconds')::interval)`,
          [fillerCccd, String(120 + i)],
        );
      }

      const MERGE_CCCD = "001555999001";
      // Seed an ACTIVE worker_accounts row for MERGE_CCCD to verify post-resolve atomic auto-link (0 while OPEN -> 2 VERIFIED once RESOLVED)
      const mergeAccountAuthId = nextUuid();
      const mergeAccountAppUserId = nextUuid();
      const mergeWorkerAccountId = nextUuid();
      const mergeLoginCode = `nld_${sha256(`e2e_merge_${MERGE_CCCD}`).slice(0, 32)}`;
      await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        mergeAccountAuthId,
        `${mergeLoginCode}@worker.hrpartner.local`,
      ]);
      await pool.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [mergeAccountAppUserId, mergeAccountAuthId, "Trần Thị Hợp Nhất Cũ"],
      );
      await pool.query(
        `insert into public.worker_accounts (
           worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
           app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
        [mergeWorkerAccountId, MERGE_CCCD, MERGE_CCCD.slice(-4), mergeLoginCode, mergeAccountAppUserId, "Trần Thị Hợp Nhất Cũ"],
      );

      const legEp1 = await seedLegacyUnlinkedEntry({
        cccd: MERGE_CCCD,
        projectId: PRJ_A,
        firstWorkDate: "2026-09-07",
        employeeCode: "hrp-2025-990001",
        displayName: "Trần Thị Hợp Nhất Cũ",
        dob: null,
        issuedPlace: null,
        phone: "0905559001",
        status: "ON",
        createdAt: "2026-09-07T02:00:00Z",
      });
      const legEp2 = await seedLegacyUnlinkedEntry({
        cccd: MERGE_CCCD,
        projectId: PRJ_B,
        firstWorkDate: "2026-07-09",
        employeeCode: "hrp-2025-990002",
        displayName: "Trần Thị Hợp Nhất Cũ B",
        dob: "1994-09-07",
        issuedPlace: "Cục CS QLHC Mới",
        phone: "0905559002",
        status: "OFF",
        leaveDate: "2026-09-07",
        createdAt: "2026-07-09T02:00:00Z",
      });
      const { rows: [mergeHoldRow] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid], now() + interval '15 seconds')
         returning hold_id::text`,
        [MERGE_CCCD, legEp1.entryId, legEp2.entryId],
      );
      const mergeHoldId = mergeHoldRow.hold_id;

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=review-holds`);
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      await adminPage.waitForText("55", '[data-testid="workers-page-tab-review-holds-badge"]');
      await adminPage.waitForText("55 chờ xử lý", '[data-testid="worker-review-holds-panel"]');
      await adminPage.waitForText("Đang hiển thị 1–50 / 55", '[data-testid="worker-review-holds-range"]');

      // Page 2 via "Trang sau" -> 51–55 / 55
      await adminPage.click('[data-testid="worker-review-holds-next-btn"]');
      await adminPage.waitForText("Đang hiển thị 51–55 / 55", '[data-testid="worker-review-holds-range"]');
      await adminPage.evaluate(() => {
        document.querySelector('[data-testid="worker-review-holds-panel"]')?.scrollIntoView({ block: "start" });
      });
      await sleep(100);
      await snap(adminPage, "14-desktop-review-holds-paginated.png");

      // Back to page 1 via "Trang trước"
      await adminPage.click('[data-testid="worker-review-holds-prev-btn"]');
      await adminPage.waitForText("Đang hiển thị 1–50 / 55", '[data-testid="worker-review-holds-range"]');
      await adminPage.waitForSelector(`[data-testid="worker-review-hold-item-${mergeHoldId}"]`);

      // Verify clean Vietnamese summary ("1 đang làm · 1 đã nghỉ") and ZERO raw "đang ON" / "(ON)"
      const summaryText = (
        await adminPage.textContent(`[data-testid="worker-review-hold-summary-${mergeHoldId}"]`)
      ).trim();
      assert.ok(
        summaryText.includes("2 đợt liên quan") &&
          summaryText.includes("1 đang làm") &&
          summaryText.includes("1 đã nghỉ"),
        `Unexpected legacy hold summary: ${summaryText}`,
      );
      const panelText = await adminPage.textContent('[data-testid="worker-review-holds-panel"]');
      assert.equal(panelText.includes("đang ON"), false, "Review holds panel must have ZERO raw 'đang ON'");
      assert.equal(panelText.includes("(ON)"), false, "Review holds panel must have ZERO raw '(ON)'");

      // Step A (Partial reconcile): open merge dialog -> verify per-field proposals from distinct episodes -> uncheck episode 2 -> submit
      // Must keep hold OPEN (total stays 55), show remaining count + existing canonical badge, and create 0 account links while OPEN
      await adminPage.click(`[data-testid="worker-review-hold-resolve-btn-${mergeHoldId}"]`);
      await adminPage.waitForSelector('[data-testid="worker-review-hold-legacy-merge-section"]');
      const perFieldCheck = await adminPage.evaluate(() => ({
        displayName: document.querySelector('[data-testid="worker-review-hold-merge-display-name"]')?.value ?? "",
        phone: document.querySelector('[data-testid="worker-review-hold-merge-phone"]')?.value ?? "",
        issuedPlace: document.querySelector('[data-testid="worker-review-hold-merge-issued-place"]')?.value ?? "",
        dob: document.querySelector('input[aria-label="Ngày sinh"]')?.value ?? "",
        nameHint: document.querySelector('[data-testid="worker-review-hold-merge-source-display_name"]')?.textContent ?? "",
        issuedPlaceHint: document.querySelector('[data-testid="worker-review-hold-merge-source-national_id_issued_place"]')?.textContent ?? "",
      }));
      assert.equal(perFieldCheck.displayName, "Trần Thị Hợp Nhất Cũ");
      assert.equal(perFieldCheck.phone, "0905559001");
      assert.equal(perFieldCheck.issuedPlace, "Cục CS QLHC Mới");
      assert.equal(perFieldCheck.dob, "07/09/1994");
      assert.ok(perFieldCheck.nameHint.includes("hrp-2025-990001"), `Expected name hint from ep1, got: ${perFieldCheck.nameHint}`);
      assert.ok(perFieldCheck.issuedPlaceHint.includes("hrp-2025-990002"), `Expected issuedPlace hint from ep2, got: ${perFieldCheck.issuedPlaceHint}`);

      await adminPage.click(`[data-testid="worker-review-hold-merge-entry-${legEp2.entryId}"]`);
      await adminPage.click(`[data-testid="worker-review-hold-copy-entry-${legEp1.entryId}"]`);
      await adminPage.fill('[data-testid="worker-review-hold-note"]', "Xác minh đợt 1 trước, giữ lại đợt 2 kiểm tra thêm");
      await adminPage.click('[data-testid="worker-review-hold-submit"]');
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-review-hold-resolve-dialog"]'),
        undefined,
        { label: "partial legacy merge dialog closed" },
      );

      await adminPage.waitForSelector('[data-testid="worker-review-hold-last-success"]');
      const partialSuccessText = (await adminPage.textContent('[data-testid="worker-review-hold-last-success"]')).trim();
      const nldMatch = partialSuccessText.match(/NLD-\d+/);
      assert.ok(nldMatch, `Expected created NLD- code in partial merge banner, got: ${partialSuccessText}`);
      const mergedNldCode = nldMatch[0];
      assert.ok(
        partialSuccessText.includes("Còn 1 đợt chưa xác minh vẫn giữ mở"),
        `Expected partial reconcile remaining banner, got: ${partialSuccessText}`,
      );

      // Total stays 55 and hold card remains OPEN with "Đã có hồ sơ gốc NLD-..." badge
      await adminPage.waitForText("55", '[data-testid="workers-page-tab-review-holds-badge"]');
      await adminPage.waitForText("55 chờ xử lý", '[data-testid="worker-review-holds-panel"]');
      await adminPage.waitForSelector(`[data-testid="worker-review-hold-item-${mergeHoldId}"]`);
      await adminPage.waitForText(
        `Đã có hồ sơ gốc ${mergedNldCode}`,
        `[data-testid="worker-review-hold-existing-canonical-badge-${mergeHoldId}"]`,
      );

      // Verify PG18: canonical profile created, ep1 attached, ep2 still unlinked, hold still OPEN, 0 account links while OPEN
      const { rows: [mergedProfile] } = await pool.query(
        "select worker_id::text, worker_code, national_id_normalized from public.worker_profiles where worker_code = $1",
        [mergedNldCode],
      );
      assert.ok(mergedProfile, `Canonical profile ${mergedNldCode} must exist in PG18`);
      assert.equal(mergedProfile.national_id_normalized, MERGE_CCCD);

      const { rows: linksWhileOpen } = await pool.query(
        "select link_state from public.worker_account_entry_links where entry_id = any($1::uuid[])",
        [[legEp1.entryId, legEp2.entryId]],
      );
      assert.equal(linksWhileOpen.length, 0, "0 worker_account_entry_links must be created while legacy hold remains OPEN");

      // Step B (Complete remaining episode via prefilled USE_EXISTING): reopen dialog -> verify prefilled mode/UUID/badge -> 1-click attach
      await adminPage.click(`[data-testid="worker-review-hold-resolve-btn-${mergeHoldId}"]`);
      await adminPage.waitForSelector('[data-testid="worker-review-hold-legacy-merge-section"]');
      await adminPage.waitForText(
        `Đã có hồ sơ gốc ${mergedNldCode}`,
        '[data-testid="worker-review-hold-dialog-existing-canonical-badge"]',
      );
      const prefilledState = await adminPage.evaluate(() => ({
        useExistingChecked: Boolean(
          document.querySelector('[data-testid="worker-review-hold-mode-use-existing"]')?.checked,
        ),
        existingWorkerId:
          document.querySelector('[data-testid="worker-review-hold-existing-worker-id"]')?.value ?? "",
        displayNameOverride:
          document.querySelector('[data-testid="worker-review-hold-merge-display-name"]')?.value ?? "",
      }));
      assert.equal(prefilledState.useExistingChecked, true, "Dialog must pre-select USE_EXISTING when canonical worker exists");
      assert.equal(prefilledState.existingWorkerId, mergedProfile.worker_id, "Dialog must pre-fill existing_worker_id");
      assert.equal(prefilledState.displayNameOverride, "", "USE_EXISTING prefill must leave profile override fields blank");

      await adminPage.fill('[data-testid="worker-review-hold-note"]', "Hoàn tất xác minh đợt 2 vào hồ sơ gốc");
      await adminPage.click('[data-testid="worker-review-hold-submit"]');
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-review-hold-resolve-dialog"]'),
        undefined,
        { label: "final legacy merge dialog closed" },
      );

      await adminPage.waitForText(
        `Đã hợp nhất vào ${mergedNldCode} (gắn 1 đợt, liên kết 2 tài khoản NLĐ).`,
        '[data-testid="worker-review-hold-last-success"]',
      );

      // Total must now decrement cleanly 55 -> 54
      await adminPage.waitForText("54", '[data-testid="workers-page-tab-review-holds-badge"]');
      await adminPage.waitForText("54 chờ xử lý", '[data-testid="worker-review-holds-panel"]');
      await adminPage.waitForText("Đang hiển thị 1–50 / 54", '[data-testid="worker-review-holds-range"]');

      // Verify PG18: hold RESOLVED, both episodes linked, both hrp- aliases recorded, and BOTH episodes auto-linked VERIFIED to worker_accounts
      const { rows: [closedHold] } = await pool.query(
        "select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid",
        [mergeHoldId],
      );
      assert.equal(closedHold?.hold_status, "RESOLVED", "Hold must be RESOLVED after remaining episode attached");

      const { rows: attachedEps } = await pool.query(
        "select entry_id::text, worker_id::text, employee_code from public.direct_entries where entry_id = any($1::uuid[]) order by employee_code asc",
        [[legEp1.entryId, legEp2.entryId]],
      );
      assert.equal(attachedEps.length, 2);
      assert.ok(attachedEps.every((r) => r.worker_id === mergedProfile.worker_id), "Both episodes must link to new NLD- profile");

      const { rows: aliasRows } = await pool.query(
        "select alias_code from public.worker_code_aliases where worker_id = $1::uuid and alias_kind = 'LEGACY_ENTRY_CODE' order by alias_code asc",
        [mergedProfile.worker_id],
      );
      assert.deepEqual(
        aliasRows.map((r) => r.alias_code),
        ["hrp-2025-990001", "hrp-2025-990002"],
        "Both legacy hrp- codes must be recorded as LEGACY_ENTRY_CODE aliases",
      );

      const { rows: linksAfterResolve } = await pool.query(
        `select entry_id::text, worker_account_id::text, link_state
           from public.worker_account_entry_links
          where entry_id = any($1::uuid[])
          order by entry_id asc`,
        [[legEp1.entryId, legEp2.entryId]],
      );
      assert.equal(linksAfterResolve.length, 2, "Both episodes must auto-link to active worker account on hold RESOLVED");
      assert.ok(
        linksAfterResolve.every(
          (r) => r.worker_account_id === mergeWorkerAccountId && r.link_state === "VERIFIED",
        ),
        `Expected 2 VERIFIED links to ${mergeWorkerAccountId}, got ${JSON.stringify(linksAfterResolve)}`,
      );

      return `paged 1-50/55 -> 51-55/55, summary='${summaryText}' (0 'đang ON'), partial->OPEN(0 links)->prefilled USE_EXISTING->RESOLVED(${mergedNldCode}, 2 eps, 2 hrp- aliases, 2 VERIFIED account links), total 55->54`;
    }, { pageForFailureSnap: adminPage });

    await recordCase("HOTFIX-UNATTACHED-BEYOND-PAGE1", "28 attached workers + 0-episode worker beyond page 1 + offboarded history; pre-pagination 'Chưa vào dự án' filter finds it", async () => {
      // 1) Create a 0-episode worker and backdate updated_at so it sits strictly BEYOND page 1 (page_size=25)
      const wZeroBeyond = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: "001928000000",
        displayName: "Lê Chưa Vào Dự Án Trang Hai",
        phone: "0909280000",
      });
      await pool.query(
        "update public.worker_profiles set updated_at = now() - interval '60 days' where worker_id = $1::uuid",
        [wZeroBeyond.workerId],
      );

      // 2) Create an offboarded worker (1 OFF episode)
      const wOffHist = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: "001928000099",
        displayName: "Đỗ Đã Nghỉ Lịch Sử Hotfix",
        phone: "0909280099",
      });
      const epOffHist = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wOffHist.workerId,
        projectId: PRJ_A,
        firstWorkDate: "2026-07-09",
        recruiterId: REC_PM_A,
      });
      const offRes = await adminPage.browserFetchJson(`/api/direct-entry/entries/${epOffHist.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("hf_off_hist") },
        body: {
          expected_entry_version: 1,
          patch: {
            employment_status: {
              status: "OFF",
              effective_date: "2026-09-07",
              leave_reason: "Nghỉ việc để kiểm tra lịch sử Đã nghỉ",
            },
          },
          reason: "Offboard worker for directory history check",
        },
      });
      assert.equal(offRes.status, 200, `Offboard wOffHist failed: ${JSON.stringify(offRes)}`);

      // 3) Create 28 attached workers (all newer than wZeroBeyond so page 1 has 25 attached workers)
      for (let i = 1; i <= 28; i += 1) {
        const wAtt = await seedWorkerProfile({
          actor: OPS_ADMIN,
          cccd: `001928${String(100000 + i)}`,
          displayName: `Nguyễn Đã Gắn Đợt ${String(i).padStart(2, "0")}`,
          phone: `090928${String(1000 + i)}`,
        });
        await seedAttachProject({
          actor: OPS_ADMIN,
          workerId: wAtt.workerId,
          projectId: PRJ_A,
          firstWorkDate: YESTERDAY_VN,
          recruiterId: REC_PM_A,
        });
      }

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all&tab=profiles`);
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');

      // Unfiltered search -> page 1 shows 1–25 / >=30 and does NOT contain wZeroBeyond
      await adminPage.click('[data-testid="root-profile-search-submit"]');
      await adminPage.waitForText("Đang hiển thị 1–25 /", '[data-testid="root-profile-pagination-summary"]');
      const onPage1BeforeFilter = await adminPage.evaluate(
        (code) => Boolean(document.querySelector(`[data-testid="root-profile-item-${code}"]`)),
        wZeroBeyond.workerCode,
      );
      assert.equal(onPage1BeforeFilter, false, `${wZeroBeyond.workerCode} must sit beyond page 1 before toggling only_unattached`);

      // Offboarded worker is still searchable with "Đã nghỉ" history badge
      await adminPage.fill('[data-testid="root-profile-search-input"]', wOffHist.workerCode);
      await adminPage.click('[data-testid="root-profile-search-submit"]');
      await adminPage.waitForSelector(`[data-testid="root-profile-item-${wOffHist.workerCode}"]`);
      const offItemText = await adminPage.textContent(`[data-testid="root-profile-item-${wOffHist.workerCode}"]`);
      assert.ok(offItemText.includes("Đã nghỉ"), `Offboarded worker must show 'Đã nghỉ' history badge: ${offItemText}`);

      // Clear search and toggle "Chưa vào dự án" checkbox -> server-side pre-pagination filter returns wZeroBeyond!
      await adminPage.fill('[data-testid="root-profile-search-input"]', "");
      await adminPage.click('[data-testid="root-profile-only-unassigned"]');
      await adminPage.waitForSelector(`[data-testid="root-profile-item-${wZeroBeyond.workerCode}"]`);
      const unattachedItemText = await adminPage.textContent(`[data-testid="root-profile-item-${wZeroBeyond.workerCode}"]`);
      assert.ok(unattachedItemText.includes("Chưa vào dự án"), `Expected 'Chưa vào dự án' badge: ${unattachedItemText}`);
      assert.ok(
        await adminPage.evaluate(
          (code) => Boolean(document.querySelector(`[data-testid="root-profile-attach-${code}"]`)),
          wZeroBeyond.workerCode,
        ),
        "Unattached worker must keep 'Thêm vào dự án' action link",
      );

      return `28 attached + offboarded=${wOffHist.workerCode} ('Đã nghỉ' preserved) + beyond-page1 zero-ep=${wZeroBeyond.workerCode} returned via server filter`;
    }, { pageForFailureSnap: adminPage });

    await recordCase("HOTFIX-DATES-EXCEL-POPUP", "VN dates 07/09/2026 & 09/07/2026 in UI & Excel (.xlsx shared NLD-/separate hrp-/unlinked blank NLD-), Desktop+Mobile WorkerDetailDialog 0 overlap + Escape close", async () => {
      // Seed worker with unambiguous non-palindromic dates 2026-09-07 (07/09/2026) & 2026-07-09 (09/07/2026)
      const DATES_CCCD = "001907070901";
      const wDates = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: DATES_CCCD,
        displayName: "Phạm Ngày Việt Nam Hotfix",
        phone: "0909070709",
        dateOfBirth: "1994-09-07",
        nationalIdIssuedAt: "2021-07-09",
        nationalIdIssuedPlace: "Cục CS QLHC về TTXH",
      });
      // Episode 1: first_work_date 2026-07-09, offboarded 2026-09-07
      const epDates1 = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wDates.workerId,
        projectId: PRJ_A,
        firstWorkDate: "2026-07-09",
        recruiterId: REC_PM_A,
      });
      const offDates1 = await adminPage.browserFetchJson(`/api/direct-entry/entries/${epDates1.entry_id}/privileged-edit`, {
        method: "POST",
        headers: { "idempotency-key": nextKey("hf_dates_off1") },
        body: {
          expected_entry_version: 1,
          patch: {
            employment_status: {
              status: "OFF",
              effective_date: "2026-09-07",
              leave_reason: "Hoàn thành đợt 1",
            },
          },
          reason: "Offboard episode 1 on 2026-09-07",
        },
      });
      assert.equal(offDates1.status, 200, `Offboard epDates1 failed: ${JSON.stringify(offDates1)}`);

      // Episode 2: same worker (shared NLD-, separate hrp-), first_work_date 2026-09-07 (ON)
      const epDates2 = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wDates.workerId,
        projectId: PRJ_A,
        firstWorkDate: "2026-09-07",
        recruiterId: REC_PM_A,
      });

      // Unlinked legacy entry at PRJ_A (worker_id IS NULL, preserved hrp-, first_work_date 2026-07-09)
      const UNLINKED_CODE = "hrp-2025-907079";
      {
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          const cId = nextUuid();
          const sId = nextUuid();
          const eId = nextUuid();
          const rId = nextUuid();
          await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [cId]);
          await tx.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at) values ($1::uuid, $2::uuid, 'SUBMITTED', now())",
            [sId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id,
               project_id, first_work_date, employee_code, worker_details,
               recruiter_id, team_id, provider_type, labor_type, version,
               intake_confirmation_status, intake_confirmed_at
             ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-07-09'::date, $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1, 'CONFIRMED', now())`,
            [
              eId,
              sId,
              cId,
              OPS_ADMIN.app,
              PRJ_A,
              UNLINKED_CODE,
              JSON.stringify({
                display_name: "Hoàng Chưa Gắn NLD Export",
                national_id: { state: "provided", value: "001907070999" },
                date_of_birth: { state: "provided", value: "1993-09-07" },
                national_id_issued_at: { state: "provided", value: "2020-07-09" },
                phone: { state: "unknown" },
                address: { state: "unknown" },
              }),
              REC_PM_A,
              TEAM_MAIN,
            ],
          );
          await tx.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Seed unlinked export')",
            [rId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
             values ($1::uuid, 'ON', '2026-07-09'::date, 1, $2::uuid, $3::uuid)`,
            [eId, OPS_ADMIN.app, rId],
          );
          await tx.query("commit");
        } catch (err) {
          await tx.query("rollback").catch(() => {});
          throw err;
        } finally {
          tx.release();
        }
      }

      // 1) Verify UI dates in directory + WorkerDetailDialog + Excel .xlsx export
      await adminPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=all&project_id=${PRJ_A}&entry_id=${epDates2.entry_id}`,
      );
      await adminPage.waitForText(wDates.workerCode);
      const tableText = await adminPage.textContent("main");
      assert.ok(tableText.includes("07/09/2026"), `Directory row must display 07/09/2026, got snippet: ${tableText.slice(0, 400)}`);
      assert.equal(tableText.includes("2026-09-07"), false, "Directory UI must NOT display raw ISO 2026-09-07");

      // Export Excel .xlsx and verify dates + multi-episode shared NLD- / separate hrp- + unlinked blank NLD-
      const expRes = await adminPage.browserFetchBinaryBase64("/api/direct-entry/workers/export", {
        method: "POST",
        body: {
          scope: "all",
          project_id: PRJ_A,
          recruiter_id: null,
          employment_status: null,
          search: null,
          first_work_date_from: null,
          first_work_date_to: null,
          provider_type: null,
          labor_type: null,
          reason: "Hotfix VN dates & multi-episode Excel E2E",
        },
      });
      assert.equal(expRes.status, 200, "Excel export must succeed");
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(expRes.base64, "base64"));
      const ws = wb.worksheets[0];
      const colByHeader = new Map();
      ws.getRow(1).eachCell((cell, colNumber) => {
        colByHeader.set(String(cell.value ?? "").trim(), colNumber);
      });
      const cellStr = (row, header) => {
        const idx = colByHeader.get(header);
        assert.ok(idx, `Missing Excel column '${header}'`);
        const v = row.getCell(idx).value;
        return v === null || v === undefined ? "" : String(v);
      };

      const datesRows = [];
      let unlinkedRow = null;
      ws.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const empCode = cellStr(row, "Mã nhân viên");
        const nldCode = cellStr(row, "Mã NLĐ");
        if (nldCode === wDates.workerCode) {
          datesRows.push({
            nld: nldCode,
            emp: empCode,
            dob: cellStr(row, "Ngày sinh"),
            issuedAt: cellStr(row, "Ngày cấp CCCD"),
            firstWork: cellStr(row, "Ngày bắt đầu"),
            leaveDate: cellStr(row, "Ngày nghỉ"),
          });
        }
        if (empCode === UNLINKED_CODE) {
          unlinkedRow = {
            nld: nldCode,
            emp: empCode,
            dob: cellStr(row, "Ngày sinh"),
            issuedAt: cellStr(row, "Ngày cấp CCCD"),
            firstWork: cellStr(row, "Ngày bắt đầu"),
          };
        }
      });

      assert.equal(datesRows.length, 2, `Expected 2 episode rows for ${wDates.workerCode}, got ${datesRows.length}`);
      assert.notEqual(datesRows[0].emp, datesRows[1].emp, "2 episodes for same NLD- must have separate hrp- codes");
      assert.ok(datesRows.every((r) => r.nld === wDates.workerCode && r.emp.startsWith("hrp-")));
      const offEpRow = datesRows.find((r) => r.firstWork === "09/07/2026");
      const onEpRow = datesRows.find((r) => r.firstWork === "07/09/2026");
      assert.ok(offEpRow, `Expected OFF episode with first_work_date 09/07/2026, got ${JSON.stringify(datesRows)}`);
      assert.ok(onEpRow, `Expected ON episode with first_work_date 07/09/2026, got ${JSON.stringify(datesRows)}`);
      assert.equal(offEpRow.leaveDate, "07/09/2026", "OFF episode leave_date 2026-09-07 must format as 07/09/2026");
      assert.equal(offEpRow.dob, "07/09/1994", "DOB 1994-09-07 must format as 07/09/1994");
      assert.equal(offEpRow.issuedAt, "09/07/2021", "Issued date 2021-07-09 must format as 09/07/2021");

      assert.ok(unlinkedRow, `Expected unlinked row ${UNLINKED_CODE} in exported Excel`);
      assert.equal(unlinkedRow.nld, "", "Unlinked row must have blank Mã NLĐ");
      assert.equal(unlinkedRow.emp, UNLINKED_CODE, "Unlinked row must preserve hrp- Mã nhân viên");
      assert.equal(unlinkedRow.firstWork, "09/07/2026", "Unlinked row 2026-07-09 must format as 09/07/2026");

      // 2) Open WorkerDetailDialog on DESKTOP (1440x900), verify VN dates, scroll to bottom, assert ZERO overlap with sticky footer, Escape closes!
      async function assertDetailDialogBottomAndEscape(targetPage, screenshotName, viewportLabel) {
        await targetPage.clickButtonByText("Xem chi tiết");
        await targetPage.waitForSelector('[data-testid="worker-detail-dialog"]');
        await targetPage.waitForSelector('[data-testid="worker-detail-scroll-body"]');
        await targetPage.waitForSelector('[data-testid="worker-detail-sticky-footer"]');
        await targetPage.waitForSelector('[data-testid="worker-detail-documents"]');

        const dialogText = await targetPage.textContent('[data-testid="worker-detail-dialog"]');
        assert.ok(dialogText.includes("07/09/1994"), `${viewportLabel}: DOB 07/09/1994 missing`);
        assert.ok(dialogText.includes("09/07/2021"), `${viewportLabel}: Issued date 09/07/2021 missing`);
        assert.ok(dialogText.includes("07/09/2026"), `${viewportLabel}: First work date 07/09/2026 missing`);

        // Wait briefly for async WorkerAccountProvisionControl to finish sizing inside scroll body
        await sleep(350);
        const geom = await targetPage.evaluate(() => {
          const scrollBody = document.querySelector('[data-testid="worker-detail-scroll-body"]');
          const footer = document.querySelector('[data-testid="worker-detail-sticky-footer"]');
          const docsList = document.querySelector('[data-testid="worker-detail-documents"]');
          const docsSection = docsList?.closest("section") ?? docsList;
          if (!scrollBody || !footer || !docsSection) return null;
          scrollBody.scrollTop = scrollBody.scrollHeight;
          const bodyRect = scrollBody.getBoundingClientRect();
          const footerRect = footer.getBoundingClientRect();
          const docsRect = docsSection.getBoundingClientRect();
          return {
            scrollHeight: scrollBody.scrollHeight,
            clientHeight: scrollBody.clientHeight,
            scrollTop: scrollBody.scrollTop,
            bodyBottom: Math.round(bodyRect.bottom * 10) / 10,
            docsBottom: Math.round(docsRect.bottom * 10) / 10,
            footerTop: Math.round(footerRect.top * 10) / 10,
          };
        });
        assert.ok(geom, `${viewportLabel}: WorkerDetailDialog geometry missing`);
        assert.ok(
          geom.docsBottom <= geom.footerTop + 1,
          `${viewportLabel}: 'Tình trạng từng loại hồ sơ' overlaps sticky footer (${geom.docsBottom} > ${geom.footerTop})`,
        );
        assert.ok(
          geom.bodyBottom <= geom.footerTop + 1,
          `${viewportLabel}: scroll body overlaps sticky footer (${geom.bodyBottom} > ${geom.footerTop})`,
        );
        await sleep(120);
        await snap(targetPage, screenshotName);

        // Press Escape -> popup closes cleanly!
        await targetPage.pressEscape();
        await targetPage.waitFor(
          () => !document.querySelector('[data-testid="worker-detail-dialog"]'),
          undefined,
          { label: `${viewportLabel}: WorkerDetailDialog closed on Escape` },
        );
        return geom;
      }

      const desktopGeom = await assertDetailDialogBottomAndEscape(
        adminPage,
        "15-desktop-worker-detail-bottom-no-overlap.png",
        "Desktop 1440x900",
      );

      // 3) Same WorkerDetailDialog bottom-scroll ZERO overlap + Escape close on MOBILE (390x844)!
      const mobileDetailPage = await browser.newPage({ width: 390, height: 844, mobile: true });
      let mobileGeom = null;
      try {
        await mobileDetailPage.goto(
          `${nextServer.baseUrl}/login?next=${encodeURIComponent(`/direct-entry/workers?scope=all&project_id=${PRJ_A}&entry_id=${epDates2.entry_id}`)}`,
        );
        await mobileDetailPage.loginViaUi(OPS_ADMIN.email);
        await mobileDetailPage.waitForText(wDates.workerCode);
        mobileGeom = await assertDetailDialogBottomAndEscape(
          mobileDetailPage,
          "16-mobile-390x844-worker-detail-bottom-no-overlap.png",
          "Mobile 390x844",
        );
      } finally {
        await mobileDetailPage.close();
      }

      // 4) Verify <VnDateField> (0 native input[type="date"] & d/m/yyyy -> dd/mm/yyyy) on /direct-entry/workers, /direct-entry, and /admin/worker-edit-history
      const workersNativeDateCount = await adminPage.evaluate(
        () => document.querySelectorAll('input[type="date"]').length,
      );
      assert.equal(workersNativeDateCount, 0, "/direct-entry/workers must render 0 native input[type=date]");
      await adminPage.fill('[data-testid="worker-filter-date-from"]', "7/9/2026");
      await sleep(50);
      const workersNormDate = await adminPage.evaluate(() => {
        const el = document.querySelector('[data-testid="worker-filter-date-from"]');
        if (!el) return null;
        el.blur();
        return { type: el.type, placeholder: el.placeholder };
      });
      await sleep(50);
      const workersDateVal = await adminPage.evaluate(
        () => document.querySelector('[data-testid="worker-filter-date-from"]')?.value ?? "",
      );
      assert.equal(workersNormDate?.type, "text");
      assert.equal(workersNormDate?.placeholder, "dd/mm/yyyy");
      assert.equal(workersDateVal, "07/09/2026", `Workers VnDateField must zero-pad 7/9/2026 -> 07/09/2026, got: ${workersDateVal}`);

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="intake-cccd-input"]');
      const intakeNativeDateCount = await adminPage.evaluate(
        () => document.querySelectorAll('input[type="date"]').length,
      );
      assert.equal(intakeNativeDateCount, 0, "/direct-entry must render 0 native input[type=date]");

      await adminPage.goto(`${nextServer.baseUrl}/admin/worker-edit-history`);
      await adminPage.waitForSelector("#worker-edit-history-employee-code");
      const editHistDateCheck = await adminPage.evaluate(() => ({
        nativeDateCount: document.querySelectorAll('input[type="date"]').length,
        vnDateCount: document.querySelectorAll('input[placeholder="dd/mm/yyyy"]').length,
      }));
      assert.equal(editHistDateCheck.nativeDateCount, 0, "/admin/worker-edit-history must render 0 native input[type=date]");
      assert.ok(editHistDateCheck.vnDateCount >= 2, "Expected >=2 VnDateField inputs on /admin/worker-edit-history");
      await adminPage.fill('input[placeholder="dd/mm/yyyy"]', "7/9/2026");
      await sleep(50);
      await adminPage.evaluate(() => document.querySelector('input[placeholder="dd/mm/yyyy"]')?.blur());
      await sleep(50);
      const editHistNormVal = await adminPage.evaluate(
        () => document.querySelector('input[placeholder="dd/mm/yyyy"]')?.value ?? "",
      );
      assert.equal(editHistNormVal, "07/09/2026", `Edit History VnDateField must normalize 7/9/2026 -> 07/09/2026, got: ${editHistNormVal}`);

      // 5) Real Chromium reproduction of <form noValidate> "Tạo kỳ công nợ" on /finance/vendors:
      //    start with valid 01/12/2026 -> type invalid 31/02/2026 -> input MUST keep 31/02/2026,
      //    show inline error, and block BOTH Enter and Save button click until fixed to 05/12/2026!
      await adminPage.goto(`${nextServer.baseUrl}/finance/vendors`);
      await adminPage.waitForSelector('[data-testid="vfin-open-period-manager-btn"]');
      await adminPage.click('[data-testid="vfin-open-period-manager-btn"]');
      await adminPage.waitForSelector('[data-testid="vfin-period-create-start"]');
      await adminPage.fill('[data-testid="vfin-period-create-code"]', "2026-12-E2E");
      await adminPage.fill('[data-testid="vfin-period-create-label"]', "Kỳ 12/2026 E2E");
      await adminPage.fill('[data-testid="vfin-period-create-start"]', "01/12/2026");
      await adminPage.fill('[data-testid="vfin-period-create-end"]', "31/12/2026");

      let periodCreatePosts = [];
      await adminPage.setInterceptor([{ urlPattern: "*vendor-finance/periods*" }], async (evt) => {
        if (evt.request.method === "POST") {
          periodCreatePosts.push({
            url: evt.request.url,
            body: evt.request.postData ? JSON.parse(evt.request.postData) : null,
          });
        }
        return { action: "continue" };
      });
      try {
        // Type invalid 31/02/2026
        await adminPage.fill('[data-testid="vfin-period-create-start"]', "31/02/2026");
        await adminPage.waitForSelector('[data-testid="vfin-period-create-start-error"]');
        const afterTypeStart = await adminPage.evaluate(
          () => document.querySelector('[data-testid="vfin-period-create-start"]')?.value ?? "",
        );
        assert.equal(afterTypeStart, "31/02/2026", `VnDateField must keep invalid 31/02/2026, got ${afterTypeStart}`);

        // Press Enter inside the invalid field -> MUST NOT submit
        await adminPage.evaluate(() => document.querySelector('[data-testid="vfin-period-create-start"]')?.focus());
        await adminPage.pressEnter();
        await sleep(200);
        assert.equal(periodCreatePosts.length, 0, "Enter on invalid VnDateField must block form submission");
        const afterEnterStart = await adminPage.evaluate(
          () => document.querySelector('[data-testid="vfin-period-create-start"]')?.value ?? "",
        );
        assert.equal(afterEnterStart, "31/02/2026", "VnDateField must keep 31/02/2026 after Enter");

        // Click Save button -> MUST blur without reverting and block React noValidate form submit
        await adminPage.click('[data-testid="vfin-period-create-submit"]');
        await sleep(250);
        assert.equal(periodCreatePosts.length, 0, "Save button click on invalid VnDateField must block form submission (no fallback to old 2026-12-01)");
        const afterClickStart = await adminPage.evaluate(
          () => document.querySelector('[data-testid="vfin-period-create-start"]')?.value ?? "",
        );
        assert.equal(afterClickStart, "31/02/2026", "VnDateField must NOT revert 31/02/2026 back to 01/12/2026 on blur/Save");
        await adminPage.waitForSelector('[data-testid="vfin-period-create-start-error"]');

        // Fix to valid 05/12/2026 -> error disappears and Save submits 2026-12-05 cleanly!
        await adminPage.fill('[data-testid="vfin-period-create-start"]', "05/12/2026");
        await adminPage.waitFor(
          () => !document.querySelector('[data-testid="vfin-period-create-start-error"]'),
          undefined,
          { label: "Start date error clears after fixing to 05/12/2026" },
        );
        await adminPage.click('[data-testid="vfin-period-create-submit"]');
        for (let i = 0; i < 60 && periodCreatePosts.length < 1; i += 1) {
          await sleep(100);
        }
        assert.equal(
          periodCreatePosts.length,
          1,
          `Expected exactly 1 POST to accounting-periods after fixing start_date to 05/12/2026, got ${periodCreatePosts.length}`,
        );
        await sleep(300);
        assert.equal(periodCreatePosts[0].body?.start_date, "2026-12-05");
        assert.equal(periodCreatePosts[0].body?.end_date, "2026-12-31");
      } finally {
        await adminPage.setInterceptor(null, null);
      }

      return `dates 07/09/2026 & 09/07/2026 UI+Excel+VnDateField(Workers/Intake/EditHistory+FinanceCreatePeriod invalid 31/02/2026 blocked Enter+Save) OK (2 eps shared ${wDates.workerCode} + unlinked ${UNLINKED_CODE} blank NLD-), Desktop(${desktopGeom.docsBottom}<=${desktopGeom.footerTop})+Mobile(${mobileGeom.docsBottom}<=${mobileGeom.footerTop}) 0-overlap + Escape OK`;
    }, { pageForFailureSnap: adminPage });

    // =========================================================================
    // PART 3C: Phase 6.3 R2 Requirements (Req 1..4 Real Browser Acceptance)
    // =========================================================================

    await recordCase("REQ1-WORKERS-TABS-ROLES", "3 tabs for OPS_ADMIN (exact OPEN badge, deep-link, F5, Back/Forward, profiles->Xem đợt làm việc); Tab 3 hidden + 0 HTTP 403 for PM_A & pure recruiter", async () => {
      const { rows: [openHoldCountRow] } = await pool.query(
        "select count(*)::int as cnt from public.worker_identity_review_holds where hold_status = 'OPEN'",
      );
      const expectedOpenCount = openHoldCountRow.cnt;

      // 1) OPS_ADMIN sees all 3 tabs, default = Đợt làm việc, exact badge count, zero "Mã đợt cũ"
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all`);
      await adminPage.waitForSelector('[data-testid="workers-page-tab-workers"]');
      await adminPage.waitForSelector('[data-testid="workers-page-tab-profiles"]');
      await adminPage.waitForSelector('[data-testid="workers-page-tab-review-holds"]');
      await adminPage.waitForText(String(expectedOpenCount), '[data-testid="workers-page-tab-review-holds-badge"]');

      const tabLabelsCheck = await adminPage.evaluate(() => ({
        tab1: document.querySelector('[data-testid="workers-page-tab-workers"]')?.textContent?.trim() ?? "",
        tab2: document.querySelector('[data-testid="workers-page-tab-profiles"]')?.textContent?.trim() ?? "",
        tab3: document.querySelector('[data-testid="workers-page-tab-review-holds"]')?.textContent?.trim() ?? "",
        defaultSelected: document.querySelector('[data-testid="workers-page-tab-workers"]')?.getAttribute("aria-selected"),
        hasLegacyLabel: (document.body.innerText ?? "").includes("Mã đợt cũ"),
      }));
      assert.equal(tabLabelsCheck.defaultSelected, "true", "Default tab on /direct-entry/workers must be Đợt làm việc");
      assert.ok(tabLabelsCheck.tab1.includes("Đợt làm việc") && !tabLabelsCheck.tab1.includes("Danh sách NLĐ"), `Unexpected Tab 1 label: ${tabLabelsCheck.tab1}`);
      assert.ok(tabLabelsCheck.tab2.includes("Hồ sơ NLĐ") && !tabLabelsCheck.tab2.includes("Hồ sơ gốc"), `Unexpected Tab 2 label: ${tabLabelsCheck.tab2}`);
      assert.ok(tabLabelsCheck.tab3.includes("Đối chiếu & chuyển dự án"), `Unexpected Tab 3 label: ${tabLabelsCheck.tab3}`);
      assert.equal(tabLabelsCheck.hasLegacyLabel, false, "Tab 1 must have zero visible 'Mã đợt cũ' text");

      // 2) Click Tab 2 (Hồ sơ NLĐ) -> URL ?tab=profiles, PageHeader badge/heading/button + search + Chưa vào dự án + Xem đợt làm việc
      await adminPage.click('[data-testid="workers-page-tab-profiles"]');
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      assert.ok((await adminPage.url()).includes("tab=profiles"), "URL must update to tab=profiles");
      const tab2UiCheck = await adminPage.evaluate(() => ({
        headerText: document.querySelector('[data-bi-page-frame="true"] header')?.textContent ?? "",
        headingText: document.querySelector("#root-profile-search-heading")?.textContent?.trim() ?? "",
        submitText: document.querySelector('[data-testid="root-profile-search-submit"]')?.textContent?.trim() ?? "",
        hasLegacyLabel: (document.body.innerText ?? "").includes("Mã đợt cũ"),
      }));
      assert.ok(tab2UiCheck.headerText.includes("Hồ sơ NLĐ"), `PageHeader profiles badge must show 'Hồ sơ NLĐ', got: ${tab2UiCheck.headerText}`);
      assert.equal(tab2UiCheck.headingText, "Hồ sơ NLĐ / Chưa vào dự án", `Unexpected Tab 2 heading: ${tab2UiCheck.headingText}`);
      assert.equal(tab2UiCheck.submitText, "Tra cứu hồ sơ NLĐ", `Unexpected Tab 2 search button: ${tab2UiCheck.submitText}`);
      assert.equal(tab2UiCheck.hasLegacyLabel, false, "Tab 2 must have zero visible 'Mã đợt cũ' text");
      await adminPage.waitForSelector('[data-testid="root-profile-only-unassigned"]');
      await adminPage.fill('[data-testid="root-profile-search-input"]', wLead.workerCode);
      await adminPage.click('[data-testid="root-profile-search-submit"]');
      await adminPage.waitForSelector(`[data-testid="root-profile-item-${wLead.workerCode}"]`);
      await adminPage.waitForSelector(`[data-testid="root-profile-attach-${wLead.workerCode}"]`);
      await adminPage.clickButtonByText("Xem đợt làm việc", `[data-testid="root-profile-item-${wLead.workerCode}"]`);
      await adminPage.waitForSelector('[data-testid="worker-profile-focus-banner"]');
      assert.ok((await adminPage.url()).includes(`worker_id=${wLead.workerId}`), "Xem đợt làm việc must jump to Đợt làm việc filtered by worker_id");
      assert.equal(
        await adminPage.evaluate(() => document.querySelector('[data-testid="workers-page-tab-workers"]')?.getAttribute("aria-selected")),
        "true",
      );

      // Browser Back -> back to Hồ sơ NLĐ, Forward -> back to Đợt làm việc (worker_id)
      await adminPage.goBack();
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      assert.ok((await adminPage.url()).includes("tab=profiles"));
      await adminPage.goForward();
      await adminPage.waitForSelector('[data-testid="worker-profile-focus-banner"]');
      assert.ok((await adminPage.url()).includes(`worker_id=${wLead.workerId}`));

      // 3) Tab transitions + Back/Forward + F5 reload preservation
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all`);
      await adminPage.waitForSelector('[data-testid="workers-page-tab-workers"]');
      await adminPage.click('[data-testid="workers-page-tab-profiles"]');
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      await adminPage.click('[data-testid="workers-page-tab-review-holds"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      assert.ok((await adminPage.url()).includes("tab=review-holds"));
      assert.equal(
        await adminPage.evaluate(() => (document.body.innerText ?? "").includes("Mã đợt cũ")),
        false,
        "Tab 3 must have zero visible 'Mã đợt cũ' text",
      );
      const hasLegacyToggle = await adminPage.evaluate(() => Boolean(document.querySelector('[data-testid="worker-review-holds-toggle"]')));
      assert.equal(hasLegacyToggle, false, "Tab 3 must render embedded expanded without legacy toggle button");

      await adminPage.reload();
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      assert.ok((await adminPage.url()).includes("tab=review-holds"), "F5 reload must preserve ?tab=review-holds");

      await adminPage.goBack();
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      assert.ok((await adminPage.url()).includes("tab=profiles"), "Back must return to ?tab=profiles");
      await adminPage.reload();
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      assert.ok((await adminPage.url()).includes("tab=profiles"), "F5 reload must preserve ?tab=profiles");

      await adminPage.goBack();
      await adminPage.waitForSelector('[data-testid="worker-filter-summary"]');
      assert.equal((await adminPage.url()).includes("tab=profiles"), false);
      await adminPage.goForward();
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      assert.ok((await adminPage.url()).includes("tab=profiles"));

      // Deep-link episode focus + F5 reload
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all&project_id=${PRJ_A}&entry_id=${epLead.entry_id}`);
      await adminPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      await adminPage.reload();
      await adminPage.waitForSelector('[data-testid="worker-entry-focus-banner"]');
      assert.equal(await adminPage.evaluate(() => document.querySelectorAll("tbody tr").length), 1);

      // 4) PM_A (project manager) & RECRUITER_B (pure intake recruiter): Tab 3 HIDDEN + ZERO /review-holds requests!
      const recruiterBPage = await browser.newPage({ width: 1440, height: 900 });
      try {
        await recruiterBPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry%2Fworkers`);
        await recruiterBPage.loginViaUi(RECRUITER_B.email);

        for (const [roleLabel, actorPage] of [
          ["PM_A", pmAPage],
          ["RECRUITER_B", recruiterBPage],
        ]) {
          actorPage.clearNetworkRequests();
          await actorPage.goto(`${nextServer.baseUrl}/direct-entry/workers`);
          await actorPage.waitForSelector('[data-testid="workers-page-tab-workers"]');
          await actorPage.waitForSelector('[data-testid="workers-page-tab-profiles"]');
          const tab3Count = await actorPage.evaluate(
            () => document.querySelectorAll('[data-testid="workers-page-tab-review-holds"]').length,
          );
          assert.equal(tab3Count, 0, `${roleLabel}: Tab 3 (Đối chiếu & chuyển dự án) must be HIDDEN`);

          await actorPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=review-holds`);
          await actorPage.waitForSelector('[data-testid="workers-page-tab-workers"]');
          const panel3Count = await actorPage.evaluate(
            () => document.querySelectorAll('[data-testid="worker-review-holds-panel"]').length,
          );
          assert.equal(panel3Count, 0, `${roleLabel}: review-holds panel must NOT render on ?tab=review-holds`);
          const holdReqs = actorPage
            .getNetworkRequests()
            .filter((r) => r.url.includes("/review-holds"));
          assert.deepEqual(holdReqs, [], `${roleLabel}: expected 0 /review-holds requests (no 403), got ${JSON.stringify(holdReqs)}`);
        }
      } finally {
        await recruiterBPage.close();
      }

      return `OPS_ADMIN 3 tabs (badge=${expectedOpenCount}, deep-link+F5+Back/Forward=OK); PM_A & RECRUITER_B Tab 3 hidden + 0 /review-holds reqs`;
    }, { pageForFailureSnap: adminPage });

    await recordCase("REQ2-WORKERS-2ROW-FILTERS-RESPONSIVE", "2-row desktop filters (getBoundingClientRect), Xóa bộ lọc vs Xóa tìm kiếm, 0px overflow on Desktop & Mobile across all 3 tabs", async () => {
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all`);
      await adminPage.waitForText("Tổng số NLĐ:", '[data-testid="worker-filter-summary"]');
      await adminPage.waitForSelector('[data-testid="worker-filter-labor-type"]');
      await adminPage.waitForSelector('[data-testid="worker-clear-filters"]');
      await adminPage.waitForSelector('[data-testid="worker-quick-offboarding-start"]');

      const geom = await adminPage.evaluate(() => {
        const searchInput = document.querySelector('input[type="search"]');
        const clearSearchBtn = [...document.querySelectorAll("button")].find(
          (b) => (b.textContent ?? "").trim() === "Xóa tìm kiếm",
        );
        const statusSel = searchInput?.closest(".grid")?.querySelectorAll("select")?.[0] ?? null;
        const providerSel = document.querySelector('[data-testid="worker-filter-provider-type"]');
        const dateFrom = document.querySelector('[data-testid="worker-filter-date-from"]');
        const dateTo = document.querySelector('[data-testid="worker-filter-date-to"]');
        const projectInput = document.querySelector('input[placeholder="Gõ tên hoặc mã dự án"]');
        const recruiterInput = document.querySelector('input[placeholder="Gõ tên, mã hoặc login người tuyển"]');
        const laborSel = document.querySelector('[data-testid="worker-filter-labor-type"]');
        const confirmSel = document.querySelector('[data-testid="worker-filter-intake-confirmation"]');
        const clearFiltersBtn = document.querySelector('[data-testid="worker-clear-filters"]');
        const quickOffBtn = document.querySelector('[data-testid="worker-quick-offboarding-start"]');
        const summaryEl = document.querySelector('[data-testid="worker-filter-summary"]');

        const r = (el) => {
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, width: b.width };
        };
        return {
          searchInput: r(searchInput),
          clearSearchBtn: r(clearSearchBtn),
          statusSel: r(statusSel),
          providerSel: r(providerSel),
          dateFrom: r(dateFrom),
          dateTo: r(dateTo),
          projectInput: r(projectInput),
          recruiterInput: r(recruiterInput),
          laborSel: r(laborSel),
          confirmSel: r(confirmSel),
          clearFiltersBtn: r(clearFiltersBtn),
          quickOffBtn: r(quickOffBtn),
          summaryEl: r(summaryEl),
        };
      });

      for (const [k, v] of Object.entries(geom)) {
        assert.ok(v && v.width > 0 && v.height > 0, `Missing geometry for ${k}`);
      }
      const row1 = [geom.searchInput, geom.clearSearchBtn, geom.statusSel, geom.providerSel, geom.dateFrom, geom.dateTo];
      const row1MinTop = Math.min(...row1.map((x) => x.top));
      const row1MaxTop = Math.max(...row1.map((x) => x.top));
      const row1MaxBottom = Math.max(...row1.map((x) => x.bottom));
      assert.ok(row1MaxTop - row1MinTop <= 6, `Row 1 controls must align on 1 row, diff=${row1MaxTop - row1MinTop}`);
      assert.ok(geom.clearSearchBtn.left >= geom.searchInput.right - 1, "Xóa tìm kiếm must sit right of search input");

      const row2 = [geom.projectInput, geom.recruiterInput, geom.laborSel, geom.confirmSel];
      const row2MinTop = Math.min(...row2.map((x) => x.top));
      const row2MaxTop = Math.max(...row2.map((x) => x.top));
      assert.ok(row2MinTop >= row1MaxBottom - 1, `Row 2 must sit below Row 1 (${row2MinTop} < ${row1MaxBottom})`);
      assert.ok(row2MaxTop - row2MinTop <= 6, `Row 2 controls must align on 1 row, diff=${row2MaxTop - row2MinTop}`);

      assert.ok(
        geom.clearFiltersBtn.right <= geom.quickOffBtn.left + 1,
        "Xóa bộ lọc must sit immediately left of Cho nghỉ nhanh",
      );
      assert.ok(
        Math.abs(geom.clearFiltersBtn.top - geom.quickOffBtn.top) <= 6,
        "Xóa bộ lọc & Cho nghỉ nhanh must align on the same horizontal row",
      );
      assert.ok(
        geom.clearFiltersBtn.bottom >= geom.summaryEl.top && geom.clearFiltersBtn.top <= geom.summaryEl.bottom,
        "Xóa bộ lọc & Cho nghỉ nhanh must share the same horizontal row as Tổng số NLĐ",
      );

      // Distinct effect: Xóa tìm kiếm vs Xóa bộ lọc
      await adminPage.fill('input[type="search"]', "LeadingZero");
      await adminPage.selectOption('[data-testid="worker-filter-provider-type"]', "hrp");
      await adminPage.clickButtonByText("Xóa tìm kiếm");
      const afterClearSearch = await adminPage.evaluate(() => ({
        search: document.querySelector('input[type="search"]')?.value ?? "",
        provider: document.querySelector('[data-testid="worker-filter-provider-type"]')?.value ?? "",
      }));
      assert.equal(afterClearSearch.search, "", "Xóa tìm kiếm must clear search input");
      assert.equal(afterClearSearch.provider, "hrp", "Xóa tìm kiếm must NOT clear Nguồn tuyển filter");

      await adminPage.fill('input[type="search"]', "LeadingZero");
      await adminPage.click('[data-testid="worker-clear-filters"]');
      const afterClearAll = await adminPage.evaluate(() => ({
        search: document.querySelector('input[type="search"]')?.value ?? "",
        provider: document.querySelector('[data-testid="worker-filter-provider-type"]')?.value ?? "",
      }));
      assert.equal(afterClearAll.search, "", "Xóa bộ lọc must clear search input");
      assert.equal(afterClearAll.provider, "", "Xóa bộ lọc must clear Nguồn tuyển filter");

      // Desktop 1440x900 0px overflow across all 3 tabs + screenshots
      desktopLayouts.push(await adminPage.measureOverflow("desktop:/direct-entry/workers-tab1-2row"));
      await snap(adminPage, "17-desktop-workers-2row-filters.png");

      await adminPage.click('[data-testid="workers-page-tab-profiles"]');
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      desktopLayouts.push(await adminPage.measureOverflow("desktop:/direct-entry/workers-tab2-profiles"));
      await snap(adminPage, "18-desktop-workers-profiles-tab.png");

      await adminPage.click('[data-testid="workers-page-tab-review-holds"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
      desktopLayouts.push(await adminPage.measureOverflow("desktop:/direct-entry/workers-tab3-holds"));

      // Mobile 390x844 0px overflow across all 3 tabs
      const mobileWorkersPage = await browser.newPage({ width: 390, height: 844, mobile: true });
      try {
        await mobileWorkersPage.goto(`${nextServer.baseUrl}/login?next=${encodeURIComponent("/direct-entry/workers?scope=all")}`);
        await mobileWorkersPage.loginViaUi(OPS_ADMIN.email);
        await mobileWorkersPage.waitForText("Tổng số NLĐ:", '[data-testid="worker-filter-summary"]');
        mobileLayouts.push(await mobileWorkersPage.measureOverflow("mobile:/direct-entry/workers-tab1"));
        await snap(mobileWorkersPage, "19-mobile-390x844-workers-tabs.png");

        await mobileWorkersPage.click('[data-testid="workers-page-tab-profiles"]');
        await mobileWorkersPage.waitForSelector('[data-testid="root-profile-search-panel"]');
        mobileLayouts.push(await mobileWorkersPage.measureOverflow("mobile:/direct-entry/workers-tab2"));

        await mobileWorkersPage.click('[data-testid="workers-page-tab-review-holds"]');
        await mobileWorkersPage.waitForSelector('[data-testid="worker-review-holds-panel"]');
        mobileLayouts.push(await mobileWorkersPage.measureOverflow("mobile:/direct-entry/workers-tab3"));
      } finally {
        await mobileWorkersPage.close();
      }

      return "2-row desktop filter rects=OK, Xóa tìm kiếm vs Xóa bộ lọc=OK, 0px overflow Desktop+Mobile across 3 tabs";
    }, { pageForFailureSnap: adminPage });

    await recordCase("REQ3-LEGACY-GRID-19COLS-PROXY-CTV-CCCD", "Legacy Grid 19 cols + separate CTV col, HRP-first gating, A->B+X proxy (Grid + Quick Edit + Sửa bản nháp), reload-failure notice, missing-CCCD draft, TSV paste, nav, Mobile 0px", async () => {
      async function clickSubmissionButtonByRef(page, submissionId, buttonText) {
        const ref = submissionId.slice(0, 8);
        await page.waitFor(
          ({ refCode, txt }) => {
            const cards = [...document.querySelectorAll('[aria-label="Danh sách đợt nhập liệu"] li')];
            const card = cards.find((li) => (li.textContent ?? "").includes(`Mã ${refCode}`));
            if (!card) return false;
            const btn = [...card.querySelectorAll("button")].find(
              (b) => (b.textContent ?? "").trim() === txt || (b.textContent ?? "").includes(txt),
            );
            return Boolean(btn && !btn.disabled);
          },
          { refCode: ref, txt: buttonText },
          { timeoutMs: 8000, label: `enabled button "${buttonText}" on submission Mã ${ref}` },
        );
        const ok = await page.evaluate(({ refCode, txt }) => {
          const cards = [...document.querySelectorAll('[aria-label="Danh sách đợt nhập liệu"] li')];
          const card = cards.find((li) => (li.textContent ?? "").includes(`Mã ${refCode}`));
          if (!card) return false;
          const btn = [...card.querySelectorAll("button")].find(
            (b) => (b.textContent ?? "").trim() === txt || (b.textContent ?? "").includes(txt),
          );
          if (!btn || btn.disabled) return false;
          btn.scrollIntoView({ block: "center", inline: "nearest" });
          btn.click();
          return true;
        }, { refCode: ref, txt: buttonText });
        assert.equal(ok, true, `Button "${buttonText}" not found/enabled on submission Mã ${ref}`);
      }

      async function waitForSubmissionCardById(page, submissionId) {
        const ref = submissionId.slice(0, 8);
        await page.waitForText(`Mã ${ref}`, '[aria-label="Danh sách đợt nhập liệu"]');
      }

      async function waitForSubmissionStateInDb(submissionId, targetState) {
        for (let i = 0; i < 60; i += 1) {
          const { rows: [subNow] } = await pool.query(
            "select state from public.direct_entry_submissions where submission_id = $1::uuid",
            [submissionId],
          );
          if (subNow?.state === targetState) return;
          await sleep(100);
        }
        const { rows: [subEnd] } = await pool.query(
          "select state from public.direct_entry_submissions where submission_id = $1::uuid",
          [submissionId],
        );
        assert.equal(subEnd?.state, targetState, `Submission ${submissionId} did not reach ${targetState}`);
      }

      async function scrollGridToCell(page, row1Based, col1Based) {
        const found = await page.evaluate(async ({ rIdx, cIdx }) => {
          const grid = document.querySelector('[data-testid="spreadsheet-grid"] [role="grid"]');
          if (!grid) return false;
          const cellSel = `[role="row"][aria-rowindex="${rIdx + 1}"] [role="gridcell"][aria-colindex="${cIdx}"]`;
          const maxScroll = Math.max(0, grid.scrollWidth - grid.clientWidth);
          if (!grid.querySelector(cellSel)) {
            const step = Math.max(200, Math.floor(grid.clientWidth * 0.5));
            for (let x = 0; x <= maxScroll + step; x += step) {
              grid.scrollLeft = Math.min(maxScroll, x);
              await new Promise((r) => setTimeout(r, 40));
              if (grid.querySelector(cellSel)) break;
              if (grid.scrollLeft >= maxScroll) break;
            }
          }
          const cell = grid.querySelector(cellSel);
          if (!cell) return false;
          cell.scrollIntoView({ block: "center", inline: "center" });
          return true;
        }, { rIdx: row1Based, cIdx: col1Based });
        assert.equal(found, true, `Could not scroll to grid cell r=${row1Based}, c=${col1Based}`);
      }

      async function readGridCellText(page, row1Based, col1Based) {
        await scrollGridToCell(page, row1Based, col1Based);
        return page.evaluate(({ rIdx, cIdx }) => {
          const grid = document.querySelector('[data-testid="spreadsheet-grid"] [role="grid"]');
          const cell = grid?.querySelector(`[role="row"][aria-rowindex="${rIdx + 1}"] [role="gridcell"][aria-colindex="${cIdx}"]`);
          return cell ? (cell.textContent ?? "").trim() : null;
        }, { rIdx: row1Based, cIdx: col1Based });
      }

      async function openGridCellEditor(page, row1Based, col1Based) {
        await scrollGridToCell(page, row1Based, col1Based);
        await sleep(40);
        const sel = `[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="${row1Based + 1}"] [role="gridcell"][aria-colindex="${col1Based}"]`;
        await page.dblClick(sel);
      }

      async function pickCatalogOptionInGrid(page, row1Based, col1Based, optionTextSubstring) {
        await openGridCellEditor(page, row1Based, col1Based);
        await page.waitForSelector('[data-testid="catalog-search-popup"] button');
        const clicked = await page.evaluate((sub) => {
          const btns = [...document.querySelectorAll('[data-testid="catalog-search-popup"] button')];
          const target = btns.find((b) => (b.textContent ?? "").includes(sub));
          if (!target) return false;
          target.click();
          return true;
        }, optionTextSubstring);
        assert.equal(clicked, true, `Catalog option "${optionTextSubstring}" not found in col ${col1Based}`);
      }

      async function pickSelectOptionInGrid(page, row1Based, col1Based, ariaLabel, value) {
        await openGridCellEditor(page, row1Based, col1Based);
        await page.selectOption(`select[aria-label="${ariaLabel}"]`, value);
      }

      async function fillTextCellInGrid(page, row1Based, col1Based, value) {
        await openGridCellEditor(page, row1Based, col1Based);
        const inputSel = `[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="${row1Based + 1}"] [role="gridcell"][aria-colindex="${col1Based}"] input`;
        await page.fill(inputSel, value);
        await page.pressEnter();
      }

      async function fillDateCellInGrid(page, row1Based, col1Based, isoDate) {
        await openGridCellEditor(page, row1Based, col1Based);
        await page.fillDdmm("first_work_date", isoDate);
      }

      // 1) PM_A opens /direct-entry -> switch to legacy workspace & grid mode
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await pmAPage.waitForSelector('[data-testid="workspace-mode-legacy"]');
      await pmAPage.click('[data-testid="workspace-mode-legacy"]');
      await pmAPage.waitForSelector('[data-testid="input-mode-grid"]');
      await pmAPage.click('[data-testid="input-mode-grid"]');
      await pmAPage.waitForSelector('[data-testid="spreadsheet-grid"] [role="grid"]');

      // Collect all 19 headers across horizontal scroll
      const scrollAndHeaders = await pmAPage.evaluate(async () => {
        const grid = document.querySelector('[data-testid="spreadsheet-grid"] [role="grid"]');
        if (!grid) return null;
        const collected = new Map();
        const collectVisible = () => {
          for (const el of grid.querySelectorAll('[role="columnheader"]')) {
            const idx = Number(el.getAttribute("aria-colindex"));
            if (!Number.isFinite(idx)) continue;
            const text = (el.textContent ?? "").replace(/\s*\(bắt buộc\)/g, "").replace(/\s+/g, " ").trim();
            collected.set(idx, text);
          }
        };
        const maxScroll = Math.max(0, grid.scrollWidth - grid.clientWidth);
        grid.scrollLeft = 0;
        await new Promise((r) => setTimeout(r, 60));
        collectVisible();
        const step = Math.max(250, Math.floor(grid.clientWidth * 0.6));
        for (let x = step; x <= maxScroll + step; x += step) {
          grid.scrollLeft = Math.min(maxScroll, x);
          await new Promise((r) => setTimeout(r, 60));
          collectVisible();
          if (grid.scrollLeft >= maxScroll) break;
        }
        const finalScrollLeft = grid.scrollLeft;
        grid.scrollLeft = 0;
        await new Promise((r) => setTimeout(r, 60));
        return {
          maxScroll,
          finalScrollLeft,
          headers: [...collected.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
        };
      });
      assert.ok(scrollAndHeaders && scrollAndHeaders.maxScroll > 0 && scrollAndHeaders.finalScrollLeft > 0, "Grid must scroll horizontally across 19 columns");
      assert.deepEqual(scrollAndHeaders.headers, [
        "STT",
        "Dự án *",
        "Nguồn *",
        "Người tuyển / Vendor *",
        "CTV",
        "Loại hình LĐ *",
        "Ngày bắt đầu làm việc *",
        "CCCD *",
        "Họ và tên *",
        "Số điện thoại",
        "Giới tính",
        "Ngày sinh",
        "Ngày cấp",
        "Địa chỉ",
        "Trạng thái làm việc",
        "STK",
        "Tên ngân hàng",
        "Tên chủ tài khoản",
        "Ghi chú",
      ]);

      // 2) Verify HRP-before-CTV gating & source-switch clearing in Grid
      await pickSelectOptionInGrid(pmAPage, 1, 3, "Nguồn", "ctv");
      // Without HRP recruiter selected, CTV cell (col 5) must NOT open an editor
      await openGridCellEditor(pmAPage, 1, 5);
      await sleep(80);
      const ctvPopupWithoutHrp = await pmAPage.evaluate(() =>
        Boolean(document.querySelector('[data-testid="catalog-search-popup"]') || document.querySelector('input[aria-label="CTV"]')),
      );
      assert.equal(ctvPopupWithoutHrp, false, "CTV cell must NOT be editable without HRP recruiter selected");

      // Pick HRP B -> now CTV cell becomes editable -> pick CTV_E2E_01
      await pickCatalogOptionInGrid(pmAPage, 1, 4, "Recruiter Tuyển B");
      assert.ok((await readGridCellText(pmAPage, 1, 4)).includes("Recruiter Tuyển B"));
      await pickCatalogOptionInGrid(pmAPage, 1, 5, CTV_01_NAME);
      assert.ok((await readGridCellText(pmAPage, 1, 5)).includes(CTV_01_NAME));

      // Switch CTV -> Vendor -> must clear BOTH Người tuyển / Vendor (col 4) and CTV (col 5)
      await pickSelectOptionInGrid(pmAPage, 1, 3, "Nguồn", "vendor");
      assert.equal(await readGridCellText(pmAPage, 1, 4), "", "Switching CTV -> Vendor must clear Người tuyển / Vendor");
      assert.equal(await readGridCellText(pmAPage, 1, 5), "", "Switching CTV -> Vendor must clear CTV");
      await pickCatalogOptionInGrid(pmAPage, 1, 4, "Vendor P6 RPT");
      assert.ok((await readGridCellText(pmAPage, 1, 4)).includes("Vendor P6 RPT"));

      // Switch Vendor -> HRP -> must clear Người tuyển / Vendor
      await pickSelectOptionInGrid(pmAPage, 1, 3, "Nguồn", "hrp");
      assert.equal(await readGridCellText(pmAPage, 1, 4), "", "Switching Vendor -> HRP must clear Người tuyển / Vendor");

      // 3) Save 3 draft rows: HRP (row 1), Vendor (row 2), and Proxy Entry #1 CTV A->B+X (row 3)
      const gridHrpCccd = "001811000001";
      const gridVndCccd = "001811000002";
      const gridProxyCtvCccd = "001811000003";

      // Row 1: HRP (PM_A own recruiter)
      await pickCatalogOptionInGrid(pmAPage, 1, 2, "Dự Án P6 A");
      await pickSelectOptionInGrid(pmAPage, 1, 3, "Nguồn", "hrp");
      await pickCatalogOptionInGrid(pmAPage, 1, 4, "Recruiter PM A");
      await pickSelectOptionInGrid(pmAPage, 1, 6, "Loại hình LĐ", "TEMPORARY");
      await fillDateCellInGrid(pmAPage, 1, 7, TODAY_VN);
      await fillTextCellInGrid(pmAPage, 1, 8, gridHrpCccd);
      await fillTextCellInGrid(pmAPage, 1, 9, "Grid Nguồn HRP E2E");

      // Row 2: Vendor
      await pickCatalogOptionInGrid(pmAPage, 2, 2, "Dự Án P6 A");
      await pickSelectOptionInGrid(pmAPage, 2, 3, "Nguồn", "vendor");
      await pickCatalogOptionInGrid(pmAPage, 2, 4, "Vendor P6 RPT");
      await pickSelectOptionInGrid(pmAPage, 2, 6, "Loại hình LĐ", "TEMPORARY");
      await fillDateCellInGrid(pmAPage, 2, 7, TODAY_VN);
      await fillTextCellInGrid(pmAPage, 2, 8, gridVndCccd);
      await fillTextCellInGrid(pmAPage, 2, 9, "Grid Nguồn Vendor E2E");

      // Row 3: Proxy Entry Test #1 (Actor PM_A picks HRP REC_B + CTV_E2E_01!)
      await pickCatalogOptionInGrid(pmAPage, 3, 2, "Dự Án P6 A");
      await pickSelectOptionInGrid(pmAPage, 3, 3, "Nguồn", "ctv");
      await pickCatalogOptionInGrid(pmAPage, 3, 4, "Recruiter Tuyển B");
      await pickCatalogOptionInGrid(pmAPage, 3, 5, CTV_01_NAME);
      await pickSelectOptionInGrid(pmAPage, 3, 6, "Loại hình LĐ", "TEMPORARY");
      await fillDateCellInGrid(pmAPage, 3, 7, TODAY_VN);
      await fillTextCellInGrid(pmAPage, 3, 8, gridProxyCtvCccd);
      await fillTextCellInGrid(pmAPage, 3, 9, "Grid Proxy B CTV X E2E");

      await snap(pmAPage, "20-desktop-legacy-grid-19cols.png");

      await pmAPage.click('[data-testid="spreadsheet-save"]');
      await pmAPage.waitForText("Đã lưu", '[data-testid="spreadsheet-save-message"]');

      const { rows: savedGridRows } = await pool.query(
        `select e.submission_id::text, e.provider_type, e.recruiter_id::text, e.collaborator_id,
                e.worker_details->'national_id'->>'value' as cccd,
                s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.worker_details->'national_id'->>'value' = any($1::text[])
            and e.voided_at is null`,
        [[gridHrpCccd, gridVndCccd, gridProxyCtvCccd]],
      );
      assert.equal(savedGridRows.length, 3, `Expected 3 saved grid rows in DB, got ${savedGridRows.length}`);
      const byCccd = Object.fromEntries(savedGridRows.map((r) => [r.cccd, r]));
      assert.equal(byCccd[gridHrpCccd].provider_type, "hrp");
      assert.equal(byCccd[gridHrpCccd].recruiter_id, REC_PM_A);
      assert.equal(byCccd[gridHrpCccd].collaborator_id, null);
      assert.equal(byCccd[gridVndCccd].provider_type, "vendor");
      assert.equal(byCccd[gridVndCccd].recruiter_id, REC_RPT_VND);
      assert.equal(byCccd[gridVndCccd].collaborator_id, null);
      assert.equal(byCccd[gridProxyCtvCccd].provider_type, "hrp");
      assert.equal(byCccd[gridProxyCtvCccd].recruiter_id, REC_B);
      assert.equal(byCccd[gridProxyCtvCccd].collaborator_id, CTV_01_ID);
      assert.equal(byCccd[gridProxyCtvCccd].submission_state, "DRAFT");

      const gridSubId = byCccd[gridProxyCtvCccd].submission_id;
      await waitForSubmissionCardById(pmAPage, gridSubId);

      // Reopen draft in Grid verifying CTV + B + X, then Submit -> PG18 SUBMITTED
      await clickSubmissionButtonByRef(pmAPage, gridSubId, "Sửa");
      await pmAPage.waitForText("Grid Proxy B CTV X E2E", '[data-testid="spreadsheet-grid"]');
      let proxyRowIdx = -1;
      for (const candidateRow of [1, 2, 3]) {
        if ((await readGridCellText(pmAPage, candidateRow, 9)) === "Grid Proxy B CTV X E2E") {
          proxyRowIdx = candidateRow;
          break;
        }
      }
      assert.ok(proxyRowIdx >= 1, "Could not locate reopened Grid Proxy B CTV X E2E row");
      assert.equal(await readGridCellText(pmAPage, proxyRowIdx, 3), "CTV");
      assert.ok((await readGridCellText(pmAPage, proxyRowIdx, 4)).includes("Recruiter Tuyển B"));
      assert.ok((await readGridCellText(pmAPage, proxyRowIdx, 5)).includes(CTV_01_NAME));

      await clickSubmissionButtonByRef(pmAPage, gridSubId, "Gửi duyệt");
      await waitForSubmissionStateInDb(gridSubId, "SUBMITTED");
      const { rows: [gridProxySubmitted] } = await pool.query(
        `select e.recruiter_id::text, e.collaborator_id, s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.worker_details->'national_id'->>'value' = $1 and e.voided_at is null`,
        [gridProxyCtvCccd],
      );
      assert.equal(gridProxySubmitted.recruiter_id, REC_B);
      assert.equal(gridProxySubmitted.collaborator_id, CTV_01_ID);
      assert.equal(gridProxySubmitted.submission_state, "SUBMITTED");

      // 4) Proxy Entry Test #2 ("Thêm nhanh NLĐ" -> Save Draft -> "Sửa nhanh" / "Sửa bản nháp" -> Update & Submit)
      await pmAPage.waitFor(
        (refCode) => {
          const gridText = document.querySelector('[data-testid="spreadsheet-grid"]')?.textContent ?? "";
          const subText = document.querySelector('[aria-label="Danh sách đợt nhập liệu"]')?.textContent ?? "";
          return (
            !gridText.includes("Grid Proxy B CTV X E2E") &&
            !subText.includes(refCode) &&
            !subText.includes("Đang tải")
          );
        },
        gridSubId.slice(0, 8),
        { label: "submitted grid draft settled in UI before quick-add-row" },
      );
      await sleep(100);
      const quickProxyCccd = "001811000004";
      await pmAPage.click('[data-testid="quick-add-row"]');
      await pmAPage.waitForSelector('[data-testid="quick-edit-drawer"]');

      // Verify CTV dropdown disabled until HRP is chosen + source switches clear incompatible values
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="quick-edit-collaborator"]')?.disabled)),
        true,
        "quick-edit-collaborator must start disabled",
      );
      await pmAPage.selectOption('[data-testid="quick-edit-provider"]', "hrp");
      await pmAPage.selectOption('[data-testid="quick-edit-recruiter"]', REC_PM_A);
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="quick-edit-collaborator"]')?.disabled)),
        true,
        "quick-edit-collaborator must remain disabled for HRP source",
      );
      await pmAPage.selectOption('[data-testid="quick-edit-provider"]', "vendor");
      assert.equal(
        await pmAPage.evaluate(() => document.querySelector('[data-testid="quick-edit-recruiter"]')?.value),
        "",
        "Quick Edit: switching HRP -> Vendor must clear recruiter",
      );
      await pmAPage.selectOption('[data-testid="quick-edit-recruiter"]', REC_RPT_VND);
      await pmAPage.selectOption('[data-testid="quick-edit-provider"]', "ctv");
      assert.equal(
        await pmAPage.evaluate(() => document.querySelector('[data-testid="quick-edit-recruiter"]')?.value),
        "",
        "Quick Edit: switching Vendor -> CTV must clear recruiter",
      );
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="quick-edit-collaborator"]')?.disabled)),
        true,
        "Quick Edit: CTV dropdown must remain disabled until HRP recruiter is chosen",
      );

      // Select HRP B (REC_B) + CTV X (CTV_E2E_01) + fill remaining fields
      await pmAPage.selectOption('[data-testid="quick-edit-recruiter"]', REC_B);
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="quick-edit-collaborator"]')?.disabled)),
        false,
        "Quick Edit: CTV dropdown must unlock once HRP recruiter is chosen",
      );
      await pmAPage.selectOption('[data-testid="quick-edit-collaborator"]', CTV_01_ID);
      await pmAPage.selectOption('[data-testid="quick-edit-drawer"] select[aria-label="Dự án"]', PRJ_A);
      await pmAPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);
      await pmAPage.fill('[data-testid="quick-edit-national-id"]', quickProxyCccd);

      // Fill Họ và tên and Loại hình LĐ inside quick-edit-drawer
      await pmAPage.evaluate((nameVal) => {
        const drawer = document.querySelector('[data-testid="quick-edit-drawer"]');
        const labelSpan = [...(drawer?.querySelectorAll("label") ?? [])].find((l) => (l.textContent ?? "").includes("Họ và tên"));
        const inp = labelSpan?.querySelector("input");
        if (!inp) throw new Error("Quick edit display_name input not found");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(inp, nameVal);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
      }, "Quick Proxy B CTV X E2E");
      await pmAPage.evaluate((ltVal) => {
        const drawer = document.querySelector('[data-testid="quick-edit-drawer"]');
        const labelSpan = [...(drawer?.querySelectorAll("label") ?? [])].find((l) => (l.textContent ?? "").includes("Loại hình LĐ"));
        const sel = labelSpan?.querySelector("select");
        if (!sel) throw new Error("Quick edit labor_type select not found");
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
        setter?.call(sel, ltVal);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }, "TEMPORARY");

      await snap(pmAPage, "21-desktop-quick-edit-ctv-proxy.png");

      await pmAPage.click('[data-testid="quick-edit-save"]');
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="quick-edit-drawer"]'),
        undefined,
        { label: "quick-edit-drawer closes after save" },
      );

      const { rows: [quickDraftRow] } = await pool.query(
        `select e.submission_id::text, e.entry_id::text, e.recruiter_id::text, e.collaborator_id, s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.worker_details->'national_id'->>'value' = $1 and e.voided_at is null`,
        [quickProxyCccd],
      );
      assert.ok(quickDraftRow, "Quick Edit save must persist draft row in PG18");
      assert.equal(quickDraftRow.recruiter_id, REC_B);
      assert.equal(quickDraftRow.collaborator_id, CTV_01_ID);
      assert.equal(quickDraftRow.submission_state, "DRAFT");

      // Draft list updates immediately -> click "Sửa" on that submission card to load persisted draft into Grid & select it
      await waitForSubmissionCardById(pmAPage, quickDraftRow.submission_id);
      await clickSubmissionButtonByRef(pmAPage, quickDraftRow.submission_id, "Sửa");
      await pmAPage.waitForText("Quick Proxy B CTV X E2E", '[data-testid="spreadsheet-grid"]');

      // Reopen draft in "Sửa bản nháp" drawer via "Sửa nhanh" -> verify CTV + B + X -> update & save -> submit
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="contextual-quick-edit"]')?.disabled,
        undefined,
        { label: "contextual-quick-edit enabled on saved persisted row" },
      );
      await pmAPage.click('[data-testid="contextual-quick-edit"]');
      await pmAPage.waitForSelector('[data-testid="persisted-provider"]');
      const persistedState = await pmAPage.evaluate(() => ({
        provider: document.querySelector('[data-testid="persisted-provider"]')?.value ?? "",
        recruiter: document.querySelector('[data-testid="persisted-recruiter"]')?.value ?? "",
        collaborator: document.querySelector('[data-testid="persisted-collaborator"]')?.value ?? "",
      }));
      assert.equal(persistedState.provider, "ctv", "Sửa bản nháp must restore CTV source");
      assert.equal(persistedState.recruiter, REC_B, "Sửa bản nháp must restore HRP B");
      assert.equal(persistedState.collaborator, CTV_01_ID, "Sửa bản nháp must restore CTV X");

      await pmAPage.fill('input[aria-label="Họ tên người lao động"]', "Quick Proxy B CTV X Updated");
      await pmAPage.clickButtonByText("Lưu nháp", '[role="dialog"]');
      for (let i = 0; i < 40; i += 1) {
        const { rows: [rNow] } = await pool.query(
          "select worker_details->>'display_name' as name from public.direct_entries where entry_id = $1::uuid",
          [quickDraftRow.entry_id],
        );
        if (rNow?.name === "Quick Proxy B CTV X Updated") break;
        await sleep(100);
      }
      const { rows: [afterQuickEditPatch] } = await pool.query(
        "select worker_details->>'display_name' as name, recruiter_id::text, collaborator_id from public.direct_entries where entry_id = $1::uuid",
        [quickDraftRow.entry_id],
      );
      assert.equal(afterQuickEditPatch.name, "Quick Proxy B CTV X Updated");
      assert.equal(afterQuickEditPatch.recruiter_id, REC_B);
      assert.equal(afterQuickEditPatch.collaborator_id, CTV_01_ID);

      // 5) Reload-Failure Notice Test: update same persisted draft while GET /api/direct-entry/submissions returns 500
      await browser.withExpectedErrors(async () => {
        await pmAPage.fill('input[aria-label="Họ tên người lao động"]', "Quick Proxy Reload Failure Check");
        await pmAPage.setInterceptor(
          [{ urlPattern: "*/api/direct-entry/submissions*", requestStage: "Request" }],
          async (params) => {
            if ((params.request?.method ?? "GET") === "GET") {
              await pmAPage.send("Fetch.fulfillRequest", {
                requestId: params.requestId,
                responseCode: 500,
                responseHeaders: [{ name: "content-type", value: "application/json" }],
                body: Buffer.from(JSON.stringify({ ok: false, error: "SIMULATED_SUBMISSIONS_RELOAD_500" })).toString("base64"),
              });
              return;
            }
            await pmAPage.send("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
          },
        );
        try {
          await pmAPage.clickButtonByText("Lưu nháp", '[role="dialog"]');
          await pmAPage.waitForText(
            "Đã cập nhật bản nháp, nhưng không tải lại được danh sách. Hãy làm mới trang để đồng bộ.",
            "main",
          );
        } finally {
          await pmAPage.setInterceptor(null, null);
        }
      });
      const { rows: [afterReloadFailPatch] } = await pool.query(
        "select worker_details->>'display_name' as name from public.direct_entries where entry_id = $1::uuid",
        [quickDraftRow.entry_id],
      );
      assert.equal(
        afterReloadFailPatch.name,
        "Quick Proxy Reload Failure Check",
        "PATCH must commit in PG18 even when submissions reload returns 500",
      );

      // Close drawer, submit the Quick Edit proxy draft, and verify PG18 SUBMITTED
      await pmAPage.clickButtonByText("Quay lại danh sách", '[role="dialog"]');
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="persisted-provider"]'),
        undefined,
        { label: "Sửa bản nháp drawer closed" },
      );
      await clickSubmissionButtonByRef(pmAPage, quickDraftRow.submission_id, "Gửi duyệt");
      await waitForSubmissionStateInDb(quickDraftRow.submission_id, "SUBMITTED");
      const { rows: [quickProxySubmitted] } = await pool.query(
        `select e.recruiter_id::text, e.collaborator_id, s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.entry_id = $1::uuid`,
        [quickDraftRow.entry_id],
      );
      assert.equal(quickProxySubmitted.recruiter_id, REC_B);
      assert.equal(quickProxySubmitted.collaborator_id, CTV_01_ID);
      assert.equal(quickProxySubmitted.submission_state, "SUBMITTED");

      // 6) Clipboard TSV paste at new column positions (col 7 Ngày bắt đầu làm việc -> col 8 CCCD -> col 9 Họ và tên -> col 10 SĐT)
      //    + invalid 9-digit CCCD paste validation error + keyboard navigation + Delete
      await scrollGridToCell(pmAPage, 1, 7);
      await pmAPage.mouseClick('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="7"]');
      await sleep(80);
      await pmAPage.pressKey("ArrowRight", "ArrowRight", 39);
      await pmAPage.pressKey("Tab", "Tab", 9);
      await pmAPage.mouseClick('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="7"]');
      await sleep(80);
      const tsvPayload = [formatDdmm(TODAY_VN), "001811000099", "Nguyễn Văn Paste 19Cols", "0909111222"].join("\t");
      const pasteOk = await pmAPage.evaluate((tsv) => {
        const cell = document.querySelector('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="7"]');
        const target = document.activeElement ?? cell;
        if (!target) return false;
        const dt = new DataTransfer();
        dt.setData("text/plain", tsv);
        const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
        target.dispatchEvent(ev);
        return true;
      }, tsvPayload);
      assert.equal(pasteOk, true);
      await pmAPage.waitForSelector('[data-testid="spreadsheet-paste-notice"]');
      assert.equal(await readGridCellText(pmAPage, 1, 8), "001811000099");
      assert.equal(await readGridCellText(pmAPage, 1, 9), "Nguyễn Văn Paste 19Cols");
      assert.equal(await readGridCellText(pmAPage, 1, 10), "0909111222");

      // Delete key clears editable cell on row 1 col 10 (Số điện thoại)
      await scrollGridToCell(pmAPage, 1, 10);
      await pmAPage.mouseClick('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="10"]');
      await sleep(80);
      await pmAPage.pressKey("Delete", "Delete", 46);
      assert.equal(await readGridCellText(pmAPage, 1, 10), "");

      // Invalid 9-digit CCCD paste into col 8 triggers validation error in grid
      await scrollGridToCell(pmAPage, 1, 8);
      await pmAPage.mouseClick('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="8"]');
      await sleep(80);
      await pmAPage.evaluate(() => {
        const cell = document.querySelector('[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="8"]');
        const target = document.activeElement ?? cell;
        const dt = new DataTransfer();
        dt.setData("text/plain", "123456789");
        target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
      });
      await pmAPage.waitForText("1 dòng có lỗi", '[data-testid="spreadsheet-error-summary"]');
      const cccdCellErrTitle = await pmAPage.evaluate(() => {
        const el = document.querySelector(
          '[data-testid="spreadsheet-grid"] [role="row"][aria-rowindex="2"] [role="gridcell"][aria-colindex="8"] [data-cell-state="error"]',
        );
        return el?.getAttribute("title") ?? "";
      });
      assert.ok(cccdCellErrTitle.includes("12") || cccdCellErrTitle.includes("CCCD"), `Expected 9-digit CCCD validation error title, got: ${cccdCellErrTitle}`);

      // 7) Legacy draft WITHOUT national_id: opens cleanly in Grid, blocks official submit, then fill leading-0 CCCD in col 8 -> save -> submit succeeds!
      const legDraftSubId = randomUUID();
      const legDraftCandId = nextUuid();
      const legDraftEntryId = nextUuid();
      {
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [legDraftCandId]);
          await tx.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
            [legDraftSubId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
               employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
             ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, 'hrp-2025-880001', $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
            [
              legDraftEntryId,
              legDraftSubId,
              legDraftCandId,
              OPS_ADMIN.app,
              PRJ_A,
              TODAY_VN,
              JSON.stringify({
                display_name: "Lê Nháp Thiếu CCCD E2E",
                national_id: { state: "omitted" },
                date_of_birth: { state: "unknown" },
                address: { state: "unknown" },
                phone: { state: "unknown" },
              }),
              REC_PM_A,
              TEAM_MAIN,
            ],
          );
          await tx.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id)
             values ($1::uuid, 'ON', $2::date, 1, $3::uuid)`,
            [legDraftEntryId, TODAY_VN, OPS_ADMIN.app],
          );
          await tx.query("commit");
        } catch (err) {
          await tx.query("rollback").catch(() => {});
          throw err;
        } finally {
          tx.release();
        }
      }

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="workspace-mode-legacy"]');
      await adminPage.click('[data-testid="workspace-mode-legacy"]');
      await adminPage.waitForSelector('[data-testid="input-mode-grid"]');
      await adminPage.click('[data-testid="input-mode-grid"]');

      await waitForSubmissionCardById(adminPage, legDraftSubId);
      await clickSubmissionButtonByRef(adminPage, legDraftSubId, "Sửa");
      await adminPage.waitForText("Lê Nháp Thiếu CCCD E2E", '[data-testid="spreadsheet-grid"]');

      await clickSubmissionButtonByRef(adminPage, legDraftSubId, "Gửi duyệt");
      await adminPage.waitForText("thiếu hoặc sai số CCCD", '[aria-label="Danh sách đợt nhập liệu"]');
      const { rows: [subBeforeFix] } = await pool.query(
        "select state from public.direct_entry_submissions where submission_id = $1::uuid",
        [legDraftSubId],
      );
      assert.equal(subBeforeFix.state, "DRAFT", "Missing-CCCD draft must remain DRAFT when submit is blocked");

      const LEG_FIXED_CCCD = "001999111222";
      await fillTextCellInGrid(adminPage, 1, 8, LEG_FIXED_CCCD);
      await adminPage.click('[data-testid="spreadsheet-save"]');
      await adminPage.waitForText("Đã cập nhật bản nháp thành công.", "main");

      const { rows: [entryAfterFix] } = await pool.query(
        "select worker_details->'national_id'->>'value' as cccd from public.direct_entries where entry_id = $1::uuid",
        [legDraftEntryId],
      );
      assert.equal(entryAfterFix.cccd, LEG_FIXED_CCCD, "Leading-zero CCCD must be preserved in DB after grid draft save");

      await clickSubmissionButtonByRef(adminPage, legDraftSubId, "Gửi chính thức");
      await waitForSubmissionStateInDb(legDraftSubId, "SUBMITTED");

      // 8) Mobile 390x844 legacy workspace 0px overflow
      const mobileLegacyPage = await browser.newPage({ width: 390, height: 844, mobile: true });
      try {
        await mobileLegacyPage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
        await mobileLegacyPage.loginViaUi(OPS_ADMIN.email);
        await mobileLegacyPage.click('[data-testid="workspace-mode-legacy"]');
        await mobileLegacyPage.waitForSelector('[data-testid="legacy-direct-entry-workspace"]');
        mobileLayouts.push(await mobileLegacyPage.measureOverflow("mobile:/direct-entry-legacy"));
      } finally {
        await mobileLegacyPage.close();
      }

      return "19 cols verified, HRP-before-CTV gating, A->B+X proxy (Grid + Quick Edit + Sửa bản nháp), reload-failure notice, missing-CCCD->SUBMITTED, 19-col TSV paste+9-digit error+nav+mobile 0px OK";
    }, { pageForFailureSnap: pmAPage });

    await recordCase("REQ4-TWO-STEP-ALIGNMENT-QR-PROXY-CTV", "Two-Step Intake: Step 1 alignment & both QR paths (file + live camera) + stale clear (Desktop+Mobile); Step 2 separate HRP B + CTV X proxy save draft -> reopen -> submit", async () => {
      async function assertStep1Alignment(page, label) {
        const g = await page.evaluate(() => {
          const input = document.querySelector('[data-testid="intake-cccd-input"]');
          const btn = document.querySelector('[data-testid="intake-cccd-lookup-btn"]');
          const form = document.querySelector('[data-testid="intake-unified-search-form"]');
          const hint = [...(form?.querySelectorAll("span, p") ?? [])].find((el) =>
            (el.textContent ?? "").includes("Nhập đủ 12 số CCCD"),
          );
          const resetCount =
            document.querySelectorAll('[data-testid="intake-reset-lookup-btn"]').length +
            [...document.querySelectorAll("button")].filter(
              (b) => (b.textContent ?? "").trim() === "Đổi số tìm kiếm",
            ).length;
          if (!input || !btn || !hint) return { missing: true, resetCount };
          const ir = input.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          const hr = hint.getBoundingClientRect();
          return {
            missing: false,
            resetCount,
            input: { top: ir.top, bottom: ir.bottom, left: ir.left, right: ir.right, height: ir.height },
            btn: { top: br.top, bottom: br.bottom, left: br.left, right: br.right, height: br.height },
            hint: { top: hr.top, bottom: hr.bottom },
          };
        });
        assert.equal(g.missing, false, `${label}: missing Step 1 search geometry`);
        assert.equal(g.resetCount, 0, `${label}: must have 0 'Đổi số tìm kiếm' buttons`);
        assert.ok(g.btn.left >= g.input.right - 1, `${label}: Tìm kiếm button must sit directly right of input`);
        assert.ok(Math.abs(g.btn.height - g.input.height) <= 2, `${label}: button height (${g.btn.height}) != input height (${g.input.height})`);
        assert.ok(Math.abs(g.btn.top - g.input.top) <= 2, `${label}: button top (${g.btn.top}) != input top (${g.input.top})`);
        assert.ok(Math.abs(g.btn.bottom - g.input.bottom) <= 2, `${label}: button bottom (${g.btn.bottom}) != input bottom (${g.input.bottom})`);
        assert.ok(g.hint.top >= g.input.bottom - 1, `${label}: .fieldHint must sit strictly below lookup row`);
      }

      // 1) Step 1 alignment + 0 reset buttons + Enter + Button + auto-lookup + stale clear + BOTH QR paths
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="intake-cccd-input"]');
      await assertStep1Alignment(adminPage, "Desktop 1440x900");
      await snap(adminPage, "24-desktop-step1-aligned.png");

      // Enter key triggers search
      await adminPage.fill('[data-testid="intake-cccd-input"]', wLead.workerCode);
      await adminPage.pressEnter();
      await adminPage.waitForText(wLead.workerCode, '[data-testid="intake-person-search-results"]');

      // Typing immediately clears stale search results
      await adminPage.fill('[data-testid="intake-cccd-input"]', "nguyen van anh");
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="intake-person-search-results"]'),
        undefined,
        { label: "search results cleared immediately on input edit" },
      );
      await adminPage.click('[data-testid="intake-cccd-lookup-btn"]');
      await adminPage.waitForText("Nguyễn Văn Ánh", '[data-testid="intake-person-search-results"]');

      // QR Path 1: image file upload (handleQrImageSelected)
      await adminPage.fill('[data-testid="intake-cccd-input"]', "");
      await adminPage.setFileInputFiles('[data-testid="intake-qr-file-input"]', [validLeadZeroQrPath]);
      await adminPage.waitForSelector('[data-testid="intake-existing-profile-card"]');
      assert.equal(
        await adminPage.evaluate(() => document.querySelector('[data-testid="intake-cccd-input"]')?.value),
        LEAD_ZERO_CCCD,
        "QR file upload must populate leading-zero CCCD",
      );

      // QR Path 2: live camera scan (Desktop 4:3 320x240 aspect ratio, objectFit=contain, centered .cameraStage, manual close + auto-decode)
      async function installCameraMock(targetPage, { width, height, qrRaw }) {
        await targetPage.evaluate(({ w, h, raw }) => {
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          let tick = 0;
          const drawFrame = () => {
            if (!ctx) return;
            ctx.fillStyle = tick % 2 === 0 ? "#0f172a" : "#1e293b";
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#38bdf8";
            ctx.fillRect(Math.floor(w * 0.25), Math.floor(h * 0.25), Math.floor(w * 0.5), Math.floor(h * 0.5));
            tick += 1;
          };
          drawFrame();
          const timer = window.setInterval(drawFrame, 50);
          window.__qrTrackStopCount = 0;
          window.__qrAllowDetect = false;
          Object.defineProperty(navigator, "mediaDevices", {
            configurable: true,
            value: {
              getUserMedia: async () => {
                const stream = canvas.captureStream(15);
                for (const track of stream.getTracks()) {
                  const origStop = track.stop.bind(track);
                  track.stop = () => {
                    window.__qrTrackStopCount += 1;
                    origStop();
                  };
                }
                window.__qrCanvasTimer = timer;
                return stream;
              },
            },
          });
          window.BarcodeDetector = class MockBarcodeDetector {
            async detect() {
              if (!window.__qrAllowDetect) return [];
              return [{ rawValue: raw }];
            }
          };
        }, { w: width, h: height, raw: qrRaw });
      }

      async function verifyCameraAspectAndClose(targetPage, { expectedW, expectedH, label, screenshotName }) {
        await targetPage.click('[data-testid="intake-qr-camera-btn"]');
        await targetPage.waitFor(
          () => {
            const v = document.querySelector('[data-testid="intake-qr-camera-video"]');
            return Boolean(v && v.videoWidth > 0 && v.videoHeight > 0);
          },
          undefined,
          { label: `${label}: camera video playing with non-zero dimensions` },
        );
        await sleep(120);
        const camMetrics = await targetPage.evaluate(() => {
          const box = document.querySelector('[data-testid="intake-qr-camera-box"]');
          const stage = document.querySelector('[data-testid="intake-qr-camera-stage"]');
          const video = document.querySelector('[data-testid="intake-qr-camera-video"]');
          if (!box || !stage || !video) return null;
          const br = box.getBoundingClientRect();
          const sr = stage.getBoundingClientRect();
          const vr = video.getBoundingClientRect();
          const cs = getComputedStyle(video);
          return {
            objectFit: cs.objectFit,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            stageWidth: sr.width,
            stageCenterOffset: Math.abs((sr.left + sr.width / 2) - (br.left + br.width / 2)),
            videoWidthPx: vr.width,
            videoHeightPx: vr.height,
            overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
          };
        });
        assert.ok(camMetrics, `${label}: missing camera metrics`);
        assert.equal(camMetrics.objectFit, "contain", `${label}: camera video objectFit must be contain`);
        assert.equal(camMetrics.videoWidth, expectedW, `${label}: unexpected natural videoWidth`);
        assert.equal(camMetrics.videoHeight, expectedH, `${label}: unexpected natural videoHeight`);
        assert.ok(camMetrics.stageWidth <= 480, `${label}: cameraStage width ${camMetrics.stageWidth} > 480`);
        assert.ok(camMetrics.stageCenterOffset <= 2, `${label}: cameraStage not centered (offset=${camMetrics.stageCenterOffset})`);
        assert.equal(camMetrics.overflowPx, 0, `${label}: camera preview caused horizontal overflow`);
        const naturalRatio = camMetrics.videoWidth / camMetrics.videoHeight;
        const renderedRatio = camMetrics.videoWidthPx / camMetrics.videoHeightPx;
        assert.ok(
          Math.abs(renderedRatio - naturalRatio) < 0.08,
          `${label}: aspect ratio mismatch rendered=${renderedRatio.toFixed(3)} vs natural=${naturalRatio.toFixed(3)}`,
        );
        await snap(targetPage, screenshotName);

        // Manual close stops stream & unmounts video
        await targetPage.click('[data-testid="intake-qr-camera-box"] button[aria-label="Đóng camera"]');
        await targetPage.waitFor(
          () => !document.querySelector('[data-testid="intake-qr-camera-video"]'),
          undefined,
          { label: `${label}: camera video unmounted after manual close` },
        );
        const stopsAfterManual = await targetPage.evaluate(() => window.__qrTrackStopCount);
        assert.ok(stopsAfterManual >= 1, `${label}: manual close must call track.stop()`);

        // Reopen camera -> allow live BarcodeDetector decode -> auto-fills CCCD, triggers lookup, auto-closes camera
        await targetPage.click('[data-testid="intake-qr-camera-btn"]');
        await targetPage.waitFor(
          () => {
            const v = document.querySelector('[data-testid="intake-qr-camera-video"]');
            return Boolean(v && v.videoWidth > 0);
          },
          undefined,
          { label: `${label}: camera reopened for live QR decode` },
        );
        await targetPage.evaluate(() => {
          window.__qrAllowDetect = true;
        });
        await targetPage.waitForSelector('[data-testid="intake-existing-profile-card"]');
        assert.equal(
          await targetPage.evaluate(() => document.querySelector('[data-testid="intake-cccd-input"]')?.value),
          LEAD_ZERO_CCCD,
          `${label}: live camera QR scan must populate leading-zero CCCD`,
        );
        assert.equal(
          await targetPage.evaluate(() => Boolean(document.querySelector('[data-testid="intake-qr-camera-box"]'))),
          false,
          `${label}: live camera box must auto-close after QR decode`,
        );
        const stopsAfterDecode = await targetPage.evaluate(() => window.__qrTrackStopCount);
        assert.ok(stopsAfterDecode >= 2, `${label}: auto-close after QR decode must call track.stop()`);
      }

      const qrPayloadLeadZero = `${LEAD_ZERO_CCCD}||Nguyễn Văn Minh LeadingZero|15051995|Nam|Hà Nội|20102021`;
      await adminPage.fill('[data-testid="intake-cccd-input"]', "");
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="intake-existing-profile-card"]'),
        undefined,
        { label: "existing profile card cleared before live camera QR test" },
      );
      await installCameraMock(adminPage, { width: 320, height: 240, qrRaw: qrPayloadLeadZero });
      await verifyCameraAspectAndClose(adminPage, {
        expectedW: 320,
        expectedH: 240,
        label: "Desktop 1440x900 (4:3)",
        screenshotName: "34-desktop-qr-camera-4x3.png",
      });

      // Mobile 390x844 Step 1 alignment + portrait 3:4 (240x320) QR camera + file upload fallback
      const mobileIntakePage = await browser.newPage({ width: 390, height: 844, mobile: true });
      try {
        await mobileIntakePage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
        await mobileIntakePage.loginViaUi(OPS_ADMIN.email);
        await mobileIntakePage.waitForSelector('[data-testid="intake-cccd-input"]');
        await assertStep1Alignment(mobileIntakePage, "Mobile 390x844");
        mobileLayouts.push(await mobileIntakePage.measureOverflow("mobile:/direct-entry-step1-aligned"));
        await snap(mobileIntakePage, "22-mobile-390x844-step1-aligned.png");

        await installCameraMock(mobileIntakePage, { width: 240, height: 320, qrRaw: qrPayloadLeadZero });
        await verifyCameraAspectAndClose(mobileIntakePage, {
          expectedW: 240,
          expectedH: 320,
          label: "Mobile 390x844 (3:4 portrait)",
          screenshotName: "35-mobile-390x844-qr-camera-3x4.png",
        });
        mobileLayouts.push(await mobileIntakePage.measureOverflow("mobile:/direct-entry-qr-camera"));

        // Verify "Chụp / Chọn ảnh QR" file upload fallback on mobile still decodes & triggers lookup
        await mobileIntakePage.fill('[data-testid="intake-cccd-input"]', "");
        await mobileIntakePage.waitFor(
          () => !document.querySelector('[data-testid="intake-existing-profile-card"]'),
          undefined,
          { label: "mobile existing profile card cleared before QR file fallback" },
        );
        await mobileIntakePage.setFileInputFiles('[data-testid="intake-qr-file-input"]', [validLeadZeroQrPath]);
        await mobileIntakePage.waitForSelector('[data-testid="intake-existing-profile-card"]');
        assert.equal(
          await mobileIntakePage.evaluate(() => document.querySelector('[data-testid="intake-cccd-input"]')?.value),
          LEAD_ZERO_CCCD,
          "Mobile QR image file fallback must decode leading-zero CCCD & run lookup",
        );
      } finally {
        await mobileIntakePage.close();
      }

      // 2) Step 2 HRP & Vendor + Proxy Entry Test #3 (Actor PM_A picks HRP REC_B + CTV_E2E_01 -> Save Draft -> Reopen -> Submit)
      const wStep2Rec = await seedWorkerProfile({
        actor: PM_A,
        cccd: "001822000001",
        displayName: "Đặng Step2 Separate CTV Proxy",
      });

      // Submit HRP and Vendor sources directly first
      for (const [src, workDate, partnerId, expDbProvider, expRec] of [
        ["hrp", YESTERDAY_VN, REC_PM_A, "hrp", REC_PM_A],
        ["vendor", TWO_DAYS_AGO_VN, REC_RPT_VND, "vendor", REC_RPT_VND],
      ]) {
        await pmAPage.goto(`${nextServer.baseUrl}/direct-entry?worker_id=${wStep2Rec.workerId}`);
        await pmAPage.waitForSelector('[data-testid="intake-step-2"]');
        await pmAPage.selectOption('[data-testid="intake-step2-project"]', PRJ_A);
        await pmAPage.fillDdmm("Ngày bắt đầu làm việc", workDate);
        await pmAPage.selectOption('[data-testid="intake-step2-provider"]', src);
        await pmAPage.selectOption('[data-testid="intake-step2-recruiter"]', partnerId);
        await pmAPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");
        await pmAPage.click('[data-testid="intake-step2-submit-btn"]');
        await pmAPage.waitForSelector('[data-testid="intake-step2-success"]');
        const { rows: [epRow] } = await pool.query(
          `select provider_type, recruiter_id::text, collaborator_id
             from public.direct_entries
            where worker_id = $1::uuid and project_id = $2 and first_work_date = $3::date and voided_at is null`,
          [wStep2Rec.workerId, PRJ_A, workDate],
        );
        assert.equal(epRow.provider_type, expDbProvider);
        assert.equal(epRow.recruiter_id, expRec);
        assert.equal(epRow.collaborator_id, null);
      }

      // Proxy Entry Test #3 (Step 2 Save Draft -> Immediate List Update -> Reopen -> Submit)
      const wStep2Proxy = await seedWorkerProfile({
        actor: PM_A,
        cccd: "001822000003",
        displayName: "Đặng Step2 Proxy CTV Draft",
      });
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry?worker_id=${wStep2Proxy.workerId}`);
      await pmAPage.waitForSelector('[data-testid="intake-step-2"]');
      await pmAPage.selectOption('[data-testid="intake-step2-project"]', PRJ_A);
      await pmAPage.fillDdmm("Ngày bắt đầu làm việc", TODAY_VN);

      // Verify Vendor -> CTV clears recruiter AND intake-step2-collaborator is disabled until HRP is selected
      await pmAPage.selectOption('[data-testid="intake-step2-provider"]', "vendor");
      await pmAPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_RPT_VND);
      await pmAPage.selectOption('[data-testid="intake-step2-provider"]', "ctv");
      assert.equal(
        await pmAPage.evaluate(
          () =>
            document.querySelector('[data-testid="intake-step2-recruiter"]')?.getAttribute("data-selected-value") ??
            document.querySelector('[data-testid="intake-step2-recruiter"]')?.value,
        ),
        "",
        "Step 2: Vendor -> CTV must clear recruiter",
      );
      await pmAPage.waitForSelector('[data-testid="intake-step2-collaborator"]');
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="intake-step2-collaborator"]')?.disabled)),
        true,
        "Step 2: intake-step2-collaborator must be disabled until HRP is selected",
      );

      // Pick HRP B (REC_B) -> CTV X (CTV_E2E_01) -> Save Draft
      await pmAPage.selectOption('[data-testid="intake-step2-recruiter"]', REC_B);
      assert.equal(
        await pmAPage.evaluate(() => Boolean(document.querySelector('[data-testid="intake-step2-collaborator"]')?.disabled)),
        false,
        "Step 2: intake-step2-collaborator must unlock once HRP B is selected",
      );
      await pmAPage.selectOption('[data-testid="intake-step2-collaborator"]', CTV_01_ID);
      await pmAPage.selectOption('[data-testid="intake-step2-labor-type"]', "TEMPORARY");
      await snap(pmAPage, "23-desktop-step2-ctv-proxy.png");

      await pmAPage.click('[data-testid="intake-step2-save-draft-btn"]');
      await pmAPage.waitForSelector('[data-testid="intake-step2-success"]');

      const { rows: [step2DraftRow] } = await pool.query(
        `select e.submission_id::text, e.provider_type, e.recruiter_id::text, e.collaborator_id, s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.worker_id = $1::uuid and e.project_id = $2 and e.first_work_date = $3::date and e.voided_at is null`,
        [wStep2Proxy.workerId, PRJ_A, TODAY_VN],
      );
      assert.equal(step2DraftRow.provider_type, "hrp");
      assert.equal(step2DraftRow.recruiter_id, REC_B);
      assert.equal(step2DraftRow.collaborator_id, CTV_01_ID);
      assert.equal(step2DraftRow.submission_state, "DRAFT");

      // Draft list updates immediately -> click "Sửa" on that card -> verify CTV + B + X -> Submit
      const step2Ref = step2DraftRow.submission_id.slice(0, 8);
      await pmAPage.waitForText(`Mã ${step2Ref}`, '[aria-label="Danh sách đợt nhập liệu"]');
      const editClicked = await pmAPage.evaluate((refCode) => {
        const cards = [...document.querySelectorAll('[aria-label="Danh sách đợt nhập liệu"] li')];
        const card = cards.find((li) => (li.textContent ?? "").includes(`Mã ${refCode}`));
        const btn = card && [...card.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "Sửa");
        if (!btn) return false;
        btn.click();
        return true;
      }, step2Ref);
      assert.equal(editClicked, true, `Could not click Sửa on Step 2 draft Mã ${step2Ref}`);

      await pmAPage.waitForText("Đặng Step2 Proxy CTV Draft", '[data-testid="spreadsheet-grid"]');
      await pmAPage.waitForSelector('[data-testid="contextual-quick-edit"]:not([disabled])');
      await pmAPage.click('[data-testid="contextual-quick-edit"]');
      await pmAPage.waitForSelector('[data-testid="persisted-provider"]');
      const reopenedStep2 = await pmAPage.evaluate(() => ({
        provider: document.querySelector('[data-testid="persisted-provider"]')?.value ?? "",
        recruiter: document.querySelector('[data-testid="persisted-recruiter"]')?.value ?? "",
        collaborator: document.querySelector('[data-testid="persisted-collaborator"]')?.value ?? "",
      }));
      assert.equal(reopenedStep2.provider, "ctv");
      assert.equal(reopenedStep2.recruiter, REC_B);
      assert.equal(reopenedStep2.collaborator, CTV_01_ID);
      await pmAPage.clickButtonByText("Quay lại danh sách", '[role="dialog"]');
      await pmAPage.waitFor(
        () => !document.querySelector('[data-testid="persisted-provider"]'),
        undefined,
        { label: "Step 2 reopened drawer closed" },
      );

      const submitClicked = await pmAPage.evaluate((refCode) => {
        const cards = [...document.querySelectorAll('[aria-label="Danh sách đợt nhập liệu"] li')];
        const card = cards.find((li) => (li.textContent ?? "").includes(`Mã ${refCode}`));
        const btn = card && [...card.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "Gửi duyệt");
        if (!btn) return false;
        btn.click();
        return true;
      }, step2Ref);
      assert.equal(submitClicked, true, `Could not click Gửi duyệt on Step 2 draft Mã ${step2Ref}`);

      for (let i = 0; i < 60; i += 1) {
        const { rows: [subNow] } = await pool.query(
          "select state from public.direct_entry_submissions where submission_id = $1::uuid",
          [step2DraftRow.submission_id],
        );
        if (subNow?.state === "SUBMITTED") break;
        await sleep(100);
      }
      const { rows: [step2SubmittedRow] } = await pool.query(
        `select e.recruiter_id::text, e.collaborator_id, s.state as submission_state
           from public.direct_entries e
           join public.direct_entry_submissions s on s.submission_id = e.submission_id
          where e.worker_id = $1::uuid and e.project_id = $2 and e.first_work_date = $3::date and e.voided_at is null`,
        [wStep2Proxy.workerId, PRJ_A, TODAY_VN],
      );
      assert.equal(step2SubmittedRow.recruiter_id, REC_B);
      assert.equal(step2SubmittedRow.collaborator_id, CTV_01_ID);
      assert.equal(step2SubmittedRow.submission_state, "SUBMITTED");

      return "Step 1 alignment + Enter + Button + auto-lookup + stale clear + QR file & live camera OK; Step 2 HRP/Vendor + A->B+X proxy save draft -> reopen -> SUBMITTED OK";
    }, { pageForFailureSnap: adminPage });

    await recordCase("R3-ROOT-ACCOUNT-AND-EDIT-GATES", "R3: unauthorized actor hides Đổi số CCCD; 0-episode root provision + Worker Portal empty history; multi-episode shared state", async () => {
      // Seed a multi-project worker (PRJ_A + PRJ_B) so PM_A has can_intake_edit=true on PRJ_A
      // while lacking cross-project privileged CCCD authority (can_privileged_edit_cccd=false).
      const MULTI_CCCD = "001666777888";
      const wMulti = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: MULTI_CCCD,
        displayName: "Phạm Hai Đợt Cùng Hồ Sơ",
        phone: "0906667888",
      });
      const epMultiA = await seedAttachProject({
        actor: PM_A,
        workerId: wMulti.workerId,
        projectId: PRJ_A,
        firstWorkDate: TWO_DAYS_AGO_VN,
        recruiterId: REC_PM_A,
      });
      await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wMulti.workerId,
        projectId: PRJ_B,
        firstWorkDate: YESTERDAY_VN,
        recruiterId: REC_PM_B,
      });

      // 1) Unauthorized actor (PM_A on multi-project worker) does NOT see "Đổi số CCCD" in unified edit form
      await pmAPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=recruited&project_id=${PRJ_A}&entry_id=${epMultiA.entry_id}`,
      );
      await pmAPage.waitForText(wMulti.workerCode);
      await pmAPage.clickButtonByText("Xem chi tiết");
      await pmAPage.waitForSelector('[data-testid="worker-detail-dialog"]');
      await pmAPage.click('[data-testid="worker-detail-edit-btn"]');
      await pmAPage.waitForSelector('[data-testid="worker-detail-edit-form"]');
      const pmCccdBtnCount = await pmAPage.evaluate(
        () => document.querySelectorAll('[data-testid="root-edit-change-cccd-btn"]').length,
      );
      assert.equal(pmCccdBtnCount, 0, "PM without can_privileged_edit_cccd must NOT see Đổi số CCCD");
      await pmAPage.pressEscape();

      // 2) 0-episode verified profile in Tab "Hồ sơ NLĐ" provisions account -> logs into Worker Portal seeing clean empty history
      const ZERO_R3_CCCD = "001888999001";
      const wZeroR3 = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: ZERO_R3_CCCD,
        displayName: "Nguyễn Văn Không Đợt R3",
        phone: "0908889001",
      });
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=profiles`);
      await adminPage.waitForSelector('[data-testid="root-profile-search-panel"]');
      await adminPage.fill('[data-testid="root-profile-search-input"]', wZeroR3.workerCode);
      await adminPage.click('[data-testid="root-profile-search-submit"]');
      await adminPage.waitForSelector(`[data-testid="root-profile-provision-${wZeroR3.workerCode}"]`);
      await adminPage.click(`[data-testid="root-profile-provision-${wZeroR3.workerCode}"]`);
      await adminPage.waitForSelector(`[data-testid="root-profile-account-exists-${wZeroR3.workerCode}"]`);

      const zeroPortalPage = await browser.newPage({ width: 1280, height: 800 });
      try {
        await zeroPortalPage.goto(`${nextServer.workerBaseUrl}/login`);
        await zeroPortalPage.loginViaUi(ZERO_R3_CCCD, "hrp12345", "/worker");
        await zeroPortalPage.goto(`${nextServer.workerBaseUrl}/worker/history`);
        await zeroPortalPage.waitForText("Chưa có đợt làm việc đã xác minh");
      } finally {
        await zeroPortalPage.close();
      }

      // 3) Multi-episode rows for same worker share root-profile account state in "Đợt làm việc"
      await adminPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=all&worker_id=${encodeURIComponent(wMulti.workerId)}`,
      );
      await adminPage.waitFor(
        () => document.querySelectorAll('[data-account-action="provision"]').length === 2,
        undefined,
        { label: "Both episodes of wMulti show provision button before provisioning" },
      );
      await adminPage.click('[data-account-action="provision"]');
      await adminPage.waitFor(
        () =>
          document.querySelectorAll('[data-account-action="provision"]').length === 0 &&
          document.querySelectorAll('[data-account-action="reset-password"]').length === 2,
        undefined,
        { label: "Provisioning one row updates all rows sharing worker_id immediately" },
      );
      return `PM hides Đổi số CCCD; 0-ep ${wZeroR3.workerCode} provisioned + /worker/history empty; multi-episode ${wMulti.workerCode} synced`;
    }, { pageForFailureSnap: adminPage });

    await recordCase("R4-MA-NLD-MA-DOT-EXCEL", "R4: 2-episode shared NLD-/distinct Mã đợt hrp-, historical unlinked hrp- search & WorkerDetailDialog, live Excel template col 1/2 + legacy ('Mã đợt cũ'/'Mã nhân viên') & new ('Mã đợt') imports", async () => {
      // 1) 1 worker with 2 episodes -> shared NLD- & distinct Mã đợt: hrp-YYYY-NNNNNN on Desktop + Mobile + WorkerDetailDialog
      const wR4TwoEps = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: "001944000010",
        displayName: "Nguyễn Hai Đợt Mã Đợt R4",
        phone: "0909440010",
      });
      const epR4One = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wR4TwoEps.workerId,
        projectId: PRJ_A,
        firstWorkDate: TWO_DAYS_AGO_VN,
        recruiterId: REC_PM_A,
      });
      const epR4Two = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wR4TwoEps.workerId,
        projectId: PRJ_B,
        firstWorkDate: TODAY_VN,
        recruiterId: REC_PM_B,
      });
      const epR4OneRow = await readEntryState(epR4One.entry_id);
      const epR4TwoRow = await readEntryState(epR4Two.entry_id);
      assert.notEqual(epR4OneRow.employee_code, epR4TwoRow.employee_code);

      await adminPage.goto(
        `${nextServer.baseUrl}/direct-entry/workers?scope=all&worker_id=${encodeURIComponent(wR4TwoEps.workerId)}`,
      );
      await adminPage.waitFor(
        () => document.querySelectorAll("tbody tr").length === 2,
        undefined,
        { label: "2 episodes rendered for wR4TwoEps" },
      );
      const twoEpTableCheck = await adminPage.evaluate(() => {
        const rows = [...document.querySelectorAll("tbody tr")].map((tr) => ({
          workerCode: tr.querySelector('[data-testid="worker-row-worker-code"]')?.textContent?.trim() ?? "",
          text: tr.textContent ?? "",
        }));
        return {
          rows,
          hasLegacyLabel: (document.body.innerText ?? "").includes("Mã đợt cũ"),
        };
      });
      assert.equal(twoEpTableCheck.hasLegacyLabel, false, "Đợt làm việc table must have zero 'Mã đợt cũ' text");
      assert.ok(
        twoEpTableCheck.rows.every((r) => r.workerCode === wR4TwoEps.workerCode),
        `Both rows must share ${wR4TwoEps.workerCode}: ${JSON.stringify(twoEpTableCheck.rows)}`,
      );
      const allRowTexts = twoEpTableCheck.rows.map((r) => r.text).join("\n");
      assert.ok(allRowTexts.includes(`Mã đợt: ${epR4OneRow.employee_code}`), "Missing first Mã đợt line");
      assert.ok(allRowTexts.includes(`Mã đợt: ${epR4TwoRow.employee_code}`), "Missing second Mã đợt line");
      await snap(adminPage, "28-desktop-workers-madot-2episodes.png");

      await adminPage.clickButtonByText("Xem chi tiết");
      await adminPage.waitForSelector('[data-testid="worker-detail-dialog"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-documents"]');
      const detailTwoEpCheck = await adminPage.evaluate(() => {
        const dlg = document.querySelector('[data-testid="worker-detail-dialog"]');
        const desc = document.querySelector("#worker-detail-description")?.textContent ?? "";
        const dts = [...(dlg?.querySelectorAll("dt") ?? [])].map((el) => el.textContent?.trim() ?? "");
        return {
          desc,
          dts,
          hasLegacyLabel: (dlg?.textContent ?? "").includes("Mã đợt cũ"),
        };
      });
      assert.ok(
        detailTwoEpCheck.desc.includes(`Mã NLĐ: ${wR4TwoEps.workerCode} · Mã đợt: hrp-`),
        `Unexpected WorkerDetailDialog description: ${detailTwoEpCheck.desc}`,
      );
      assert.ok(detailTwoEpCheck.dts.includes("Mã đợt"), `Expected <dt>Mã đợt</dt> in ${JSON.stringify(detailTwoEpCheck.dts)}`);
      assert.equal(detailTwoEpCheck.hasLegacyLabel, false, "WorkerDetailDialog must have zero 'Mã đợt cũ' text");
      await snap(adminPage, "30-desktop-worker-detail-madot.png");
      await adminPage.pressEscape();
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-detail-dialog"]'),
        undefined,
        { label: "WorkerDetailDialog closed after Escape" },
      );

      const mobMadotPage = await browser.newPage({ width: 390, height: 844, mobile: true });
      try {
        await mobMadotPage.goto(
          `${nextServer.baseUrl}/login?next=${encodeURIComponent(`/direct-entry/workers?scope=all&worker_id=${wR4TwoEps.workerId}`)}`,
        );
        await mobMadotPage.loginViaUi(OPS_ADMIN.email);
        await mobMadotPage.waitForText(wR4TwoEps.workerCode);
        mobileLayouts.push(await mobMadotPage.measureOverflow("mobile:/direct-entry/workers-madot-2episodes"));
        await snap(mobMadotPage, "29-mobile-390x844-workers-madot-2episodes.png");
        await mobMadotPage.clickButtonByText("Xem chi tiết");
        await mobMadotPage.waitForSelector('[data-testid="worker-detail-dialog"]');
        await mobMadotPage.waitForSelector('[data-testid="worker-detail-documents"]');
        mobileLayouts.push(await mobMadotPage.measureOverflow("mobile:WorkerDetailDialog-madot"));
        await snap(mobMadotPage, "31-mobile-390x844-worker-detail-madot.png");
      } finally {
        await mobMadotPage.close();
      }

      // 2) Historical unlinked row (no NLD-): searchable by hrp- in directory search & WorkerDetailDialog shows Mã đợt: hrp-...
      const R4_UNLINKED_CODE = "hrp-2025-940099";
      {
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          const cId = nextUuid();
          const sId = nextUuid();
          const eId = nextUuid();
          const rId = nextUuid();
          await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [cId]);
          await tx.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at) values ($1::uuid, $2::uuid, 'SUBMITTED', now())",
            [sId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id,
               project_id, first_work_date, employee_code, worker_details,
               recruiter_id, team_id, provider_type, labor_type, version,
               intake_confirmation_status, intake_confirmed_at
             ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, 'CONFIRMED', now())`,
            [
              eId,
              sId,
              cId,
              OPS_ADMIN.app,
              PRJ_A,
              YESTERDAY_VN,
              R4_UNLINKED_CODE,
              JSON.stringify({
                display_name: "Lê Lịch Sử Chưa Gắn NLD R4",
                national_id: { state: "provided", value: "001944000099" },
                date_of_birth: { state: "provided", value: "1992-05-10" },
                phone: { state: "unknown" },
                address: { state: "unknown" },
              }),
              REC_PM_A,
              TEAM_MAIN,
            ],
          );
          await tx.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Seed R4 unlinked')",
            [rId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
             values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
            [eId, YESTERDAY_VN, OPS_ADMIN.app, rId],
          );
          await tx.query("commit");
        } catch (err) {
          await tx.query("rollback").catch(() => {});
          throw err;
        } finally {
          tx.release();
        }
      }

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?scope=all`);
      const mainSearchSel = 'input[type="search"]:not([data-testid="root-profile-search-input"])';
      await adminPage.fill(mainSearchSel, R4_UNLINKED_CODE);
      await adminPage.waitFor(
        (code) => {
          const rows = [...document.querySelectorAll("tbody tr")];
          return rows.length === 1 && (rows[0].textContent ?? "").includes(code);
        },
        R4_UNLINKED_CODE,
        { label: `Directory search by ${R4_UNLINKED_CODE} returns exact unlinked row` },
      );
      const unlinkedRowCheck = await adminPage.evaluate(() => {
        const tr = document.querySelector("tbody tr");
        return {
          workerCodeBadges: tr?.querySelectorAll('[data-testid="worker-row-worker-code"]').length ?? 0,
          madotSpanTitle: tr?.querySelector('span[title="Mã đợt"]')?.textContent?.trim() ?? "",
        };
      });
      assert.equal(unlinkedRowCheck.workerCodeBadges, 0, "Unlinked row must have 0 NLD- badges");
      assert.equal(unlinkedRowCheck.madotSpanTitle, R4_UNLINKED_CODE, "Unlinked row must show hrp- Mã đợt");

      await adminPage.clickButtonByText("Xem chi tiết");
      await adminPage.waitForSelector('[data-testid="worker-detail-dialog"]');
      await adminPage.waitForSelector('[data-testid="worker-detail-documents"]');
      const unlinkedDetailCheck = await adminPage.evaluate(() => {
        const dlg = document.querySelector('[data-testid="worker-detail-dialog"]');
        return {
          desc: document.querySelector("#worker-detail-description")?.textContent?.trim() ?? "",
          dts: [...(dlg?.querySelectorAll("dt") ?? [])].map((el) => el.textContent?.trim() ?? ""),
          hasLegacyLabel: (dlg?.textContent ?? "").includes("Mã đợt cũ"),
        };
      });
      assert.equal(unlinkedDetailCheck.desc, `Mã đợt: ${R4_UNLINKED_CODE}`, `Unexpected unlinked dialog description: ${unlinkedDetailCheck.desc}`);
      assert.ok(unlinkedDetailCheck.dts.includes("Mã đợt"), `Expected <dt>Mã đợt</dt> in unlinked dialog: ${JSON.stringify(unlinkedDetailCheck.dts)}`);
      assert.equal(unlinkedDetailCheck.hasLegacyLabel, false, "Unlinked WorkerDetailDialog must have zero 'Mã đợt cũ' text");
      await adminPage.pressEscape();
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-detail-dialog"]'),
        undefined,
        { label: "Unlinked WorkerDetailDialog closed" },
      );

      // 3) Downloaded/generated Excel template col 1 = Mã NLĐ, col 2 = Mã đợt + live UI Excel imports (Mã đợt cũ, Mã nhân viên, Mã đợt)
      await adminPage.goto(`${nextServer.baseUrl}/direct-entry`);
      await adminPage.waitForSelector('[data-testid="open-excel-import-dialog"]');
      await adminPage.click('[data-testid="open-excel-import-dialog"]');
      await adminPage.waitForSelector('[data-testid="batch-download-template"]');

      await adminPage.evaluate(() => {
        window.__capturedTemplateBlob = null;
        if (!window.__origCreateObjectURL) {
          window.__origCreateObjectURL = URL.createObjectURL.bind(URL);
        }
        URL.createObjectURL = (blob) => {
          window.__capturedTemplateBlob = blob;
          return window.__origCreateObjectURL(blob);
        };
      });
      await adminPage.click('[data-testid="batch-download-template"]');
      await adminPage.waitFor(() => Boolean(window.__capturedTemplateBlob), undefined, {
        label: "Generated .xlsx template blob captured",
      });
      const templateBase64 = await adminPage.evaluate(async () => {
        const buf = new Uint8Array(await window.__capturedTemplateBlob.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
        return btoa(bin);
      });
      const tplWb = new ExcelJS.Workbook();
      await tplWb.xlsx.load(Buffer.from(templateBase64, "base64"));
      const tplHeaders = tplWb.worksheets[0].getRow(1).values.slice(1);
      assert.equal(tplHeaders[0], "Mã NLĐ", `Template Col 1 must be 'Mã NLĐ', got: ${tplHeaders[0]}`);
      assert.equal(tplHeaders[1], "Mã đợt", `Template Col 2 must be 'Mã đợt', got: ${tplHeaders[1]}`);
      await adminPage.click('[data-testid="batch-close-footer"]');

      // Live UI import of ALL 3 template header variants ("Mã đợt cũ", "Mã nhân viên", "Mã đợt")
      const importVariants = [
        { label: "legacy-madotcu", codeHeader: "Mã đợt cũ", cccd: "001944110001", name: "Nguyễn Import Mẫu Cũ 1", empCode: "hrp-2025-941001" },
        { label: "legacy-manhanvien", codeHeader: "Mã nhân viên", cccd: "001944110002", name: "Trần Import Nhân Viên 2", empCode: "hrp-2025-941002" },
        { label: "new-madot", codeHeader: "Mã đợt", cccd: "001944110003", name: "Phạm Import Mã Đợt Mới 3", empCode: "hrp-2025-941003" },
      ];
      for (const v of importVariants) {
        const wbVar = new ExcelJS.Workbook();
        const wsVar = wbVar.addWorksheet("Import");
        wsVar.addRow([
          "Mã NLĐ",
          v.codeHeader,
          "CMT/CCCD",
          "Họ và tên",
          "Dự án",
          "Ngày bắt đầu làm việc",
          "Người tuyển / Vendor",
          "Loại hình LĐ",
          "Trạng thái làm việc",
        ]);
        const dataRow = wsVar.addRow([
          "",
          v.empCode,
          v.cccd,
          v.name,
          "Dự Án P6 A (Hà Nội)",
          formatDdmm(TODAY_VN),
          "Recruiter PM A",
          "Thời vụ",
          "Đang làm",
        ]);
        dataRow.getCell(3).numFmt = "@";
        const filePath = path.join(tmpDir, `r4-import-${v.label}.xlsx`);
        await wbVar.xlsx.writeFile(filePath);

        await adminPage.click('[data-testid="open-excel-import-dialog"]');
        await adminPage.waitForSelector('[data-testid="batch-upload-xlsx"]');
        const hasClearBtn = await adminPage.evaluate(
          () => Boolean(document.querySelector('[data-testid="batch-clear"]')),
        );
        if (hasClearBtn) {
          await adminPage.click('[data-testid="batch-clear"]');
          await adminPage.waitFor(
            () =>
              !document.querySelector('[data-testid="batch-preview-table"]') &&
              !document.querySelector('[data-testid="batch-commit-result"]'),
            undefined,
            { label: `${v.label}: cleared previous Excel batch state` },
          );
        }
        await adminPage.setFileInputFiles('[data-testid="batch-upload-xlsx"]', [filePath]);
        await adminPage.waitForSelector('[data-testid="batch-preview-table"]');
        await adminPage.waitForText(v.cccd, '[data-testid="batch-preview-table"]');
        const unknownCount = await adminPage.evaluate(
          () => document.querySelectorAll('[data-testid="batch-unknown-headers"]').length,
        );
        assert.equal(unknownCount, 0, `${v.label} (${v.codeHeader}) must produce 0 unknownHeaders`);
        await adminPage.waitForText("Tạo hồ sơ mới", '[data-testid="batch-row-badges-0"]');
        await adminPage.waitForSelector('[data-testid="batch-commit-submitted"]:not([disabled])');
        await adminPage.click('[data-testid="batch-commit-submitted"]');
        await adminPage.waitForSelector('[data-testid="batch-commit-result"]');
        await adminPage.click('[data-testid="batch-close-footer"]');

        const { rows: [committedRow] } = await pool.query(
          `select wp.worker_code, de.employee_code
             from public.worker_profiles wp
             join public.direct_entries de on de.worker_id = wp.worker_id and de.voided_at is null
            where wp.national_id_normalized = $1 and wp.merged_into_worker_id is null`,
          [v.cccd],
        );
        assert.ok(committedRow?.worker_code?.startsWith("NLD-"), `${v.label}: expected committed NLD- profile`);
        assert.ok(committedRow?.employee_code?.startsWith("hrp-"), `${v.label}: expected committed hrp- episode`);
      }

      return `2-eps shared=${wR4TwoEps.workerCode}, unlinked=${R4_UNLINKED_CODE}, template col1='Mã NLĐ' col2='Mã đợt', 3/3 Excel header variants ('Mã đợt cũ','Mã nhân viên','Mã đợt') zero unknownHeaders + committed`;
    }, { pageForFailureSnap: adminPage });

    await recordCase("R4-AUTO-MERGE-AND-ACCOUNT-CONFLICT", "R4: Hợp nhất tự động (beyond page 1, preview reasons, PM 403, badge update, idempotent rerun) + R3 verified account-link conflict guard (409 REVIEW_HOLD_ACCOUNT_CONFLICT)", async () => {
      async function seedR4LegacyEntry({
        workerId = null,
        cccd,
        displayName,
        dob = "1993-04-12",
        projectId = PRJ_A,
        firstWorkDate = YESTERDAY_VN,
        employeeCode,
      }) {
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          const cId = nextUuid();
          const sId = nextUuid();
          const eId = nextUuid();
          const rId = nextUuid();
          await tx.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [cId]);
          await tx.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at) values ($1::uuid, $2::uuid, 'SUBMITTED', now())",
            [sId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id,
               project_id, first_work_date, employee_code, worker_details,
               recruiter_id, team_id, provider_type, labor_type, version, worker_id
             ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid)`,
            [
              eId,
              sId,
              cId,
              OPS_ADMIN.app,
              projectId,
              firstWorkDate,
              employeeCode,
              JSON.stringify({
                display_name: displayName,
                national_id: { state: "provided", value: cccd },
                date_of_birth: dob ? { state: "provided", value: dob } : { state: "unknown" },
                phone: { state: "provided", value: "0909555123" },
                address: { state: "provided", value: "Hà Nội" },
              }),
              REC_PM_A,
              TEAM_MAIN,
              workerId,
            ],
          );
          await tx.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Seed R4 hold entry')",
            [rId, OPS_ADMIN.app],
          );
          await tx.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
             values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
            [eId, firstWorkDate, OPS_ADMIN.app, rId],
          );
          await tx.query("commit");
          return eId;
        } catch (err) {
          await tx.query("rollback").catch(() => {});
          throw err;
        } finally {
          tx.release();
        }
      }

      // 1) Eligible cluster 1 placed BEYOND page 1 (created_at = now() - interval '10 days')
      const R4_ELIG_1_CCCD = "001950000001";
      const eElig1a = await seedR4LegacyEntry({
        cccd: R4_ELIG_1_CCCD,
        displayName: "Nguyễn Tự Động Một",
        dob: "1992-03-14",
        projectId: PRJ_A,
        firstWorkDate: TWO_DAYS_AGO_VN,
        employeeCode: "hrp-2025-950001",
      });
      const eElig1b = await seedR4LegacyEntry({
        cccd: R4_ELIG_1_CCCD,
        displayName: "NGUYỄN TỰ ĐỘNG MỘT",
        dob: "1992-03-14",
        projectId: PRJ_B,
        firstWorkDate: YESTERDAY_VN,
        employeeCode: "hrp-2025-950002",
      });
      const { rows: [hElig1] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid], now() - interval '10 days')
         returning hold_id::text`,
        [R4_ELIG_1_CCCD, eElig1a, eElig1b],
      );

      // 2) Eligible cluster 2 on page 1 with clean unlinked worker_accounts row -> auto-creates VERIFIED link
      const R4_ELIG_2_CCCD = "001950000002";
      const eElig2 = await seedR4LegacyEntry({
        cccd: R4_ELIG_2_CCCD,
        displayName: "Trần Tự Động Hai",
        dob: "1993-07-22",
        projectId: PRJ_A,
        firstWorkDate: YESTERDAY_VN,
        employeeCode: "hrp-2025-950003",
      });
      const elig2Auth = nextUuid();
      const elig2App = nextUuid();
      const elig2WaId = nextUuid();
      const elig2Login = `nld_${sha256(`r4_elig2_${R4_ELIG_2_CCCD}`).slice(0, 32)}`;
      await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [elig2Auth, `${elig2Login}@worker.hrpartner.local`]);
      await pool.query(
        "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Trần Tự Động Hai', true, true, 1)",
        [elig2App, elig2Auth],
      );
      await pool.query(
        `insert into public.worker_accounts (
           worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2, $3, $4, $5::uuid, 'Trần Tự Động Hai', 'ACTIVE', now())`,
        [elig2WaId, R4_ELIG_2_CCCD, R4_ELIG_2_CCCD.slice(-4), elig2Login, elig2App],
      );
      const { rows: [hElig2] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid], now() + interval '20 seconds')
         returning hold_id::text`,
        [R4_ELIG_2_CCCD, eElig2],
      );

      // 3) Same-CCCD cluster with different names must merge using the latest name
      const R4_NAME_CONF_CCCD = "001950000003";
      const eName1 = await seedR4LegacyEntry({
        cccd: R4_NAME_CONF_CCCD,
        displayName: "Lê Xung Đột Tên A",
        dob: "1991-01-01",
        projectId: PRJ_A,
        employeeCode: "hrp-2025-950004",
      });
      const eName2 = await seedR4LegacyEntry({
        cccd: R4_NAME_CONF_CCCD,
        displayName: "Phạm Xung Đột Tên B",
        dob: "1991-01-01",
        projectId: PRJ_B,
        employeeCode: "hrp-2025-950005",
      });
      const { rows: [hNameConf] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid], now() + interval '22 seconds')
         returning hold_id::text`,
        [R4_NAME_CONF_CCCD, eName1, eName2],
      );

      // 4) R3 account-link conflict cluster (verified worker_account_entry_links row belongs to another worker_id)
      const wOtherAccountOwner = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: "001950000099",
        displayName: "Hồ Sơ Chủ Sở Hữu Tài Khoản R3",
      });
      const epOtherAccountOwner = await seedAttachProject({
        actor: OPS_ADMIN,
        workerId: wOtherAccountOwner.workerId,
        projectId: PRJ_A,
        firstWorkDate: TWO_DAYS_AGO_VN,
        recruiterId: REC_PM_A,
      });
      const R4_ACC_CONF_CCCD = "001950000004";
      const eAccConf = await seedR4LegacyEntry({
        cccd: R4_ACC_CONF_CCCD,
        displayName: "Đặng Xung Đột Tài Khoản R3",
        dob: "1994-05-05",
        projectId: PRJ_A,
        employeeCode: "hrp-2025-950006",
      });
      const confAuth = nextUuid();
      const confApp = nextUuid();
      const confWaId = nextUuid();
      const confLogin = `nld_${sha256(`r4_conf_${R4_ACC_CONF_CCCD}`).slice(0, 32)}`;
      await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [confAuth, `${confLogin}@worker.hrpartner.local`]);
      await pool.query(
        "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Đặng Xung Đột Tài Khoản R3', true, true, 1)",
        [confApp, confAuth],
      );
      await pool.query(
        `insert into public.worker_accounts (
           worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2, $3, $4, $5::uuid, 'Đặng Xung Đột Tài Khoản R3', 'ACTIVE', now())`,
        [confWaId, R4_ACC_CONF_CCCD, R4_ACC_CONF_CCCD.slice(-4), confLogin, confApp],
      );
      await pool.query(
        `insert into public.worker_account_entry_links (
           worker_account_id, entry_id, link_state, verified_cccd_snapshot,
           verified_entry_version, verified_at, verified_by_app_user_id
         ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)`,
        [confWaId, epOtherAccountOwner.entry_id, R4_ACC_CONF_CCCD, OPS_ADMIN.app],
      );
      const { rows: [hAccConf] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid], now() + interval '30 seconds')
         returning hold_id::text`,
        [R4_ACC_CONF_CCCD, eAccConf],
      );

      // 5) Transfer hold (AMBIGUOUS_MULTI_SOURCE_TRANSFER)
      const wTransferR4 = await seedWorkerProfile({
        actor: OPS_ADMIN,
        cccd: "001950000005",
        displayName: "Ngô Chuyển Dự Án R4",
      });
      await seedAttachProject({ actor: OPS_ADMIN, workerId: wTransferR4.workerId, projectId: PRJ_A, firstWorkDate: TWO_DAYS_AGO_VN, recruiterId: REC_PM_A });
      await seedAttachProject({ actor: OPS_ADMIN, workerId: wTransferR4.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
      const epTransferR4C = await seedAttachProject({ actor: OPS_ADMIN, workerId: wTransferR4.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
      const hTransferR4Id = epTransferR4C.reconciliation_hold_id;
      assert.ok(hTransferR4Id, "Expected AMBIGUOUS_MULTI_SOURCE_TRANSFER hold");

      // PM_A (non-review user): button hidden + direct GET/POST auto-merge returns 403
      await pmAPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=review-holds`);
      await pmAPage.waitForSelector('[data-testid="workers-page-tab-workers"]');
      assert.equal(
        await pmAPage.evaluate(() => document.querySelectorAll('[data-testid="worker-review-holds-auto-merge-btn"]').length),
        0,
        "Non-review PM must NOT see worker-review-holds-auto-merge-btn",
      );
      const pmGetAutoMerge = await pmAPage.browserFetchJson("/api/direct-entry/worker-profiles/review-holds/auto-merge");
      assert.equal(pmGetAutoMerge.status, 403, `Expected 403 on PM GET auto-merge, got ${pmGetAutoMerge.status}`);
      const pmPostAutoMerge = await pmAPage.browserFetchJson("/api/direct-entry/worker-profiles/review-holds/auto-merge", {
        method: "POST",
        body: { note: "PM unauthorized test" },
      });
      assert.equal(pmPostAutoMerge.status, 403, `Expected 403 on PM POST auto-merge, got ${pmPostAutoMerge.status}`);

      // OPS_ADMIN opens Hợp nhất tự động dialog
      const { rows: [openBeforeRow] } = await pool.query(
        "select count(*)::int as cnt from public.worker_identity_review_holds where hold_status = 'OPEN'",
      );
      const initialOpenCount = openBeforeRow.cnt;
      assert.ok(initialOpenCount > 50, `Expected >50 OPEN holds to verify full-queue scan beyond page 1, got ${initialOpenCount}`);

      await adminPage.goto(`${nextServer.baseUrl}/direct-entry/workers?tab=review-holds`);
      await adminPage.waitForSelector('[data-testid="worker-review-holds-auto-merge-btn"]');
      await adminPage.waitForText(String(initialOpenCount), '[data-testid="workers-page-tab-review-holds-badge"]');

      // Confirm beyond-page-1 eligible hold hElig1 is NOT on page 1
      const elig1OnPage1 = await adminPage.evaluate(
        (id) => Boolean(document.querySelector(`[data-testid="worker-review-hold-item-${id}"]`)),
        hElig1.hold_id,
      );
      assert.equal(elig1OnPage1, false, "Eligible cluster 1 must sit beyond page 1 before auto-merge");

      await adminPage.click('[data-testid="worker-review-holds-auto-merge-btn"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-auto-merge-dialog"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-auto-merge-preview"]');
      const previewText = await adminPage.textContent('[data-testid="worker-review-holds-auto-merge-preview"]');
      assert.ok(previewText.includes("3 cụm đủ điều kiện tự động hợp nhất"), `Expected 3 eligible in preview: ${previewText}`);
      assert.doesNotMatch(previewText, /Khác họ tên giữa các đợt|Khác ngày sinh giữa các đợt|Thiếu ngày sinh đã xác minh/);
      assert.ok(
        previewText.includes("Xung đột tài khoản Cổng NLĐ (đã có đợt xác minh thuộc hồ sơ NLĐ khác)"),
        `Expected Vietnamese R3 account-link conflict reason: ${previewText}`,
      );
      assert.ok(previewText.includes("phiếu chuyển dự án vẫn giữ nguyên"), `Expected transfer hold untouched notice: ${previewText}`);
      await snap(adminPage, "32-desktop-auto-merge-preview.png");

      await adminPage.fill('[data-testid="worker-review-holds-auto-merge-note"]', "R4 E2E batch auto-merge");
      await adminPage.click('[data-testid="worker-review-holds-auto-merge-confirm"]');
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-review-holds-auto-merge-dialog"]'),
        undefined,
        { label: "Auto-merge dialog closed after confirm" },
      );
      await adminPage.waitForSelector('[data-testid="worker-review-holds-auto-merge-result"]');
      const resultText = await adminPage.textContent('[data-testid="worker-review-holds-auto-merge-result"]');
      assert.ok(resultText.includes("Đã hợp nhất tự động 3 cụm hồ sơ cũ"), `Unexpected auto-merge result banner: ${resultText}`);
      assert.ok(resultText.includes("tạo mới 3"), `Expected 3 created profiles in banner: ${resultText}`);
      assert.ok(resultText.includes("gắn 5 đợt làm việc"), `Expected 5 attached entries in banner: ${resultText}`);
      assert.ok(resultText.includes("liên kết 1 tài khoản NLĐ"), `Expected 1 linked account in banner: ${resultText}`);
      await snap(adminPage, "33-desktop-auto-merge-result.png");

      const expectedAfterCount = initialOpenCount - 3;
      await adminPage.waitForText(String(expectedAfterCount), '[data-testid="workers-page-tab-review-holds-badge"]');

      // Verify every eligible cluster merged, including the cluster with different names.
      const { rows: holdStates } = await pool.query(
        "select hold_id::text, hold_status from public.worker_identity_review_holds where hold_id = any($1::uuid[])",
        [[hElig1.hold_id, hElig2.hold_id, hNameConf.hold_id, hAccConf.hold_id, hTransferR4Id]],
      );
      const stateById = new Map(holdStates.map((r) => [r.hold_id, r.hold_status]));
      assert.equal(stateById.get(hElig1.hold_id), "RESOLVED", "Beyond-page-1 eligible hold must be RESOLVED");
      assert.equal(stateById.get(hElig2.hold_id), "RESOLVED", "Page-1 eligible hold must be RESOLVED");
      assert.equal(stateById.get(hNameConf.hold_id), "RESOLVED", "Different names with the same CCCD must merge");
      assert.equal(stateById.get(hAccConf.hold_id), "OPEN", "R3 account-conflict hold must remain OPEN");
      assert.equal(stateById.get(hTransferR4Id), "OPEN", "Transfer hold must remain OPEN");

      const { rows: [elig2LinkRow] } = await pool.query(
        "select link_state from public.worker_account_entry_links where worker_account_id = $1::uuid and entry_id = $2::uuid",
        [elig2WaId, eElig2],
      );
      assert.equal(elig2LinkRow?.link_state, "VERIFIED", "Eligible cluster 2 clean account must be auto-linked VERIFIED");

      // Idempotent rerun: dialog shows 0 eligible (confirm disabled) & POST returns merged_count === 0
      await adminPage.click('[data-testid="worker-review-holds-auto-merge-btn"]');
      await adminPage.waitForSelector('[data-testid="worker-review-holds-auto-merge-preview"]');
      await adminPage.waitForText("0 cụm đủ điều kiện tự động hợp nhất", '[data-testid="worker-review-holds-auto-merge-preview"]');
      assert.equal(
        await adminPage.evaluate(() => Boolean(document.querySelector('[data-testid="worker-review-holds-auto-merge-confirm"]')?.disabled)),
        true,
        "Confirm button must be disabled when 0 eligible clusters remain",
      );
      await adminPage.pressEscape();
      const rerunRes = await adminPage.browserFetchJson("/api/direct-entry/worker-profiles/review-holds/auto-merge", {
        method: "POST",
        body: { note: "Idempotent rerun check" },
      });
      assert.equal(rerunRes.status, 200);
      assert.equal(rerunRes.json?.ok, true);
      assert.equal(rerunRes.json?.merged_count, 0, "Idempotent rerun must return merged_count === 0");

      // Manual reconcile on R3 account-conflict hold -> 409 REVIEW_HOLD_ACCOUNT_CONFLICT (both API & UI) without closing hold
      const directAccConf = await adminPage.browserFetchJson(
        `/api/direct-entry/worker-profiles/review-holds/${hAccConf.hold_id}/resolve`,
        {
          method: "POST",
          body: {
            resolution: "RECONCILE_MERGE",
            entry_ids: [eAccConf],
            profile_mode: "CREATE_NEW",
            display_name: "Đặng Xung Đột Tài Khoản R3",
            date_of_birth: "1994-05-05",
            note: "Thử gộp thủ công trên cụm xung đột tài khoản",
          },
        },
      );
      assert.equal(directAccConf.status, 409, `Expected 409 on account-conflict manual reconcile, got ${directAccConf.status}`);
      assert.equal(directAccConf.json?.code, "REVIEW_HOLD_ACCOUNT_CONFLICT");

      await adminPage.click(`[data-testid="worker-review-hold-resolve-btn-${hAccConf.hold_id}"]`);
      await adminPage.waitForSelector('[data-testid="worker-review-hold-resolve-dialog"]');
      await adminPage.click('[data-testid="worker-review-hold-submit"]');
      await adminPage.waitForText(
        "Không thể đóng phiếu đối chiếu vì tài khoản Cổng NLĐ đang có đợt làm việc đã xác minh thuộc hồ sơ NLĐ khác.",
        '[data-testid="worker-review-hold-resolve-dialog"]',
      );
      await adminPage.pressEscape();
      await adminPage.waitFor(
        () => !document.querySelector('[data-testid="worker-review-hold-resolve-dialog"]'),
        undefined,
        { label: "Account-conflict resolve dialog closed" },
      );

      const { rows: [accHoldAfter] } = await pool.query(
        "select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid",
        [hAccConf.hold_id],
      );
      assert.equal(accHoldAfter?.hold_status, "OPEN", "Account-conflict hold must stay OPEN after 409");
      const { rows: [accEpAfter] } = await pool.query(
        "select worker_id from public.direct_entries where entry_id = $1::uuid",
        [eAccConf],
      );
      assert.equal(accEpAfter?.worker_id, null, "Account-conflict entry must stay unlinked after 409");

      return `PM=403, full-queue auto-merge=3 (including different names, 5 eps, 1 VERIFIED link), badge=${initialOpenCount}->${expectedAfterCount}, idempotent=0, manual account-conflict=409(REVIEW_HOLD_ACCOUNT_CONFLICT)`;
    }, { pageForFailureSnap: adminPage });

    // =========================================================================
    // PART 4: Mobile 390x844 Full Viewport Overflow + Visual Evidence Suite
    // =========================================================================

    await recordCase("LAYOUT-MOBILE-390x844", "Mobile 390x844 (touch/mobile UA) 0 horizontal overflow across all 5 surfaces", async () => {
      // Seed a fresh PENDING transfer pair specifically so Mobile 390x844 screenshot captures BOTH
      // "Đang làm · Chờ xác nhận" AND active direct "Cho nghỉ" cleanly!
      const wMob = await seedWorkerProfile({
        actor: PM_A,
        cccd: "001390844001",
        displayName: "Trần Thị Mobile Responsive",
        phone: "0904390844",
      });
      const epMobA = await seedAttachProject({
        actor: PM_A,
        workerId: wMob.workerId,
        projectId: PRJ_A,
        firstWorkDate: YESTERDAY_VN,
        recruiterId: REC_PM_A,
      });
      const epMobB = await seedAttachProject({
        actor: PM_B,
        workerId: wMob.workerId,
        projectId: PRJ_B,
        firstWorkDate: TODAY_VN,
        recruiterId: REC_PM_B,
      });

      const mobilePage = await browser.newPage({ width: 390, height: 844, mobile: true });
      try {
        await mobilePage.goto(`${nextServer.baseUrl}/login?next=%2Fdirect-entry`);
        await mobilePage.loginViaUi(OPS_ADMIN.email);

        // 1) /direct-entry (Step 1 lookup + full CCCD on 390x844)
        await mobilePage.waitForSelector('[data-testid="intake-cccd-input"]');
        await mobilePage.fill('[data-testid="intake-cccd-input"]', LEAD_ZERO_CCCD);
        await mobilePage.waitForSelector('[data-testid="intake-existing-profile-card"]');
        mobileLayouts.push(await mobilePage.measureOverflow("mobile:/direct-entry"));
        await snap(mobilePage, "08-mobile-390x844-intake.png");

        // 2) Excel Import Dialog on 390x844 (mobile card list + sticky footer)
        await mobilePage.click('[data-testid="open-excel-import-dialog"]');
        await mobilePage.waitForSelector('[data-testid="worker-batch-import-dialog"]');
        const mobTsv = [
          ["CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc", "Người tuyển / Vendor", "Loại hình LĐ"].join("\t"),
          ["001390844999", "Lê Mobile Excel", "Dự Án P6 A (Hà Nội)", formatDdmm(TODAY_VN), "Recruiter PM A", "Thời vụ"].join("\t"),
        ].join("\n");
        await mobilePage.fill('[data-testid="batch-paste-textarea"]', mobTsv);
        await mobilePage.waitForSelector('[data-testid="batch-mobile-cards"]');
        mobileLayouts.push(await mobilePage.measureOverflow("mobile:ExcelImportDialog"));
        await snap(mobilePage, "09-mobile-390x844-excel-dialog.png");
        await mobilePage.click('[data-testid="batch-close-footer"]');

        // 3) /direct-entry/workers deep-link on 390x844 (2-pill status stack: Đang làm + Chờ xác nhận)
        await mobilePage.goto(
          `${nextServer.baseUrl}/direct-entry/workers?scope=all&project_id=${PRJ_B}&entry_id=${epMobB.entry_id}`,
        );
        await mobilePage.waitForText("Đang làm", '[data-testid="worker-row-status-group"]');
        await mobilePage.waitForText("Chờ xác nhận", '[data-testid="worker-row-status-group"]');
        await mobilePage.waitForSelector('[data-testid="worker-row-worker-code"]');
        mobileLayouts.push(await mobilePage.measureOverflow("mobile:/direct-entry/workers-deeplink"));
        await mobilePage.evaluate(() => {
          document.querySelector('[data-testid="worker-row-status-group"]')?.scrollIntoView({ block: "center" });
        });
        await sleep(100);
        await snap(mobilePage, "10-mobile-390x844-workers-deeplink-cho-nghi.png");

        // 4) WorkerDetailDialog on 390x844
        await mobilePage.clickButtonByText("Xem chi tiết");
        await mobilePage.waitForSelector('[data-testid="worker-detail-dialog"]');
        mobileLayouts.push(await mobilePage.measureOverflow("mobile:WorkerDetailDialog"));
        await snap(mobilePage, "11-mobile-390x844-worker-detail-dialog.png");

        // 5) /admin/worker-edit-history on 390x844
        await mobilePage.goto(`${nextServer.baseUrl}/admin/worker-edit-history`);
        await mobilePage.waitForSelector("#worker-edit-history-employee-code");
        await mobilePage.fill("#worker-edit-history-employee-code", wAt03.workerCode);
        await mobilePage.clickButtonByText("Tải lịch sử");
        await mobilePage.waitForText("Lịch sử chỉnh sửa hồ sơ gốc NLĐ", "main");
        mobileLayouts.push(await mobilePage.measureOverflow("mobile:/admin/worker-edit-history"));
        await snap(mobilePage, "12-mobile-390x844-admin-edit-history.png");
      } finally {
        await mobilePage.close();
      }
      assert.ok(epMobA.entry_id && epMobB.entry_id);
      for (const m of mobileLayouts) {
        assert.equal(m.overflowPx, 0, `Overflow on ${m.surface}`);
      }
      return `${mobileLayouts.length}/${mobileLayouts.length} mobile surfaces scrollWidth<=390 (0px overflow)`;
    });

    await recordCase("LAYOUT-DESKTOP-1440x900", "Desktop 1440x900 0 horizontal overflow across all surfaces", async () => {
      assert.ok(desktopLayouts.length >= 5, `Expected >=5 desktop surfaces measured, got ${desktopLayouts.length}`);
      for (const m of desktopLayouts) {
        assert.equal(m.overflowPx, 0, `Overflow on ${m.surface}`);
      }
      return `${desktopLayouts.length}/${desktopLayouts.length} desktop surfaces scrollWidth<=1440 (0px overflow)`;
    });

    await recordCase("GATE-CONSOLE-5XX", "Zero pageerror, zero console.error, zero unexpected HTTP 5xx", async () => {
      assert.deepEqual(browser.telemetry.pageErrors, [], `Unexpected pageerror(s): ${browser.telemetry.pageErrors.join("; ")}`);
      assert.deepEqual(browser.telemetry.consoleErrors, [], `Unexpected console.error(s): ${browser.telemetry.consoleErrors.join("; ")}`);
      assert.deepEqual(browser.telemetry.http5xx, [], `Unexpected HTTP 5xx: ${browser.telemetry.http5xx.join("; ")}`);
      return "pageErrors=0, consoleErrors=0, http5xx=0";
    });

    // Close open pages explicitly
    await Promise.all([
      adminPage.close(),
      pmAPage.close(),
      pmBPage.close(),
      viewerPage.close(),
      pmADeepPage.close(),
    ]);

    const failedCount = caseResults.filter((c) => c.status !== "PASS").length;
    const summary = {
      ok: failedCount === 0,
      ranAt: new Date().toISOString(),
      migrationsApplied: applyRes.appliedCount,
      evidenceDir: EVIDENCE_DIR,
      screenshots,
      desktopLayouts,
      mobileLayouts,
      telemetry: {
        pageErrors: browser.telemetry.pageErrors.length,
        consoleErrors: browser.telemetry.consoleErrors.length,
        http5xx: browser.telemetry.http5xx.length,
      },
      cases: caseResults,
    };
    await writeFile(path.join(EVIDENCE_DIR, "e2e-summary.json"), JSON.stringify(summary, null, 2), "utf8");
    const passedCount = caseResults.length - failedCount;
    console.log(`\n=== PHASE 6.2 REAL BROWSER E2E COMPLETE: ${passedCount}/${caseResults.length} PASS (${failedCount} FAIL) ===`);
    if (failedCount > 0) {
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error("\n[E2E FAILED]", err);
  process.exitCode = 1;
});
