import InteractionHandler from "@/interaction/Handler";
import { submitMessageReport } from "@/reports/discord";

export default new InteractionHandler({
  feature: "message-report",
  action: "submit",
  execute: (client, interaction, { id }) =>
    submitMessageReport(client, interaction, id),
});
