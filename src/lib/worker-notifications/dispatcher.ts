import "server-only";

import { resolveCanonicalPublicJobOrigin } from "../portal/host.ts";
import { scrubPushPreview } from "../push/push-contract.ts";
import {
  dispatchGenericPushMessages,
  resolveVieclamApnsTopic,
  type DispatchGenericPushDependencies,
  type GenericAndroidPushMessage,
  type GenericIosPushMessage,
  type SinglePushDeliveryOutcome,
} from "../push/push-sender.ts";
import {
  WORKER_NOTIF_CHANNELS,
  WORKER_NOTIF_CHUNK_SIZE,
  isVietnamQuietHours,
  type WorkerNotificationCampaignDto,
} from "./contract.ts";
import {
  createWorkerNotificationsRepository,
  type DeliveryChunkDevice,
  type PersonalPushTarget,
  type TestDeviceRow,
  type WorkerNotificationsRepository,
} from "./repository.ts";

export type WorkerNotifDispatcherDependencies = {
  repository?: WorkerNotificationsRepository;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: DispatchGenericPushDependencies["apnsTransport"];
  now?: () => number;
  timeoutMs?: number;
  chunkSize?: number;
};

export type DispatchCampaignSummary = {
  campaign_id: string;
  chunks_processed: number;
  attempted: number;
  sent: number;
  failed: number;
  deactivated: number;
  deferred_quiet_hours: boolean;
};

function resolveAbsoluteMediaUrl(
  rawUrl: string | null | undefined,
  env: NodeJS.ProcessEnv,
): string {
  if (!rawUrl || !rawUrl.trim()) return "";
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) {
    const origin = resolveCanonicalPublicJobOrigin(env.PUBLIC_JOBS_CANONICAL_HOST);
    return `${origin}${trimmed}`;
  }
  return "";
}

