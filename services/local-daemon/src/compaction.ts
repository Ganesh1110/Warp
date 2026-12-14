import type { ChatMessage } from "@code-agent/agent-contracts";

export const DEFAULT_COMPACTION_THRESHOLD_TOKENS = 24000;
export const DEFAULT_KEEP_RECENT_MESSAGES = 6;

export interface CompactionOptions {
  thresholdTokens?: number;
  keepRecentCount?: number;
  summarize?: (olderMessages: ChatMessage[]) => Promise<string>;
}

export interface CompactionResult {
  compacted: boolean;
  messages: ChatMessage[];
  compactedCount: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
}

/**
 * Estimate token count using a fast 4-chars-per-token heuristic.
 */
export function estimateMessageTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 16;
    if (m.toolCalls?.length) {
      for (const tc of m.toolCalls) {
        chars += tc.name.length + tc.arguments.length + 16;
      }
    }
  }
  return Math.ceil(chars / 4);
}

/**
 * Build a deterministic fallback summary of older messages when an LLM summary is unavailable.
 */
export function buildFallbackSummary(olderMessages: ChatMessage[]): string {
  const userPrompts: string[] = [];
  const toolsUsed = new Set<string>();
  const assistantNotes: string[] = [];

  for (const m of olderMessages) {
    if (m.role === "user" && m.content.trim()) {
      userPrompts.push(m.content.trim().slice(0, 200));
    } else if (m.role === "assistant") {
      if (m.toolCalls?.length) {
        for (const tc of m.toolCalls) toolsUsed.add(tc.name);
      }
      if (m.content.trim()) {
        assistantNotes.push(m.content.trim().slice(0, 200));
      }
    } else if (m.role === "tool" && m.name) {
      toolsUsed.add(m.name);
    }
  }

  const lines = ["[Compacted Conversation History]"];
  if (userPrompts.length > 0) {
    lines.push(`Earlier user requests (${userPrompts.length}): ${userPrompts.slice(-3).join(" | ")}`);
  }
  if (toolsUsed.size > 0) {
    lines.push(`Tools used earlier: ${Array.from(toolsUsed).join(", ")}`);
  }
  if (assistantNotes.length > 0) {
    lines.push(`Latest earlier assistant note: ${assistantNotes[assistantNotes.length - 1]}`);
  }
  return lines.join("\n");
}

/**
 * Compact older conversation messages while preserving `messages[0]` (system prompt + pinned rules)
 * and the most recent message group (never splitting an assistant toolCalls turn from its tool results).
 */
export async function compactMessages(
  messages: ChatMessage[],
  options: CompactionOptions = {},
): Promise<CompactionResult> {
  const threshold = options.thresholdTokens ?? DEFAULT_COMPACTION_THRESHOLD_TOKENS;
  const keepRecent = options.keepRecentCount ?? DEFAULT_KEEP_RECENT_MESSAGES;
  const beforeTokens = estimateMessageTokens(messages);

  if (beforeTokens < threshold || messages.length <= keepRecent + 2) {
    return {
      compacted: false,
      messages,
      compactedCount: 0,
      estimatedTokensBefore: beforeTokens,
      estimatedTokensAfter: beforeTokens,
    };
  }

  const hasSystem = messages[0]?.role === "system";
  const startIdx = hasSystem ? 1 : 0;
  let splitIdx = Math.max(startIdx + 1, messages.length - keepRecent);

  // Do not orphan `role: "tool"` messages from their preceding assistant toolCalls message.
  while (splitIdx > startIdx + 1 && messages[splitIdx]?.role === "tool") {
    splitIdx -= 1;
  }

  const older = messages.slice(startIdx, splitIdx);
  if (older.length < 2) {
    return {
      compacted: false,
      messages,
      compactedCount: 0,
      estimatedTokensBefore: beforeTokens,
      estimatedTokensAfter: beforeTokens,
    };
  }

  let summaryText = "";
  if (options.summarize) {
    try {
      summaryText = (await options.summarize(older)).trim();
    } catch {
      summaryText = "";
    }
  }
  if (!summaryText) {
    summaryText = buildFallbackSummary(older);
  } else if (!summaryText.startsWith("[Compacted Conversation History]")) {
    summaryText = `[Compacted Conversation History]\n${summaryText}`;
  }

  const summaryMessage: ChatMessage = {
    role: "system",
    content: summaryText,
  };

  const nextMessages: ChatMessage[] = [
    ...(hasSystem ? [messages[0]!] : []),
    summaryMessage,
    ...messages.slice(splitIdx),
  ];

  return {
    compacted: true,
    messages: nextMessages,
    compactedCount: older.length,
    estimatedTokensBefore: beforeTokens,
    estimatedTokensAfter: estimateMessageTokens(nextMessages),
  };
}
