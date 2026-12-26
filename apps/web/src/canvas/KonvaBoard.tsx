import { useEffect, useRef, useState } from "react";
import Konva from "konva";
import { OBJECT_DEFAULTS, type BoardAnchor, type BoardObject, type BoardObjectType } from "@mirro/board-schema";
import type { BoardClient, PeerPresence } from "@mirro/crdt-client";

export type CanvasTool =
  | "select"
  | "hand"
  | "sticky"
  | "rect"
  | "ellipse"
  | "text"
  | "connector"
  | "frame";

export interface KonvaBoardProps {
  client: BoardClient;
  tool: CanvasTool;
  onToolChange: (tool: CanvasTool) => void;
  readOnly: boolean;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
}

interface AnchorPoint {
  x: number;
  y: number;
}

function getAnchorPoint(obj: BoardObject, anchor: BoardAnchor = "center"): AnchorPoint {
  switch (anchor) {
    case "top":
      return { x: obj.x + obj.w / 2, y: obj.y };
    case "right":
      return { x: obj.x + obj.w, y: obj.y + obj.h / 2 };
    case "bottom":
      return { x: obj.x + obj.w / 2, y: obj.y + obj.h };
    case "left":
      return { x: obj.x, y: obj.y + obj.h / 2 };
    case "center":
    default:
      return { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 };
  }
}

