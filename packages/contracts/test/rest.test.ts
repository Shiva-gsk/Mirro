import { describe, expect, it } from "vitest";
import {
  acceptShareLinkRequestSchema,
  acceptShareLinkResponseSchema,
  apiErrorSchema,
  authResponseSchema,
  boardMemberSchema,
  boardSchema,
  commentSchema,
  configResponseSchema,
  createBoardRequestSchema,
  createCommentRequestSchema,
  createObjectRequestSchema,
  createObjectResponseSchema,
  createShareLinkRequestSchema,
  createShareLinkResponseSchema,
  createVersionRequestSchema,
  createWorkspaceRequestSchema,
  evalSessionResponseSchema,
  getObjectsResponseSchema,
  loginRequestSchema,
  notificationSchema,
  objectResponseSchema,
  patchCommentRequestSchema,
  putBoardMemberRequestSchema,
  registerRequestSchema,
  restoreVersionRequestSchema,
  restoreVersionResponseSchema,
  savedAckSchema,
  shareLinkSchema,
  sseEventSchema,
  updateBoardRequestSchema,
  updateWorkspaceRequestSchema,
  userSchema,
  versionObjectsResponseSchema,
  versionSchema,
  workspaceSchema,
} from "../src/index.js";

const uuid = "123e4567-e89b-12d3-a456-426614174000";
const otherUuid = "223e4567-e89b-12d3-a456-426614174001";
const iso = "2026-12-22T10:00:00.000Z";
const objectId = "note_12345678";

const user = {
  id: uuid,
  email: "ana@example.com",
  display_name: "Ana",
  is_guest: false,
  is_system: false,
  created_at: iso,
};

const board = {
  id: uuid,
  workspace_id: otherUuid,
  name: "Retro",
  created_by: uuid,
  created_at: iso,
  updated_at: iso,
  deleted_at: null,
};

const comment = {
  id: uuid,
  board_id: otherUuid,
  object_id: null,
  parent_comment_id: null,
  author_id: uuid,
  body: "Looks good",
  resolved_at: null,
  created_at: iso,
  updated_at: iso,
};

describe("error envelope", () => {
  it("accepts the documented shape and rejects malformed codes or extra keys", () => {
    expect(
      apiErrorSchema.safeParse({
        error: { code: "FORBIDDEN", message: "Not allowed", request_id: "req-1" },
      }).success,
    ).toBe(true);
    expect(
      apiErrorSchema.safeParse({
        error: { code: "forbidden", message: "Not allowed", request_id: "req-1" },
      }).success,
    ).toBe(false);
    expect(
      apiErrorSchema.safeParse({
        error: { code: "FORBIDDEN", message: "Not allowed", request_id: "req-1", stack: "x" },
      }).success,
    ).toBe(false);
    expect(apiErrorSchema.safeParse({ error: { code: "FORBIDDEN", message: "x" } }).success).toBe(false);
  });
});

describe("auth contracts", () => {
  it("validates register and login requests", () => {
    expect(
      registerRequestSchema.safeParse({
        email: "ana@example.com",
        password: "correct horse battery",
        display_name: "Ana",
      }).success,
    ).toBe(true);
    expect(
      loginRequestSchema.safeParse({ email: "ana@example.com", password: "correct horse battery" }).success,
    ).toBe(true);

    expect(
      registerRequestSchema.safeParse({ email: "not-an-email", password: "longenough", display_name: "A" })
        .success,
    ).toBe(false);
    expect(
      registerRequestSchema.safeParse({ email: "a@b.co", password: "short", display_name: "A" }).success,
    ).toBe(false);
    expect(
      registerRequestSchema.safeParse({ email: "a@b.co", password: "x".repeat(201), display_name: "A" })
        .success,
    ).toBe(false);
    expect(
      registerRequestSchema.safeParse({ email: "a@b.co", password: "longenough", display_name: "" }).success,
    ).toBe(false);
  });

  it("validates users and auth responses", () => {
    expect(userSchema.safeParse(user).success).toBe(true);
    expect(userSchema.safeParse({ ...user, email: null, is_guest: true }).success).toBe(true);
    expect(userSchema.safeParse({ ...user, is_guest: "no" }).success).toBe(false);
    expect(authResponseSchema.safeParse({ user, token: "opaque-token" }).success).toBe(true);
    expect(authResponseSchema.safeParse({ user, token: "" }).success).toBe(false);
  });
});

