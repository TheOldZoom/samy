import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";

const voiceSessions = new Map<string, number>();

export default new Event({
  name: Events.VoiceStateUpdate,
  execute: async (client, before, after) => {
    const member = after.member ?? before.member;
    if (!member) return;
    const guild = after.guild ?? before.guild;
    const key = `${guild.id}:${member.id}`;
    if (!before.channelId && after.channelId) {
      voiceSessions.set(key, Date.now());
      await recordGuildEvent({
        guildId: guild.id,
        type: "voice_join",
        actorId: member.id,
        actorIsBot: member.user.bot,
        channelId: after.channelId,
        metadata: {},
      });
      await sendServerLog(
        client,
        guild,
        "voice",
        "Voice channel joined",
        `**Member:** <@${member.id}>\n**Channel:** <#${after.channelId}>`,
        { actorId: member.id, channelId: after.channelId },
      );
    } else if (before.channelId && !after.channelId) {
      const started = voiceSessions.get(key);
      voiceSessions.delete(key);
      const duration = started
        ? Math.max(0, Math.round((Date.now() - started) / 1000))
        : 0;
      await recordGuildEvent({
        guildId: guild.id,
        type: "voice_leave",
        actorId: member.id,
        actorIsBot: member.user.bot,
        channelId: before.channelId,
        metadata: { durationSeconds: duration },
      });
      await sendServerLog(
        client,
        guild,
        "voice",
        "Voice channel left",
        `**Member:** <@${member.id}>\n**Channel:** <#${before.channelId}>${started ? `\n**Duration:** ${duration}s` : ""}`,
        { actorId: member.id, channelId: before.channelId },
      );
    } else if (
      before.channelId &&
      after.channelId &&
      before.channelId !== after.channelId
    ) {
      await sendServerLog(
        client,
        guild,
        "voice",
        "Voice channel moved",
        `**Member:** <@${member.id}>\n**From:** <#${before.channelId}>\n**To:** <#${after.channelId}>`,
        { actorId: member.id, channelId: after.channelId },
      );
    }
    if (before.mute !== after.mute)
      await sendServerLog(
        client,
        guild,
        "voice",
        after.mute ? "Member muted" : "Member unmuted",
        `**Member:** <@${member.id}>`,
        {
          actorId: member.id,
          channelId: after.channelId ?? before.channelId ?? undefined,
        },
      );
    if (before.deaf !== after.deaf)
      await sendServerLog(
        client,
        guild,
        "voice",
        after.deaf ? "Member deafened" : "Member undeafened",
        `**Member:** <@${member.id}>`,
        {
          actorId: member.id,
          channelId: after.channelId ?? before.channelId ?? undefined,
        },
      );
  },
});
