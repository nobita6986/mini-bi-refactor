/**
 * Approval Hub Phase 2 — Pure workflow node & JSON Logic (`run_if_json`) validator.
 *
 * Pure module (no server-only / node:* imports) so both backend API handlers
 * and the `/admin/approvals` Visual Node Builder can share identical validation.
 */

export const APPROVAL_NODE_TYPES = [
  "APPROVAL",
  "REVIEW",
  "ACTION_DISBURSE",
  "ACTION_SUBMIT_EVIDENCE",
  "AI_PRECHECK",
] as const;
export type ApprovalNodeType = (typeof APPROVAL_NODE_TYPES)[number];

export const APPROVAL_CONSENSUS_MODES = [
  "PARALLEL_ANY",
  "PARALLEL_ALL",
  "MAJORITY",
  "SEQUENTIAL",
] as const;
export type ApprovalConsensusMode = (typeof APPROVAL_CONSENSUS_MODES)[number];

export const APPROVAL_RESUBMIT_MODES = [
  "RESUME_AT_NODE",
  "RESTART_FROM_FIRST",
] as const;
export type ApprovalResubmitMode = (typeof APPROVAL_RESUBMIT_MODES)[number];

export const APPROVAL_ASSIGNEE_SOURCES = [
  "SPECIFIC_USERS",
  "CUSTOM_GROUP",
  "REQUESTER",
  "DIRECT_TEAM_LEADER",
  "DEPARTMENT_HEAD",
  "PROJECT_MANAGER",
  "PROJECT_ACCOUNTANT",
  "USER_GROUP",
  "MODULE_ROLE",
] as const;
export type ApprovalAssigneeSource = (typeof APPROVAL_ASSIGNEE_SOURCES)[number];

export const APPROVAL_EXTENDED_ASSIGNEE_SOURCES = [
  ...APPROVAL_ASSIGNEE_SOURCES,
  "BRANCH_MANAGER",
] as const;
export type ApprovalExtendedAssigneeSource =
  (typeof APPROVAL_EXTENDED_ASSIGNEE_SOURCES)[number];

export const APPROVAL_RUN_IF_OPERATORS = [
  "and",
  "or",
  "not",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "in",
  "var",
] as const;
export type ApprovalRunIfOperator = (typeof APPROVAL_RUN_IF_OPERATORS)[number];

export const APPROVAL_RUN_IF_MAX_DEPTH = 8;
export const APPROVAL_MAX_WORKFLOW_NODES = 30;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NODE_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const VAR_PATH_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_.]*$/;

export type ApprovalAssigneePolicy = {
  source: ApprovalAssigneeSource;
  user_ids?: string[];
  custom_group_id?: string;
  group_code?: string;
  group_id?: string;
  module_code?: string;
  role_code?: string;
  department_code?: string;
  department_id?: string;
};

