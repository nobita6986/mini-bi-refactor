import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function resolveCandidatePath(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ];
  return (
    candidates.find((candidate) => {
      try {
        return existsSync(candidate) && statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/link") {
      return nextResolve("next/link.js", context);
    }
    if (specifier === "next/navigation") {
      return nextResolve("next/navigation.js", context);
    }
    if (specifier.startsWith("@/")) {
      const target = resolveCandidatePath(path.join(repoRoot, "src", specifier.slice(2)));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:") &&
      !context.parentURL.includes("/node_modules/") &&
      !context.parentURL.includes("\\node_modules\\")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveCandidatePath(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) {
      return {
        format: "module",
        source: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      let sourceText = readFileSync(filePath, "utf8");
      if (url.endsWith("/src/components/ui/form-dialog.tsx")) {
        sourceText = sourceText.replace(
          'import { Dialog } from "radix-ui";',
          `import { createElement, Fragment } from "react";
const Dialog = {
  Root: ({ open, children }: any) => (open ? createElement(Fragment, null, children) : null),
  Trigger: ({ children }: any) => createElement(Fragment, null, children),
  Portal: ({ children }: any) => createElement(Fragment, null, children),
  Overlay: (props: any) => createElement("div", props),
  Content: ({ onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, onInteractOutside, ...props }: any) =>
    createElement("div", { role: "dialog", ...props }),
  Title: (props: any) => createElement("h2", props),
  Description: (props: any) => createElement("p", props),
  Close: ({ children }: any) => createElement(Fragment, null, children),
};`,
        );
      }
      const transpiled = ts.transpileModule(sourceText, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { OrgBrandingProvider } = await import("@/lib/appearance/branding-context");
const { AssetListWorkspace } = await import("./asset-list-workspace.tsx");
const { AssetDetailWorkspace } = await import("./asset-detail-workspace.tsx");
const { BranchAssetsTabPanel } = await import("./branch-assets-tab-panel.tsx");
const { ApprovalAssetIntakeDialog } = await import("./approval-asset-intake-dialog.tsx");
const { PersonAssetHoldingsCard } = await import("./person-asset-holdings-card.tsx");
const {
  extractUnreturnedAssetsConflict,
  PersonOffboardingAssetGuard,
} = await import("../admin/person-offboarding-asset-guard.tsx");
const {
  ASSET_COST_CATEGORY_CODES,
  ASSET_WORKSPACE_TABS,
  buildAssignAssetPayload,
  buildAssetListUrl,
  buildAssetQrStickerModel,
  buildIntakeFromApprovalPayload,
  buildReturnAssetPayload,
  buildUpsertAssetPayload,
  classifyAssetApiFailure,
  computeBulkAssignmentAvailability,
  costCategoryLabel,
  detectForbiddenSecretPattern,
  encodeQrCodeMatrix,
  evaluateAssetExpiryWarning,
  formatBranchOptionLabel,
  INITIAL_UPSERT_ASSET_DRAFT,
  normalizeAssetDetailResponse,
  normalizeAssetListResponse,
  normalizeAssetViewerPermissions,
  buildActiveHoldingsUrl,
  extractAssetCodeFromQrText,
  normalizeActiveHoldingsResponse,
  normalizePendingIntakesResponse,
  normalizePersonHoldingsResponse,
  resolveAssetWorkspaceTab,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  validateOffboardingAssetGuard,
} = await import("./assets-ui-model.ts");

const ACME_BRAND = Object.freeze({
  brandName: "AcmeStaff",
  shortName: "ACME",
  companyLegalName: "Acme Staffing JSC",
  supportHotline: "1900 8888",
});

const BRAND_LEAK_RE = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;

const BRANCH_BN_ID = "22222222-2222-4222-8222-222222222222";
const WAREHOUSE_BN_ID = "99991111-1111-4111-8111-111111111111";
const ASSET_SIM_ID = "aaaa1111-1111-4111-8111-111111111111";
const ASSET_BULK_ID = "bbbb2222-2222-4222-8222-222222222222";
const PERSON_ID = "33333333-3333-4333-8333-333333333333";
const HOLDING_ID = "44444444-4444-4444-8444-444444444444";

function makeSampleSimAsset(overrides = {}) {
  return {
    asset_id: ASSET_SIM_ID,
    asset_code: "TS-2026-0001",
    branch_id: BRANCH_BN_ID,
    branch_code: "BACNINH",
    branch_name: "Chi nhánh Bắc Ninh",
    warehouse_id: WAREHOUSE_BN_ID,
    warehouse_code: "KHO-BACNINH",
    warehouse_name: "Kho mặc định Chi nhánh Bắc Ninh",
    asset_class: "PHYSICAL",
    tracking_mode: "SERIALIZED",
    cost_category_code: "TELECOM_SIM",
    display_name: "SIM Hotline Tuyển dụng Bắc Ninh",
    description: "SIM công vụ cấp cho nhóm tuyển dụng KCN Yên Phong",
    status: "IN_USE",
    total_quantity: 1,
    available_quantity: 0,
    purchase_cost_vnd: 250000,
    purchase_date: "2026-12-01",
    vendor_name: "Viettel Store Bắc Ninh",
    serial_or_imei: "8984048000123456789",
    brand_model: "Viettel 5G",
    warranty_expires_on: "2026-12-28",
    sim_phone_number: "0988777666",
    sim_carrier: "Viettel",
    sim_kind: "PHYSICAL_SIM",
    account_identifier: null,
    credential_vault_ref: null,
    billing_cycle: null,
    renewal_cost_vnd: null,
    expires_on: null,
    auto_renew: false,
    source_approval_request_id: "55555555-5555-4555-8555-555555555555",
    source_approval_request_code: "DX-2026-0088",
    source_approval_line_index: 0,
    active_holder_summary: "Nguyễn Minh Tuấn (EMP-108)",
    active_holders_count: 1,
    last_stocktake_at: "2026-12-17T08:30:00.000Z",
    last_stocktake_by_display_name: "Trần Thủ Kho",
    version: 3,
    updated_at: "2026-12-17T08:30:00.000Z",
    ...overrides,
  };
}

function makeSampleHolding(overrides = {}) {
  return {
    holding_id: HOLDING_ID,
    asset_id: ASSET_SIM_ID,
    asset_code: "TS-2026-0001",
    display_name: "SIM Hotline Tuyển dụng Bắc Ninh",
    asset_class: "PHYSICAL",
    tracking_mode: "SERIALIZED",
    cost_category_code: "TELECOM_SIM",
    branch_id: BRANCH_BN_ID,
    branch_code: "BACNINH",
    branch_name: "Chi nhánh Bắc Ninh",
    warehouse_id: WAREHOUSE_BN_ID,
    warehouse_code: "KHO-BACNINH",
    warehouse_name: "Kho mặc định Chi nhánh Bắc Ninh",
    holder_person_id: PERSON_ID,
    holder_display_name: "Nguyễn Minh Tuấn",
    holder_employee_code: "EMP-108",
    holder_phone: "0901234567",
    assigned_quantity: 1,
    seat_or_sub_identifier: null,
    serial_or_imei: "8984048000123456789",
    sim_phone_number: "0988777666",
    sim_carrier: "Viettel",
    account_identifier: null,
    unit_estimated_value_vnd: 250000,
    assigned_at: "2026-12-05T03:00:00.000Z",
    assigned_by_display_name: "Trần Thủ Kho",
    acknowledged_at: null,
    returned_at: null,
    returned_by_display_name: null,
    return_condition: null,
    returned_to_warehouse_id: null,
    returned_to_warehouse_name: null,
    handover_note: "Bàn giao kèm phôi SIM 5G",
    return_note: null,
    version: 1,
    ...overrides,
  };
}

describe("Phase 3 & Phase 5 Assets, Warehouses, Custody & Offboarding Guard UI", () => {
  it("validates shared 15 cost categories, URL builder, normalizers, and expiry warnings", () => {
    assert.equal(ASSET_COST_CATEGORY_CODES.length, 17);
    assert.equal(ASSET_WORKSPACE_TABS.length, 6);
    for (const code of ASSET_COST_CATEGORY_CODES) {
      assert.ok(costCategoryLabel(code).length > 3);
    }

    assert.equal(resolveAssetWorkspaceTab("pending-intakes"), "pending-intakes");
    assert.equal(resolveAssetWorkspaceTab("assigned"), "assigned");
    assert.equal(resolveAssetWorkspaceTab("stocktake"), "stocktake");
    assert.equal(resolveAssetWorkspaceTab("unknown"), "my-holdings");

    assert.equal(
      extractAssetCodeFromQrText("https://bi.hrpartner.vn/assets/TS-2026-0042?src=qr"),
      "TS-2026-0042",
    );
    assert.equal(extractAssetCodeFromQrText("  bq-2026-0009 "), "BQ-2026-0009");

    const activeHoldingsUrl = buildActiveHoldingsUrl({
      branchId: BRANCH_BN_ID,
      ackState: "PENDING",
      q: "Minh Tuấn",
      limit: 50,
      offset: 0,
    });
    assert.match(activeHoldingsUrl, /^\/api\/assets\/holdings\?/);
    assert.match(activeHoldingsUrl, /ack_state=PENDING/);

    const normalizedActiveHoldings = normalizeActiveHoldingsResponse({
      ok: true,
      data: {
        viewer: { can_view_company_assets: true, can_assign_assets: true },
        summary: {
          active_holdings_count: 1,
          unacknowledged_count: 1,
          acknowledged_count: 0,
          distinct_holders_count: 1,
          total_estimated_value_vnd: 250000,
        },
        items: [
          {
            ...makeSampleHolding(),
            holder_job_title: "Chuyên viên tuyển dụng",
            status: "IN_USE",
            estimated_value_vnd: 250000,
            total_quantity: 1,
            available_quantity: 0,
          },
        ],
        total: 1,
        limit: 50,
        offset: 0,
      },
    });
    assert.equal(normalizedActiveHoldings?.items.length, 1);
    assert.equal(normalizedActiveHoldings?.items[0].holder_job_title, "Chuyên viên tuyển dụng");

    const url = buildAssetListUrl({
      scope: "COMPANY",
      branchId: BRANCH_BN_ID,
      warehouseId: WAREHOUSE_BN_ID,
      assetClass: "PHYSICAL",
      status: "IN_USE",
      costCategoryCode: "TELECOM_SIM",
      q: "0988777666",
      limit: 50,
      offset: 0,
    });
    assert.match(url, /^\/api\/assets\?/);
    assert.match(url, /scope=COMPANY/);
    assert.match(url, /cost_category_code=TELECOM_SIM/);
    assert.match(url, /q=0988777666/);

    const expSoon = evaluateAssetExpiryWarning("2026-12-22", "2026-12-17");
    assert.equal(expSoon.isWarning, true);
    assert.equal(expSoon.daysRemaining, 5);
    assert.equal(expSoon.tone, "danger");

    const normalizedList = normalizeAssetListResponse({
      ok: true,
      data: {
        items: [makeSampleSimAsset()],
        total: 1,
      },
    });
    assert.ok(normalizedList);
    assert.equal(normalizedList.items[0].sim_phone_number, "0988777666");

    const normalizedIntakes = normalizePendingIntakesResponse({
      ok: true,
      data: {
        items: [
          {
            request_id: "55555555-5555-4555-8555-555555555555",
            request_code: "DX-2026-0099",
            line_index: 1,
            item_name: "Tai nghe chống ồn Call Center",
            item_kind: "PHYSICAL_ASSET",
            cost_category_code: "OFFICE_EQUIPMENT",
            quantity: 10,
            unit_price_vnd: 450000,
            branch_id: BRANCH_BN_ID,
            branch_name: "Chi nhánh Bắc Ninh",
            warehouse_id: WAREHOUSE_BN_ID,
            intended_recipient_person_id: PERSON_ID,
            intended_recipient_name: "Nguyễn Minh Tuấn",
          },
        ],
      },
    });
    assert.ok(normalizedIntakes);
    assert.equal(normalizedIntakes.length, 1);
    assert.equal(normalizedIntakes[0].intended_recipient_person_id, PERSON_ID);

    const normalizedHoldings = normalizePersonHoldingsResponse({
      ok: true,
      data: {
        person_id: PERSON_ID,
        active_holdings: [makeSampleHolding()],
        historical_holdings: [],
      },
    });
    assert.ok(normalizedHoldings);
    assert.equal(normalizedHoldings.summary.active_count, 1);
    assert.equal(normalizedHoldings.summary.unacknowledged_count, 1);
    assert.equal(normalizedHoldings.summary.total_estimated_value_vnd, 250000);
  });

  it("blocks PRIVATE KEY, ghp_, sk-, and JWT secret patterns across all asset mutation builders", () => {
    const samples = [
      ["PRIVATE_KEY", "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA..."],
      ["GITHUB_TOKEN", "Token: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234"],
      ["SK_KEY", "Key sk-proj_1234567890abcdefghijklmnop"],
      [
        "JWT_TOKEN",
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      ],
    ];

    for (const [expectedKind, secretSample] of samples) {
      const check = detectForbiddenSecretPattern(secretSample);
      assert.equal(check.blocked, true);
      assert.equal(check.kind, expectedKind);
      assert.match(check.message ?? "", /Không nhập mật khẩu \/ API key \/ token vào hệ thống/);

      const upsertBlocked = buildUpsertAssetPayload({
        ...INITIAL_UPSERT_ASSET_DRAFT,
        branchId: BRANCH_BN_ID,
        warehouseId: WAREHOUSE_BN_ID,
        assetClass: "INTANGIBLE",
        displayName: "Google Workspace Business",
        accountIdentifier: "admin@company.vn",
        credentialVaultRef: secretSample,
      });
      assert.equal(upsertBlocked.ok, false);
      assert.match(upsertBlocked.message, /Không nhập mật khẩu \/ API key \/ token vào hệ thống/);
    }

    // Safe vault reference succeeds
    const safeUpsert = buildUpsertAssetPayload({
      ...INITIAL_UPSERT_ASSET_DRAFT,
      branchId: BRANCH_BN_ID,
      warehouseId: WAREHOUSE_BN_ID,
      assetClass: "INTANGIBLE",
      trackingMode: "BULK",
      totalQuantity: "25",
      costCategoryCode: "SOFTWARE_LICENSE",
      displayName: "Google Workspace Business Starter",
      accountIdentifier: "admin@company.vn",
      credentialVaultRef: "Bitwarden / Shared-IT / GoogleWorkspace-Admin",
    });
    assert.equal(safeUpsert.ok, true);
    if (safeUpsert.ok) {
      assert.equal(safeUpsert.body.total_quantity, 25);
      assert.equal(safeUpsert.body.account_identifier, "admin@company.vn");
    }

    const secretApiFailure = classifyAssetApiFailure(400, {
      ok: false,
      error: { code: "ASSET_SECRET_FORBIDDEN" },
    });
    assert.equal(secretApiFailure.kind, "secret_forbidden");
    assert.equal(secretApiFailure.message, SECRET_FORBIDDEN_WARNING_MESSAGE);
  });

  it("computes BULK partial assignment math accurately and validates intake, assign & return payloads", () => {
    // 10 headphones in warehouse, 7 available (3 already out), assign 3 -> 4 left, stays IN_STOCK
    const partial = computeBulkAssignmentAvailability({
      trackingMode: "BULK",
      totalQuantity: 10,
      availableQuantity: 7,
      requestedQuantity: 3,
    });
    assert.equal(partial.valid, true);
    assert.equal(partial.inUseBefore, 3);
    assert.equal(partial.remainingAfterAssign, 4);
    assert.equal(partial.nextStatus, "IN_STOCK");

    // Assign all remaining 7 -> 0 left, flips to IN_USE
    const full = computeBulkAssignmentAvailability({
      trackingMode: "BULK",
      totalQuantity: 10,
      availableQuantity: 7,
      requestedQuantity: 7,
    });
    assert.equal(full.valid, true);
    assert.equal(full.remainingAfterAssign, 0);
    assert.equal(full.nextStatus, "IN_USE");

    // Exceed available -> rejected
    const overflow = computeBulkAssignmentAvailability({
      trackingMode: "BULK",
      totalQuantity: 10,
      availableQuantity: 7,
      requestedQuantity: 8,
    });
    assert.equal(overflow.valid, false);
    assert.match(overflow.errorMessage ?? "", /vượt quá tồn kho khả dụng/);

    // SERIALIZED only allows quantity 1
    const serializedBad = computeBulkAssignmentAvailability({
      trackingMode: "SERIALIZED",
      totalQuantity: 1,
      availableQuantity: 1,
      requestedQuantity: 2,
    });
    assert.equal(serializedBad.valid, false);

    const assignOk = buildAssignAssetPayload({
      holderPersonId: PERSON_ID,
      assignedQuantity: "2",
      seatOrSubIdentifier: "",
      handoverNote: "Cấp 2 áo đồng phục mùa đông",
      asset: { tracking_mode: "BULK", total_quantity: 20, available_quantity: 12 },
    });
    assert.equal(assignOk.ok, true);
    if (assignOk.ok) {
      assert.equal(assignOk.body.assigned_quantity, 2);
    }

    const intake1Step = buildIntakeFromApprovalPayload({
      requestId: "55555555-5555-4555-8555-555555555555",
      lineIndex: 0,
      itemKind: "PHYSICAL_ASSET",
      costCategoryCode: "TELECOM_SIM",
      warehouseId: WAREHOUSE_BN_ID,
      trackingMode: "SERIALIZED",
      quantity: "1",
      serialOrImei: "8984048000",
      simPhoneNumber: "0988777666",
      simCarrier: "Viettel",
      simKind: "PHYSICAL_SIM",
      accountIdentifier: "",
      credentialVaultRef: "",
      expiresOn: "",
      warrantyExpiresOn: "2027-12-01",
      handoverImmediately: true,
      assignToPersonId: PERSON_ID,
      assignedQuantity: "1",
      handoverNote: "Giao ngay khi nhận SIM",
    });
    assert.equal(intake1Step.ok, true);
    if (intake1Step.ok) {
      assert.equal(intake1Step.body.assign_to_person_id, PERSON_ID);
      assert.equal(intake1Step.body.sim_phone_number, "0988777666");
    }

    const retPayload = buildReturnAssetPayload({
      holdingId: HOLDING_ID,
      expectedVersion: 2,
      returnCondition: "GOOD",
      returnedToWarehouseId: WAREHOUSE_BN_ID,
      returnNote: "Hoàn trả đủ",
    });
    assert.equal(retPayload.ok, true);
  });

  it("generates ISO/IEC 18004 QR matrices & white-label SVG sticker models with zero brand leaks", () => {
    const matrix = encodeQrCodeMatrix("https://portal.acmestaff.example/assets/TS-2026-0001");
    assert.equal(matrix.size, 21 + (matrix.version - 1) * 4);
    // Verify 3 corner 7x7 finder outer ring corners & center 3x3 dark modules
    for (const [top, left] of [
      [0, 0],
      [0, matrix.size - 7],
      [matrix.size - 7, 0],
    ]) {
      assert.equal(matrix.modules[top][left], true);
      assert.equal(matrix.modules[top + 6][left + 6], true);
      assert.equal(matrix.modules[top + 3][left + 3], true);
      assert.equal(matrix.modules[top + 1][left + 1], false);
    }

    const sticker = buildAssetQrStickerModel(makeSampleSimAsset(), {
      origin: "https://portal.acmestaff.example",
      branding: ACME_BRAND,
    });
    assert.equal(sticker.brandLabel, "ACME · AcmeStaff");
    assert.equal(sticker.scanUrl, "https://portal.acmestaff.example/assets/TS-2026-0001");
    assert.equal(sticker.identifierLine, "SIM: 0988777666");
    assert.match(sticker.qrSvgPath, /^M\d+ \d+h1v1h-1z/);
    assert.equal(BRAND_LEAK_RE.test(JSON.stringify(sticker)), false);
  });

  it("enforces Phase 5 Offboarding Red Guard validation & renders red unreturned holdings block", () => {
    // Active holdings without override -> blocked
    const blocked1 = validateOffboardingAssetGuard({
      isDeactivating: true,
      activeHoldingsCount: 2,
      overrideConfirmed: false,
      overrideReason: "",
    });
    assert.equal(blocked1.allowed, false);

    // Override checked but reason < 5 chars -> blocked
    const blocked2 = validateOffboardingAssetGuard({
      isDeactivating: true,
      activeHoldingsCount: 2,
      overrideConfirmed: true,
      overrideReason: "abcd",
    });
    assert.equal(blocked2.allowed, false);
    assert.match(blocked2.errorMessage ?? "", /tối thiểu 5 ký tự/);

    // Override checked + valid >= 5 chars reason -> allowed with trimmed reason
    const allowedOverride = validateOffboardingAssetGuard({
      isDeactivating: true,
      activeHoldingsCount: 2,
      overrideConfirmed: true,
      overrideReason: "  Hẹn thu hồi laptop vào thứ Hai tuần sau  ",
    });
    assert.equal(allowedOverride.allowed, true);
    assert.equal(
      allowedOverride.overrideReasonToSend,
      "Hẹn thu hồi laptop vào thứ Hai tuần sau",
    );

    // 409 PERSON_HAS_UNRETURNED_ASSETS extractor
    const conflict = extractUnreturnedAssetsConflict(409, {
      ok: false,
      code: "PERSON_HAS_UNRETURNED_ASSETS",
      unreturned_count: 3,
    });
    assert.equal(conflict.matched, true);
    assert.equal(conflict.unreturnedCount, 3);

    const guardHtml = renderToStaticMarkup(
      createElement(PersonOffboardingAssetGuard, {
        holdings: [makeSampleHolding()],
        overrideConfirmed: true,
        overrideReason: "Thu hồi sau buổi bàn giao",
        onOverrideConfirmedChange: () => {},
        onOverrideReasonChange: () => {},
      }),
    );
    assert.match(guardHtml, /data-testid="person-offboarding-asset-red-guard"/);
    assert.match(guardHtml, /TS-2026-0001/);
    assert.match(guardHtml, /0988777666/);
    assert.match(guardHtml, /KHO-BACNINH|Kho mặc định Chi nhánh Bắc Ninh/);
    assert.match(guardHtml, /data-testid="offboarding-asset-override-checkbox"/);
    assert.match(guardHtml, /data-testid="offboarding-asset-override-reason"/);
    assert.equal(BRAND_LEAK_RE.test(guardHtml), false);
  });

  it("renders all Asset workspaces & cross-module components cleanly under custom tenant white-label branding", () => {
    const simAsset = makeSampleSimAsset();
    const bulkAsset = makeSampleSimAsset({
      asset_id: ASSET_BULK_ID,
      asset_code: "TS-2026-0002",
      tracking_mode: "BULK",
      cost_category_code: "UNIFORM_PPE",
      display_name: "Lô áo đồng phục mùa đông",
      status: "IN_STOCK",
      total_quantity: 20,
      available_quantity: 14,
      sim_phone_number: null,
      sim_carrier: null,
    });
    const listData = normalizeAssetListResponse({
      ok: true,
      data: {
        viewer: {
          tier: "EXECUTIVE",
          is_admin_or_bod: true,
          can_view_company_assets: true,
          can_manage_assets: true,
          can_assign_assets: true,
          can_intake_assets: true,
          can_create_manual_asset: true,
          can_verify_stocktake: true,
        },
        items: [simAsset, bulkAsset],
        total: 2,
        kpis: {
          total_assets: 2,
          in_stock_count: 1,
          in_use_count: 1,
          intangible_count: 0,
          pending_intakes_count: 1,
        },
        branches: [
          {
            branch_id: BRANCH_BN_ID,
            branch_code: "BACNINH",
            display_name: "Chi nhánh Bắc Ninh",
          },
        ],
        warehouses: [
          {
            warehouse_id: WAREHOUSE_BN_ID,
            branch_id: BRANCH_BN_ID,
            warehouse_code: "KHO-BACNINH",
            display_name: "Kho mặc định Chi nhánh Bắc Ninh",
            warehouse_kind: "PHYSICAL",
            active: true,
          },
        ],
      },
    });

    // 1. /assets Workspace (Physical tab)
    const listHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetListWorkspace, {
          initialTestState: {
            activeTab: "physical",
            listData,
            todayIsoForTest: "2026-12-17",
          },
        }),
      ),
    );
    assert.match(listHtml, /AcmeStaff/);
    assert.match(listHtml, /CCDC &amp; Tài sản của tôi/);
    assert.match(listHtml, /Tài sản vật lý &amp; SIM/);
    assert.match(listHtml, /Tài sản số &amp; Bản quyền/);
    assert.match(listHtml, /Chờ nhập kho từ Đề xuất/);
    assert.match(listHtml, /0988777666/);
    assert.match(listHtml, /Kho trống: 14\/20/);
    assert.match(listHtml, /data-testid="assets-create-btn"/);
    assert.match(listHtml, /Nhập tồn đầu kỳ \/ có sẵn/);
    assert.equal(listHtml.includes("+ +"), false);
    assert.equal(listHtml.includes("Mở Kho &amp; Tài sản"), false);
    assert.equal(BRAND_LEAK_RE.test(listHtml), false);

    // Fail-closed regular staff view: no create button, no company tabs, shows proposal CTA instead
    const plainStaffListHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetListWorkspace, {
          initialViewerAccess: normalizeAssetViewerPermissions(
            {
              tier: "STAFF_DIRECTORY",
              can_view_company_assets: false,
              can_manage_assets: false,
              can_create_manual_asset: false,
            },
            false,
          ),
          initialTestState: {
            todayIsoForTest: "2026-12-17",
          },
        }),
      ),
    );
    assert.equal(plainStaffListHtml.includes('data-testid="assets-create-btn"'), false);
    assert.equal(plainStaffListHtml.includes('data-testid="assets-tab-bar"'), false);
    assert.equal(plainStaffListHtml.includes("Mở Kho &amp; Tài sản"), false);
    assert.match(plainStaffListHtml, /data-testid="assets-create-proposal-link"/);
    assert.match(plainStaffListHtml, /Gửi đề xuất mua sắm \/ cấp phát/);

    // Branch manager view: sees company tabs, does NOT see manual create button
    const branchMgrListData = {
      ...listData,
      viewer: {
        ...listData.viewer,
        is_admin_or_bod: false,
        can_create_manual_asset: false,
      },
    };
    const branchMgrListHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetListWorkspace, {
          initialTestState: {
            activeTab: "physical",
            listData: branchMgrListData,
            todayIsoForTest: "2026-12-17",
          },
        }),
      ),
    );
    assert.match(branchMgrListHtml, /data-testid="assets-tab-bar"/);
    assert.equal(branchMgrListHtml.includes('data-testid="assets-create-btn"'), false);

    // Branch option label avoids double "(HO)" suffix
    assert.equal(formatBranchOptionLabel("Trụ sở chính (HO)", "HO"), "Trụ sở chính (HO)");
    assert.equal(
      formatBranchOptionLabel("CHI NHÁNH BẮC NINH", "BACNINH"),
      "CHI NHÁNH BẮC NINH (BACNINH)",
    );

    // 2. /assets/[assetId] Detail Workspace + Phase 5 QR Stocktake + QR Sticker Dialog
    const detailData = normalizeAssetDetailResponse({
      ok: true,
      data: {
        viewer: {
          tier: "EXECUTIVE",
          is_admin_or_bod: true,
          can_view_company_assets: true,
          can_manage_assets: true,
          can_assign_assets: true,
          can_intake_assets: true,
          can_create_manual_asset: true,
          can_verify_stocktake: true,
        },
        asset: bulkAsset,
        active_holdings: [makeSampleHolding({ asset_id: ASSET_BULK_ID })],
        historical_holdings: [],
        attachments: [],
        events: [
          {
            event_id: "ev-1",
            event_kind: "STOCKTAKE_VERIFIED",
            summary: "Xác nhận kiểm kê đủ 14/20 áo trong kho",
            actor_display_name: "Trần Thủ Kho",
            occurred_at: "2026-12-17T08:30:00.000Z",
          },
        ],
      },
    });
    const detailHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetDetailWorkspace, {
          assetRef: "TS-2026-0002",
          initialTestState: {
            detail: detailData,
            qrDialogOpen: true,
            assignDialogOpen: true,
            todayIsoForTest: "2026-12-17",
          },
        }),
      ),
    );
    assert.match(detailHtml, /AcmeStaff/);
    assert.match(detailHtml, /Xác nhận kiểm kê còn đủ/);
    assert.match(detailHtml, /Trần Thủ Kho/);
    assert.match(detailHtml, /data-testid="asset-qr-svg"/);
    assert.match(detailHtml, /data-testid="asset-assign-dialog"/);
    assert.match(detailHtml, /Sau khi giao còn trống: 13/);
    assert.equal(BRAND_LEAK_RE.test(detailHtml), false);

    // 3. PersonAssetHoldingsCard (Self mode with 1-click "Xác nhận đã nhận bàn giao" & plain-text historical rows)
    const selfHoldingsHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(PersonAssetHoldingsCard, {
          mode: "self",
          initialTestState: {
            data: {
              person_id: PERSON_ID,
              active_holdings: [makeSampleHolding()],
              historical_holdings: [
                makeSampleHolding({
                  holding_id: "99999999-9999-4999-8999-999999999991",
                  asset_id: "99999999-9999-4999-8999-999999999992",
                  asset_code: "TS-2026-0099",
                  display_name: "Máy tính cũ đã trả kho",
                  returned_at: "2026-12-10T02:00:00.000Z",
                  return_condition: "GOOD",
                }),
              ],
              summary: {
                active_count: 1,
                unacknowledged_count: 1,
                total_estimated_value_vnd: 250000,
              },
            },
          },
        }),
      ),
    );
    assert.match(selfHoldingsHtml, /Xác nhận đã nhận bàn giao/);
    assert.match(selfHoldingsHtml, /1 chờ ký nhận/);
    assert.match(selfHoldingsHtml, /Máy tính cũ đã trả kho/);
    assert.doesNotMatch(
      selfHoldingsHtml,
      /href="\/assets\/99999999-9999-4999-8999-999999999992"/,
    );
    assert.equal(BRAND_LEAK_RE.test(selfHoldingsHtml), false);

    // 4. BranchAssetsTabPanel & ApprovalAssetIntakeDialog
    const branchTabHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(BranchAssetsTabPanel, {
          branchId: BRANCH_BN_ID,
          branchName: "Chi nhánh Bắc Ninh",
          warehouses: [
            {
              warehouse_id: WAREHOUSE_BN_ID,
              warehouse_code: "KHO-BACNINH",
              display_name: "Kho mặc định Chi nhánh Bắc Ninh",
              warehouse_kind: "PHYSICAL",
              active: true,
            },
          ],
          canManage: true,
          initialTestState: {
            activeSubTab: "physical",
            listData,
          },
        }),
      ),
    );
    assert.match(branchTabHtml, /data-testid="branch-assets-tab-panel"/);
    assert.match(branchTabHtml, /TS-2026-0001/);
    assert.equal(BRAND_LEAK_RE.test(branchTabHtml), false);

    const intakeDialogHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(ApprovalAssetIntakeDialog, {
          open: true,
          onClose: () => {},
          onCompleted: () => {},
          item: {
            request_id: "55555555-5555-4555-8555-555555555555",
            request_code: "DX-2026-0099",
            line_index: 0,
            item_name: "Laptop ThinkPad E14",
            item_kind: "PHYSICAL_ASSET",
            cost_category_code: "IT_HARDWARE",
            quantity: 1,
            unit_price_vnd: 18500000,
            branch_id: BRANCH_BN_ID,
            branch_name: "Chi nhánh Bắc Ninh",
            warehouse_id: WAREHOUSE_BN_ID,
            intended_recipient_person_id: PERSON_ID,
            intended_recipient_name: "Nguyễn Minh Tuấn",
          },
          warehouses: [
            {
              warehouse_id: WAREHOUSE_BN_ID,
              branch_id: BRANCH_BN_ID,
              warehouse_code: "KHO-BACNINH",
              display_name: "Kho mặc định Chi nhánh Bắc Ninh",
              warehouse_kind: "PHYSICAL",
              active: true,
            },
          ],
        }),
      ),
    );
    assert.match(intakeDialogHtml, /data-testid="approval-asset-intake-dialog"/);
    assert.match(intakeDialogHtml, /Nhập kho &amp; Bàn giao cá nhân/);
    assert.match(intakeDialogHtml, /Nguyễn Minh Tuấn/);
    assert.equal(BRAND_LEAK_RE.test(intakeDialogHtml), false);

    // 5. Assigned Holdings Tab & Quick Stocktake Tab render cleanly with direct Return & Camera QR buttons
    const assignedTabHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetListWorkspace, {
          initialViewerAccess: listData.viewer,
          initialTestState: {
            activeTab: "assigned",
            listData,
            assignedHoldingsData: normalizeActiveHoldingsResponse({
              ok: true,
              data: {
                viewer: listData.viewer,
                summary: {
                  active_holdings_count: 1,
                  unacknowledged_count: 1,
                  acknowledged_count: 0,
                  distinct_holders_count: 1,
                  total_estimated_value_vnd: 250000,
                },
                items: [
                  {
                    ...makeSampleHolding(),
                    holder_job_title: "Chuyên viên tuyển dụng",
                    status: "IN_USE",
                    estimated_value_vnd: 250000,
                    total_quantity: 1,
                    available_quantity: 0,
                  },
                ],
                total: 1,
                limit: 50,
                offset: 0,
              },
            }),
          },
        }),
      ),
    );
    assert.match(assignedTabHtml, /data-testid="assets-panel-assigned"/);
    assert.match(assignedTabHtml, /data-testid="assigned-return-btn-/);
    assert.match(assignedTabHtml, /Nguyễn Minh Tuấn/);

    const stocktakeTabHtml = renderToStaticMarkup(
      createElement(
        OrgBrandingProvider,
        { value: ACME_BRAND },
        createElement(AssetListWorkspace, {
          initialViewerAccess: listData.viewer,
          initialTestState: {
            activeTab: "stocktake",
            listData,
            stocktakeData: listData,
          },
        }),
      ),
    );
    assert.match(stocktakeTabHtml, /data-testid="assets-panel-stocktake"/);
    assert.match(stocktakeTabHtml, /data-testid="stocktake-open-camera-btn"/);
    assert.match(stocktakeTabHtml, /data-testid="stocktake-verify-btn-TS-2026-0001"/);
  });
});
