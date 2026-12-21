import { submitConfession } from "@/confessions/discord";
import InteractionHandler from "@/interaction/Handler";

export default new InteractionHandler({
  feature: "confession",
  action: "submit",
  execute: (client, interaction, { id }) =>
    submitConfession(client, interaction, id),
});
