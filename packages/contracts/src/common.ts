import { z } from "zod";

// Frozen v1 contract version. Breaking changes require a new major version and ADR.
export const CONTRACT_VERSION = "1.0.0" as const;
export type ContractVersion = typeof CONTRACT_VERSION;

export const uuidSchema = z.uuid();
export type Uuid = z.infer<typeof uuidSchema>;

export const isoDateTimeSchema = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof isoDateTimeSchema>;

export const boardRoleSchema = z.enum(["owner", "editor", "commenter", "viewer"]);
export type BoardRole = z.infer<typeof boardRoleSchema>;

export const workspaceRoleSchema = z.enum(["owner", "admin", "member"]);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

export const apiErrorCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorSchema = z.strictObject({
  error: z.strictObject({
    code: apiErrorCodeSchema,
    message: z.string().min(1).max(500),
    request_id: z.string().min(1).max(128),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const idempotencyKeySchema = uuidSchema;
