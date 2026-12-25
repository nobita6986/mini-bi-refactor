import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";

import { portalRoute, resolvePortalProxyDecision } from "../portal/host.ts";
import {
  PROJECT_MEDIA_ERROR_CODES,
  buildProjectMediaPhotoUrl,
  buildPublicProjectPhotoUrl,
  parseCreateMediaAlbumBody,
  parseDeleteMediaAlbumBody,
  parseUpdateMediaAlbumBody,
  parseUpdateMediaPhotoBody,
  projectMediaErrorMessage,
  projectMediaHttpStatusForError,
  projectProjectHubMediaOverview,
  projectPublicJobProjectMedia,
} from "./project-hub-media-contract.ts";
import {
  createProjectMediaStorage,
  sanitizeProjectPhoto,
  unavailableProjectMediaStorage,
} from "./project-hub-media-storage.ts";
import {
  classifyProjectMediaError,
  createProjectHubMediaRepository,
} from "./project-hub-media-repository.ts";
import {
  handleCreateMediaAlbum,
  handleDeleteMediaAlbum,
  handleDeleteMediaPhoto,
  handleGetInternalMediaPhoto,
  handleGetPublicProjectPhoto,
  handleListProjectMedia,
  handleUpdateMediaAlbum,
  handleUpdateMediaPhoto,
  handleUploadMediaPhotos,
} from "./project-hub-media-api.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const ALBUM_ID = "33333333-3333-4333-8333-333333333333";
const ALBUM_ID_2 = "44444444-4444-4444-8444-444444444444";
const PHOTO_ID = "55555555-5555-4555-8555-555555555555";
const PROJECT_ID = "proj-alpha";
const TS = "2026-12-13T10:00:00.000Z";

function makeInternalActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    display_name: "Internal Staff",
    enabled: true,
    capabilities: [],
    scopes: [],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
    ...overrides,
  };
}