describe("workspace and board contracts", () => {
  it("validates workspace requests and schema", () => {
    expect(createWorkspaceRequestSchema.safeParse({ name: "Team" }).success).toBe(true);
    expect(updateWorkspaceRequestSchema.safeParse({ name: "Renamed" }).success).toBe(true);
    expect(createWorkspaceRequestSchema.safeParse({ name: "" }).success).toBe(false);
    expect(createWorkspaceRequestSchema.safeParse({ name: "x".repeat(101) }).success).toBe(false);
    expect(workspaceSchema.safeParse({ id: uuid, name: "Team", created_by: uuid, created_at: iso }).success).toBe(
      true,
    );
  });

  it("validates board requests, roles and members", () => {
    expect(createBoardRequestSchema.safeParse({ name: "Sprint 12" }).success).toBe(true);
    expect(updateBoardRequestSchema.safeParse({ name: "New name" }).success).toBe(true);
    expect(createBoardRequestSchema.safeParse({ name: "" }).success).toBe(false);
    expect(boardSchema.safeParse(board).success).toBe(true);
    expect(boardSchema.safeParse({ ...board, role: "commenter" }).success).toBe(true);
    expect(boardSchema.safeParse({ ...board, role: "admin" }).success).toBe(false);
    expect(
      boardMemberSchema.safeParse({
        board_id: uuid,
        user_id: otherUuid,
        display_name: "Ben",
        role: "viewer",
      }).success,
    ).toBe(true);
    expect(putBoardMemberRequestSchema.safeParse({ role: "editor" }).success).toBe(true);
    expect(putBoardMemberRequestSchema.safeParse({ role: "admin" }).success).toBe(false);
  });
});

describe("share link contracts", () => {
  it("validates create requests and responses", () => {
    expect(createShareLinkRequestSchema.safeParse({ role: "editor" }).success).toBe(true);
    expect(createShareLinkRequestSchema.safeParse({ role: "viewer", expires_in_hours: 24 }).success).toBe(true);
    expect(createShareLinkRequestSchema.safeParse({ role: "owner" }).success).toBe(false);
    expect(createShareLinkRequestSchema.safeParse({ role: "viewer", expires_in_hours: 0 }).success).toBe(false);
    expect(createShareLinkRequestSchema.safeParse({ role: "viewer", expires_in_hours: 1.5 }).success).toBe(
      false,
    );
    expect(
      createShareLinkResponseSchema.safeParse({ id: uuid, url: "https://mirro.app/s/token123", token: "token123" })
        .success,
    ).toBe(true);

    const listItem = shareLinkSchema.parse({
      id: uuid,
      role: "viewer",
      expires_at: null,
      revoked_at: null,
      created_at: iso,
      token: "must-not-leak",
    });
    expect(listItem).not.toHaveProperty("token");
  });

  it("validates accept requests and responses", () => {
    expect(acceptShareLinkRequestSchema.safeParse({}).success).toBe(true);
    expect(acceptShareLinkRequestSchema.safeParse({ display_name: "Guest" }).success).toBe(true);
    expect(
      acceptShareLinkResponseSchema.safeParse({
        user,
        token: "guest-token",
        board_id: otherUuid,
        role: "viewer",
      }).success,
    ).toBe(true);
    expect(
      acceptShareLinkResponseSchema.safeParse({
        user,
        token: "guest-token",
        board_id: otherUuid,
        role: "owner",
      }).success,
    ).toBe(false);
  });
});

