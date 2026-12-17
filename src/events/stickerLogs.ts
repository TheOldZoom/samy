import { AuditLogEvent, Events, StickerFormatType } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildStickerCreate,
  execute: async (client, sticker) => {
    if (!sticker.guild) return;
    const actorId = await findAuditActorId(
      sticker.guild,
      AuditLogEvent.StickerCreate,
      targetMatches(sticker.id),
    );
    await sendServerLog(client, sticker.guild, {
      category: "server",
      action: "create",
      title: "Sticker created",
      icon: icons.createsticker,
      actorId: actorId ?? undefined,
      thumbnailUrl:
        sticker.format === StickerFormatType.Lottie ? undefined : sticker.url,
      fields: [
        { label: "Sticker", value: `${sticker.name} (${sticker.id})` },
        ...actorFields("Created by", actorId),
      ],
    });
  },
});
