import {
  ComponentType,
  MessageFlags,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type ContextMenuCommandInteraction,
  type Interaction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "discord.js";

import type Client from "@/classes/Client";
import { createInteraction } from "@/classes/Interaction";
import { moduleForComponent } from "@/modules/catalog";
import { commandAccess } from "@/modules/settings";
import {
  accessibleGuildChannel,
  interactionCommandAccess,
} from "@/utils/moderationAccess";
import prisma from "@/libs/Prisma";
import { Container, Text, v2 } from "@/utils/ui/components";
import { isConfessionInteraction } from "@/confessions/privacy";
import { isMusicLinkInteraction } from "@/music/privacy";
import { isReportInteraction } from "@/reports/privacy";
import { parseComponentId } from "./ComponentId";
import { LogInteraction, UpdateInteractionUser } from "./Handler";

export async function routeInteraction(
  client: Client,
  interaction: Interaction,
) {
  const startedAt = performance.now();
  if (!client.startInteraction()) {
    client.logger.debug(
      { interactionId: interaction.id },
      "Interaction routing skipped",
    );
    return;
  }

  const privateInteraction =
    isConfessionInteraction(interaction) || isReportInteraction(interaction) || isMusicLinkInteraction(interaction);
  if (!privateInteraction)
    client.logger.debug(
      {
        interactionId: interaction.id,
        type: interaction.type,
        userId: interaction.user.id,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
      },
      "Interaction received",
    );

  const userUpdate = privateInteraction || interaction.isAutocomplete()
    ? Promise.resolve()
    : UpdateInteractionUser(client, interaction);

  try {
    if (interaction.isChatInputCommand()) {
      await handleCommand(client, interaction);
    } else if (interaction.isContextMenuCommand()) {
      await handleContextCommand(client, interaction);
    } else if (interaction.isAutocomplete()) {
      await handleAutocomplete(client, interaction);
    } else if (interaction.isMessageComponent()) {
      await handleComponent(client, interaction);
    } else if (interaction.isModalSubmit()) {
      await handleModal(client, interaction);
    }
  } catch (error) {
    client.logger.error(
      {
        ...(privateInteraction
          ? {}
          : { err: error, userId: interaction.user.id }),
        interactionId: interaction.id,
        type: interaction.type,
        guildId: interaction.guildId,
        durationMs: Math.round(performance.now() - startedAt),
      },
      "Error handling interaction",
    );
    await replyInteractionError(client, interaction);
  } finally {
    await userUpdate;
    client.logger.debug(
      {
        interactionId: interaction.id,
        durationMs: Math.round(performance.now() - startedAt),
      },
      "Interaction routing completed",
    );
    client.finishInteraction();
  }
}

async function replyInteractionError(
  client: Client,
  interaction: Interaction | MessageComponentInteraction,
) {
  try {
    if (interaction.isAutocomplete()) {
      if (!interaction.responded) await interaction.respond([]);
      return;
    }
    if (!interaction.isRepliable()) return;
    const data = {
      content: "Something went wrong. Please try again.",
      flags: MessageFlags.Ephemeral as const,
    };
    if (interaction.deferred && !interaction.isMessageComponent())
      await interaction.editReply({ content: data.content });
    else if (interaction.replied || interaction.deferred)
      await interaction.followUp(data);
    else await interaction.reply(data);
  } catch (error) {
    client.logger.warn(
      {
        ...(isConfessionInteraction(interaction) || isReportInteraction(interaction) || isMusicLinkInteraction(interaction)
          ? {}
          : { err: error }),
        interactionId: interaction.id,
      },
      "Could not send interaction error response",
    );
  }
}

function getTomorrowMidnight(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
}

async function consumeDailyUse(
  userId: string,
  commandKey: string,
  dailyLimit: number,
): Promise<{ allowed: true } | { allowed: false; resetAt: number }> {
  const resetAt = getTomorrowMidnight();

  const rows = await prisma.$queryRaw<{ resetAt: Date }[]>`
    INSERT INTO "DailyUsage" ("id", "userId", "commandKey", "count", "resetAt")
    VALUES (${crypto.randomUUID()}, ${userId}, ${commandKey}, 1, ${resetAt})
    ON CONFLICT ("userId", "commandKey") DO UPDATE
    SET "count" = CASE
          WHEN "DailyUsage"."resetAt" <= NOW() THEN 1
          ELSE "DailyUsage"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "DailyUsage"."resetAt" <= NOW() THEN EXCLUDED."resetAt"
          ELSE "DailyUsage"."resetAt"
        END
    WHERE "DailyUsage"."resetAt" <= NOW()
       OR "DailyUsage"."count" < ${dailyLimit}
    RETURNING "resetAt"
  `;

  if (rows.length) return { allowed: true };

  const record = await prisma.dailyUsage.findUniqueOrThrow({
    where: { userId_commandKey: { userId, commandKey } },
    select: { resetAt: true },
  });
  return { allowed: false, resetAt: record.resetAt.getTime() };
}

async function handleCommand(
  client: Client,
  interaction: ChatInputCommandInteraction,
) {
  const command = client.commands.get(interaction.commandName);

  if (!command) {
    client.logger.warn(`No command matched for "${interaction.commandName}"`);
    return;
  }

  const { execute, options, cooldown, key, dailyLimit, ephemeral } =
    command.resolve(interaction);

  client.logger.debug(
    {
      interactionId: interaction.id,
      command: command.name,
      key,
      cooldown,
      dailyLimit,
      requiredPermissions: command.defaultMemberPermissions?.toString(),
    },
    "Command resolved",
  );

  const wrapped = createInteraction(interaction, options, ephemeral);

  if (!execute) {
    client.logger.warn(
      { interactionId: interaction.id, command: interaction.commandName, key },
      "No command handler resolved",
    );
    return;
  }

  LogInteraction(client, interaction, key);

  const privateInteraction =
    isConfessionInteraction(interaction) || isReportInteraction(interaction) || isMusicLinkInteraction(interaction);
  const userId = interaction.user.id;
  const actor = privateInteraction ? {} : { userId };

  const targets: NonNullable<
    Awaited<ReturnType<typeof accessibleGuildChannel>>
  >[] = [];
  if (command.category === "moderation" && interaction.guild) {
    const targetId = interaction.options.getChannel("channel")?.id;
    if (targetId && targetId !== interaction.channelId) {
      const member = await interaction.guild.members.fetch({
        user: interaction.user.id,
        force: true,
      });
      const target = await accessibleGuildChannel(
        interaction.guild,
        targetId,
        member,
      );
      if (!target) {
        await denyInteraction(
          interaction,
          "You don't have access to that channel.",
        );
        return;
      }
      targets.push(target);
    }
  }

  const access = await interactionCommandAccess(interaction, command, targets);
  if (access.error) {
    await denyInteraction(interaction, access.error);
    return;
  }

  const effectiveCooldown = access.cooldown ?? cooldown;
  if (effectiveCooldown) {
    const cooldownKey =
      access.cooldown === undefined ? key : `${interaction.guildId}:${key}`;
    const expires = client.useCooldown(cooldownKey, userId, effectiveCooldown);

    if (expires) {
      client.logger.debug(
        {
          interactionId: interaction.id,
          command: command.name,
          key,
          ...actor,
          expiresAt: expires,
        },
        "Command denied by cooldown",
      );
      await wrapped
        .reply({
          ...v2(
            new Container().text(
              Text(
                `You're on cooldown. Try again <t:${Math.ceil(expires / 1000)}:R>.`,
              ),
            ),
          ),
          ephemeral: true,
        })
        .catch(() => {});

      return;
    }
  }

  if (dailyLimit !== undefined) {
    const result = await consumeDailyUse(userId, key, dailyLimit);

    client.logger.debug(
      {
        interactionId: interaction.id,
        command: command.name,
        key,
        ...actor,
        dailyLimit,
        allowed: result.allowed,
      },
      "Command daily limit checked",
    );

    if (!result.allowed) {
      await wrapped
        .reply({
          ...v2(
            new Container().text(
              Text(
                `You've reached your daily limit. Try again <t:${Math.ceil(result.resetAt / 1000)}:R>.`,
              ),
            ),
          ),
          ephemeral: true,
        })
        .catch(() => {});

      return;
    }
  }

  const executionStartedAt = performance.now();
  client.logger.debug(
    { interactionId: interaction.id, command: command.name, key },
    "Command execution started",
  );
  try {
    await execute(client, wrapped);
    void prisma.commandUsage
      .upsert({
        where: { commandKey: key },
        create: { commandKey: key, count: 1n },
        update: { count: { increment: 1n } },
      })
      .catch((error) =>
        client.logger.warn({ err: error, key }, "Usage tracking failed"),
      );
    client.logger.debug(
      {
        interactionId: interaction.id,
        command: command.name,
        key,
        durationMs: Math.round(performance.now() - executionStartedAt),
        deferred: wrapped.isDeferred(),
        replied: wrapped.isReplied(),
      },
      "Command execution completed",
    );
  } catch (error) {
    client.logger.error(
      {
        ...(privateInteraction ? {} : { err: error }),
        interactionId: interaction.id,
        command: command.name,
        key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      `Error executing command "${command.name}"`,
    );

    const data = {
      ...v2(
        new Container().text(
          Text("Something went wrong running that command."),
        ),
      ),
      ephemeral: true,
    };

    await (
      wrapped.isReplied() ? wrapped.followUp(data) : wrapped.reply(data)
    ).catch(() => {});
  }
}

async function handleContextCommand(
  client: Client,
  interaction: ContextMenuCommandInteraction,
) {
  const lookupKey = interaction.commandType + ":" + interaction.commandName;
  const command = client.contextCommands.get(lookupKey);

  if (!command) {
    client.logger.warn(
      "No context command matched for " +
        JSON.stringify(interaction.commandName),
    );
    return;
  }

  const wrapped = createInteraction(interaction);
  const key = "context:" + lookupKey;

  client.logger.debug(
    {
      interactionId: interaction.id,
      command: command.name,
      key,
      cooldown: command.cooldown,
      dailyLimit: command.dailyLimit,
    },
    "Context command resolved",
  );

  LogInteraction(client, interaction, key);

  const access = await commandAccess(interaction, key, command.category);
  if (access.error) {
    await denyInteraction(interaction, access.error);
    return;
  }
  const effectiveCooldown = access.cooldown ?? command.cooldown;
  if (effectiveCooldown) {
    const cooldownKey =
      access.cooldown === undefined ? key : `${interaction.guildId}:${key}`;
    const expires = client.useCooldown(
      cooldownKey,
      interaction.user.id,
      effectiveCooldown,
    );

    if (expires) {
      client.logger.debug(
        {
          interactionId: interaction.id,
          command: command.name,
          key,
          expiresAt: expires,
        },
        "Context command denied by cooldown",
      );
      await wrapped.reply({
        ...v2(
          new Container().text(
            Text(
              "You are on cooldown. Try again <t:" +
                Math.ceil(expires / 1000) +
                ":R>.",
            ),
          ),
        ),
        ephemeral: true,
      });
      return;
    }
  }

  if (command.dailyLimit !== undefined) {
    const result = await consumeDailyUse(
      interaction.user.id,
      key,
      command.dailyLimit,
    );

    if (!result.allowed) {
      await wrapped.reply({
        ...v2(
          new Container().text(
            Text(
              "You have reached your daily limit. Try again <t:" +
                Math.ceil(result.resetAt / 1000) +
                ":R>.",
            ),
          ),
        ),
        ephemeral: true,
      });
      return;
    }
  }

  const executionStartedAt = performance.now();
  client.logger.debug(
    { interactionId: interaction.id, command: command.name, key },
    "Context command execution started",
  );
  try {
    await command.execute(client, wrapped);
    client.logger.debug(
      {
        interactionId: interaction.id,
        command: command.name,
        key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      "Context command execution completed",
    );
  } catch (error) {
    client.logger.error(
      {
        ...(isReportInteraction(interaction) ? {} : { err: error }),
        interactionId: interaction.id,
        command: command.name,
        key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      "Error executing context command " + JSON.stringify(command.name),
    );

    const data = {
      ...v2(
        new Container().text(Text("Something went wrong running that action.")),
      ),
      ephemeral: true,
    };

    await (
      wrapped.isReplied() || wrapped.isDeferred()
        ? wrapped.followUp(data)
        : wrapped.reply(data)
    ).catch(() => {});
  }
}

async function handleAutocomplete(
  client: Client,
  interaction: AutocompleteInteraction,
) {
  const command = client.commands.get(interaction.commandName);

  if (!command) {
    client.logger.warn(
      `No command matched for autocomplete "${interaction.commandName}"`,
    );
    return;
  }

  const execute = command.resolveAutocomplete(interaction);
  const wrapped = createInteraction(interaction);

  if (!execute) {
    client.logger.debug(
      {
        interactionId: interaction.id,
        command: interaction.commandName,
      },
      "Autocomplete has no handler",
    );
    return;
  }

  LogInteraction(client, interaction, interaction.commandName);

  const executionStartedAt = performance.now();
  client.logger.debug(
    { interactionId: interaction.id, command: command.name },
    "Autocomplete execution started",
  );
  try {
    const access = await interactionCommandAccess(interaction, command);
    if (access.error) {
      await interaction.respond([]);
      return;
    }
    await execute(client, wrapped);
    client.logger.debug(
      {
        interactionId: interaction.id,
        command: command.name,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      "Autocomplete execution completed",
    );
  } catch (error) {
    client.logger.error(
      { err: error },
      `Error handling autocomplete "${command.name}"`,
    );
    await replyInteractionError(client, interaction);
  }
}

async function handleComponent(
  client: Client,
  interaction: MessageComponentInteraction,
) {
  const parsed = parseComponentId(interaction.customId);

  if (!parsed) {
    client.logger.warn(`Invalid component ID "${interaction.customId}"`);
    return;
  }

  const type =
    interaction.componentType === ComponentType.Button ? "buttons" : "selects";

  const handler = client.interactionHandlers[type].get(
    `${parsed.feature}:${parsed.action}`,
  );

  if (!handler) {
    client.logger.warn(
      `No ${type.slice(0, -1)} handler matched for "${parsed.feature}:${parsed.action}"`,
    );
    return;
  }

  client.logger.debug(
    {
      interactionId: interaction.id,
      componentType: type.slice(0, -1),
      feature: parsed.feature,
      action: parsed.action,
      handler: handler.key,
    },
    "Component handler resolved",
  );
  LogInteraction(client, interaction, handler.key);
  const executionStartedAt = performance.now();
  try {
    if (!(await componentAvailable(client, interaction, parsed.feature)))
      return;
    await handler.execute(client, createInteraction(interaction), parsed);
    client.logger.debug(
      {
        interactionId: interaction.id,
        handler: handler.key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      "Component execution completed",
    );
  } catch (error) {
    client.logger.error(
      {
        ...(isConfessionInteraction(interaction) || isReportInteraction(interaction) || isMusicLinkInteraction(interaction)
          ? {}
          : { err: error }),
        interactionId: interaction.id,
        handler: handler.key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      `Error handling ${type.slice(0, -1)} "${handler.key}"`,
    );
    await replyInteractionError(client, interaction);
  }
}

async function handleModal(
  client: Client,
  interaction: ModalSubmitInteraction,
) {
  const parsed = parseComponentId(interaction.customId);

  if (!parsed) {
    client.logger.warn(`Invalid modal ID "${interaction.customId}"`);
    return;
  }

  const handler = client.interactionHandlers.modals.get(
    `${parsed.feature}:${parsed.action}`,
  );

  if (!handler) {
    client.logger.warn(
      `No modal handler matched for "${parsed.feature}:${parsed.action}"`,
    );
    return;
  }

  client.logger.debug(
    {
      interactionId: interaction.id,
      feature: parsed.feature,
      action: parsed.action,
      handler: handler.key,
    },
    "Modal handler resolved",
  );
  LogInteraction(client, interaction, handler.key);
  const executionStartedAt = performance.now();
  try {
    if (!(await componentAvailable(client, interaction, parsed.feature)))
      return;
    await handler.execute(client, createInteraction(interaction), parsed);
    client.logger.debug(
      {
        interactionId: interaction.id,
        handler: handler.key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      "Modal execution completed",
    );
  } catch (error) {
    client.logger.error(
      {
        ...(isConfessionInteraction(interaction) || isReportInteraction(interaction) || isMusicLinkInteraction(interaction)
          ? {}
          : { err: error }),
        interactionId: interaction.id,
        handler: handler.key,
        durationMs: Math.round(performance.now() - executionStartedAt),
      },
      `Error handling modal "${handler.key}"`,
    );
    await replyInteractionError(client, interaction);
  }
}

async function denyInteraction(
  interaction:
    | ChatInputCommandInteraction
    | ContextMenuCommandInteraction
    | MessageComponentInteraction
    | ModalSubmitInteraction,
  content: string,
) {
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function componentAvailable(
  client: Client,
  interaction: MessageComponentInteraction | ModalSubmitInteraction,
  feature: string,
) {
  const name = feature === "verification" ? "verify" : feature;
  const command = client.commands.get(name);
  if (!command) return true;
  const access = await interactionCommandAccess(
    interaction,
    {
      name,
      category: command.category,
      defaultMemberPermissions: command.defaultMemberPermissions,
      moduleId: command.moduleId ?? moduleForComponent(feature),
    },
    [],
    command.category === "moderation",
  );
  if (!access.error) return true;
  await denyInteraction(interaction, access.error);
  return false;
}
