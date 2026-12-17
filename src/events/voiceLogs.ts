import { Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import { icons } from "@/utils/icons";
import { formatDuration } from "@/utils/format";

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
      await sendServerLog(client, guild, {
        category: "voice",
        action: "voice",
        title: "Voice channel joined",
        icon: icons.headphone,
        actorId: member.id,
        channelId: after.channelId,
        ignoredMember: member,
        botAction: member.user.bot,
        fields: [
          { label: "Member", value: `<@${member.id}>` },
          { label: "Channel", value: `<#${after.channelId}>` },
        ],
      });
    } else if (before.channelId && !after.channelId) {
      const started = voiceSessions.get(key);
      voiceSessions.delete(key);
      const duration = started
        ? Math.max(0, Math.round((Date.now() - started) / 1_000))
        : 0;
      await recordGuildEvent({
        guildId: guild.id,
        type: "voice_leave",
        actorId: member.id,
        actorIsBot: member.user.bot,
        channelId: before.channelId,
        metadata: { durationSeconds: duration },
      });
      await sendServerLog(client, guild, {
        category: "voice",
        action: "voice",
        title: "Voice channel left",
        icon: icons.leave,
        actorId: member.id,
        channelId: before.channelId,
        ignoredMember: member,
        botAction: member.user.bot,
        fields: [
          { label: "Member", value: `<@${member.id}>` },
          { label: "Channel", value: `<#${before.channelId}>` },
          ...(started
            ? [{ label: "Duration", value: formatDuration(duration) }]
            : []),
        ],
      });
    } else if (
      before.channelId &&
      after.channelId &&
      before.channelId !== after.channelId
    ) {
      await sendServerLog(client, guild, {
        category: "voice",
        action: "voice",
        title: "Voice channel moved",
        icon: icons.headphone,
        actorId: member.id,
        channelId: after.channelId,
        ignoredMember: member,
        botAction: member.user.bot,
        fields: [
          { label: "Member", value: `<@${member.id}>` },
          { label: "From", value: `<#${before.channelId}>` },
          { label: "To", value: `<#${after.channelId}>` },
        ],
      });
    }
    if (before.mute !== after.mute)
      await sendServerLog(client, guild, {
        category: "voice",
        action: after.mute ? "mute" : "unmute",
        title: after.mute ? "Member muted" : "Member unmuted",
        icon: after.mute ? icons.micmute : icons.mic,
        actorId: member.id,
        channelId: after.channelId ?? before.channelId ?? undefined,
        ignoredMember: member,
        botAction: member.user.bot,
        fields: [{ label: "Member", value: `<@${member.id}>` }],
      });
    if (before.deaf !== after.deaf)
      await sendServerLog(client, guild, {
        category: "voice",
        action: after.deaf ? "mute" : "unmute",
        title: after.deaf ? "Member deafened" : "Member undeafened",
        icon: after.deaf ? icons.headphonedeafen : icons.headphone,
        actorId: member.id,
        channelId: after.channelId ?? before.channelId ?? undefined,
        ignoredMember: member,
        botAction: member.user.bot,
        fields: [{ label: "Member", value: `<@${member.id}>` }],
      });
  },
});
