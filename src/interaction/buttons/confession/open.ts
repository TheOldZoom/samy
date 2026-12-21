import { openConfession } from "@/confessions/discord";
import InteractionHandler from "@/interaction/Handler";

export default new InteractionHandler({
  feature: "confession",
  action: "open",
  execute: (client, interaction) => openConfession(client, interaction, true),
});
