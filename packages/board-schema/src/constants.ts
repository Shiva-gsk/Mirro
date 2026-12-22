import { z } from "zod";

export const BOARD_OBJECT_TYPES = ["sticky", "rect", "ellipse", "text", "connector", "frame"] as const;
export type BoardObjectType = (typeof BOARD_OBJECT_TYPES)[number];

export const STYLE_KEYS = [
  "fill",
  "stroke",
  "strokeWidth",
  "fontSize",
  "fontFamily",
  "textColor",
  "cornerRadius",
  "endArrow",
] as const;

export const COLOR_NAMES = [
  "transparent",
  "black",
  "white",
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
] as const;

export const ANCHOR_NAMES = ["top", "right", "bottom", "left", "center"] as const;

export const OBJECT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const BOARD_LIMITS = {
  maxObjects: 10_000,
  maxBatch: 200,
  maxTextLength: 20_000,
  maxCoordinate: 1_000_000,
  maxSize: 100_000,
  maxParentWalk: 64,
  maxMentions: 20,
  maxPromptLength: 1_000,
  maxClusterNotes: 200,
  maxClusters: 12,
  minStrokeWidth: 0,
  maxStrokeWidth: 100,
  minFontSize: 6,
  maxFontSize: 512,
  minCornerRadius: 0,
  maxCornerRadius: 10_000,
  maxFontFamilyLength: 100,
} as const;

export const OBJECT_DEFAULTS: Record<BoardObjectType, { w: number; h: number }> = {
  sticky: { w: 200, h: 120 },
  rect: { w: 160, h: 100 },
  ellipse: { w: 160, h: 100 },
  text: { w: 200, h: 40 },
  connector: { w: 100, h: 0 },
  frame: { w: 400, h: 300 },
};

export const objectIdSchema = z.string().regex(OBJECT_ID_PATTERN, "invalid object id");

export const anchorSchema = z.enum(ANCHOR_NAMES);
export type BoardAnchor = z.infer<typeof anchorSchema>;

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export const colorSchema = z
  .string()
  .refine(
    (value) => HEX_COLOR_PATTERN.test(value) || (COLOR_NAMES as readonly string[]).includes(value),
    "expected #RRGGBB, #RRGGBBAA or a named color",
  );

export type BoardColor = z.infer<typeof colorSchema>;

export const styleShape = {
  fill: colorSchema.optional(),
  stroke: colorSchema.optional(),
  strokeWidth: z.number().min(BOARD_LIMITS.minStrokeWidth).max(BOARD_LIMITS.maxStrokeWidth).optional(),
  fontSize: z.number().min(BOARD_LIMITS.minFontSize).max(BOARD_LIMITS.maxFontSize).optional(),
  fontFamily: z.string().min(1).max(BOARD_LIMITS.maxFontFamilyLength).optional(),
  textColor: colorSchema.optional(),
  cornerRadius: z.number().min(BOARD_LIMITS.minCornerRadius).max(BOARD_LIMITS.maxCornerRadius).optional(),
  endArrow: z.boolean().optional(),
};

export const styleSchema = z.object(styleShape);
export const strictStyleSchema = z.strictObject(styleShape);

export type BoardStyle = z.infer<typeof styleSchema>;
