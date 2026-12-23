import { describe, expect, it } from "vitest";
import {
  aiAppliedResponseSchema,
  aiApplyResultSchema,
  aiApplyStateSchema,
  aiClaimResponseSchema,
  aiCreateJobResponseSchema,
  aiErrorCodeSchema,
  aiJobSchema,
  aiJobStatusSchema,
  aiMarkerSchema,
  aiProposalSchema,
  aiRevertResponseSchema,
  clusterOutputSchema,
  clusterRequestSchema,
  diagramOutputSchema,
  diagramRequestSchema,
  idempotencyKeySchema,
  summaryOutputSchema,
  summaryRequestSchema,
} from "../src/index.js";

const uuid = "123e4567-e89b-12d3-a456-426614174000";
const jobId = "223e4567-e89b-12d3-a456-426614174000";
const iso = "2026-12-22T10:00:00.000Z";
const noteA = "note_aaaa1111";
const noteB = "note_bbbb2222";
const frameId = "11111111-1111-5111-8111-111111111111";

const validNode = (key: string) => ({ key, label: `Label ${key}`, kind: "service" });

const clusterProposal = {
  version: 1,
  kind: "cluster",
  created_object_ids: [frameId],
  creates: [
    {
      id: frameId,
      type: "frame",
      x: 100,
      y: 200,
      w: 440,
      h: 280,
      z: 5,
      text: "Group A",
    },
  ],
  patches: [
    {
      id: noteA,
      set: { x: 120, y: 220, parentId: frameId },
      expect: { x: 10, y: 20, parentId: null },
      undo: { x: 10, y: 20, parentId: null },
    },
  ],
};

const diagramProposal = {
  version: 1,
  kind: "diagram",
  created_object_ids: [frameId],
  creates: [
    {
      id: frameId,
      type: "frame",
      x: 0,
      y: 0,
      w: 900,
      h: 500,
      z: 1,
      text: "Architecture",
      style: { fill: "#FFFFFF" },
    },
  ],
  patches: [],
};

const summaryProposal = {
  version: 1,
  kind: "summary",
  created_object_ids: [frameId],
  creates: [
    {
      id: frameId,
      type: "frame",
      x: 1000,
      y: 0,
      w: 600,
      h: 400,
      z: 9,
      text: "AI Summary",
    },
  ],
  patches: [],
};

describe("AI requests", () => {
  it("validates cluster selection limits and uniqueness", () => {
    expect(clusterRequestSchema.safeParse({ object_ids: [noteA, noteB] }).success).toBe(true);
    expect(clusterRequestSchema.safeParse({ object_ids: [noteA] }).success).toBe(false);
    expect(
      clusterRequestSchema.safeParse({ object_ids: Array.from({ length: 201 }, (_, i) => `note_${String(i).padStart(8, "0")}`) })
        .success,
    ).toBe(false);
    expect(clusterRequestSchema.safeParse({ object_ids: [noteA, noteA] }).success).toBe(false);
    expect(clusterRequestSchema.safeParse({ object_ids: [noteA, "short"] }).success).toBe(false);
    expect(clusterRequestSchema.safeParse({ object_ids: [noteA, noteB], extra: 1 }).success).toBe(false);
  });

  it("validates diagram prompt and anchor limits", () => {
    expect(diagramRequestSchema.safeParse({ prompt: "Architecture" }).success).toBe(true);
    expect(
      diagramRequestSchema.safeParse({ prompt: "Architecture", anchor: { x: 5, y: -10 } }).success,
    ).toBe(true);
    expect(diagramRequestSchema.safeParse({ prompt: "" }).success).toBe(false);
    expect(diagramRequestSchema.safeParse({ prompt: "   " }).success).toBe(false);
    expect(diagramRequestSchema.safeParse({ prompt: "x".repeat(1001) }).success).toBe(false);
    expect(diagramRequestSchema.safeParse({ prompt: "x", anchor: { x: 1_000_001, y: 0 } }).success).toBe(
      false,
    );
    expect(diagramRequestSchema.safeParse({ prompt: "x", extra: true }).success).toBe(false);
  });

  it("validates summary scope and idempotency keys", () => {
    expect(summaryRequestSchema.safeParse({ scope: "board" }).success).toBe(true);
    expect(summaryRequestSchema.safeParse({ scope: "selection" }).success).toBe(false);
    expect(idempotencyKeySchema.safeParse(uuid).success).toBe(true);
    expect(idempotencyKeySchema.safeParse("not-a-uuid").success).toBe(false);
  });
});

