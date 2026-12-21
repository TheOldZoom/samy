import InteractionHandler from "@/interaction/Handler";
import { submitMusicLink } from "@/music/discord";

export default new InteractionHandler({
  feature: "music",
  action: "link",
  execute: (_, interaction, component) =>
    submitMusicLink(interaction, component.id),
});