export type ApprovalWorkflowNode = {
  node_key: string;
  title: string;
  node_type: ApprovalNodeType;
  requires_bod_role: boolean;
  forbid_self_approval?: boolean;
  skip_if_requester_is_approver?: boolean;
  consensus_mode: ApprovalConsensusMode;
  resubmit_mode: ApprovalResubmitMode;
  sla_hours: number | null;
  assignee_policy: ApprovalAssigneePolicy | null;
  fallback_assignee_policy: ApprovalAssigneePolicy | null;
  run_if_json: Record<string, unknown> | null;
  config_json?: Record<string, unknown> | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function isPrimitive(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function validateRunIfArg(value: unknown, depth: number): string | null {
  if (depth > APPROVAL_RUN_IF_MAX_DEPTH) {
    return "Điều kiện rẽ nhánh vượt quá độ sâu tối đa (8 tầng).";
  }
  if (isPrimitive(value)) return null;
  if (Array.isArray(value)) {
    if (value.length > 50) return "Danh sách giá trị trong điều kiện quá dài.";
    for (const item of value) {
      if (!isPrimitive(item)) return "Giá trị trong mảng điều kiện phải là kiểu nguyên thủy.";
    }
    return null;
  }
  if (isRecord(value)) {
    return validateRunIfExpression(value, depth + 1);
  }
  return "Tham số điều kiện không hợp lệ.";
}

function validateRunIfExpression(expr: unknown, depth: number): string | null {
  if (depth > APPROVAL_RUN_IF_MAX_DEPTH) {
    return "Điều kiện rẽ nhánh vượt quá độ sâu tối đa (8 tầng).";
  }
  if (!isRecord(expr)) {
    return "Biểu thức run_if_json phải là một object JSON Logic hợp lệ.";
  }
  const keys = Object.keys(expr);
  if (keys.length !== 1) {
    return "Mỗi node biểu thức run_if_json chỉ được chứa đúng 1 toán tử.";
  }
  const op = keys[0];
  if (!isOneOf(op, APPROVAL_RUN_IF_OPERATORS)) {
    return `Toán tử "${op}" không nằm trong danh sách cho phép.`;
  }
  const operand = expr[op];

  if (op === "var") {
    if (typeof operand !== "string" || !VAR_PATH_PATTERN.test(operand)) {
      return 'Toán tử "var" phải là tên trường hợp lệ.';
    }
    return null;
  }

  if (op === "not") {
    return validateRunIfArg(operand, depth + 1);
  }

  if (op === "and" || op === "or") {
    if (!Array.isArray(operand) || operand.length === 0 || operand.length > 20) {
      return `Toán tử "${op}" phải là mảng 1..20 biểu thức con.`;
    }
    for (const child of operand) {
      const err = validateRunIfExpression(child, depth + 1);
      if (err) return err;
    }
    return null;
  }

  if (!Array.isArray(operand) || operand.length !== 2) {
    return `Toán tử "${op}" phải gồm đúng 2 toán hạng.`;
  }
  const leftErr = validateRunIfArg(operand[0], depth + 1);
  if (leftErr) return leftErr;
  return validateRunIfArg(operand[1], depth + 1);
}

export function validateRunIfJson(
  rule: unknown,
): { ok: true; value: Record<string, unknown> | null } | { ok: false; message: string } {
  if (rule === undefined || rule === null) {
    return { ok: true, value: null };
  }
  const err = validateRunIfExpression(rule, 1);
  if (err) return { ok: false, message: err };
  return { ok: true, value: rule as Record<string, unknown> };
}

function resolveVarPath(ctx: Record<string, unknown>, path: string): unknown {
  let current: unknown = ctx;
  for (const segment of path.split(".")) {
    if (!isRecord(current) || !(segment in current)) return undefined;
    current = current[segment];
  }
  return current;
}

function evalRunIfValue(node: unknown, ctx: Record<string, unknown>): unknown {
  if (isPrimitive(node) || Array.isArray(node)) return node;
  if (!isRecord(node)) return undefined;
  const keys = Object.keys(node);
  if (keys.length !== 1) return undefined;
  const op = keys[0];
  const operand = node[op];

  switch (op) {
    case "var":
      return typeof operand === "string" ? resolveVarPath(ctx, operand) : undefined;
    case "not":
      return !Boolean(evalRunIfValue(operand, ctx));
    case "and":
      return (
        Array.isArray(operand) &&
        operand.length > 0 &&
        operand.every((item) => Boolean(evalRunIfValue(item, ctx)))
      );
    case "or":
      return (
        Array.isArray(operand) &&
        operand.some((item) => Boolean(evalRunIfValue(item, ctx)))
      );
    case "==":
    case "!=":
    case "<":
    case "<=":
    case ">":
    case ">=":
    case "in": {
      if (!Array.isArray(operand) || operand.length !== 2) return false;
      const a = evalRunIfValue(operand[0], ctx);
      const b = evalRunIfValue(operand[1], ctx);
      if (op === "==") return a === b;
      if (op === "!=") return a !== b;
      if (op === "in") {
        return Array.isArray(b) ? b.includes(a) : typeof b === "string" && typeof a === "string" && b.includes(a);
      }
      const numA = typeof a === "number" ? a : typeof a === "string" && a.trim() !== "" ? Number(a) : NaN;
      const numB = typeof b === "number" ? b : typeof b === "string" && b.trim() !== "" ? Number(b) : NaN;
      if (!Number.isFinite(numA) || !Number.isFinite(numB)) return false;
      if (op === "<") return numA < numB;
      if (op === "<=") return numA <= numB;
      if (op === ">") return numA > numB;
      return numA >= numB;
    }
    default:
      return false;
  }
}

export function evaluateRunIfJson(
  rule: Record<string, unknown> | null | undefined,
  ctx: Record<string, unknown>,
): boolean {
  if (!rule) return true;
  return Boolean(evalRunIfValue(rule, ctx));
}

export function validateAssigneePolicy(
  policy: unknown,
  options: { allowNull?: boolean } = {},
): { ok: true; value: ApprovalAssigneePolicy | null } | { ok: false; message: string } {
  if (policy === undefined || policy === null) {
    if (options.allowNull) return { ok: true, value: null };
    return { ok: false, message: "Vui lòng chọn người duyệt / xử lý cho bước này." };
  }
  if (!isRecord(policy)) {
    return { ok: false, message: "Thiết lập người duyệt không hợp lệ." };
  }
  const rawSource = policy.source;
  if (!isOneOf(rawSource, APPROVAL_EXTENDED_ASSIGNEE_SOURCES)) {
    return { ok: false, message: "Loại người duyệt không hợp lệ." };
  }
  const source = rawSource as ApprovalAssigneeSource;

  if (source === "SPECIFIC_USERS") {
    if (
      !Array.isArray(policy.user_ids) ||
      policy.user_ids.length === 0 ||
      policy.user_ids.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id))
    ) {
      return { ok: false, message: "Vui lòng chọn ít nhất 1 nhân sự cụ thể cho bước này." };
    }
    return {
      ok: true,
      value: {
        source,
        user_ids: Array.from(new Set(policy.user_ids.map((id) => id.toLowerCase()))),
      },
    };
  }

  if (source === "CUSTOM_GROUP") {
    const customGroupId =
      typeof policy.custom_group_id === "string" ? policy.custom_group_id.trim() : "";
    if (!UUID_PATTERN.test(customGroupId)) {
      return { ok: false, message: "Vui lòng chọn 1 nhóm người duyệt tùy chọn cho bước này." };
    }
    return {
      ok: true,
      value: {
        source,
        custom_group_id: customGroupId.toLowerCase(),
      },
    };
  }

  if (source === "USER_GROUP") {
    const groupCode = typeof policy.group_code === "string" ? policy.group_code.trim() : "";
    const groupId = typeof policy.group_id === "string" ? policy.group_id.trim() : "";
    if (!groupCode && !UUID_PATTERN.test(groupId)) {
      return { ok: false, message: "Vui lòng chọn 1 nhóm quyền cho bước này." };
    }
    return {
      ok: true,
      value: {
        source,
        ...(groupCode ? { group_code: groupCode } : {}),
        ...(groupId ? { group_id: groupId.toLowerCase() } : {}),
      },
    };
  }

  if (source === "MODULE_ROLE") {
    const moduleCode = typeof policy.module_code === "string" ? policy.module_code.trim() : "";
    const roleCode = typeof policy.role_code === "string" ? policy.role_code.trim() : "";
    if (!moduleCode || !roleCode) {
      return { ok: false, message: "Vui lòng chọn vai trò phê duyệt cho bước này." };
    }
    return {
      ok: true,
      value: { source, module_code: moduleCode, role_code: roleCode },
    };
  }

  if (source === "DEPARTMENT_HEAD") {
    const rawDeptCode =
      typeof policy.department_code === "string" ? policy.department_code.trim().toUpperCase() : "";
    const rawDeptId =
      typeof policy.department_id === "string" ? policy.department_id.trim() : "";
    if (rawDeptId && !UUID_PATTERN.test(rawDeptId)) {
      return { ok: false, message: "Phòng ban được chọn không hợp lệ." };
    }
    if (rawDeptCode && !/^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(rawDeptCode)) {
      return { ok: false, message: "Mã phòng ban không hợp lệ." };
    }
    return {
      ok: true,
      value: {
        source,
        ...(rawDeptCode ? { department_code: rawDeptCode } : {}),
        ...(rawDeptId ? { department_id: rawDeptId.toLowerCase() } : {}),
      },
    };
  }

  return { ok: true, value: { source } };
}

