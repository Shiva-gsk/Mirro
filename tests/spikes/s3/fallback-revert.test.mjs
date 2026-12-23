import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import { aiClaimResponseSchema, aiMarkerSchema, aiProposalSchema } from "@mirro/contracts";
import { applyMigrations } from "../../../infra/migrations/apply.mjs";
import { createTestDatabase, seedBoard } from "../../migrations/helpers.mjs";
import {
  aiMarkerKey,
  applyProposal,
  createUndoManager,
  readBoardState,
  readObject,
  uuidV5,
} from "./apply.mjs";
import {
  CREATED_AT,
  NOTE_A_ID,
  NOTE_B_ID,
  NOW,
  baselineObjects,
  clusterProposalFor,
  multiCreateProposalFor,
  seedBaseline,
} from "./fixtures.mjs";
import {
  applyFallback,
  claimJob,
  createSucceededJob,
  reportApplied,
  revertJob,
  sweepFallbackJobs,
} from "./jobs.mjs";
import {
  createClient,
  destroyClient,
  directTransactor,
  startHocuspocus,
  waitFor,
} from "./realtime.mjs";

const { Pool } = pg;

let database;
let pool;
let hocuspocus;

before(async () => {
  database = await createTestDatabase();
  const result = await applyMigrations({ connectionString: database.url });
  assert.ok(result.applied.includes("001_initial.sql"));
  pool = new Pool({ connectionString: database.url });
  hocuspocus = await startHocuspocus();
});

after(async () => {
  await hocuspocus?.server.destroy();
  await pool?.end();
  await database?.drop();
});

async function createBoard() {
  const client = await pool.connect();
  try {
    const seeded = await seedBoard(client);
    const owner = seeded.user;
    const requester = seeded.otherUser;
    const otherEditor = randomUUID();
    const viewer = randomUUID();
    await client.query(
      "INSERT INTO users (id, display_name) VALUES ($1, 'Other Editor'), ($2, 'Viewer')",
      [otherEditor, viewer],
    );
    await client.query(
      `INSERT INTO board_members (board_id, user_id, role, added_by)
       VALUES ($1, $2, 'owner', $2),
              ($1, $3, 'editor', $2),
              ($1, $4, 'editor', $2),
              ($1, $5, 'viewer', $2)`,
      [seeded.board, owner, requester, otherEditor, viewer],
    );
    return { ...seeded, owner, requester, otherEditor, viewer };
  } finally {
    client.release();
  }
}

async function connectBoardClients(name) {
  const ownerClient = createClient(hocuspocus.url, { name, token: "editor" });
  const requesterClient = createClient(hocuspocus.url, { name, token: "editor" });
  await waitFor(
    () => ownerClient.events.synced > 0 && requesterClient.events.synced > 0,
    { label: "board clients synced" },
  );
  const transact = directTransactor(hocuspocus.server, name, { kind: "seed" });
  await transact((doc) => seedBaseline(doc));
  const serverDoc = () => hocuspocus.server.hocuspocus.documents.get(name);
  await waitFor(
    () =>
      serverDoc()?.getMap("objects").size === baselineObjects().length &&
      ownerClient.document.getMap("objects").size === baselineObjects().length &&
      requesterClient.document.getMap("objects").size === baselineObjects().length,
    { label: "baseline replicated" },
  );
  return {
    ownerClient,
    requesterClient,
    serverDoc,
    close() {
      destroyClient(ownerClient);
      destroyClient(requesterClient);
    },
  };
}

async function waitConverged(clients, serverDoc) {
  await waitFor(
    () =>
      clients.every((client) =>
        isDeepStrictEqual(readBoardState(client.document), readBoardState(clients[0].document)),
      ) && isDeepStrictEqual(readBoardState(serverDoc()), readBoardState(clients[0].document)),
    { label: "board clients and server converged" },
  );
}

