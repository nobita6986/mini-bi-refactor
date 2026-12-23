"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Paperclip, Plus, Send, Trash2 } from "lucide-react";

import type {
  ApprovalRequestRecord,
  ApprovalSettlementMode,
  ApprovalTemplate,
} from "@/lib/approvals/contract";
import { Button } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  APPROVAL_COST_CATEGORY_CODES,
  APPROVAL_COST_CATEGORY_LABELS,
  ASSET_DISPOSAL_KINDS,
  ASSET_DISPOSAL_KIND_LABELS,
  PROCUREMENT_ITEM_KINDS,
  PROCUREMENT_ITEM_KIND_LABELS,
  PROCUREMENT_SCOPE_KINDS,
  PROCUREMENT_SCOPE_META,
  PROCUREMENT_STANDARD_ITEM_PRESETS,
  computeProcurementItemsTotal,
  defaultItemKindForCostCategory,
  formatApprovalAmountVnd,
  resolveProcurementScopeSummary,
  resolveTemplateBranchScopeRule,
  type ApprovalBranchCatalogItem,
  type ApprovalBranchPersonOption,
  type ApprovalBranchWarehouseOption,
  type ApprovalCostCategoryCode,
  type ApprovalProjectOption,
  type ApprovalTemplateBranchFlags,
  type AssetDisposalKind,
  type ProcurementItemKind,
  type ProcurementLineItem,
  type ProcurementScopeKind,
} from "./approval-hub-ui-model";
import styles from "./approval-hub.module.css";

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

function defaultLineItem(
  defaultWarehouseId = "",
  opts?: {
    itemKind?: ProcurementItemKind;
    costCategoryCode?: ApprovalCostCategoryCode;
    intendedRecipientPersonId?: string | null;
  },
): ProcurementLineItem {
  const itemKind = opts?.itemKind ?? "PHYSICAL_ASSET";
  const isAsset = itemKind === "PHYSICAL_ASSET" || itemKind === "INTANGIBLE_ASSET";
  return {
    title: "",
    qty: 1,
    unit_price_vnd: 0,
    item_kind: itemKind,
    cost_category_code: opts?.costCategoryCode ?? "IT_HARDWARE",
    warehouse_id: isAsset ? defaultWarehouseId || null : null,
    intended_recipient_person_id: isAsset
      ? opts?.intendedRecipientPersonId || null
      : null,
  };
}

function initialItemsFromRequest(req: ApprovalRequestRecord | null): ProcurementLineItem[] {
  const raw = req?.form_data?.items;
  if (Array.isArray(raw) && raw.length > 0) {
    const mapped = raw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => {
        const rawTitle =
          typeof r.name === "string" && r.name.trim()
            ? r.name
            : typeof r.title === "string"
              ? r.title
              : "";
        const rawQty =
          typeof r.quantity === "number" && Number.isFinite(r.quantity)
            ? r.quantity
            : typeof r.qty === "number" && Number.isFinite(r.qty)
              ? r.qty
              : 1;
        const rawKind = String(r.item_kind ?? "PHYSICAL_ASSET").toUpperCase();
        const itemKind: ProcurementItemKind = (
          PROCUREMENT_ITEM_KINDS as readonly string[]
        ).includes(rawKind)
          ? (rawKind as ProcurementItemKind)
          : "CONSUMABLE_OR_SERVICE";
        const rawCat = String(r.cost_category_code ?? "OTHER").toUpperCase();
        const cat: ApprovalCostCategoryCode = (
          APPROVAL_COST_CATEGORY_CODES as readonly string[]
        ).includes(rawCat)
          ? (rawCat as ApprovalCostCategoryCode)
          : "OTHER";
        return {
          title: rawTitle,
          qty: rawQty,
          unit_price_vnd:
            typeof r.unit_price_vnd === "number" && Number.isFinite(r.unit_price_vnd)
              ? r.unit_price_vnd
              : 0,
          item_kind: itemKind,
          cost_category_code: cat,
          warehouse_id:
            typeof r.warehouse_id === "string" && r.warehouse_id.trim()
              ? r.warehouse_id.trim()
              : null,
          intended_recipient_person_id:
            typeof r.intended_recipient_person_id === "string" &&
            r.intended_recipient_person_id.trim()
              ? r.intended_recipient_person_id.trim()
              : null,
        };
      });
    if (mapped.length > 0) return mapped;
  }
  return [defaultLineItem()];
}

export function ApprovalCreateDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly ApprovalTemplate[];
  editingRequest?: ApprovalRequestRecord | null;
  initialBranchId?: string | null;
  initialTemplateCode?: string | null;
  initialBranchesForTest?: readonly ApprovalBranchCatalogItem[];
  initialPersonsForTest?: readonly ApprovalBranchPersonOption[];
  initialProjectsForTest?: readonly ApprovalProjectOption[];
  onCompleted: (createdOrSubmittedId: string) => void;
}) {
  if (!props.open) return null;
  return (
    <ApprovalCreateDialogInner
      key={`${props.editingRequest?.request_id ?? "new"}:${props.initialBranchId ?? ""}:${props.initialTemplateCode ?? ""}`}
      {...props}
    />
  );
}

