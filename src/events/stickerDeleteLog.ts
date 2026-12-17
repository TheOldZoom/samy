import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildStickerDelete,
  execute: async (client, sticker) => {
    if (!sticker.guild) return;
    const actorId = await findAuditActorId(
      sticker.guild,
      AuditLogEvent.StickerDelete,
      targetMatches(sticker.id),
    );
    await sendServerLog(client, sticker.guild, {
      category: "server",
      action: "delete",
      title: "Sticker deleted",
      icon: icons.deletesticker,
      actorId: actorId ?? undefined,
      fields: [
        { label: "Sticker", value: `${sticker.name} (${sticker.id})` },
        ...actorFields("Deleted by", actorId),
      ],
    });
  },
});
