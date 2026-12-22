export interface ParentNode {
  id: string;
  parentId?: string | undefined;
}

/**
 * Breaks every parentId cycle deterministically by clearing parentId on the
 * lexicographically smallest id in each cycle. Linear in the number of nodes.
 */
export function breakParentCycles<T extends ParentNode>(
  objects: readonly T[],
  onBreak?: (object: T) => void,
): void {
  const byId = new Map<string, T>(objects.map((object) => [object.id, object]));
  const sortedIds = [...byId.keys()].sort();
  const done = new Set<string>();

  for (const startId of sortedIds) {
    if (done.has(startId)) {
      continue;
    }

    const path: string[] = [];
    const position = new Map<string, number>();
    let current: string | undefined = startId;

    while (current !== undefined && !done.has(current)) {
      const cycleStart = position.get(current);
      if (cycleStart !== undefined) {
        const cycleIds = path.slice(cycleStart);
        let smallestId = cycleIds[0];
        for (const id of cycleIds) {
          if (smallestId !== undefined && id < smallestId) {
            smallestId = id;
          }
        }
        if (smallestId !== undefined) {
          const target = byId.get(smallestId);
          if (target?.parentId !== undefined) {
            delete target.parentId;
            onBreak?.(target);
          }
        }
        break;
      }

      position.set(current, path.length);
      path.push(current);
      current = byId.get(current)?.parentId;
    }

    for (const id of path) {
      done.add(id);
    }
  }
}
