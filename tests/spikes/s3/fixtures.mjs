import { uuidV5, writeBoardObject } from "./apply.mjs";

export const JOB_ID = "7f0d3f8e-31c7-4b5e-9a8f-5d3b1f6c2a10";
export const JOB_ID_2 = "8a1e4f9f-42d8-4c6f-8b90-6e4c2a7d3b21";
export const CREATED_AT = 1_760_000_000_000;
export const NOW = 1_760_000_000_500;

export const NOTE_A_ID = "note_aaaa1111";
export const NOTE_B_ID = "note_bbbb2222";
export const NOTE_C_ID = "note_cccc3333";
export const NOTE_D_ID = "note_dddd4444";

export function baselineObjects() {
  return [
    {
      id: NOTE_A_ID,
      type: "sticky",
      x: 10,
      y: 20,
      w: 200,
      h: 120,
      z: 1,
      text: "Alpha",
      style: { fill: "yellow" },
    },
    {
      id: NOTE_B_ID,
      type: "sticky",
      x: 300,
      y: 40,
      w: 200,
      h: 120,
      z: 2,
      text: "Beta",
      style: { fill: "#FFEE88" },
    },
    {
      id: NOTE_C_ID,
      type: "sticky",
      x: 600,
      y: 60,
      w: 200,
      h: 120,
      z: 3,
      text: "Gamma",
      style: { fill: "yellow" },
    },
  ];
}

export function clusterProposalFor(jobId, createdAt) {
  const frameId = uuidV5(jobId, "frame:0");
  return {
    version: 1,
    kind: "cluster",
    created_object_ids: [frameId],
    creates: [
      {
        id: frameId,
        type: "frame",
        x: 0,
        y: 400,
        w: 520,
        h: 220,
        z: 10,
        text: "Theme A",
        style: { fill: "#F5F5F5" },
        createdAt,
      },
    ],
    patches: [
      {
        id: NOTE_A_ID,
        set: { x: 20, y: 420, parentId: frameId },
        expect: { x: 10, y: 20, parentId: null },
        undo: { x: 10, y: 20, parentId: null },
      },
      {
        id: NOTE_B_ID,
        set: { x: 240, y: 420, parentId: frameId },
        expect: { x: 300, y: 40, parentId: null },
        undo: { x: 300, y: 40, parentId: null },
      },
    ],
  };
}

export function multiCreateProposalFor(jobId, createdAt) {
  const frameId = uuidV5(jobId, "summary:frame");
  const stickyId = uuidV5(jobId, "summary:sticky");
  return {
    version: 1,
    kind: "summary",
    created_object_ids: [frameId, stickyId],
    creates: [
      {
        id: frameId,
        type: "frame",
        x: 1000,
        y: 0,
        w: 400,
        h: 300,
        z: 40,
        text: "AI Summary",
        style: { fill: "#FFFFFF" },
        createdAt,
      },
      {
        id: stickyId,
        type: "sticky",
        x: 1020,
        y: 40,
        w: 200,
        h: 120,
        z: 41,
        text: "Summary note",
        style: { fill: "yellow" },
        createdAt,
      },
    ],
    patches: [],
  };
}

export function seedBaseline(doc, extraObjects = []) {
  doc.transact(() => {
    doc.getMap("boardMeta").set("schemaVersion", 1);
    for (const object of [...baselineObjects(), ...extraObjects]) {
      writeBoardObject(doc, object);
    }
  }, "seed");
}
