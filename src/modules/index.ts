import type Client from "@/classes/Client";
import afkMessages from "./events/afkMessages";
import afkReady from "./events/afkReady";
import { announceBirthdays } from "./events/birthday";
import { expireModerationActions } from "./events/moderationExpiry";
import forcedNickAdd from "./events/forcedNickAdd";
import forcedNickUpdate from "./events/forcedNickUpdate";
import forcedNickReady from "./events/forcedNickReady";
import jailMemberAdd from "./events/jailMemberAdd";
import jailChannelCreate from "./events/jailChannelCreate";
import links from "./events/links";
import { Events } from "discord.js";
import Event from "@/classes/Event";
import { refreshInviteCache, clearInviteCache } from "@/libs/InviteTracking";
import { boostThanks, createStickyService, welcomeDm } from "./messages";
import { registerAutoMod } from "./automod";
import { ModuleRegistry } from "./runtime";
import { expireConfessions } from "@/confessions/store";
import { fmCommand, scrobbleCommand } from "@/music/discord";
import { expireReports } from "@/reports/store";

function scheduledService(
  client: Client,
  name: string,
  work: (client: Client) => Promise<void>,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  const run = () => {
    running ??= work(client)
      .catch((error) => client.logger.error({ err: error }, `${name} failed`))
      .finally(() => {
        running = undefined;
      });
  };
  return {
    ready: new Event({
      name: Events.ClientReady,
      once: true,
      execute() {
        run();
        timer = setInterval(run, 60_000).unref();
      },
    }),
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}

export function createModuleRegistry(client: Client) {
  const registry = new ModuleRegistry(client);
  registerAutoMod(registry, client);
  registry.register("music", ({ registerCommand }) => {
    registerCommand(fmCommand);
    registerCommand(scrobbleCommand);
  });
  registry.register("moderation", ({ registerEvent, onCleanup }) => {
    registerEvent(jailChannelCreate);
    registerEvent(jailMemberAdd);
    registerEvent(forcedNickAdd);
    registerEvent(forcedNickUpdate);
    registerEvent(forcedNickReady);
    // Expire actions already issued, even when new moderation actions are disabled.
    const service = scheduledService(
      client,
      "Moderation expiry check",
      expireModerationActions,
    );
    registerEvent(service.ready);
    onCleanup(service.stop);
    const confessions = scheduledService(
      client,
      "Confession cleanup",
      async () => {
        if (!client.shard || client.shard.ids.includes(0))
          await expireConfessions();
      },
    );
    registerEvent(confessions.ready);
    onCleanup(confessions.stop);
    const reports = scheduledService(client, "Report cleanup", async () => {
      if (!client.shard || client.shard.ids.includes(0)) await expireReports();
    });
    registerEvent(reports.ready);
    onCleanup(reports.stop);
  });
  registry.register("afk", ({ registerEvent }) => {
    registerEvent(afkReady);
    registerEvent(afkMessages);
  });
  registry.register("invites", ({ registerEvent, onCleanup }) => {
    registerEvent(
      new Event({
        name: Events.ClientReady,
        once: true,
        async execute() {
          for (const guild of client.guilds.cache.values())
            await refreshInviteCache(guild);
        },
      }),
    );
    registerEvent(
      new Event({
        name: Events.GuildCreate,
        execute: (_, guild) => refreshInviteCache(guild),
      }),
    );
    registerEvent(
      new Event({
        name: Events.GuildDelete,
        execute: (_, guild) => clearInviteCache(guild.id),
      }),
    );
    onCleanup(() => {
      for (const id of client.guilds.cache.keys()) clearInviteCache(id);
    });
  });
  registry.register("mention-links", ({ registerEvent }) =>
    registerEvent(links),
  );
  registry.register("birthdays", ({ registerEvent, onCleanup }) => {
    const service = scheduledService(
      client,
      "Birthday check",
      announceBirthdays,
    );
    registerEvent(service.ready);
    onCleanup(service.stop);
  });
  registry.register("welcome-dms", ({ registerEvent }) =>
    registerEvent(welcomeDm),
  );
  registry.register("boost-thanks", ({ registerEvent }) =>
    registerEvent(boostThanks),
  );
  registry.register("sticky-messages", ({ registerEvent, onCleanup }) => {
    const service = createStickyService(client);
    registerEvent(service.event);
    onCleanup(service.stop);
  });
  return registry;
}
