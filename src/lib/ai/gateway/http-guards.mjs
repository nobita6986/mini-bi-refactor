/**
 * Shared HTTP same-origin CSRF guard (pure, testable, NOT server-only).
 *
 * Retained after AI Reports retirement because 33 non-AI API modules across
 * admin, auth, direct-entry, recruitment-locations, and work-reports import
 * `checkSameOriginRequest` from this path. AI worker token and message
 * sanitization helpers were removed with the AI Reports module.
 */

/**
 * CSRF/origin guard: mutation from browser must have Origin matching Host (and scheme) and not cross-site.
 *
 * @param {{
 *   origin: string | null | undefined;
 *   host: string | null | undefined;
 *   secFetchSite: string | null | undefined;
 *   forwardedProto?: string | null;
 *   requestUrl?: string | null;
 *   nodeEnv?: string;
 * }} input
 */
export function checkSameOriginRequest({
  origin,
  host,
  secFetchSite,
  forwardedProto = undefined,
  requestUrl = undefined,
  nodeEnv = undefined,
}) {
  if (typeof secFetchSite === "string" && secFetchSite.toLowerCase() === "cross-site") {
    return { ok: false, code: "CSRF_REJECTED", message: "cross-site request bị chặn" };
  }
  if (typeof origin !== "string" || origin.trim() === "") {
    return { ok: false, code: "CSRF_REJECTED", message: "thiếu Origin" };
  }
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return { ok: false, code: "CSRF_REJECTED", message: "Origin không hợp lệ" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, code: "CSRF_REJECTED", message: "Origin scheme không hợp lệ" };
  }
  if (typeof host !== "string" || host.trim() === "") {
    return { ok: false, code: "CSRF_REJECTED", message: "thiếu Host" };
  }
  const trimmedHost = host.trim();
  if (/[\/\s?#@\\]/.test(trimmedHost)) {
    return { ok: false, code: "CSRF_REJECTED", message: "Host không hợp lệ" };
  }

  let expectedProtocol = null;
  if (typeof forwardedProto === "string" && forwardedProto.trim() !== "") {
    const proto = forwardedProto.split(",")[0].trim().toLowerCase();
    if (proto !== "http" && proto !== "https") {
      return { ok: false, code: "CSRF_REJECTED", message: "X-Forwarded-Proto không hợp lệ" };
    }
    expectedProtocol = `${proto}:`;
  } else if (typeof requestUrl === "string" && requestUrl.trim() !== "") {
    let parsedReq;
    try {
      parsedReq = new URL(requestUrl);
    } catch {
      return { ok: false, code: "CSRF_REJECTED", message: "Request URL không hợp lệ" };
    }
    if (parsedReq.protocol !== "http:" && parsedReq.protocol !== "https:") {
      return { ok: false, code: "CSRF_REJECTED", message: "Request scheme không hợp lệ" };
    }
    expectedProtocol = parsedReq.protocol;
  }

  const isProduction = (nodeEnv ?? process.env.NODE_ENV) === "production";
  if (expectedProtocol !== null) {
    if (parsed.protocol !== expectedProtocol) {
      return { ok: false, code: "CSRF_REJECTED", message: "Origin scheme không khớp request" };
    }
    if (isProduction && expectedProtocol === "https:" && parsed.protocol !== "https:") {
      return { ok: false, code: "CSRF_REJECTED", message: "Origin phải dùng HTTPS trong production" };
    }
  } else if (isProduction && parsed.protocol !== "https:") {
    return { ok: false, code: "CSRF_REJECTED", message: "Origin phải dùng HTTPS trong production" };
  }

  const effectiveScheme = expectedProtocol ?? parsed.protocol;
  let expectedUrl;
  try {
    expectedUrl = new URL(`${effectiveScheme}//${trimmedHost}`);
  } catch {
    return { ok: false, code: "CSRF_REJECTED", message: "Host không hợp lệ" };
  }
  if (parsed.origin !== expectedUrl.origin || parsed.host !== expectedUrl.host) {
    return { ok: false, code: "CSRF_REJECTED", message: "Origin không khớp host" };
  }
  return { ok: true };
}
