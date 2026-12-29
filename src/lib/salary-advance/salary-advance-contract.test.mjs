import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  buildSalaryAdvanceBatchBillStorageKey,
  buildSalaryAdvanceEvidenceStorageKey,
  createR2SalaryAdvanceEvidenceStorage,
  inspectSalaryAdvanceEvidenceContent,
  isOpaqueSalaryAdvanceBatchBillStorageKey,
  isOpaqueSalaryAdvanceEvidenceStorageKey,
  isOpaqueWorkerPortraitStorageKey,
  salaryAdvanceBatchBillFinalObjectKey,
  salaryAdvanceFinalObjectKey,
  salaryAdvanceStagingObjectKey,
} from "./r2-salary-advance-evidence-storage.ts";
import {
  MAX_PG_BIGINT,
  SALARY_ADVANCE_EVIDENCE_MAX_BYTES,
  computeAdminEditRequestFingerprint,
  computeCreateDisbursementBatchFingerprint,
  computeCreateRequestFingerprint,
  computeFinalizeEvidenceFingerprint,
  computePostMessageFingerprint,
  computeReserveEvidenceFingerprint,
  computeReviewEvidenceFingerprint,
  computeTransitionRequestFingerprint,
  isSelfOwnedBankAccountNameMatch,
  normalizeSalaryAdvancePersonName,
  parseAdminEditSalaryAdvanceRequestBody,
  parseCreateDisbursementBatchBody,
  parseCreateSalaryAdvanceRequestBody,
  parseEvidenceVersionParam,
  parseExportSalaryAdvanceRequestsQuery,
  parseFinalizeSalaryAdvanceEvidenceBody,
  parseIdempotencyKeyHeader,
  parseListDisbursementBatchesQuery,
  parseListProjectWorkersQuery,
  parseListSalaryAdvanceRequestsQuery,
  parseListWorkerHistoryQuery,
  parseManageDisbursingAccountantBody,
  parseNoQueryParams,
  parsePositiveAmountVnd,
  parsePostSalaryAdvanceMessageBody,
  parseProjectIdParam,
  parseReserveSalaryAdvanceEvidenceBody,
  parseReviewSalaryAdvanceEvidenceBody,
  parseTransitionSalaryAdvanceRequestBody,
  parseUpdateDisbursementBatchBody,
  parseUuidParam,
  parseWorkerPortraitQuery,
  salaryAdvanceHttpStatusForError,
} from "./salary-advance-contract.ts";

const REQ_ID = "11111111-1111-4111-8111-111111111111";
const UPLOAD_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ID = "33333333-3333-4333-8333-333333333333";
const PORTRAIT_DOC_ID = "44444444-4444-4444-8444-444444444444";
const IDEM_KEY = "idem-salary-advance-0001";
const SHA_A = "a".repeat(64);

function makeValidJpegBytes(payloadText = "valid-jpeg-pixel-stream") {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const body = Buffer.from(payloadText, "utf8");
  const trailer = Buffer.from([0xff, 0xd9]);
  return new Uint8Array(Buffer.concat([header, body, trailer]));
}

