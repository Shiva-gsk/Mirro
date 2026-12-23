import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { aiMarkerSchema, aiProposalSchema } from "@mirro/contracts";
import { strictBoardObjectSchema } from "@mirro/board-schema";
import {
  aiMarkerKey,
  applyProposal,
  createUndoManager,
  readBoardState,
  readObject,
  uuidV5,
  writeBoardObject,
} from "./apply.mjs";
import {
  CREATED_AT,
  JOB_ID_2,
  JOB_ID,
  NOTE_A_ID,
  NOTE_B_ID,
  NOTE_C_ID,
  NOTE_D_ID,
  baselineObjects,
  clusterProposalFor,
  multiCreateProposalFor,
  seedBaseline,
} from "./fixtures.mjs";
import { createClient, destroyClient, startHocuspocus, waitFor } from "./realtime.mjs";

const LOCAL_ORIGIN = "local-user:client-a";
const REMOTE_ORIGIN = "local-user:client-b";

async function startTwoClientBoard(name, seed = seedBaseline) {
  const started = await startHocuspocus();
  const a = createClient(started.url, { name, token: "editor" });
  const b = createClient(started.url, { name, token: "editor" });
  try {
    await waitFor(() => a.events.synced > 0 && b.events.synced > 0, {
      label: "two clients synced",
    });
    const direct = await started.server.hocuspocus.openDirectConnection(name, { kind: "seed" });
    try {
      await direct.transact((doc) => seed(doc));
    } finally {
      await direct.disconnect();
    }
    await waitFor(
      () =>
        started.server.hocuspocus.documents.get(name)?.getMap("objects").size > 0 &&
        a.document.getMap("objects").size > 0 &&
        b.document.getMap("objects").size > 0,
      { label: "baseline broadcast to clients and server" },
    );
    return { ...started, a, b, name };
  } catch (error) {
    destroyClient(a);
    destroyClient(b);
    await started.server.destroy();
    throw error;
  }
}

async function stopTwoClientBoard(board) {
  destroyClient(board.a);
  destroyClient(board.b);
  await board.server.destroy();
}

async function waitConverged(board, clients) {
  const serverDoc = board.server.hocuspocus.documents.get(board.name);
  await waitFor(
    () =>
      clients.every(
        (client) =>
          isDeepStrictEqual(readBoardState(client.document), readBoardState(clients[0].document)) &&
          isDeepStrictEqual(readBoardState(serverDoc), readBoardState(clients[0].document)),
      ),
    { label: "clients and server converged" },
  );
}

test("local apply is one tracked transaction; undo restores every AI change in one step and redo restores it", async () => {
  const board = await startTwoClientBoard("board:undo-one");
  try {
    const proposal = aiProposalSchema.parse(clusterProposalFor(JOB_ID, CREATED_AT));
    const frameId = uuidV5(JOB_ID, "frame:0");
    assert.deepEqual(
      readObject(board.a.document, NOTE_A_ID),
      baselineObjects().find((object) => object.id === NOTE_A_ID),
    );

    const undoA = createUndoManager(board.a.document, LOCAL_ORIGIN);
    const undoB = createUndoManager(board.b.document, REMOTE_ORIGIN);

    const localUpdates = [];
    const preApply = Y.encodeStateAsUpdate(board.a.document);
    const recordUpdate = (update) => localUpdates.push(update);
    board.a.document.on("update", recordUpdate);
    const result = applyProposal(board.a.document, JOB_ID, proposal, {
      via: "client",
      origin: LOCAL_ORIGIN,
    });
    board.a.document.off("update", recordUpdate);

    assert.equal(result.applied, 3);
    assert.equal(result.skipped, 0);
    assert.equal(result.noop, false);
    assert.deepEqual(result.createdIds, [frameId]);
    assert.deepEqual(result.patchedIds, [NOTE_A_ID, NOTE_B_ID]);
    assert.equal(localUpdates.length, 1, "marker and result must travel in one update");

    const replayed = new Y.Doc();
    Y.applyUpdate(replayed, preApply);
    Y.applyUpdate(replayed, localUpdates[0]);
    assert.deepEqual(aiMarkerSchema.parse(replayed.getMap("boardMeta").get(aiMarkerKey(JOB_ID))), {
      via: "client",
    });
    assert.equal(replayed.getMap("objects").has(frameId), true);
    assert.equal(readObject(replayed, NOTE_A_ID).x, 20);

    const appliedState = readBoardState(board.a.document);
    assert.equal(appliedState.markers[aiMarkerKey(JOB_ID)].via, "client");
    assert.equal(readObject(board.a.document, frameId).text, "Theme A");
    assert.equal(readObject(board.a.document, frameId).createdAt, CREATED_AT);
    assert.deepEqual(readObject(board.a.document, NOTE_A_ID), {
      ...baselineObjects().find((object) => object.id === NOTE_A_ID),
      x: 20,
      y: 420,
      parentId: frameId,
    });
    assert.equal(readObject(board.a.document, NOTE_B_ID).parentId, frameId);
    assert.equal(undoA.undoStack.length, 1);
    assert.equal(undoA.canUndo(), true);
    assert.equal(undoB.canUndo(), false);

    await waitConverged(board, [board.a, board.b]);
    assert.deepEqual(readBoardState(board.b.document), appliedState);

    undoA.undo();
    assert.equal(undoA.canUndo(), false);
    assert.equal(undoA.canRedo(), true);
    const undoneState = readBoardState(board.a.document);
    assert.equal(undoneState.objects.some((object) => object.id === frameId), false);
    assert.deepEqual(readObject(board.a.document, NOTE_A_ID), {
      ...baselineObjects().find((object) => object.id === NOTE_A_ID),
    });
    assert.deepEqual(readObject(board.a.document, NOTE_B_ID), {
      ...baselineObjects().find((object) => object.id === NOTE_B_ID),
    });
    assert.deepEqual(undoneState.markers[aiMarkerKey(JOB_ID)], { via: "client" });

    await waitConverged(board, [board.a, board.b]);
    assert.deepEqual(readBoardState(board.b.document), undoneState);

    undoA.redo();
    assert.equal(undoA.canUndo(), true);
    assert.equal(undoA.canRedo(), false);
    assert.deepEqual(readBoardState(board.a.document), appliedState);
    await waitConverged(board, [board.a, board.b]);
    assert.deepEqual(readBoardState(board.b.document), appliedState);
  } finally {
    await stopTwoClientBoard(board);
  }
});

