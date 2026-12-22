import { z } from "zod";
import {
  BOARD_LIMITS,
  boardObjectPatchSchema,
  objectIdSchema,
  strictBoardObjectDraftSchema,
} from "@mirro/board-schema";
import { boardRoleSchema, uuidSchema } from "./common.js";

export const gatewayOriginSchema = z.enum(["user", "ai", "restore", "eval"]);
export type GatewayOrigin = z.infer<typeof gatewayOriginSchema>;

export const gatewayPrincipalSchema = z.strictObject({
  userId: uuidSchema,
  role: boardRoleSchema,
});
export type GatewayPrincipal = z.infer<typeof gatewayPrincipalSchema>;

export const gatewayContextSchema = z.strictObject({
  principal: gatewayPrincipalSchema,
  boardId: uuidSchema,
  requestId: z.string().min(1).max(128),
  origin: gatewayOriginSchema,
});
export type GatewayContext = z.infer<typeof gatewayContextSchema>;

const batchLimit = BOARD_LIMITS.maxBatch;

export const objectCreateCommandSchema = z.strictObject({
  type: z.literal("object.create"),
  object: strictBoardObjectDraftSchema,
});

export const objectPatchCommandSchema = z.strictObject({
  type: z.literal("object.patch"),
  id: objectIdSchema,
  patch: boardObjectPatchSchema,
});

export const objectDeleteCommandSchema = z.strictObject({
  type: z.literal("object.delete"),
  id: objectIdSchema,
});

export const objectRestoreCommandSchema = z.strictObject({
  type: z.literal("object.restore"),
  id: objectIdSchema,
});

export const objectsBatchCreateCommandSchema = z.strictObject({
  type: z.literal("objects.batchCreate"),
  objects: z.array(strictBoardObjectDraftSchema).min(1).max(batchLimit),
});

export const objectsBatchPatchCommandSchema = z.strictObject({
  type: z.literal("objects.batchPatch"),
  patches: z
    .array(z.strictObject({ id: objectIdSchema, patch: boardObjectPatchSchema }))
    .min(1)
    .max(batchLimit),
});

export const objectsBatchDeleteCommandSchema = z.strictObject({
  type: z.literal("objects.batchDelete"),
  ids: z.array(objectIdSchema).min(1).max(batchLimit),
});

export const gatewayCommandSchema = z.discriminatedUnion("type", [
  objectCreateCommandSchema,
  objectPatchCommandSchema,
  objectDeleteCommandSchema,
  objectRestoreCommandSchema,
  objectsBatchCreateCommandSchema,
  objectsBatchPatchCommandSchema,
  objectsBatchDeleteCommandSchema,
]);
export type GatewayCommand = z.infer<typeof gatewayCommandSchema>;