describe("AI LLM output schemas", () => {
  it("validates cluster output and rejects duplicates/oversize/injected fields", () => {
    expect(
      clusterOutputSchema.safeParse({
        clusters: [
          { label: "Ideas", note_ids: [noteA] },
          { label: "Risks", note_ids: [noteB] },
        ],
      }).success,
    ).toBe(true);

    expect(
      clusterOutputSchema.safeParse({
        clusters: [
          { label: "A", note_ids: [noteA] },
          { label: "B", note_ids: [noteA] },
        ],
      }).success,
    ).toBe(false);
    expect(clusterOutputSchema.safeParse({ clusters: [] }).success).toBe(false);
    expect(
      clusterOutputSchema.safeParse({
        clusters: Array.from({ length: 13 }, (_, i) => ({ label: `C${i}`, note_ids: [noteA] })),
      }).success,
    ).toBe(false);
    expect(clusterOutputSchema.safeParse({ clusters: [{ label: "x".repeat(61), note_ids: [noteA] }] }).success).toBe(
      false,
    );
    expect(clusterOutputSchema.safeParse({ clusters: [{ label: "A", note_ids: [] }] }).success).toBe(false);
    expect(
      clusterOutputSchema.safeParse({ clusters: [{ label: "A", note_ids: [noteA], extra: 1 }] }).success,
    ).toBe(false);
  });

  it("validates diagram output structure and references", () => {
    expect(
      diagramOutputSchema.safeParse({
        title: "Architecture",
        nodes: [validNode("api"), validNode("db")],
        edges: [{ from: "api", to: "db", label: "SQL" }],
      }).success,
    ).toBe(true);

    expect(
      diagramOutputSchema.safeParse({ title: "x", nodes: [validNode("only")], edges: [] }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: Array.from({ length: 31 }, (_, i) => validNode(`n${i}`)),
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), validNode("b")],
        edges: Array.from({ length: 61 }, () => ({ from: "a", to: "b", label: "" })),
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), validNode("a")],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), validNode("b")],
        edges: [{ from: "a", to: "missing", label: "" }],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), validNode("b")],
        edges: [{ from: "a", to: "a", label: "loop" }],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [{ key: "a", label: "A", kind: "robot" }, validNode("b")],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x".repeat(81),
        nodes: [validNode("a"), validNode("b")],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), { key: "b", label: "x".repeat(61), kind: "cache" }],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      diagramOutputSchema.safeParse({
        title: "x",
        nodes: [validNode("a"), validNode("b")],
        edges: [{ from: "a", to: "b", label: "x", injected: true }],
      }).success,
    ).toBe(false);
  });

  it("validates summary output caps and rejects injected owner fields", () => {
    expect(
      summaryOutputSchema.safeParse({
        summary: "The team agreed on a plan.",
        themes: ["Planning", "Design"],
        action_items: [{ text: "Draft the spec" }],
      }).success,
    ).toBe(true);

    expect(
      summaryOutputSchema.safeParse({
        summary: "x",
        themes: Array.from({ length: 9 }, () => "t"),
        action_items: [],
      }).success,
    ).toBe(false);
    expect(
      summaryOutputSchema.safeParse({
        summary: "x",
        themes: [],
        action_items: Array.from({ length: 16 }, () => ({ text: "do it" })),
      }).success,
    ).toBe(false);
    expect(
      summaryOutputSchema.safeParse({
        summary: "x".repeat(2001),
        themes: [],
        action_items: [],
      }).success,
    ).toBe(false);
    expect(
      summaryOutputSchema.safeParse({
        summary: "x",
        themes: ["t".repeat(81)],
        action_items: [],
      }).success,
    ).toBe(false);
    expect(
      summaryOutputSchema.safeParse({
        summary: "x",
        themes: [],
        action_items: [{ text: "x".repeat(201) }],
      }).success,
    ).toBe(false);
    expect(
      summaryOutputSchema.safeParse({
        summary: "x",
        themes: [],
        action_items: [{ text: "do it", owner: "Ben", deadline: "Friday" }],
      }).success,
    ).toBe(false);
  });
});

