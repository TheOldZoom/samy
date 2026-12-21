import type { ScriptValue } from "../../../common/value/ValueNode";
import { resolveValue } from "../../../common/value/resolveValue";
import { ScriptError } from "../../../common/ScriptError";
import { isHttpUrl } from "../../../common/parseHelpers";
import type { Cv2Node } from "../../types/ComponentDefinition";
import type { Cv2ComponentDefinition } from "../../types/ComponentDefinition";
import { requireArgCount, requireNonEmpty } from "../../types/argHelpers";

export interface ThumbnailNode extends Cv2Node {
  readonly kind: "thumbnail";
  readonly value: ScriptValue;
  readonly description?: ScriptValue;
  readonly spoiler?: boolean;
}

export const thumbnailComponent: Cv2ComponentDefinition<ThumbnailNode> = {
  name: "thumbnail",

  create(token, args) {
    requireArgCount("thumbnail", args, 1, 3, token);
    requireNonEmpty("thumbnail", args[0]!, token, "thumbnail url");
    const spoiler = args[2] && resolveValue(args[2]).trim().toLowerCase();
    if (spoiler !== undefined && spoiler !== "spoiler") {
      throw new ScriptError(
        "INVALID_ARGUMENT",
        'Use "spoiler" as the third thumbnail argument.',
        token,
      );
    }
    return {
      kind: "thumbnail",
      token,
      value: args[0]!,
      description: args[1],
      spoiler: spoiler === "spoiler",
    };
  },

  validate(node, context) {
    const raw = resolveValue(node.value).trim();
    if (node.description && resolveValue(node.description).length > 1024) {
      context.addError(
        new ScriptError(
          "LIMIT_EXCEEDED",
          "Thumbnail alt text cannot exceed 1024 characters.",
          node.token,
        ),
      );
    }
    if (raw !== context.thumbnailUrlVariable && !isHttpUrl(raw)) {
      context.addError(
        new ScriptError(
          "INVALID_VALUE",
          `Invalid thumbnail url "${raw}". Expected an http(s) URL.`,
          node.token,
        ),
      );
    }
  },
};
