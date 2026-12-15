import type Client from "@/classes/Client";
import { publicJson } from "../../http/public-response";

export function commandsRoute(client: Client, headers: Record<string, string>) {
  return publicJson(
    {
      data: [...client.commands.values()]
        .filter((command) => command.name !== "debug")
        .map((command) => ({
          name: command.name,
          description: command.data.description,
          category: command.category,
          options: command.data.options ?? [],
          permissions: command.data.default_member_permissions ?? null,
          cooldown: command.cooldown ?? null,
          cooldowns: Object.fromEntries([
            ...[...command.subcommands.values()].map((sub) => [
              sub.name,
              sub.cooldown,
            ]),
            ...[...command.subcommandGroups.values()].flatMap((group) =>
              [...group.subcommands.values()].map((sub) => [
                `${group.name} ${sub.name}`,
                sub.cooldown,
              ]),
            ),
          ]),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      updatedAt: new Date().toISOString(),
    },
    200,
    headers,
  );
}
