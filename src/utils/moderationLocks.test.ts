import { expect, test } from "bun:test";
import { withModerationLock } from "./moderationLocks";

test("serializes actions for one member without blocking other members", async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const first = withModerationLock("guild", "member", "ban", async () => {
    order.push("first start");
    await gate;
    order.push("first end");
  });
  const second = withModerationLock("guild", "member", "ban", async () => {
    order.push("second");
  });
  const other = withModerationLock("guild", "other", "ban", async () => {
    order.push("other");
  });

  await other;
  expect(order).toEqual(["first start", "other"]);
  release();
  await Promise.all([first, second]);
  expect(order).toEqual(["first start", "other", "first end", "second"]);
});
