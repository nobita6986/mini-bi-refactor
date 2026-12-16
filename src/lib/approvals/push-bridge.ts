import "server-only";

import { scrubPushPreview } from "../push/push-contract.ts";
import { createPushRepository, type PushRepository } from "../push/push-repository.ts";
import {
  dispatchGenericPushMessages,
  resolvePushServerHost,
  type DispatchGenericPushDependencies,
  type DispatchCrmInboxPushResult,
  type GenericAndroidPushMessage,
  type GenericIosPushMessage,
} from "../push/push-sender.ts";
import type { ApprovalRepository } from "./repository.ts";

export type DispatchApprovalTaskPushInput = {
  request_id: string;
  request_code: string;
  title: string;
  current_node_title: string | null;
  assignee_app_user_ids: string[];
};

export type ApprovalPushBridgeDependencies = {
  approvalRepository: Pick<ApprovalRepository, "resolvePushTargets">;
  pushRepository?: Pick<PushRepository, "deactivatePushTokens">;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: DispatchGenericPushDependencies["apnsTransport"];
  now?: () => number;
  timeoutMs?: number;
};

/**
 * Best-effort, fail-open push bridge when an Approval Hub workflow creates
 * new pending tasks for approvers/reviewers/accountants.
 */
export async function dispatchApprovalTaskPush(
  input: DispatchApprovalTaskPushInput,
  dependencies: ApprovalPushBridgeDependencies,
): Promise<DispatchCrmInboxPushResult> {
  const empty: DispatchCrmInboxPushResult = {
    enabled: false,
    attempted: 0,
    sent: 0,
    failed: 0,
    deactivated: 0,
  };

  try {
    const uniqueAssignees = Array.from(
      new Set(input.assignee_app_user_ids.map((id) => id.trim()).filter(Boolean)),
    );
    if (uniqueAssignees.length === 0) return empty;

    const env = dependencies.env ?? process.env;
    if ((env.PUSH_NOTIFICATIONS_ENABLED ?? "").trim() !== "true") {
      return empty;
    }

    const targetsRes = await dependencies.approvalRepository.resolvePushTargets(uniqueAssignees);
    if (!targetsRes.ok || targetsRes.data.length === 0) {
      return { ...empty, enabled: true };
    }

    const serverHost = resolvePushServerHost(env);
    const safeTitle = scrubPushPreview(input.title, 100) || "Phiếu chờ duyệt mới";
    const safeNode = scrubPushPreview(input.current_node_title ?? "", 80) || "Cần xử lý";
    const deepLinkPath = `/approvals?tab=ACTION_REQUIRED`;

    const androidMessages: GenericAndroidPushMessage[] = [];
    const iosMessages: GenericIosPushMessage[] = [];

    for (const target of targetsRes.data) {
      if (target.platform === "android_fcm") {
        androidMessages.push({
          token: target.push_token,
          data: {
            event_type: "approval_task_assigned",
            request_id: input.request_id,
            request_code: input.request_code,
            title: safeTitle,
            node_title: safeNode,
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
                title: `Phê duyệt ${input.request_code}`,
                subtitle: safeNode,
                body: safeTitle,
              },
              sound: "default",
              "thread-id": input.request_id,
            },
            event_type: "approval_task_assigned",
            request_id: input.request_id,
            request_code: input.request_code,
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
