import { expect, test } from "bun:test";
import { verificationResponse } from "./verification";

test("verification response uses a private website link button", () => {
  const originalWebsiteUrl = process.env.WEBSITE_URL;
  process.env.WEBSITE_URL = "https://verify.example";

  try {
    const response = verificationResponse(
      "Open the button below and complete the check.",
      {
        token: "one-time-token",
        expiresAt: "2030-01-01T00:10:00.000Z",
      },
    );
    const serialized = JSON.stringify(response);

    expect(response.ephemeral).toBe(true);
    expect(serialized).toContain("· Verification");
    expect(serialized).toContain("## Your verification page is ready");
    expect(serialized).toContain(
      "Open the button below and complete the check.",
    );
    expect(serialized).toContain("Open verification page");
    expect(serialized).toContain(
      "https://verify.example/verify#token=one-time-token",
    );
    expect(serialized).not.toContain("[Open verification page]");
    expect(serialized).toContain("can only be used once");
  } finally {
    if (originalWebsiteUrl === undefined) delete process.env.WEBSITE_URL;
    else process.env.WEBSITE_URL = originalWebsiteUrl;
  }
});
