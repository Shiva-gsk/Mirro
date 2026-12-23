import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as boardSchema from "@mirro/board-schema";
import * as contracts from "../src/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readPackageVersion(relative: string): string {
  const raw = readFileSync(path.join(HERE, relative), "utf8");
  const parsed = JSON.parse(raw) as { version?: unknown };
  return typeof parsed.version === "string" ? parsed.version : "";
}

// Frozen contract v1 runtime surface. Additive exports are allowed; removals or
// renames require a new contract major version and an ADR.
const FROZEN_CONTRACTS_V1_EXPORTS = [
  "CONTRACT_VERSION",
  "MAX_COMMENT_MENTIONS",
  "acceptShareLinkRequestSchema",
  "acceptShareLinkResponseSchema",
  "addWorkspaceMemberRequestSchema",
  "aiAppliedResponseSchema",
  "aiApplyResultSchema",
  "aiApplyStateSchema",
  "aiClaimResponseSchema",
  "aiCreateJobResponseSchema",
  "aiErrorCodeSchema",
  "aiJobErrorSchema",
  "aiJobKindSchema",
  "aiJobSchema",
  "aiJobStatusSchema",
  "aiMarkerSchema",
  "aiProposalPatchSchema",
  "aiProposalSchema",
  "aiRevertResponseSchema",
  "apiErrorCodeSchema",
  "apiErrorSchema",
  "authResponseSchema",
  "boardMemberSchema",
  "boardRoleSchema",
  "boardSchema",
  "clusterOutputSchema",
  "clusterRequestSchema",
  "commentBodySchema",
  "commentEventSchema",
  "commentSchema",
  "configResponseSchema",
  "createBoardRequestSchema",
  "createCommentRequestSchema",
  "createObjectRequestSchema",
  "createObjectResponseSchema",
  "createShareLinkRequestSchema",
  "createShareLinkResponseSchema",
  "createVersionRequestSchema",
  "createWorkspaceRequestSchema",
  "diagramOutputSchema",
  "diagramRequestSchema",
  "displayNameSchema",
  "emailSchema",
  "evalSessionResponseSchema",
  "gatewayCommandSchema",
  "gatewayContextSchema",
  "gatewayOriginSchema",
  "gatewayPrincipalSchema",
  "getObjectsResponseSchema",
  "idempotencyKeySchema",
  "isoDateTimeSchema",
  "loginRequestSchema",
  "notificationEventSchema",
  "notificationSchema",
  "notificationTypeSchema",
  "objectCreateCommandSchema",
  "objectDeleteCommandSchema",
  "objectPatchCommandSchema",
  "objectResponseSchema",
  "objectRestoreCommandSchema",
  "objectsBatchCreateCommandSchema",
  "objectsBatchDeleteCommandSchema",
  "objectsBatchPatchCommandSchema",
  "passwordSchema",
  "patchCommentRequestSchema",
  "patchObjectRequestSchema",
  "putBoardMemberRequestSchema",
  "registerRequestSchema",
  "restoreVersionRequestSchema",
  "restoreVersionResponseSchema",
  "savedAckSchema",
  "shareLinkRoleSchema",
  "shareLinkSchema",
  "sseEventSchema",
  "summaryOutputSchema",
  "summaryRequestSchema",
  "updateBoardRequestSchema",
  "updateWorkspaceMemberRequestSchema",
  "updateWorkspaceRequestSchema",
  "userSchema",
  "uuidSchema",
  "versionKindSchema",
  "versionObjectsResponseSchema",
  "versionSchema",
  "workspaceMemberSchema",
  "workspaceRoleSchema",
  "workspaceSchema",
] as const;

const FROZEN_BOARD_SCHEMA_V1_EXPORTS = [
  "ANCHOR_NAMES",
  "BOARD_LIMITS",
  "BOARD_OBJECT_TYPES",
  "COLOR_NAMES",
  "OBJECT_DEFAULTS",
  "OBJECT_ID_PATTERN",
  "STYLE_KEYS",
  "anchorSchema",
  "boardObjectCreateSchema",
  "boardObjectDraftSchema",
  "boardObjectPatchSchema",
  "boardObjectSchema",
  "colorSchema",
  "objectIdSchema",
  "repairBoard",
  "safeRead",
  "strictBoardObjectDraftSchema",
  "strictBoardObjectSchema",
  "strictStyleSchema",
  "styleSchema",
] as const;

describe("contract v1 freeze", () => {
  it("reports contract version 1.0.0 in code and package metadata", () => {
    expect(contracts.CONTRACT_VERSION).toBe("1.0.0");
    expect(readPackageVersion("../package.json")).toBe("1.0.0");
    expect(readPackageVersion("../../board-schema/package.json")).toBe("1.0.0");
  });

  it("keeps every frozen v1 contract export available", () => {
    for (const name of FROZEN_CONTRACTS_V1_EXPORTS) {
      expect(contracts, `missing frozen contract export: ${name}`).toHaveProperty(name);
    }
  });

  it("keeps every frozen v1 board-schema export available", () => {
    for (const name of FROZEN_BOARD_SCHEMA_V1_EXPORTS) {
      expect(boardSchema, `missing frozen board-schema export: ${name}`).toHaveProperty(name);
    }
  });
});
