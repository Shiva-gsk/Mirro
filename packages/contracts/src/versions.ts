import { z } from "zod";
import { boardObjectSchema } from "@mirro/board-schema";
import { isoDateTimeSchema, uuidSchema } from "./common.js";

export const versionKindSchema = z.enum(["checkpoint", "manual", "restore_backup"]);

export const versionSchema = z.object({
  id: uuidSchema,
  label: z.string().min(1).max(100).nullable(),
  kind: versionKindSchema,
  created_by: uuidSchema.nullable(),
  created_at: isoDateTimeSchema,
});

export const createVersionRequestSchema = z.object({
  label: z.string().trim().min(1).max(100),
});

export const versionObjectsResponseSchema = z.object({
  objects: z.array(boardObjectSchema),
});

export const restoreVersionRequestSchema = z.object({
  confirm: z.literal(true),
});

export const restoreVersionResponseSchema = z.object({
  backup_version_id: uuidSchema,
  update_id: z.string().min(1).max(128),
});