function makeInMemoryS3Client() {
  const objects = new Map();
  return {
    objects,
    client: {
      async send(command) {
        const name = command?.constructor?.name;
        if (name === "PutObjectCommand") {
          objects.set(command.input.Key, {
            bytes: Buffer.from(command.input.Body),
            contentType: command.input.ContentType,
            contentLength: command.input.ContentLength,
            cacheControl: command.input.CacheControl,
          });
          return {};
        }
        if (name === "GetObjectCommand") {
          const item = objects.get(command.input.Key);
          if (!item) {
            const err = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          return {
            ContentType: item.contentType,
            ContentLength: item.contentLength,
            Body: {
              async transformToByteArray() {
                return new Uint8Array(item.bytes);
              },
            },
          };
        }
        if (name === "DeleteObjectCommand") {
          objects.delete(command.input.Key);
          return {};
        }
        throw new Error(`Unexpected S3 command: ${name}`);
      },
    },
  };
}

function makeStorage(s3) {
  return createProjectMediaStorage(
    {},
    {
      config: {
        provider: "cloudflare_r2",
        accountId: "a".repeat(32),
        endpoint: "https://example.r2.cloudflarestorage.com",
        region: "auto",
        forcePathStyle: false,
        bucket: "test-bucket",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        environment: "preview",
      },
      client: s3.client,
    },
  );
}

async function makeJpegWithExif(width, height) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 22, g: 120, b: 200 },
    },
  })
    .withMetadata({ exif: { IFD0: { ImageDescription: "Secret Camera GPS Exif" } } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

async function makePng(width, height) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 10, g: 180, b: 90, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function makePhotoRecord(overrides = {}) {
  const sha = overrides.sha256 ?? "a".repeat(64);
  return {
    photo_id: PHOTO_ID,
    project_id: PROJECT_ID,
    album_id: ALBUM_ID,
    mime_type: "image/webp",
    byte_size: 1234,
    width: 800,
    height: 600,
    sha256: sha,
    caption: "Khuôn viên nhà máy",
    is_cover: true,
    sort_order: 0,
    uploaded_by_user_id: APP_USER_ID,
    uploaded_by_display_name: "Admin A",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function makeAlbumSummary(overrides = {}) {
  return {
    album_id: ALBUM_ID,
    project_id: PROJECT_ID,
    title: "Khuôn viên",
    description: "Ảnh tổng quan",
    is_public: true,
    sort_order: 0,
    version: 1,
    photo_count: 1,
    cover_photo_id: PHOTO_ID,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function mutationJsonRequest(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function multipartUploadRequest(url, formData, headers = {}) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: formData,
  });
}

function makeDeps(repoOverrides = {}, options = {}) {
  const calls = { session: 0, repo: [] };
  const resolvedSession = options.sessionResult ?? {
    actor: { ok: true, actor: makeInternalActor() },
    response_headers: {},
  };
  return {
    calls,
    dependencies: {
      resolveSession: async () => {
        calls.session += 1;
        return resolvedSession;
      },
      storage: options.storage,
      repository: {
        assertManageMedia: async (i) => {
          calls.repo.push(["assertManageMedia", i]);
          return { ok: true, data: { project_id: i.project_id, can_manage_media: true } };
        },
        listMedia: async (i) => {
          calls.repo.push(["listMedia", i]);
          return {
            ok: true,
            data: {
              project_id: i.project_id,
              project_name: "Alpha",
              can_manage_media: true,
              total_photo_count: 1,
              cover_photo_id: PHOTO_ID,
              albums: [{ ...makeAlbumSummary(), photos: [makePhotoRecord()] }],
            },
          };
        },
        createAlbum: async (i) => {
          calls.repo.push(["createAlbum", i]);
          return { ok: true, data: makeAlbumSummary({ title: i.title, is_public: i.is_public }) };
        },
        updateAlbum: async (i) => {
          calls.repo.push(["updateAlbum", i]);
          return {
            ok: true,
            data: makeAlbumSummary({ album_id: i.album_id, version: i.expected_version + 1 }),
          };
        },
        deleteAlbum: async (i) => {
          calls.repo.push(["deleteAlbum", i]);
          return {
            ok: true,
            data: {
              album_id: i.album_id,
              deleted: true,
              moved_photo_count: 0,
              deleted_photo_count: 1,
              deleted_storage_keys: ["preview/project-media/proj-alpha/old.webp"],
            },
          };
        },
        registerPhoto: async (i) => {
          calls.repo.push(["registerPhoto", i]);
          return {
            ok: true,
            data: {
              album: makeAlbumSummary({
                album_id: i.album_id ?? ALBUM_ID,
                title: i.new_album_title ?? "Khuôn viên",
              }),
              photo: makePhotoRecord({
                photo_id: i.photo_id,
                album_id: i.album_id ?? ALBUM_ID,
                byte_size: i.byte_size,
                width: i.width,
                height: i.height,
                sha256: i.sha256,
                caption: i.caption,
                is_cover: i.is_cover,
              }),
            },
          };
        },
        updatePhoto: async (i) => {
          calls.repo.push(["updatePhoto", i]);
          return { ok: true, data: makePhotoRecord({ photo_id: i.photo_id }) };
        },
        deletePhoto: async (i) => {
          calls.repo.push(["deletePhoto", i]);
          return {
            ok: true,
            data: {
              photo_id: i.photo_id,
              album_id: ALBUM_ID,
              deleted: true,
              storage_key: "preview/project-media/proj-alpha/deleted.webp",
            },
          };
        },
        getPhotoMeta: async (i) => {
          calls.repo.push(["getPhotoMeta", i]);
          return {
            ok: true,
            data: {
              photo_id: i.photo_id,
              project_id: i.project_id,
              album_id: ALBUM_ID,
              storage_key: `preview/project-media/${i.project_id}/${i.photo_id}.webp`,
              mime_type: "image/webp",
              byte_size: 100,
              sha256: "b".repeat(64),
            },
          };
        },
        getPublicMediaBySlug: async () => ({ ok: true, data: null }),
        getPublicPhotoMeta: async () => ({ ok: true, data: null }),
        ...repoOverrides,
      },
    },
  };
}

test("media contract validators, URL builders, and projectors", () => {
  assert.equal(
    buildProjectMediaPhotoUrl("proj/1", PHOTO_ID),
    `/api/projects/proj%2F1/media/photos/${PHOTO_ID}`,
  );
  assert.equal(
    buildPublicProjectPhotoUrl(PHOTO_ID),
    `/api/public/project-photos/${PHOTO_ID}`,
  );

  assert.deepEqual(parseCreateMediaAlbumBody({ title: "  Ký túc xá  " }), {
    ok: true,
    value: { title: "Ký túc xá", description: null, is_public: false, sort_order: 0 },
  });
  assert.equal(parseCreateMediaAlbumBody({ title: "   " }).ok, false);
  assert.equal(parseCreateMediaAlbumBody({ title: "A".repeat(121) }).ok, false);
  assert.equal(parseCreateMediaAlbumBody({ title: "Ok", sort_order: 10001 }).ok, false);

  assert.equal(
    parseUpdateMediaAlbumBody({ expected_version: 1, title: "New Title" }).ok,
    true,
  );
  assert.equal(
    parseUpdateMediaAlbumBody({ expected_version: 1, patch: { is_public: false } }).ok,
    true,
  );
  assert.equal(parseUpdateMediaAlbumBody({ expected_version: 1, patch: {} }).ok, false);

  assert.deepEqual(
    parseDeleteMediaAlbumBody({ expected_version: 2, mode: "MOVE_PHOTOS", target_album_id: ALBUM_ID_2 }),
    { ok: true, value: { expected_version: 2, mode: "MOVE_PHOTOS", target_album_id: ALBUM_ID_2 } },
  );
  assert.equal(
    parseDeleteMediaAlbumBody({ expected_version: 2, mode: "MOVE_PHOTOS" }).ok,
    false,
  );
  assert.equal(
    parseDeleteMediaAlbumBody({ expected_version: 2, mode: "EMPTY_ONLY", target_album_id: ALBUM_ID_2 }).ok,
    false,
  );

  assert.equal(parseUpdateMediaPhotoBody({ is_cover: true, caption: "Mới" }).ok, true);
  assert.equal(parseUpdateMediaPhotoBody({}).ok, false);

  const overview = projectProjectHubMediaOverview({
    project_id: PROJECT_ID,
    project_name: "Alpha",
    can_manage_media: false,
    total_photo_count: 1,
    cover_photo_id: PHOTO_ID,
    albums: [{ ...makeAlbumSummary(), photos: [makePhotoRecord()] }],
  });
  assert.ok(overview);
  assert.equal(overview.can_manage_media, false);

  const pubMedia = projectPublicJobProjectMedia({
    canonical_slug: `tuyen-gap-${PHOTO_ID}`,
    total_photo_count: 1,
    cover_photo_id: PHOTO_ID,
    albums: [
      {
        album_id: ALBUM_ID,
        title: "Khuôn viên",
        description: null,
        sort_order: 0,
        photo_count: 1,
        photos: [
          {
            photo_id: PHOTO_ID,
            album_id: ALBUM_ID,
            caption: null,
            width: 800,
            height: 600,
            is_cover: true,
            sort_order: 0,
            url: buildPublicProjectPhotoUrl(PHOTO_ID),
          },
        ],
      },
    ],
  });
  assert.ok(pubMedia);
  assert.equal(pubMedia.albums[0].photos[0].url, `/api/public/project-photos/${PHOTO_ID}`);

  for (const code of PROJECT_MEDIA_ERROR_CODES) {
    assert.ok(projectMediaErrorMessage(code).length >= 10);
    assert.ok(projectMediaHttpStatusForError(code) >= 400);
  }
});

test("sharp sanitizer: resizes >1920px, strips EXIF, outputs WebP, rejects fake/SVG/script magic", async () => {
  const bigJpeg = await makeJpegWithExif(2400, 1200);
  const sanitized = await sanitizeProjectPhoto({
    bytes: bigJpeg,
    declaredMimeType: "image/jpeg",
  });
  assert.equal(sanitized.mimeType, "image/webp");
  assert.equal(sanitized.width, 1920);
  assert.equal(sanitized.height, 960);
  assert.equal(
    sanitized.sha256,
    createHash("sha256").update(sanitized.bytes).digest("hex"),
  );
  const meta = await sharp(sanitized.bytes).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.exif, undefined);
  assert.equal(Buffer.from(sanitized.bytes).toString("latin1").includes("Secret Camera"), false);

  const smallPng = await makePng(320, 240);
  const smallOut = await sanitizeProjectPhoto({ bytes: smallPng, declaredMimeType: "image/png" });
  assert.equal(smallOut.width, 320);
  assert.equal(smallOut.height, 240);

  for (const bad of [
    { bytes: Buffer.alloc(0), msg: "empty" },
    { bytes: await makePng(8, 8), declaredMimeType: "image/png", msg: "too small (<16px)" },
    { bytes: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), msg: "svg" },
    { bytes: Buffer.concat([smallPng, Buffer.from("<script>alert(1)</script>")]), msg: "script" },
    { bytes: Buffer.from("not-an-image-at-all"), msg: "fake magic" },
    { bytes: smallPng, declaredMimeType: "image/svg+xml", msg: "mime mismatch" },
    { bytes: Buffer.alloc(10 * 1024 * 1024 + 1, 0xff), msg: "oversize" },
  ]) {
    await assert.rejects(
      () => sanitizeProjectPhoto({ bytes: bad.bytes, declaredMimeType: bad.declaredMimeType }),
      (err) => err?.code === "PROJECT_MEDIA_FILE_INVALID",
      bad.msg,
    );
  }

  assert.equal(createProjectMediaStorage({}).available(), false);
  await assert.rejects(
    () => unavailableProjectMediaStorage.putPhoto({ objectKey: "a/b.webp", bytes: Buffer.from("x") }),
    (err) => err?.code === "PROJECT_MEDIA_STORAGE_UNAVAILABLE",
  );
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);
  assert.throws(
    () => storage.buildObjectKey("../escape", PHOTO_ID),
    (err) => err?.code === "PROJECT_INPUT_INVALID",
  );
});

test("upload flow: multipart validation, authority guard, multi-file album reuse, S3 orphan cleanup on DB error", async () => {
  const png = await makePng(400, 300);
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);

  // 1. Disallowed authority header & form field blocked before processing
  const dHeader = makeDeps({}, { storage });
  const spoofedRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      new FormData(),
      { "x-app-user-id": APP_USER_ID },
    ),
    PROJECT_ID,
    dHeader.dependencies,
  );
  assert.equal(spoofedRes.status, 400);
  assert.equal((await spoofedRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  assert.equal(dHeader.calls.session, 0);

  const badFieldForm = new FormData();
  badFieldForm.set("album_id", ALBUM_ID);
  badFieldForm.set("capabilities", "admin");
  badFieldForm.set("file", new File([png], "a.png", { type: "image/png" }));
  const badFieldRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      badFieldForm,
    ),
    PROJECT_ID,
    makeDeps({}, { storage }).dependencies,
  );
  assert.equal(badFieldRes.status, 400);
  assert.equal((await badFieldRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 2. Fake SVG file -> 400 PROJECT_MEDIA_FILE_INVALID and zero S3 objects written
  const svgForm = new FormData();
  svgForm.set("album_id", ALBUM_ID);
  svgForm.set("file", new File([Buffer.from("<svg></svg>")], "evil.svg", { type: "image/svg+xml" }));
  const svgRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      svgForm,
    ),
    PROJECT_ID,
    makeDeps({}, { storage }).dependencies,
  );
  assert.equal(svgRes.status, 400);
  assert.equal((await svgRes.json()).code, "PROJECT_MEDIA_FILE_INVALID");
  assert.equal(s3.objects.size, 0);

  // 3. Multi-file upload with new_album_title: 1st creates album, 2nd reuses returned album_id; is_cover=true only on 1st
  const multiForm = new FormData();
  multiForm.set("new_album_title", "Ký túc xá mới");
  multiForm.set("new_album_is_public", "false");
  multiForm.set("is_cover", "true");
  multiForm.append("files", new File([png], "1.png", { type: "image/png" }));
  multiForm.append("files", new File([png], "2.png", { type: "image/png" }));
  const dMulti = makeDeps({}, { storage });
  const multiRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      multiForm,
    ),
    PROJECT_ID,
    dMulti.dependencies,
  );
  assert.equal(multiRes.status, 201);
  const multiBody = await multiRes.json();
  assert.equal(multiBody.ok, true);
  assert.equal(multiBody.data.photos.length, 2);
  assert.equal(s3.objects.size, 2);
  const regCalls = dMulti.calls.repo.filter(([n]) => n === "registerPhoto").map(([, args]) => args);
  assert.equal(regCalls[0].album_id, null);
  assert.equal(regCalls[0].new_album_title, "Ký túc xá mới");
  assert.equal(regCalls[0].new_album_is_public, false);
  assert.equal(regCalls[0].is_cover, true);
  assert.equal(regCalls[1].album_id, ALBUM_ID);
  assert.equal(regCalls[1].new_album_title, null);
  assert.equal(regCalls[1].is_cover, false);

  // 4. DB error on registerPhoto -> orphaned S3 object is deleted
  s3.objects.clear();
  const failForm = new FormData();
  failForm.set("album_id", ALBUM_ID);
  failForm.set("file", new File([png], "orphan.png", { type: "image/png" }));
  const dOrphan = makeDeps(
    {
      registerPhoto: async () => ({ ok: false, code: "PROJECT_MEDIA_DENIED" }),
    },
    { storage },
  );
  const orphanRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      failForm,
    ),
    PROJECT_ID,
    dOrphan.dependencies,
  );
  assert.equal(orphanRes.status, 403);
  assert.equal((await orphanRes.json()).code, "PROJECT_MEDIA_DENIED");
  assert.equal(s3.objects.size, 0);
});