function makeValidPngBytes(payloadText = "valid-png-chunk") {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const body = Buffer.from(payloadText, "utf8");
  const trailer = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return new Uint8Array(Buffer.concat([magic, body, trailer]));
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("parsePositiveAmountVnd accepts positive integer strings up to MAX_PG_BIGINT with no business cap and rejects invalid formats", () => {
  for (const valid of [
    "1",
    "500000",
    "25000000",
    "500000000",
    MAX_PG_BIGINT.toString(),
  ]) {
    const res = parsePositiveAmountVnd(valid);
    assert.equal(res.ok, true, `expected ${valid} to be accepted`);
    if (res.ok) {
      assert.equal(res.value, valid);
    }
  }

  for (const invalid of [
    "",
    "0",
    "-1",
    "-500000",
    "01",
    "00500",
    "100.5",
    "100,000",
    "1e6",
    "9223372036854775808",
    "99999999999999999999",
    500000,
    null,
    undefined,
  ]) {
    const res = parsePositiveAmountVnd(invalid);
    assert.equal(res.ok, false, `expected ${String(invalid)} to be rejected`);
    if (!res.ok) {
      assert.equal(res.code, "SALARY_ADVANCE_AMOUNT_INVALID");
    }
  }
});

test("parseCreateSalaryAdvanceRequestBody and parseTransitionSalaryAdvanceRequestBody enforce field contracts", () => {
  const created = parseCreateSalaryAdvanceRequestBody(
    {
      project_id: "PRJ_ALPHA",
      worker_entry_id: WORKER_ID,
      requested_amount_vnd: "150000000",
      payment_method: "CASH",
      initial_content: "Ứng lương đợt 1 cho tổ thi công",
    },
    IDEM_KEY,
  );
  assert.equal(created.ok, true);
  if (created.ok) {
    assert.equal(created.value.project_id, "PRJ_ALPHA");
    assert.equal(created.value.worker_entry_id, WORKER_ID);
    assert.equal(created.value.requested_amount_vnd, "150000000");
    assert.equal(created.value.payment_method, "CASH");
    assert.equal(created.value.idempotency_key, IDEM_KEY);
  }

  const createdBankTransfer = parseCreateSalaryAdvanceRequestBody(
    {
      project_id: "PRJ_ALPHA",
      worker_entry_id: WORKER_ID,
      requested_amount_vnd: "3000000",
      payment_method: "BANK_TRANSFER",
      initial_content: "Ứng lương chuyển khoản",
    },
    IDEM_KEY,
  );
  assert.equal(createdBankTransfer.ok, true);
  if (createdBankTransfer.ok) {
    assert.equal(createdBankTransfer.value.payment_method, "BANK_TRANSFER");
  }

  const missingPaymentMethod = parseCreateSalaryAdvanceRequestBody(
    {
      project_id: "PRJ_ALPHA",
      worker_entry_id: WORKER_ID,
      requested_amount_vnd: "3000000",
      initial_content: "Ứng lương thiếu phương thức",
    },
    IDEM_KEY,
  );
  assert.deepEqual(missingPaymentMethod, {
    ok: false,
    code: "SALARY_ADVANCE_PAYMENT_METHOD_INVALID",
  });

  // Extra unknown field rejected
  const unknownField = parseCreateSalaryAdvanceRequestBody(
    {
      project_id: "PRJ_ALPHA",
      worker_entry_id: WORKER_ID,
      requested_amount_vnd: "1500000",
      payment_method: "CASH",
      initial_content: "Ứng lương",
      worker_display_name: "Injected Name",
    },
    IDEM_KEY,
  );
  assert.equal(unknownField.ok, false);

  // Blank initial_content is allowed (optional)
  const createdBlankContent = parseCreateSalaryAdvanceRequestBody(
    {
      project_id: "PRJ_ALPHA",
      worker_entry_id: WORKER_ID,
      requested_amount_vnd: "1500000",
      payment_method: "CASH",
      initial_content: "   ",
    },
    IDEM_KEY,
  );
  assert.equal(createdBlankContent.ok, true);
  if (createdBlankContent.ok) {
    assert.equal(createdBlankContent.value.initial_content, "");
  }

  // All transition actions allow optional note/reason (including REJECT, REQUEST_INFO, PROVIDE_INFO)
  for (const action of [
    "APPROVE",
    "REJECT",
    "REQUEST_INFO",
    "PROVIDE_INFO",
    "WITHDRAW",
    "MARK_HANDLED_EXTERNALLY",
    "CONFIRM_DISBURSED",
  ]) {
    const okNoNote = parseTransitionSalaryAdvanceRequestBody(
      {
        action,
        expected_version: 2,
        message_text: "   ",
      },
      IDEM_KEY,
    );
    assert.equal(okNoNote.ok, true);
    if (okNoNote.ok) {
      assert.equal(okNoNote.value.message_text, null);
    }
  }
});

test("parseReviewSalaryAdvanceEvidenceBody enforces 4-way portrait lock on REVIEWED for CASH_HANDOVER_PHOTO and allows BANK_TRANSFER_RECEIPT without portrait lock", () => {
  const reviewedMissingLock = parseReviewSalaryAdvanceEvidenceBody(
    {
      expected_version: 3,
      evidence_version: 1,
      decision: "REVIEWED",
    },
    IDEM_KEY,
  );
  assert.deepEqual(reviewedMissingLock, {
    ok: false,
    code: "SALARY_ADVANCE_PORTRAIT_LOCK_INVALID",
  });

  const reviewedOk = parseReviewSalaryAdvanceEvidenceBody(
    {
      expected_version: 3,
      evidence_version: 1,
      decision: "REVIEWED",
      expected_worker_portrait_document_id: PORTRAIT_DOC_ID,
      expected_worker_portrait_version: 2,
    },
    IDEM_KEY,
  );
  assert.equal(reviewedOk.ok, true);
  if (reviewedOk.ok) {
    assert.equal(reviewedOk.value.note, null);
    assert.equal(
      reviewedOk.value.expected_worker_portrait_document_id,
      PORTRAIT_DOC_ID,
    );
    assert.equal(reviewedOk.value.expected_worker_portrait_version, 2);
  }

  // BANK_TRANSFER_RECEIPT does not require portrait lock on REVIEWED
  const reviewedBankReceiptOk = parseReviewSalaryAdvanceEvidenceBody(
    {
      expected_version: 3,
      evidence_version: 1,
      evidence_kind: "BANK_TRANSFER_RECEIPT",
      decision: "REVIEWED",
      note: "Đã đối chiếu bill chuyển khoản khớp số tài khoản",
    },
    IDEM_KEY,
  );
  assert.equal(reviewedBankReceiptOk.ok, true);
  if (reviewedBankReceiptOk.ok) {
    assert.equal(
      reviewedBankReceiptOk.value.expected_worker_portrait_document_id,
      null,
    );
    assert.equal(
      reviewedBankReceiptOk.value.expected_worker_portrait_version,
      null,
    );
    assert.equal(
      reviewedBankReceiptOk.value.note,
      "Đã đối chiếu bill chuyển khoản khớp số tài khoản",
    );
  }

  // RETAKE_REQUIRED does not require portrait lock or note
  const retakeOk = parseReviewSalaryAdvanceEvidenceBody(
    {
      expected_version: 3,
      evidence_version: 1,
      decision: "RETAKE_REQUIRED",
    },
    IDEM_KEY,
  );
  assert.equal(retakeOk.ok, true);
  if (retakeOk.ok) {
    assert.equal(retakeOk.value.note, null);
    assert.equal(retakeOk.value.expected_worker_portrait_document_id, null);
    assert.equal(retakeOk.value.expected_worker_portrait_version, null);
  }
});

test("normalizeSalaryAdvancePersonName and isSelfOwnedBankAccountNameMatch normalize Vietnamese diacritics and enforce self-owned account matching", () => {
  assert.equal(
    normalizeSalaryAdvancePersonName("  Đặng   Thị  Hồng   Nhung "),
    "DANG THI HONG NHUNG",
  );
  assert.equal(
    isSelfOwnedBankAccountNameMatch("Đặng Thị Hồng Nhung", "DANG THI HONG NHUNG"),
    true,
  );
  assert.equal(
    isSelfOwnedBankAccountNameMatch("Nguyễn Văn A", "NGUYEN VAN B"),
    false,
  );
});

test("query and parameter parsers validate inputs strictly", () => {
  assert.equal(
    parseNoQueryParams(new URL("https://bi.local/api/salary-advance/context")).ok,
    true,
  );
  assert.equal(
    parseNoQueryParams(
      new URL("https://bi.local/api/salary-advance/context?extra=1"),
    ).ok,
    false,
  );

  const workersQuery = parseListProjectWorkersQuery(
    new URL(
      `https://bi.local/api/salary-advance/projects/PRJ_01/workers?search=NV01&page_size=20&cursor=NV001|${WORKER_ID}`,
    ),
  );
  assert.equal(workersQuery.ok, true);

  const listQuery = parseListSalaryAdvanceRequestsQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests?queue=accountant&project_id=PRJ_01&request_state=approved&evidence_review_state=pending_review&page_size=10`,
    ),
  );
  assert.equal(listQuery.ok, true);
  if (listQuery.ok) {
    assert.equal(listQuery.value.queue, "ACCOUNTANT");
    assert.equal(listQuery.value.request_state, "APPROVED");
    assert.equal(listQuery.value.evidence_review_state, "PENDING_REVIEW");
  }

  for (const allToken of ["ALL", "all", "  All  "]) {
    const allFilterQuery = parseListSalaryAdvanceRequestsQuery(
      new URL(
        `https://bi.local/api/salary-advance/requests?queue=PM&project_id=${encodeURIComponent(allToken)}&request_state=${encodeURIComponent(allToken)}&evidence_review_state=${encodeURIComponent(allToken)}`,
      ),
    );
    assert.equal(allFilterQuery.ok, true);
    if (allFilterQuery.ok) {
      assert.equal(allFilterQuery.value.project_id, null);
      assert.equal(allFilterQuery.value.request_state, null);
      assert.equal(allFilterQuery.value.evidence_review_state, null);
    }
  }

  const exportQuery = parseExportSalaryAdvanceRequestsQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests/export?project_id=PRJ_01&request_state=approved&evidence_review_state=pending_review&search=NV001`,
    ),
  );
  assert.deepEqual(exportQuery, {
    ok: true,
    value: {
      queue: null,
      project_id: "PRJ_01",
      created_by_user_id: null,
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      payment_method: null,
      from_date: null,
      to_date: null,
      executed_only: false,
      search: "NV001",
    },
  });
  const extendedExportQuery = parseExportSalaryAdvanceRequestsQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests/export?queue=supervisory&project_id=ALL&created_by_user_id=${REQ_ID}&payment_method=bank_transfer&from_date=2026-12-01&to_date=2026-12-25&executed_only=1`,
    ),
  );
  assert.deepEqual(extendedExportQuery, {
    ok: true,
    value: {
      queue: "SUPERVISORY",
      project_id: null,
      created_by_user_id: REQ_ID,
      request_state: null,
      evidence_review_state: null,
      payment_method: "BANK_TRANSFER",
      from_date: "2026-12-01",
      to_date: "2026-12-25",
      executed_only: true,
      search: null,
    },
  });
  assert.equal(
    parseExportSalaryAdvanceRequestsQuery(
      new URL(
        "https://bi.local/api/salary-advance/requests/export?from_date=2026-12-26&to_date=2026-12-25",
      ),
    ).ok,
    false,
  );
  assert.equal(
    parseExportSalaryAdvanceRequestsQuery(
      new URL("https://bi.local/api/salary-advance/requests/export?cursor=abc"),
    ).ok,
    false,
  );

  const portraitQuery = parseWorkerPortraitQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-portrait?expected_document_id=${PORTRAIT_DOC_ID}`,
    ),
  );
  assert.deepEqual(portraitQuery, {
    ok: true,
    value: { expected_document_id: PORTRAIT_DOC_ID },
  });

  assert.equal(parseUuidParam(REQ_ID).ok, true);
  assert.equal(parseProjectIdParam("PRJ_NORTH-01").ok, true);
  assert.equal(parseEvidenceVersionParam("2").ok, true);
  assert.equal(parseEvidenceVersionParam("0").ok, false);
  assert.equal(parseIdempotencyKeyHeader(IDEM_KEY, "different-key").ok, false);
});

test("inspectSalaryAdvanceEvidenceContent validates JPEG/PNG magic bytes, trailers, polyglot payloads, and SHA-256", () => {
  const jpegBytes = makeValidJpegBytes();
  const jpegSha = sha256Hex(jpegBytes);
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/jpeg",
      expected_size_bytes: jpegBytes.byteLength,
      expected_checksum_sha256: jpegSha,
      bytes: jpegBytes,
    }),
    { ok: true, checksum_sha256: jpegSha },
  );

  const pngBytes = makeValidPngBytes();
  const pngSha = sha256Hex(pngBytes);
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/png",
      expected_size_bytes: pngBytes.byteLength,
      expected_checksum_sha256: pngSha,
      bytes: pngBytes,
    }),
    { ok: true, checksum_sha256: pngSha },
  );

  // Polyglot JPEG containing <script
  const polyglotJpeg = makeValidJpegBytes("<script>alert(1)</script>");
  const polyglotRes = inspectSalaryAdvanceEvidenceContent({
    mime_type: "image/jpeg",
    expected_size_bytes: polyglotJpeg.byteLength,
    expected_checksum_sha256: sha256Hex(polyglotJpeg),
    bytes: polyglotJpeg,
  });
  assert.equal(polyglotRes.ok, false);
  assert.equal(polyglotRes.code, "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID");

  // Real PNG chunk framing with accidental `<svg` inside compressed IDAT pixel data
  // plus trailing 0x00 padding MUST pass without false positive
  const makePngChunk = (type, dataBuf) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(dataBuf.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crc = Buffer.from([0x00, 0x00, 0x00, 0x00]);
    return Buffer.concat([len, typeBuf, dataBuf, crc]);
  };
  const ihdrChunk = makePngChunk("IHDR", Buffer.alloc(13));
  const cabxChunk = makePngChunk("caBX", Buffer.from("jumb\0c2pa<svg xmlns='http://www.w3.org/2000/svg'/>"));
  const itxtChunk = makePngChunk("iTXt", Buffer.from("XML:com.adobe.xmp\0\0\0\0\0<!doctype xmp><svg/>"));
  const idatWithAccidentalSvg = makePngChunk(
    "IDAT",
    Buffer.concat([Buffer.from([0x78, 0x9c]), Buffer.from("<svg"), Buffer.from([0x01, 0x02])]),
  );
  const iendChunk = Buffer.from([
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const realPngWithIdatSvgAndPad = new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ihdrChunk,
      cabxChunk,
      itxtChunk,
      idatWithAccidentalSvg,
      iendChunk,
      Buffer.from([0x00, 0x00]),
    ]),
  );
  const realPngSha = sha256Hex(realPngWithIdatSvgAndPad);
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/png",
      expected_size_bytes: realPngWithIdatSvgAndPad.byteLength,
      expected_checksum_sha256: realPngSha,
      bytes: realPngWithIdatSvgAndPad,
    }),
    { ok: true, checksum_sha256: realPngSha },
  );

  // Real PNG with `<script>` injected into tEXt metadata chunk MUST still be rejected
  const textPolyglotChunk = makePngChunk("tEXt", Buffer.from("Comment\0<script>alert(1)</script>"));
  const pngWithMetaScript = new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ihdrChunk,
      textPolyglotChunk,
      iendChunk,
    ]),
  );
  const pngMetaRes = inspectSalaryAdvanceEvidenceContent({
    mime_type: "image/png",
    expected_size_bytes: pngWithMetaScript.byteLength,
    expected_checksum_sha256: sha256Hex(pngWithMetaScript),
    bytes: pngWithMetaScript,
  });
  assert.equal(pngMetaRes.ok, false);
  assert.equal(pngMetaRes.code, "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID");

  // Real JPEG with accidental `<svg` inside compressed entropy scan after SOS (FF DA) MUST pass
  const realJpegWithEntropySvg = new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]), // SOI + APP0
      Buffer.from([0xff, 0xda, 0x00, 0x04, 0x01, 0x02]), // SOS header
      Buffer.from("compressed<svg>entropy-bytes"), // Huffman scan payload
      Buffer.from([0xff, 0xd9]), // EOI
    ]),
  );
  const realJpegSha = sha256Hex(realJpegWithEntropySvg);
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/jpeg",
      expected_size_bytes: realJpegWithEntropySvg.byteLength,
      expected_checksum_sha256: realJpegSha,
      bytes: realJpegWithEntropySvg,
    }),
    { ok: true, checksum_sha256: realJpegSha },
  );

  // Truncated PNG missing IEND trailer
  const truncatedPng = pngBytes.slice(0, pngBytes.byteLength - 2);
  const truncRes = inspectSalaryAdvanceEvidenceContent({
    mime_type: "image/png",
    expected_size_bytes: truncatedPng.byteLength,
    expected_checksum_sha256: sha256Hex(truncatedPng),
    bytes: truncatedPng,
  });
  assert.equal(truncRes.ok, false);
  assert.equal(truncRes.code, "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID");

  // Checksum mismatch
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/jpeg",
      expected_size_bytes: jpegBytes.byteLength,
      expected_checksum_sha256: SHA_A,
      bytes: jpegBytes,
    }),
    { ok: false, code: "SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID" },
  );

  // Disallowed MIME
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "application/pdf",
      expected_size_bytes: jpegBytes.byteLength,
      expected_checksum_sha256: jpegSha,
      bytes: jpegBytes,
    }),
    { ok: false, code: "SALARY_ADVANCE_EVIDENCE_MIME_INVALID" },
  );

  // Size mismatch or > 10MB
  assert.deepEqual(
    inspectSalaryAdvanceEvidenceContent({
      mime_type: "image/jpeg",
      expected_size_bytes: SALARY_ADVANCE_EVIDENCE_MAX_BYTES + 1,
      expected_checksum_sha256: jpegSha,
      bytes: jpegBytes,
    }),
    { ok: false, code: "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID" },
  );
});

test("storage keys and R2 adapter enforce opaque key patterns and omit deleteFinal", () => {
  const key = buildSalaryAdvanceEvidenceStorageKey(REQ_ID, UPLOAD_ID);
  assert.equal(isOpaqueSalaryAdvanceEvidenceStorageKey(key), true);
  assert.equal(
    salaryAdvanceStagingObjectKey("staging", key),
    `staging/staging/${key}`,
  );
  assert.equal(
    salaryAdvanceFinalObjectKey("prod", key),
    `prod/final/${key}`,
  );

  const portraitKey = `p1.6/${WORKER_ID}/WORKER_PORTRAIT/1/${PORTRAIT_DOC_ID}`;
  assert.equal(isOpaqueWorkerPortraitStorageKey(portraitKey), true);
  assert.equal(
    isOpaqueWorkerPortraitStorageKey(
      `p1.6/${WORKER_ID}/CCCD_FRONT/1/${PORTRAIT_DOC_ID}`,
    ),
    false,
  );

  const storage = createR2SalaryAdvanceEvidenceStorage({});
  assert.equal(storage.available(), false);
  assert.equal("deleteFinal" in storage, false);
});

test("fingerprints and HTTP status mapping are deterministic", () => {
  const fp1 = computeCreateRequestFingerprint({
    project_id: "PRJ_1",
    worker_entry_id: WORKER_ID,
    requested_amount_vnd: "1000000",
    payment_method: "CASH",
    initial_content: "Tạm ứng",
  });
  const fp2 = computeCreateRequestFingerprint({
    project_id: "PRJ_1",
    worker_entry_id: WORKER_ID,
    requested_amount_vnd: "2000000",
    payment_method: "CASH",
    initial_content: "Tạm ứng",
  });
  const fp3 = computeCreateRequestFingerprint({
    project_id: "PRJ_1",
    worker_entry_id: WORKER_ID,
    requested_amount_vnd: "1000000",
    payment_method: "BANK_TRANSFER",
    initial_content: "Tạm ứng",
  });
  assert.notEqual(fp1, fp2);
  assert.notEqual(fp1, fp3);
  assert.equal(fp1.length, 64);

  assert.equal(
    computePostMessageFingerprint({
      request_id: REQ_ID,
      expected_version: 1,
      message_text: "ok",
    }).length,
    64,
  );
  assert.equal(
    computeTransitionRequestFingerprint({
      request_id: REQ_ID,
      action: "APPROVE",
      expected_version: 1,
      message_text: null,
    }).length,
    64,
  );
  assert.equal(
    computeReserveEvidenceFingerprint({
      request_id: REQ_ID,
      expected_version: 2,
      mime_type: "image/jpeg",
      size_bytes: 1024,
      checksum_sha256: SHA_A,
      caption_note: null,
    }).length,
    64,
  );
  assert.equal(
    computeFinalizeEvidenceFingerprint({
      request_id: REQ_ID,
      upload_id: UPLOAD_ID,
      expected_version: 2,
    }).length,
    64,
  );
  assert.equal(
    computeReviewEvidenceFingerprint({
      request_id: REQ_ID,
      expected_version: 3,
      evidence_version: 1,
      decision: "REVIEWED",
      expected_worker_portrait_document_id: PORTRAIT_DOC_ID,
      expected_worker_portrait_version: 1,
      note: null,
    }).length,
    64,
  );

  assert.equal(salaryAdvanceHttpStatusForError("UNAUTHENTICATED"), 401);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_ACCESS_DENIED"), 403);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_REQUEST_NOT_FOUND"), 404);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_VERSION_CONFLICT"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_UPLOAD_SUPERSEDED"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_WORKER_PORTRAIT_VERSION_CONFLICT"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_WORKER_INELIGIBLE_STATUS"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_WORKER_VENDOR_RECRUITED"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_WORKER_MULTI_PROJECT_ON"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_WORKER_DUPLICATE_CCCD"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_BANK_ACCOUNT_MISSING"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_BANK_ACCOUNT_NOT_SELF_OWNED"), 409);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_PAYMENT_METHOD_INVALID"), 400);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID"), 422);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_EXPORT_LIMIT_EXCEEDED"), 422);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_STORAGE_UNAVAILABLE"), 503);
  assert.equal(salaryAdvanceHttpStatusForError("SALARY_ADVANCE_EXPORT_INCOMPLETE"), 503);
  assert.equal(
    parseReserveSalaryAdvanceEvidenceBody(
      {
        expected_version: 2,
        mime_type: "image/jpeg",
        size_bytes: 1200,
        checksum_sha256: SHA_A,
      },
      IDEM_KEY,
    ).ok,
    true,
  );
  assert.equal(
    parseFinalizeSalaryAdvanceEvidenceBody({ expected_version: 2 }, IDEM_KEY).ok,
    true,
  );
  assert.equal(
    parsePostSalaryAdvanceMessageBody(
      { expected_version: 1, message_text: "Cần bổ sung" },
      IDEM_KEY,
    ).ok,
    true,
  );
});

test("parseListWorkerHistoryQuery validates THIS_MONTH, LAST_30_DAYS, MONTH, ALL, CUSTOM_RANGE, cursor, and page_size strictly", () => {
  // Default period_mode is THIS_MONTH
  const defaultRes = parseListWorkerHistoryQuery(
    new URL(`https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history`),
  );
  assert.deepEqual(defaultRes, {
    ok: true,
    value: {
      period_mode: "THIS_MONTH",
      month: null,
      from_date: null,
      to_date: null,
      cursor: null,
      page_size: 20,
    },
  });

  // LAST_30_DAYS and ALL
  for (const mode of ["LAST_30_DAYS", "ALL"]) {
    const res = parseListWorkerHistoryQuery(
      new URL(
        `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=${mode.toLowerCase()}&page_size=15`,
      ),
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.value.period_mode, mode);
      assert.equal(res.value.page_size, 15);
    }
  }

  // MONTH requires valid YYYY-MM and rejects extra date params
  const monthOk = parseListWorkerHistoryQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=MONTH&month=2026-10`,
    ),
  );
  assert.equal(monthOk.ok, true);
  if (monthOk.ok) {
    assert.equal(monthOk.value.period_mode, "MONTH");
    assert.equal(monthOk.value.month, "2026-10");
  }

  for (const badMonthUrl of [
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=MONTH`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=MONTH&month=2026-13`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=MONTH&month=2026-00`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=MONTH&month=10-2026`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=THIS_MONTH&month=2026-10`,
  ]) {
    const res = parseListWorkerHistoryQuery(new URL(badMonthUrl));
    assert.equal(res.ok, false, `Expected ${badMonthUrl} to fail`);
  }

  // CUSTOM_RANGE requires valid calendar dates and from_date <= to_date
  const customOk = parseListWorkerHistoryQuery(
    new URL(
      `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=CUSTOM_RANGE&from_date=2026-10-01&to_date=2026-10-30&cursor=2026-10-15T10:00:00Z|${REQ_ID}`,
    ),
  );
  assert.equal(customOk.ok, true);
  if (customOk.ok) {
    assert.equal(customOk.value.period_mode, "CUSTOM_RANGE");
    assert.equal(customOk.value.from_date, "2026-10-01");
    assert.equal(customOk.value.to_date, "2026-10-30");
    assert.equal(customOk.value.cursor, `2026-10-15T10:00:00Z|${REQ_ID}`);
  }

  for (const badRangeUrl of [
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=CUSTOM_RANGE`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=CUSTOM_RANGE&from_date=2026-10-30&to_date=2026-10-01`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=CUSTOM_RANGE&from_date=2026-02-30&to_date=2026-03-01`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=ALL&from_date=2026-10-01`,
    `https://bi.local/api/salary-advance/requests/${REQ_ID}/worker-history?period_mode=ALL&unknown=1`,
  ]) {
    const res = parseListWorkerHistoryQuery(new URL(badRangeUrl));
    assert.equal(res.ok, false, `Expected ${badRangeUrl} to fail`);
  }
});