test("claim is a single-winner CAS, requester/role checked, and applied report is fenced", async () => {
  const board = await createBoard();
  const jobId = randomUUID();
  const proposal = clusterProposalFor(jobId, CREATED_AT);
  await createSucceededJob(pool, {
    jobId,
    boardId: board.board,
    requestedBy: board.requester,
    kind: "cluster",
    proposal,
  });

  const [first, second] = await Promise.all([
    claimJob(pool, { jobId, userId: board.requester }),
    claimJob(pool, { jobId, userId: board.requester }),
  ]);
  const winners = [first, second].filter((result) => result.ok);
  const losers = [first, second].filter((result) => !result.ok);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].status, 409);

  const claim = aiClaimResponseSchema.parse(winners[0].claim);
  assert.deepEqual(claim.proposal, aiProposalSchema.parse(proposal));
  const remainingMs = new Date(claim.lease_expires_at).getTime() - Date.now();
  assert.ok(remainingMs > 5_000 && remainingMs <= 11_000, `lease remaining ${remainingMs}`);

  const claimedRow = await pool.query(
    "SELECT apply_state, claim_token FROM ai_jobs WHERE id = $1",
    [jobId],
  );
  assert.equal(claimedRow.rows[0].apply_state, "claimed");
  assert.equal(claimedRow.rows[0].claim_token, claim.claim_token);

  for (const actor of [board.otherEditor, board.viewer, board.owner]) {
    const denied = await claimJob(pool, { jobId, userId: actor });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
  }

  const badToken = await reportApplied(pool, { jobId, claimToken: randomUUID() });
  assert.equal(badToken.ok, false);
  assert.equal(badToken.status, 409);
  const stillClaimed = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
  assert.equal(stillClaimed.rows[0].apply_state, "claimed");

  const applied = await reportApplied(pool, { jobId, claimToken: claim.claim_token });
  assert.deepEqual(applied, { ok: true, already_applied: false });
  const appliedRow = await pool.query(
    "SELECT apply_state, applied_via, applied_at FROM ai_jobs WHERE id = $1",
    [jobId],
  );
  assert.equal(appliedRow.rows[0].apply_state, "applied");
  assert.equal(appliedRow.rows[0].applied_via, "client");
  assert.ok(appliedRow.rows[0].applied_at);
  assert.equal(
    (await reportApplied(pool, { jobId, claimToken: claim.claim_token })).already_applied,
    true,
  );
  assert.equal((await claimJob(pool, { jobId, userId: board.requester })).status, 409);

  const expiredJob = randomUUID();
  await createSucceededJob(pool, {
    jobId: expiredJob,
    boardId: board.board,
    requestedBy: board.requester,
    kind: "cluster",
    proposal: clusterProposalFor(expiredJob, CREATED_AT),
  });
  const expiredClaim = await claimJob(pool, { jobId: expiredJob, userId: board.requester });
  assert.equal(expiredClaim.ok, true);
  await pool.query(
    "UPDATE ai_jobs SET claim_expires_at = now() - interval '1 second' WHERE id = $1",
    [expiredJob],
  );
  const expiredReport = await reportApplied(pool, {
    jobId: expiredJob,
    claimToken: expiredClaim.claim.claim_token,
  });
  assert.equal(expiredReport.ok, false);
  assert.equal(expiredReport.status, 409);
  const reclaimed = await claimJob(pool, { jobId: expiredJob, userId: board.requester });
  assert.equal(reclaimed.ok, true);
  assert.notEqual(reclaimed.claim.claim_token, expiredClaim.claim.claim_token);
  assert.equal(
    (await reportApplied(pool, { jobId: expiredJob, claimToken: expiredClaim.claim.claim_token })).status,
    409,
  );
  await pool.query("UPDATE ai_jobs SET apply_state = 'skipped', updated_at = now() WHERE id = $1", [
    expiredJob,
  ]);

  await pool.query(
    "UPDATE board_members SET role = 'viewer' WHERE board_id = $1 AND user_id = $2",
    [board.board, board.requester],
  );
  const demotedJob = randomUUID();
  await createSucceededJob(pool, {
    jobId: demotedJob,
    boardId: board.board,
    requestedBy: board.requester,
    kind: "cluster",
    proposal: clusterProposalFor(demotedJob, CREATED_AT),
  });
  const demotedClaim = await claimJob(pool, { jobId: demotedJob, userId: board.requester });
  assert.equal(demotedClaim.ok, false);
  assert.equal(demotedClaim.status, 403);
});

