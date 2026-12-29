import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PORTAL_TEST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,export {}", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const target = path.join(PORTAL_TEST_ROOT, "src", specifier.slice(2));
      for (const ext of ["", ".ts", ".tsx", ".js", ".mjs"]) {
        try {
          return nextResolve(pathToFileURL(target + ext).href, context);
        } catch {
          // continue searching extensions
        }
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const baseDir = path.dirname(fileURLToPath(context.parentURL));
      const target = path.resolve(baseDir, specifier);
      for (const ext of ["", ".ts", ".tsx", ".js", ".mjs"]) {
        try {
          return nextResolve(pathToFileURL(target + ext).href, context);
        } catch {
          // continue searching extensions
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { GET: getRobotsTxt } = await import("../../app/portal/robots.txt/route.ts");
const { jobSitemap } = await import("./sitemap.ts");
const { resolvePortalProxyDecision } = await import("./host.ts");

function readSrc(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function withEnv(vars, fn) {
  const previous = new Map();
  for (const key of Object.keys(vars)) {
    previous.set(key, process.env[key]);
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of previous.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test("robots.txt allows crawling on hrpartner.vn prod and disallows all on hrpvietnam.vn or PUBLIC_JOBS_NOINDEX=true", async () => {
  await withEnv(
    {
      PUBLIC_JOBS_CANONICAL_HOST: undefined,
      PUBLIC_JOBS_NOINDEX: undefined,
    },
    async () => {
      const prodRes = getRobotsTxt(
        new Request("https://hrpartner.vn/robots.txt", {
          headers: { host: "hrpartner.vn" },
        }),
      );
      assert.equal(prodRes.status, 200);
      assert.equal(prodRes.headers.get("content-type"), "text/plain; charset=UTF-8");
      assert.equal(prodRes.headers.get("cache-control"), "no-store");
      const prodBody = await prodRes.text();
      assert.equal(
        prodBody,
        [
          "User-agent: *",
          "Allow: /viec-lam",
          "Disallow: /api/",
          "Disallow: /login",
          "Disallow: /worker/",
          "Disallow: /partner/",
          "Sitemap: https://hrpartner.vn/sitemap.xml",
          "",
        ].join("\n"),
      );

      const uatRes = getRobotsTxt(
        new Request("https://hrpvietnam.vn/robots.txt", {
          headers: { host: "hrpvietnam.vn" },
        }),
      );
      assert.equal(uatRes.status, 200);
      assert.equal(await uatRes.text(), "User-agent: *\nDisallow: /\n");
    },
  );

  await withEnv(
    {
      PUBLIC_JOBS_CANONICAL_HOST: "hrpartner.vn",
      PUBLIC_JOBS_NOINDEX: "true",
    },
    async () => {
      const noIndexRes = getRobotsTxt(
        new Request("https://hrpartner.vn/robots.txt", {
          headers: { host: "hrpartner.vn" },
        }),
      );
      assert.equal(noIndexRes.status, 200);
      assert.equal(await noIndexRes.text(), "User-agent: *\nDisallow: /\n");
    },
  );
});

test("jobSitemap emits https://hrpartner.vn <loc> URLs by default and respects PUBLIC_JOBS_CANONICAL_HOST override", async () => {
  const fakeListJobs = async () => ({
    items: [
      { public_slug: "cong-nhan-lap-rap-11111111-1111-4111-8111-111111111111" },
      { public_slug: "ky-thuat-vien-22222222-2222-4222-8222-222222222222" },
    ],
    pagination: { page: 1, page_size: 50, total_count: 2, total_pages: 2 },
    facets: {
      total_published_count: 2,
      provinces: [],
      industrial_parks: [],
      labor_types: [],
    },
  });

  await withEnv({ PUBLIC_JOBS_CANONICAL_HOST: undefined }, async () => {
    const indexRes = await jobSitemap(undefined, { listJobs: fakeListJobs });
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get("content-type"), "application/xml; charset=UTF-8");
    const indexXml = await indexRes.text();
    assert.match(indexXml, /<loc>https:\/\/hrpartner\.vn\/sitemap\/1<\/loc>/);
    assert.match(indexXml, /<loc>https:\/\/hrpartner\.vn\/sitemap\/2<\/loc>/);
    assert.doesNotMatch(indexXml, /vieclammienbac\.com\.vn/);

    const page1Res = await jobSitemap(1, { listJobs: fakeListJobs });
    assert.equal(page1Res.status, 200);
    const page1Xml = await page1Res.text();
    for (const expectedPath of [
      "/",
      "/viec-lam",
      "/gioi-thieu",
      "/lien-he",
      "/chinh-sach-bao-mat",
      "/xoa-du-lieu",
      "/viec-lam/cong-nhan-lap-rap-11111111-1111-4111-8111-111111111111",
      "/viec-lam/ky-thuat-vien-22222222-2222-4222-8222-222222222222",
    ]) {
      assert.ok(
        page1Xml.includes(`<loc>https://hrpartner.vn${expectedPath}</loc>`),
        `missing <loc> for ${expectedPath}`,
      );
    }
    assert.equal(page1Xml.includes("/privacy</loc>"), false);
    assert.equal(page1Xml.includes("/account-deletion</loc>"), false);
  });

  await withEnv({ PUBLIC_JOBS_CANONICAL_HOST: "hrpvietnam.vn" }, async () => {
    const uatIndexRes = await jobSitemap(undefined, { listJobs: fakeListJobs });
    const uatIndexXml = await uatIndexRes.text();
    assert.match(uatIndexXml, /<loc>https:\/\/hrpvietnam\.vn\/sitemap\/1<\/loc>/);

    const uatPage1Res = await jobSitemap(1, { listJobs: fakeListJobs });
    const uatPage1Xml = await uatPage1Res.text();
    assert.match(uatPage1Xml, /<loc>https:\/\/hrpvietnam\.vn\/viec-lam<\/loc>/);
    assert.match(
      uatPage1Xml,
      /<loc>https:\/\/hrpvietnam\.vn\/viec-lam\/cong-nhan-lap-rap-11111111-1111-4111-8111-111111111111<\/loc>/,
    );
  });
});

test("resolvePortalProxyDecision redirects vieclammienbac.com.vn public job routes with 308 and denies BI internal paths with 404", () => {
  const redirectRoot = resolvePortalProxyDecision({
    host: "vieclammienbac.com.vn",
    path: "/",
    search: "",
    method: "GET",
    preview: undefined,
    redirectHosts: "vieclammienbac.com.vn",
  });
  assert.deepEqual(redirectRoot, {
    kind: "redirect",
    status: 308,
    location: "https://hrpartner.vn/",
    headers: { "Cache-Control": "no-store" },
  });

  const redirectDetail = resolvePortalProxyDecision({
    host: "ViecLamMienBac.COM.VN:443",
    path: "/viec-lam/cong-nhan-dien-tu-11111111-1111-4111-8111-111111111111",
    search: "?province=BN",
    method: "GET",
    preview: undefined,
    redirectHosts: "vieclammienbac.com.vn",
  });
  assert.deepEqual(redirectDetail, {
    kind: "redirect",
    status: 308,
    location:
      "https://hrpartner.vn/viec-lam/cong-nhan-dien-tu-11111111-1111-4111-8111-111111111111?province=BN",
    headers: { "Cache-Control": "no-store" },
  });

  for (const staticPath of [
    "/viec-lam",
    "/gioi-thieu",
    "/lien-he",
    "/chinh-sach-bao-mat",
    "/xoa-du-lieu",
    "/privacy",
    "/account-deletion",
  ]) {
    const res = resolvePortalProxyDecision({
      host: "vieclammienbac.com.vn",
      path: staticPath,
      method: "HEAD",
      preview: undefined,
      redirectHosts: "vieclammienbac.com.vn",
    });
    assert.equal(res.kind, "redirect");
    assert.equal(res.status, 308);
    assert.equal(res.location, `https://hrpartner.vn${staticPath}`);
  }

  for (const deniedPath of ["/dashboard", "/api/admin/worker-accounts", "/login", "/worker/profile"]) {
    const res = resolvePortalProxyDecision({
      host: "vieclammienbac.com.vn",
      path: deniedPath,
      method: "GET",
      preview: undefined,
      redirectHosts: "vieclammienbac.com.vn",
    });
    assert.deepEqual(res, {
      kind: "deny",
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
});

test("portal pages preserve canonical paths, dynamic JSON-LD origin, and zero hardcoded vieclammienbac domain in JobDetailModal", () => {
  const detailSrc = readSrc("../../app/portal/viec-lam/[slug]/page.tsx");
  assert.match(detailSrc, /resolveCanonicalPublicJobOrigin\(\)\s*\+\s*"\/viec-lam\/"\s*\+\s*j\.public_slug/);
  assert.match(detailSrc, /alternates:\s*\{\s*canonical:\s*url\s*\}/);
  assert.match(detailSrc, /openGraph:\s*\{\s*title,\s*url\s*\}/);
  assert.doesNotMatch(detailSrc, /PUBLIC_JOB_ORIGIN/);

  const aboutSrc = readSrc("../../app/portal/gioi-thieu/page.tsx");
  assert.match(aboutSrc, /alternates:\s*\{\s*canonical:\s*"\/gioi-thieu"\s*\}/);

  const contactSrc = readSrc("../../app/portal/lien-he/page.tsx");
  assert.match(contactSrc, /alternates:\s*\{\s*canonical:\s*"\/lien-he"\s*\}/);

  const modalSrc = readSrc("../../components/portal/job-detail-modal.tsx");
  assert.doesNotMatch(modalSrc, /vieclammienbac\.com\.vn/);
});
