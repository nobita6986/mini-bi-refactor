import {
  extractClientIp,
  type QuickApplyRateLimiter,
} from "./apply-rate-limit.ts";
import {
  QUICK_APPLY_BODY_MAX_BYTES,
  jobLookupKey,
  parseQuickApplyBody,
  type QuickApplyResult,
} from "./jobs-contract.ts";
import { portalJson } from "./response.ts";

export type PublicJobApplyOutcome =
  | { ok: true; data: QuickApplyResult }
  | {
      ok: false;
      status: 400 | 404 | 409 | 422 | 503;
      code: string;
    };

export type PublicJobApplyDependencies = {
  rateLimiter: QuickApplyRateLimiter;
  submit(input: {
    slug: string;
    applicant_name: string;
    applicant_phone: string;
    idempotency_key: string;
  }): Promise<PublicJobApplyOutcome>;
};

async function readBoundedQuickApplyJson(
  request: Request,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413; code: "INVALID_JSON" | "REQUEST_BODY_TOO_LARGE" }
> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, status: 400, code: "INVALID_JSON" };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, status: 400, code: "INVALID_JSON" };
    }
    if (parsedLength > QUICK_APPLY_BODY_MAX_BYTES) {
      return { ok: false, status: 413, code: "REQUEST_BODY_TOO_LARGE" };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > QUICK_APPLY_BODY_MAX_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, code: "REQUEST_BODY_TOO_LARGE" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }
}

export async function handlePublicJobApply(
  request: Request,
  rawSlug: string,
  dependencies: PublicJobApplyDependencies,
): Promise<Response> {
  const slug = typeof rawSlug === "string" ? rawSlug.trim().toLowerCase() : "";
  if (slug.length === 0 || slug.length > 120 || !jobLookupKey.test(slug)) {
    return portalJson({ code: "APPLICATION_JOB_UNAVAILABLE" }, 404);
  }

  const body = await readBoundedQuickApplyJson(request);
  if (!body.ok) {
    return portalJson({ code: body.code }, body.status);
  }

  const parsed = parseQuickApplyBody(
    body.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) {
    return portalJson(
      parsed.field ? { code: parsed.code, field: parsed.field } : { code: parsed.code },
      parsed.status,
    );
  }

  const clientIp = extractClientIp(request);
  const limitDecision = dependencies.rateLimiter.check({
    ip: clientIp,
    slug,
    phone: parsed.value.applicant_phone,
    idempotencyKey: parsed.value.idempotency_key,
  });
  if (!limitDecision.allowed) {
    return Response.json(
      {
        code: "RATE_LIMITED",
        retry_after_seconds: limitDecision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Retry-After": String(limitDecision.retryAfterSeconds),
        },
      },
    );
  }

  try {
    const result = await dependencies.submit({
      slug,
      applicant_name: parsed.value.applicant_name,
      applicant_phone: parsed.value.applicant_phone,
      idempotency_key: parsed.value.idempotency_key,
    });
    if (!result.ok) {
      return portalJson({ code: result.code }, result.status);
    }

    dependencies.rateLimiter.recordAccepted({
      ip: clientIp,
      slug,
      idempotencyKey: parsed.value.idempotency_key,
    });

    return portalJson(
      {
        schema_version: 1,
        data: {
          status: result.data.status,
          application_id: result.data.application_id,
          submitted_at: result.data.submitted_at,
          idempotent_replay: result.data.idempotent_replay,
        },
      },
      result.data.idempotent_replay ? 200 : 201,
    );
  } catch {
    return portalJson({ code: "PUBLIC_JOBS_UNAVAILABLE" }, 503);
  }
}