test("pending timeout fallback applies server-side, clients converge, and revert compensates once", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const connected = await connectBoardClients(name);
  try {
    const requesterUndo = createUndoManager(connected.requesterClient.document, "local-user:requester");
    const jobId = randomUUID();
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "cluster",
      proposal: clusterProposalFor(jobId, CREATED_AT),
      completedAt: new Date(Date.now() - 9_000),
    });

    const swept = await sweepFallbackJobs(pool);
    const sweptJob = swept.find((row) => row.id === jobId);
    assert.ok(sweptJob);
    assert.equal(sweptJob.apply_state, "server_applying");
    const serverApplying = await pool.query(
      "SELECT apply_state, claim_token FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(serverApplying.rows[0].apply_state, "server_applying");
    assert.equal(serverApplying.rows[0].claim_token, null);

    const transact = directTransactor(hocuspocus.server, name, { kind: "ai-fallback", jobId });
    const result = await applyFallback(pool, jobId, { transactLiveDoc: transact });
    assert.equal(result.status, "applied");
    assert.equal(result.applied_via, "server");
    assert.equal(result.appliedNow, true);
    assert.equal(result.applied, 3);
    assert.equal(result.skipped, 0);

    const appliedRow = await pool.query(
      "SELECT apply_state, applied_via, applied_at, result FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(appliedRow.rows[0].apply_state, "applied");
    assert.equal(appliedRow.rows[0].applied_via, "server");
    assert.ok(appliedRow.rows[0].applied_at);
    assert.deepEqual(appliedRow.rows[0].result, { applied: 3, skipped: 0 });

    const clients = [connected.ownerClient, connected.requesterClient];
    await waitConverged(clients, connected.serverDoc);
    const frameId = uuidV5(jobId, "frame:0");
    assert.equal(readObject(connected.ownerClient.document, frameId).text, "Theme A");
    assert.deepEqual(
      aiMarkerSchema.parse(connected.ownerClient.document.getMap("boardMeta").get(aiMarkerKey(jobId))),
      { via: "server" },
    );

    assert.equal(requesterUndo.canUndo(), false);
    const beforeUndo = readBoardState(connected.ownerClient.document);
    assert.equal(requesterUndo.undo(), null);
    assert.deepEqual(readBoardState(connected.ownerClient.document), beforeUndo);

    connected.ownerClient.document.transact(() => {
      const objects = connected.ownerClient.document.getMap("objects");
      objects.get(NOTE_A_ID).set("text", "owner edit");
      objects.get(NOTE_B_ID).set("x", 777);
    }, "local-user:owner");
    await waitConverged(clients, connected.serverDoc);

    const deniedEditor = await revertJob(pool, {
      jobId,
      actorUserId: board.otherEditor,
      transactLiveDoc: transact,
      now: NOW,
    });
    assert.equal(deniedEditor.ok, false);
    assert.equal(deniedEditor.status, 403);
    const deniedViewer = await revertJob(pool, {
      jobId,
      actorUserId: board.viewer,
      transactLiveDoc: transact,
      now: NOW,
    });
    assert.equal(deniedViewer.ok, false);
    assert.equal(deniedViewer.status, 403);

    const reverted = await revertJob(pool, {
      jobId,
      actorUserId: board.requester,
      transactLiveDoc: transact,
      now: NOW,
    });
    assert.equal(reverted.ok, true);
    assert.equal(reverted.apply_state, "reverted");
    assert.equal(reverted.noop, false);
    assert.deepEqual(reverted.tombstonedIds, [frameId]);
    assert.deepEqual(reverted.restoredPatchIds, [NOTE_A_ID]);

    await waitConverged(clients, connected.serverDoc);
    for (const client of clients) {
      const frame = readObject(client.document, frameId);
      assert.equal(frame.deleted, true);
      assert.equal(frame.deletedAt, NOW);
      const noteA = readObject(client.document, NOTE_A_ID);
      assert.equal(noteA.x, 10);
      assert.equal(noteA.y, 20);
      assert.equal(noteA.parentId, undefined);
      assert.equal(noteA.text, "owner edit");
      const noteB = readObject(client.document, NOTE_B_ID);
      assert.equal(noteB.x, 777);
      assert.equal(noteB.y, 420);
      assert.equal(noteB.parentId, frameId);
      assert.deepEqual(client.document.getMap("boardMeta").get(aiMarkerKey(jobId)), { via: "server" });
    }

    const revertedRow = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
    assert.equal(revertedRow.rows[0].apply_state, "reverted");
    const audit = await pool.query(
      "SELECT action, actor_id FROM audit_log WHERE board_id = $1 AND action = 'ai_revert'",
      [board.board],
    );
    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0].actor_id, board.requester);

    const beforeRepeat = readBoardState(connected.ownerClient.document);
    const repeated = await revertJob(pool, {
      jobId,
      actorUserId: board.requester,
      transactLiveDoc: transact,
      now: NOW + 999,
    });
    assert.equal(repeated.ok, true);
    assert.equal(repeated.apply_state, "reverted");
    assert.equal(repeated.noop, true);
    assert.deepEqual(readBoardState(connected.ownerClient.document), beforeRepeat);
    const tombstoneAfterRepeat = await pool.query(
      "SELECT apply_state FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(tombstoneAfterRepeat.rows[0].apply_state, "reverted");
  } finally {
    connected.close();
  }
});

