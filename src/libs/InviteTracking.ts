import {
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type PartialGuildMember,
  type Invite,
} from "discord.js";
import { isModuleEnabled } from "@/modules/settings";
import prisma from "@/libs/Prisma";
import { recordGuildEvent } from "@/libs/Analytics";

type InviteSnapshot = {
  code: string;
  uses: number;
  inviterId: string | null;
  inviterIsBot?: boolean;
};
const snapshots = new Map<string, Map<string, InviteSnapshot>>();
const joins = new Map<string, Map<string, string>>();

export function diffInviteUses(
  previous: Map<string, InviteSnapshot>,
  current: Iterable<InviteSnapshot>,
) {
  for (const invite of current) {
    const old = previous.get(invite.code);
    if (!old || invite.uses > old.uses) return invite;
  }
  return null;
}

export function clearInviteCache(guildId: string) {
  snapshots.delete(guildId);
  joins.delete(guildId);
}

export async function refreshInviteCache(guild: Guild) {
  if (!(await isModuleEnabled(guild.id, "invites"))) return;
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild))
    return;
  const invites = await guild.invites.fetch().catch(() => null);
  if (!invites) return;
  const next = new Map<string, InviteSnapshot>();
  for (const invite of invites.values()) {
    next.set(invite.code, {
      code: invite.code,
      uses: invite.uses ?? 0,
      inviterId: invite.inviter?.id ?? null,
      inviterIsBot: invite.inviter?.bot ?? false,
    });
  }
  snapshots.set(guild.id, next);
}

export async function updateInviteSnapshot(
  guild: Guild,
  invite: Invite,
  removed = false,
) {
  if (!(await isModuleEnabled(guild.id, "invites"))) return;
  const cache = snapshots.get(guild.id) ?? new Map();
  if (removed) cache.delete(invite.code);
  else
    cache.set(invite.code, {
      code: invite.code,
      uses: invite.uses ?? 0,
      inviterId: invite.inviter?.id ?? null,
      inviterIsBot: invite.inviter?.bot ?? false,
    });
  snapshots.set(guild.id, cache);
}

export async function trackInviteJoin(guild: Guild, member: GuildMember) {
  if (!(await isModuleEnabled(guild.id, "invites")))
    return { inviteCode: null, inviterId: null };
  let inviteCode: string | null = null;
  let inviterId: string | null = null;
  let inviterIsBot = false;
  try {
    const previous = snapshots.get(guild.id);
    const current = await guild.invites.fetch().catch(() => null);
    if (previous && current) {
      let changed: InviteSnapshot | null = null;
      for (const invite of current.values()) {
        const old = previous.get(invite.code);
        if (!old || (invite.uses ?? 0) > old.uses) {
          changed = {
            code: invite.code,
            uses: invite.uses ?? 0,
            inviterId: invite.inviter?.id ?? null,
            inviterIsBot: invite.inviter?.bot ?? false,
          };
          break;
        }
      }
      if (changed) {
        inviteCode = changed.code;
        inviterId = changed.inviterId;
        inviterIsBot = changed.inviterIsBot ?? false;
        previous.set(changed.code, changed);
      } else if (guild.vanityURLCode) {
        inviteCode = guild.vanityURLCode;
      }
    }
  } catch {
    inviteCode = null;
  }

  const record = await prisma.guildInviteJoin.create({
    data: {
      guildId: guild.id,
      inviteCode,
      inviterId,
      joinerId: member.id,
      joinedAt: new Date(),
    },
  });
  let guildJoins = joins.get(guild.id);
  if (!guildJoins) {
    guildJoins = new Map();
    joins.set(guild.id, guildJoins);
  }
  guildJoins.set(member.id, record.id);
  await recordGuildEvent({
    guildId: guild.id,
    type: "invite_use",
    actorId: inviterId,
    targetId: member.id,
    actorIsBot: inviterIsBot,
    targetIsBot: member.user.bot,
    metadata: { inviteCode, vanity: false },
  });
  return { inviteCode, inviterId };
}

export async function trackInviteLeave(
  guild: Guild,
  member: GuildMember | PartialGuildMember,
) {
  if (!(await isModuleEnabled(guild.id, "invites"))) return null;
  const guildJoins = joins.get(guild.id);
  let joinId = guildJoins?.get(member.id);
  guildJoins?.delete(member.id);
  if (!joinId) {
    const latest = await prisma.guildInviteJoin.findFirst({
      where: { guildId: guild.id, joinerId: member.id, leftAt: null },
      orderBy: { joinedAt: "desc" },
    });
    joinId = latest?.id;
  }
  if (!joinId) return null;
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: { fakeJoinWindowMinutes: true },
  });
  const windowMs = (config?.fakeJoinWindowMinutes ?? 10) * 60_000;
  const record = await prisma.guildInviteJoin.findUnique({
    where: { id: joinId },
  });
  if (!record) return null;
  const fake = Date.now() - record.joinedAt.getTime() <= windowMs;
  await prisma.guildInviteJoin.update({
    where: { id: joinId },
    data: { leftAt: new Date(), fake },
  });
  return { fake, record };
}