test("single undo after intervening remote edits removes only the AI transaction and preserves remote edits", async () => {
  const board = await startTwoClientBoard("board:undo-remote");
  try {
    const proposal = aiProposalSchema.parse(clusterProposalFor(JOB_ID, CREATED_AT));
    const frameId = uuidV5(JOB_ID, "frame:0");
    const undoA = createUndoManager(board.a.document, LOCAL_ORIGIN);
    createUndoManager(board.b.document, REMOTE_ORIGIN);

    applyProposal(board.a.document, JOB_ID, proposal, {
      via: "client",
      origin: LOCAL_ORIGIN,
    });
    await waitConverged(board, [board.a, board.b]);

    board.b.document.transact(() => {
      const objects = board.b.document.getMap("objects");
      objects.get(NOTE_A_ID).set("text", "remote edit");
      const note = new Y.Map();
      objects.set(NOTE_D_ID, note);
      note.set("id", NOTE_D_ID);
      note.set("type", "sticky");
      note.set("x", 900);
      note.set("y", 40);
      note.set("w", 200);
      note.set("h", 120);
      note.set("z", 30);
      note.set("text", "added remotely");
    }, REMOTE_ORIGIN);
    await waitConverged(board, [board.a, board.b]);
    assert.equal(readObject(board.a.document, NOTE_A_ID).text, "remote edit");
    assert.equal(readObject(board.a.document, NOTE_D_ID).text, "added remotely");

    undoA.undo();
    await waitConverged(board, [board.a, board.b]);
    for (const doc of [board.a.document, board.b.document]) {
      assert.equal(doc.getMap("objects").has(frameId), false);
      const noteA = readObject(doc, NOTE_A_ID);
      assert.equal(noteA.x, 10);
      assert.equal(noteA.y, 20);
      assert.equal(noteA.parentId, undefined);
      assert.equal(noteA.text, "remote edit");
      assert.equal(readObject(doc, NOTE_B_ID).x, 300);
      assert.equal(readObject(doc, NOTE_D_ID).text, "added remotely");
      assert.deepEqual(doc.getMap("boardMeta").get(aiMarkerKey(JOB_ID)), { via: "client" });
    }

    undoA.redo();
    await waitConverged(board, [board.a, board.b]);
    for (const doc of [board.a.document, board.b.document]) {
      assert.equal(readObject(doc, frameId).text, "Theme A");
      const noteA = readObject(doc, NOTE_A_ID);
      assert.equal(noteA.x, 20);
      assert.equal(noteA.y, 420);
      assert.equal(noteA.parentId, frameId);
      assert.equal(noteA.text, "remote edit");
      assert.equal(readObject(doc, NOTE_D_ID).text, "added remotely");
    }
  } finally {
    await stopTwoClientBoard(board);
  }
});