function ApprovalCreateDialogInner({
  open,
  onOpenChange,
  templates,
  editingRequest = null,
  initialBranchId = null,
  initialTemplateCode = null,
  initialBranchesForTest,
  initialPersonsForTest,
  initialProjectsForTest,
  onCompleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly ApprovalTemplate[];
  editingRequest?: ApprovalRequestRecord | null;
  initialBranchId?: string | null;
  initialTemplateCode?: string | null;
  initialBranchesForTest?: readonly ApprovalBranchCatalogItem[];
  initialPersonsForTest?: readonly ApprovalBranchPersonOption[];
  initialProjectsForTest?: readonly ApprovalProjectOption[];
  onCompleted: (createdOrSubmittedId: string) => void;
}) {
  const notify = useNotify();
  const isEditing = editingRequest !== null;

  const creatableTemplates = useMemo(() => {
    const filtered = templates.filter(
      (t) =>
        t.is_active &&
        t.template_code !== "WORKER_DISPUTE" &&
        t.template_code !== "WORKDAY_RECONCILIATION",
    );
    return filtered.length > 0 ? filtered : templates;
  }, [templates]);

  const [templateCode, setTemplateCode] = useState<string>(
    editingRequest?.template_code ??
      initialTemplateCode ??
      creatableTemplates[0]?.template_code ??
      "PROCUREMENT_EXPENSE",
  );
  const [title, setTitle] = useState<string>(editingRequest?.title ?? "");
  const [summary, setSummary] = useState<string>(editingRequest?.summary ?? "");
  const [projectId, setProjectId] = useState<string>(editingRequest?.project_id ?? "");
  const initialScopeSummary = useMemo(
    () => (editingRequest ? resolveProcurementScopeSummary(editingRequest) : null),
    [editingRequest],
  );
  const [procurementScope, setProcurementScope] = useState<ProcurementScopeKind>(
    initialScopeSummary?.scope ?? "BRANCH_HO",
  );
  const [beneficiaryPersonId, setBeneficiaryPersonId] = useState<string>(
    initialScopeSummary?.beneficiaryPersonId ?? "",
  );

  const editingBranchId =
    ((editingRequest as (ApprovalRequestRecord & { branch_id?: string | null }) | null)
      ?.branch_id ??
      (typeof editingRequest?.form_data?.branch_id === "string"
        ? editingRequest.form_data.branch_id
        : null) ??
      initialBranchId) ||
    "";

  const [branchId, setBranchId] = useState<string>(editingBranchId);
  const [branches, setBranches] = useState<ApprovalBranchCatalogItem[]>(() =>
    initialBranchesForTest ? [...initialBranchesForTest] : [],
  );
  const [personOptions, setPersonOptions] = useState<ApprovalBranchPersonOption[]>(() =>
    initialPersonsForTest ? [...initialPersonsForTest] : [],
  );
  const [projectOptions, setProjectOptions] = useState<ApprovalProjectOption[]>(() =>
    initialProjectsForTest ? [...initialProjectsForTest] : [],
  );
  const [warehousesByBranch, setWarehousesByBranch] = useState<
    Record<string, ApprovalBranchWarehouseOption[]>
  >(() => {
    const map: Record<string, ApprovalBranchWarehouseOption[]> = {};
    for (const b of initialBranchesForTest ?? []) {
      if (Array.isArray(b.warehouses)) {
        map[b.branch_id] = b.warehouses;
      }
    }
    return map;
  });

  const [settlementMode, setSettlementMode] = useState<ApprovalSettlementMode>(
    editingRequest?.settlement_mode === "NONE" ? "NONE" : "RECEIPT_SETTLEMENT",
  );
  const [lineItems, setLineItems] = useState<ProcurementLineItem[]>(() =>
    initialItemsFromRequest(editingRequest),
  );
  const [manualAmount, setManualAmount] = useState<string>(
    editingRequest?.amount_vnd && Number(editingRequest.amount_vnd) > 0
      ? String(Math.round(Number(editingRequest.amount_vnd)))
      : "",
  );
  const [advanceReason, setAdvanceReason] = useState<string>(
    typeof editingRequest?.form_data?.reason === "string"
      ? editingRequest.form_data.reason
      : "",
  );

  // Phase 5 ASSET_TRANSFER & ASSET_DISPOSAL specialized form fields
  const [transferToBranchId, setTransferToBranchId] = useState<string>(
    typeof editingRequest?.form_data?.to_branch_id === "string"
      ? editingRequest.form_data.to_branch_id
      : "",
  );
  const [transferToWarehouseId, setTransferToWarehouseId] = useState<string>(
    typeof editingRequest?.form_data?.to_warehouse_id === "string"
      ? editingRequest.form_data.to_warehouse_id
      : "",
  );
  const [assetCodeOrId, setAssetCodeOrId] = useState<string>(
    typeof editingRequest?.form_data?.asset_code === "string"
      ? editingRequest.form_data.asset_code
      : typeof editingRequest?.form_data?.asset_id === "string"
        ? editingRequest.form_data.asset_id
        : "",
  );
  const [disposalKind, setDisposalKind] = useState<AssetDisposalKind>(() => {
    const raw = String(editingRequest?.form_data?.disposal_kind ?? "LIQUIDATE");
    return (ASSET_DISPOSAL_KINDS as readonly string[]).includes(raw)
      ? (raw as AssetDisposalKind)
      : "LIQUIDATE";
  });

  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemKeyRef = useRef<string | null>(null);

  const selectedTemplate = creatableTemplates.find(
    (t) => t.template_code === templateCode,
  ) as (ApprovalTemplate & Partial<ApprovalTemplateBranchFlags>) | undefined;

  const branchRule = useMemo(
    () => resolveTemplateBranchScopeRule(templateCode, selectedTemplate ?? null),
    [selectedTemplate, templateCode],
  );

  // Fetch /api/branches catalog + employee_options when opened
  useEffect(() => {
    if (initialBranchesForTest !== undefined) return;
    let cancelled = false;
    void fetch("/api/branches", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: unknown) => {
        if (cancelled || !payload || typeof payload !== "object") return;
        const rec = payload as Record<string, unknown>;
        const data =
          rec.ok === true && rec.data && typeof rec.data === "object"
            ? (rec.data as Record<string, unknown>)
            : rec;
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const loadedBranches: ApprovalBranchCatalogItem[] = rawItems
          .filter(
            (b): b is Record<string, unknown> => Boolean(b && typeof b === "object"),
          )
          .map((b) => ({
            branch_id: String(b.branch_id ?? ""),
            branch_code: String(b.branch_code ?? ""),
            display_name: String(b.display_name ?? ""),
            branch_kind: b.branch_kind === "HO" ? ("HO" as const) : ("BRANCH" as const),
            active: b.active !== false,
          }))
          .filter((b) => b.branch_id.length > 0);
        setBranches(loadedBranches);

        const rawEmployees =
          Array.isArray(data.employee_options) && data.employee_options.length > 0
            ? data.employee_options
            : Array.isArray(data.directory_people)
              ? data.directory_people
              : [];
        const loadedPersons: ApprovalBranchPersonOption[] = rawEmployees
          .filter(
            (p): p is Record<string, unknown> => Boolean(p && typeof p === "object"),
          )
          .map((p) => {
            const personId =
              (typeof p.person_id === "string" && p.person_id.trim()) ||
              (typeof p.app_user_id === "string" && p.app_user_id.trim()) ||
              "";
            return {
              person_id: personId,
              app_user_id:
                typeof p.app_user_id === "string" ? p.app_user_id : null,
              display_name: String(p.display_name ?? ""),
              personnel_code:
                typeof p.personnel_code === "string" ? p.personnel_code : null,
              phone: typeof p.phone === "string" ? p.phone : null,
            };
          })
          .filter((p) => p.person_id.length > 0);
        setPersonOptions(loadedPersons);

        const rawProjects = Array.isArray(data.project_options)
          ? data.project_options
          : [];
        const loadedProjects: ApprovalProjectOption[] = rawProjects
          .filter(
            (pr): pr is Record<string, unknown> => Boolean(pr && typeof pr === "object"),
          )
          .map((pr) => ({
            project_id: String(pr.project_id ?? "").trim(),
            display_name: String(pr.display_name ?? pr.project_id ?? "").trim(),
            branch_id:
              typeof pr.branch_id === "string" && pr.branch_id.trim()
                ? pr.branch_id.trim()
                : null,
            lifecycle_status:
              typeof pr.lifecycle_status === "string" ? pr.lifecycle_status : null,
          }))
          .filter((pr) => pr.project_id.length > 0);
        setProjectOptions(loadedProjects);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [initialBranchesForTest]);

  // Auto-suggest HO branch when branch is required and user hasn't picked one yet
  const effectiveBranchId = useMemo(() => {
    if (branchId) return branchId;
    if (branchRule.requiresBranch && branches.length > 0) {
      const ho = branches.find((b) => b.branch_kind === "HO");
      return ho?.branch_id ?? branches[0]!.branch_id;
    }
    return "";
  }, [branchId, branchRule.requiresBranch, branches]);

  // Load warehouses for selected branch & transfer target branch
  useEffect(() => {
    if (initialBranchesForTest !== undefined) return;
    const targets = [effectiveBranchId, transferToBranchId].filter(
      (id) => id && !warehousesByBranch[id],
    );
    if (targets.length === 0) return;
    let cancelled = false;
    for (const targetId of targets) {
      void fetch(`/api/branches/${encodeURIComponent(targetId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((payload: unknown) => {
          if (cancelled || !payload || typeof payload !== "object") return;
          const rec = payload as Record<string, unknown>;
          const data =
            rec.ok === true && rec.data && typeof rec.data === "object"
              ? (rec.data as Record<string, unknown>)
              : rec;
          const rawWh = Array.isArray(data.warehouses) ? data.warehouses : [];
          const whList: ApprovalBranchWarehouseOption[] = rawWh
            .filter(
              (w): w is Record<string, unknown> => Boolean(w && typeof w === "object"),
            )
            .map((w) => ({
              warehouse_id: String(w.warehouse_id ?? ""),
              warehouse_code: String(w.warehouse_code ?? ""),
              display_name: String(w.display_name ?? ""),
              warehouse_kind: String(w.warehouse_kind ?? "PHYSICAL"),
              is_default: Boolean(w.is_default),
              active: w.active !== false,
            }))
            .filter((w) => w.warehouse_id.length > 0 && w.active !== false);
          setWarehousesByBranch((prev) => ({ ...prev, [targetId]: whList }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [
    effectiveBranchId,
    initialBranchesForTest,
    transferToBranchId,
    warehousesByBranch,
  ]);

  const branchComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      branches.map((b) => ({
        id: b.branch_id,
        label:
          b.branch_kind === "HO"
            ? `${b.display_name} (${b.branch_code} · Trụ sở chính)`
            : `${b.display_name} (${b.branch_code})`,
        keywords: `${b.branch_code} ${b.branch_kind}`,
      })),
    [branches],
  );

  const personComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      personOptions.map((p) => ({
        id: p.person_id,
        label: p.personnel_code
          ? `${p.display_name} · ${p.personnel_code}`
          : p.display_name,
        keywords: [p.personnel_code, p.phone].filter(Boolean).join(" "),
      })),
    [personOptions],
  );

  const projectComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      projectOptions.map((pr) => ({
        id: pr.project_id,
        label: pr.display_name || pr.project_id,
        keywords: pr.project_id,
      })),
    [projectOptions],
  );

  const presetComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      PROCUREMENT_STANDARD_ITEM_PRESETS.map((preset) => ({
        id: preset.id,
        label: `${preset.label} · ${APPROVAL_COST_CATEGORY_LABELS[preset.cost_category_code]}`,
        keywords: [
          preset.defaultTitle,
          preset.keywords,
          APPROVAL_COST_CATEGORY_LABELS[preset.cost_category_code],
        ]
          .filter(Boolean)
          .join(" "),
      })),
    [],
  );

  const activeBranchWarehouses = useMemo(
    () => (effectiveBranchId ? (warehousesByBranch[effectiveBranchId] ?? []) : []),
    [effectiveBranchId, warehousesByBranch],
  );
  const transferTargetWarehouses = useMemo(
    () => (transferToBranchId ? (warehousesByBranch[transferToBranchId] ?? []) : []),
    [transferToBranchId, warehousesByBranch],
  );

  const isProcurement = templateCode === "PROCUREMENT_EXPENSE";
  const isAssetTransfer = templateCode === "ASSET_TRANSFER";
  const isAssetDisposal = templateCode === "ASSET_DISPOSAL";
  const isNonSpendingAssetFlow = isAssetTransfer || isAssetDisposal;

  const procurementTotal = useMemo(
    () => computeProcurementItemsTotal(lineItems),
    [lineItems],
  );
  const effectiveAmount = isProcurement
    ? procurementTotal
    : isNonSpendingAssetFlow
      ? 0
      : Number.isFinite(Number(manualAmount)) && Number(manualAmount) >= 0
        ? Math.round(Number(manualAmount))
        : 0;

  const handleSaveOrSubmit = async (submitNow: boolean) => {
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg("Vui lòng nhập tiêu đề đề xuất.");
      return;
    }
    if (branchRule.requiresBranch && !effectiveBranchId) {
      setErrorMsg("Loại đề xuất này bắt buộc chọn Chi nhánh hoặc Trụ sở chính (HO).");
      return;
    }
    if (isProcurement && procurementScope === "PROJECT" && !projectId.trim()) {
      setErrorMsg("Vui lòng chọn Dự án cần mua sắm.");
      return;
    }
    if (isProcurement && procurementScope === "PERSONAL" && !beneficiaryPersonId.trim()) {
      setErrorMsg("Vui lòng chọn nhân viên được cấp / thụ hưởng.");
      return;
    }
    if (isProcurement && lineItems.every((r) => !r.title.trim())) {
      setErrorMsg("Vui lòng nhập ít nhất 1 hạng mục mua sắm/chi tiêu.");
      return;
    }
    if (isAssetTransfer) {
      if (!transferToBranchId) {
        setErrorMsg("Vui lòng chọn Chi nhánh / HO nhận điều chuyển.");
        return;
      }
      if (transferToBranchId === effectiveBranchId) {
        setErrorMsg("Chi nhánh nhận điều chuyển phải khác Chi nhánh xuất.");
        return;
      }
      if (!assetCodeOrId.trim()) {
        setErrorMsg("Vui lòng nhập mã tài sản (VD: TS-HO-0001) cần điều chuyển.");
        return;
      }
    }
    if (isAssetDisposal && !assetCodeOrId.trim()) {
      setErrorMsg("Vui lòng nhập mã tài sản cần thanh lý / báo hỏng / báo mất.");
      return;
    }
    if (
      selectedTemplate?.is_spending_flow &&
      !isNonSpendingAssetFlow &&
      effectiveAmount <= 0
    ) {
      setErrorMsg("Vui lòng nhập số tiền đề xuất lớn hơn 0 VNĐ.");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    const idempotencyKey = idemKeyRef.current ?? newUuidKey();
    idemKeyRef.current = idempotencyKey;

    try {
      const defaultWhId =
        activeBranchWarehouses.find((w) => w.is_default)?.warehouse_id ??
        activeBranchWarehouses[0]?.warehouse_id ??
        null;

      const effectiveProjectId = isProcurement
        ? procurementScope === "PROJECT"
          ? projectId.trim() || null
          : null
        : projectId.trim() || null;
      const selectedProjectObj = effectiveProjectId
        ? projectOptions.find((pr) => pr.project_id === effectiveProjectId) ?? null
        : null;
      const effectiveBeneficiaryId =
        isProcurement && procurementScope === "PERSONAL" && beneficiaryPersonId.trim()
          ? beneficiaryPersonId.trim()
          : null;
      const effectiveBeneficiaryName = effectiveBeneficiaryId
        ? (personOptions.find((p) => p.person_id === effectiveBeneficiaryId)
            ?.display_name ?? null)
        : null;

      const formData: Record<string, unknown> = isProcurement
        ? {
            ...(effectiveBranchId ? { branch_id: effectiveBranchId } : {}),
            procurement_scope: procurementScope,
            ...(selectedProjectObj
              ? { project_name: selectedProjectObj.display_name }
              : {}),
            ...(effectiveBeneficiaryId
              ? {
                  beneficiary_person_id: effectiveBeneficiaryId,
                  ...(effectiveBeneficiaryName
                    ? { beneficiary_name: effectiveBeneficiaryName }
                    : {}),
                }
              : {}),
            items: lineItems
              .filter((r) => r.title.trim().length > 0)
              .map((r) => {
                const cleanName = r.title.trim();
                const cleanQty = Number.isFinite(r.qty) && r.qty > 0 ? r.qty : 1;
                const cleanPrice =
                  Number.isFinite(r.unit_price_vnd) && r.unit_price_vnd >= 0
                    ? Math.round(r.unit_price_vnd)
                    : 0;
                const itemKind: ProcurementItemKind =
                  r.item_kind ?? "CONSUMABLE_OR_SERVICE";
                const costCategory: ApprovalCostCategoryCode =
                  r.cost_category_code ?? "OTHER";
                const whId =
                  itemKind !== "CONSUMABLE_OR_SERVICE"
                    ? (r.warehouse_id || defaultWhId || null)
                    : null;
                const recipientId =
                  itemKind !== "CONSUMABLE_OR_SERVICE"
                    ? (r.intended_recipient_person_id || effectiveBeneficiaryId || null)
                    : null;
                const recipientName = recipientId
                  ? (personOptions.find((p) => p.person_id === recipientId)
                      ?.display_name ?? null)
                  : null;
                return {
                  name: cleanName,
                  title: cleanName,
                  quantity: cleanQty,
                  qty: cleanQty,
                  unit_price_vnd: cleanPrice,
                  item_kind: itemKind,
                  cost_category_code: costCategory,
                  ...(whId ? { warehouse_id: whId } : {}),
                  ...(recipientId
                    ? {
                        intended_recipient_person_id: recipientId,
                        ...(recipientName
                          ? { intended_recipient_name: recipientName }
                          : {}),
                      }
                    : {}),
                };
              }),
            settlement_mode: settlementMode,
          }
        : isAssetTransfer
          ? {
              from_branch_id: effectiveBranchId,
              to_branch_id: transferToBranchId,
              ...(transferToWarehouseId
                ? { to_warehouse_id: transferToWarehouseId }
                : {}),
              asset_code: assetCodeOrId.trim(),
              asset_id: assetCodeOrId.trim(),
              reason: advanceReason.trim() || summary.trim(),
              settlement_mode: "NONE",
            }
          : isAssetDisposal
            ? {
                branch_id: effectiveBranchId,
                asset_code: assetCodeOrId.trim(),
                asset_id: assetCodeOrId.trim(),
                disposal_kind: disposalKind,
                reason: advanceReason.trim() || summary.trim(),
                settlement_mode: "NONE",
              }
            : {
                ...(effectiveBranchId ? { branch_id: effectiveBranchId } : {}),
                reason: advanceReason.trim() || summary.trim(),
                settlement_mode: "NONE",
              };

      const saveEndpoint = isEditing
        ? `/api/approvals/requests/${encodeURIComponent(editingRequest.request_id)}`
        : "/api/approvals/requests";
      const saveMethod = isEditing ? "PATCH" : "POST";
      const branchField =
        branchRule.supportsBranch && effectiveBranchId
          ? { branch_id: effectiveBranchId }
          : {};

      const saveBody = isEditing
        ? {
            expected_version: editingRequest.version,
            title: cleanTitle,
            summary: summary.trim() || null,
            project_id: effectiveProjectId,
            ...branchField,
            amount_vnd: effectiveAmount,
            settlement_mode: isProcurement ? settlementMode : "NONE",
            form_data: formData,
            idempotency_key: idempotencyKey,
          }
        : {
            template_code: templateCode,
            title: cleanTitle,
            summary: summary.trim() || null,
            project_id: effectiveProjectId,
            ...branchField,
            amount_vnd: effectiveAmount,
            settlement_mode: isProcurement ? settlementMode : "NONE",
            form_data: formData,
            idempotency_key: idempotencyKey,
          };

      const saveRes = await fetch(saveEndpoint, {
        method: saveMethod,
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(saveBody),
      });
      const saveJson = (await saveRes.json().catch(() => null)) as {
        ok?: boolean;
        data?: { request?: ApprovalRequestRecord } | ApprovalRequestRecord;
        message?: string;
      } | null;

      const savedRequest =
        saveJson?.data && "request" in saveJson.data && saveJson.data.request
          ? saveJson.data.request
          : (saveJson?.data as ApprovalRequestRecord | undefined);

      if (!saveRes.ok || !saveJson?.ok || !savedRequest?.request_id) {
        setErrorMsg(
          saveJson?.message ?? "Không thể lưu đề xuất. Vui lòng kiểm tra dữ liệu.",
        );
        return;
      }

      // Upload queued files sequentially before submit
      for (const file of queuedFiles) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("attachment_kind", isProcurement ? "QUOTATION" : "SUPPORTING_DOC");
        const upRes = await fetch(
          `/api/approvals/requests/${encodeURIComponent(savedRequest.request_id)}/attachments`,
          { method: "POST", credentials: "same-origin", body: fd },
        );
        if (!upRes.ok) {
          const upJson = (await upRes.json().catch(() => null)) as {
            message?: string;
          } | null;
          setErrorMsg(
            upJson?.message ??
              `Đã lưu nháp ${savedRequest.request_code} nhưng tải tệp "${file.name}" thất bại.`,
          );
          return;
        }
      }

      if (submitNow) {
        const submitRes = await fetch(
          `/api/approvals/requests/${encodeURIComponent(savedRequest.request_id)}/submit`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
            },
            body: JSON.stringify({
              expected_version: savedRequest.version,
              idempotency_key: newUuidKey(),
            }),
          },
        );
        const submitJson = (await submitRes.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
        } | null;
        if (!submitRes.ok || !submitJson?.ok) {
          setErrorMsg(
            submitJson?.message ??
              `Đã lưu nháp ${savedRequest.request_code} nhưng chưa gửi duyệt được.`,
          );
          return;
        }
      }

      notify.success({
        title: submitNow
          ? `Đã gửi duyệt ${savedRequest.request_code}`
          : `Đã lưu nháp ${savedRequest.request_code}`,
      });
      onOpenChange(false);
      onCompleted(savedRequest.request_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi gửi đề xuất. Bạn có thể thử lại an toàn.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      closeDisabled={busy}
      dataTestId="approval-create-dialog"
      contentClassName="sm:w-[min(52rem,calc(100vw-2rem))]"
      title={
        isEditing
          ? `Chỉnh sửa & Gửi lại · ${editingRequest.request_code}`
          : "Tạo đề xuất phê duyệt mới"
      }
      description={
        selectedTemplate?.description ??
        "Điền thông tin đề xuất và chứng từ đính kèm để hệ thống định tuyến tự động qua Trưởng chi nhánh, BoD và Kế toán."
      }
    >
      <div className={styles.drawerBody}>
        {!isEditing ? (
          <div className={styles.filterField}>
            <label htmlFor="approval-create-template" className={styles.filterLabel}>
              Loại đề xuất
            </label>
            <select
              id="approval-create-template"
              data-testid="approval-create-template-select"
              className={styles.filterControl}
              value={templateCode}
              disabled={busy}
              onChange={(event) => {
                setTemplateCode(event.target.value);
                setErrorMsg(null);
              }}
            >
              {creatableTemplates.map((tpl) => (
                <option key={tpl.template_code} value={tpl.template_code}>
                  {tpl.name} ({tpl.template_code})
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className={styles.filterField}>
          <label htmlFor="approval-create-title" className={styles.filterLabel}>
            Tiêu đề đề xuất *
          </label>
          <input
            id="approval-create-title"
            data-testid="approval-create-title-input"
            type="text"
            className={styles.filterControl}
            placeholder={
              isProcurement
                ? "VD: Mua 2 máy in văn phòng & 1 laptop cho nhân sự mới"
                : isAssetTransfer
                  ? "VD: Điều chuyển 1 laptop từ Kho HO về Chi nhánh Bắc Ninh"
                  : isAssetDisposal
                    ? "VD: Đề nghị thanh lý máy in hỏng không còn linh kiện"
                    : "VD: Đề nghị ứng lương tháng 12"
            }
            value={title}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>

        {/* Axis 1: Mua phục vụ cho ai? (PROCUREMENT_EXPENSE) */}
        {isProcurement ? (
          <div
            className="space-y-2.5 rounded-xl border border-border bg-surface-muted p-3"
            data-testid="approval-procurement-scope-group"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--navy)]">
                Mua phục vụ cho ai?
              </span>
              <div className="inline-flex flex-wrap gap-1.5" role="radiogroup" aria-label="Phạm vi mua sắm">
                {PROCUREMENT_SCOPE_KINDS.map((scopeKey) => {
                  const active = procurementScope === scopeKey;
                  return (
                    <button
                      key={scopeKey}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`procurement-scope-${scopeKey}`}
                      disabled={busy}
                      onClick={() => {
                        setProcurementScope(scopeKey);
                        setErrorMsg(null);
                      }}
                      className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        active
                          ? "border-primary bg-primary text-white shadow-xs"
                          : "border-border bg-surface text-foreground hover:border-primary/60"
                      }`}
                    >
                      {PROCUREMENT_SCOPE_META[scopeKey].label}
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="text-[11px] text-muted">
              {PROCUREMENT_SCOPE_META[procurementScope].hint}
            </p>

            {procurementScope === "PROJECT" ? (
              <div data-testid="approval-procurement-project-picker">
                {projectComboboxOptions.length > 0 ? (
                  <CatalogFilterCombobox
                    id="approval-create-project-combobox"
                    dataTestId="approval-create-project-combobox"
                    label="Dự án cần mua sắm *"
                    allLabel="— Chọn dự án —"
                    includeAllOption={false}
                    placeholder="Gõ tên dự án (VD: Compal, JH Vina…)"
                    options={projectComboboxOptions}
                    value={projectId}
                    disabled={busy}
                    onChange={(nextProjectId) => {
                      setProjectId(nextProjectId);
                      const matched = projectOptions.find(
                        (pr) => pr.project_id === nextProjectId,
                      );
                      if (matched?.branch_id) {
                        setBranchId(matched.branch_id);
                      }
                      setErrorMsg(null);
                    }}
                  />
                ) : (
                  <div className={styles.filterField}>
                    <label htmlFor="approval-create-project" className={styles.filterLabel}>
                      Dự án cần mua sắm *
                    </label>
                    <input
                      id="approval-create-project"
                      type="text"
                      className={styles.filterControl}
                      placeholder="Nhập mã dự án (VD: PRJ_COMPAL)"
                      value={projectId}
                      disabled={busy}
                      onChange={(event) => setProjectId(event.target.value)}
                    />
                  </div>
                )}
              </div>
            ) : null}

            {procurementScope === "PERSONAL" ? (
              <div data-testid="approval-procurement-beneficiary-picker">
                <CatalogFilterCombobox
                  id="approval-create-beneficiary-combobox"
                  dataTestId="approval-create-beneficiary-combobox"
                  label="Nhân viên thụ hưởng / được cấp *"
                  allLabel="— Chọn nhân viên —"
                  includeAllOption={false}
                  placeholder="Gõ tên hoặc mã nhân viên (VD: Nguyễn Văn A, HRP0012…)"
                  options={personComboboxOptions}
                  value={beneficiaryPersonId}
                  disabled={busy}
                  onChange={(nextPersonId) => {
                    setBeneficiaryPersonId(nextPersonId);
                    if (nextPersonId) {
                      setLineItems((prev) =>
                        prev.map((item) => {
                          const kind = item.item_kind ?? "CONSUMABLE_OR_SERVICE";
                          if (
                            (kind === "PHYSICAL_ASSET" || kind === "INTANGIBLE_ASSET") &&
                            !item.intended_recipient_person_id
                          ) {
                            return { ...item, intended_recipient_person_id: nextPersonId };
                          }
                          return item;
                        }),
                      );
                    }
                    setErrorMsg(null);
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Searchable Branch Scope Combobox */}
        {branchRule.supportsBranch ? (
          <div data-testid="approval-create-branch-scope">
            <CatalogFilterCombobox
              id="approval-create-branch-combobox"
              dataTestId="approval-create-branch-combobox"
              label={
                isAssetTransfer
                  ? "Chi nhánh / HO xuất tài sản *"
                  : isProcurement && procurementScope !== "BRANCH_HO"
                    ? "Đơn vị chi trả (Chi nhánh / HO) *"
                    : branchRule.requiresBranch
                      ? "Chi nhánh / Trụ sở chính (HO) *"
                      : "Chi nhánh / Trụ sở chính (tùy chọn)"
              }
              allLabel={
                branchRule.requiresBranch
                  ? "— Chọn Chi nhánh / HO —"
                  : "— Không gắn chi nhánh —"
              }
              includeAllOption={!branchRule.requiresBranch}
              allowClear={!branchRule.requiresBranch}
              placeholder="Gõ tìm mã hoặc tên Chi nhánh / HO…"
              options={branchComboboxOptions}
              value={effectiveBranchId}
              disabled={busy}
              onChange={(nextId) => {
                setBranchId(nextId);
                setErrorMsg(null);
              }}
            />
          </div>
        ) : null}

        {/* ASSET_TRANSFER dedicated fields */}
        {isAssetTransfer ? (
          <div
            className="space-y-3 rounded-xl border border-border bg-surface-muted p-3"
            data-testid="approval-create-asset-transfer-fields"
          >
            <p className="text-xs font-semibold text-[var(--navy)]">
              Thông tin luân chuyển tài sản giữa các đơn vị (không phát sinh chi tiền)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CatalogFilterCombobox
                id="approval-transfer-to-branch"
                dataTestId="approval-transfer-to-branch"
                label="Chi nhánh / HO nhận tài sản *"
                allLabel="— Chọn đơn vị nhận —"
                includeAllOption={false}
                placeholder="Tìm chi nhánh nhận…"
                options={branchComboboxOptions}
                value={transferToBranchId}
                disabled={busy}
                onChange={setTransferToBranchId}
              />

              <div className={styles.filterField}>
                <label
                  htmlFor="approval-transfer-to-warehouse"
                  className={styles.filterLabel}
                >
                  Kho nhận tại đơn vị đích
                </label>
                <select
                  id="approval-transfer-to-warehouse"
                  data-testid="approval-transfer-to-warehouse"
                  className={styles.filterControl}
                  value={transferToWarehouseId}
                  disabled={busy}
                  onChange={(e) => setTransferToWarehouseId(e.target.value)}
                >
                  <option value="">Kho mặc định của đơn vị đích</option>
                  {transferTargetWarehouses.map((w) => (
                    <option key={w.warehouse_id} value={w.warehouse_id}>
                      {w.display_name} ({w.warehouse_code})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={styles.filterField}>
                <label htmlFor="approval-transfer-asset-code" className={styles.filterLabel}>
                  Mã tài sản / ID tài sản điều chuyển *
                </label>
                <input
                  id="approval-transfer-asset-code"
                  data-testid="approval-transfer-asset-code"
                  type="text"
                  className={styles.filterControl}
                  placeholder="VD: TS-HO-0001"
                  value={assetCodeOrId}
                  disabled={busy}
                  onChange={(e) => setAssetCodeOrId(e.target.value)}
                />
              </div>

              <div className={styles.filterField}>
                <label htmlFor="approval-transfer-reason" className={styles.filterLabel}>
                  Lý do luân chuyển *
                </label>
                <input
                  id="approval-transfer-reason"
                  type="text"
                  className={styles.filterControl}
                  placeholder="VD: Bổ sung máy cho nhân sự mới tại CN Bắc Ninh"
                  value={advanceReason}
                  disabled={busy}
                  onChange={(e) => setAdvanceReason(e.target.value)}
                />
              </div>
            </div>
          </div>
        ) : null}

        {/* ASSET_DISPOSAL dedicated fields */}
        {isAssetDisposal ? (
          <div
            className="space-y-3 rounded-xl border border-border bg-surface-muted p-3"
            data-testid="approval-create-asset-disposal-fields"
          >
            <p className="text-xs font-semibold text-[var(--navy)]">
              Thông tin thanh lý / báo hỏng / báo mất tài sản (cần BoD phê duyệt)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={styles.filterField}>
                <label htmlFor="approval-disposal-asset-code" className={styles.filterLabel}>
                  Mã tài sản / ID tài sản *
                </label>
                <input
                  id="approval-disposal-asset-code"
                  data-testid="approval-disposal-asset-code"
                  type="text"
                  className={styles.filterControl}
                  placeholder="VD: TS-BN-0004"
                  value={assetCodeOrId}
                  disabled={busy}
                  onChange={(e) => setAssetCodeOrId(e.target.value)}
                />
              </div>

              <div className={styles.filterField}>
                <label htmlFor="approval-disposal-kind" className={styles.filterLabel}>
                  Hình thức xử lý tài sản *
                </label>
                <select
                  id="approval-disposal-kind"
                  data-testid="approval-disposal-kind"
                  className={styles.filterControl}
                  value={disposalKind}
                  disabled={busy}
                  onChange={(e) => setDisposalKind(e.target.value as AssetDisposalKind)}
                >
                  {ASSET_DISPOSAL_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {ASSET_DISPOSAL_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className={styles.filterField}>
              <label htmlFor="approval-disposal-reason" className={styles.filterLabel}>
                Hiện trạng &amp; Lý do thanh lý / ghi giảm *
              </label>
              <input
                id="approval-disposal-reason"
                type="text"
                className={styles.filterControl}
                placeholder="Mô tả rõ nguyên nhân hỏng/mất và phương án thu hồi phế liệu (nếu có)"
                value={advanceReason}
                disabled={busy}
                onChange={(e) => setAdvanceReason(e.target.value)}
              />
            </div>
          </div>
        ) : null}

        {!isNonSpendingAssetFlow ? (
          <div className={`grid grid-cols-1 gap-3 ${isProcurement ? "" : "sm:grid-cols-2"}`}>
            {!isProcurement ? (
              projectComboboxOptions.length > 0 ? (
                <CatalogFilterCombobox
                  id="approval-create-project"
                  dataTestId="approval-create-project-combobox"
                  label="Dự án liên quan (tùy chọn)"
                  allLabel="— Không gắn dự án —"
                  allowClear
                  placeholder="Gõ tìm tên dự án…"
                  options={projectComboboxOptions}
                  value={projectId}
                  disabled={busy}
                  onChange={(nextProjectId) => {
                    setProjectId(nextProjectId);
                    const matched = projectOptions.find(
                      (pr) => pr.project_id === nextProjectId,
                    );
                    if (matched?.branch_id && !branchId) {
                      setBranchId(matched.branch_id);
                    }
                  }}
                />
              ) : (
                <div className={styles.filterField}>
                  <label htmlFor="approval-create-project" className={styles.filterLabel}>
                    Dự án liên quan (tùy chọn)
                  </label>
                  <input
                    id="approval-create-project"
                    type="text"
                    className={styles.filterControl}
                    placeholder="VD: PRJ_ALPHA"
                    value={projectId}
                    disabled={busy}
                    onChange={(event) => setProjectId(event.target.value)}
                  />
                </div>
              )
            ) : null}

            {isProcurement ? (
              <div className={styles.filterField}>
                <label htmlFor="approval-create-settlement" className={styles.filterLabel}>
                  Chế độ hoàn ứng chứng từ
                </label>
                <select
                  id="approval-create-settlement"
                  className={styles.filterControl}
                  value={settlementMode}
                  disabled={busy}
                  onChange={(event) =>
                    setSettlementMode(event.target.value as ApprovalSettlementMode)
                  }
                >
                  <option value="RECEIPT_SETTLEMENT">
                    Có hoàn hóa đơn / chứng từ gốc sau chi
                  </option>
                  <option value="NONE">Không cần hoàn hóa đơn sau chi</option>
                </select>
              </div>
            ) : (
              <div className={styles.filterField}>
                <label htmlFor="approval-create-amount" className={styles.filterLabel}>
                  Số tiền đề xuất (VNĐ) *
                </label>
                <input
                  id="approval-create-amount"
                  data-testid="approval-create-amount-input"
                  type="number"
                  min={0}
                  step={1000}
                  className={styles.filterControl}
                  placeholder="VD: 3000000"
                  value={manualAmount}
                  disabled={busy}
                  onChange={(event) => setManualAmount(event.target.value)}
                />
              </div>
            )}
          </div>
        ) : null}

        {isProcurement ? (
          <div className="space-y-3 rounded-xl border border-border bg-surface-muted p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-[var(--navy)]">
                  Bảng hạng mục mua sắm / chi tiêu
                </span>
                <p className="text-[11px] text-muted">
                  Chọn nhanh mặt hàng phổ biến để tự điền nhóm chi phí &amp; phân loại, sau đó ghi thêm cấu hình/quy cách tự do nếu cần.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="approval-create-add-item-btn"
                onClick={() =>
                  setLineItems((prev) => {
                    const last = prev[prev.length - 1];
                    return [
                      ...prev,
                      defaultLineItem(
                        activeBranchWarehouses.find((w) => w.is_default)?.warehouse_id ?? "",
                        {
                          itemKind: last?.item_kind ?? "CONSUMABLE_OR_SERVICE",
                          costCategoryCode: last?.cost_category_code ?? "STATIONERY",
                          intendedRecipientPersonId:
                            procurementScope === "PERSONAL" && beneficiaryPersonId
                              ? beneficiaryPersonId
                              : null,
                        },
                      ),
                    ];
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Thêm dòng</span>
              </Button>
            </div>

            <div className="space-y-3">
              {lineItems.map((row, idx) => {
                const rowKind = row.item_kind ?? "PHYSICAL_ASSET";
                const isAssetLine =
                  rowKind === "PHYSICAL_ASSET" || rowKind === "INTANGIBLE_ASSET";
                return (
                  <div
                    key={idx}
                    data-testid={`approval-procurement-line-${idx}`}
                    className="space-y-2 rounded-lg border border-border/80 bg-surface p-2.5"
                  >
                    <CatalogFilterCombobox
                      id={`proc-preset-${idx}`}
                      dataTestId={`proc-preset-${idx}`}
                      label="Chọn nhanh mặt hàng phổ biến (tùy chọn)"
                      allLabel="— Tự nhập mới —"
                      includeAllOption={false}
                      hideLabel
                      placeholder="Chọn nhanh mặt hàng phổ biến (VD: PC, Laptop, Áo phòng sạch, Bánh kẹo sinh nhật…)"
                      inputClassName={styles.filterControl}
                      options={presetComboboxOptions}
                      value=""
                      disabled={busy}
                      onChange={(presetId) => {
                        const preset = PROCUREMENT_STANDARD_ITEM_PRESETS.find(
                          (p) => p.id === presetId,
                        );
                        if (!preset) return;
                        const nextIsAsset =
                          preset.item_kind === "PHYSICAL_ASSET" ||
                          preset.item_kind === "INTANGIBLE_ASSET";
                        const defaultWh =
                          activeBranchWarehouses.find((w) => w.is_default)?.warehouse_id ??
                          null;
                        setLineItems((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  title: preset.defaultTitle,
                                  cost_category_code: preset.cost_category_code,
                                  item_kind: preset.item_kind,
                                  warehouse_id: nextIsAsset
                                    ? item.warehouse_id || defaultWh
                                    : null,
                                  intended_recipient_person_id: nextIsAsset
                                    ? item.intended_recipient_person_id ||
                                      (procurementScope === "PERSONAL" && beneficiaryPersonId
                                        ? beneficiaryPersonId
                                        : null)
                                    : null,
                                }
                              : item,
                          ),
                        );
                      }}
                    />

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem_auto]">
                      <input
                        type="text"
                        placeholder={`Tên mặt hàng #${idx + 1} (VD: Máy tính để bàn (PC) - Core i5 16GB / Áo phòng sạch size L)`}
                        aria-label={`Tên hạng mục ${idx + 1}`}
                        className={styles.filterControl}
                        value={row.title}
                        disabled={busy}
                        onChange={(event) =>
                          setLineItems((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, title: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <input
                        type="number"
                        min={1}
                        placeholder="SL"
                        aria-label={`Số lượng ${idx + 1}`}
                        className={styles.filterControl}
                        value={row.qty}
                        disabled={busy}
                        onChange={(event) =>
                          setLineItems((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    qty: Math.max(1, Number(event.target.value) || 1),
                                  }
                                : item,
                            ),
                          )
                        }
                      />
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        placeholder="Đơn giá"
                        aria-label={`Đơn giá ${idx + 1}`}
                        className={styles.filterControl}
                        value={row.unit_price_vnd || ""}
                        disabled={busy}
                        onChange={(event) =>
                          setLineItems((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    unit_price_vnd: Math.max(
                                      0,
                                      Number(event.target.value) || 0,
                                    ),
                                  }
                                : item,
                            ),
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={busy || lineItems.length <= 1}
                        aria-label={`Xóa dòng ${idx + 1}`}
                        onClick={() =>
                          setLineItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <div className={styles.filterField}>
                        <label
                          htmlFor={`proc-cost-cat-${idx}`}
                          className={styles.filterLabel}
                        >
                          Nhóm hàng hóa / chi phí
                        </label>
                        <select
                          id={`proc-cost-cat-${idx}`}
                          data-testid={`proc-cost-cat-${idx}`}
                          className={styles.filterControl}
                          value={row.cost_category_code ?? "OTHER"}
                          disabled={busy}
                          onChange={(e) => {
                            const nextCat = e.target.value as ApprovalCostCategoryCode;
                            const suggestedKind = defaultItemKindForCostCategory(nextCat);
                            const nextIsAsset =
                              suggestedKind === "PHYSICAL_ASSET" ||
                              suggestedKind === "INTANGIBLE_ASSET";
                            const defaultWh =
                              activeBranchWarehouses.find((w) => w.is_default)?.warehouse_id ??
                              null;
                            setLineItems((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      cost_category_code: nextCat,
                                      item_kind: suggestedKind,
                                      warehouse_id: nextIsAsset
                                        ? item.warehouse_id || defaultWh
                                        : null,
                                      intended_recipient_person_id: nextIsAsset
                                        ? item.intended_recipient_person_id ||
                                          (procurementScope === "PERSONAL" &&
                                          beneficiaryPersonId
                                            ? beneficiaryPersonId
                                            : null)
                                        : null,
                                    }
                                  : item,
                              ),
                            );
                          }}
                        >
                          {APPROVAL_COST_CATEGORY_CODES.map((c) => (
                            <option key={c} value={c}>
                              {APPROVAL_COST_CATEGORY_LABELS[c]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={styles.filterField}>
                        <label
                          htmlFor={`proc-item-kind-${idx}`}
                          className={styles.filterLabel}
                        >
                          Tiêu hao hay nhập kho
                        </label>
                        <select
                          id={`proc-item-kind-${idx}`}
                          data-testid={`proc-item-kind-${idx}`}
                          className={styles.filterControl}
                          value={rowKind}
                          disabled={busy}
                          onChange={(e) => {
                            const nextKind = e.target.value as ProcurementItemKind;
                            const nextIsAsset =
                              nextKind === "PHYSICAL_ASSET" ||
                              nextKind === "INTANGIBLE_ASSET";
                            const defaultWh =
                              activeBranchWarehouses.find((w) => w.is_default)?.warehouse_id ??
                              null;
                            setLineItems((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      item_kind: nextKind,
                                      ...(nextIsAsset
                                        ? {
                                            warehouse_id: item.warehouse_id || defaultWh,
                                            intended_recipient_person_id:
                                              item.intended_recipient_person_id ||
                                              (procurementScope === "PERSONAL" &&
                                              beneficiaryPersonId
                                                ? beneficiaryPersonId
                                                : null),
                                          }
                                        : {
                                            warehouse_id: null,
                                            intended_recipient_person_id: null,
                                          }),
                                    }
                                  : item,
                              ),
                            );
                          }}
                        >
                          {PROCUREMENT_ITEM_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {PROCUREMENT_ITEM_KIND_LABELS[k]}
                            </option>
                          ))}
                        </select>
                      </div>

                      {isAssetLine ? (
                        <>
                          <div className={styles.filterField}>
                            <label
                              htmlFor={`proc-warehouse-${idx}`}
                              className={styles.filterLabel}
                            >
                              Kho chi nhánh tiếp nhận
                            </label>
                            <select
                              id={`proc-warehouse-${idx}`}
                              data-testid={`proc-warehouse-${idx}`}
                              className={styles.filterControl}
                              value={row.warehouse_id ?? ""}
                              disabled={busy}
                              onChange={(e) =>
                                setLineItems((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          warehouse_id: e.target.value || null,
                                        }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <option value="">Kho mặc định của đơn vị</option>
                              {activeBranchWarehouses.map((w) => (
                                <option key={w.warehouse_id} value={w.warehouse_id}>
                                  {w.display_name} ({w.warehouse_code})
                                </option>
                              ))}
                            </select>
                          </div>

                          <CatalogFilterCombobox
                            id={`proc-recipient-${idx}`}
                            dataTestId={`proc-recipient-${idx}`}
                            label="Dự kiến cấp cho cá nhân"
                            allLabel="— Lưu tồn kho chi nhánh —"
                            allowClear
                            placeholder="Tìm nhân viên nhận…"
                            labelClassName={styles.filterLabel}
                            inputClassName={styles.filterControl}
                            options={personComboboxOptions}
                            value={row.intended_recipient_person_id ?? ""}
                            disabled={busy}
                            onChange={(personId) =>
                              setLineItems((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        intended_recipient_person_id: personId || null,
                                      }
                                    : item,
                                ),
                              )
                            }
                          />
                        </>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-border pt-2 text-sm">
              <span className="text-muted">Tổng cộng dự toán:</span>
              <span
                data-testid="approval-create-total-amount"
                className="font-bold text-[var(--navy)] tabular-nums"
              >
                {formatApprovalAmountVnd(procurementTotal) ?? "0\u00A0₫"}
              </span>
            </div>
          </div>
        ) : !isNonSpendingAssetFlow ? (
          <div className={styles.filterField}>
            <label htmlFor="approval-create-reason" className={styles.filterLabel}>
              Lý do đề xuất
            </label>
            <input
              id="approval-create-reason"
              type="text"
              className={styles.filterControl}
              placeholder="Nêu rõ lý do để Kế toán và BoD đối chiếu nhanh"
              value={advanceReason}
              disabled={busy}
              onChange={(event) => setAdvanceReason(event.target.value)}
            />
          </div>
        ) : null}

        <div className={styles.filterField}>
          <label htmlFor="approval-create-summary" className={styles.filterLabel}>
            Diễn giải chi tiết
          </label>
          <textarea
            id="approval-create-summary"
            className={styles.quickActionTextarea}
            placeholder="Mô tả mục đích, thời hạn thanh toán hoặc thông tin nhận chuyển khoản..."
            value={summary}
            disabled={busy}
            onChange={(event) => setSummary(event.target.value)}
          />
        </div>

        <div className={styles.filterField}>
          <label htmlFor="approval-create-files" className={styles.filterLabel}>
            Đính kèm báo giá / chứng từ / ảnh hiện trạng (PDF, JPG, PNG, WebP · tối đa 15MB)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-border bg-surface px-3.5 text-xs font-medium text-[var(--navy)] hover:border-primary">
              <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Chọn tệp đính kèm</span>
              <input
                id="approval-create-files"
                type="file"
                multiple
                accept="application/pdf,image/jpeg,image/png,image/webp"
                className="sr-only"
                disabled={busy}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  if (files.length > 0) {
                    setQueuedFiles((prev) => [...prev, ...files]);
                  }
                  event.target.value = "";
                }}
              />
            </label>
            {queuedFiles.map((file, idx) => (
              <span
                key={`${file.name}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-muted px-2.5 py-1 text-xs"
              >
                <span className="max-w-44 truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Bỏ tệp ${file.name}`}
                  className="text-muted hover:text-foreground"
                  onClick={() =>
                    setQueuedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        <div className={styles.drawerFooterActions}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={busy}
            data-testid="approval-create-save-draft-btn"
            onClick={() => void handleSaveOrSubmit(false)}
          >
            Lưu nháp
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={busy}
            data-testid="approval-create-submit-btn"
            onClick={() => void handleSaveOrSubmit(true)}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isEditing ? "Cập nhật & Gửi lại" : "Gửi phê duyệt"}</span>
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
