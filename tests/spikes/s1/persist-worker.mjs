import { Pool } from "pg";
import { BoardPersistQueue } from "./persist-queue.mjs";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error(`Invalid argument pair: ${key} ${value}`);
    }
    args[key.slice(2)] = value;
  }
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pool = new Pool({ connectionString: args.connectionString });
  const committed = [];
  const duplicates = [];
  const queue = new BoardPersistQueue({
    pool,
    boardId: args.boardId,
    maxBatchSize: Number(args.maxBatchSize ?? 3),
    onCommitted(result) {
      committed.push(...result.committed);
      duplicates.push(...result.duplicates);
    },
  });

  const count = Number(args.count ?? 10);
  const worker = Number(args.worker ?? 0);
  const sharedUpdateId = args.sharedUpdateId ?? null;
  const startAt = Number(args.startAt ?? 0);
  const waitMs = startAt - Date.now();
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const entries = [];
  for (let index = 0; index < count; index += 1) {
    entries.push({
      updateId: `w${worker}-u${String(index).padStart(3, "0")}`,
      payload: Buffer.from(`worker-${worker}-update-${index}`),
      origin: "user",
    });
    if (index === 1 && sharedUpdateId) {
      entries.push({
        updateId: sharedUpdateId,
        payload: Buffer.from("shared-duplicate-payload"),
        origin: "user",
      });
    }
  }

  try {
    let index = 0;
    while (index < entries.length) {
      const burstEnd = Math.min(index + 2, entries.length);
      for (; index < burstEnd; index += 1) {
        queue.enqueue(entries[index]);
      }
      await sleep(3);
    }
    await queue.flush();
  } finally {
    await pool.end();
  }

  console.log(JSON.stringify({ worker, committed, duplicates }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
