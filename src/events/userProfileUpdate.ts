import { Events } from "discord.js";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";

export default new Event({
  name: Events.UserUpdate,
  execute: async (_client, previous, user) => {
    const { id, username, avatar } = user;
    if (previous.username === username && previous.avatar === avatar) return;

    await prisma.user.updateMany({
      where: { id },
      data: { username, avatar },
    });
  },
});
