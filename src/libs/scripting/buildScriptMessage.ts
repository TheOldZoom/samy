import {
  MessageFlags,
  type APIEmbed,
  type APIMessageTopLevelComponent,
  type APIActionRowComponent,
  type APIButtonComponent,
  ComponentType,
} from "discord.js";

import { isScriptError } from "./common/ScriptError";
import { compileCv2Script } from "./cv2";
import type { Cv2ValidationOptions } from "./cv2/types/ComponentDefinition";
import { detectScriptKind, mergeMessageContent } from "./detectScriptKind";
import { MESSAGE_CONTENT_LIMIT } from "./embed/ast/nodes/ContentNode";
import { compileEmbedScript, compileMultiEmbedScripts } from "./embed";
import { CV2_LIMITS } from "./common/limits";
import { EMBED_LIMITS } from "./common/limits";

const MAX_EMBEDS = 10;
const MAX_ACTION_ROWS = 5;

export type ScriptMessageKind = "text" | "embed" | "multi-embed" | "cv2";

export interface ScriptMessageBody {
  content?: string;
  embeds?: APIEmbed[];
  components?: APIMessageTopLevelComponent[];
  flags?: MessageFlags.IsComponentsV2;
}

export interface ScriptMessage {
  kind: ScriptMessageKind;
  body: ScriptMessageBody;
  deleteMs?: number;
  limits?: MessageLimitsInfo;
}

export interface MessageLimitsInfo {
  components: { current: number; max: number };
  text: { current: number; max: number };
  images: { current: number; max: number };
}

export type BuildScriptMessageResult =
  { success: true; message: ScriptMessage } | { success: false; error: string };

function fail(error: string): BuildScriptMessageResult {
  return { success: false, error };
}

function calculateLimits(
  kind: ScriptMessageKind,
  body: ScriptMessageBody,
  detectedContent?: string,
): MessageLimitsInfo {
  let componentsCurrent = 0;
  let componentsMax = 0;
  let textCurrent = 0;
  let textMax = 0;
  let imagesCurrent = 0;
  let imagesMax = 0;

  if (kind === "cv2") {
    // CV2: top-level components (containers, sections, text displays, media galleries, separators, action rows)
    componentsCurrent = body.components?.length ?? 0;
    componentsMax = CV2_LIMITS.topLevelComponents; // 40

    // Text content in CV2 (from text displays, sections, etc.)
    let textContent = 0;
    if (body.components) {
      for (const c of body.components) {
        if (c.type === ComponentType.TextDisplay) {
          textContent += (c as { content?: string }).content?.length ?? 0;
        } else if (c.type === ComponentType.Section) {
          const section = c as { components?: Array<{ content?: string }> };
          for (const tc of section.components ?? []) {
            textContent += tc.content?.length ?? 0;
          }
        } else if (c.type === ComponentType.Container) {
          const container = c as {
            components?: Array<{
              type: number;
              content?: string;
              components?: Array<{ content?: string }>;
            }>;
          };
          for (const child of container.components ?? []) {
            if (child.type === ComponentType.TextDisplay) {
              textContent +=
                (child as { content?: string }).content?.length ?? 0;
            } else if (child.type === ComponentType.Section) {
              for (const tc of (
                child as { components?: Array<{ content?: string }> }
              ).components ?? []) {
                textContent += tc.content?.length ?? 0;
              }
            }
          }
        }
      }
    }
    textCurrent = textContent + (detectedContent?.length ?? 0);
    textMax = CV2_LIMITS.textContent; // 4000

    // Images in CV2: gallery items + thumbnails in sections
    let imageCount = 0;
    if (body.components) {
      for (const c of body.components) {
        if (c.type === ComponentType.MediaGallery) {
          const gallery = c as { items?: Array<{ media?: { url?: string } }> };
          imageCount += gallery.items?.length ?? 0;
        } else if (c.type === ComponentType.Section) {
          const section = c as { accessory?: { type?: number } };
          if (section.accessory?.type === ComponentType.Thumbnail) {
            imageCount += 1;
          }
        } else if (c.type === ComponentType.Container) {
          const container = c as {
            components?: Array<{
              type: number;
              accessory?: { type?: number };
              items?: Array<{ media?: { url?: string } }>;
            }>;
          };
          for (const child of container.components ?? []) {
            if (child.type === ComponentType.MediaGallery) {
              imageCount +=
                (child as { items?: Array<{ media?: { url?: string } }> }).items
                  ?.length ?? 0;
            } else if (child.type === ComponentType.Section) {
              if (
                (child as { accessory?: { type?: number } }).accessory?.type ===
                ComponentType.Thumbnail
              ) {
                imageCount += 1;
              }
            }
          }
        }
      }
    }
    imagesCurrent = imageCount;
    imagesMax =
      CV2_LIMITS.galleryItems +
      CV2_LIMITS.sectionTextDisplays * CV2_LIMITS.topLevelComponents; // approximate
  } else if (kind === "embed" || kind === "multi-embed") {
    // Embeds: action rows (button rows) = components
    componentsCurrent = body.components?.length ?? 0;
    componentsMax = MAX_ACTION_ROWS; // 5 rows

    // Text: content + embed descriptions/titles/fields
    const embeds = body.embeds ?? [];
    let textLength = body.content?.length ?? 0;
    for (const embed of embeds) {
      textLength += embed.title?.length ?? 0;
      textLength += embed.description?.length ?? 0;
      for (const field of embed.fields ?? []) {
        textLength += field.name.length + field.value.length;
      }
      textLength += embed.footer?.text?.length ?? 0;
      textLength += embed.author?.name?.length ?? 0;
    }
    textCurrent = textLength;
    textMax = MESSAGE_CONTENT_LIMIT; // 4000 (message content limit)

    // Images: thumbnail + image per embed (max 10 embeds = 20 images)
    imagesCurrent = embeds.reduce((count, embed) => {
      return count + (embed.thumbnail ? 1 : 0) + (embed.image ? 1 : 0);
    }, 0);
    imagesMax = MAX_EMBEDS * 2; // 20
  } else {
    // Text message
    componentsCurrent = 0;
    componentsMax = 0;
    textCurrent = body.content?.length ?? 0;
    textMax = MESSAGE_CONTENT_LIMIT;
    imagesCurrent = 0;
    imagesMax = 0;
  }

  return {
    components: { current: componentsCurrent, max: componentsMax },
    text: { current: textCurrent, max: textMax },
    images: { current: imagesCurrent, max: imagesMax },
  };
}

