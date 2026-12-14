import type { ChatMessage } from "@code-agent/agent-contracts";
import { describe, expect, it } from "vitest";
import { compactMessages } from "../src/compaction.ts";

describe("Context compaction", () => {
  it("preserves messages[0] pinned rules and never splits tool call turns", async () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "PINNED PROJECT & GLOBAL RULES:\n- Always run tests." },
      { role: "user", content: "First request " + "x".repeat(400) },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' }] },
      { role: "tool", content: "result 1 " + "y".repeat(400), toolCallId: "c1", name: "read_file" },
      { role: "assistant", content: "Done first " + "z".repeat(400) },
      { role: "user", content: "Second request" },
      { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "read_file", arguments: '{"path":"b.ts"}' }] },
      { role: "tool", content: "result 2", toolCallId: "c2", name: "read_file" },
    ];

    const res = await compactMessages(messages, {
      thresholdTokens: 100,
      keepRecentCount: 2,
      summarize: async () => "Summary of earlier work.",
    });

    expect(res.compacted).toBe(true);
    expect(res.messages[0]?.content).toContain("PINNED PROJECT & GLOBAL RULES");
    expect(res.messages[1]?.role).toBe("system");
    expect(res.messages[1]?.content).toContain("[Compacted Conversation History]");
    expect(res.messages[1]?.content).toContain("Summary of earlier work.");
    // Must not start recent slice on a `tool` message without its preceding assistant toolCalls message
    expect(res.messages[2]?.role).toBe("assistant");
    expect(res.messages[3]?.role).toBe("tool");
  });

  it("uses deterministic fallback summary when summarizer throws", async () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "System" },
      { role: "user", content: "Inspect foo.ts " + "a".repeat(300) },
      { role: "assistant", content: "Checked foo.ts " + "b".repeat(300) },
      { role: "user", content: "Now edit bar.ts" },
      { role: "assistant", content: "Editing bar.ts" },
    ];

    const res = await compactMessages(messages, {
      thresholdTokens: 50,
      keepRecentCount: 2,
      summarize: async () => {
        throw new Error("provider offline");
      },
    });

    expect(res.compacted).toBe(true);
    expect(res.messages[1]?.content).toContain("[Compacted Conversation History]");
    expect(res.messages[1]?.content).toContain("Inspect foo.ts");
  });
});
