import prisma from "@/libs/Prisma";

export async function getMentionLinksEnabled(
  guildId: string,
): Promise<boolean> {
  const config = await prisma.guildConfig.findUnique({
    where: { guildId },
    select: { mentionLinksEnabled: true },
  });
  return config?.mentionLinksEnabled ?? false;
}

export async function setMentionLinksEnabled(
  guildId: string,
  enabled: boolean,
  actorId: string,
): Promise<void> {
  await prisma.$transaction([
    prisma.guildConfig.upsert({
      where: { guildId },
      update: { mentionLinksEnabled: enabled },
      create: { guildId, mentionLinksEnabled: enabled },
    }),
    prisma.guildFeatureAudit.create({
      data: {
        guildId,
        actorId,
        changes: { target: "module", ids: ["module:mention-links"], enabled },
      },
    }),
  ]);
}
