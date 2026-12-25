import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type { ProjectHubActorRef, ProjectHubRpc } from "./project-hub-repository.ts";
import {
  projectProjectHubMediaOverview,
  projectProjectMediaAlbumSummary,
  projectProjectMediaDeleteAlbumRpcResult,
  projectProjectMediaDeletePhotoRpcResult,
  projectProjectMediaPhoto,
  projectProjectMediaPhotoMeta,
  projectProjectMediaRegisterPhotoResult,
  projectPublicJobProjectMedia,
  projectPublicProjectPhotoMeta,
  type CreateMediaAlbumBody,
  type DeleteMediaAlbumBody,
  type ProjectHubMediaOverview,
  type ProjectMediaAlbumSummary,
  type ProjectMediaDeleteAlbumRpcResult,
  type ProjectMediaDeletePhotoRpcResult,
  type ProjectMediaErrorCode,
  type ProjectMediaManageAssertion,
  type ProjectMediaPhoto,
  type ProjectMediaPhotoMeta,
  type ProjectMediaRegisterPhotoResult,
  type PublicJobProjectMedia,
  type PublicProjectPhotoMeta,
  type UpdateMediaAlbumBody,
  type UpdateMediaPhotoPatch,
} from "./project-hub-media-contract.ts";

export type ProjectMediaOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ProjectMediaErrorCode };

export type RegisterMediaPhotoInput = ProjectHubActorRef & {
  project_id: string;
  photo_id: string;
  album_id: string | null;
  new_album_title: string | null;
  new_album_is_public: boolean | null;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
  sha256: string;
  caption: string | null;
  is_cover: boolean;
};

