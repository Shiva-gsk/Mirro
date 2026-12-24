import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  createUndoManager,
  deleteBoardObject,
  parseOutgoingSyncHeader,
  patchBoardObject,
  readBoardObjects,
  writeBoardObject,
} from "../src/index.js";

function encodeVarUint(value: number): number[] {
  const bytes: number[] = [];
  let v = value;
  while (v > 0x7f) {
    bytes.push(0x80 | (v & 0x7f));
    v = Math.floor(v / 128);
  }
  bytes.push(v & 0x7f);
  return bytes;
}

function makeEnvelope(docName: string, messageType: number, syncType?: number): Uint8Array {
  const nameBytes = Array.from(new TextEncoder().encode(docName));
  const out = [
    ...encodeVarUint(nameBytes.length),
    ...nameBytes,
    ...encodeVarUint(messageType),
  ];
  if (syncType !== undefined) {
    out.push(...encodeVarUint(syncType));
  }
  return new Uint8Array(out);
}

describe("crdt-client helpers", () => {
  it("parses outgoing sync headers for step1, step2, update, and awareness", () => {
    expect(parseOutgoingSyncHeader(makeEnvelope("board:123", 0, 0))).toEqual({
      messageType: 0,
      syncType: 0,
    });
    expect(parseOutgoingSyncHeader(makeEnvelope("board:123", 0, 1))).toEqual({
      messageType: 0,
      syncType: 1,
    });
    expect(parseOutgoingSyncHeader(makeEnvelope("board:123", 0, 2))).toEqual({
      messageType: 0,
      syncType: 2,
    });
    expect(parseOutgoingSyncHeader(makeEnvelope("board:123", 1))).toEqual({
      messageType: 1,
      syncType: null,
    });
  });

  it("writes, patches, reads, deletes, and undoes board objects while preserving boardMeta", () => {
    const doc = new Y.Doc();
    const localOrigin = { source: "local-ui" };
    const undoManager = createUndoManager(doc, localOrigin);

    writeBoardObject(
      doc,
      {
        id: "obj_11111111",
        type: "sticky",
        x: 10,
        y: 20,
        w: 200,
        h: 160,
        z: 1,
        text: "first",
      },
      localOrigin,
    );
    expect(readBoardObjects(doc)).toHaveLength(1);
    expect(readBoardObjects(doc)[0]?.text).toBe("first");

    undoManager.stopCapturing();
    patchBoardObject(doc, "obj_11111111", { x: 50, text: "second" }, localOrigin);
    expect(readBoardObjects(doc)[0]).toMatchObject({ x: 50, text: "second" });

    // AI marker in boardMeta must not be undone
    doc.transact(() => {
      doc.getMap("boardMeta").set("aiJob:1", { via: "client" });
    }, localOrigin);

    undoManager.undo();
    expect(readBoardObjects(doc)[0]).toMatchObject({ x: 10, text: "first" });
    expect(doc.getMap("boardMeta").get("aiJob:1")).toEqual({ via: "client" });

    undoManager.redo();
    expect(readBoardObjects(doc)[0]).toMatchObject({ x: 50, text: "second" });

    deleteBoardObject(doc, "obj_11111111", localOrigin);
    expect(readBoardObjects(doc)).toHaveLength(0);
  });
});