test("client apply then undo with a lost applied report is not re-applied by fallback", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const connected = await connectBoardClients(name);
  try {
    const localOrigin = "local-user:requester";
    const undo = createUndoManager(connected.requesterClient.document, localOrigin);
    const jobId = randomUUID();
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "cluster",
      proposal: clusterProposalFor(jobId, CREATED_AT),
    });
    const claimed = await claimJob(pool, { jobId, userId: board.requester });
    assert.equal(claimed.ok, true);
    assert.equal(connected.requesterClient.provider.isSynced, true);

    const frameId = uuidV5(jobId, "frame:0");
    const applied = applyProposal(connected.requesterClient.document, jobId, claimed.claim.proposal, {
      via: "client",
      origin: localOrigin,
    });
    assert.equal(applied.applied, 3);
    const clients = [connected.ownerClient, connected.requesterClient];
    await waitConverged(clients, connected.serverDoc);
    assert.equal(readObject(connected.ownerClient.document, frameId).text, "Theme A");

    undo.undo();
    assert.equal(undo.canUndo(), false);
    await waitConverged(clients, connected.serverDoc);
    for (const client of clients) {
      assert.equal(client.document.getMap("objects").has(frameId), false);
      assert.equal(readObject(client.document, NOTE_A_ID).x, 10);
      assert.equal(readObject(client.document, NOTE_B_ID).x, 300);
      assert.deepEqual(client.document.getMap("boardMeta").get(aiMarkerKey(jobId)), { via: "client" });
    }
    const stillClaimed = await pool.query("SELECT apply_state, applied_via FROM ai_jobs WHERE id = $1", [
      jobId,
    ]);
    assert.equal(stillClaimed.rows[0].apply_state, "claimed");
    assert.equal(stillClaimed.rows[0].applied_via, null);

    await pool.query(
      "UPDATE ai_jobs SET claim_expires_at = now() - interval '1 second' WHERE id = $1",
      [jobId],
    );
    const swept = await sweepFallbackJobs(pool);
    const sweptJob = swept.find((row) => row.id === jobId);
    assert.ok(sweptJob);
    assert.equal(sweptJob.apply_state, "server_applying");

    const transact = directTransactor(hocuspocus.server, name, { kind: "ai-fallback", jobId });
    const fallback = await applyFallback(pool, jobId, { transactLiveDoc: transact });
    assert.equal(fallback.status, "applied");
    assert.equal(fallback.applied_via, "client");
    assert.equal(fallback.appliedNow, false);
    assert.equal(fallback.markerPresent, true);

    const fallbackRow = await pool.query(
      "SELECT apply_state, applied_via, applied_at FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(fallbackRow.rows[0].apply_state, "applied");
    assert.equal(fallbackRow.rows[0].applied_via, "client");
    assert.ok(fallbackRow.rows[0].applied_at);

    await waitConverged(clients, connected.serverDoc);
    for (const client of clients) {
      assert.equal(client.document.getMap("objects").has(frameId), false);
      assert.equal(readObject(client.document, NOTE_A_ID).x, 10);
      assert.equal(readObject(client.document, NOTE_B_ID).x, 300);
      assert.deepEqual(client.document.getMap("boardMeta").get(aiMarkerKey(jobId)), { via: "client" });
    }
    const lateReport = await reportApplied(pool, {
      jobId,
      claimToken: claimed.claim.claim_token,
    });
    assert.equal(lateReport.ok, true);
    assert.equal(lateReport.already_applied, true);
  } finally {
    connected.close();
  }
});