test("delete album & photo omit storage keys in HTTP responses and clean up S3", async () => {
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);
  const albumKey = "preview/project-media/proj-alpha/old.webp";
  const photoKey = "preview/project-media/proj-alpha/deleted.webp";
  s3.objects.set(albumKey, { bytes: Buffer.from("a"), contentType: "image/webp", contentLength: 1 });
  s3.objects.set(photoKey, { bytes: Buffer.from("b"), contentType: "image/webp", contentLength: 1 });

  const deps = makeDeps({}, { storage }).dependencies;
  const delAlbumRes = await handleDeleteMediaAlbum(
    mutationJsonRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/albums/${ALBUM_ID}`,
      "DELETE",
      { expected_version: 1, mode: "DELETE_WITH_PHOTOS" },
    ),
    PROJECT_ID,
    ALBUM_ID,
    deps,
  );
  assert.equal(delAlbumRes.status, 200);
  const delAlbumBody = await delAlbumRes.json();
  assert.equal(delAlbumBody.ok, true);
  assert.equal("deleted_storage_keys" in delAlbumBody.data, false);
  assert.equal(s3.objects.has(albumKey), false);

  const delPhotoRes = await handleDeleteMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`, {
      method: "DELETE",
      headers: {
        origin: "https://bi.hrpartner.vn",
        host: "bi.hrpartner.vn",
        "sec-fetch-site": "same-origin",
      },
    }),
    PROJECT_ID,
    PHOTO_ID,
    deps,
  );
  assert.equal(delPhotoRes.status, 200);
  const delPhotoBody = await delPhotoRes.json();
  assert.equal(delPhotoBody.ok, true);
  assert.equal("storage_key" in delPhotoBody.data, false);
  assert.equal(s3.objects.has(photoKey), false);
});

