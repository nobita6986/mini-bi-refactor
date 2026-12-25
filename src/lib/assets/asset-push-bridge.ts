import "server-only";

import { createApprovalRepository, type ApprovalRepository } from "../approvals/repository.ts";
import { scrubPushPreview } from "../push/push-contract.ts";
import { createPushRepository, type PushRepository } from "../push/push-repository.ts";
import {
  dispatchGenericPushMessages,
  resolvePushServerHost,
  type DispatchCrmInboxPushResult,
  type DispatchGenericPushDependencies,
  type GenericAndroidPushMessage,
  type GenericIosPushMessage,
} from "../push/push-sender.ts";

export type DispatchAssetNotificationPushInput = {
  event_type: "asset_handover_pending" | "asset_handover_acknowledged";
  recipient_app_user_id: string;
  asset_id: string;
  holding_id?: string | null;
  asset_code: string;
  title: string;
  body: string;
  deep_link_path: string;
};

export type AssetPushBridgeDependencies = {
  approvalRepository?: Pick<ApprovalRepository, "resolvePushTargets">;
  pushRepository?: Pick<PushRepository, "deactivatePushTokens">;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: DispatchGenericPushDependencies["apnsTransport"];
  now?: () => number;
  timeoutMs?: number;
};

/**
 * Best-effort, fail-open push bridge for Asset Handover & Acknowledgement notifications.
 * Never throws or blocks the core DB mutation.
 */
export async function dispatchAssetNotificationPush(
  input: DispatchAssetNotificationPushInput,
  dependencies: AssetPushBridgeDependencies = {},
): Promise<DispatchCrmInboxPushResult> {
  const empty: DispatchCrmInboxPushResult = {
    enabled: false,
    attempted: 0,
    sent: 0,
    failed: 0,
    deactivated: 0,
  };

  try {
    const recipient = input.recipient_app_user_id.trim();
    if (!recipient) return empty;

    const env = dependencies.env ?? process.env;
    if ((env.PUSH_NOTIFICATIONS_ENABLED ?? "").trim() !== "true") {
      return empty;
    }

    const approvalRepo = dependencies.approvalRepository ?? createApprovalRepository();
    const targetsRes = await approvalRepo.resolvePushTargets([recipient]);
    if (!targetsRes.ok || targetsRes.data.length === 0) {
      return { ...empty, enabled: true };
    }

    const serverHost = resolvePushServerHost(env);
    const safeTitle = scrubPushPreview(input.title, 100) || "Thông báo tài sản";
    const safeBody = scrubPushPreview(input.body, 140) || "Vui lòng kiểm tra trên hệ thống BI";
    const deepLinkPath = input.deep_link_path.startsWith("/")
      ? input.deep_link_path
      : "/assets?tab=my-holdings";

    const androidMessages: GenericAndroidPushMessage[] = [];
    const iosMessages: GenericIosPushMessage[] = [];

    for (const target of targetsRes.data) {
      if (target.platform === "android_fcm") {
        androidMessages.push({
          token: target.push_token,
          data: {
            event_type: input.event_type,
            asset_id: input.asset_id,
            asset_code: input.asset_code,
            ...(input.holding_id ? { holding_id: input.holding_id } : {}),
            title: safeTitle,
            body: safeBody,
            deep_link_path: deepLinkPath,
            server_host: serverHost,
          },
        });
      } else {
        iosMessages.push({
          token: target.push_token,
          apnsEnvironment: target.apns_environment,
          body: {
            aps: {
              alert: {
                title: safeTitle,
                body: safeBody,
              },
              sound: "default",
              "thread-id": input.asset_id,
            },
            event_type: input.event_type,
            asset_id: input.asset_id,
            asset_code: input.asset_code,
            ...(input.holding_id ? { holding_id: input.holding_id } : {}),
            deep_link_path: deepLinkPath,
            server_host: serverHost,
          },
        });
      }
    }

    const pushRepo = dependencies.pushRepository ?? createPushRepository();
    return await dispatchGenericPushMessages(
      { androidMessages, iosMessages },
      {
        env,
        fetchImpl: dependencies.fetchImpl,
        apnsTransport: dependencies.apnsTransport,
        now: dependencies.now,
        timeoutMs: dependencies.timeoutMs,
        deactivateTokens: (tokens) => pushRepo.deactivatePushTokens(tokens),
      },
    );
  } catch {
    return empty;
  }
}