test("a reported client apply is not picked by the sweeper and fallback does not reapply", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const connected = await connectBoardClients(name);
  try {
    const jobId = randomUUID();
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "cluster",
      proposal: clusterProposalFor(jobId, CREATED_AT),
      completedAt: new Date(Date.now() - 9_000),
    });
    const claimed = await claimJob(pool, { jobId, userId: board.requester });
    assert.equal(claimed.ok, true);
    const applied = applyProposal(connected.requesterClient.document, jobId, claimed.claim.proposal, {
      via: "client",
      origin: "local-user:requester",
    });
    assert.equal(applied.applied, 3);
    const reported = await reportApplied(pool, { jobId, claimToken: claimed.claim.claim_token });
    assert.deepEqual(reported, { ok: true, already_applied: false });

    const clients = [connected.ownerClient, connected.requesterClient];
    await waitConverged(clients, connected.serverDoc);
    const before = readBoardState(connected.ownerClient.document);

    const swept = await sweepFallbackJobs(pool);
    assert.equal(swept.some((row) => row.id === jobId), false);
    const fallback = await applyFallback(pool, jobId, {
      transactLiveDoc: async () => {
        throw new Error("live document must not be touched");
      },
    });
    assert.equal(fallback.status, "applied");
    assert.equal(fallback.appliedNow, false);
    assert.deepEqual(readBoardState(connected.ownerClient.document), before);
    const row = await pool.query(
      "SELECT apply_state, applied_via FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(row.rows[0].apply_state, "applied");
    assert.equal(row.rows[0].applied_via, "client");
  } finally {
    connected.close();
  }
});

test("stale server_applying recovers idempotently from the marker, and revert failure leaves applied state", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const ownerClient = createClient(hocuspocus.url, { name, token: "editor" });
  try {
    await waitFor(() => ownerClient.events.synced > 0, { label: "owner client synced" });
    const seed = directTransactor(hocuspocus.server, name, { kind: "seed" });
    await seed((doc) => seedBaseline(doc));
    const serverDoc = () => hocuspocus.server.hocuspocus.documents.get(name);
    await waitFor(() => ownerClient.document.getMap("objects").size === baselineObjects().length, {
      label: "baseline replicated",
    });

    const jobId = randomUUID();
    const proposal = clusterProposalFor(jobId, CREATED_AT);
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "cluster",
      proposal,
      completedAt: new Date(Date.now() - 9_000),
    });
    const swept = await sweepFallbackJobs(pool);
    assert.ok(swept.some((row) => row.id === jobId));

    const transact = directTransactor(hocuspocus.server, name, { kind: "ai-fallback", jobId });
    await transact((doc) => {
      applyProposal(doc, jobId, proposal, { via: "server", origin: { kind: "ai-gateway", jobId } });
    });
    const frameId = uuidV5(jobId, "frame:0");
    await waitFor(() => ownerClient.document.getMap("objects").has(frameId), {
      label: "simulated mid-apply mutation broadcast",
    });

    await pool.query("UPDATE ai_jobs SET updated_at = now() - interval '31 seconds' WHERE id = $1", [
      jobId,
    ]);
    const reswept = await sweepFallbackJobs(pool);
    const resweptJob = reswept.find((row) => row.id === jobId);
    assert.ok(resweptJob);
    assert.equal(resweptJob.apply_state, "server_applying");

    const stateBeforeFallback = readBoardState(ownerClient.document);
    const recovered = await applyFallback(pool, jobId, { transactLiveDoc: transact });
    assert.equal(recovered.status, "applied");
    assert.equal(recovered.applied_via, "server");
    assert.equal(recovered.appliedNow, false);
    assert.equal(recovered.markerPresent, true);
    assert.deepEqual(readBoardState(ownerClient.document), stateBeforeFallback);
    assert.deepEqual(readBoardState(serverDoc()), stateBeforeFallback);
    assert.equal(serverDoc().getMap("objects").has(frameId), true);
    assert.deepEqual(
      aiMarkerSchema.parse(ownerClient.document.getMap("boardMeta").get(aiMarkerKey(jobId))),
      { via: "server" },
    );

    const dbRow = await pool.query(
      "SELECT apply_state, applied_via, applied_at FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(dbRow.rows[0].apply_state, "applied");
    assert.equal(dbRow.rows[0].applied_via, "server");
    assert.ok(dbRow.rows[0].applied_at);

    await assert.rejects(
      revertJob(pool, {
        jobId,
        actorUserId: board.requester,
        transactLiveDoc: async () => {
          throw new Error("gateway failed");
        },
        now: NOW,
      }),
      /gateway failed/,
    );
    const afterFailure = await pool.query("SELECT apply_state FROM ai_jobs WHERE id = $1", [jobId]);
    assert.equal(afterFailure.rows[0].apply_state, "applied");
    assert.deepEqual(readBoardState(ownerClient.document), stateBeforeFallback);
    const audit = await pool.query(
      "SELECT action FROM audit_log WHERE board_id = $1 AND action = 'ai_revert'",
      [board.board],
    );
    assert.equal(audit.rowCount, 0);
  } finally {
    destroyClient(ownerClient);
  }
});