test("internal & public photo serving: auth, fail-closed 404, ETag/304, security headers", async () => {
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);
  const png = await makePng(120, 90);
  const sanitized = await sanitizeProjectPhoto({ bytes: png, declaredMimeType: "image/png" });
  const key = `preview/project-media/${PROJECT_ID}/${PHOTO_ID}.webp`;
  await storage.putPhoto({ objectKey: key, bytes: sanitized.bytes, mimeType: "image/webp" });

  // Internal photo: unauth -> 401; external partner -> 403; null meta -> 404
  const unauthRes = await handleGetInternalMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`),
    PROJECT_ID,
    PHOTO_ID,
    makeDeps({}, { storage, sessionResult: { actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} } }).dependencies,
  );
  assert.equal(unauthRes.status, 401);

  const partnerRes = await handleGetInternalMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`),
    PROJECT_ID,
    PHOTO_ID,
    makeDeps({}, {
      storage,
      sessionResult: {
        actor: {
          ok: true,
          actor: makeInternalActor({ partner_account: { partner_kind: "VENDOR", partner_id: "v1", account_state: "ACTIVE" } }),
        },
        response_headers: {},
      },
    }).dependencies,
  );
  assert.equal(partnerRes.status, 403);

  const internalNull = await handleGetInternalMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`),
    PROJECT_ID,
    PHOTO_ID,
    makeDeps({ getPhotoMeta: async () => ({ ok: true, data: null }) }, { storage }).dependencies,
  );
  assert.equal(internalNull.status, 404);

  const internalDeps = makeDeps(
    {
      getPhotoMeta: async () => ({
        ok: true,
        data: {
          photo_id: PHOTO_ID,
          project_id: PROJECT_ID,
          album_id: ALBUM_ID,
          storage_key: key,
          mime_type: "image/webp",
          byte_size: sanitized.byteSize,
          sha256: sanitized.sha256,
        },
      }),
    },
    { storage },
  ).dependencies;

  const internalOk = await handleGetInternalMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`),
    PROJECT_ID,
    PHOTO_ID,
    internalDeps,
  );
  assert.equal(internalOk.status, 200);
  assert.equal(internalOk.headers.get("cache-control"), "private, no-cache, must-revalidate");
  assert.equal(internalOk.headers.get("vary"), "Cookie");
  assert.equal(internalOk.headers.get("referrer-policy"), "no-referrer");
  assert.equal(internalOk.headers.get("etag"), `"${sanitized.sha256}"`);
  assert.equal(internalOk.headers.get("x-content-type-options"), "nosniff");
  assert.equal(internalOk.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(s3.objects.get(key).cacheControl, "private, no-store");

  const internal304 = await handleGetInternalMediaPhoto(
    new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`, {
      headers: { "if-none-match": `"${sanitized.sha256}"` },
    }),
    PROJECT_ID,
    PHOTO_ID,
    internalDeps,
  );
  assert.equal(internal304.status, 304);

  // Public photo: bad UUID -> 404; null meta -> 404; valid -> 200 + public Cache-Control + ETag/304
  const pubBadUuid = await handleGetPublicProjectPhoto(
    new Request("https://hrpartner.vn/api/public/project-photos/not-a-uuid"),
    "not-a-uuid",
    { repository: { getPublicPhotoMeta: async () => ({ ok: true, data: null }) }, storage },
  );
  assert.equal(pubBadUuid.status, 404);

  const pubNullMeta = await handleGetPublicProjectPhoto(
    new Request(`https://hrpartner.vn/api/public/project-photos/${PHOTO_ID}`),
    PHOTO_ID,
    { repository: { getPublicPhotoMeta: async () => ({ ok: true, data: null }) }, storage },
  );
  assert.equal(pubNullMeta.status, 404);

  const publicDeps = {
    repository: {
      getPublicPhotoMeta: async () => ({
        ok: true,
        data: {
          photo_id: PHOTO_ID,
          storage_key: key,
          mime_type: "image/webp",
          byte_size: sanitized.byteSize,
          sha256: sanitized.sha256,
        },
      }),
    },
    storage,
  };
  const pubOk = await handleGetPublicProjectPhoto(
    new Request(`https://hrpartner.vn/api/public/project-photos/${PHOTO_ID}`),
    PHOTO_ID,
    publicDeps,
  );
  assert.equal(pubOk.status, 200);
  assert.equal(pubOk.headers.get("cache-control"), "public, max-age=0, s-maxage=0, must-revalidate");
  assert.equal(pubOk.headers.get("referrer-policy"), "no-referrer");
  assert.equal(pubOk.headers.get("etag"), `"${sanitized.sha256}"`);
  assert.equal(pubOk.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pubOk.headers.get("content-security-policy"), "default-src 'none'; sandbox");

  const pub304 = await handleGetPublicProjectPhoto(
    new Request(`https://hrpartner.vn/api/public/project-photos/${PHOTO_ID}`, {
      headers: { "if-none-match": `W/"${sanitized.sha256}"` },
    }),
    PHOTO_ID,
    publicDeps,
  );
  assert.equal(pub304.status, 304);
});

