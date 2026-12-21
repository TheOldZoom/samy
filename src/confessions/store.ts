import { createHmac, randomBytes } from "node:crypto";
import prisma from "@/libs/Prisma";
import type { Confession } from "@/libs/prisma/client";
import { lockConfessions, readConfessionSettings } from "./settings";

const rateWindowMs = 10 * 60_000;
const guildRateLimit = 20;
const reviewLimit = 100;
const retentionMs = 7 * 24 * 60 * 60_000;
const staleDeliveryMs = 15 * 60_000;

export function confessionSecret() {
  const secret = process.env.WEBSITE_API_SECRET;
  return secret && secret.length >= 24 ? secret : undefined;
}

export function confessionDigest(
  secret: string,
  guildId: string,
  userId: string,
) {
  return createHmac("sha256", secret)
    .update(`confession-cooldown:${guildId}:${userId}`)
    .digest("hex");
}

function retryTime(time: number) {
  return `<t:${Math.ceil(time / 1000)}:R>`;
}

export async function admitConfession(
  guildId: string,
  revision: number,
  digest: string,
  text: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockConfessions(tx, guildId);
    const settings = await readConfessionSettings(guildId, tx);
    if (!settings.enabled || !settings.publicChannelId)
      return { error: "Confessions are currently unavailable in this server." };
    if (settings.revision !== revision)
      return {
        error: "Confession settings changed. Run /confess to open a new form.",
      };
    const needsReview = settings.mode === "APPROVAL";
    if (needsReview && !settings.reviewChannelId)
      return { error: "Confessions are currently unavailable in this server." };

    const now = Date.now();
    const key = { guildId, digest };
    const cooldown = await tx.confessionCooldown.findUnique({
      where: { guildId_digest: key },
    });
    if (cooldown && cooldown.expiresAt.getTime() > now)
      return {
        error: `You can submit another confession ${retryTime(cooldown.expiresAt.getTime())}.`,
      };

    const recent = await tx.confession.findMany({
      where: { guildId, createdAt: { gt: new Date(now - rateWindowMs) } },
      orderBy: { createdAt: "desc" },
      take: guildRateLimit,
      select: { createdAt: true },
    });
    const oldest = recent[guildRateLimit - 1];
    if (oldest)
      return {
        error: `This server has reached its submission limit. Try again ${retryTime(oldest.createdAt.getTime() + rateWindowMs)}.`,
      };

    if (needsReview) {
      const count = await tx.confession.count({
        where: {
          guildId,
          status: { in: ["PENDING", "PUBLISHING"] },
          reviewChannelId: { not: null },
          createdAt: { gt: new Date(now - retentionMs) },
        },
      });
      if (count >= reviewLimit)
        return {
          error:
            "The review queue is full. Try again after moderators have reviewed some confessions.",
        };
    }

    const expiresAt = new Date(now + settings.cooldownSeconds * 1000);
    await tx.confessionCooldown.upsert({
      where: { guildId_digest: key },
      create: { ...key, expiresAt },
      update: { expiresAt },
    });
    const record = await tx.confession.create({
      data: {
        id: randomBytes(12).toString("hex"),
        guildId,
        publicChannelId: settings.publicChannelId,
        reviewChannelId: needsReview ? settings.reviewChannelId : null,
        status: needsReview ? "PENDING" : "PUBLISHING",
        text: needsReview ? text : null,
        createdAt: new Date(now),
      },
    });
    return { record, createThreads: settings.createThreads };
  });
}

type ReviewAction = "review" | "approve" | "reject";

export async function reviewConfession(
  guildId: string,
  reviewChannelId: string,
  id: string,
  action: ReviewAction,
  availablePublicChannelId?: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockConfessions(tx, guildId);
    const record = await tx.confession.findFirst({
      where: { id, guildId, reviewChannelId },
    });
    if (!record || record.createdAt.getTime() <= Date.now() - retentionMs)
      return { message: "This confession has expired." };
    if (record.status === "UNCERTAIN" || record.status === "PUBLISHING")
      return {
        message: `Publishing was started for confession \`${id}\`. Check the public channel for this reference before taking further action.`,
      };
    if (record.status !== "PENDING" || !record.text)
      return { message: "This confession is no longer pending." };

    const settings = await readConfessionSettings(guildId, tx);
    if (!settings.enabled)
      return { message: "Reviews are paused while confessions are disabled." };
    if (
      settings.publicChannelId !== record.publicChannelId ||
      settings.reviewChannelId !== reviewChannelId
    )
      return {
        message: "This confession has expired because its channels changed.",
      };

    if (
      action === "approve" &&
      availablePublicChannelId !== record.publicChannelId
    )
      return {
        message:
          "Samy can't post in the public confession channel. Check its permissions and try again.",
      };
    if (action !== "review")
      await tx.confession.update({
        where: { id },
        data:
          action === "approve"
            ? { status: "PUBLISHING" }
            : { status: "REJECTED", text: null },
      });
    return { record, text: record.text, createThreads: settings.createThreads };
  });
}

export async function finishPublishing(
  record: Confession,
  outcome: "PUBLISHED" | "FAILED" | "UNCERTAIN",
) {
  if (outcome === "FAILED" && record.reviewChannelId) {
    return prisma.$transaction(async (tx) => {
      await lockConfessions(tx, record.guildId);
      const settings = await readConfessionSettings(record.guildId, tx);
      const canRetry =
        settings.publicChannelId === record.publicChannelId &&
        settings.reviewChannelId === record.reviewChannelId &&
        record.createdAt.getTime() > Date.now() - retentionMs;
      await tx.confession.updateMany({
        where: { id: record.id, status: "PUBLISHING" },
        data: canRetry
          ? { status: "PENDING" }
          : { status: "EXPIRED", text: null },
      });
    });
  }
  await prisma.confession.updateMany({
    where: { id: record.id, status: "PUBLISHING" },
    data: { status: outcome, text: null },
  });
}

export async function failReviewNotice(id: string) {
  await prisma.confession.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "FAILED", text: null },
  });
}

export async function expireConfessions() {
  const now = new Date();
  await prisma.$transaction([
    prisma.confession.deleteMany({
      where: { createdAt: { lte: new Date(now.getTime() - retentionMs) } },
    }),
    prisma.confession.updateMany({
      where: {
        status: "PUBLISHING",
        updatedAt: { lte: new Date(now.getTime() - staleDeliveryMs) },
      },
      data: { status: "UNCERTAIN", text: null },
    }),
    prisma.confessionCooldown.deleteMany({
      where: { expiresAt: { lte: now } },
    }),
  ]);
}
