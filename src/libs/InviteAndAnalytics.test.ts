import { describe, expect, test } from "bun:test";
import { diffInviteUses } from "./InviteTracking";
import { GuildEventBuffer, isBotAnalyticsEvent } from "./Analytics";

describe("invite use diff", () => {
  test("finds the invite whose use count increased", () => {
    const previous = new Map([
      ["one", { code: "one", uses: 2, inviterId: "100" }],
      ["two", { code: "two", uses: 1, inviterId: "200" }],
    ]);
    const changed = diffInviteUses(previous, [
      { code: "one", uses: 2, inviterId: "100" },
      { code: "two", uses: 3, inviterId: "200" },
    ]);
    expect(changed?.code).toBe("two");
  });

  test("returns null when no invite use count changed", () => {
    const previous = new Map([
      ["one", { code: "one", uses: 2, inviterId: "100" }],
    ]);
    expect(
      diffInviteUses(previous, [{ code: "one", uses: 2, inviterId: "100" }]),
    ).toBeNull();
  });
});

describe("guild event buffer", () => {
  test("identifies bot activity for exclusion from analytics", () => {
    expect(isBotAnalyticsEvent({ actorIsBot: true })).toBe(true);
    expect(isBotAnalyticsEvent({ targetIsBot: true })).toBe(true);
    expect(isBotAnalyticsEvent({ actorIsBot: false, targetIsBot: false })).toBe(
      false,
    );
  });

  test("flushes at configured batch size", async () => {
    let flushed = 0;
    class TestBuffer extends GuildEventBuffer {
      override async flush() {
        flushed++;
      }
    }
    const buffer = new TestBuffer(2, 60_000);
    buffer.enqueue({ guildId: "1", type: "member_join" });
    buffer.enqueue({ guildId: "1", type: "member_leave" });
    await Promise.resolve();
    expect(flushed).toBe(1);
  });
});
