import { z } from "zod";
import { isoDateTimeSchema, uuidSchema } from "./common.js";
import { displayNameSchema, userSchema } from "./auth.js";

export const shareLinkRoleSchema = z.enum(["editor", "commenter", "viewer"]);

export const createShareLinkRequestSchema = z.object({
  role: shareLinkRoleSchema,
  expires_in_hours: z.number().int().positive().max(8760).optional(),
});

export const shareLinkSchema = z.object({
  id: uuidSchema,
  role: shareLinkRoleSchema,
  expires_at: isoDateTimeSchema.nullable(),
  revoked_at: isoDateTimeSchema.nullable(),
  created_at: isoDateTimeSchema,
});

export const createShareLinkResponseSchema = z.object({
  id: uuidSchema,
  url: z.url(),
  token: z.string().min(1),
});

export const acceptShareLinkRequestSchema = z.object({
  display_name: displayNameSchema.optional(),
});

export const acceptShareLinkResponseSchema = z.object({
  user: userSchema,
  token: z.string().min(1).max(512),
  board_id: uuidSchema,
  role: shareLinkRoleSchema,
});
