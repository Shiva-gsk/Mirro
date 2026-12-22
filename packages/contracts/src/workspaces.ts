import { z } from "zod";
import { isoDateTimeSchema, uuidSchema, workspaceRoleSchema } from "./common.js";

const workspaceNameSchema = z.string().trim().min(1).max(100);

export const createWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema,
});

export const updateWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema,
});

export const workspaceSchema = z.object({
  id: uuidSchema,
  name: workspaceNameSchema,
  created_by: uuidSchema,
  created_at: isoDateTimeSchema,
});

export const addWorkspaceMemberRequestSchema = z.object({
  user_id: uuidSchema,
  role: workspaceRoleSchema,
});

export const updateWorkspaceMemberRequestSchema = z.object({
  role: workspaceRoleSchema,
});

export const workspaceMemberSchema = z.object({
  workspace_id: uuidSchema,
  user_id: uuidSchema,
  role: workspaceRoleSchema,
  joined_at: isoDateTimeSchema,
});
