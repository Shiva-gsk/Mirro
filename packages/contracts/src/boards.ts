import { z } from "zod";
import { boardRoleSchema, isoDateTimeSchema, uuidSchema } from "./common.js";
import { displayNameSchema } from "./auth.js";

const boardNameSchema = z.string().trim().min(1).max(100);

export const createBoardRequestSchema = z.object({
  name: boardNameSchema,
});

export const updateBoardRequestSchema = z.object({
  name: boardNameSchema,
});

export const boardSchema = z.object({
  id: uuidSchema,
  workspace_id: uuidSchema,
  name: boardNameSchema,
  created_by: uuidSchema,
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
  deleted_at: isoDateTimeSchema.nullable(),
  role: boardRoleSchema.optional(),
});

export const boardMemberSchema = z.object({
  board_id: uuidSchema,
  user_id: uuidSchema,
  display_name: displayNameSchema,
  role: boardRoleSchema,
});

export const putBoardMemberRequestSchema = z.object({
  role: boardRoleSchema,
});
