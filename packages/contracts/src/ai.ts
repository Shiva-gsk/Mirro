import { z } from "zod";
import {
  BOARD_LIMITS,
  BOARD_OBJECT_TYPES,
  anchorSchema,
  objectIdSchema,
  strictBoardObjectDraftSchema,
  strictStyleSchema,
} from "@mirro/board-schema";
import { isoDateTimeSchema, uuidSchema } from "./common.js";

export const aiJobKindSchema = z.enum(["cluster", "diagram", "summary", "critique"]);
export type AiJobKind = z.infer<typeof aiJobKindSchema>;

export const aiJobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type AiJobStatus = z.infer<typeof aiJobStatusSchema>;

export const aiApplyStateSchema = z.enum([
  "none",
  "pending",
  "claimed",
  "server_applying",
  "applied",
  "reverted",
  "skipped",
  "failed",
]);
export type AiApplyState = z.infer<typeof aiApplyStateSchema>;

export const aiErrorCodeSchema = z.enum([
  "PROVIDER_ERROR",
  "INVALID_OUTPUT",
  "BOARD_EMPTY",
  "JOB_TIMEOUT",
  "CANCELLED",
]);
export type AiErrorCode = z.infer<typeof aiErrorCodeSchema>;

const coordinateSchema = z.number().min(-BOARD_LIMITS.maxCoordinate).max(BOARD_LIMITS.maxCoordinate);

export const clusterRequestSchema = z.strictObject({
  object_ids: z
    .array(objectIdSchema)
    .min(2)
    .max(BOARD_LIMITS.maxBatch)
    .refine((ids) => new Set(ids).size === ids.length, "object_ids must be unique"),
});

export const diagramRequestSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(1_000),
  anchor: z.strictObject({ x: coordinateSchema, y: coordinateSchema }).optional(),
});

export const summaryRequestSchema = z.strictObject({
  scope: z.literal("board"),
});

export const assistRequestSchema = z.strictObject({
  instruction: z.string().trim().min(1).max(2_000),
  selected_ids: z.array(objectIdSchema).max(BOARD_LIMITS.maxBatch).optional(),
});

export const clusterOutputSchema = z
  .strictObject({
    clusters: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(60),
          note_ids: z.array(objectIdSchema).min(1).max(BOARD_LIMITS.maxBatch),
        }),
      )
      .min(1)
      .max(12),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const cluster of value.clusters) {
      for (const noteId of cluster.note_ids) {
        if (seen.has(noteId)) {
          ctx.addIssue({
            code: "custom",
            message: "a note may appear in at most one cluster",
            path: ["clusters"],
          });
          return;
        }
        seen.add(noteId);
      }
    }
  });

const diagramNodeKeySchema = z.string().min(1).max(64);

export const diagramOutputSchema = z
  .strictObject({
    title: z.string().min(1).max(80),
    nodes: z
      .array(
        z.strictObject({
          key: diagramNodeKeySchema,
          label: z.string().min(1).max(60),
          kind: z.enum([
            "client",
            "service",
            "database",
            "queue",
            "cache",
            "external",
            "generic",
          ]),
        }),
      )
      .min(2)
      .max(30),
    edges: z
      .array(
        z.strictObject({
          from: diagramNodeKeySchema,
          to: diagramNodeKeySchema,
          label: z.string().max(40),
        }),
      )
      .max(60),
  })
  .superRefine((value, ctx) => {
    const keys = new Set<string>();
    for (const node of value.nodes) {
      if (keys.has(node.key)) {
        ctx.addIssue({ code: "custom", message: "node keys must be unique", path: ["nodes"] });
        return;
      }
      keys.add(node.key);
    }

    for (const edge of value.edges) {
      if (!keys.has(edge.from) || !keys.has(edge.to)) {
        ctx.addIssue({ code: "custom", message: "edge must reference a known node", path: ["edges"] });
        return;
      }
      if (edge.from === edge.to) {
        ctx.addIssue({ code: "custom", message: "self-edges are not allowed", path: ["edges"] });
        return;
      }
    }
  });

export const summaryOutputSchema = z.strictObject({
  summary: z.string().min(1).max(2_000),
  themes: z.array(z.string().min(1).max(80)).max(8),
  action_items: z
    .array(z.strictObject({ text: z.string().min(1).max(200) }))
    .max(15),
});

