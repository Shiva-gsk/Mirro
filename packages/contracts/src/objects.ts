import { z } from "zod";
import {
  boardObjectCreateSchema,
  boardObjectPatchSchema,
  boardObjectSchema,
  objectIdSchema,
} from "@mirro/board-schema";
import { uuidSchema } from "./common.js";

export const createObjectRequestSchema = boardObjectCreateSchema;
export const patchObjectRequestSchema = boardObjectPatchSchema;
export const objectResponseSchema = boardObjectSchema;

export const createObjectResponseSchema = z.strictObject({
  id: objectIdSchema,
});

export const getObjectsResponseSchema = z.object({
  objects: z.array(boardObjectSchema),
});

export const evalSessionResponseSchema = z.strictObject({
  board_id: uuidSchema,
  owner_token: z.string().min(1).max(512),
  editor_token: z.string().min(1).max(512),
  commenter_token: z.string().min(1).max(512),
  viewer_token: z.string().min(1).max(512),
});

export const configResponseSchema = z.strictObject({
  eval_mode: z.boolean(),
  ai_enabled: z.boolean(),
});
