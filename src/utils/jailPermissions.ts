import { type Guild, type GuildChannel } from "discord.js";
import { runConcurrent } from "./runConcurrent";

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
  onProgress?: (completed: number, total: number) => void | Promise<void>,
) {
  const channels = await guild.channels.fetch();
  const editable: GuildChannel[] = [];
  for (const channel of channels.values())
    if (channel && "permissionOverwrites" in channel) editable.push(channel);
  let completed = 0;
  const failures: string[] = [];
  await onProgress?.(completed, editable.length);
  await runConcurrent(editable, 4, async (channel) => {
    try {
      await applyJailOverwrite(channel, roleId, jailChannelId);
    } catch (error) {
      failures.push(
        error instanceof Error
          ? `${channel.name}: ${error.message}`
          : channel.name,
      );
    } finally {
      completed += 1;
      await onProgress?.(completed, editable.length);
    }
  });
  if (failures.length)
    throw new Error(
      `Could not apply jail permissions in ${failures.length} channel${failures.length === 1 ? "" : "s"}: ${failures.slice(0, 5).join(", ")}`,
    );
}
