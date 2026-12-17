import { describe, expect, test } from "bun:test";
import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
  type APIActionRowComponent,
  type APIMessageTopLevelComponent,
  type Guild,
} from "discord.js";
import {
  appendDmSourceFooter,
  buildDefaultInvokeMessage,
  buildInvokeMessage,
  invokeTypeFromAction,
  renderInvokeMessage,
  sampleInvokeContext,
} from "./invokeMessages";
import type { ScriptMessage } from "./scripting";

const guild = {
  id: "123456789012345678",
  name: "Test Server",
  roles: { cache: { map: () => [] } },
} as unknown as Guild;

function actionRows(
  components: APIMessageTopLevelComponent[] = [],
): APIActionRowComponent<APIButtonComponent>[] {
  const rows: APIActionRowComponent<APIButtonComponent>[] = [];
  for (const component of components) {
    if (component.type === ComponentType.ActionRow)
      rows.push(component as APIActionRowComponent<APIButtonComponent>);
    else if (
      component.type === ComponentType.Container &&
      "components" in component
    )
      rows.push(...actionRows(component.components));
  }
  return rows;
}

function footerButtons(message: ScriptMessage) {
  return actionRows(message.body.components).flatMap((row) => row.components);
}

describe("invoke message footers", () => {
  test("adds a disabled Sent from button to default DMs", () => {
    const built = buildDefaultInvokeMessage(
      "ban",
      sampleInvokeContext(guild, "ban"),
      { dmFooter: true },
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    const buttons = footerButtons(built.message);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({
      label: "Sent from Test Server",
      style: ButtonStyle.Secondary,
      disabled: true,
      custom_id: "invoke:source",
    });
  });

  test("adds the footer to plain text DMs", () => {
    const built = buildInvokeMessage(
      "Hello {user}",
      sampleInvokeContext(guild, "warn"),
      { dmFooter: true },
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    expect(
      (footerButtons(built.message)[0] as { label?: string } | undefined)
        ?.label,
    ).toBe("Sent from Test Server");
  });

  test("reuses the last row when it has space", () => {
    const script = `{cv2}$v{container}$v{button: One && https://discord.com}$v{button: Two && https://discord.com}$v{button: Three && https://discord.com}$v{button: Four && https://discord.com}`;
    const built = buildInvokeMessage(
      script,
      sampleInvokeContext(guild, "ban"),
      {
        dmFooter: true,
      },
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    const rows = actionRows(built.message.body.components);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.components).toHaveLength(5);
    expect(
      (rows[0]?.components.at(-1) as { label?: string } | undefined)?.label,
    ).toBe("Sent from Test Server");
  });

  test("rejects DMs that already use all five action rows", () => {
    const buttons = Array.from(
      { length: 25 },
      (_, index) => `{button: B${index} && https://discord.com}`,
    ).join("$v");
    const built = buildInvokeMessage(
      `{cv2}$v{container}$v${buttons}`,
      sampleInvokeContext(guild, "ban"),
      { dmFooter: true },
    );
    expect(built.success).toBe(false);
    if (built.success) return;
    expect(built.error).toContain("Remove a row of buttons");
  });

  test("rejects CV2 DMs that cannot fit another top-level component", () => {
    const containers = Array.from(
      { length: 40 },
      (_, index) => `{container}$v{text: Item ${index}}`,
    ).join("$v");
    const built = buildInvokeMessage(
      `{cv2}$v${containers}`,
      sampleInvokeContext(guild, "ban"),
      { dmFooter: true },
    );
    expect(built.success).toBe(false);
    if (built.success) return;
    expect(built.error).toContain("Use fewer top-level components");
  });

  test("truncates long server names inside the 80 character button limit", () => {
    const longGuild = {
      id: guild.id,
      name: "A".repeat(100),
      roles: { cache: { map: () => [] } },
    } as unknown as Guild;
    const built = buildDefaultInvokeMessage(
      "ban",
      sampleInvokeContext(longGuild, "ban"),
      { dmFooter: true },
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    const label =
      (footerButtons(built.message)[0] as { label?: string } | undefined)
        ?.label ?? "";
    expect(label.length).toBeLessThanOrEqual(80);
    expect(label.endsWith("…")).toBe(true);
  });

  test("does not add the footer to command responses", () => {
    const built = buildDefaultInvokeMessage(
      "ban",
      sampleInvokeContext(guild, "ban"),
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    expect(actionRows(built.message.body.components)).toHaveLength(0);
  });

  test("falls back to the default message when a custom script is invalid", () => {
    const built = renderInvokeMessage(
      "{embed}$v{title:",
      "ban",
      sampleInvokeContext(guild, "ban"),
      { dmFooter: true },
    );
    expect(built.success).toBe(true);
    if (!built.success) return;
    expect(footerButtons(built.message)).toHaveLength(1);
  });
});

describe("invoke action mapping", () => {
  test("maps moderation actions to invoke types", () => {
    expect(invokeTypeFromAction("ban")).toBe("ban");
    expect(invokeTypeFromAction("temporary ban")).toBe("ban");
    expect(invokeTypeFromAction("softban")).toBe("ban");
    expect(invokeTypeFromAction("timeout")).toBe("mute");
    expect(invokeTypeFromAction("image mute")).toBe("mute");
    expect(invokeTypeFromAction("image mute removed")).toBe("unmute");
    expect(invokeTypeFromAction("unban")).toBe("unban");
    expect(invokeTypeFromAction("unjail")).toBe("unjail");
    expect(invokeTypeFromAction("warning")).toBe("warn");
    expect(invokeTypeFromAction("purge")).toBeNull();
  });
});

test("appendDmSourceFooter does not mutate the original message", () => {
  const message: ScriptMessage = { kind: "text", body: { content: "Hello" } };
  const built = appendDmSourceFooter(message, guild);
  expect(built.success).toBe(true);
  expect(message.body.components).toBeUndefined();
});

test("discord invoke command stays within application command limits", async () => {
  const { default: command } =
    await import("../interaction/commands/utility/invoke");
  const data = command.data;
  let characters = 0;
  type Option = { name?: string; description?: string; options?: Option[] };
  const count = (value: Option) => {
    characters += (value.name?.length ?? 0) + (value.description?.length ?? 0);
    for (const option of value.options ?? []) count(option);
  };
  count(data as Option);
  expect(characters).toBeLessThanOrEqual(8000);
  const groups = (data.options ?? []) as Option[];
  expect(groups).toHaveLength(17);
  for (const group of groups) {
    expect(group.options?.length).toBe(4);
    expect(group.name).not.toBe("dm-jailchannel");
  }
});
