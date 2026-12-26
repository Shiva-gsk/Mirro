import {
  assistOutputSchema,
  clusterOutputSchema,
  diagramOutputSchema,
  summaryOutputSchema,
} from "@mirro/contracts";
import type { z } from "zod";
import type { BoardObject } from "@mirro/board-schema";

export type ClusterOutput = z.infer<typeof clusterOutputSchema>;
export type DiagramOutput = z.infer<typeof diagramOutputSchema>;
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;
export type AssistOutput = z.infer<typeof assistOutputSchema>;

export interface AiProvider {
  cluster(objects: BoardObject[], signal?: AbortSignal): Promise<ClusterOutput>;
  diagram(prompt: string, signal?: AbortSignal): Promise<DiagramOutput>;
  summary(objects: BoardObject[], signal?: AbortSignal): Promise<SummaryOutput>;
  assist(
    instruction: string,
    objects: BoardObject[],
    selectedIds?: string[],
    signal?: AbortSignal,
  ): Promise<AssistOutput>;
}

export interface OpenRouterConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fallbackModels: string[];
  maxTokens: number;
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Could not parse JSON from AI response");
  }
}

function compactBoardContext(objects: BoardObject[], selectedIds: string[] = []): string {
  const selectedSet = new Set(selectedIds);
  const items = objects.slice(0, 150).map((o) => ({
    id: o.id,
    type: o.type,
    x: Math.round(o.x),
    y: Math.round(o.y),
    w: Math.round(o.w),
    h: Math.round(o.h),
    text: o.text.slice(0, 200),
    ...(o.parentId ? { parentId: o.parentId } : {}),
    ...(o.sourceId ? { sourceId: o.sourceId } : {}),
    ...(o.targetId ? { targetId: o.targetId } : {}),
    ...(o.style ? { style: o.style } : {}),
    ...(selectedSet.has(o.id) ? { selected: true } : {}),
  }));
  return JSON.stringify(items);
}

