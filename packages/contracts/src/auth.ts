import { z } from "zod";
import { isoDateTimeSchema, uuidSchema } from "./common.js";

export const emailSchema = z.email().max(254);
export const passwordSchema = z.string().min(8).max(200);
export const displayNameSchema = z.string().trim().min(1).max(80);

export const registerRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  display_name: displayNameSchema,
});

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const userSchema = z.object({
  id: uuidSchema,
  email: emailSchema.nullable(),
  display_name: displayNameSchema,
  is_guest: z.boolean(),
  is_system: z.boolean(),
  created_at: isoDateTimeSchema,
});

export const authResponseSchema = z.object({
  user: userSchema,
  token: z.string().min(1).max(512),
});
