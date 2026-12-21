import InteractionHandler from "@/interaction/Handler";
import { submitMusicLink } from "@/music/discord";

export default new InteractionHandler({
  feature: "music",
  action: "link",
  execute: (client, interaction, component) =>
    submitMusicLink(client, interaction, component.id),
});
