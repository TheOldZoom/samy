import {
  GatewayDispatchEvents,
  type GatewayGuildMemberAddDispatchData,
  type GatewayGuildMemberRemoveDispatchData,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { GuildMembershipEventKind } from "@/libs/prisma/enums";

export function trackGuildMembership(client: Client) {
  const trackingStartedAt = Date.now();

  function record(
    { guild_id: guildId, user }: GatewayGuildMemberRemoveDispatchData,
    kind: GuildMembershipEventKind,
    occurredAt: Date,
  ) {
    void prisma.guildMembershipEvent
      .createMany({
        data: {
          guildId,
          userId: user.id,
          kind,
          occurredAt,
          isBot: user.bot ?? false,
        },
        skipDuplicates: true,
      })
      .catch((error: unknown) => {
        client.logger.error(
          { err: error, guildId, kind },
          "Could not record guild membership event",
        );
      });
  }

  // Read gateway dispatches directly because discord.js can omit uncached leaves.
  client.ws.on(
    GatewayDispatchEvents.GuildMemberAdd,
    (event: GatewayGuildMemberAddDispatchData) => {
      const occurredAt = event.joined_at
        ? new Date(event.joined_at)
        : new Date();
      const joinedAt = occurredAt.getTime();
      // Discord can dispatch member-add events for people already in the guild.
      if (Number.isFinite(joinedAt) && joinedAt >= trackingStartedAt)
        record(event, GuildMembershipEventKind.JOIN, occurredAt);
    },
  );

  client.ws.on(
    GatewayDispatchEvents.GuildMemberRemove,
    (event: GatewayGuildMemberRemoveDispatchData) => {
      record(event, GuildMembershipEventKind.LEAVE, new Date());
    },
  );
}