function generateId(): string {
  return `obj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

const DEFAULT_FILLS: Record<BoardObjectType, string> = {
  sticky: "#fff475",
  rect: "#e8f0fe",
  ellipse: "#e6f4ea",
  text: "transparent",
  frame: "rgba(255, 255, 255, 0.85)",
  connector: "#3c4043",
};

export function KonvaBoard(props: KonvaBoardProps) {
  const { client, tool, readOnly, selectedIds, onSelectionChange } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const renderObjectsRef = useRef<(() => void) | null>(null);
  const renderOverlayRef = useRef<(() => void) | null>(null);
  const clipboardRef = useRef<BoardObject[]>([]);
  const lastCursorSentRef = useRef<number>(0);
  const pendingConnectorSourceRef = useRef<string | null>(null);
  const spacePanRef = useRef<boolean>(false);

  const [editingObject, setEditingObject] = useState<{
    id: string;
    text: string;
    screenX: number;
    screenY: number;
    width: number;
    height: number;
  } | null>(null);

  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const stage = new Konva.Stage({
      container,
      width: container.clientWidth || 1000,
      height: container.clientHeight || 700,
      draggable: tool === "hand",
    });
    const objectsLayer = new Konva.Layer();
    const overlayLayer = new Konva.Layer();
    stage.add(objectsLayer);
    stage.add(overlayLayer);

    stageRef.current = stage;

    const resizeObserver = new ResizeObserver(() => {
      if (!containerRef.current) {
        return;
      }
      stage.width(containerRef.current.clientWidth || 1000);
      stage.height(containerRef.current.clientHeight || 700);
      renderObjectsRef.current?.();
      renderOverlayRef.current?.();
    });
    resizeObserver.observe(container);

    const isVisibleInViewport = (obj: BoardObject): boolean => {
      const scale = stage.scaleX();
      const viewLeft = -stage.x() / scale - 200;
      const viewTop = -stage.y() / scale - 200;
      const viewRight = viewLeft + stage.width() / scale + 400;
      const viewBottom = viewTop + stage.height() / scale + 400;
      if (obj.type === "connector") {
        return true;
      }
      return !(
        obj.x + obj.w < viewLeft ||
        obj.x > viewRight ||
        obj.y + obj.h < viewTop ||
        obj.y > viewBottom
      );
    };

    const renderObjects = () => {
      const objects = client.getObjects();
      const byId = new Map(objects.map((o) => [o.id, o]));
      const currentSelection = new Set(propsRef.current.selectedIds);

      objectsLayer.destroyChildren();

      for (const obj of objects) {
        if (!isVisibleInViewport(obj)) {
          continue;
        }

        if (obj.type === "connector") {
          const src = obj.sourceId ? byId.get(obj.sourceId) : undefined;
          const tgt = obj.targetId ? byId.get(obj.targetId) : undefined;
          const p1 = src
            ? getAnchorPoint(src, obj.sourceAnchor ?? "center")
            : { x: obj.x, y: obj.y };
          const p2 = tgt
            ? getAnchorPoint(tgt, obj.targetAnchor ?? "center")
            : { x: obj.x + obj.w, y: obj.y + obj.h };

          const arrow = new Konva.Arrow({
            id: obj.id,
            points: [p1.x, p1.y, p2.x, p2.y],
            stroke: currentSelection.has(obj.id) ? "#1a73e8" : (obj.style?.stroke ?? "#3c4043"),
            fill: currentSelection.has(obj.id) ? "#1a73e8" : (obj.style?.stroke ?? "#3c4043"),
            strokeWidth: currentSelection.has(obj.id) ? 3 : (obj.style?.strokeWidth ?? 2),
            pointerLength: 10,
            pointerWidth: 8,
            hitStrokeWidth: 14,
          });
          arrow.on("click tap", (evt) => {
            evt.cancelBubble = true;
            if (evt.evt.shiftKey) {
              const next = new Set(propsRef.current.selectedIds);
              if (next.has(obj.id)) {
                next.delete(obj.id);
              } else {
                next.add(obj.id);
              }
              propsRef.current.onSelectionChange(Array.from(next));
            } else {
              propsRef.current.onSelectionChange([obj.id]);
            }
          });
          objectsLayer.add(arrow);
          continue;
        }

        const group = new Konva.Group({
          id: obj.id,
          x: obj.x,
          y: obj.y,
          draggable: !propsRef.current.readOnly && propsRef.current.tool === "select",
        });

        const fill = obj.style?.fill ?? DEFAULT_FILLS[obj.type];
        const stroke =
          obj.style?.stroke ??
          (currentSelection.has(obj.id)
            ? "#1a73e8"
            : obj.type === "frame"
              ? "#dadce0"
              : obj.type === "text"
                ? "transparent"
                : obj.type === "sticky"
                  ? "rgba(0,0,0,0.06)"
                  : "#9aa0a6");

        if (obj.type === "ellipse") {
          group.add(
            new Konva.Ellipse({
              x: obj.w / 2,
              y: obj.h / 2,
              radiusX: obj.w / 2,
              radiusY: obj.h / 2,
              fill,
              stroke,
              strokeWidth: currentSelection.has(obj.id) ? 2 : (obj.style?.strokeWidth ?? 1.5),
            }),
          );
        } else {
          group.add(
            new Konva.Rect({
              width: obj.w,
              height: obj.h,
              fill,
              stroke,
              strokeWidth: currentSelection.has(obj.id) ? 2 : (obj.style?.strokeWidth ?? 1),
              cornerRadius: obj.type === "sticky" ? 8 : obj.type === "frame" ? 12 : 8,
              ...(obj.type === "sticky"
                ? {
                    shadowColor: "rgba(60, 64, 67, 0.22)",
                    shadowBlur: 10,
                    shadowOffsetX: 0,
                    shadowOffsetY: 3,
                  }
                : {}),
              ...(obj.type === "frame" ? { dash: [6, 4] } : {}),
            }),
          );
        }

        if (obj.text || obj.type === "sticky" || obj.type === "text" || obj.type === "frame") {
          group.add(
            new Konva.Text({
              x: 10,
              y: 10,
              width: Math.max(20, obj.w - 20),
              height: Math.max(20, obj.h - 20),
              text: obj.text,
              fontSize: obj.style?.fontSize ?? 14,
              fontFamily: obj.style?.fontFamily ?? "Inter, sans-serif",
              fill: "#202124",
              align: "left",
              verticalAlign: "top",
              listening: false,
            }),
          );
        }

        group.on("click tap", (evt) => {
          evt.cancelBubble = true;
          if (propsRef.current.tool === "connector" && !propsRef.current.readOnly) {
            const firstId = pendingConnectorSourceRef.current;
            if (!firstId) {
              pendingConnectorSourceRef.current = obj.id;
              propsRef.current.onSelectionChange([obj.id]);
            } else if (firstId !== obj.id) {
              const maxZ = client.getObjects().reduce((acc, o) => Math.max(acc, o.z), 0);
              const connId = generateId();
              client.createObject({
                id: connId,
                type: "connector",
                x: obj.x,
                y: obj.y,
                w: 100,
                h: 40,
                z: maxZ + 1,
                text: "",
                sourceId: firstId,
                targetId: obj.id,
                sourceAnchor: "center",
                targetAnchor: "center",
              });
              pendingConnectorSourceRef.current = null;
              propsRef.current.onSelectionChange([connId]);
              propsRef.current.onToolChange("select");
            }
            return;
          }
          if (propsRef.current.tool !== "select") {
            return;
          }
          if (evt.evt.shiftKey) {
            const next = new Set(propsRef.current.selectedIds);
            if (next.has(obj.id)) {
              next.delete(obj.id);
            } else {
              next.add(obj.id);
            }
            propsRef.current.onSelectionChange(Array.from(next));
          } else {
            propsRef.current.onSelectionChange([obj.id]);
          }
          client.setPresence({ selectedIds: [obj.id] });
        });

        group.on("dblclick dbltap", () => {
          if (propsRef.current.readOnly) {
            return;
          }
          const scale = stage.scaleX();
          setEditingObject({
            id: obj.id,
            text: obj.text,
            screenX: obj.x * scale + stage.x(),
            screenY: obj.y * scale + stage.y(),
            width: Math.max(120, obj.w * scale),
            height: Math.max(60, obj.h * scale),
          });
        });

        group.on("dragend", () => {
          if (propsRef.current.readOnly) {
            return;
          }
          const nx = Math.round(group.x());
          const ny = Math.round(group.y());
          const dx = nx - obj.x;
          const dy = ny - obj.y;
          if (dx === 0 && dy === 0) {
            return;
          }
          client.getDoc().transact(() => {
            client.patchObject(obj.id, { x: nx, y: ny });
            if (obj.type === "frame") {
              for (const child of client.getObjects()) {
                if (child.parentId === obj.id) {
                  client.patchObject(child.id, { x: child.x + dx, y: child.y + dy });
                }
              }
            } else {
              const frames = client
                .getObjects()
                .filter((candidate) => candidate.type === "frame" && candidate.id !== obj.id);
              const cx = nx + obj.w / 2;
              const cy = ny + obj.h / 2;
              const enclosing = frames.find(
                (f) => cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h,
              );
              if (enclosing && obj.parentId !== enclosing.id) {
                client.patchObject(obj.id, { parentId: enclosing.id });
              }
            }
          }, client.localOrigin);
        });

        objectsLayer.add(group);
      }

      objectsLayer.batchDraw();
    };

    const renderOverlay = () => {
      const objects = client.getObjects();
      const byId = new Map(objects.map((o) => [o.id, o]));
      const currentSelection = new Set(propsRef.current.selectedIds);

      overlayLayer.destroyChildren();

      if (!propsRef.current.readOnly && currentSelection.size === 1) {
        const selectedId = propsRef.current.selectedIds[0];
        const obj = selectedId ? byId.get(selectedId) : undefined;
        if (obj && obj.type !== "connector") {
          const handle = new Konva.Rect({
            x: obj.x + obj.w - 5,
            y: obj.y + obj.h - 5,
            width: 10,
            height: 10,
            cornerRadius: 3,
            fill: "#1a73e8",
            stroke: "#ffffff",
            strokeWidth: 1.5,
            draggable: true,
          });
          handle.on("dragend", () => {
            const newW = Math.max(40, Math.round(handle.x() + 5 - obj.x));
            const newH = Math.max(30, Math.round(handle.y() + 5 - obj.y));
            client.patchObject(obj.id, { w: newW, h: newH });
          });
          overlayLayer.add(handle);
        }
      }

      const peers: PeerPresence[] = client.getPeers();
      for (const peer of peers) {
        if (peer.selectedIds) {
          for (const sid of peer.selectedIds) {
            const target = byId.get(sid);
            if (target && target.type !== "connector") {
              overlayLayer.add(
                new Konva.Rect({
                  x: target.x - 3,
                  y: target.y - 3,
                  width: target.w + 6,
                  height: target.h + 6,
                  stroke: peer.color ?? "#ec4899",
                  strokeWidth: 1.5,
                  dash: [4, 3],
                  listening: false,
                }),
              );
            }
          }
        }
        if (peer.cursor) {
          const cursorGroup = new Konva.Group({
            x: peer.cursor.x,
            y: peer.cursor.y,
            listening: false,
          });
          cursorGroup.add(
            new Konva.Circle({
              radius: 5,
              fill: peer.color ?? "#ec4899",
            }),
          );
          cursorGroup.add(
            new Konva.Text({
              x: 8,
              y: -6,
              text: peer.name ?? "Peer",
              fontSize: 12,
              fill: peer.color ?? "#ec4899",
            }),
          );
          overlayLayer.add(cursorGroup);
        }
      }

      overlayLayer.batchDraw();
    };

    stage.on("click tap", (evt) => {
      if (evt.target !== stage) {
        return;
      }
      pendingConnectorSourceRef.current = null;
      const currentTool = propsRef.current.tool;
      if (currentTool === "select") {
        propsRef.current.onSelectionChange([]);
        client.setPresence({ selectedIds: [] });
        return;
      }
      if (propsRef.current.readOnly || currentTool === "hand") {
        return;
      }
      const pointer = stage.getPointerPosition();
      if (!pointer) {
        return;
      }
      const scale = stage.scaleX();
      const wx = Math.round((pointer.x - stage.x()) / scale);
      const wy = Math.round((pointer.y - stage.y()) / scale);
      const defaults = OBJECT_DEFAULTS[currentTool];
      const maxZ = client.getObjects().reduce((acc, o) => Math.max(acc, o.z), 0);
      const newId = generateId();
      client.createObject({
        id: newId,
        type: currentTool,
        x: wx,
        y: wy,
        w: currentTool === "connector" ? 160 : defaults.w,
        h: currentTool === "connector" ? 40 : defaults.h,
        z: maxZ + 1,
        text: currentTool === "sticky" ? "New note" : currentTool === "text" ? "Text" : currentTool === "frame" ? "Frame" : "",
      });
      propsRef.current.onSelectionChange([newId]);
      propsRef.current.onToolChange("select");
    });

    stage.on("dragend", (evt) => {
      if (evt.target === stage) {
        renderObjects();
        renderOverlay();
      }
    });

    stage.on("mousemove", () => {
      const now = Date.now();
      if (now - lastCursorSentRef.current < 50) {
        return;
      }
      lastCursorSentRef.current = now;
      const pointer = stage.getPointerPosition();
      if (!pointer) {
        return;
      }
      const scale = stage.scaleX();
      client.setPresence({
        cursor: {
          x: Math.round((pointer.x - stage.x()) / scale),
          y: Math.round((pointer.y - stage.y()) / scale),
        },
      });
    });

    stage.on("wheel", (evt) => {
      evt.evt.preventDefault();
      if (evt.evt.ctrlKey || evt.evt.metaKey) {
        const oldScale = stage.scaleX();
        const pointer = stage.getPointerPosition();
        if (!pointer) {
          return;
        }
        const scaleBy = 1.08;
        const nextScale = Math.min(4, Math.max(0.05, evt.evt.deltaY > 0 ? oldScale / scaleBy : oldScale * scaleBy));
        const mousePointTo = {
          x: (pointer.x - stage.x()) / oldScale,
          y: (pointer.y - stage.y()) / oldScale,
        };
        stage.scale({ x: nextScale, y: nextScale });
        stage.position({
          x: pointer.x - mousePointTo.x * nextScale,
          y: pointer.y - mousePointTo.y * nextScale,
        });
        propsRef.current.onZoomChange?.(nextScale);
      } else {
        stage.position({
          x: stage.x() - evt.evt.deltaX,
          y: stage.y() - evt.evt.deltaY,
        });
      }
      renderObjects();
      renderOverlay();
    });

    renderObjectsRef.current = renderObjects;
    renderOverlayRef.current = renderOverlay;

    const onDocUpdate = () => {
      renderObjects();
      renderOverlay();
    };
    const doc = client.getDoc();
    doc.on("update", onDocUpdate);
    const unsub = client.subscribe(() => {
      renderOverlay();
    });

    renderObjects();
    renderOverlay();

    return () => {
      renderObjectsRef.current = null;
      renderOverlayRef.current = null;
      doc.off("update", onDocUpdate);
      unsub();
      resizeObserver.disconnect();
      stage.destroy();
    };
  }, [client]);

  useEffect(() => {
    if (stageRef.current) {
      stageRef.current.draggable(tool === "hand" || spacePanRef.current);
    }
  }, [tool]);

  useEffect(() => {
    if (props.zoom !== undefined && stageRef.current) {
      const stage = stageRef.current;
      if (Math.abs(stage.scaleX() - props.zoom) > 0.001) {
        stage.scale({ x: props.zoom, y: props.zoom });
        renderObjectsRef.current?.();
        renderOverlayRef.current?.();
      }
    }
  }, [props.zoom]);

  useEffect(() => {
    renderObjectsRef.current?.();
    renderOverlayRef.current?.();
  }, [selectedIds]);

  useEffect(() => {
    const onKeyDown = (evt: KeyboardEvent) => {
      if (editingObject) {
        return;
      }
      const target = evt.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (evt.code === "Space" && !spacePanRef.current) {
        spacePanRef.current = true;
        if (stageRef.current) {
          stageRef.current.draggable(true);
        }
        return;
      }
      const isMod = evt.ctrlKey || evt.metaKey;
      if (isMod && evt.key.toLowerCase() === "z") {
        evt.preventDefault();
        if (!readOnly) {
          if (evt.shiftKey) {
            client.redo();
          } else {
            client.undo();
          }
        }
        return;
      }
      if ((evt.key === "Delete" || evt.key === "Backspace") && !readOnly && selectedIds.length > 0) {
        evt.preventDefault();
        const allObjects = client.getObjects();
        client.getDoc().transact(() => {
          for (const id of selectedIds) {
            const targetObj = allObjects.find((o) => o.id === id);
            if (targetObj?.type === "frame") {
              for (const child of allObjects) {
                if (child.parentId === id) {
                  client.patchObject(child.id, { parentId: undefined });
                }
              }
            }
            client.deleteObject(id);
          }
        }, client.localOrigin);
        onSelectionChange([]);
        return;
      }
      if (isMod && evt.key.toLowerCase() === "c" && selectedIds.length > 0) {
        const objects = client.getObjects();
        clipboardRef.current = objects.filter((o) => selectedIds.includes(o.id));
        return;
      }
      if (isMod && evt.key.toLowerCase() === "v" && !readOnly && clipboardRef.current.length > 0) {
        evt.preventDefault();
        const maxZ = client.getObjects().reduce((acc, o) => Math.max(acc, o.z), 0);
        const createdIds: string[] = [];
        client.getDoc().transact(() => {
          clipboardRef.current.forEach((src, idx) => {
            const newId = generateId();
            createdIds.push(newId);
            client.createObject({
              ...src,
              id: newId,
              x: src.x + 24,
              y: src.y + 24,
              z: maxZ + idx + 1,
            });
          });
        }, client.localOrigin);
        onSelectionChange(createdIds);
      }
    };
    const onKeyUp = (evt: KeyboardEvent) => {
      if (evt.code === "Space" && spacePanRef.current) {
        spacePanRef.current = false;
        if (stageRef.current) {
          stageRef.current.draggable(propsRef.current.tool === "hand");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [client, editingObject, onSelectionChange, readOnly, selectedIds]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background: "transparent" }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      {editingObject && (
        <textarea
          autoFocus
          value={editingObject.text}
          onChange={(e) => setEditingObject({ ...editingObject, text: e.target.value })}
          onBlur={() => {
            client.patchObject(editingObject.id, { text: editingObject.text });
            setEditingObject(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setEditingObject(null);
            } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              client.patchObject(editingObject.id, { text: editingObject.text });
              setEditingObject(null);
            }
          }}
          style={{
            position: "absolute",
            left: `${editingObject.screenX}px`,
            top: `${editingObject.screenY}px`,
            width: `${editingObject.width}px`,
            height: `${editingObject.height}px`,
            padding: "10px",
            border: "2px solid #1a73e8",
            borderRadius: "8px",
            background: "#ffffff",
            boxShadow: "0 4px 12px rgba(60, 64, 67, 0.2)",
            font: "14px Inter, sans-serif",
            resize: "none",
            outline: "none",
            zIndex: 20,
          }}
        />
      )}
    </div>
  );
}
