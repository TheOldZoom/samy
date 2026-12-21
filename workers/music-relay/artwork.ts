import { z } from "zod";
import { normalizeBase } from "../../src/music/protocol";
import { relayHeaders } from "../../src/music/providers";

const koitoImagePath =
  /^\/(?:image\/[\da-f-]{36}\/(?:64x64|128x128|300x300|640x640)\.webp|images\/(?:small|medium)\/[\da-f-]{36})$/i;
const artworkPath = "/v1/artwork/";
const linkLifetime = 30 * 24 * 60 * 60 * 1000;
const maxImageBytes = 512 * 1024;
const imageTypes = new Set(["image/webp", "image/png", "image/jpeg"]);
const utf8 = new TextEncoder();
const linkSchema = z.object({
  base: z.string().max(300),
  path: z.string().regex(koitoImagePath),
  expires: z.number().int(),
});

async function artworkKey(secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: utf8.encode("samy-music-relay"),
      info: utf8.encode("koito-artwork-link-v1"),
    },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function artworkLink(
  origin: string,
  secret: string,
  base: string,
  path: string,
) {
  if (
    !koitoImagePath.test(path) ||
    path.includes("00000000-0000-0000-0000-000000000000")
  )
    return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf8.encode(origin) },
      await artworkKey(secret),
      utf8.encode(
        JSON.stringify({ base, path, expires: Date.now() + linkLifetime }),
      ),
    ),
  );
  const token = btoa(String.fromCharCode(...iv, ...cipher))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return origin + artworkPath + token;
}

function missing() {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}

export function isArtworkRequest(url: URL) {
  return url.pathname.startsWith(artworkPath);
}

export async function serveArtwork(request: Request, url: URL, secret: string) {
  const token = url.pathname.slice(artworkPath.length);
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    url.search ||
    !/^[A-Za-z0-9_-]{39,900}$/.test(token)
  )
    return missing();
  try {
    const binary = atob(token.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, 12),
        additionalData: utf8.encode(url.origin),
      },
      await artworkKey(secret),
      bytes.subarray(12),
    );
    const { base, path, expires } = linkSchema.parse(
      JSON.parse(new TextDecoder().decode(plain)),
    );
    if (expires <= Date.now() || normalizeBase("koito", base) !== base)
      return missing();

    const response = await fetch(new URL(base + path), {
      method: request.method,
      redirect: "manual",
      headers: relayHeaders("image/webp, image/png, image/jpeg"),
      signal: AbortSignal.timeout(4_000),
    });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (
      !response.ok ||
      !type ||
      !imageTypes.has(type) ||
      Number(response.headers.get("content-length")) > maxImageBytes
    ) {
      void response.body?.cancel().catch(() => {});
      return missing();
    }

    const headers = {
      "Content-Type": type,
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    if (request.method === "HEAD") return new Response(null, { headers });
    if (!response.body) return missing();

    const reader = response.body.getReader();
    const image = new Uint8Array(maxImageBytes);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.byteLength > image.byteLength) {
          void reader.cancel().catch(() => {});
          return missing();
        }
        image.set(value, length);
        length += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (!length) return missing();
    return new Response(image.subarray(0, length), { headers });
  } catch {
    return missing();
  }
}