export function buildCampaignPushMessages(input: {
  campaign: Pick<
    WorkerNotificationCampaignDto,
    "campaign_id" | "title" | "body" | "category" | "image_url" | "cta_label" | "deep_link_path"
  >;
  devices: Array<Pick<DeliveryChunkDevice, "platform" | "push_token" | "apns_environment">>;
  env: NodeJS.ProcessEnv;
  isTest?: boolean;
}): {
  androidMessages: GenericAndroidPushMessage[];
  iosMessages: GenericIosPushMessage[];
} {
  const apnsTopic = resolveVieclamApnsTopic(input.env);
  const publicOrigin = resolveCanonicalPublicJobOrigin(input.env.PUBLIC_JOBS_CANONICAL_HOST);
  const serverHost = publicOrigin.replace(/^https?:\/\//, "");
  const safeTitle = scrubPushPreview(input.campaign.title, 120) || "Thông báo việc làm mới";
  const safeBody = scrubPushPreview(input.campaign.body, 240) || "Mở ứng dụng để xem chi tiết";
  const imageUrl = resolveAbsoluteMediaUrl(input.campaign.image_url, input.env);

  const androidMessages: GenericAndroidPushMessage[] = [];
  const iosMessages: GenericIosPushMessage[] = [];

  for (const dev of input.devices) {
    if (dev.platform === "android_fcm") {
      androidMessages.push({
        token: dev.push_token,
        data: {
          event_type: input.isTest ? "worker_campaign_test" : "worker_campaign_promo",
          channel_id: WORKER_NOTIF_CHANNELS.PROMO,
          title: safeTitle,
          body: safeBody,
          category: input.campaign.category,
          deep_link_path: input.campaign.deep_link_path,
          campaign_id: input.campaign.campaign_id,
          ...(imageUrl ? { image_url: imageUrl } : {}),
          ...(input.campaign.cta_label ? { cta_label: input.campaign.cta_label } : {}),
          server_host: serverHost,
        },
      });
    } else {
      iosMessages.push({
        token: dev.push_token,
        apnsEnvironment: dev.apns_environment,
        apnsTopic,
        body: {
          aps: {
            alert: {
              title: safeTitle,
              body: safeBody,
            },
            sound: "default",
            ...(imageUrl ? { "mutable-content": 1 } : {}),
          },
          event_type: input.isTest ? "worker_campaign_test" : "worker_campaign_promo",
          channel_id: WORKER_NOTIF_CHANNELS.PROMO,
          category: input.campaign.category,
          deep_link_path: input.campaign.deep_link_path,
          campaign_id: input.campaign.campaign_id,
          ...(imageUrl ? { image_url: imageUrl } : {}),
          ...(input.campaign.cta_label ? { cta_label: input.campaign.cta_label } : {}),
          server_host: serverHost,
        },
      });
    }
  }

  return { androidMessages, iosMessages };
}

/**
 * Processes a single campaign in 500-token chunks until no PENDING deliveries remain.
 * Never throws; records per-delivery status and auto-deactivates invalid tokens.
 */
export async function dispatchCampaignDeliveries(
  campaignId: string,
  dependencies: WorkerNotifDispatcherDependencies = {},
): Promise<DispatchCampaignSummary> {
  const summary: DispatchCampaignSummary = {
    campaign_id: campaignId,
    chunks_processed: 0,
    attempted: 0,
    sent: 0,
    failed: 0,
    deactivated: 0,
    deferred_quiet_hours: false,
  };

  try {
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const env = dependencies.env ?? process.env;
    const chunkSize = Math.min(
      WORKER_NOTIF_CHUNK_SIZE,
      Math.max(1, dependencies.chunkSize ?? WORKER_NOTIF_CHUNK_SIZE),
    );
    const maxChunks = 200; // up to 100,000 devices safety ceiling per run

    for (let i = 0; i < maxChunks; i += 1) {
      const claimRes = await repo.claimDeliveryChunk({
        campaign_id: campaignId,
        chunk_size: chunkSize,
      });
      if (!claimRes.ok || claimRes.data.deliveries.length === 0) {
        break;
      }

      const { campaign, deliveries } = claimRes.data;
      summary.chunks_processed += 1;

      const outcomeByToken = new Map<string, SinglePushDeliveryOutcome>();
      const { androidMessages, iosMessages } = buildCampaignPushMessages({
        campaign,
        devices: deliveries,
        env,
      });

      const sendResult = await dispatchGenericPushMessages(
        { androidMessages, iosMessages },
        {
          env,
          fetchImpl: dependencies.fetchImpl,
          apnsTransport: dependencies.apnsTransport,
          now: dependencies.now,
          timeoutMs: dependencies.timeoutMs,
          onDeliveryOutcome: (entry) => {
            outcomeByToken.set(`${entry.platform}:${entry.token}`, entry.outcome);
          },
        },
      );

      const results = deliveries.map((dev) => {
        const outcome = outcomeByToken.get(`${dev.platform}:${dev.push_token}`);
        if (outcome?.ok) {
          return {
            delivery_id: dev.delivery_id,
            status: "SENT" as const,
            provider_status: outcome.status ?? 200,
            error_reason: null,
            push_token: dev.push_token,
          };
        }
        if (outcome?.invalidToken) {
          return {
            delivery_id: dev.delivery_id,
            status: "INVALID_TOKEN" as const,
            provider_status: outcome.status ?? 410,
            error_reason: outcome.reason ?? "INVALID_TOKEN",
            push_token: dev.push_token,
          };
        }
        return {
          delivery_id: dev.delivery_id,
          status: "FAILED" as const,
          provider_status: outcome?.status ?? null,
          error_reason:
            outcome?.reason ??
            (!sendResult.enabled ? "PUSH_NOTIFICATIONS_DISABLED" : "PUSH_PROVIDER_UNCONFIGURED"),
          push_token: dev.push_token,
        };
      });

      const recorded = await repo.recordDeliveryResults({
        campaign_id: campaignId,
        results,
        finalize_if_done: true,
      });

      summary.attempted += deliveries.length;
      summary.sent += results.filter((r) => r.status === "SENT").length;
      summary.failed += results.filter((r) => r.status !== "SENT").length;
      if (recorded.ok) {
        summary.deactivated += recorded.data.deactivated_tokens;
        if (recorded.data.remaining_pending <= 0) {
          break;
        }
      }
    }

    return summary;
  } catch {
    return summary;
  }
}

/**
 * Kicks off background chunk dispatching without blocking the HTTP publish response.
 */
export function scheduleCampaignDispatchInBackground(
  campaignId: string,
  dependencies: WorkerNotifDispatcherDependencies = {},
): void {
  queueMicrotask(() => {
    void dispatchCampaignDeliveries(campaignId, dependencies).catch(() => undefined);
  });
}

/**
 * Sends a test push for a campaign to specific device(s), bypassing quiet hours & frequency cap.
 */
export async function dispatchCampaignTestSend(
  input: {
    campaign: WorkerNotificationCampaignDto;
    devices: TestDeviceRow[];
  },
  dependencies: WorkerNotifDispatcherDependencies = {},
): Promise<{
  enabled: boolean;
  attempted: number;
  sent: number;
  failed: number;
  deactivated: number;
}> {
  const env = dependencies.env ?? process.env;
  const repo = dependencies.repository ?? createWorkerNotificationsRepository();
  const { androidMessages, iosMessages } = buildCampaignPushMessages({
    campaign: input.campaign,
    devices: input.devices,
    env,
    isTest: true,
  });

  return await dispatchGenericPushMessages(
    { androidMessages, iosMessages },
    {
      env,
      fetchImpl: dependencies.fetchImpl,
      apnsTransport: dependencies.apnsTransport,
      now: dependencies.now,
      timeoutMs: dependencies.timeoutMs,
      deactivateTokens: (tokens) => repo.deactivateTokens(tokens),
    },
  );
}

/**
 * Sends personal auto-push notifications immediately (NEVER delayed by quiet hours,
 * NEVER counted toward daily promotional frequency cap).
 */
export async function dispatchPersonalPushTargets(
  targets: PersonalPushTarget[],
  dependencies: WorkerNotifDispatcherDependencies = {},
): Promise<{
  enabled: boolean;
  attempted: number;
  sent: number;
  failed: number;
  deactivated: number;
}> {
  const empty = { enabled: false, attempted: 0, sent: 0, failed: 0, deactivated: 0 };
  if (targets.length === 0) return empty;

  try {
    const env = dependencies.env ?? process.env;
    const repo = dependencies.repository ?? createWorkerNotificationsRepository();
    const apnsTopic = resolveVieclamApnsTopic(env);
    const publicOrigin = resolveCanonicalPublicJobOrigin(env.PUBLIC_JOBS_CANONICAL_HOST);
    const serverHost = publicOrigin.replace(/^https?:\/\//, "");

    let totalAttempted = 0;
    let totalSent = 0;
    let totalFailed = 0;
    let totalDeactivated = 0;
    let enabled = false;

    const chunkSize = Math.min(
      WORKER_NOTIF_CHUNK_SIZE,
      Math.max(1, dependencies.chunkSize ?? WORKER_NOTIF_CHUNK_SIZE),
    );

    for (let offset = 0; offset < targets.length; offset += chunkSize) {
      const slice = targets.slice(offset, offset + chunkSize);
      const androidMessages: GenericAndroidPushMessage[] = [];
      const iosMessages: GenericIosPushMessage[] = [];

      for (const target of slice) {
        const safeTitle = scrubPushPreview(target.title, 120) || "Thông báo mới";
        const safeBody = scrubPushPreview(target.body, 240) || "Bấm để xem chi tiết";

        if (target.platform === "android_fcm") {
          androidMessages.push({
            token: target.push_token,
            data: {
              event_type: target.event_type,
              channel_id: WORKER_NOTIF_CHANNELS.PERSONAL,
              notification_id: target.notification_id,
              title: safeTitle,
              body: safeBody,
              deep_link_path: target.deep_link_path,
              unread_count: String(Math.max(0, Math.trunc(target.unread_count))),
              server_host: serverHost,
            },
          });
        } else {
          iosMessages.push({
            token: target.push_token,
            apnsEnvironment: target.apns_environment,
            apnsTopic,
            body: {
              aps: {
                alert: {
                  title: safeTitle,
                  body: safeBody,
                },
                badge: Math.max(0, Math.trunc(target.unread_count)),
                sound: "default",
                "thread-id": target.event_type,
              },
              event_type: target.event_type,
              channel_id: WORKER_NOTIF_CHANNELS.PERSONAL,
              notification_id: target.notification_id,
              deep_link_path: target.deep_link_path,
              unread_count: Math.max(0, Math.trunc(target.unread_count)),
              server_host: serverHost,
            },
          });
        }
      }

      const res = await dispatchGenericPushMessages(
        { androidMessages, iosMessages },
        {
          env,
          fetchImpl: dependencies.fetchImpl,
          apnsTransport: dependencies.apnsTransport,
          now: dependencies.now,
          timeoutMs: dependencies.timeoutMs,
          deactivateTokens: (tokens) => repo.deactivateTokens(tokens),
        },
      );
      enabled = enabled || res.enabled;
      totalAttempted += res.attempted;
      totalSent += res.sent;
      totalFailed += res.failed;
      totalDeactivated += res.deactivated;
    }

    return {
      enabled,
      attempted: totalAttempted,
      sent: totalSent,
      failed: totalFailed,
      deactivated: totalDeactivated,
    };
  } catch {
    return empty;
  }
}

/**
 * Processes scheduled campaigns whose scheduled_at <= now, respecting quiet hours (21:30-07:30 GMT+7).
 */
export async function processDueScheduledCampaigns(
  dependencies: WorkerNotifDispatcherDependencies = {},
): Promise<{
  skipped_quiet_hours: boolean;
  claimed_count: number;
  dispatched: DispatchCampaignSummary[];
}> {
  const nowMs = dependencies.now?.() ?? Date.now();
  if (isVietnamQuietHours(nowMs)) {
    return { skipped_quiet_hours: true, claimed_count: 0, dispatched: [] };
  }
  const repo = dependencies.repository ?? createWorkerNotificationsRepository();
  const claimed = await repo.claimDueScheduledCampaigns(10);
  if (!claimed.ok || claimed.data.claimed_campaign_ids.length === 0) {
    return { skipped_quiet_hours: false, claimed_count: 0, dispatched: [] };
  }

  const dispatched: DispatchCampaignSummary[] = [];
  for (const campaignId of claimed.data.claimed_campaign_ids) {
    const res = await dispatchCampaignDeliveries(campaignId, dependencies);
    dispatched.push(res);
  }
  return {
    skipped_quiet_hours: false,
    claimed_count: claimed.data.claimed_campaign_ids.length,
    dispatched,
  };
}
