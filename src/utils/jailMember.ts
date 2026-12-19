import type { GuildMember, Role } from "discord.js";
import prisma from "@/libs/Prisma";
import { applyJailPermissions } from "./jailPermissions";
import { withModerationLock } from "./moderationLocks";

export async function jailMember(
  member: GuildMember,
  role: Role,
  channelId: string,
  reason: string,
  expiresAt: Date | null,
  progress?: (completed: number, total: number) => Promise<void>,
) {
  const { guild, id: userId } = member;
  const key = { guildId: guild.id, userId };
  await withModerationLock(guild.id, userId, "jail", async () => {
    const existing = await prisma.jailedMember.findUnique({
      where: { guildId_userId: key },
    });
    const hadRole = member.roles.cache.has(role.id);
    await applyJailPermissions(guild, role.id, channelId, progress);
    try {
      await member.roles.add(role, reason);
      await prisma.$transaction(async (tx) => {
        await tx.jailedMember.upsert({
          where: { guildId_userId: key },
          create: { ...key, roleId: role.id },
          update: { roleId: role.id },
        });
        if (expiresAt)
          await tx.temporaryAction.upsert({
            where: { guildId_userId_type: { ...key, type: "jail" } },
            create: { ...key, type: "jail", roleId: role.id, expiresAt },
            update: { roleId: role.id, expiresAt },
          });
        else
          await tx.temporaryAction.deleteMany({
            where: { ...key, type: "jail" },
          });
      });
    } catch (error) {
      if (!existing && !hadRole)
        await member.roles.remove(role, "Jail setup failed").catch(() => null);
      throw error;
    }
  });
}
