import {
  ActionRow,
  Buttons,
  Container,
  Separator,
  Text,
  v2,
} from "@/utils/ui/components";
import { icons } from "@/utils/icons";

function verificationUrl(token: string) {
  const website = (
    process.env.WEBSITE_URL ?? "https://samy.zoomhub.xyz"
  ).replace(/\/$/, "");
  const url = new URL("/verify", website);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

export function verificationResponse(
  message: string,
  link?: { token: string; expiresAt: string },
) {
  const container = new Container().text(
    Text(`-# ${icons.verified} · Verification`),
    Text(link ? "## Your verification page is ready" : `## ${message}`),
  );

  if (link) {
    const expiresAt = Math.floor(new Date(link.expiresAt).getTime() / 1000);
    container
      .text(Text(message))
      .separator(Separator())
      .text(
        Text(
          `This private link expires <t:${expiresAt}:R> and can only be used once.`,
        ),
      )
      .actionRow(
        ActionRow(
          Buttons.link(
            "Open verification page",
            verificationUrl(link.token),
            icons.link,
          ),
        ),
      );
  }

  return {
    ...v2(container),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}
