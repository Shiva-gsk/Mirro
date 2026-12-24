import {
  clusterOutputSchema,
  diagramOutputSchema,
  summaryOutputSchema,
} from "@mirro/contracts";
import type { z } from "zod";
import type { BoardObject } from "@mirro/board-schema";

export type ClusterOutput = z.infer<typeof clusterOutputSchema>;
export type DiagramOutput = z.infer<typeof diagramOutputSchema>;
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;

export interface AiProvider {
  cluster(objects: BoardObject[], signal?: AbortSignal): Promise<ClusterOutput>;
  diagram(prompt: string, signal?: AbortSignal): Promise<DiagramOutput>;
  summary(objects: BoardObject[], signal?: AbortSignal): Promise<SummaryOutput>;
}

export interface OpenRouterConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fallbackModels: string[];
  maxTokens: number;
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const raw = fenced?.[1] ?? trimmed;
  return JSON.parse(raw);
}

export function createOpenRouterProvider(config: OpenRouterConfig): AiProvider {
  const models = [config.model, ...config.fallbackModels];

  async function callModel(
    systemPrompt: string,
    userPrompt: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    let lastError: unknown;
    for (const model of models) {
      try {
        const res = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            max_tokens: config.maxTokens,
            temperature: 0.2,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
          ...(signal ? { signal } : {}),
        });
        if (!res.ok) {
          throw new Error(`AI provider HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          throw new Error("Empty AI provider response");
        }
        return extractJson(content);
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
      const json = await callModel(
        'Group the board objects into 1-6 thematic clusters. Return JSON: {"clusters":[{"label":"...","note_ids":["..."]}]}',
        JSON.stringify(simplified),
        signal,
      );
      return clusterOutputSchema.parse(json);
    },
    async diagram(prompt, signal) {
      const json = await callModel(
        'Generate a clean flowchart/diagram. Return JSON: {"title":"...","nodes":[{"key":"n1","kind":"service","label":"..."}],"edges":[{"from":"n1","to":"n2","label":"..."}]}',
        prompt,
        signal,
      );
      return diagramOutputSchema.parse(json);
    },
    async summary(objects, signal) {
      const simplified = objects
        .map((o) => ({ type: o.type, text: o.text }))
        .filter((o) => o.text.trim().length > 0);
      const json = await callModel(
        'Summarize the board content. Return JSON: {"summary":"...","themes":["..."],"action_items":[{"text":"..."}]}',
        JSON.stringify(simplified),
        signal,
      );
      return summaryOutputSchema.parse(json);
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
  };
}