describe("version contracts", () => {
  it("validates version creation, listing, preview and restore payloads", () => {
    expect(createVersionRequestSchema.safeParse({ label: "Before redesign" }).success).toBe(true);
    expect(createVersionRequestSchema.safeParse({ label: "" }).success).toBe(false);
    expect(
      versionSchema.safeParse({
        id: uuid,
        label: null,
        kind: "checkpoint",
        created_by: null,
        created_at: iso,
      }).success,
    ).toBe(true);
    expect(
      versionSchema.safeParse({
        id: uuid,
        label: "manual",
        kind: "bogus",
        created_by: uuid,
        created_at: iso,
      }).success,
    ).toBe(false);

    expect(
      versionObjectsResponseSchema.safeParse({
        objects: [
          { id: objectId, type: "sticky", x: 0, y: 0, w: 200, h: 120, z: 1, text: "hi" },
        ],
      }).success,
    ).toBe(true);

    expect(restoreVersionRequestSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(restoreVersionRequestSchema.safeParse({ confirm: false }).success).toBe(false);
    expect(restoreVersionRequestSchema.safeParse({}).success).toBe(false);
    expect(
      restoreVersionResponseSchema.safeParse({ backup_version_id: uuid, update_id: "upd-1" }).success,
    ).toBe(true);
  });
});

describe("comment and notification contracts", () => {
  it("validates comment create and patch payloads", () => {
    const created = createCommentRequestSchema.parse({ body: "Hello @Ben", mentioned_user_ids: [otherUuid] });
    expect(created.mentioned_user_ids).toEqual([otherUuid]);
    expect(createCommentRequestSchema.parse({ body: "Just text" }).mentioned_user_ids).toEqual([]);
    expect(
      createCommentRequestSchema.safeParse({
        body: "note",
        object_id: objectId,
        parent_comment_id: uuid,
      }).success,
    ).toBe(true);

    expect(createCommentRequestSchema.safeParse({ body: "" }).success).toBe(false);
    expect(createCommentRequestSchema.safeParse({ body: "x".repeat(4001) }).success).toBe(false);
    expect(
      createCommentRequestSchema.safeParse({
        body: "hi",
        mentioned_user_ids: Array.from({ length: 21 }, () => otherUuid),
      }).success,
    ).toBe(false);
    expect(createCommentRequestSchema.safeParse({ body: "hi", object_id: "short" }).success).toBe(false);
    expect(patchCommentRequestSchema.safeParse({ body: "edited" }).success).toBe(true);
    expect(patchCommentRequestSchema.safeParse({ body: "" }).success).toBe(false);
  });

  it("validates comment and notification resources", () => {
    expect(commentSchema.safeParse(comment).success).toBe(true);
    expect(commentSchema.safeParse({ ...comment, body: "" }).success).toBe(false);
    expect(
      notificationSchema.safeParse({
        id: uuid,
        user_id: uuid,
        type: "mention",
        resource_type: "comment",
        resource_id: uuid,
        payload: { board_id: otherUuid },
        read_at: null,
        created_at: iso,
      }).success,
    ).toBe(true);
    expect(
      notificationSchema.safeParse({
        id: uuid,
        user_id: uuid,
        type: "unknown",
        resource_type: "comment",
        resource_id: uuid,
        payload: {},
        read_at: null,
        created_at: iso,
      }).success,
    ).toBe(false);
  });
});

describe("object REST and eval hook contracts", () => {
  it("validates create request defaults and response shapes", () => {
    const createRequest = createObjectRequestSchema.parse({
      type: "sticky",
      unknown: "field",
      id: "client_supplied",
      z: 99,
    });

    expect(createRequest).toMatchObject({ type: "sticky", x: 0, y: 0, w: 200, h: 120, text: "" });
    expect(createRequest).not.toHaveProperty("unknown");
    expect(createRequest).not.toHaveProperty("id");
    expect(createRequest).not.toHaveProperty("z");
    expect(createObjectRequestSchema.safeParse({ type: "connector", w: -100, h: 0 }).success).toBe(true);
    expect(createObjectRequestSchema.safeParse({ type: "sticky", x: 1_000_001 }).success).toBe(false);

    expect(createObjectResponseSchema.safeParse({ id: objectId }).success).toBe(true);
    expect(createObjectResponseSchema.safeParse({ id: objectId, extra: true }).success).toBe(false);

    const object = { id: objectId, type: "sticky", x: 0, y: 0, w: 200, h: 120, z: 1, text: "hi" };
    expect(getObjectsResponseSchema.safeParse({ objects: [object], extra: "allowed" }).success).toBe(true);
    expect(objectResponseSchema.safeParse(object).success).toBe(true);
    expect(objectResponseSchema.safeParse({ ...object, h: -1 }).success).toBe(false);
  });

  it("requires the exact eval session keys and flags", () => {
    const session = {
      board_id: uuid,
      owner_token: "owner",
      editor_token: "editor",
      commenter_token: "commenter",
      viewer_token: "viewer",
    };

    expect(evalSessionResponseSchema.safeParse(session).success).toBe(true);
    const missing: Partial<typeof session> = { ...session };
    delete missing.viewer_token;
    expect(evalSessionResponseSchema.safeParse(missing).success).toBe(false);
    expect(evalSessionResponseSchema.safeParse({ ...session, extra: "nope" }).success).toBe(false);
    expect(evalSessionResponseSchema.safeParse({ ...session, board_id: "not-uuid" }).success).toBe(false);

    expect(configResponseSchema.safeParse({ eval_mode: false, ai_enabled: true }).success).toBe(true);
    expect(configResponseSchema.safeParse({ eval_mode: false }).success).toBe(false);
    expect(configResponseSchema.safeParse({ eval_mode: false, ai_enabled: true, extra: 1 }).success).toBe(
      false,
    );
  });
});

describe("realtime and event contracts", () => {
  it("validates saved acknowledgements strictly", () => {
    expect(savedAckSchema.safeParse({ type: "saved", n: 0 }).success).toBe(true);
    expect(savedAckSchema.safeParse({ type: "saved", n: "3" }).success).toBe(false);
    expect(savedAckSchema.safeParse({ type: "saved", n: -1 }).success).toBe(false);
    expect(savedAckSchema.safeParse({ type: "saved", n: 1.5 }).success).toBe(false);
    expect(savedAckSchema.safeParse({ type: "saved", n: 1, extra: true }).success).toBe(false);
  });

  it("validates SSE notification and comment events", () => {
    const notification = {
      id: uuid,
      user_id: uuid,
      type: "comment",
      resource_type: "comment",
      resource_id: uuid,
      payload: {},
      read_at: null,
      created_at: iso,
    };

    expect(sseEventSchema.safeParse({ type: "notification", notification }).success).toBe(true);
    expect(sseEventSchema.safeParse({ type: "comment", comment }).success).toBe(true);
    expect(sseEventSchema.safeParse({ type: "unknown", comment }).success).toBe(false);
    expect(sseEventSchema.safeParse({ type: "comment", comment: { id: "x" } }).success).toBe(false);
  });
});