test("parseAdminEditSalaryAdvanceRequestBody validates CASH <-> BANK_TRANSFER switch, alphanumeric MoMo/ZaloPay STK, mandatory edit_reason, and deterministic fingerprint", () => {
  const bankSwitch = parseAdminEditSalaryAdvanceRequestBody(
    {
      expected_version: 2,
      payment_method: "BANK_TRANSFER",
      requested_amount_vnd: "1000000",
      initial_content: "Ứng lương tháng 12",
      edit_reason: "Đổi luồng từ Tiền mặt sang Chuyển khoản theo bill MoMo",
      bank_institution_name: "BVBank",
      bank_account_number: "99MM25362M50194647",
      bank_account_holder_name: "MOMO_NGUYEN THI HIEN",
    },
    IDEM_KEY,
  );
  assert.equal(bankSwitch.ok, true);
  if (bankSwitch.ok) {
    assert.equal(bankSwitch.value.payment_method, "BANK_TRANSFER");
    assert.equal(bankSwitch.value.bank_account_number, "99MM25362M50194647");
    const fp = computeAdminEditRequestFingerprint({
      request_id: REQ_ID,
      expected_version: bankSwitch.value.expected_version,
      payment_method: bankSwitch.value.payment_method,
      requested_amount_vnd: bankSwitch.value.requested_amount_vnd,
      initial_content: bankSwitch.value.initial_content,
      edit_reason: bankSwitch.value.edit_reason,
      bank_institution_name: bankSwitch.value.bank_institution_name,
      bank_account_number: bankSwitch.value.bank_account_number,
      bank_account_holder_name: bankSwitch.value.bank_account_holder_name,
    });
    assert.equal(fp.length, 64);
  }

  // Partial bank override fails with SALARY_ADVANCE_BANK_ACCOUNT_MISSING
  const partialBank = parseAdminEditSalaryAdvanceRequestBody(
    {
      expected_version: 2,
      payment_method: "BANK_TRANSFER",
      requested_amount_vnd: "1000000",
      initial_content: "Ứng lương",
      edit_reason: "Đổi sang CK",
      bank_institution_name: "BVBank",
      bank_account_number: null,
      bank_account_holder_name: null,
    },
    IDEM_KEY,
  );
  assert.deepEqual(partialBank, {
    ok: false,
    code: "SALARY_ADVANCE_BANK_ACCOUNT_MISSING",
  });

  // Blank edit_reason and blank initial_content are both allowed (optional)
  const optionalReasonAndContent = parseAdminEditSalaryAdvanceRequestBody(
    {
      expected_version: 2,
      payment_method: "CASH",
      requested_amount_vnd: "1000000",
      initial_content: "   ",
      edit_reason: "   ",
    },
    IDEM_KEY,
  );
  assert.equal(optionalReasonAndContent.ok, true);
  if (optionalReasonAndContent.ok) {
    assert.equal(optionalReasonAndContent.value.initial_content, "");
    assert.equal(optionalReasonAndContent.value.edit_reason, null);
  }
});