test("repository invokes all 10 media RPCs with exact names and classifies errors", async () => {
  const rpcCalls = [];
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);
  const png = await makePng(64, 64);
  const sanitized = await sanitizeProjectPhoto({ bytes: png, declaredMimeType: "image/png" });
  const key = `preview/project-media/${PROJECT_ID}/${PHOTO_ID}.webp`;
  await storage.putPhoto({ objectKey: key, bytes: sanitized.bytes, mimeType: "image/webp" });

  const repo = createProjectHubMediaRepository(async (name, args) => {
    rpcCalls.push([name, args]);
    switch (name) {
      case "project_hub_assert_manage_media_v1":
        return { data: { project_id: PROJECT_ID, can_manage_media: true }, error: null };
      case "project_hub_list_media_v1":
        return {
          data: {
            project_id: PROJECT_ID,
            project_name: "Alpha",
            can_manage_media: true,
            total_photo_count: 1,
            cover_photo_id: PHOTO_ID,
            albums: [{ ...makeAlbumSummary(), photos: [makePhotoRecord()] }],
          },
          error: null,
        };
      case "project_hub_create_media_album_v1":
      case "project_hub_update_media_album_v1":
        return { data: makeAlbumSummary(), error: null };
      case "project_hub_delete_media_album_v1":
        return {
          data: {
            album_id: ALBUM_ID,
            deleted: true,
            moved_photo_count: 0,
            deleted_photo_count: 0,
            deleted_storage_keys: [],
          },
          error: null,
        };
      case "project_hub_register_media_photo_v1":
        return { data: { album: makeAlbumSummary(), photo: makePhotoRecord() }, error: null };
      case "project_hub_update_media_photo_v1":
        return { data: makePhotoRecord(), error: null };
      case "project_hub_delete_media_photo_v1":
        return { data: { photo_id: PHOTO_ID, album_id: ALBUM_ID, deleted: true, storage_key: null }, error: null };
      case "project_hub_get_media_photo_meta_v1":
        return {
          data: {
            photo_id: PHOTO_ID,
            project_id: PROJECT_ID,
            album_id: ALBUM_ID,
            storage_key: key,
            mime_type: "image/webp",
            byte_size: sanitized.byteSize,
            sha256: sanitized.sha256,
          },
          error: null,
        };
      case "public_jobs_get_project_media_by_slug_v1":
        return { data: null, error: null };
      case "public_jobs_get_public_photo_meta_v1":
        return {
          data: {
            photo_id: PHOTO_ID,
            storage_key: key,
            mime_type: "image/webp",
            byte_size: sanitized.byteSize,
            sha256: sanitized.sha256,
          },
          error: null,
        };
      default:
        throw new Error(`Unexpected RPC: ${name}`);
    }
  });

  const deps = {
    resolveSession: async () => ({ actor: { ok: true, actor: makeInternalActor() }, response_headers: {} }),
    repository: repo,
    storage,
  };

  assert.equal((await handleListProjectMedia(new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media`), PROJECT_ID, deps)).status, 200);
  assert.equal((await handleCreateMediaAlbum(mutationJsonRequest(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/albums`, "POST", { title: "Album A" }), PROJECT_ID, deps)).status, 201);
  assert.equal((await handleUpdateMediaAlbum(mutationJsonRequest(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/albums/${ALBUM_ID}`, "PATCH", { expected_version: 1, title: "Album B" }), PROJECT_ID, ALBUM_ID, deps)).status, 200);
  assert.equal((await handleDeleteMediaAlbum(mutationJsonRequest(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/albums/${ALBUM_ID}`, "DELETE", { expected_version: 1, mode: "EMPTY_ONLY" }), PROJECT_ID, ALBUM_ID, deps)).status, 200);

  const upForm = new FormData();
  upForm.set("album_id", ALBUM_ID);
  upForm.set("file", new File([png], "x.png", { type: "image/png" }));
  assert.equal((await handleUploadMediaPhotos(multipartUploadRequest(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`, upForm), PROJECT_ID, deps)).status, 201);
  assert.equal((await handleUpdateMediaPhoto(mutationJsonRequest(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`, "PATCH", { caption: "X" }), PROJECT_ID, PHOTO_ID, deps)).status, 200);
  assert.equal((await handleDeleteMediaPhoto(new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`, { method: "DELETE", headers: { origin: "https://bi.hrpartner.vn", host: "bi.hrpartner.vn", "sec-fetch-site": "same-origin" } }), PROJECT_ID, PHOTO_ID, deps)).status, 200);
  assert.equal((await handleGetInternalMediaPhoto(new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos/${PHOTO_ID}`), PROJECT_ID, PHOTO_ID, deps)).status, 200);
  await repo.getPublicMediaBySlug("cong-nhan-123");
  assert.equal((await handleGetPublicProjectPhoto(new Request(`https://hrpartner.vn/api/public/project-photos/${PHOTO_ID}`), PHOTO_ID, { repository: repo, storage })).status, 200);

  assert.deepEqual(
    rpcCalls.map(([n]) => n),
    [
      "project_hub_list_media_v1",
      "project_hub_create_media_album_v1",
      "project_hub_update_media_album_v1",
      "project_hub_delete_media_album_v1",
      "project_hub_assert_manage_media_v1",
      "project_hub_register_media_photo_v1",
      "project_hub_update_media_photo_v1",
      "project_hub_delete_media_photo_v1",
      "project_hub_get_media_photo_meta_v1",
      "public_jobs_get_project_media_by_slug_v1",
      "public_jobs_get_public_photo_meta_v1",
    ],
  );

  assert.equal(classifyProjectMediaError({ code: "42501", message: "PROJECT_MEDIA_DENIED" }), "PROJECT_MEDIA_DENIED");
  assert.equal(classifyProjectMediaError({ code: "P0002", message: "PROJECT_MEDIA_ALBUM_NOT_FOUND" }), "PROJECT_MEDIA_ALBUM_NOT_FOUND");
  assert.equal(classifyProjectMediaError({ code: "P0002", message: "PROJECT_MEDIA_PHOTO_NOT_FOUND" }), "PROJECT_MEDIA_PHOTO_NOT_FOUND");
  assert.equal(classifyProjectMediaError({ code: "23505", message: "PROJECT_MEDIA_ALBUM_TITLE_EXISTS" }), "PROJECT_MEDIA_ALBUM_TITLE_EXISTS");
  assert.equal(classifyProjectMediaError({ code: "PT409", message: "PROJECT_MEDIA_ALBUM_NOT_EMPTY" }), "PROJECT_MEDIA_ALBUM_NOT_EMPTY");
  assert.equal(classifyProjectMediaError({ code: "PT409", message: "stale album version" }), "VERSION_CONFLICT");
});

