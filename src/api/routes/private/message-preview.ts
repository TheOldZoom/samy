import { buildScriptMessage } from "@/libs/scripting";
import { str, type Body } from "../../http/private-response";

export function messagePreviewRoute(body: Body) {
  const script = str(body.script);
  if (!script || script.length > 16000)
    return Response.json(
      { error: { message: "Enter a valid script" } },
      { status: 400 },
    );
  const built = buildScriptMessage(script);
  return built.success
    ? Response.json({ data: built.message })
    : Response.json({ error: { message: built.error } }, { status: 400 });
}
