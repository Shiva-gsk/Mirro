import { z } from "zod";
import { commentSchema, notificationSchema } from "./comments.js";

export const savedAckSchema = z.strictObject({
  type: z.literal("saved"),
  n: z.number().int().nonnegative(),
});

export const notificationEventSchema = z.strictObject({
  type: z.literal("notification"),
  notification: notificationSchema,
});

export const commentEventSchema = z.strictObject({
  type: z.literal("comment"),
  comment: commentSchema,
});

export const sseEventSchema = z.discriminatedUnion("type", [notificationEventSchema, commentEventSchema]);
