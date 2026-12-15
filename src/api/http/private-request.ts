import { timingSafeEqual } from "node:crypto";
import type { Body } from "./private-response";

export function authorizePrivateRequest(
  request: Request,
): Response | undefined {
  const secret = process.env.WEBSITE_API_SECRET;
  if (!secret) return;
  if (secret.length < 24)
    return Response.json(
      {
        error: {
          message: "Private API secret must contain at least 24 characters",
        },
      },
      { status: 503 },
    );
  const token =
    request.headers.get("authorization")?.replace(/^Bearer /i, "") || "";
  const a = Buffer.from(token),
    b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    return Response.json(
      { error: { message: "Unauthorized" } },
      { status: 401 },
    );
}

export async function readPrivateBody(
  request: Request,
): Promise<Body | Response> {
  let body: Body = {};
  if (request.method !== "GET") {
    const raw = await request.text();
    if (raw.length > 100_000)
      return Response.json(
        { error: { message: "Request too large" } },
        { status: 413 },
      );
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error();
      body = parsed as Body;
    } catch {
      return Response.json(
        { error: { message: "Invalid JSON" } },
        { status: 400 },
      );
    }
  }
  return body;
}
