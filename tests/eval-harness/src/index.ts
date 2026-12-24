import assert from "node:assert/strict";

export interface EvalSession {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

async function req(
  baseUrl: string,
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<{ status: number; body: unknown }> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    ...init,
    headers,
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, body };
}

export async function runEvalHarness(baseUrl: string): Promise<void> {
  const cfg = await req(baseUrl, "/api/config");
  assert.equal(cfg.status, 200, "/api/config must return 200");
  assert.equal((cfg.body as { eval_mode?: boolean }).eval_mode, true, "eval_mode must be true");

  const sessionRes = await req(baseUrl, "/api/eval/session", { method: "POST" });
  assert.equal(sessionRes.status, 201, "POST /api/eval/session must return 201");
  const session = sessionRes.body as EvalSession;
  assert.ok(session.board_id && session.owner_token && session.editor_token && session.commenter_token && session.viewer_token);

  // Unauthenticated -> 401
  const unauth = await req(baseUrl, `/api/boards/${session.board_id}/objects`);
  assert.equal(unauth.status, 401);

  // Viewer/commenter cannot write -> 403
  for (const roToken of [session.viewer_token, session.commenter_token]) {
    const roGet = await req(baseUrl, `/api/boards/${session.board_id}/objects`, {}, roToken);
    assert.equal(roGet.status, 200);
    const roPost = await req(
      baseUrl,
      `/api/boards/${session.board_id}/objects`,
      { method: "POST", body: JSON.stringify({ type: "sticky", text: "nope" }) },
      roToken,
    );
    assert.equal(roPost.status, 403);
  }

  // Editor creates, patches, and deletes
  const created = await req(
    baseUrl,
    `/api/boards/${session.board_id}/objects`,
    { method: "POST", body: JSON.stringify({ type: "sticky", x: 10, y: 20, text: "hello" }) },
    session.editor_token,
  );
  assert.equal(created.status, 201);
  const objectId = (created.body as { id: string }).id;
  assert.ok(objectId);

  const patched = await req(
    baseUrl,
    `/api/boards/${session.board_id}/objects/${objectId}`,
    { method: "PATCH", body: JSON.stringify({ x: 100, text: "updated" }) },
    session.editor_token,
  );
  assert.equal(patched.status, 200);
  assert.equal((patched.body as { x: number; text: string }).x, 100);

  const list = await req(baseUrl, `/api/boards/${session.board_id}/objects`, {}, session.viewer_token);
  assert.equal(list.status, 200);
  assert.equal((list.body as { objects: unknown[] }).objects.length, 1);

  const del1 = await req(
    baseUrl,
    `/api/boards/${session.board_id}/objects/${objectId}`,
    { method: "DELETE" },
    session.owner_token,
  );
  assert.equal(del1.status, 204);

  // Idempotent second DELETE -> 204; PATCH on tombstoned -> 404
  const del2 = await req(
    baseUrl,
    `/api/boards/${session.board_id}/objects/${objectId}`,
    { method: "DELETE" },
    session.owner_token,
  );
  assert.equal(del2.status, 204);

  const patchDeleted = await req(
    baseUrl,
    `/api/boards/${session.board_id}/objects/${objectId}`,
    { method: "PATCH", body: JSON.stringify({ x: 200 }) },
    session.owner_token,
  );
  assert.equal(patchDeleted.status, 404);
}
