import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  extractExportedRouteMethods,
  materializeSamplePath,
  validateManifestAndRoutes,
  validateProxyHostRouting,
  verifySatelliteCompat,
} from "./check-satellite-compat.mjs";

test("satellite compatibility guardrail passes 100% against docs/contracts/satellite-endpoints.json", async () => {
  const result = await verifySatelliteCompat();
  assert.equal(result.ok, true, `Unexpected failures:\n${result.failures.join("\n")}`);
  assert.equal(result.enforcedCount, 146);
  assert.equal(result.retiredCount, 17);
});

test("manifest includes PR #107 restored duplicate-cccd-preflight and PR #106/#107 opt-in include_actor_phone", () => {
  const manifest = JSON.parse(
    readFileSync(path.resolve("docs/contracts/satellite-endpoints.json"), "utf8"),
  );
  const preflight = manifest.enforced_endpoints.find(
    (e) =>
      e.method === "GET" &&
      e.path === "/api/direct-entry/submissions/{submissionId}/duplicate-cccd-preflight",
  );
  assert.ok(preflight, "duplicate-cccd-preflight must be locked in enforced_endpoints");
  assert.equal(preflight.restored_in_pr, 107);

  const rpContext = manifest.enforced_endpoints.find(
    (e) => e.method === "GET" && e.path === "/api/recruitment-posts/context",
  );
  assert.ok(rpContext, "/api/recruitment-posts/context must be locked in enforced_endpoints");
  assert.equal(rpContext.strict_exact_keys, true);
  assert.deepEqual(rpContext.opt_in_query_flags, ["include_actor_phone=true"]);

  const publicJobs = manifest.enforced_endpoints.find(
    (e) => e.method === "GET" && e.path === "/api/public/jobs",
  );
  assert.equal(publicJobs?.strict_exact_keys, true);
  assert.deepEqual(publicJobs?.opt_in_query_flags, [
    "include_map_summary=true",
    "include_contact=true",
  ]);

  const publicJobDetail = manifest.enforced_endpoints.find(
    (e) => e.method === "GET" && e.path === "/api/public/jobs/{slug}",
  );
  assert.equal(publicJobDetail?.strict_exact_keys, true);
  assert.deepEqual(publicJobDetail?.opt_in_query_flags, ["include_contact=true"]);
});

test("guardrail fails closed when a route file is deleted, an HTTP method is removed, or proxy denies a portal route", () => {
  const repoRoot = process.cwd();

  const missingRouteFailures = validateManifestAndRoutes({
    repoRoot,
    manifest: {
      enforced_endpoints: [
        {
          method: "GET",
          path: "/api/does-not-exist",
          be_route_file: "src/app/api/does-not-exist/route.ts",
          host_scope: "bi",
        },
      ],
    },
  });
  assert.ok(
    missingRouteFailures.some((msg) => msg.includes("Deleted or missing route file")),
    `Expected missing route failure, got ${JSON.stringify(missingRouteFailures)}`,
  );

  const missingMethodFailures = validateManifestAndRoutes({
    repoRoot,
    manifest: {
      enforced_endpoints: [
        {
          method: "DELETE",
          path: "/api/auth/session",
          be_route_file: "src/app/api/auth/session/route.ts",
          host_scope: "both",
        },
      ],
    },
  });
  assert.ok(
    missingMethodFailures.some((msg) => msg.includes("does not export DELETE")),
    `Expected missing method failure, got ${JSON.stringify(missingMethodFailures)}`,
  );

  const proxyDeniedFailures = validateProxyHostRouting({
    enforced_endpoints: [
      {
        method: "GET",
        path: "/api/crm/leads",
        be_route_file: "src/app/api/crm/leads/route.ts",
        host_scope: "portal",
      },
    ],
  });
  assert.ok(
    proxyDeniedFailures.some((msg) => msg.includes("Portal host hrpartner.vn DENIED")),
    `Expected proxy denial failure, got ${JSON.stringify(proxyDeniedFailures)}`,
  );
});

test("extractExportedRouteMethods and materializeSamplePath handle standard Next.js route exports and placeholders", () => {
  const methods = extractExportedRouteMethods(`
    export async function GET() {}
    export const POST = () => {};
    export { handlePatch as PATCH, helper };
  `);
  assert.deepEqual([...methods].sort(), ["GET", "PATCH", "POST"]);
  assert.equal(
    materializeSamplePath("/api/public/jobs/{slug}/apply"),
    "/api/public/jobs/cong-nhan-dien-tu-bac-ninh/apply",
  );
  assert.equal(
    materializeSamplePath("/api/worker/episodes/{entryId}"),
    "/api/worker/episodes/11111111-1111-4111-8111-111111111111",
  );
});
