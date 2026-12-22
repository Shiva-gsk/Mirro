import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import * as Y from "yjs";

function writeStyleMap(target, style) {
  const styleMap = new Y.Map();
  for (const [key, value] of Object.entries(style ?? {})) {
    if (value !== undefined) styleMap.set(key, value);
  }
  target.set("style", styleMap);
}

export function measureSnapshotSize(objects) {
  const doc = new Y.Doc();
  // Fix a 32-bit client ID so repeated spike measurements have identical bytes/hash.
  // Typical random Yjs client IDs also use the full five-byte varint width.
  doc.clientID = 0xffffffff;
  const objectsMap = doc.getMap("objects");

  doc.transact(() => {
    for (const object of objects) {
      const objectMap = new Y.Map();
      for (const [key, value] of Object.entries(object)) {
        if (value === undefined || key === "style") continue;
        objectMap.set(key, value);
      }
      writeStyleMap(objectMap, object.style);
      objectsMap.set(object.id, objectMap);
    }
  });

  const raw = Y.encodeStateAsUpdate(doc);
  const gzip = gzipSync(raw);
  const stateHash = createHash("sha256").update(raw).digest("hex");
  doc.destroy();

  return {
    objectCount: objects.length,
    rawBytes: raw.byteLength,
    gzipBytes: gzip.byteLength,
    gzipRatio: raw.byteLength > 0 ? Math.round((gzip.byteLength / raw.byteLength) * 1000) / 1000 : 0,
    stateHash,
  };
}
