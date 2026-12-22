import {
  ANCHOR_NAMES,
  BOARD_LIMITS,
  BOARD_OBJECT_TYPES,
  OBJECT_ID_PATTERN,
  STYLE_KEYS,
  styleSchema,
  type BoardObjectType,
  type BoardStyle,
} from "./constants.js";
import { breakParentCycles } from "./cycles.js";
import type { BoardObject } from "./object.js";

const MAX_COORDINATE = BOARD_LIMITS.maxCoordinate;
const MAX_SIZE = BOARD_LIMITS.maxSize;
const MAX_TEXT = BOARD_LIMITS.maxTextLength;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectType(value: unknown): value is BoardObjectType {
  return typeof value === "string" && (BOARD_OBJECT_TYPES as readonly string[]).includes(value);
}

function sanitizeStyle(value: unknown): BoardStyle | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const style: BoardStyle = {};
  let hasAny = false;

  for (const key of STYLE_KEYS) {
    if (!(key in value)) {
      continue;
    }
    const parsed = styleSchema.safeParse({ [key]: value[key] });
    if (parsed.success) {
      const parsedStyle = parsed.data as Record<string, unknown>;
      if (key in parsedStyle) {
        (style as Record<string, unknown>)[key] = parsedStyle[key];
        hasAny = true;
      }
    }
  }

  return hasAny ? style : undefined;
}

function candidateList(input: unknown): unknown[] {
  if (Array.isArray(input)) {
    return input;
  }
  if (isRecord(input)) {
    try {
      return Object.values(input);
    } catch {
      return [];
    }
  }
  return [];
}

function readCanonical(raw: unknown): BoardObject | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const id = raw.id;
  const type = raw.type;
  if (typeof id !== "string" || !OBJECT_ID_PATTERN.test(id) || !isObjectType(type)) {
    return undefined;
  }

  const { x, y, w, h, z } = raw;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(w) ||
    !isFiniteNumber(h) ||
    !isFiniteNumber(z)
  ) {
    return undefined;
  }

  const isConnector = type === "connector";
  const object: BoardObject = {
    id,
    type,
    x: clamp(x, -MAX_COORDINATE, MAX_COORDINATE),
    y: clamp(y, -MAX_COORDINATE, MAX_COORDINATE),
    w: isConnector ? clamp(w, -MAX_SIZE, MAX_SIZE) : clamp(w, 1, MAX_SIZE),
    h: isConnector ? clamp(h, -MAX_SIZE, MAX_SIZE) : clamp(h, 1, MAX_SIZE),
    z,
    text: typeof raw.text === "string" ? raw.text.slice(0, MAX_TEXT) : "",
  };

  const style = sanitizeStyle(raw.style);
  if (style) {
    object.style = style;
  }

  if (typeof raw.parentId === "string" && OBJECT_ID_PATTERN.test(raw.parentId)) {
    object.parentId = raw.parentId;
  }
  if (typeof raw.sourceId === "string" && OBJECT_ID_PATTERN.test(raw.sourceId)) {
    object.sourceId = raw.sourceId;
  }
  if (typeof raw.targetId === "string" && OBJECT_ID_PATTERN.test(raw.targetId)) {
    object.targetId = raw.targetId;
  }
  if (typeof raw.sourceAnchor === "string" && (ANCHOR_NAMES as readonly string[]).includes(raw.sourceAnchor)) {
    object.sourceAnchor = raw.sourceAnchor as NonNullable<BoardObject["sourceAnchor"]>;
  }
  if (typeof raw.targetAnchor === "string" && (ANCHOR_NAMES as readonly string[]).includes(raw.targetAnchor)) {
    object.targetAnchor = raw.targetAnchor as NonNullable<BoardObject["targetAnchor"]>;
  }
  if (typeof raw.deleted === "boolean") {
    object.deleted = raw.deleted;
  }
  if (isFiniteNumber(raw.deletedAt)) {
    object.deletedAt = raw.deletedAt;
  }
  if (typeof raw.createdBy === "string" && raw.createdBy.length > 0 && raw.createdBy.length <= 64) {
    object.createdBy = raw.createdBy;
  }
  if (isFiniteNumber(raw.createdAt)) {
    object.createdAt = raw.createdAt;
  }

  return object;
}

function clearReferences(objects: BoardObject[]): void {
  const liveIds = new Set<string>();
  const liveFrameIds = new Set<string>();

  for (const object of objects) {
    if (object.deleted !== true) {
      liveIds.add(object.id);
      if (object.type === "frame") {
        liveFrameIds.add(object.id);
      }
    }
  }

  for (const object of objects) {
    if (object.parentId !== undefined && (object.parentId === object.id || !liveFrameIds.has(object.parentId))) {
      delete object.parentId;
    }
    if (object.sourceId !== undefined && (object.sourceId === object.id || !liveIds.has(object.sourceId))) {
      delete object.sourceId;
    }
    if (object.targetId !== undefined && (object.targetId === object.id || !liveIds.has(object.targetId))) {
      delete object.targetId;
    }
  }
}

export interface SafeReadOptions {
  includeDeleted?: boolean;
}

export function collectValidObjects(input: unknown): BoardObject[] {
  const result: BoardObject[] = [];
  const seen = new Set<string>();

  for (const candidate of candidateList(input)) {
    try {
      const object = readCanonical(candidate);
      if (!object || seen.has(object.id)) {
        continue;
      }
      seen.add(object.id);
      result.push(object);
    } catch {
      // Lenient reading must never throw; skip unreadable candidates.
    }
  }

  return result;
}

function compareByZThenId(a: BoardObject, b: BoardObject): number {
  if (a.z !== b.z) {
    return a.z - b.z;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

export function safeRead(input: unknown, options: SafeReadOptions = {}): BoardObject[] {
  try {
    const result = collectValidObjects(input);

    clearReferences(result);

    const visible =
      options.includeDeleted === true ? result : result.filter((object) => object.deleted !== true);

    breakParentCycles(visible);
    visible.sort(compareByZThenId);

    return visible;
  } catch {
    return [];
  }
}
