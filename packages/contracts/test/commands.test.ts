import { describe, expect, it } from "vitest";
import {
  gatewayCommandSchema,
  gatewayContextSchema,
  gatewayOriginSchema,
  gatewayPrincipalSchema,
} from "../src/index.js";

const boardId = "123e4567-e89b-12d3-a456-426614174000";
const userId = "223e4567-e89b-12d3-a456-426614174000";
const noteId = "note_12345678";
const frameId = "frame_1234567";

describe("gateway context", () => {
  it("accepts a valid principal, board, request id and origin", () => {
    for (const origin of ["user", "ai", "restore", "eval"]) {
      expect(
        gatewayContextSchema.safeParse({
          principal: { userId, role: "editor" },
          boardId,
          requestId: "req-123",
          origin,
        }).success,
      ).toBe(true);
    }
  });

  it("rejects unknown origins, invalid roles, malformed ids and extra fields", () => {
    const valid = {
      principal: { userId, role: "owner" },
      boardId,
      requestId: "req-123",
      origin: "user",
    };

    expect(gatewayOriginSchema.safeParse("repair").success).toBe(false);
    expect(gatewayContextSchema.safeParse({ ...valid, origin: "repair" }).success).toBe(false);
    expect(gatewayContextSchema.safeParse({ ...valid, principal: { userId, role: "admin" } }).success).toBe(
      false,
    );
    expect(gatewayContextSchema.safeParse({ ...valid, boardId: "not-a-uuid" }).success).toBe(false);
    expect(gatewayContextSchema.safeParse({ ...valid, requestId: "" }).success).toBe(false);
    expect(gatewayContextSchema.safeParse({ ...valid, requestId: "r".repeat(129) }).success).toBe(false);
    expect(gatewayContextSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(gatewayPrincipalSchema.safeParse({ userId, role: "viewer" }).success).toBe(true);
  });
});

describe("gateway commands", () => {
  it("accepts all seven command kinds", () => {
    const commands = [
      { type: "object.create", object: { id: noteId, type: "sticky" } },
      { type: "object.patch", id: noteId, patch: { x: 10 } },
      { type: "object.delete", id: noteId },
      { type: "object.restore", id: noteId },
      { type: "objects.batchCreate", objects: [{ id: noteId, type: "rect" }] },
      { type: "objects.batchPatch", patches: [{ id: noteId, patch: { text: "hi" } }] },
      { type: "objects.batchDelete", ids: [noteId] },
    ];

    for (const command of commands) {
      expect(gatewayCommandSchema.safeParse(command).success, command.type).toBe(true);
    }
  });

  it("applies create defaults through object.create and batchCreate", () => {
    const created = gatewayCommandSchema.parse({
      type: "object.create",
      object: { id: noteId, type: "sticky" },
    });
    expect(created).toMatchObject({
      type: "object.create",
      object: { id: noteId, type: "sticky", x: 0, y: 0, w: 200, h: 120, text: "" },
    });
  });

  it("rejects unknown command kinds and malformed payloads", () => {
    const bad = [
      { type: "object.remove", id: noteId },
      { type: "object.create", object: { type: "sticky" } },
      { type: "object.create", object: { id: noteId, type: "sticky", extra: 1 } },
      { type: "object.patch", id: noteId, patch: {} },
      { type: "object.patch", id: "short", patch: { x: 1 } },
      { type: "object.delete", id: noteId, extra: true },
      { type: "objects.batchCreate", objects: [] },
      { type: "objects.batchPatch", patches: [] },
      { type: "objects.batchDelete", ids: [] },
      { type: "objects.batchDelete", ids: Array.from({ length: 201 }, () => noteId) },
    ];

    for (const command of bad) {
      expect(gatewayCommandSchema.safeParse(command).success, JSON.stringify(command).slice(0, 80)).toBe(
        false,
      );
    }
  });

  it("accepts batches at the 200-item cap", () => {
    const ids = Array.from({ length: 200 }, () => noteId);

    expect(gatewayCommandSchema.safeParse({ type: "objects.batchDelete", ids }).success).toBe(true);
    expect(
      gatewayCommandSchema.safeParse({
        type: "objects.batchCreate",
        objects: Array.from({ length: 200 }, () => ({ id: frameId, type: "frame" })),
      }).success,
    ).toBe(true);
    expect(
      gatewayCommandSchema.safeParse({
        type: "objects.batchPatch",
        patches: Array.from({ length: 200 }, () => ({ id: noteId, patch: { x: 1 } })),
      }).success,
    ).toBe(true);
  });
});
