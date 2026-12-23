import { z } from "zod";
import {
  BOARD_LIMITS,
  BOARD_OBJECT_TYPES,
  OBJECT_DEFAULTS,
  anchorSchema,
  objectIdSchema,
  styleSchema,
  strictStyleSchema,
  type BoardObjectType,
} from "./constants.js";

const MAX_COORDINATE = BOARD_LIMITS.maxCoordinate;
const MAX_SIZE = BOARD_LIMITS.maxSize;

const finiteCoordinate = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const finiteSize = z.number().min(-MAX_SIZE).max(MAX_SIZE);
const finiteOptionalNumber = z.number().optional();

function validateDimensions(
  value: { type: BoardObjectType; w: number; h: number },
  ctx: z.RefinementCtx,
): void {
  if (value.type === "connector") {
    if (Math.abs(value.w) > MAX_SIZE) {
      ctx.addIssue({ code: "custom", message: "connector width out of range", path: ["w"] });
    }
    if (Math.abs(value.h) > MAX_SIZE) {
      ctx.addIssue({ code: "custom", message: "connector height out of range", path: ["h"] });
    }
    return;
  }

  if (!(value.w > 0) || value.w > MAX_SIZE) {
    ctx.addIssue({ code: "custom", message: "width must be in (0, 100000]", path: ["w"] });
  }
  if (!(value.h > 0) || value.h > MAX_SIZE) {
    ctx.addIssue({ code: "custom", message: "height must be in (0, 100000]", path: ["h"] });
  }
}

const referenceShape = {
  parentId: objectIdSchema.optional(),
  sourceId: objectIdSchema.optional(),
  targetId: objectIdSchema.optional(),
  sourceAnchor: anchorSchema.optional(),
  targetAnchor: anchorSchema.optional(),
};

const readOnlyShape = {
  deleted: z.boolean().optional(),
  deletedAt: finiteOptionalNumber,
  createdBy: z.string().min(1).max(64).optional(),
  createdAt: finiteOptionalNumber,
};

function makeCanonicalSchema(strict: boolean) {
  const shape = {
    id: objectIdSchema,
    type: z.enum(BOARD_OBJECT_TYPES),
    x: finiteCoordinate,
    y: finiteCoordinate,
    w: finiteSize,
    h: finiteSize,
    z: z.number(),
    text: z.string().max(BOARD_LIMITS.maxTextLength),
    style: (strict ? strictStyleSchema : styleSchema).optional(),
    ...referenceShape,
    ...readOnlyShape,
  };

  const base = strict ? z.strictObject(shape) : z.object(shape);

  return base.superRefine((value, ctx) => validateDimensions(value, ctx));
}

export const boardObjectSchema = makeCanonicalSchema(false);
export const strictBoardObjectSchema = makeCanonicalSchema(true);

export type BoardObject = z.infer<typeof boardObjectSchema>;

const createShape = {
  type: z.enum(BOARD_OBJECT_TYPES),
  x: finiteCoordinate.default(0),
  y: finiteCoordinate.default(0),
  w: finiteSize.optional(),
  h: finiteSize.optional(),
  text: z.string().max(BOARD_LIMITS.maxTextLength).default(""),
  style: styleSchema.optional(),
  ...referenceShape,
};

type CreateLike = {
  type: BoardObjectType;
  w?: number | undefined;
  h?: number | undefined;
};

function validateCreateDimensions(value: CreateLike, ctx: z.RefinementCtx): void {
  const defaults = OBJECT_DEFAULTS[value.type];
  validateDimensions({ type: value.type, w: value.w ?? defaults.w, h: value.h ?? defaults.h }, ctx);
}

function withCreateDefaults<T extends CreateLike>(value: T): T & { w: number; h: number } {
  const defaults = OBJECT_DEFAULTS[value.type];
  return { ...value, w: value.w ?? defaults.w, h: value.h ?? defaults.h };
}

export const boardObjectCreateSchema = z
  .object(createShape)
  .superRefine(validateCreateDimensions)
  .transform(withCreateDefaults);

export type BoardObjectCreate = z.infer<typeof boardObjectCreateSchema>;

export const boardObjectDraftSchema = z
  .object({
    id: objectIdSchema,
    ...createShape,
    z: z.number().optional(),
  })
  .superRefine(validateCreateDimensions)
  .transform(withCreateDefaults);

export type BoardObjectDraft = z.infer<typeof boardObjectDraftSchema>;

export const strictBoardObjectDraftSchema = z
  .strictObject({
    id: objectIdSchema,
    ...createShape,
    style: strictStyleSchema.optional(),
    z: z.number().optional(),
    // Deterministic advisory metadata supplied by server-side appliers (ADR-0004);
    // REST create input strips it because boardObjectCreateSchema omits it.
    createdAt: finiteOptionalNumber,
  })
  .superRefine(validateCreateDimensions)
  .transform(withCreateDefaults);

export type StrictBoardObjectDraft = z.infer<typeof strictBoardObjectDraftSchema>;

const mutablePatchShape = {
  x: finiteCoordinate.optional(),
  y: finiteCoordinate.optional(),
  w: finiteSize.optional(),
  h: finiteSize.optional(),
  z: z.number().optional(),
  text: z.string().max(BOARD_LIMITS.maxTextLength).optional(),
  style: styleSchema.optional(),
  ...referenceShape,
};

export const boardObjectPatchSchema = z.object(mutablePatchShape).superRefine((value, ctx) => {
  if (Object.keys(value).length === 0) {
    ctx.addIssue({ code: "custom", message: "patch must contain at least one mutable field" });
  }
});

export type BoardObjectPatch = z.infer<typeof boardObjectPatchSchema>;
