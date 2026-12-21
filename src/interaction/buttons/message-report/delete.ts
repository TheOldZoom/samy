import InteractionHandler from "@/interaction/Handler";
import { moderateMessageReport } from "@/reports/discord";

export default new InteractionHandler({
  feature: "message-report",
  action: "delete",
  execute: (client, interaction, { id }) =>
    moderateMessageReport(client, interaction, "delete", id),
});
