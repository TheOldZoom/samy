import Command from "@/classes/Command";
import { openConfession } from "@/confessions/discord";

export default new Command({
  name: "confess",
  description: "Submit an anonymous confession.",
  cooldown: 0,
  execute: (client, interaction) => openConfession(client, interaction),
});
