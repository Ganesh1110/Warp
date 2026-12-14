import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyWebPage } from "../src/browser-tool.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser_verify tool", () => {
  it("blocks remote URLs by default and verifies localhost pages", async () => {
    await expect(verifyWebPage({ url: "https://example.com" })).rejects.toThrow("localhost");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        text: async () => "<html><head><title>Local App</title></head><body><h1>Hello World</h1></body></html>",
      })),
    );

    const result = await verifyWebPage({ url: "http://127.0.0.1:4319/" });
    expect(result.status).toBe(200);
    expect(result.title).toBe("Local App");
    expect(result.textSnippet).toContain("Hello World");
    expect(result.browserEngine).toBe("fetch-fallback");
  });
});