export type ProjectHubMediaRepository = {
  assertManageMedia(
    input: ProjectHubActorRef & { project_id: string },
  ): Promise<ProjectMediaOutcome<ProjectMediaManageAssertion>>;
  listMedia(
    input: ProjectHubActorRef & { project_id: string },
  ): Promise<ProjectMediaOutcome<ProjectHubMediaOverview>>;
  createAlbum(
    input: ProjectHubActorRef & { project_id: string } & CreateMediaAlbumBody,
  ): Promise<ProjectMediaOutcome<ProjectMediaAlbumSummary>>;
  updateAlbum(
    input: ProjectHubActorRef & { project_id: string; album_id: string } & UpdateMediaAlbumBody,
  ): Promise<ProjectMediaOutcome<ProjectMediaAlbumSummary>>;
  deleteAlbum(
    input: ProjectHubActorRef & { project_id: string; album_id: string } & DeleteMediaAlbumBody,
  ): Promise<ProjectMediaOutcome<ProjectMediaDeleteAlbumRpcResult>>;
  registerPhoto(
    input: RegisterMediaPhotoInput,
  ): Promise<ProjectMediaOutcome<ProjectMediaRegisterPhotoResult>>;
  updatePhoto(
    input: ProjectHubActorRef & {
      project_id: string;
      photo_id: string;
      patch: UpdateMediaPhotoPatch;
    },
  ): Promise<ProjectMediaOutcome<ProjectMediaPhoto>>;
  deletePhoto(
    input: ProjectHubActorRef & { project_id: string; photo_id: string },
  ): Promise<ProjectMediaOutcome<ProjectMediaDeletePhotoRpcResult>>;
  getPhotoMeta(
    input: ProjectHubActorRef & { project_id: string; photo_id: string },
  ): Promise<ProjectMediaOutcome<ProjectMediaPhotoMeta | null>>;
  getPublicMediaBySlug(
    slugOrCode: string,
  ): Promise<ProjectMediaOutcome<PublicJobProjectMedia | null>>;
  getPublicPhotoMeta(
    photoId: string,
  ): Promise<ProjectMediaOutcome<PublicProjectPhotoMeta | null>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, ProjectMediaErrorCode]> = [
  ["PROJECT_HUB_FORBIDDEN", "PROJECT_HUB_FORBIDDEN"],
  ["PROJECT_MEDIA_DENIED", "PROJECT_MEDIA_DENIED"],
  ["PROJECT_ADMIN_DENIED", "PROJECT_MEDIA_DENIED"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["PROJECT_MEDIA_ALBUM_NOT_FOUND", "PROJECT_MEDIA_ALBUM_NOT_FOUND"],
  ["PROJECT_MEDIA_PHOTO_NOT_FOUND", "PROJECT_MEDIA_PHOTO_NOT_FOUND"],
  ["PROJECT_NOT_FOUND", "PROJECT_NOT_FOUND"],
  ["PROJECT_MEDIA_ALBUM_TITLE_EXISTS", "PROJECT_MEDIA_ALBUM_TITLE_EXISTS"],
  ["PROJECT_MEDIA_ALBUM_NOT_EMPTY", "PROJECT_MEDIA_ALBUM_NOT_EMPTY"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["PROJECT_MEDIA_FILE_INVALID", "PROJECT_MEDIA_FILE_INVALID"],
  ["PROJECT_INPUT_INVALID", "PROJECT_INPUT_INVALID"],
];

export function classifyProjectMediaError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): ProjectMediaErrorCode {
  if (!error || typeof error !== "object") return "PROJECT_UNAVAILABLE";

  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (message.length > 0) {
    for (const [token, mapped] of MESSAGE_TOKENS) {
      if (message.includes(token)) return mapped;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "PT403") return "PROJECT_HUB_FORBIDDEN";
  if (sqlstate === "42501") return "PROJECT_MEDIA_DENIED";
  if (sqlstate === "P0002") return "PROJECT_NOT_FOUND";
  if (sqlstate === "23505") return "PROJECT_MEDIA_ALBUM_TITLE_EXISTS";
  if (sqlstate === "40001" || sqlstate === "PT409") return "VERSION_CONFLICT";
  if (sqlstate === "22023" || sqlstate === "23514" || sqlstate === "23503") {
    return "PROJECT_INPUT_INVALID";
  }

  return "PROJECT_UNAVAILABLE";
}

function serviceRoleRpc(): ProjectHubRpc {
  return async (name, args) => {
    const client = createServiceSupabaseClient({
      fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
    });
    const { data, error } = await client.rpc(name, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

export function createProjectHubMediaRepository(
  rpc?: ProjectHubRpc,
): ProjectHubMediaRepository {
  const callRpc = rpc ?? serviceRoleRpc();

  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<ProjectMediaOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        return { ok: false, code: classifyProjectMediaError(error) };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "PROJECT_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "PROJECT_UNAVAILABLE" };
    }
  }

  async function callNullable<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<ProjectMediaOutcome<T | null>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        return { ok: false, code: classifyProjectMediaError(error) };
      }
      if (data === null) {
        return { ok: true, data: null };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "PROJECT_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "PROJECT_UNAVAILABLE" };
    }
  }

  return {
    assertManageMedia(input) {
      return call(
        "project_hub_assert_manage_media_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
        },
        (raw): ProjectMediaManageAssertion | null => {
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
          const record = raw as Record<string, unknown>;
          if (
            typeof record.project_id !== "string" ||
            record.project_id.trim() === "" ||
            record.can_manage_media !== true
          ) {
            return null;
          }
          return { project_id: record.project_id.trim(), can_manage_media: true };
        },
      );
    },

    listMedia(input) {
      return call(
        "project_hub_list_media_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
        },
        projectProjectHubMediaOverview,
      );
    },

    createAlbum(input) {
      return call(
        "project_hub_create_media_album_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_title: input.title,
          p_description: input.description,
          p_is_public: input.is_public,
          p_sort_order: input.sort_order,
        },
        projectProjectMediaAlbumSummary,
      );
    },

    updateAlbum(input) {
      return call(
        "project_hub_update_media_album_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_album_id: input.album_id,
          p_expected_version: input.expected_version,
          p_patch: input.patch,
        },
        projectProjectMediaAlbumSummary,
      );
    },

    deleteAlbum(input) {
      return call(
        "project_hub_delete_media_album_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_album_id: input.album_id,
          p_expected_version: input.expected_version,
          p_mode: input.mode,
          p_target_album_id: input.target_album_id,
        },
        projectProjectMediaDeleteAlbumRpcResult,
      );
    },

    registerPhoto(input) {
      return call(
        "project_hub_register_media_photo_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_photo_id: input.photo_id,
          p_album_id: input.album_id,
          p_new_album_title: input.new_album_title,
          p_new_album_is_public: input.new_album_is_public,
          p_storage_key: input.storage_key,
          p_mime_type: input.mime_type,
          p_byte_size: input.byte_size,
          p_width: input.width,
          p_height: input.height,
          p_sha256: input.sha256,
          p_caption: input.caption,
          p_is_cover: input.is_cover,
        },
        projectProjectMediaRegisterPhotoResult,
      );
    },

    updatePhoto(input) {
      return call(
        "project_hub_update_media_photo_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_photo_id: input.photo_id,
          p_patch: input.patch,
        },
        projectProjectMediaPhoto,
      );
    },

    deletePhoto(input) {
      return call(
        "project_hub_delete_media_photo_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_photo_id: input.photo_id,
        },
        projectProjectMediaDeletePhotoRpcResult,
      );
    },

    getPhotoMeta(input) {
      return callNullable(
        "project_hub_get_media_photo_meta_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_photo_id: input.photo_id,
        },
        projectProjectMediaPhotoMeta,
      );
    },

    getPublicMediaBySlug(slugOrCode) {
      return callNullable(
        "public_jobs_get_project_media_by_slug_v1",
        { p_slug_or_code: slugOrCode },
        projectPublicJobProjectMedia,
      );
    },

    getPublicPhotoMeta(photoId) {
      return callNullable(
        "public_jobs_get_public_photo_meta_v1",
        { p_photo_id: photoId },
        projectPublicProjectPhotoMeta,
      );
    },
  };
}
