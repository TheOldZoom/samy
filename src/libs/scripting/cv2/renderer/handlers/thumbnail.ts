import { Thumbnail } from "@/utils/ui/components";
import { resolveValue } from "../../../common/value/resolveValue";
import type { ThumbnailNode } from "../../ast/nodes/ThumbnailNode";
import type { Cv2NodeRenderer } from "./types";

export const thumbnailRenderer: Cv2NodeRenderer<ThumbnailNode> = {
  kind: "thumbnail",
  render(node, context) {
    const description = node.description
      ? resolveValue(
          node.description,
          context.variables,
          context.resolver,
        ).trim()
      : "";
    return Thumbnail(
      resolveValue(node.value, context.variables, context.resolver).trim(),
      {
        ...(description ? { description } : {}),
        ...(node.spoiler ? { spoiler: true } : {}),
      },
    );
  },
};
