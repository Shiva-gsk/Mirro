import { deepStrictEqual, notStrictEqual, ok, rejects, strictEqual } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import pg from "pg";
import { applyMigrations } from "../../../infra/migrations/apply.mjs";
import { createTestDatabase } from "../../migrations/helpers.mjs";
import {
  buildOfflineApp,
  closeServer,
  launchBrowser,
  openSpikePage,
  pageState,
  reloadPageWithCachedShell,
  sleep,
  startStaticServer,
  waitFor,
  waitPageState,
} from "./browser.mjs";
import { NOTE_A_ID, NOTE_B_ID, baselineObjects, seedBaseline, stickyObject } from "./fixtures.mjs";
import {
  getServerDocument,
  readDocState,
  readPersistedState,
  seedAccess,
  seedServerDocument,
  setBoardRole,
  startRealtime,
} from "./server.mjs";

const { Pool } = pg;

let database;
let pool;
let realtime;
let browser;
let staticServer;

before(async () => {
  await buildOfflineApp();
  database = await createTestDatabase();
  const result = await applyMigrations({ connectionString: database.url });
  ok(result.applied.includes("001_initial.sql"));
  pool = new Pool({ connectionString: database.url });
  realtime = await startRealtime(pool);
  staticServer = await startStaticServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  if (staticServer) await closeServer(staticServer.server);
  await realtime?.destroy();
  await pool?.end();
  await database?.drop();
});

async function seedBoard(access) {
  await seedServerDocument(realtime, access.documentName, (doc) => seedBaseline(doc));
  await realtime.flush();
}

async function openEditor(context, access, token, role = "editor") {
  const opened = await openSpikePage(context, staticServer.baseUrl, {
    wsUrl: realtime.url,
    boardId: access.boardId,
    token,
    role,
  });
  return opened;
}

async function waitSaved(page, label = "Saved") {
  return waitPageState(
    page,
    (state) => state.status === "Saved" && state.connected && state.synced,
    { label, timeout: 20_000 },
  );
}

async function serverState(access) {
  return waitFor(
    () => {
      const document = getServerDocument(realtime, access.documentName);
      return document ? readDocState(document) : false;
    },
    { label: "server document", timeout: 10_000 },
  );
}

async function waitConverged(pageA, pageB, access, predicate, label) {
  const stateA = await waitPageState(
    pageA,
    (state) => predicate(state) && state.status === "Saved" && state.journalCount === 0,
    { label: `${label} (A)`, timeout: 20_000 },
  );
  const stateB = await waitPageState(
    pageB,
    (state) => predicate(state) && state.status === "Saved" && state.journalCount === 0,
    { label: `${label} (B)`, timeout: 20_000 },
  );
  deepStrictEqual(stateB.objects, stateA.objects);
  const persisted = await readPersistedState(pool, access.boardId);
  deepStrictEqual(persisted, { objects: stateA.objects });
  const server = await serverState(access);
  deepStrictEqual(server, { objects: stateA.objects });
  return { stateA, stateB, persisted, server };
}