export type WorkflowValidationOutcome =
  | { ok: true; nodes: ApprovalWorkflowNode[] }
  | {
      ok: false;
      code: "APPROVAL_SPENDING_REQUIRES_BOD" | "APPROVAL_INVALID_WORKFLOW";
      message: string;
      nodeIndex?: number;
    };

export function validateWorkflowNodes(
  rawNodes: unknown,
  options: { isSpendingFlow: boolean },
): WorkflowValidationOutcome {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0 || rawNodes.length > APPROVAL_MAX_WORKFLOW_NODES) {
    return {
      ok: false,
      code: "APPROVAL_INVALID_WORKFLOW",
      message: `Quy trình phải có từ 1 đến ${APPROVAL_MAX_WORKFLOW_NODES} node.`,
    };
  }

  const seenKeys = new Set<string>();
  const normalized: ApprovalWorkflowNode[] = [];
  let firstBodIndex = -1;
  let firstDisburseIndex = -1;

  for (let i = 0; i < rawNodes.length; i += 1) {
    const raw = rawNodes[i];
    if (!isRecord(raw)) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Node #${i + 1} không đúng định dạng.`,
        nodeIndex: i,
      };
    }

    const nodeKey = typeof raw.node_key === "string" ? raw.node_key.trim() : "";
    if (!NODE_KEY_PATTERN.test(nodeKey) || seenKeys.has(nodeKey)) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Mã node "${nodeKey || `#${i + 1}`}" không hợp lệ hoặc bị trùng.`,
        nodeIndex: i,
      };
    }
    seenKeys.add(nodeKey);

    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    if (!title || title.length > 160) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Tên node #${i + 1} phải từ 1 đến 160 ký tự.`,
        nodeIndex: i,
      };
    }

    const nodeType = raw.node_type;
    if (!isOneOf(nodeType, APPROVAL_NODE_TYPES)) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Loại node "${String(nodeType)}" không hợp lệ.`,
        nodeIndex: i,
      };
    }

    const requiresBodRole = Boolean(raw.requires_bod_role);
    if (requiresBodRole && nodeType !== "APPROVAL") {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Chỉ node APPROVAL mới được gắn cờ duyệt BoD (node #${i + 1}).`,
        nodeIndex: i,
      };
    }

    if (requiresBodRole && firstBodIndex === -1) {
      firstBodIndex = i;
    }
    if (nodeType === "ACTION_DISBURSE" && firstDisburseIndex === -1) {
      firstDisburseIndex = i;
    }

    const consensusMode =
      raw.consensus_mode === undefined || raw.consensus_mode === null
        ? "PARALLEL_ANY"
        : isOneOf(raw.consensus_mode, APPROVAL_CONSENSUS_MODES)
          ? raw.consensus_mode
          : null;
    if (!consensusMode) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Chế độ đồng thuận ở node #${i + 1} không hợp lệ.`,
        nodeIndex: i,
      };
    }

    const resubmitMode =
      raw.resubmit_mode === undefined || raw.resubmit_mode === null
        ? "RESUME_AT_NODE"
        : isOneOf(raw.resubmit_mode, APPROVAL_RESUBMIT_MODES)
          ? raw.resubmit_mode
          : null;
    if (!resubmitMode) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Chế độ nộp lại ở node #${i + 1} không hợp lệ.`,
        nodeIndex: i,
      };
    }

    let slaHours: number | null = null;
    if (raw.sla_hours !== undefined && raw.sla_hours !== null) {
      if (
        typeof raw.sla_hours !== "number" ||
        !Number.isSafeInteger(raw.sla_hours) ||
        raw.sla_hours < 1 ||
        raw.sla_hours > 720
      ) {
        return {
          ok: false,
          code: "APPROVAL_INVALID_WORKFLOW",
          message: `SLA (giờ) ở node #${i + 1} phải trong khoảng 1..720.`,
          nodeIndex: i,
        };
      }
      slaHours = raw.sla_hours;
    }

    const assigneeCheck = validateAssigneePolicy(raw.assignee_policy, {
      allowNull: nodeType === "AI_PRECHECK",
    });
    if (!assigneeCheck.ok) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: assigneeCheck.message,
        nodeIndex: i,
      };
    }

    const fallbackCheck = validateAssigneePolicy(raw.fallback_assignee_policy, {
      allowNull: true,
    });
    if (!fallbackCheck.ok) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Fallback ở node #${i + 1}: ${fallbackCheck.message}`,
        nodeIndex: i,
      };
    }

    const runIfCheck = validateRunIfJson(raw.run_if_json);
    if (!runIfCheck.ok) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Điều kiện ở node #${i + 1}: ${runIfCheck.message}`,
        nodeIndex: i,
      };
    }

    const configJson =
      raw.config_json === undefined || raw.config_json === null
        ? null
        : isRecord(raw.config_json)
          ? raw.config_json
          : undefined;
    if (configJson === undefined) {
      return {
        ok: false,
        code: "APPROVAL_INVALID_WORKFLOW",
        message: `Cấu hình mở rộng ở node #${i + 1} không hợp lệ.`,
        nodeIndex: i,
      };
    }

    normalized.push({
      node_key: nodeKey,
      title,
      node_type: nodeType,
      requires_bod_role: requiresBodRole,
      ...(typeof raw.forbid_self_approval === "boolean"
        ? { forbid_self_approval: raw.forbid_self_approval }
        : {}),
      ...(typeof raw.skip_if_requester_is_approver === "boolean"
        ? {
            skip_if_requester_is_approver:
              raw.skip_if_requester_is_approver &&
              !requiresBodRole &&
              (nodeType === "APPROVAL" || nodeType === "REVIEW"),
          }
        : {}),
      consensus_mode: consensusMode,
      resubmit_mode: resubmitMode,
      sla_hours: slaHours,
      assignee_policy: assigneeCheck.value,
      fallback_assignee_policy: fallbackCheck.value,
      run_if_json: runIfCheck.value,
      ...(configJson ? { config_json: configJson } : {}),
    });
  }

  if (options.isSpendingFlow) {
    if (firstBodIndex === -1 || (firstDisburseIndex !== -1 && firstBodIndex > firstDisburseIndex)) {
      return {
        ok: false,
        code: "APPROVAL_SPENDING_REQUIRES_BOD",
        message:
          "Mẫu chi tiêu bắt buộc phải có ít nhất 1 bước BoD duyệt (requires_bod_role) đứng trước bước Chi tiền.",
      };
    }
  }

  return { ok: true, nodes: normalized };
}