function contentTooLong(content: string | undefined): string | null {
  if (content && content.length > MESSAGE_CONTENT_LIMIT) {
    return `Message content cannot exceed ${MESSAGE_CONTENT_LIMIT} characters (got ${content.length}).`;
  }

  return null;
}

export function buildScriptMessage(
  script: string,
  options?: Cv2ValidationOptions,
): BuildScriptMessageResult {
  let detected;

  try {
    detected = detectScriptKind(script);
  } catch (error) {
    if (isScriptError(error)) {
      return fail(`Invalid script: ${error.message}`);
    }

    throw error;
  }

  if (detected.kind === "text") {
    if (!detected.source.trim()) return fail("Empty message.");

    const tooLong = contentTooLong(detected.source);
    if (tooLong) return fail(tooLong);

    return {
      success: true,
      message: {
        kind: "text",
        body: { content: detected.source },
        deleteMs: detected.deleteMs,
        limits: calculateLimits(
          "text",
          { content: detected.source },
          detected.source,
        ),
      },
    };
  }

  if (detected.kind === "cv2") {
    if (!detected.source) return fail("Missing cv2 script.");

    const compiled = compileCv2Script(detected.source, {
      prependText: detected.content,
      thumbnailUrlVariable: options?.thumbnailUrlVariable,
    });

    if (!compiled.success) {
      return fail(`Invalid script: ${compiled.error.message}`);
    }

    return {
      success: true,
      message: {
        kind: "cv2",
        body: {
          flags: MessageFlags.IsComponentsV2,
          components: compiled.result.components,
        },
        deleteMs: compiled.result.deleteMs ?? detected.deleteMs,
        limits: calculateLimits(
          "cv2",
          { components: compiled.result.components },
          detected.content,
        ),
      },
    };
  }

  if (!detected.source) return fail("Missing embed script.");

  if (detected.kind === "multi-embed") {
    const compiled = compileMultiEmbedScripts(detected.source);

    if (!compiled.success) {
      return fail(`Invalid script: ${compiled.error.message}`);
    }

    const embeds = compiled.result.embeds.map(({ embed }) => embed);
    const components = compiled.result.embeds.flatMap(
      ({ components }) => components,
    );

    if (embeds.length > MAX_EMBEDS) {
      return fail(`Messages can have at most ${MAX_EMBEDS} embeds.`);
    }

    if (components.length > MAX_ACTION_ROWS) {
      return fail(
        `Messages can have at most ${MAX_ACTION_ROWS} rows of buttons (${MAX_ACTION_ROWS * 5} buttons).`,
      );
    }

    const content = mergeMessageContent(
      detected.content,
      compiled.result.content,
    );

    const tooLong = contentTooLong(content);
    if (tooLong) return fail(tooLong);

    return {
      success: true,
      message: {
        kind: "multi-embed",
        body: {
          ...(content ? { content } : {}),
          embeds,
          ...(components.length > 0 ? { components } : {}),
        },
        deleteMs: compiled.result.deleteMs ?? detected.deleteMs,
        limits: calculateLimits(
          "multi-embed",
          {
            content,
            embeds,
            components: components.length > 0 ? components : undefined,
          },
          detected.content,
        ),
      },
    };
  }

  const compiled = compileEmbedScript(detected.source);

  if (!compiled.success) {
    return fail(`Invalid script: ${compiled.error.message}`);
  }

  const content = mergeMessageContent(
    detected.content,
    compiled.result.content,
  );

  const tooLong = contentTooLong(content);
  if (tooLong) return fail(tooLong);

  return {
    success: true,
    message: {
      kind: "embed",
      body: {
        ...(content ? { content } : {}),
        embeds: [compiled.result.embed],
        ...(compiled.result.components.length > 0
          ? { components: compiled.result.components }
          : {}),
      },
      deleteMs: compiled.result.deleteMs ?? detected.deleteMs,
      limits: calculateLimits(
        "embed",
        {
          content,
          embeds: [compiled.result.embed],
          components:
            compiled.result.components.length > 0
              ? compiled.result.components
              : undefined,
        },
        detected.content,
      ),
    },
  };
}
