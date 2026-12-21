import { moderateConfession } from "@/confessions/discord";
import InteractionHandler from "@/interaction/Handler";

export default new InteractionHandler({
  feature: "confession",
  action: "approve",
  execute: (client, interaction, { id }) =>
    moderateConfession(client, interaction, "approve", id),
});
