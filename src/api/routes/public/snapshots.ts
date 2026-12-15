import { publicJson } from "../../http/public-response";
import type { createSnapshotReader } from "../../services/snapshot";

export const snapshotRoutes = [
  ["/api/v1/stats", "stats"],
  ["/api/v1/status", "status"],
  ["/api/v1/servers/popular", "servers"],
  ["/api/v1/commands/popular", "popular"],
] as const;

export async function snapshotRoute(
  key: (typeof snapshotRoutes)[number][1],
  refresh: ReturnType<typeof createSnapshotReader>,
  headers: Record<string, string>,
) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const data = await Promise.race([
    refresh(),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Request timeout")), 5000);
    }),
  ]);
  if (timeout) clearTimeout(timeout);
  return publicJson(
    { data: data[key], updatedAt: data.updatedAt },
    200,
    headers,
  );
}