test("offline edits survive an offline reload, report Saved/Saving/Offline transitions, and converge with an online peer", async () => {
  const access = await seedAccess(pool);
  await seedBoard(access);
  const contextA = await browser.newContext({ acceptDownloads: true });
  const contextB = await browser.newContext({ acceptDownloads: true });
  try {
    const a = await openEditor(contextA, access, access.editor.token);
    const b = await openEditor(contextB, access, access.peer.token);
    const initialA = await waitSaved(a.page, "A initially saved");
    const initialB = await waitSaved(b.page, "B initially saved");
    deepStrictEqual(initialA.objects, {
      [NOTE_A_ID]: baselineObjects()[0],
      [NOTE_B_ID]: baselineObjects()[1],
    });
    deepStrictEqual(initialB.objects, initialA.objects);
    strictEqual(initialA.statusHistory.at(-1), "Saved");
    strictEqual(initialA.journalCount, 0);

    realtime.holdAcks();
    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "x", 42),
      { id: NOTE_A_ID },
    );
    const saving = await waitPageState(
      a.page,
      (state) =>
        state.status === "Saving" &&
        state.sentN > state.ackedN &&
        state.journalCount === 1,
      { label: "Saving while ack held", timeout: 10_000 },
    );
    strictEqual(saving.statusHistory.slice(-2).join(">"), "Saved>Saving");
    const savingJournal = await a.page.evaluate(() => window.__spike.getJournal());
    strictEqual(savingJournal.length, 1);
    strictEqual(savingJournal[0].objectId, NOTE_A_ID);
    strictEqual(savingJournal[0].op, "patch");
    deepStrictEqual(savingJournal[0].before, { x: 10 });
    deepStrictEqual(savingJournal[0].after, { x: 42 });

    realtime.releaseAcks();
    const savedAfterEdit = await waitPageState(
      a.page,
      (state) => state.status === "Saved" && state.journalCount === 0,
      { label: "Saved after ack", timeout: 20_000 },
    );
    ok(savedAfterEdit.ackedN >= savedAfterEdit.sentN);
    strictEqual(savedAfterEdit.statusHistory.slice(-3).join(">"), "Saved>Saving>Saved");
    strictEqual((await a.page.evaluate(() => window.__spike.getJournal())).length, 0);
    await waitPageState(
      b.page,
      (state) => state.objects[NOTE_A_ID]?.x === 42 && state.status === "Saved",
      { label: "peer sees online edit" },
    );

    await contextA.setOffline(true);
    const offline = await waitPageState(
      a.page,
      (state) => state.status === "Offline" && state.online === false,
      { label: "A offline" },
    );
    ok(offline.statusHistory.at(-1) === "Offline");

    await b.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "text", "Alpha from peer"),
      { id: NOTE_A_ID },
    );
    await b.page.evaluate(
      (object) => window.__spike.createObject(object),
      stickyObject({ id: "peer-note", x: 700, text: "Peer note" }),
    );
    await waitPageState(
      b.page,
      (state) =>
        state.status === "Saved" &&
        state.journalCount === 0 &&
        state.objects["peer-note"] &&
        state.objects[NOTE_A_ID]?.text === "Alpha from peer",
      { label: "B saved online edits" },
    );

    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "z", 9),
      { id: NOTE_A_ID },
    );
    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "text", "Beta offline"),
      { id: NOTE_B_ID },
    );
    await a.page.evaluate(
      (object) => window.__spike.createObject(object),
      stickyObject({ id: "offline-note", x: 900, text: "Offline note" }),
    );
    const offlineEdited = await waitPageState(
      a.page,
      (state) =>
        state.status === "Offline" &&
        state.journalCount === 3 &&
        state.objects["offline-note"] &&
        state.objects[NOTE_B_ID]?.text === "Beta offline",
      { label: "A offline edits" },
    );
    strictEqual(offlineEdited.objects[NOTE_A_ID]?.z, 9);
    strictEqual(offlineEdited.objects[NOTE_A_ID]?.text, "Alpha");

    const storedBeforeReload = await a.page.evaluate(() =>
      window.__spike.getStoredBoardState(),
    );
    strictEqual(storedBeforeReload.objects["offline-note"].text, "Offline note");
    strictEqual(storedBeforeReload.objects[NOTE_A_ID].z, 9);
    strictEqual(storedBeforeReload.objects[NOTE_B_ID].text, "Beta offline");

    await reloadPageWithCachedShell(contextA, a.page, staticServer.baseUrl);
    const afterReload = await waitPageState(
      a.page,
      (state) =>
        state.status === "Offline" &&
        state.online === false &&
        state.journalCount === 3 &&
        state.objects["offline-note"] &&
        state.objects[NOTE_B_ID]?.text === "Beta offline",
      { label: "A restored offline after reload", timeout: 20_000 },
    );
    strictEqual(afterReload.objects[NOTE_A_ID].z, 9);
    strictEqual(afterReload.objects[NOTE_A_ID].text, "Alpha");
    strictEqual(afterReload.objects["peer-note"], undefined);
    strictEqual(afterReload.scope, null);
    strictEqual(afterReload.statusHistory.at(-1), "Offline");
    const journalAfterReload = await a.page.evaluate(() => window.__spike.getJournal());
    deepStrictEqual(
      journalAfterReload.map((entry) => entry.op),
      ["patch", "patch", "create"],
    );

    await contextA.setOffline(false);
    const converged = await waitConverged(
      a.page,
      b.page,
      access,
      (state) =>
        state.objects[NOTE_A_ID]?.text === "Alpha from peer" &&
        state.objects[NOTE_A_ID]?.x === 42 &&
        state.objects[NOTE_A_ID]?.z === 9 &&
        state.objects[NOTE_B_ID]?.text === "Beta offline" &&
        state.objects["peer-note"] &&
        state.objects["offline-note"],
      "converged after reconnect",
    );
    deepStrictEqual(
      Object.keys(converged.stateA.objects).sort(),
      [NOTE_A_ID, "offline-note", "peer-note", NOTE_B_ID].sort(),
    );
    const reconnectHistory = converged.stateA.statusHistory;
    const offlineIndex = reconnectHistory.lastIndexOf("Offline");
    const postOffline = reconnectHistory.slice(offlineIndex);
    ok(
      postOffline.join(">").includes("Offline>Saving>Saved"),
      `expected Offline -> Saving -> Saved, got ${postOffline.join(" -> ")}`,
    );
    deepStrictEqual(a.pageErrors, []);
    deepStrictEqual(b.pageErrors, []);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("demoted editor offline edits are dropped, recovered before reset, and the fresh read-only doc converges", async () => {
  const access = await seedAccess(pool);
  await seedBoard(access);
  const contextA = await browser.newContext({ acceptDownloads: true });
  const contextB = await browser.newContext({ acceptDownloads: true });
  try {
    const a = await openEditor(contextA, access, access.editor.token);
    const b = await openEditor(contextB, access, access.peer.token);
    await waitSaved(a.page, "A initially saved");
    await waitSaved(b.page, "B initially saved");

    await contextA.setOffline(true);
    await waitPageState(
      a.page,
      (state) => state.status === "Offline" && state.online === false,
      { label: "A offline" },
    );
    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "x", 111),
      { id: NOTE_A_ID },
    );
    await a.page.evaluate(
      (object) => window.__spike.createObject(object),
      stickyObject({ id: "offline-demoted", x: 555, text: "Do not replay" }),
    );
    await waitPageState(
      a.page,
      (state) =>
        state.journalCount === 2 &&
        state.objects["offline-demoted"] &&
        state.objects[NOTE_A_ID]?.x === 111,
      { label: "A offline edits before reload" },
    );
    const stored = await a.page.evaluate(() => window.__spike.getStoredBoardState());
    strictEqual(stored.objects["offline-demoted"].text, "Do not replay");
    strictEqual(stored.objects[NOTE_A_ID].x, 111);

    await reloadPageWithCachedShell(contextA, a.page, staticServer.baseUrl);
    const restored = await waitPageState(
      a.page,
      (state) =>
        state.status === "Offline" &&
        state.journalCount === 2 &&
        state.objects["offline-demoted"] &&
        state.objects[NOTE_A_ID]?.x === 111,
      { label: "A restored offline after reload", timeout: 20_000 },
    );
    const restoredClientId = restored.clientId;

    await b.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "text", "Peer wins"),
      { id: NOTE_A_ID },
    );
    await b.page.evaluate(
      (object) => window.__spike.createObject(object),
      stickyObject({ id: "peer-note", x: 700, text: "Peer note" }),
    );
    await waitPageState(
      b.page,
      (state) =>
        state.status === "Saved" &&
        state.journalCount === 0 &&
        state.objects["peer-note"] &&
        state.objects[NOTE_A_ID]?.text === "Peer wins",
      { label: "B online edits saved" },
    );

    strictEqual(await setBoardRole(pool, access.boardId, access.editor.userId, "viewer"), "viewer");
    const acceptedBeforeDemotion = realtime.stats.accepted.filter(
      (entry) => entry.documentName === access.documentName,
    ).length;

    await contextA.setOffline(false);
    const resetState = await waitPageState(
      a.page,
      (state) =>
        state.resetCount === 1 &&
        state.scope === "readonly" &&
        state.status === "Saved" &&
        state.banner?.visible === true &&
        state.journalCount === 0,
      { label: "demotion reset complete", timeout: 25_000 },
    );
    notStrictEqual(resetState.clientId, restoredClientId);
    strictEqual(resetState.banner.unsavedCount, 2);
    deepStrictEqual(
      [...resetState.banner.objectIds].sort(),
      [NOTE_A_ID, "offline-demoted"].sort(),
    );
    strictEqual(resetState.objects["offline-demoted"], undefined);
    strictEqual(resetState.objects[NOTE_A_ID].x, 10);
    strictEqual(resetState.objects[NOTE_A_ID].text, "Peer wins");
    strictEqual(resetState.objects["peer-note"].text, "Peer note");

    const bState = await waitPageState(
      b.page,
      (state) =>
        state.status === "Saved" &&
        state.journalCount === 0 &&
        state.objects["peer-note"] &&
        state.objects[NOTE_A_ID]?.text === "Peer wins",
      { label: "B final state" },
    );
    strictEqual(bState.objects["offline-demoted"], undefined);
    strictEqual(bState.objects[NOTE_A_ID].x, 10);
    deepStrictEqual(bState.objects, resetState.objects);

    const persisted = await readPersistedState(pool, access.boardId);
    deepStrictEqual(persisted, { objects: resetState.objects });
    const server = await serverState(access);
    deepStrictEqual(server, { objects: resetState.objects });
    strictEqual(persisted.objects[NOTE_A_ID].x, 10);
    strictEqual(persisted.objects["offline-demoted"], undefined);

    const acceptedAfterReset = realtime.stats.accepted.filter(
      (entry) => entry.documentName === access.documentName,
    ).length;
    strictEqual(acceptedAfterReset, acceptedBeforeDemotion);
    ok(
      realtime.stats.authenticated.some(
        (entry) =>
          entry.documentName === access.documentName &&
          entry.userId === access.editor.userId &&
          entry.role === "viewer" &&
          entry.readOnly === true,
      ),
    );
    ok(
      realtime.stats.readOnlyDrops.some(
        (entry) =>
          entry.documentName === access.documentName &&
          entry.userId === access.editor.userId &&
          entry.role === "viewer",
      ),
    );

    const recoveryRecord = await a.page.evaluate(() => window.__spike.getRecovery());
    strictEqual(recoveryRecord.boardId, access.boardId);
    strictEqual(recoveryRecord.reason, "demoted-role");
    strictEqual(recoveryRecord.unsavedCount, 2);
    strictEqual(recoveryRecord.journal.length, 2);
    strictEqual(recoveryRecord.journal[0].objectId, NOTE_A_ID);
    strictEqual(recoveryRecord.journal[0].op, "patch");
    strictEqual(recoveryRecord.affectedObjects[NOTE_A_ID].x, 111);
    strictEqual(recoveryRecord.affectedObjects["offline-demoted"].text, "Do not replay");
    ok(!JSON.stringify(recoveryRecord).includes(access.editor.token));
    ok(!JSON.stringify(recoveryRecord).includes(access.peer.token));

    const persistedRecovery = await a.page.evaluate(
      ({ databaseName }) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open(databaseName);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const get = db
              .transaction("recovery", "readonly")
              .objectStore("recovery")
              .get("latest");
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
              db.close();
              resolve(get.result);
            };
          };
        }),
      { databaseName: `mirro-recovery:${access.boardId}` },
    );
    strictEqual(persistedRecovery.affectedObjects[NOTE_A_ID].x, 111);
    strictEqual(persistedRecovery.affectedObjects["offline-demoted"].text, "Do not replay");

    strictEqual(await a.page.locator("#banner").isVisible(), true);
    strictEqual((await a.page.locator("#banner-count").textContent()).trim(), "2");
    const [download] = await Promise.all([
      a.page.waitForEvent("download"),
      a.page.click("#download-recovery"),
    ]);
    strictEqual(download.suggestedFilename(), `mirro-recovery-${access.boardId}.json`);
    const downloadPath = await download.path();
    const downloaded = JSON.parse(await readFile(downloadPath, "utf8"));
    strictEqual(downloaded.affectedObjects[NOTE_A_ID].x, 111);
    strictEqual(downloaded.affectedObjects["offline-demoted"].text, "Do not replay");
    strictEqual(downloaded.journal.length, 2);
    ok(!JSON.stringify(downloaded).includes(access.editor.token));
    ok(!JSON.stringify(downloaded).includes(access.peer.token));

    const storedAfterReset = await a.page.evaluate(() => window.__spike.getStoredBoardState());
    strictEqual(storedAfterReset.objects["offline-demoted"], undefined);
    strictEqual(storedAfterReset.objects[NOTE_A_ID].x, 10);
    strictEqual(storedAfterReset.objects[NOTE_A_ID].text, "Peer wins");
    deepStrictEqual(storedAfterReset, { objects: resetState.objects });

    await rejects(
      a.page.evaluate(
        ({ id }) => window.__spike.patchObject(id, "x", 999),
        { id: NOTE_A_ID },
      ),
      /read-only/,
    );
    const afterRejectedEdit = await pageState(a.page);
    strictEqual(afterRejectedEdit.objects[NOTE_A_ID].x, 10);
    strictEqual(afterRejectedEdit.journalCount, 0);
    deepStrictEqual(a.pageErrors, []);
    deepStrictEqual(b.pageErrors, []);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("a failed recovery copy write keeps the local doc and journal instead of deleting unsaved work", async () => {
  const access = await seedAccess(pool);
  await seedBoard(access);
  const contextA = await browser.newContext({ acceptDownloads: true });
  const contextB = await browser.newContext({ acceptDownloads: true });
  try {
    const a = await openEditor(contextA, access, access.editor.token);
    const b = await openEditor(contextB, access, access.peer.token);
    await waitSaved(a.page, "A initially saved");
    await waitSaved(b.page, "B initially saved");

    await contextA.setOffline(true);
    await waitPageState(
      a.page,
      (state) => state.status === "Offline" && state.online === false,
      { label: "A offline" },
    );
    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "x", 321),
      { id: NOTE_A_ID },
    );
    await a.page.evaluate(
      (object) => window.__spike.createObject(object),
      stickyObject({ id: "offline-keep", x: 444, text: "Must survive" }),
    );
    await waitPageState(
      a.page,
      (state) =>
        state.journalCount === 2 &&
        state.objects["offline-keep"] &&
        state.objects[NOTE_A_ID]?.x === 321,
      { label: "A offline edits" },
    );

    strictEqual(await setBoardRole(pool, access.boardId, access.editor.userId, "viewer"), "viewer");
    await a.page.evaluate(() => window.__spike.failNextRecovery());
    await contextA.setOffline(false);

    const failedState = await waitPageState(
      a.page,
      (state) =>
        state.scope === "readonly" &&
        state.status === "Offline" &&
        state.recoveryError === "simulated recovery storage failure",
      { label: "recovery failure surfaced", timeout: 20_000 },
    );
    strictEqual(failedState.resetCount, 0);
    strictEqual(failedState.statusHistory.at(-1), "Offline");
    strictEqual(failedState.journalCount, 2);
    strictEqual(failedState.banner, null);
    strictEqual(failedState.objects["offline-keep"].text, "Must survive");
    strictEqual(failedState.objects[NOTE_A_ID].x, 321);
    strictEqual(await a.page.evaluate(() => window.__spike.getRecovery()), null);
    const journal = await a.page.evaluate(() => window.__spike.getJournal());
    strictEqual(journal.length, 2);
    const stored = await a.page.evaluate(() => window.__spike.getStoredBoardState());
    strictEqual(stored.objects["offline-keep"].text, "Must survive");
    strictEqual(stored.objects[NOTE_A_ID].x, 321);

    const persisted = await readPersistedState(pool, access.boardId);
    strictEqual(persisted.objects["offline-keep"], undefined);
    strictEqual(persisted.objects[NOTE_A_ID].x, 10);
    const bState = await waitPageState(
      b.page,
      (state) => state.status === "Saved" && state.objects[NOTE_A_ID]?.x === 10,
      { label: "B unaffected" },
    );
    strictEqual(bState.objects["offline-keep"], undefined);
    const server = await serverState(access);
    deepStrictEqual(server, persisted);
    deepStrictEqual(a.pageErrors, []);
    deepStrictEqual(b.pageErrors, []);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("reconnect storms and duplicate update submission are idempotent", async () => {
  const access = await seedAccess(pool);
  await seedBoard(access);
  const contextA = await browser.newContext({ acceptDownloads: true });
  const contextB = await browser.newContext({ acceptDownloads: true });
  try {
    const a = await openEditor(contextA, access, access.editor.token);
    const b = await openEditor(contextB, access, access.peer.token);
    await waitSaved(a.page, "A initially saved");
    await waitSaved(b.page, "B initially saved");

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await contextA.setOffline(true);
      await waitPageState(
        a.page,
        (state) => state.status === "Offline" && state.online === false,
        { label: `A offline cycle ${cycle}` },
      );
      await a.page.evaluate(
        ({ id, x }) => window.__spike.patchObject(id, "x", x),
        { id: NOTE_A_ID, x: 200 + cycle },
      );
      await a.page.evaluate(
        ({ id, text }) => window.__spike.patchObject(id, "text", text),
        { id: NOTE_B_ID, text: `Storm ${cycle}` },
      );
      await contextA.setOffline(false);
      if (cycle < 2) {
        await sleep(25);
        await contextA.setOffline(true);
      }
    }

    const stormSettled = await waitConverged(
      a.page,
      b.page,
      access,
      (state) =>
        state.objects[NOTE_A_ID]?.x === 202 &&
        state.objects[NOTE_B_ID]?.text === "Storm 2",
      "storm converged",
    );
    const rowsBeforeDuplicate = Number(
      (
        await pool.query("SELECT count(*) FROM board_updates WHERE board_id = $1", [
          access.boardId,
        ])
      ).rows[0].count,
    );
    const sentBeforeDuplicate = stormSettled.stateA.sentN;
    await a.page.evaluate(() => {
      if (!window.__spike.duplicateNextUpdate()) {
        throw new Error("duplicateNextUpdate rejected");
      }
    });
    await a.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "z", 77),
      { id: NOTE_B_ID },
    );
    const afterDuplicate = await waitPageState(
      a.page,
      (state) =>
        state.status === "Saved" &&
        state.journalCount === 0 &&
        state.objects[NOTE_B_ID]?.z === 77,
      { label: "duplicate patch saved", timeout: 20_000 },
    );
    strictEqual(afterDuplicate.sentN, sentBeforeDuplicate + 2);
    ok(afterDuplicate.ackedN >= afterDuplicate.sentN);
    const rowsAfterDuplicate = Number(
      (
        await pool.query("SELECT count(*) FROM board_updates WHERE board_id = $1", [
          access.boardId,
        ])
      ).rows[0].count,
    );
    strictEqual(rowsAfterDuplicate, rowsBeforeDuplicate + 1);
    const duplicates = await pool.query(
      `SELECT update_id, count(*) AS occurrences
       FROM board_updates
       WHERE board_id = $1
       GROUP BY update_id
       HAVING count(*) > 1`,
      [access.boardId],
    );
    strictEqual(duplicates.rowCount, 0);

    const converged = await waitConverged(
      a.page,
      b.page,
      access,
      (state) =>
        state.objects[NOTE_A_ID]?.x === 202 &&
        state.objects[NOTE_B_ID]?.text === "Storm 2" &&
        state.objects[NOTE_B_ID]?.z === 77,
      "final convergence",
    );
    deepStrictEqual(
      Object.keys(converged.stateA.objects).sort(),
      [NOTE_A_ID, NOTE_B_ID].sort(),
    );
    deepStrictEqual(a.pageErrors, []);
    deepStrictEqual(b.pageErrors, []);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("a viewer is read-only, saved after sync without unacked writes, and never triggers a reset", async () => {
  const access = await seedAccess(pool);
  await seedBoard(access);
  const contextViewer = await browser.newContext({ acceptDownloads: true });
  const contextEditor = await browser.newContext({ acceptDownloads: true });
  try {
    const viewer = await openEditor(contextViewer, access, access.viewer.token, "viewer");
    const editor = await openEditor(contextEditor, access, access.editor.token, "editor");
    await waitSaved(editor.page, "editor initially saved");
    const viewerState = await waitSaved(viewer.page, "viewer initially saved");
    strictEqual(viewerState.scope, "readonly");
    strictEqual(viewerState.resetCount, 0);
    strictEqual(viewerState.banner, null);
    strictEqual(viewerState.journalCount, 0);
    strictEqual(viewerState.statusHistory.at(-1), "Saved");

    await rejects(
      viewer.page.evaluate(
        ({ id }) => window.__spike.patchObject(id, "x", 50),
        { id: NOTE_A_ID },
      ),
      /read-only/,
    );
    await rejects(
      viewer.page.evaluate(
        (object) => window.__spike.createObject(object),
        stickyObject({ id: "viewer-note", x: 60, text: "Nope" }),
      ),
      /read-only/,
    );
    await rejects(
      viewer.page.evaluate(
        (id) => window.__spike.deleteObject(id),
        NOTE_A_ID,
      ),
      /read-only/,
    );
    const refused = await pageState(viewer.page);
    strictEqual(refused.objects["viewer-note"], undefined);
    strictEqual(refused.objects[NOTE_A_ID].x, 10);
    strictEqual(refused.journalCount, 0);

    await contextViewer.setOffline(true);
    await waitPageState(
      viewer.page,
      (state) => state.status === "Offline" && state.online === false,
      { label: "viewer offline" },
    );
    await contextViewer.setOffline(false);
    const viewerBack = await waitSaved(viewer.page, "viewer back online");
    strictEqual(viewerBack.scope, "readonly");
    strictEqual(viewerBack.resetCount, 0);
    strictEqual(viewerBack.banner, null);
    strictEqual(viewerBack.journalCount, 0);

    await editor.page.evaluate(
      ({ id }) => window.__spike.patchObject(id, "text", "Live to viewer"),
      { id: NOTE_A_ID },
    );
    await waitPageState(
      editor.page,
      (state) => state.status === "Saved" && state.journalCount === 0,
      { label: "editor saved" },
    );
    const viewerLive = await waitPageState(
      viewer.page,
      (state) => state.objects[NOTE_A_ID]?.text === "Live to viewer",
      { label: "viewer receives live update" },
    );
    strictEqual(viewerLive.scope, "readonly");
    strictEqual(viewerLive.resetCount, 0);
    strictEqual(viewerLive.journalCount, 0);
    ok(
      realtime.stats.authenticated.some(
        (entry) =>
          entry.documentName === access.documentName &&
          entry.userId === access.viewer.userId &&
          entry.role === "viewer" &&
          entry.readOnly === true,
      ),
    );
    ok(
      realtime.stats.readOnlyDrops.some(
        (entry) =>
          entry.documentName === access.documentName &&
          entry.userId === access.viewer.userId &&
          entry.role === "viewer",
      ),
    );
    deepStrictEqual(viewer.pageErrors, []);
    deepStrictEqual(editor.pageErrors, []);
  } finally {
    await contextViewer.close();
    await contextEditor.close();
  }
});
