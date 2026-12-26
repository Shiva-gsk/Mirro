import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { BoardObject } from "@mirro/board-schema";
import { applyProposalToDoc, revertProposalInDoc } from "../src/ai/apply.js";
import {
  buildAssistProposal,
  buildClusterProposal,
  buildDiagramProposal,
  buildSummaryProposal,
} from "../src/ai/worker/layout.js";
import { createFakeAiProvider, extractJson } from "../src/ai/worker/provider.js";

function seedObjects(doc: Y.Doc, items: BoardObject[]) {
  const map = doc.getMap("objects");
  doc.transact(() => {
    for (const item of items) {
      const m = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(item)) {
        if (v !== undefined) m.set(k, v);
      }
      map.set(item.id, m);
    }
  });
}

describe("AI layout, apply, and revert", () => {
  it("clusters stickies, applies proposal with marker, and reverts untouched patches", async () => {
    const provider = createFakeAiProvider();
    const stickies: BoardObject[] = [
      { id: "sticky_11111111", type: "sticky", x: 10, y: 10, w: 200, h: 160, z: 1, text: "A" },
      { id: "sticky_22222222", type: "sticky", x: 240, y: 10, w: 200, h: 160, z: 2, text: "B" },
    ];
    const output = await provider.cluster(stickies);
    const jobId = "00000000-0000-4000-8000-000000000010";
    const proposal = buildClusterProposal(jobId, stickies, output);

    const doc = new Y.Doc();
    seedObjects(doc, stickies);

    const applyRes = applyProposalToDoc(doc, jobId, proposal, "server");
    expect(applyRes.noop).toBe(false);
    expect(applyRes.result.applied).toBeGreaterThanOrEqual(3);
    expect(doc.getMap("boardMeta").has(`aiJob:${jobId}`)).toBe(true);

    // Re-applying same job is a no-op
    const secondRes = applyProposalToDoc(doc, jobId, proposal, "client");
    expect(secondRes.noop).toBe(true);

    // User moves sticky_22222222 after AI apply -> revert must preserve user's move on sticky_22222222
    const s2 = doc.getMap("objects").get("sticky_22222222") as Y.Map<unknown>;
    s2.set("x", 999);

    const reverted = revertProposalInDoc(doc, jobId, proposal);
    expect(reverted).toBe(true);
    const s1 = doc.getMap("objects").get("sticky_11111111") as Y.Map<unknown>;
    expect(s1.get("x")).toBe(10);
    expect(s2.get("x")).toBe(999);
    for (const id of proposal.created_object_ids) {
      const f = doc.getMap("objects").get(id) as Y.Map<unknown>;
      expect(f.get("deleted")).toBe(true);
    }
  });

  it("builds diagram and summary proposals deterministically", async () => {
    const provider = createFakeAiProvider();
    const jobId = "00000000-0000-4000-8000-000000000020";
    const diagOut = await provider.diagram("User login flow");
    const diagProp = buildDiagramProposal(jobId, [], diagOut);
    expect(diagProp.creates.length).toBeGreaterThanOrEqual(6);

    const sumOut = await provider.summary([]);
    const sumProp = buildSummaryProposal(jobId, [], sumOut);
    expect(sumProp.creates).toHaveLength(2);
  });

  it("extracts JSON from markdown fences and prose-wrapped responses", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here is the JSON:\n{"clusters":[]}\nThanks!')).toEqual({ clusters: [] });
    expect(() => extractJson("not json at all")).toThrow();
  });

  it("modifies and deletes existing diagram objects via assist and reverts cleanly", () => {
    const existing: BoardObject[] = [
      { id: "node_11111111", type: "rect", x: 100, y: 100, w: 180, h: 72, z: 1, text: "Old Service" },
      { id: "node_22222222", type: "ellipse", x: 350, y: 100, w: 180, h: 72, z: 2, text: "Redis" },
    ];
    const doc = new Y.Doc();
    seedObjects(doc, existing);

    const jobId = "00000000-0000-4000-8000-000000000030";
    const proposal = buildAssistProposal(jobId, existing, {
      summary: "Updated service and removed Redis",
      creates: [
        {
          key: "new_db",
          type: "ellipse",
          x: 350,
          y: 220,
          w: 180,
          h: 72,
          text: "Postgres",
          style: { fill: "#e6f4ea" },
        },
      ],
      updates: [{ id: "node_11111111", text: "GraphQL Gateway" }],
      delete_ids: ["node_22222222"],
    });

    const applied = applyProposalToDoc(doc, jobId, proposal, "server");
    expect(applied.noop).toBe(false);

    const n1 = doc.getMap("objects").get("node_11111111") as Y.Map<unknown>;
    const n2 = doc.getMap("objects").get("node_22222222") as Y.Map<unknown>;
    expect(n1.get("text")).toBe("GraphQL Gateway");
    expect(n2.get("deleted")).toBe(true);

    const reverted = revertProposalInDoc(doc, jobId, proposal);
    expect(reverted).toBe(true);
    expect(n1.get("text")).toBe("Old Service");
    expect(n2.get("deleted")).toBeUndefined();
  });
});
