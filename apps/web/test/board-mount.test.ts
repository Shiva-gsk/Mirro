import { afterEach, describe, expect, it } from "vitest";
import type { BoardClient } from "@mirro/crdt-client";
import { reportBoardMounted, subscribeBoardMounted } from "../src/boardMount.js";

const client = { boardId: "board-1" } as unknown as BoardClient;

afterEach(() => {
  reportBoardMounted(null);
});

describe("board mount registry", () => {
  it("replays the current board to late subscribers", () => {
    reportBoardMounted(client);
    const seen: Array<BoardClient | null> = [];
    const unsubscribe = subscribeBoardMounted((current) => seen.push(current));
    expect(seen).toEqual([client]);
    unsubscribe();
  });

  it("notifies subscribers about later mounts and unmounts", () => {
    const seen: Array<BoardClient | null> = [];
    const unsubscribe = subscribeBoardMounted((current) => seen.push(current));
    reportBoardMounted(client);
    reportBoardMounted(null);
    expect(seen).toEqual([null, client, null]);
    unsubscribe();
  });
});
