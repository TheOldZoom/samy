import type { Guild, GuildMember, Role, TextChannel } from "discord.js";
import prisma from "@/libs/Prisma";
import { runConcurrent } from "@/utils/runConcurrent";

export async function ensureJailPermissions(
  guild: Guild,
  role: Role,
  channel: TextChannel,
  botMember: GuildMember,
  onProgress?: (completed: number, total: number) => void | Promise<void>,
) {
  let completed = 0;
  const report = async (total: number) => {
    completed += 1;
    await onProgress?.(completed, total);
  };
  const channels = [...(await guild.channels.fetch()).values()].flatMap(
    (guildChannel) =>
      guildChannel &&
      guildChannel.id !== channel.id &&
      "permissionOverwrites" in guildChannel
        ? [guildChannel]
        : [],
  );
  const total = channels.length + 3;
  await onProgress?.(completed, total);
  await channel.permissionOverwrites.edit(
    guild.roles.everyone,
    { ViewChannel: false },
    { reason: "Jail channel setup: isolate from @everyone" },
  );
  await report(total);
  await channel.permissionOverwrites.edit(
    role,
    {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
    },
    { reason: "Jail channel setup: allow jailed role" },
  );
  await report(total);
  await channel.permissionOverwrites.edit(
    botMember,
    {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      ManageChannels: true,
    },
    { reason: "Jail channel setup: allow bot" },
  );
  await report(total);
  const failures: { channel: string; error: unknown }[] = [];
  await runConcurrent(channels, 4, async (guildChannel) => {
    try {
      await guildChannel.permissionOverwrites.edit(
        role,
        { ViewChannel: false, SendMessages: false },
        { reason: "Jail isolation" },
      );
    } catch (error) {
      failures.push({ channel: guildChannel.name, error });
    } finally {
      await report(total);
    }
  });
  if (failures.length) {
    const channelNames = failures
      .map(({ channel }) => `#${channel}`)
      .join(", ");
    throw new AggregateError(
      failures.map(({ error }) => error),
      `Could not apply jail permissions in ${failures.length} channel${failures.length === 1 ? "" : "s"}: ${channelNames}.`,
    );
  }
}

export async function muteRole(
  guild: Guild,
  kind: "imute" | "rmute",
  chosen?: string,
) {
  const config = await prisma.moderationConfig.findUnique({
    where: { guildId: guild.id },
  });
  const configuredRoleId =
    kind === "imute" ? config?.imageMuteRoleId : config?.reactionMuteRoleId;
  const roleId = chosen ?? configuredRoleId;
  let role = roleId ? await guild.roles.fetch(roleId).catch(() => null) : null;
  if (!role)
    role = await guild.roles.create({
      name: kind === "imute" ? "Image Muted" : "Reaction Muted",
      reason: "Moderation configuration",
    });
  const deny =
    kind === "imute"
      ? { AttachFiles: false, EmbedLinks: false }
      : { AddReactions: false };
  for (const channel of (await guild.channels.fetch()).values())
    if (channel && "permissionOverwrites" in channel)
      await channel.permissionOverwrites.edit(role, deny);
  await prisma.moderationConfig.upsert({
    where: { guildId: guild.id },
    create: {
      guildId: guild.id,
      [kind === "imute" ? "imageMuteRoleId" : "reactionMuteRoleId"]: role.id,
    },
    update: {
      [kind === "imute" ? "imageMuteRoleId" : "reactionMuteRoleId"]: role.id,
    },
  });
  return role;
}
