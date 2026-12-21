# Model compatibility

A model is not "agent compatible" because it can chat. It must call tools,
produce valid arguments, consume tool results, and recover across steps. The
compatibility suite gates Agent Mode.

## Tests

`packages/compatibility-tests/src/suite.ts` defines ids 01–12:

| id | Test | Category |
| --- | --- | --- |
| 01 | Basic completion | context_handling |
| 02 | Streaming | streaming_stability |
| 03 | Single tool call | tool_call_accuracy |
| 04 | Argument validity | argument_validity |
| 05 | Multiple tool calls | tool_call_accuracy |
| 06 | Tool-result round trip | tool_result_handling |
| 07 | Multi-step execution | multi_step_reliability |
| 08 | Long-context handling | context_handling |
| 09 | Error recovery | tool_result_handling |
| 10 | Cancellation | streaming_stability |
| 11 | No duplicate tool calls | multi_step_reliability |
| 12 | Structured output | argument_validity |

## Scoring

Weights (`packages/compatibility-tests/src/scoring.ts`):

| Category | Weight |
| --- | --- |
| tool_call_accuracy | 25% |
| argument_validity | 20% |
| tool_result_handling | 20% |
| multi_step_reliability | 15% |
| streaming_stability | 10% |
| context_handling | 10% |

Score is the weighted pass rate (0–100) over repeated runs.

## Capability levels

- `incompatible` — basic completion (`01`) or streaming (`02`) fails.
- `chat_compatible` — chat/streaming pass.
- `coding_compatible` — context handling also passes.
- `tool_compatible` — tool-call and argument categories ≥ 50%.
- `agent_compatible` ("Autonomous Coding Ready") — score ≥ 70, `toolOk`, **AND all 7 mandatory capability groups pass with zero missing tests**:
  1. `streaming` (`02`, `14`)
  2. `toolCalling` (`03`, `04`, `06`)
  3. `sequentialTools` (`05`, `07`, `11`)
  4. `structuredJson` (`12`)
  5. `longContext` (`08`)
  6. `cancellationTimeout` (`10`, `13`)
  7. `errorRecoveryFallback` (`09`)

A high weighted score **never** overrides a failed or missing mandatory capability. Every failed/missing gate is returned in `report.blockingReasons`.

## Fallback rule

If an endpoint cannot call tools natively, do **not** interpret free text as
commands. Mark it unsupported for autonomous Agent Mode.