export const assistOutputSchema = z.strictObject({
  summary: z.string().min(1).max(1_000).optional(),
  creates: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(64).optional(),
        type: z.enum(BOARD_OBJECT_TYPES),
        x: coordinateSchema,
        y: coordinateSchema,
        w: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
        h: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
        text: z.string().max(BOARD_LIMITS.maxTextLength).default(""),
        style: strictStyleSchema.optional(),
        parentId: objectIdSchema.optional(),
        parentKey: z.string().min(1).max(64).optional(),
        sourceId: objectIdSchema.optional(),
        targetId: objectIdSchema.optional(),
        sourceKey: z.string().min(1).max(64).optional(),
        targetKey: z.string().min(1).max(64).optional(),
      }),
    )
    .max(100)
    .default([]),
  updates: z
    .array(
      z.strictObject({
        id: objectIdSchema,
        x: coordinateSchema.optional(),
        y: coordinateSchema.optional(),
        w: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
        h: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
        text: z.string().max(BOARD_LIMITS.maxTextLength).optional(),
        style: strictStyleSchema.optional(),
        parentId: objectIdSchema.nullable().optional(),
        sourceId: objectIdSchema.nullable().optional(),
        targetId: objectIdSchema.nullable().optional(),
      }),
    )
    .max(200)
    .default([]),
  delete_ids: z.array(objectIdSchema).max(200).default([]),
});

const MAX_PROPOSAL_CREATES = 200;
const MAX_PROPOSAL_PATCHES = 200;

const proposalSetSchema = z.strictObject({
  x: coordinateSchema.optional(),
  y: coordinateSchema.optional(),
  w: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
  h: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).optional(),
  text: z.string().max(BOARD_LIMITS.maxTextLength).optional(),
  style: strictStyleSchema.optional(),
  parentId: objectIdSchema.optional(),
  sourceId: objectIdSchema.optional(),
  targetId: objectIdSchema.optional(),
  sourceAnchor: anchorSchema.optional(),
  targetAnchor: anchorSchema.optional(),
  deleted: z.boolean().optional(),
});

const proposalPriorSchema = z.strictObject({
  x: coordinateSchema.nullable().optional(),
  y: coordinateSchema.nullable().optional(),
  w: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).nullable().optional(),
  h: z.number().min(-BOARD_LIMITS.maxSize).max(BOARD_LIMITS.maxSize).nullable().optional(),
  text: z.string().max(BOARD_LIMITS.maxTextLength).nullable().optional(),
  style: strictStyleSchema.nullable().optional(),
  parentId: objectIdSchema.nullable().optional(),
  sourceId: objectIdSchema.nullable().optional(),
  targetId: objectIdSchema.nullable().optional(),
  sourceAnchor: anchorSchema.nullable().optional(),
  targetAnchor: anchorSchema.nullable().optional(),
  deleted: z.boolean().nullable().optional(),
});

function sameKeys(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  return aKeys.length === bKeys.length && aKeys.every((key, index) => key === bKeys[index]);
}

export const aiProposalPatchSchema = z
  .strictObject({
    id: objectIdSchema,
    set: proposalSetSchema,
    expect: proposalPriorSchema,
    undo: proposalPriorSchema,
  })
  .superRefine((value, ctx) => {
    const set = value.set as Record<string, unknown>;
    const expect = value.expect as Record<string, unknown>;
    const undo = value.undo as Record<string, unknown>;

    if (Object.keys(set).length === 0) {
      ctx.addIssue({ code: "custom", message: "patch set must not be empty", path: ["set"] });
      return;
    }
    if (!sameKeys(set, expect) || !sameKeys(set, undo)) {
      ctx.addIssue({
        code: "custom",
        message: "set, expect and undo must cover the same fields",
        path: ["set"],
      });
    }
  });
export type AiProposalPatch = z.infer<typeof aiProposalPatchSchema>;

const proposalBaseShape = {
  version: z.literal(1),
  created_object_ids: z.array(objectIdSchema).max(MAX_PROPOSAL_CREATES),
  creates: z.array(strictBoardObjectDraftSchema).max(MAX_PROPOSAL_CREATES),
  patches: z.array(aiProposalPatchSchema).max(MAX_PROPOSAL_PATCHES),
};

