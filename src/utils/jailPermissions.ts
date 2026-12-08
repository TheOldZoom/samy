import { type Guild, type GuildChannel } from "discord.js";

export async function applyJailOverwrite(
  channel: GuildChannel,
  roleId: string,
  jailChannelId: string,
) {
  const jailChannel = channel.id === jailChannelId;
  await channel.permissionOverwrites.edit(
    roleId,
    jailChannel
      ? {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
        }
      : { ViewChannel: false, SendMessages: false },
    { reason: jailChannel ? "Jail channel access" : "Jail isolation" },
  );
}

export async function applyJailPermissions(
  guild: Guild,
  roleId: string,
  jailChannelId: string,
) {
  const channels = await guild.channels.fetch();
  for (const channel of channels.values()) {
    if (channel && "permissionOverwrites" in channel)
      await applyJailOverwrite(channel, roleId, jailChannelId);
  }
}