test("portal host allowlist & source safety invariants", () => {
  assert.equal(portalRoute("hrpartner.vn", "/api/public/jobs/cong-nhan-123/media"), "public");
  assert.equal(portalRoute("hrpartner.vn", `/api/public/project-photos/${PHOTO_ID}`), "public");
  assert.equal(portalRoute("hrpartner.vn", "/api/public/project-photos/not-a-uuid"), "deny");
  assert.equal(portalRoute("bi.hrpartner.vn", "/api/public/jobs/cong-nhan-123/media"), "deny");
  assert.equal(portalRoute("bi.hrpartner.vn", `/api/public/project-photos/${PHOTO_ID}`), "deny");

  const photoDecision = resolvePortalProxyDecision({
    host: "hrpartner.vn",
    path: `/api/public/project-photos/${PHOTO_ID}`,
    method: "GET",
    preview: undefined,
  });
  assert.deepEqual(photoDecision, { kind: "next", headers: {} });

  const mediaDecision = resolvePortalProxyDecision({
    host: "hrpartner.vn",
    path: "/api/public/jobs/cong-nhan-123/media",
    method: "GET",
    preview: undefined,
  });
  assert.deepEqual(mediaDecision, { kind: "next", headers: { "Cache-Control": "no-store" } });

  const contractSrc = readFileSync(new URL("./project-hub-media-contract.ts", import.meta.url), "utf8");
  assert.doesNotMatch(contractSrc, /import\s+["']server-only["']/);
  assert.doesNotMatch(contractSrc, /from\s+["']node:/);

  for (const routeFile of [
    "../../app/api/projects/[projectId]/media/route.ts",
    "../../app/api/projects/[projectId]/media/albums/route.ts",
    "../../app/api/projects/[projectId]/media/albums/[albumId]/route.ts",
    "../../app/api/projects/[projectId]/media/photos/route.ts",
    "../../app/api/projects/[projectId]/media/photos/[photoId]/route.ts",
    "../../app/api/public/jobs/[slug]/media/route.ts",
    "../../app/api/public/project-photos/[photoId]/route.ts",
  ]) {
    const src = readFileSync(new URL(routeFile, import.meta.url), "utf8");
    assert.match(src, /export const runtime = "nodejs"/, routeFile);
    assert.match(src, /export const dynamic = "force-dynamic"/, routeFile);
    assert.doesNotMatch(src, /\.from\s*\(/, routeFile);
  }
});

test("SEC-15 & SEC-16: upload preflight blocks unauthorized caller before body/sharp/R2 and defaults new_album_is_public to false", async () => {
  const s3 = makeInMemoryS3Client();
  const storage = makeStorage(s3);

  // 1. assertManageMedia denial stops BEFORE reading multipart body or touching R2
  let getReaderCalled = false;
  const unreadStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("------test--\r\n"));
      controller.close();
    },
  });
  const origGetReader = unreadStream.getReader.bind(unreadStream);
  unreadStream.getReader = (...args) => {
    getReaderCalled = true;
    return origGetReader(...args);
  };
  const unauthReq = new Request(`https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`, {
    method: "POST",
    headers: {
      origin: "https://bi.hrpartner.vn",
      host: "bi.hrpartner.vn",
      "sec-fetch-site": "same-origin",
      "content-type": "multipart/form-data; boundary=----test",
    },
    body: unreadStream,
    duplex: "half",
  });
  const deniedDeps = makeDeps(
    {
      assertManageMedia: async () => ({ ok: false, code: "PROJECT_MEDIA_DENIED" }),
    },
    { storage },
  );
  const deniedRes = await handleUploadMediaPhotos(unauthReq, PROJECT_ID, deniedDeps.dependencies);
  assert.equal(deniedRes.status, 403);
  assert.equal((await deniedRes.json()).code, "PROJECT_MEDIA_DENIED");
  assert.equal(unauthReq.bodyUsed, false, "must reject before reading multipart stream");
  assert.equal(getReaderCalled, false, "must not open body reader when unauthorized");
  assert.equal(s3.objects.size, 0);

  // 2. Omitted new_album_is_public defaults to false (private by default)
  const png = await makePng(120, 90);
  const defaultPrivForm = new FormData();
  defaultPrivForm.set("new_album_title", "Nội bộ xưởng");
  defaultPrivForm.set("file", new File([png], "priv.png", { type: "image/png" }));
  const dPriv = makeDeps({}, { storage });
  const privRes = await handleUploadMediaPhotos(
    multipartUploadRequest(
      `https://bi.hrpartner.vn/api/projects/${PROJECT_ID}/media/photos`,
      defaultPrivForm,
    ),
    PROJECT_ID,
    dPriv.dependencies,
  );
  assert.equal(privRes.status, 201);
  const regCall = dPriv.calls.repo.find(([n]) => n === "registerPhoto");
  assert.ok(regCall);
  assert.equal(regCall[1].new_album_is_public, false);
});
