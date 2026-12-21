import InteractionHandler from "@/interaction/Handler";
import { moderateMessageReport } from "@/reports/discord";

export default new InteractionHandler({
  feature: "message-report",
  action: "dismiss",
  execute: (client, interaction, { id }) =>
    moderateMessageReport(client, interaction, "dismiss", id),
});
