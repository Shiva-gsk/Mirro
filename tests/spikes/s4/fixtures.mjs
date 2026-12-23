import * as Y from "yjs";

export const NOTE_A_ID = "note-a-object";
export const NOTE_B_ID = "note-b-object";

export function baselineObjects() {
  return [
    {
      id: NOTE_A_ID,
      type: "sticky",
      x: 10,
      y: 20,
      w: 200,
      h: 120,
      z: 1,
      text: "Alpha",
    },
    {
      id: NOTE_B_ID,
      type: "sticky",
      x: 300,
      y: 20,
      w: 200,
      h: 120,
      z: 2,
      text: "Beta",
    },
  ];
}

export function stickyObject({ id, x, y = 100, z = 10, text }) {
  return {
    id,
    type: "sticky",
    x,
    y,
    w: 200,
    h: 120,
    z,
    text,
  };
}

export function writeBoardObject(doc, object) {
  const objects = doc.getMap("objects");
  const map = new Y.Map();
  for (const [key, value] of Object.entries(object)) {
    map.set(key, value);
  }
  objects.set(object.id, map);
}

export function seedBaseline(doc) {
  doc.transact(() => {
    for (const object of baselineObjects()) {
      writeBoardObject(doc, object);
    }
  }, "seed");
}
