import { ChannelType, PermissionFlagsBits } from "discord.js";
import InteractionHandler from "@/interaction/Handler";
import { response } from "@/utils/moderation";
import { withModerationLock } from "@/utils/moderationLocks";
import { v2, Container, Text } from "@/utils/ui/components";
import { icons } from "@/utils/icons";
import {
  accessibleGuildChannel,
  interactionCommandAccess,
} from "@/utils/moderationAccess";
export default new InteractionHandler({
  feature: "nuke",
  action: "confirm",
  async execute(client, i, component) {
    if (!i.isButton() || !i.guild || !component.id) return;
    const [invoker, id] = component.id.split(".");
    if (i.user.id !== invoker)
      return await i.reply(
        response(
          "Only the moderator who opened this confirmation can use it.",
          true,
        ),
      );
    const command = client.commands.get("nuke");
    if (
      !id ||
      !command ||
      !i.memberPermissions?.has(PermissionFlagsBits.Administrator)
    )
      return await i.reply(
        response("You no longer have administrator permission.", true),
      );
    const guild = i.guild;
    await i.deferUpdate();
    await withModerationLock(guild.id, id, "nuke", async () => {
      const member = await guild.members.fetch({
        user: i.user.id,
        force: true,
      });
      if (!member.permissions.has(PermissionFlagsBits.Administrator))
        return await i.followUp(
          response("You no longer have administrator permission.", true),
        );
      const target = await accessibleGuildChannel(guild, id, member);
      const old = target?.channel;
      if (
        !target ||
        !old ||
        (old.type !== ChannelType.GuildText &&
          old.type !== ChannelType.GuildAnnouncement)
      )
        return await i.followUp(
          response("That channel no longer exists.", true),
        );
      const access = await interactionCommandAccess(
        {
          guild,
          guildId: guild.id,
          member,
          memberPermissions: i.memberPermissions,
          channelId: i.channelId,
          channel: i.channel,
        },
        command,
        [target],
      );
      if (access.error) return await i.followUp(response(access.error, true));
      if (
        [
          guild.rulesChannelId,
          guild.publicUpdatesChannelId,
          guild.systemChannelId,
        ].includes(id)
      )
        return await i.followUp(
          response("Discord-designated server channels cannot be nuked.", true),
        );
      if (
        !old
          .permissionsFor(await guild.members.fetchMe())
          ?.has(PermissionFlagsBits.ManageChannels)
      )
        return await i.followUp(
          response(
            "Samy needs Manage Channels to recreate that channel.",
            true,
          ),
        );
      const replacement = await old.clone({ reason: `Nuked by ${i.user.tag}` });
      try {
        await replacement.setPosition(old.position);
        await old.delete(`Nuked by ${i.user.tag}`);
      } catch {
        const original = await i.guild.channels
          .fetch(id, { force: true })
          .catch(() => null);
        const cleaned = original
          ? await replacement
              .delete("Cleaning up failed channel recreation")
              .then(() => true)
              .catch(() => false)
          : false;
        await i.editReply(
          v2(
            new Container().text(
              Text(`-# ${icons.deletechannel} · Channel recreation`),
              Text(
                cleaned
                  ? "Could not recreate the channel. The original channel is still available."
                  : `Could not finish recreating the channel. Check ${replacement} and the original channel before trying again.`,
              ),
            ),
          ),
        );
        return;
      }
      if ("send" in replacement)
        await replacement
          .send(
            v2(
              new Container().text(
                Text(`-# ${icons.deletechannel} · Channel recreation`),
                Text(`Channel recreated by <@${i.user.id}>.`),
              ),
            ),
          )
          .catch(() => null);
      await i.editReply(
        v2(
          new Container().text(
            Text(`-# ${icons.deletechannel} · Channel recreation`),
            Text(`Recreated ${replacement}.`),
          ),
        ),
      );
    });
  },
});
