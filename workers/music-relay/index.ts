import { z } from "zod";
import {
  boundedJson,
  connectionInput,
  MusicError,
  musicOperation,
} from "../../src/music/protocol";
import { readProvider } from "../../src/music/providers";
import { artworkLink, isArtworkRequest, serveArtwork } from "./artwork";

interface Env {
  MUSIC_RELAY_SECRET?: string;
}

const requestSchema = z.object({
  connection: connectionInput,
  request: musicOperation,
});

async function authorized(request: Request, secret: string) {
  const header = request.headers.get("Authorization") ?? "";
  const encode = new TextEncoder();
  const [provided, expected] = await Promise.all(
    [header, `Bearer ${secret}`].map(
      async (value) =>
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", encode.encode(value)),
        ),
    ),
  );
  // The Workers runtime supplies the comparison primitive.
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  };
  return subtle.timingSafeEqual(provided!, expected!);
}

export default {
  async fetch(request: Request, env: Env) {
    function reply(body: unknown, status: number) {
      return Response.json(body, {
        status,
        headers: { "Cache-Control": "no-store" },
      });
    }
    const url = new URL(request.url);
    const secret = env.MUSIC_RELAY_SECRET;
    if (isArtworkRequest(url)) {
      if (!secret || secret.length < 32)
        return reply({ error: "Not found" }, 404);
      return serveArtwork(request, url, secret);
    }
    if (url.pathname !== "/v1/music" || url.search || request.method !== "POST")
      return reply({ error: "Not found" }, 404);
    if (!secret || secret.length < 32)
      return reply({ error: "Music relay is unavailable" }, 503);
    if (!(await authorized(request, secret)))
      return reply({ error: "Unauthorized" }, 401);
    let parsed;
    try {
      parsed = requestSchema.safeParse(await boundedJson(request, 8192));
    } catch {
      return reply({ error: "Invalid music request" }, 400);
    }
    if (!parsed.success) return reply({ error: "Invalid music request" }, 400);
    try {
      return reply(
        {
          data: await readProvider(
            parsed.data.connection,
            parsed.data.request,
            true,
            (base, path) => artworkLink(url.origin, secret, base, path),
          ),
        },
        200,
      );
    } catch (error) {
      return error instanceof MusicError
        ? reply({ error: error.message }, error.status)
        : reply({ error: "Music provider is unavailable" }, 502);
    }
  },
};