test("fallback with nothing valid to apply is skipped without mutating the doc or writing a marker", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const ownerClient = createClient(hocuspocus.url, { name, token: "editor" });
  try {
    await waitFor(() => ownerClient.events.synced > 0, { label: "owner client synced" });
    const seed = directTransactor(hocuspocus.server, name, { kind: "seed" });
    await seed((doc) => seedBaseline(doc));
    await waitFor(() => ownerClient.document.getMap("objects").size === baselineObjects().length, {
      label: "baseline replicated",
    });
    const stale = directTransactor(hocuspocus.server, name, { kind: "stale-edit" });
    await stale((doc) => {
      doc.getMap("objects").get(NOTE_A_ID).set("x", 777);
      doc.getMap("objects").get(NOTE_B_ID).set("y", 888);
    });
    await waitFor(
      () =>
        readObject(ownerClient.document, NOTE_A_ID)?.x === 777 &&
        readObject(ownerClient.document, NOTE_B_ID)?.y === 888,
      { label: "stale edits broadcast" },
    );

    const jobId = randomUUID();
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "cluster",
      proposal: clusterProposalFor(jobId, CREATED_AT),
      completedAt: new Date(Date.now() - 9_000),
    });
    const swept = await sweepFallbackJobs(pool);
    assert.ok(swept.some((row) => row.id === jobId));

    const before = readBoardState(ownerClient.document);
    const transact = directTransactor(hocuspocus.server, name, { kind: "ai-fallback", jobId });
    const result = await applyFallback(pool, jobId, { transactLiveDoc: transact });
    assert.equal(result.status, "skipped");
    assert.equal(result.appliedNow, false);
    assert.equal(result.markerPresent, false);
    assert.equal(result.applied, 0);
    assert.equal(result.skipped, 3);
    assert.deepEqual(readBoardState(ownerClient.document), before);
    assert.equal(ownerClient.document.getMap("boardMeta").has(aiMarkerKey(jobId)), false);

    const row = await pool.query(
      "SELECT apply_state, applied_via, result FROM ai_jobs WHERE id = $1",
      [jobId],
    );
    assert.equal(row.rows[0].apply_state, "skipped");
    assert.equal(row.rows[0].applied_via, null);
    assert.deepEqual(row.rows[0].result, { applied: 0, skipped: 3 });
  } finally {
    destroyClient(ownerClient);
  }
});

test("demoted requester's fallback job is skipped without touching the live document", async () => {
  const board = await createBoard();
  const name = `board:${board.board}`;
  const ownerClient = createClient(hocuspocus.url, { name, token: "editor" });
  try {
    await waitFor(() => ownerClient.events.synced > 0, { label: "owner client synced" });
    const seed = directTransactor(hocuspocus.server, name, { kind: "seed" });
    await seed((doc) => seedBaseline(doc));
    await waitFor(() => ownerClient.document.getMap("objects").size === baselineObjects().length, {
      label: "baseline replicated",
    });

    const jobId = randomUUID();
    await createSucceededJob(pool, {
      jobId,
      boardId: board.board,
      requestedBy: board.requester,
      kind: "summary",
      proposal: multiCreateProposalFor(jobId, CREATED_AT),
      completedAt: new Date(Date.now() - 9_000),
    });
    const swept = await sweepFallbackJobs(pool);
    assert.ok(swept.some((row) => row.id === jobId));
    await pool.query(
      "UPDATE board_members SET role = 'viewer' WHERE board_id = $1 AND user_id = $2",
      [board.board, board.requester],
    );

    const before = readBoardState(ownerClient.document);
    const skipped = await applyFallback(pool, jobId, {
      transactLiveDoc: async () => {
        throw new Error("live document must not be touched");
      },
    });
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.appliedNow, false);
    assert.deepEqual(readBoardState(ownerClient.document), before);
    assert.equal(ownerClient.document.getMap("boardMeta").has(aiMarkerKey(jobId)), false);

    const row = await pool.query("SELECT apply_state, applied_via FROM ai_jobs WHERE id = $1", [jobId]);
    assert.equal(row.rows[0].apply_state, "skipped");
    assert.equal(row.rows[0].applied_via, null);
  } finally {
    destroyClient(ownerClient);
  }
});