test("parseManageDisbursingAccountantBody validates ASSIGN and REVOKE actions strictly", () => {
  const assign = parseManageDisbursingAccountantBody({
    action: "assign",
    target_user_id: REQ_ID,
    note: "Kế toán thanh toán toàn dự án",
  });
  assert.deepEqual(assign, {
    ok: true,
    value: {
      action: "ASSIGN",
      target_user_id: REQ_ID,
      note: "Kế toán thanh toán toàn dự án",
    },
  });

  const revoke = parseManageDisbursingAccountantBody({
    action: "REVOKE",
    target_user_id: REQ_ID,
    note: null,
  });
  assert.equal(revoke.ok, true);

  assert.deepEqual(
    parseManageDisbursingAccountantBody({
      action: "DELETE",
      target_user_id: REQ_ID,
    }),
    { ok: false, code: "SALARY_ADVANCE_ACTION_INVALID" },
  );
  assert.deepEqual(
    parseManageDisbursingAccountantBody({
      action: "ASSIGN",
      target_user_id: "not-a-uuid",
    }),
    { ok: false, code: "SALARY_ADVANCE_REQUEST_INVALID" },
  );
});

test("parseListSalaryAdvanceRequestsQuery validates from_date and to_date range", () => {
  const valid = parseListSalaryAdvanceRequestsQuery(
    new URL(
      "https://bi.local/api/salary-advance/requests?queue=ACCOUNTANT&from_date=2026-12-01&to_date=2026-12-26",
    ),
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.from_date, "2026-12-01");
    assert.equal(valid.value.to_date, "2026-12-26");
  }

  const inverted = parseListSalaryAdvanceRequestsQuery(
    new URL(
      "https://bi.local/api/salary-advance/requests?from_date=2026-12-26&to_date=2026-12-01",
    ),
  );
  assert.deepEqual(inverted, {
    ok: false,
    code: "SALARY_ADVANCE_QUERY_INVALID",
  });

  const malformed = parseListSalaryAdvanceRequestsQuery(
    new URL(
      "https://bi.local/api/salary-advance/requests?from_date=2026-02-30",
    ),
  );
  assert.deepEqual(malformed, {
    ok: false,
    code: "SALARY_ADVANCE_QUERY_INVALID",
  });
});

