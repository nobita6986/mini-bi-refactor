const SAFE_TEL_INPUT_PATTERN = /^\+?[0-9 \t.\-()\u00A0]+$/;

export function toSafeTelHref(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!SAFE_TEL_INPUT_PATTERN.test(trimmed)) return null;
  const hasLeadingPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^0-9]/g, "");
  if (digits.length < 6 || digits.length > 15) return null;
  return `tel:${hasLeadingPlus ? "+" : ""}${digits}`;
}

export function formatPublicJobContactLabel(
  name: string | null | undefined,
  role: string | null | undefined,
): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (role === "PROJECT_MANAGER") {
    return trimmed ? `QLDA · ${trimmed}` : "QLDA";
  }
  if (role === "POSTER") {
    return trimmed || "Người đăng tin";
  }
  return trimmed || "Liên hệ";
}
