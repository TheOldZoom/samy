import type Client from "@/classes/Client";
import { publicJson } from "../../http/public-response";

export function healthRoute(client: Client, headers: Record<string, string>) {
  return publicJson(
    {
      data: { alive: true, ready: client.isReady() },
      updatedAt: new Date().toISOString(),
    },
    client.isReady() ? 200 : 503,
    headers,
  );
}
