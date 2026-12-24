export {
  ANCHOR_NAMES,
  BOARD_LIMITS,
  BOARD_OBJECT_TYPES,
  COLOR_NAMES,
  OBJECT_DEFAULTS,
  OBJECT_ID_PATTERN,
  STYLE_KEYS,
  anchorSchema,
  colorSchema,
  objectIdSchema,
  strictStyleSchema,
  styleSchema,
  type BoardAnchor,
  type BoardColor,
  type BoardObjectType,
  type BoardStyle,
} from "./constants.js";
export {
  boardObjectCreateSchema,
  boardObjectDraftSchema,
  boardObjectPatchSchema,
  boardObjectSchema,
  strictBoardObjectDraftSchema,
  strictBoardObjectSchema,
  type BoardObject,
  type BoardObjectCreate,
  type BoardObjectDraft,
  type BoardObjectPatch,
  type StrictBoardObjectDraft,
} from "./object.js";
export { safeRead, type SafeReadOptions } from "./safe-read.js";
export {
  repairBoard,
  type BoardRepair,
  type BoardRepairReason,
  type RepairBoardOptions,
  type RepairBoardResult,
} from "./repair.js";
export {
  BOARD_TEMPLATES,
  objectsToSvg,
  type BoardTemplateSpec,
} from "./export.js";
