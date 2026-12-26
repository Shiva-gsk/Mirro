import type { BoardClient } from "@mirro/crdt-client";

type BoardMountListener = (client: BoardClient | null) => void;

let mountedClient: BoardClient | null = null;
const listeners = new Set<BoardMountListener>();

export function reportBoardMounted(client: BoardClient | null): void {
  mountedClient = client;
  for (const listener of listeners) {
    listener(client);
  }
}

export function subscribeBoardMounted(listener: BoardMountListener): () => void {
  listeners.add(listener);
  listener(mountedClient);
  return () => {
    listeners.delete(listener);
  };
}