describe("AI proposal schema", () => {
  it("accepts each proposal kind", () => {
    expect(aiProposalSchema.safeParse(clusterProposal).success).toBe(true);
    expect(aiProposalSchema.safeParse(diagramProposal).success).toBe(true);
    expect(aiProposalSchema.safeParse(summaryProposal).success).toBe(true);
  });

  it("requires created_object_ids to equal the ids in creates", () => {
    expect(
      aiProposalSchema.safeParse({ ...clusterProposal, created_object_ids: ["missing-id-123"] }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        creates: [...clusterProposal.creates, { ...clusterProposal.creates[0], id: "extra-id-123" }],
      }).success,
    ).toBe(false);
  });

  it("rejects version/kind drift, duplicate ids, overlapping creates/patches and injected fields", () => {
    expect(aiProposalSchema.safeParse({ ...clusterProposal, version: 2 }).success).toBe(false);
    expect(aiProposalSchema.safeParse({ ...clusterProposal, kind: "magic" }).success).toBe(false);
    expect(aiProposalSchema.safeParse({ ...clusterProposal, extra: true }).success).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        creates: [...clusterProposal.creates, { ...clusterProposal.creates[0] }],
        created_object_ids: [frameId, frameId],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        patches: [clusterProposal.patches[0], clusterProposal.patches[0]],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        patches: [{ ...clusterProposal.patches[0], id: frameId }],
      }).success,
    ).toBe(false);
  });

  it("accepts deterministic createdAt on proposal creates", () => {
    const withCreatedAt = {
      ...clusterProposal,
      creates: [{ ...clusterProposal.creates[0], createdAt: 1_700_000_000_000 }],
    };

    const parsed = aiProposalSchema.parse(withCreatedAt);
    expect(parsed.creates[0]?.createdAt).toBe(1_700_000_000_000);
    expect(
      aiProposalSchema.safeParse({
        ...withCreatedAt,
        creates: [{ ...withCreatedAt.creates[0], createdAt: "later" }],
      }).success,
    ).toBe(false);
  });

  it("rejects invalid creates and malformed patches", () => {
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        creates: [{ ...clusterProposal.creates[0], deleted: true }],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        creates: [{ ...clusterProposal.creates[0], injected: "x" }],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        creates: [{ ...clusterProposal.creates[0], z: "high" }],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        patches: [
          {
            ...clusterProposal.patches[0],
            set: { x: 120, y: 220 },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      aiProposalSchema.safeParse({
        ...clusterProposal,
        patches: [
          {
            ...clusterProposal.patches[0],
            set: { x: 2_000_000, y: 220, parentId: frameId },
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("AI job and apply schemas", () => {
  it("exposes the documented statuses, apply states and error codes", () => {
    for (const status of ["queued", "running", "succeeded", "failed", "cancelled"]) {
      expect(aiJobStatusSchema.safeParse(status).success).toBe(true);
    }
    for (const state of [
      "none",
      "pending",
      "claimed",
      "server_applying",
      "applied",
      "reverted",
      "skipped",
      "failed",
    ]) {
      expect(aiApplyStateSchema.safeParse(state).success).toBe(true);
    }
    for (const code of ["PROVIDER_ERROR", "INVALID_OUTPUT", "BOARD_EMPTY", "JOB_TIMEOUT", "CANCELLED"]) {
      expect(aiErrorCodeSchema.safeParse(code).success).toBe(true);
    }
    expect(aiJobStatusSchema.safeParse("done").success).toBe(false);
    expect(aiApplyStateSchema.safeParse("unknown").success).toBe(false);
    expect(aiErrorCodeSchema.safeParse("SOMETHING_ELSE").success).toBe(false);
  });

  it("includes proposals only while apply_state is pending or claimed", () => {
    const base = {
      job_id: jobId,
      kind: "cluster",
      status: "succeeded",
      progress: 100,
      stage: null,
      proposal: clusterProposal,
    };

    expect(aiJobSchema.safeParse({ ...base, apply_state: "pending" }).success).toBe(true);
    expect(aiJobSchema.safeParse({ ...base, apply_state: "claimed" }).success).toBe(true);
    expect(aiJobSchema.safeParse({ ...base, apply_state: "applied" }).success).toBe(false);
    expect(aiJobSchema.safeParse({ ...base, apply_state: "reverted" }).success).toBe(false);
    expect(aiJobSchema.safeParse({ ...base, apply_state: "none" }).success).toBe(false);
  });

  it("validates job creation, status, claim and result shapes", () => {
    expect(
      aiCreateJobResponseSchema.safeParse({ job_id: jobId, status: "queued", progress: 0 }).success,
    ).toBe(true);
    expect(
      aiCreateJobResponseSchema.safeParse({ job_id: jobId, status: "running", progress: 0 }).success,
    ).toBe(false);
    expect(aiCreateJobResponseSchema.safeParse({ job_id: jobId, status: "queued", progress: 0, extra: 1 }).success).toBe(
      false,
    );

    expect(
      aiJobSchema.safeParse({
        job_id: jobId,
        kind: "cluster",
        status: "succeeded",
        progress: 100,
        stage: null,
        apply_state: "pending",
      }).success,
    ).toBe(true);
    expect(
      aiJobSchema.safeParse({
        job_id: jobId,
        kind: "cluster",
        status: "succeeded",
        progress: 100,
        stage: "ready to apply",
        apply_state: "pending",
        proposal: clusterProposal,
        result: { applied: 3, skipped: 1 },
      }).success,
    ).toBe(true);
    expect(
      aiJobSchema.safeParse({
        job_id: jobId,
        kind: "cluster",
        status: "succeeded",
        progress: 101,
        stage: null,
        apply_state: "pending",
      }).success,
    ).toBe(false);
    expect(
      aiJobSchema.safeParse({
        job_id: jobId,
        kind: "cluster",
        status: "succeeded",
        progress: 100,
        stage: null,
        apply_state: "pending",
        proposal: diagramProposal,
      }).success,
    ).toBe(false);

    expect(
      aiClaimResponseSchema.safeParse({
        proposal: clusterProposal,
        claim_token: uuid,
        lease_expires_at: iso,
      }).success,
    ).toBe(true);
    expect(aiAppliedResponseSchema.safeParse({ already_applied: true }).success).toBe(true);
    expect(aiAppliedResponseSchema.safeParse({}).success).toBe(true);
    expect(aiAppliedResponseSchema.safeParse({ already_applied: "yes" }).success).toBe(false);
    expect(aiApplyResultSchema.safeParse({ applied: 3, skipped: 1 }).success).toBe(true);
    expect(aiApplyResultSchema.safeParse({ applied: -1, skipped: 0 }).success).toBe(false);
    expect(aiApplyResultSchema.safeParse({ applied: 1.5, skipped: 0 }).success).toBe(false);
    expect(aiRevertResponseSchema.safeParse({ job_id: jobId, apply_state: "reverted" }).success).toBe(true);
    expect(aiMarkerSchema.safeParse({ via: "client" }).success).toBe(true);
    expect(aiMarkerSchema.safeParse({ via: "server" }).success).toBe(true);
    expect(aiMarkerSchema.safeParse({ via: "other" }).success).toBe(false);
    expect(aiMarkerSchema.safeParse({ via: "client", extra: 1 }).success).toBe(false);
  });
});
