# ADR-0003 — AI provider (OpenRouter / any OpenAI-compatible) and TypeScript worker

Status: Accepted.

## Decision
- The AI worker is TypeScript, running in the backend process (replaces the v1 Python worker). Reasons: shared zod contracts, graph-layout libraries (dagre/elkjs) in the same language, no cross-language queue, one toolchain.
- The LLM is reached through one interface:

```ts
interface LlmProvider {
  completeJson<T>(req: {
    system: string;
    user: string;            // untrusted board content is wrapped in a delimited data block
    schema: ZodType<T>;
    maxTokens: number;
    signal: AbortSignal;
  }): Promise<T>;
}
```

- The only production implementation is `OpenAiCompatibleProvider` using `AI_BASE_URL` (default `https://openrouter.ai/api/v1`), `AI_API_KEY`, `AI_MODEL`. Any model OpenRouter exposes works by changing `AI_MODEL`. OpenAI or a local Ollama endpoint also work by changing `AI_BASE_URL`.
- Structured-output support varies by model: always validate with zod, retry once with a repair prompt on malformed JSON, then fail the job with a safe error code.
- Optional fallback list: `AI_FALLBACK_MODELS` (comma-separated), tried in order on provider errors.
- Keys live only in server environment variables. There are no per-user keys.
- A `FakeProvider` exists only under `tests/` and is injected by test config. It must not be importable from production entrypoints.
- Safety limits: `AI_MAX_TOKENS`, per-user job rate limit, per-board concurrent job limit, prompt length cap (see `ai-spec.md`).
- UI shows a short disclosure that board text is sent to the configured model provider.

## Execution isolation
- **Separate role:** the worker role (or the thread pool under `PROCESS_ROLE=all`) never imports the gateway or the realtime module (enforced by an ESLint import-restriction rule). It cannot write board state.
- **Least-privilege database access:** the worker connects with `DATABASE_URL_WORKER` (role `mirro_ai`): `SELECT` on `boards`, `board_snapshots`, `board_updates`, `board_members`; `SELECT/UPDATE` on `ai_jobs`; nothing on `users`, `auth_tokens`, `comments`, `notifications`. It rebuilds board state read-only from snapshot + tail (cached by `covered_sequence`).
- **Resource bounds:** `WORKER_CONCURRENCY` (default 2); per-job hard timeout `AI_JOB_TIMEOUT_MS` (default 90 s) enforced by `AbortController` plus a watchdog that terminates the thread; worker threads run with `resourceLimits.maxOldGenerationSizeMb = 256`; input capped (500 chars/object, 60,000 chars total); model output capped at 256 KB; layout limited to 30 nodes and run inside the thread with a 5 s limit.
- **Secrets and egress:** only the worker role receives `AI_API_KEY`. The provider URL comes only from `AI_BASE_URL` (never from user input), so there is no user-controlled outbound request. Restrict egress to that host where the platform allows.
- **Failure containment:** a crash, hang or out-of-memory in a job fails that job (`PROVIDER_ERROR` / `JOB_TIMEOUT`) and never affects realtime. Lease, heartbeat and retry rules are in ADR-0004.
- **Fallback applier stays in the `api` role**, the only role that holds the gateway.

## Consequences
- Provider switching is a config change.
- Quality varies by model; the three AI features must be tested against the default model before any demo.
