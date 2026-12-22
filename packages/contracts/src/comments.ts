import { z } from "zod";
import { objectIdSchema } from "@mirro/board-schema";
import { isoDateTimeSchema, uuidSchema } from "./common.js";

export const commentBodySchema = z.string().min(1).max(4000);
export const MAX_COMMENT_MENTIONS = 20;

export const createCommentRequestSchema = z.object({
  object_id: objectIdSchema.optional(),
  parent_comment_id: uuidSchema.optional(),
  body: commentBodySchema,
  mentioned_user_ids: z.array(uuidSchema).max(MAX_COMMENT_MENTIONS).default([]),
});

export const patchCommentRequestSchema = z.object({
  body: commentBodySchema,
});

export const commentSchema = z.object({
  id: uuidSchema,
  board_id: uuidSchema,
  object_id: objectIdSchema.nullable(),
  parent_comment_id: uuidSchema.nullable(),
  author_id: uuidSchema,
  body: commentBodySchema,
  resolved_at: isoDateTimeSchema.nullable(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});

export const notificationTypeSchema = z.enum(["mention", "comment", "share", "ai_done"]);

export const notificationSchema = z.object({
  id: uuidSchema,
  user_id: uuidSchema,
  type: notificationTypeSchema,
  resource_type: z.string().min(1).max(50),
  resource_id: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
  read_at: isoDateTimeSchema.nullable(),
  created_at: isoDateTimeSchema,
});