function refineProposal(
  value: {
    created_object_ids: string[];
    creates: { id: string }[];
    patches: { id: string }[];
  },
  ctx: z.RefinementCtx,
): void {
  const createIds = value.creates.map((object) => object.id);
  const createIdSet = new Set(createIds);
  if (createIdSet.size !== createIds.length) {
    ctx.addIssue({ code: "custom", message: "create ids must be unique", path: ["creates"] });
  }

  if (
    value.created_object_ids.length !== createIds.length ||
    value.created_object_ids.some((id, index) => id !== createIds[index])
  ) {
    ctx.addIssue({
      code: "custom",
      message: "created_object_ids must equal the ids in creates, in order",
      path: ["created_object_ids"],
    });
  }

  const patchIds = new Set<string>();
  for (const patch of value.patches) {
    if (patchIds.has(patch.id)) {
      ctx.addIssue({ code: "custom", message: "patch ids must be unique", path: ["patches"] });
    }
    patchIds.add(patch.id);
    if (createIdSet.has(patch.id)) {
      ctx.addIssue({
        code: "custom",
        message: "patches cannot target newly created objects",
        path: ["patches"],
      });
    }
  }
}

const clusterProposalSchema = z
  .strictObject({
    ...proposalBaseShape,
    kind: z.literal("cluster"),
  })
  .superRefine(refineProposal);

const diagramProposalSchema = z
  .strictObject({
    ...proposalBaseShape,
    kind: z.literal("diagram"),
  })
  .superRefine(refineProposal);

const summaryProposalSchema = z
  .strictObject({
    ...proposalBaseShape,
    kind: z.literal("summary"),
  })
  .superRefine(refineProposal);

const critiqueProposalSchema = z
  .strictObject({
    ...proposalBaseShape,
    kind: z.literal("critique"),
  })
  .superRefine(refineProposal);

export const aiProposalSchema = z.discriminatedUnion("kind", [
  clusterProposalSchema,
  diagramProposalSchema,
  summaryProposalSchema,
  critiqueProposalSchema,
]);
export type AiProposal = z.infer<typeof aiProposalSchema>;

export const aiApplyResultSchema = z.strictObject({
  applied: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type AiApplyResult = z.infer<typeof aiApplyResultSchema>;

export const aiJobErrorSchema = z.strictObject({
  code: aiErrorCodeSchema,
  message: z.string().min(1).max(500),
});

const proposalKinds = {
  cluster: clusterProposalSchema,
  diagram: diagramProposalSchema,
  summary: summaryProposalSchema,
  critique: critiqueProposalSchema,
} as const;

export const aiCreateJobResponseSchema = z.strictObject({
  job_id: uuidSchema,
  status: z.literal("queued"),
  progress: z.literal(0),
});
export type AiCreateJobResponse = z.infer<typeof aiCreateJobResponseSchema>;

export const aiJobSchema = z
  .strictObject({
    job_id: uuidSchema,
    kind: aiJobKindSchema,
    status: aiJobStatusSchema,
    progress: z.number().int().min(0).max(100),
    stage: z.string().min(1).max(200).nullable(),
    apply_state: aiApplyStateSchema,
    proposal: aiProposalSchema.optional(),
    result: aiApplyResultSchema.optional(),
    error: aiJobErrorSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.proposal) {
      const proposalSchema = proposalKinds[value.kind];
      if (!proposalSchema.safeParse(value.proposal).success) {
        ctx.addIssue({
          code: "custom",
          message: "proposal kind must match job kind",
          path: ["proposal"],
        });
      }
      if (value.apply_state !== "pending" && value.apply_state !== "claimed") {
        ctx.addIssue({
          code: "custom",
          message: "proposal is only returned while apply_state is pending or claimed",
          path: ["proposal"],
        });
      }
    }
  });
export type AiJob = z.infer<typeof aiJobSchema>;

export const aiClaimResponseSchema = z.strictObject({
  proposal: aiProposalSchema,
  claim_token: uuidSchema,
  lease_expires_at: isoDateTimeSchema,
});
export type AiClaimResponse = z.infer<typeof aiClaimResponseSchema>;

export const aiAppliedResponseSchema = z.strictObject({
  already_applied: z.boolean().optional(),
});
export type AiAppliedResponse = z.infer<typeof aiAppliedResponseSchema>;

export const aiRevertResponseSchema = z.strictObject({
  job_id: uuidSchema,
  apply_state: aiApplyStateSchema,
});
export type AiRevertResponse = z.infer<typeof aiRevertResponseSchema>;

export const aiMarkerSchema = z.strictObject({
  via: z.enum(["client", "server"]),
});
export type AiMarker = z.infer<typeof aiMarkerSchema>;
