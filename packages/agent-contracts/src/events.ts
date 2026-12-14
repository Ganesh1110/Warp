import { z } from "zod";

export const SessionStatus = z.enum(["idle", "running", "awaiting_approval", "completed", "failed", "cancelled"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const DaemonEvent = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("agent.started"),
    sessionId: z.string(),
    taskId: z.string().optional(),
  }),
  z.object({
    event: z.literal("agent.thought"),
    sessionId: z.string(),
    text: z.string(),
  }),
  z.object({
    event: z.literal("agent.tool.started"),
    sessionId: z.string(),
    taskId: z.string().optional(),
    callId: z.string(),
    tool: z.string(),
    arguments: z.record(z.unknown()),
  }),
  z.object({
    event: z.literal("agent.tool.finished"),
    sessionId: z.string(),
    callId: z.string(),
    tool: z.string(),
    status: z.string(),
    durationMs: z.number().optional(),
    result: z.unknown().optional(),
  }),
  z.object({
    event: z.literal("agent.output.delta"),
    sessionId: z.string(),
    text: z.string(),
  }),
  z.object({
    event: z.literal("agent.awaiting_approval"),
    sessionId: z.string(),
    callId: z.string(),
    reason: z.string(),
  }),
  z.object({
    event: z.literal("terminal.output"),
    sessionId: z.string(),
    processId: z.string(),
    chunk: z.string(),
    sequence: z.number(),
  }),
  z.object({
    event: z.literal("agent.completed"),
    sessionId: z.string(),
    summary: z.string(),
  }),
  z.object({
    event: z.literal("agent.error"),
    sessionId: z.string(),
    message: z.string(),
  }),
]);

export type DaemonEvent = z.infer<typeof DaemonEvent>;

export type EventName = DaemonEvent["event"];
