import type { Guild, GuildMember } from "discord.js";
import type Client from "@/classes/Client";
import {
  buildInvokeMessage,
  isInvokeTarget,
  isInvokeTypeForTarget,
  sampleInvokeContext,
} from "@/libs/invokeMessages";
import { fail, okay, str, type Body } from "../http/private-response";

const testCooldownSeconds = 5;

function parse(body: Body) {
  const target = str(body.target);
  const type = str(body.type);
  const script = str(body.script);
  if (
    !isInvokeTarget(target) ||
    !isInvokeTypeForTarget(target, type) ||
    !script.trim() ||
    script.length > 16000
  )
    return null;
  return { target, type, script };
}

export function previewInvokeMessage(
  guild: Guild,
  body: Body,
  moderator?: GuildMember["user"],
) {
  const parsed = parse(body);
  if (!parsed)
    return fail(400, "Choose an invoke message type and enter a valid script");
  const built = buildInvokeMessage(
    parsed.script,
    sampleInvokeContext(guild, parsed.type, moderator),
    { dmFooter: parsed.target === "dm" },
  );
  return built.success ? okay(built.message) : fail(400, built.error);
}

export async function sendInvokeTest(
  client: Client,
  guild: Guild,
  member: GuildMember,
  body: Body,
) {
  const parsed = parse(body);
  if (!parsed)
    return fail(400, "Choose an invoke message type and enter a valid script");
  const built = buildInvokeMessage(
    parsed.script,
    sampleInvokeContext(guild, parsed.type, member.user),
    { dmFooter: true },
  );
  if (!built.success) return fail(400, built.error);

  const activeUntil = client.useCooldown(
    "website:invoke-test",
    `${guild.id}:${member.id}`,
    testCooldownSeconds,
  );
  if (activeUntil !== null)
    return {
      ...fail(429, "Wait a few seconds before sending another test DM."),
      headers: {
        "Retry-After": String(
          Math.max(1, Math.ceil((activeUntil - Date.now()) / 1000)),
        ),
      },
    };

  try {
    await member.user.send({
      ...built.message.body,
      allowedMentions: { parse: [] },
    });
  } catch {
    return fail(
      502,
      "Samy couldn't send you a test DM. Check that your direct messages are open.",
    );
  }
  return okay({ retryAfterSeconds: testCooldownSeconds });
}
