import type { Prisma } from "@/libs/prisma/client";
import prisma from "@/libs/Prisma";

export type GuildEventInput = {
  guildId: string;
  type: string;
  actorId?: string | null;
  targetId?: string | null;
  actorIsBot?: boolean;
  targetIsBot?: boolean;
  channelId?: string | null;
  metadata?: Prisma.InputJsonValue;
};

export function isBotAnalyticsEvent(
  event: Pick<GuildEventInput, "actorIsBot" | "targetIsBot">,
) {
  return event.actorIsBot === true || event.targetIsBot === true;
}

export class GuildEventBuffer {
  private queue: GuildEventInput[] = [];
  private flushing = false;

  constructor(
    private readonly flushSize = 100,
    private readonly flushIntervalMs = 5_000,
  ) {}

  enqueue(event: GuildEventInput) {
    this.queue.push(event);
    if (this.queue.length >= this.flushSize) void this.flush();
  }

  start() {
    return setInterval(() => void this.flush(), this.flushIntervalMs);
  }

  async flush() {
    if (this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    const batch = this.queue.splice(0, this.flushSize);
    try {
      await prisma.guildEvent.createMany({ data: batch });
    } catch {
      if (this.queue.length < 10_000) this.queue.unshift(...batch);
    } finally {
      this.flushing = false;
    }
  }
}

export const analytics = new GuildEventBuffer();

export async function recordGuildEvent(event: GuildEventInput) {
  const { actorIsBot, targetIsBot, ...record } = event;
  if (isBotAnalyticsEvent({ actorIsBot, targetIsBot })) return;

  const config = await prisma.guildConfig.findUnique({
    where: { guildId: event.guildId },
    select: { analyticsEnabled: true },
  });
  if (config?.analyticsEnabled === false) return;
  analytics.enqueue(record);
}

export function startAnalytics() {
  const timer = analytics.start();
  const cleanup = setInterval(async () => {
    const configs = await prisma.guildConfig.findMany({
      select: { guildId: true, analyticsRetentionDays: true },
    });
    for (const config of configs) {
      const cutoff = new Date(
        Date.now() - Math.max(1, config.analyticsRetentionDays) * 86_400_000,
      );
      await prisma.guildEvent.deleteMany({
        where: { guildId: config.guildId, createdAt: { lt: cutoff } },
      });
    }
  }, 86_400_000);
  return { timer, cleanup };
}
