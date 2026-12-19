import {
  ApplicationCommandOptionType,
  escapeMarkdown,
} from "discord.js";

import Command, { Subcommand } from "@/classes/Command";
import prisma from "@/libs/Prisma";
import {
  formatMonthDay,
  parseBirthdayDate,
} from "@/utils/birthday";
import { icons } from "@/utils/icons";
import { normalizeTimeZone, suggestTimeZones } from "@/utils/timezone";
import { Container, Text, v2 } from "@/utils/ui/components";

const timezoneOption = {
  name: "timezone",
  description: "Timezone such as America/New_York",
  type: ApplicationCommandOptionType.String,
  required: false,
  autocomplete: true,
} as const;

function error(message: string) {
  return {
    ...v2(new Container().text(Text(`${icons.Wrong} · ${message}`))),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

function success(content: string) {
  return {
    ...v2(
      new Container().text(
        Text(`-# ${icons.bday} · Birthday`),
        Text(content),
      ),
    ),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

async function autocompleteTimezone(
  _client: Parameters<NonNullable<Subcommand["autocomplete"]>>[0],
  interaction: Parameters<NonNullable<Subcommand["autocomplete"]>>[1],
) {
  const focused = interaction.options.getFocused(true);
  await interaction.autocomplete({
    choices: suggestTimeZones(String(focused.value)),
  });
}

function parseTimeZone(value: string) {
  try {
    return normalizeTimeZone(value);
  } catch {
    return null;
  }
}

export default new Command({
  category: "social",
  name: "birthday",
  description: "Manage your birthday",
  everywhere: true,
  ephemeral: true,
  subcommands: [
    new Subcommand({
      name: "set",
      description: "Save your birthday",
      options: [
        {
          name: "date",
          description: "Your birthday, for example 12-25 or 1995-12-25",
          type: ApplicationCommandOptionType.String,
          required: true,
        },
        timezoneOption,
      ],
      autocomplete: autocompleteTimezone,
      async execute(_client, interaction) {
        await interaction.defer();

        const parsed = parseBirthdayDate(
          interaction.getOptionValue(
            "date",
            ApplicationCommandOptionType.String,
          )!,
        );
        if (!parsed) {
          await interaction.reply(
            error("Enter a valid birthday like 12-25 or 1995-12-25."),
          );
          return;
        }

        const timezoneInput = interaction.getOptionValue(
          "timezone",
          ApplicationCommandOptionType.String,
        );
        let timezone: string;
        if (timezoneInput) {
          timezone = parseTimeZone(timezoneInput) ?? "";
          if (!timezone) {
            await interaction.reply(
              error("Choose a valid timezone from autocomplete."),
            );
            return;
          }
        } else {
          const user = await prisma.user.findUnique({
            where: { id: interaction.user.id },
            select: { timezone: true },
          });
          timezone = user?.timezone ?? "UTC";
        }

        await prisma.birthday.upsert({
          where: { userId: interaction.user.id },
          create: {
            userId: interaction.user.id,
            month: parsed.month,
            day: parsed.day,
            timezone,
          },
          update: {
            month: parsed.month,
            day: parsed.day,
            timezone,
          },
        });

        await interaction.reply(
          success(
            `**${escapeMarkdown(formatMonthDay(parsed.month, parsed.day))}** saved for **${escapeMarkdown(interaction.user.username)}** in \`${escapeMarkdown(timezone.replaceAll("_", " "))}\`.`,
          ),
        );
      },
    }),
    new Subcommand({
      name: "remove",
      description: "Remove your birthday",
      async execute(_client, interaction) {
        await interaction.defer();

        const result = await prisma.birthday.delete({
          where: { userId: interaction.user.id },
        }).catch(() => null);

        await interaction.reply(
          result
            ? success("Your birthday was removed.")
            : error("You don't have a birthday saved."),
        );
      },
    }),
    new Subcommand({
      name: "view",
      description: "Show your birthday",
      async execute(_client, interaction) {
        await interaction.defer();

        const birthday = await prisma.birthday.findUnique({
          where: { userId: interaction.user.id },
        });

        if (!birthday) {
          await interaction.reply(
            error("You don't have a birthday saved."),
          );
          return;
        }

        await interaction.reply(
          success(
            `**${escapeMarkdown(formatMonthDay(birthday.month, birthday.day))}** · \`${escapeMarkdown((birthday.timezone ?? "UTC").replaceAll("_", " "))}\``,
          ),
        );
      },
    }),
  ],
});