export function createOpenRouterProvider(config: OpenRouterConfig): AiProvider {
  const models = Array.from(new Set([config.model, ...config.fallbackModels]));

  async function requestCompletion(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    useJsonFormat: boolean,
    signal?: AbortSignal,
  ): Promise<Response> {
    return fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://mirro.app",
        "X-Title": "Mirro Whiteboard",
      },
      body: JSON.stringify({
        model,
        max_tokens: config.maxTokens,
        temperature: 0.2,
        ...(useJsonFormat ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      ...(signal ? { signal } : {}),
    });
  }

  async function callModel<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    let lastError: unknown;
    for (const model of models) {
      try {
        let res = await requestCompletion(model, systemPrompt, userPrompt, true, signal);
        if (res.status === 400) {
          // Some OpenRouter free models reject response_format; retry without it
          res = await requestCompletion(model, systemPrompt, userPrompt, false, signal);
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`AI provider HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          throw new Error("Empty AI provider response");
        }
        const parsedJson = extractJson(content);
        return schema.parse(parsedJson);
      } catch (error) {
        lastError = error;
        if (signal?.aborted) {
          throw error;
        }
      }
    }
    throw lastError ?? new Error("AI provider failed");
  }

  return {
    async cluster(objects, signal) {
      const simplified = objects.map((o) => ({ id: o.id, type: o.type, text: o.text }));
      return callModel(
        'Group the board objects into 1-6 thematic clusters. Return ONLY valid JSON matching: {"clusters":[{"label":"string","note_ids":["id1","id2"]}]}. Every input id should appear in at most one cluster.',
        JSON.stringify(simplified),
        clusterOutputSchema,
        signal,
      );
    },
    async diagram(prompt, signal) {
      return callModel(
        'Generate a clean flowchart/diagram with 2-12 nodes. Return ONLY valid JSON matching: {"title":"string","nodes":[{"key":"n1","kind":"client|service|database|queue|cache|external|generic","label":"string"}],"edges":[{"from":"n1","to":"n2","label":"string"}]}. No self-edges.',
        prompt,
        diagramOutputSchema,
        signal,
      );
    },
    async summary(objects, signal) {
      const simplified = objects
        .map((o) => ({ type: o.type, text: o.text }))
        .filter((o) => o.text.trim().length > 0);
      return callModel(
        'Summarize the board content. Return ONLY valid JSON matching: {"summary":"string","themes":["string"],"action_items":[{"text":"string"}]}.',
        JSON.stringify(simplified),
        summaryOutputSchema,
        signal,
      );
    },
    async assist(instruction, objects, selectedIds, signal) {
      const systemPrompt = [
        "You are Mirro's AI Whiteboard Facilitator. You can CREATE new objects, UPDATE existing objects (rename text, recolor style.fill/stroke, move x/y, resize w/h, reparent, rewire connectors), and DELETE existing objects/diagrams.",
        "Return ONLY valid JSON matching:",
        '{"summary":"brief note","creates":[{"key":"optional_ref","type":"sticky|rect|ellipse|text|connector|frame","x":100,"y":100,"w":200,"h":120,"text":"...","style":{"fill":"#e8f0fe","stroke":"#1a73e8"},"parentId":"existing_id","parentKey":"new_frame_key","sourceId":"existing_id","targetId":"existing_id","sourceKey":"new_key","targetKey":"new_key"}],"updates":[{"id":"existing_id","text":"...","x":100,"y":100,"w":200,"h":120,"style":{"fill":"#e6f4ea"}}],"delete_ids":["existing_id"]}',
        "Rules:",
        "- Only use IDs present in the provided board objects for updates, delete_ids, parentId, sourceId, targetId.",
        "- For new objects linked together, give them a 'key' and reference 'parentKey', 'sourceKey', or 'targetKey'.",
        "- Keep coordinates clean and non-overlapping.",
        "- If asked to delete a diagram or group, include the frame, its child nodes, and any connected arrows in delete_ids.",
      ].join("\n");
      const userPrompt = `Instruction: ${instruction}\n\nCurrent board objects:\n${compactBoardContext(objects, selectedIds)}`;
      return callModel(systemPrompt, userPrompt, assistOutputSchema, signal);
    },
  };
}

export function createFakeAiProvider(): AiProvider {
  return {
    async cluster(objects) {
      const ids = objects.map((o) => o.id);
      const mid = Math.max(1, Math.ceil(ids.length / 2));
      const clusters = [
        { label: "Group A", note_ids: ids.slice(0, mid) },
        ...(ids.slice(mid).length > 0 ? [{ label: "Group B", note_ids: ids.slice(mid) }] : []),
      ];
      return clusterOutputSchema.parse({ clusters });
    },
    async diagram(prompt) {
      return diagramOutputSchema.parse({
        title: prompt.slice(0, 80) || "Diagram",
        nodes: [
          { key: "start", kind: "client", label: "Start" },
          { key: "step1", kind: "service", label: "Process" },
          { key: "end", kind: "database", label: "Done" },
        ],
        edges: [
          { from: "start", to: "step1", label: "next" },
          { from: "step1", to: "end", label: "" },
        ],
      });
    },
    async summary(objects) {
      return summaryOutputSchema.parse({
        summary: `Board contains ${objects.length} objects.`,
        themes: ["Overview"],
        action_items: [{ text: "Review grouped items" }],
      });
    },
    async assist(instruction, objects, selectedIds) {
      const lower = instruction.toLowerCase();
      if (lower.includes("delete") && selectedIds && selectedIds.length > 0) {
        return assistOutputSchema.parse({
          summary: `Deleted ${selectedIds.length} selected object(s).`,
          creates: [],
          updates: [],
          delete_ids: selectedIds,
        });
      }
      if (lower.includes("rename") && objects[0]) {
        return assistOutputSchema.parse({
          summary: "Updated first object text.",
          creates: [],
          updates: [{ id: objects[0].id, text: instruction }],
          delete_ids: [],
        });
      }
      return assistOutputSchema.parse({
        summary: "Added facilitator sticky note.",
        creates: [
          {
            type: "sticky",
            x: 120,
            y: 120,
            w: 220,
            h: 140,
            text: `AI Note: ${instruction.slice(0, 120)}`,
            style: { fill: "#e8f0fe" },
          },
        ],
        updates: [],
        delete_ids: [],
      });
    },
  };
}