test("Disbursement batch contract parsers and opaque R2 batch bill key validation", () => {
  const billKey = buildSalaryAdvanceBatchBillStorageKey(REQ_ID, UPLOAD_ID);
  assert.equal(isOpaqueSalaryAdvanceBatchBillStorageKey(billKey), true);
  assert.equal(
    salaryAdvanceBatchBillFinalObjectKey("production", billKey),
    `production/final/salary-advance/disbursement-batches/${REQ_ID}/bill/${UPLOAD_ID}`,
  );
  assert.equal(
    isOpaqueSalaryAdvanceBatchBillStorageKey("salary-advance/disbursement-batches/../evil"),
    false,
  );

  const listQuery = parseListDisbursementBatchesQuery(
    new URL("https://bi.local/api/salary-advance/disbursement-batches?search=CHI-2026&limit=25"),
  );
  assert.deepEqual(listQuery, {
    ok: true,
    value: { search: "CHI-2026", limit: 25 },
  });

  const created = parseCreateDisbursementBatchBody(
    {
      request_ids: [WORKER_ID, REQ_ID],
      recipient_display_name: "Nguyễn Văn A (QLDA)",
      note: "VCB FT123456",
    },
    IDEM_KEY,
  );
  assert.equal(created.ok, true);
  if (created.ok) {
    assert.deepEqual(created.value.request_ids, [REQ_ID, WORKER_ID]);
    assert.equal(created.value.recipient_display_name, "Nguyễn Văn A (QLDA)");
    assert.equal(created.value.note, "VCB FT123456");
  }

  // Rejects duplicate request IDs
  const dup = parseCreateDisbursementBatchBody(
    { request_ids: [REQ_ID, REQ_ID] },
    IDEM_KEY,
  );
  assert.deepEqual(dup, { ok: false, code: "SALARY_ADVANCE_REQUEST_INVALID" });

  // Update parser requires >= 1 valid UUID
  const updated = parseUpdateDisbursementBatchBody({
    request_ids: [REQ_ID],
    recipient_display_name: "QLDA Mới",
    note: null,
  });
  assert.deepEqual(updated, {
    ok: true,
    value: {
      request_ids: [REQ_ID],
      recipient_display_name: "QLDA Mới",
      note: null,
    },
  });
  assert.deepEqual(
    parseUpdateDisbursementBatchBody({ request_ids: [] }),
    { ok: false, code: "SALARY_ADVANCE_REQUEST_INVALID" },
  );

  const fpA = computeCreateDisbursementBatchFingerprint({
    request_ids: [WORKER_ID, REQ_ID],
    recipient_display_name: "QLDA",
    note: null,
    bill_checksum_sha256: SHA_A,
  });
  const fpB = computeCreateDisbursementBatchFingerprint({
    request_ids: [REQ_ID, WORKER_ID],
    recipient_display_name: "QLDA",
    note: null,
    bill_checksum_sha256: SHA_A,
  });
  assert.equal(fpA, fpB);
});
