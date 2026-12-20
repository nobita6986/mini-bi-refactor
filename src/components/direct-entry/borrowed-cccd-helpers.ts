export const BORROWED_CCCD_HELPER_NOTE =
  "Giữ nguyên tên thật của NLĐ ở mục trên; nhập họ tên & số CCCD 12 số của người cho mượn để hệ thống tự khớp công/lương dự án.";

const BORROWED_CCCD_12_RE = /^[0-9]{12}$/;
const BORROWED_HOLDER_NAME_MAX = 256;

export type BorrowedCccdFormFields = {
  isBorrowedId: boolean;
  holderFullName: string;
  holderCccd: string;
};

export type BorrowedCccdValidationResult =
  | {
      ok: true;
      is_borrowed_id: false;
      borrowed_holder_full_name: null;
      borrowed_holder_cccd: null;
    }
  | {
      ok: true;
      is_borrowed_id: true;
      borrowed_holder_full_name: string;
      borrowed_holder_cccd: string;
    }
  | {
      ok: false;
      field: "name" | "cccd";
      message: string;
    };

export function normalizeBorrowedHolderCccdInput(raw: string): string {
  return raw.replace(/[\s.-]+/g, "");
}

export function maskBorrowedCccd(cccd: string | null | undefined): string | null {
  if (typeof cccd !== "string") return null;
  const cleaned = normalizeBorrowedHolderCccdInput(cccd.trim());
  if (!BORROWED_CCCD_12_RE.test(cleaned)) return null;
  return `***${cleaned.slice(-4)}`;
}

export function formatBorrowedCccdBadge(
  holderFullName: string | null | undefined,
  maskedCccd: string | null | undefined,
  fullCccd?: string | null | undefined,
): string {
  const name = typeof holderFullName === "string" && holderFullName.trim() !== ""
    ? holderFullName.trim()
    : "Chưa rõ";
  const masked =
    typeof maskedCccd === "string" && maskedCccd.trim() !== ""
      ? maskedCccd.trim()
      : maskBorrowedCccd(fullCccd);
  return masked ? `Mượn CCCD: ${name} (${masked})` : `Mượn CCCD: ${name}`;
}

export function validateBorrowedCccdFields(
  input: BorrowedCccdFormFields,
): BorrowedCccdValidationResult {
  if (!input.isBorrowedId) {
    return {
      ok: true,
      is_borrowed_id: false,
      borrowed_holder_full_name: null,
      borrowed_holder_cccd: null,
    };
  }
  const normalizedName = input.holderFullName.normalize("NFC").trim().replace(/\s+/g, " ");
  if (normalizedName.length === 0) {
    return {
      ok: false,
      field: "name",
      message: "Vui lòng nhập Họ tên người cho mượn CCCD.",
    };
  }
  if (normalizedName.length > BORROWED_HOLDER_NAME_MAX) {
    return {
      ok: false,
      field: "name",
      message: "Họ tên người cho mượn CCCD không được vượt quá 256 ký tự.",
    };
  }
  const cleanedCccd = normalizeBorrowedHolderCccdInput(input.holderCccd.trim());
  if (!BORROWED_CCCD_12_RE.test(cleanedCccd) || cleanedCccd === "000000000000") {
    return {
      ok: false,
      field: "cccd",
      message: "Số CCCD người cho mượn phải gồm đúng 12 chữ số hợp lệ (giữ nguyên số 0 ở đầu).",
    };
  }
  return {
    ok: true,
    is_borrowed_id: true,
    borrowed_holder_full_name: normalizedName,
    borrowed_holder_cccd: cleanedCccd,
  };
}
