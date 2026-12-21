import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import prisma from "@/libs/Prisma";
import type { MusicProfile } from "@/libs/prisma/client";
import {
  connectionInput,
  MusicError,
  providerSchema,
  type Connection,
} from "./protocol";
import { musicRequest } from "./relay";
import { previewMusicTemplate, validateMusicTemplate } from "./template";

const disconnected = {
  provider: null,
  base: null,
  account: null,
  credential: null,
  share: false,
};

function configurationKey() {
  const configured = process.env.MUSIC_ENCRYPTION_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(configured))
    throw new MusicError(503, "Music credential storage is unavailable");
  return Buffer.from(configured, "hex");
}

function associatedData(userId: string, connection: Omit<Connection, "key">) {
  return Buffer.from(
    JSON.stringify([
      userId,
      connection.provider,
      connection.base,
      connection.account,
    ]),
  );
}

function encrypt(userId: string, connection: Connection) {
  if (!connection.key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", configurationKey(), iv);
  cipher.setAAD(associatedData(userId, connection));
  const encrypted = Buffer.concat([
    cipher.update(connection.key, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function loadConnection(profile: MusicProfile): Connection {
  const provider = providerSchema.safeParse(profile.provider);
  if (!provider.success || !profile.base)
    throw new MusicError(404, "No music account is connected");
  const saved = {
    provider: provider.data,
    base: profile.base,
    account: profile.account ?? "",
  };
  let key = "";
  if (profile.credential) {
    try {
      const bytes = Buffer.from(profile.credential, "base64");
      const cipher = createDecipheriv(
        "aes-256-gcm",
        configurationKey(),
        bytes.subarray(0, 12),
      );
      cipher.setAAD(associatedData(profile.userId, saved));
      cipher.setAuthTag(bytes.subarray(12, 28));
      key = Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString("utf8");
    } catch {
      throw new MusicError(
        503,
        "The saved API key could not be opened. Reconnect your music account",
      );
    }
  }
  return { ...saved, key };
}

export function readMusicProfile(userId: string) {
  return prisma.musicProfile.findUnique({ where: { userId } });
}

export function musicSettings(profile: MusicProfile | null) {
  return {
    provider: profile?.provider ?? null,
    base: profile?.base ?? null,
    account: profile?.account ?? null,
    hasKey: Boolean(profile?.credential),
    share: profile?.share ?? false,
    template: profile?.template ?? null,
    playingTemplate: profile?.playingTemplate ?? null,
    lastPlayedTemplate: profile?.lastPlayedTemplate ?? null,
  };
}

export async function linkMusic(userId: string, input: unknown) {
  const parsed = connectionInput.safeParse(input);
  if (!parsed.success)
    throw new MusicError(
      400,
      parsed.error.issues[0]?.message ?? "Check your music account details",
    );
  const connection = parsed.data;
  if (connection.key) configurationKey();
  const validated = await musicRequest(connection, { operation: "validate" });
  if (!validated.items.length)
    throw new MusicError(
      400,
      "This account has no completed listens. Listen to a track before connecting it.",
    );
  if (connection.provider !== "koito" && connection.provider !== "maloja") {
    const canonical = connectionInput.safeParse({
      ...connection,
      account: validated.account ?? connection.account,
    });
    if (!canonical.success || !canonical.data.account)
      throw new MusicError(
        422,
        "The provider did not return a usable account name",
      );
    connection.account = canonical.data.account;
  }
  const linked = {
    provider: connection.provider,
    base: connection.base,
    account: connection.account || null,
    credential: encrypt(userId, connection),
    share: false,
  };
  return prisma.$transaction(async (tx) => {
    const sameAccount = await tx.musicProfile.updateMany({
      where: {
        userId,
        provider: linked.provider,
        base: linked.base,
        account: linked.account,
      },
      data: { credential: linked.credential },
    });
    if (sameAccount.count)
      return tx.musicProfile.findUniqueOrThrow({ where: { userId } });
    return tx.musicProfile.upsert({
      where: { userId },
      create: { userId, ...linked },
      update: linked,
    });
  });
}

export async function unlinkMusic(userId: string) {
  await prisma.musicProfile.updateMany({
    where: { userId },
    data: disconnected,
  });
  return readMusicProfile(userId);
}

export async function updateMusicPreferences(
  userId: string,
  changes: {
    share?: boolean;
    template?: string | null;
    playingTemplate?: string | null;
    lastPlayedTemplate?: string | null;
  },
) {
  if (changes.template !== undefined) {
    if (changes.template !== null) validateMusicTemplate(changes.template);
    changes = {
      playingTemplate: changes.template,
      lastPlayedTemplate: changes.template,
      ...changes,
    };
  }
  if (typeof changes.playingTemplate === "string")
    previewMusicTemplate(changes.playingTemplate, true, "custom-listenbrainz");
  if (typeof changes.lastPlayedTemplate === "string")
    previewMusicTemplate(
      changes.lastPlayedTemplate,
      false,
      "custom-listenbrainz",
    );
  if (changes.share === true) {
    const result = await prisma.musicProfile.updateMany({
      where: { userId, provider: { not: null } },
      data: changes,
    });
    if (!result.count)
      throw new MusicError(
        400,
        "Connect a music account before enabling sharing",
      );
    return readMusicProfile(userId);
  }
  return prisma.musicProfile.upsert({
    where: { userId },
    create: { userId, ...changes },
    update: changes,
  });
}

export async function readLivePreview(userId: string) {
  const profile = await readMusicProfile(userId);
  if (!profile?.provider) return { playing: null, lastPlayed: null };
  const connection = loadConnection(profile);
  const now = (await musicRequest(connection, { operation: "now" })).items[0];
  if (!now?.playing) return { playing: null, lastPlayed: now ?? null };
  const last = await musicRequest(connection, {
    operation: "recent",
    artwork: true,
  })
    .then(({ items }) => items[0] ?? null)
    .catch((error: unknown) => {
      if (error instanceof MusicError) return null;
      throw error;
    });
  return { playing: now, lastPlayed: last };
}
