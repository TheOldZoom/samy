import { Events, MessageFlags } from "discord.js";
import Event from "@/classes/Event";
import { readModule } from "@/modules/settings";
import { linkHandlers } from "@/utils/links";

export default new Event({
  name: Events.MessageCreate,

  execute: async (client, message) => {
    if (message.author.bot || !client.user) return;
    if (
      !message.mentions.has(client.user, {
        ignoreEveryone: true,
        ignoreRoles: true,
      })
    )
      return;

    if (!message.inGuild()) return;
    const { enabled, config } = await readModule(
      message.guildId,
      "mention-links",
    );
    if (!enabled) return;
    const excluded = (key: string, id: string | null) => {
      const ids = config[key];
      return id && Array.isArray(ids) && ids.includes(id);
    };
    if (
      excluded("userIds", message.author.id) ||
      excluded("channelIds", message.channelId) ||
      (message.channel.isThread() &&
        excluded("channelIds", message.channel.parentId)) ||
      message.member?.roles.cache.some((role) =>
        Boolean(excluded("roleIds", role.id)),
      )
    )
      return;

    for (const handler of linkHandlers) {
      if (excluded("disabledPlatforms", handler.platform)) continue;
      const match = message.content.match(handler.pattern);
      if (!match) continue;

      try {
        const containers = await handler.run(match);
        if (!containers) return;

        await message.reply({
          flags: MessageFlags.IsComponentsV2,
          components: containers,
          allowedMentions: { parse: [], repliedUser: false },
        });
      } catch (error) {
        client.logger.error("Failed to handle link", { error, url: match[0] });
      }
      return;
    }
  },
});
