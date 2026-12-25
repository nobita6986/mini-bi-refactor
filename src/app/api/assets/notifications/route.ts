import {
  handleListAssetNotifications,
  handleMarkAssetNotificationsRead,
} from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleListAssetNotifications(request, createDefaultAssetApiDependencies());
}

export async function POST(request: Request) {
  return handleMarkAssetNotificationsRead(request, createDefaultAssetApiDependencies());
}
