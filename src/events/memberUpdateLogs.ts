import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import {
  actorFields,
  entryChangeMentionsId,
  entryChangesKey,
  findAuditActorId,
} from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildMemberUpdate,
  execute: async (client, oldMember, newMember) => {
    if (oldMember.nickname !== newMember.nickname) {
      const actorId = await findAuditActorId(
        newMember.guild,
        AuditLogEvent.MemberUpdate,
        (entry) =>
          entry.targetId === newMember.id && entryChangesKey(entry, "nick"),
      );
      await sendServerLog(client, newMember.guild, {
        category: "members",
        action: "update",
        title: "Nickname changed",
        icon: icons.updatemember,
        actorId: actorId ?? undefined,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [
          { label: "Member", value: `<@${newMember.id}>` },
          ...actorFields("Changed by", actorId),
          { label: "Before", value: oldMember.nickname ?? "*None*" },
          { label: "After", value: newMember.nickname ?? "*None*" },
        ],
      });
    }
    const added = newMember.roles.cache.filter(
      (role) => !oldMember.roles.cache.has(role.id),
    );
    for (const role of added.values()) {
      const actorId = await findAuditActorId(
        newMember.guild,
        AuditLogEvent.MemberRoleUpdate,
        (entry) =>
          entry.targetId === newMember.id &&
          entryChangeMentionsId(entry, "$add", role.id),
      );
      await sendServerLog(client, newMember.guild, {
        category: "members",
        action: "add",
        title: "Role added",
        icon: icons.roles,
        actorId: actorId ?? undefined,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [
          { label: "Member", value: `<@${newMember.id}>` },
          { label: "Role", value: `${role.name} (<@&${role.id}>)` },
          ...actorFields("Added by", actorId),
        ],
      });
    }
    const removed = oldMember.roles.cache.filter(
      (role) => !newMember.roles.cache.has(role.id),
    );
    for (const role of removed.values()) {
      const actorId = await findAuditActorId(
        newMember.guild,
        AuditLogEvent.MemberRoleUpdate,
        (entry) =>
          entry.targetId === newMember.id &&
          entryChangeMentionsId(entry, "$remove", role.id),
      );
      await sendServerLog(client, newMember.guild, {
        category: "members",
        action: "remove",
        title: "Role removed",
        icon: icons.roles,
        actorId: actorId ?? undefined,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [
          { label: "Member", value: `<@${newMember.id}>` },
          { label: "Role", value: `${role.name} (<@&${role.id}>)` },
          ...actorFields("Removed by", actorId),
        ],
      });
    }
    if (
      oldMember.communicationDisabledUntilTimestamp !==
      newMember.communicationDisabledUntilTimestamp
    ) {
      const until = newMember.communicationDisabledUntilTimestamp;
      const active = Boolean(until && until > Date.now());
      const actorId = await findAuditActorId(
        newMember.guild,
        AuditLogEvent.MemberUpdate,
        (entry) =>
          entry.targetId === newMember.id &&
          entryChangesKey(entry, "communication_disabled_until"),
      );
      await sendServerLog(client, newMember.guild, {
        category: "moderation",
        action: active ? "timeout" : "untimeout",
        title: active ? "Member timed out" : "Timeout removed",
        icon: icons.timeout,
        actorId: actorId ?? undefined,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [
          { label: "Member", value: `<@${newMember.id}>` },
          ...actorFields("Moderator", actorId),
          ...(active && until
            ? [
                {
                  label: "Until",
                  value: `<t:${Math.floor(until / 1_000)}:F>`,
                },
              ]
            : []),
        ],
      });
    }
    if (oldMember.user.username !== newMember.user.username)
      await sendServerLog(client, newMember.guild, {
        category: "members",
        action: "update",
        title: "Username changed",
        icon: icons.updatemember,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [
          { label: "Member", value: `<@${newMember.id}>` },
          { label: "Before", value: oldMember.user.username },
          { label: "After", value: newMember.user.username },
        ],
      });
    if (oldMember.user.avatar !== newMember.user.avatar)
      await sendServerLog(client, newMember.guild, {
        category: "members",
        action: "update",
        title: "Avatar changed",
        icon: icons.updatemember,
        targetId: newMember.id,
        ignoredMember: newMember,
        botAction: newMember.user.bot,
        fields: [{ label: "Member", value: `<@${newMember.id}>` }],
      });
  },
});