test("apply is idempotent, skips stale patches and existing tombstoned IDs, and rejects malformed proposals before mutation", () => {
  const doc = new Y.Doc();
  seedBaseline(doc);
  const objects = doc.getMap("objects");
  objects.get(NOTE_B_ID).set("x", 999);
  const proposal = aiProposalSchema.parse(clusterProposalFor(JOB_ID, CREATED_AT));
  const frameId = uuidV5(JOB_ID, "frame:0");

  const first = applyProposal(doc, JOB_ID, proposal, { via: "client", origin: LOCAL_ORIGIN });
  assert.equal(first.applied, 2);
  assert.equal(first.skipped, 1);
  assert.equal(first.noop, false);
  assert.deepEqual(first.createdIds, [frameId]);
  assert.deepEqual(first.patchedIds, [NOTE_A_ID]);
  assert.equal(readObject(doc, NOTE_A_ID).x, 20);
  assert.equal(readObject(doc, NOTE_B_ID).x, 999);
  assert.equal(readObject(doc, frameId).text, "Theme A");

  const afterFirst = readBoardState(doc);
  const second = applyProposal(doc, JOB_ID, proposal, { via: "server", origin: "gateway:ai" });
  assert.deepEqual(second, {
    applied: 0,
    skipped: 0,
    createdIds: [],
    patchedIds: [],
    noop: true,
  });
  assert.deepEqual(readBoardState(doc), afterFirst);
  assert.deepEqual(doc.getMap("boardMeta").get(aiMarkerKey(JOB_ID)), { via: "client" });

  const staleDoc = new Y.Doc();
  seedBaseline(staleDoc);
  staleDoc.getMap("objects").get(NOTE_A_ID).set("x", 777);
  staleDoc.getMap("objects").get(NOTE_B_ID).set("y", 888);
  const staleBefore = readBoardState(staleDoc);
  const stale = applyProposal(staleDoc, JOB_ID, proposal, {
    via: "client",
    origin: LOCAL_ORIGIN,
  });
  assert.equal(stale.applied, 0);
  assert.equal(stale.skipped, 3);
  assert.equal(stale.noop, true);
  assert.deepEqual(stale.createdIds, []);
  assert.equal(staleDoc.getMap("objects").has(frameId), false);
  assert.deepEqual(readBoardState(staleDoc), staleBefore);
  assert.equal(staleDoc.getMap("boardMeta").has(aiMarkerKey(JOB_ID)), false);

  const multiProposal = aiProposalSchema.parse(multiCreateProposalFor(JOB_ID_2, CREATED_AT));
  const stickyId = uuidV5(JOB_ID_2, "summary:sticky");
  const tombstoneDoc = new Y.Doc();
  seedBaseline(tombstoneDoc);
  writeBoardObject(tombstoneDoc, {
    id: stickyId,
    type: "sticky",
    x: 1,
    y: 1,
    w: 200,
    h: 120,
    z: 1,
    text: "old tombstone",
    deleted: true,
    deletedAt: 123,
  });
  const multi = applyProposal(tombstoneDoc, JOB_ID_2, multiProposal, {
    via: "client",
    origin: LOCAL_ORIGIN,
  });
  assert.equal(multi.applied, 1);
  assert.equal(multi.skipped, 1);
  assert.equal(readObject(tombstoneDoc, stickyId).text, "old tombstone");
  assert.equal(readObject(tombstoneDoc, stickyId).deleted, true);
  assert.equal(readObject(tombstoneDoc, uuidV5(JOB_ID_2, "summary:frame")).text, "AI Summary");

  const invalidDoc = new Y.Doc();
  seedBaseline(invalidDoc);
  const invalidBefore = readBoardState(invalidDoc);
  assert.throws(() =>
    applyProposal(invalidDoc, JOB_ID, { ...proposal, injected: true }, {
      via: "client",
      origin: LOCAL_ORIGIN,
    }),
  );
  assert.deepEqual(readBoardState(invalidDoc), invalidBefore);
  assert.equal(invalidDoc.getMap("boardMeta").has(aiMarkerKey(JOB_ID)), false);
});

test("deterministic UUIDv5 IDs and fixture proposals/objects satisfy the workspace contracts", () => {
  const frameA = uuidV5(JOB_ID, "frame:0");
  assert.match(frameA, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(frameA, uuidV5(JOB_ID, "frame:0"));
  assert.notEqual(frameA, uuidV5(JOB_ID, "frame:1"));
  assert.notEqual(frameA, uuidV5(JOB_ID_2, "frame:0"));

  for (const object of baselineObjects()) {
    assert.equal(strictBoardObjectSchema.safeParse(object).success, true, object.id);
  }
  for (const proposal of [
    clusterProposalFor(JOB_ID, CREATED_AT),
    multiCreateProposalFor(JOB_ID_2, CREATED_AT),
  ]) {
    assert.equal(aiProposalSchema.safeParse(proposal).success, true);
  }
  assert.equal(
    aiProposalSchema.safeParse({ ...clusterProposalFor(JOB_ID, CREATED_AT), version: 2 }).success,
    false,
  );
  assert.match(NOTE_C_ID, /^[A-Za-z0-9_-]{8,64}$/);
});
