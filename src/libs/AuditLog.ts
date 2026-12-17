import {
  AuditLogEvent,
  PermissionFlagsBits,
  type Guild,
  type GuildAuditLogsEntry,
} from "discord.js";

const AUDIT_WINDOW_MS = 15_000;

export async function findRecentAuditEntry(
  guild: Guild,
  type: AuditLogEvent,
  match: (entry: GuildAuditLogsEntry) => boolean,
  windowMs = AUDIT_WINDOW_MS,
): Promise<GuildAuditLogsEntry | null> {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog))
    return null;
  const logs = await guild.fetchAuditLogs({ type, limit: 8 }).catch(() => null);
  if (!logs) return null;
  const cutoff = Date.now() - windowMs;
  return (
    logs.entries.find(
      (entry) => entry.createdTimestamp >= cutoff && match(entry),
    ) ?? null
  );
}

export async function findAuditActorId(
  guild: Guild,
  type: AuditLogEvent,
  match: (entry: GuildAuditLogsEntry) => boolean,
): Promise<string | null> {
  const entry = await findRecentAuditEntry(guild, type, match);
  return entry?.executorId ?? null;
}

export function targetMatches(targetId: string | null | undefined) {
  return (entry: GuildAuditLogsEntry) =>
    Boolean(targetId && entry.targetId === targetId);
}

export function entryChangesKey(entry: GuildAuditLogsEntry, key: string) {
  return entry.changes.some((change) => change.key === key);
}

function valueMentionsId(value: unknown, id: string): boolean {
  if (!value) return false;
  if (Array.isArray(value))
    return value.some((item) => valueMentionsId(item, id));
  if (typeof value === "object" && "id" in value)
    return (value as { id?: unknown }).id === id;
  return value === id;
}

export function entryChangeMentionsId(
  entry: GuildAuditLogsEntry,
  key: string,
  id: string,
) {
  return entry.changes.some(
    (change) =>
      change.key === key &&
      (valueMentionsId(change.new, id) || valueMentionsId(change.old, id)),
  );
}

export function entryMatchesInviteCode(
  entry: GuildAuditLogsEntry,
  code: string,
) {
  if (entry.targetId === code) return true;
  return entry.changes.some(
    (change) =>
      change.key === "code" && (change.new === code || change.old === code),
  );
}

export function actorFields(label: string, actorId: string | null | undefined) {
  return actorId ? [{ label, value: `<@${actorId}>` }] : [];
}
