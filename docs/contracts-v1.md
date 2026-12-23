# Mirro — Shared Contracts v1 (Frozen)

- **Status:** Frozen at `1.0.0` on 2026-12-23 after the S1–S5 spike report (`docs/spike-report.md`).
- **Scope:** `@mirro/contracts` (`packages/contracts`) and `@mirro/board-schema` (`packages/board-schema`), plus the normative shapes they encode in `docs/api-contract.md`, `docs/ai-spec.md`, `docs/realtime-protocol.md`, `docs/data-model.md` and `docs/env.md`.
- **Machine marker:** `CONTRACT_VERSION = "1.0.0"` exported from `@mirro/contracts`; both package manifests are version `1.0.0`.
- **Enforced by:** `packages/contracts/test/contract-v1.test.ts` (version + frozen export surface), plus the existing T0.2 unit suites (`packages/contracts/test/*.test.ts`, `packages/board-schema/test/*.test.ts`).

## 1. Freeze rules

1. **Additive changes only** on the `1.x` line. Allowed without an ADR:
   - adding a new exported schema/constant/type or a new endpoint;
   - adding an **optional** request/response field with a documented default or strip behavior that keeps existing payloads valid;
   - adding an enum value or union member only when clients are documented to ignore/fallback unknown values and the addition is recorded here.
2. **Breaking changes** require an ADR and a new contract major (`2.0.0`, `CONTRACT_VERSION` bumped, `contract-v1.test.ts` replaced by the v2 guard). Breaking means renaming/removing a field, export, endpoint or status code; making an optional field required; changing a type, range, default, authorization rule or status semantics; or changing the evaluation hook shapes in `docs/api-contract.md` §2.
3. **No agent silently changes a shared contract.** Every contract change is a small PR owned/reviewed by the integrator, updates the tests first, and appends an entry to the changelog in §4.
4. **Evaluation compatibility is highest risk.** The four grader hooks (`POST /api/eval/session`, `GET/POST /api/boards/{id}/objects`, `PATCH .../objects/{id}`) keep their exact documented shapes; unknown fields are stripped, not rejected; defaults fill the rest.

## 2. Frozen surface

### `@mirro/board-schema` (v1.0.0)

- **Constants:** `BOARD_OBJECT_TYPES`, `STYLE_KEYS`, `COLOR_NAMES`, `ANCHOR_NAMES`, `BOARD_LIMITS`, `OBJECT_DEFAULTS`, `OBJECT_ID_PATTERN`.
- **Schemas/types:** `colorSchema`, `objectIdSchema`, `anchorSchema`, `styleSchema`, `strictStyleSchema`, `boardObjectSchema`, `strictBoardObjectSchema`, `boardObjectCreateSchema`, `boardObjectDraftSchema`, `strictBoardObjectDraftSchema`, `boardObjectPatchSchema`.
- **Functions:** `safeRead`, `repairBoard`.
- **Semantics:** REST create strips unknown/read-only keys and applies defaults; Stage-2 strict schemas reject unknown keys; `safeRead` never throws and sanitizes/clamps; `repairBoard` is deterministic and idempotent.

### `@mirro/contracts` (v1.0.0)

- **Common:** `CONTRACT_VERSION`, `uuidSchema`, `isoDateTimeSchema`, `boardRoleSchema`, `workspaceRoleSchema`, `apiErrorCodeSchema`, `apiErrorSchema`, `idempotencyKeySchema`, `displayNameSchema`, `emailSchema`, `passwordSchema`, `MAX_COMMENT_MENTIONS`.
- **Auth:** `registerRequestSchema`, `loginRequestSchema`, `userSchema`, `authResponseSchema`.
- **Workspaces/boards:** workspace/board/member schemas and update requests; `putBoardMemberRequestSchema`.
- **Share links:** `shareLinkRoleSchema`, create/list/accept schemas.
- **Versions:** `versionKindSchema`, `versionSchema`, `createVersionRequestSchema`, `versionObjectsResponseSchema`, `restoreVersionRequestSchema`, `restoreVersionResponseSchema`.
- **Comments/notifications/events:** `commentBodySchema`, `commentSchema`, create/patch requests, `notificationTypeSchema`, `notificationSchema`, `commentEventSchema`, `notificationEventSchema`, `sseEventSchema`.
- **Objects/eval/config:** `createObjectRequestSchema`, `patchObjectRequestSchema`, `getObjectsResponseSchema`, `createObjectResponseSchema`, `objectResponseSchema`, `savedAckSchema` (`{type:"saved", n}`), `evalSessionResponseSchema` (strict exact keys `board_id, owner_token, editor_token, commenter_token, viewer_token`), `configResponseSchema` (strict `{eval_mode, ai_enabled}`).
- **Gateway:** `gatewayOriginSchema`, `gatewayPrincipalSchema`, `gatewayContextSchema`, `gatewayCommandSchema` and the `object.*` / `objects.batch*` members.
- **AI:** request schemas; strict LLM output schemas; `aiProposalSchema` (discriminated by `kind`, proposal `version: 1`); job/apply schemas (`aiJob*`, `aiClaimResponseSchema`, `aiAppliedResponseSchema`, `aiRevertResponseSchema`, `aiApplyResultSchema`, `aiMarkerSchema`).

### Normative documents frozen with v1

- `docs/api-contract.md` — REST paths, statuses, error envelope, eval hooks, AI/realtime event shapes.
- `docs/ai-spec.md` — job lifecycle, output limits and proposal `version: 1`.
- `docs/realtime-protocol.md` — Hocuspocus wire envelope, validation/close protocol, counting wrapper, commit-before-ack, persistence ordering.
- `docs/data-model.md` + `infra/migrations/001_initial.sql` — schema, constraints, `mirro_ai` grants.
- `docs/env.md` + `.env.example` — variable names and defaults; `EVAL_MODE` / `VITE_EVAL_MODE` default off.

## 3. Included pre-freeze changes (since T0.2)

| Change | Type | Evidence |
|---|---|---|
| Optional finite `createdAt` accepted on `strictBoardObjectDraftSchema` (proposal creates); REST create still strips it | additive | S3, `packages/board-schema/test/*` |
| `idempotencyKeySchema` exported from `common.ts` | additive | T0.2 review |
| `CONTRACT_VERSION = "1.0.0"` and package versions `1.0.0` | additive freeze marker | `packages/contracts/test/contract-v1.test.ts` |
| ADR-0001 rev 5 (explicit close code, counting wrapper, row-lock ordering), ADR-0004 rev 5 (revert compares applied `set`, all-stale fallback `skipped`, `createdAt`) | clarification/amendment | S1, S3 |
| ADR-0002 rev 2 (deployment verification findings: region pairing, health-check warmth, preview isolation) | amendment | S5 |

## 4. Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-23 | Initial freeze after S1–S5 report; no v0.x consumers to migrate. |
