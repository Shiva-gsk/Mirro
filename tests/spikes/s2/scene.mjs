/**
 * Shared primitive scene for the S2 render spike. Both renderers consume the
 * exact same node tree so the comparison isolates renderer overhead.
 */

function styleColor(style, key, fallback) {
  return typeof style?.[key] === "string" ? style[key] : fallback;
}

function resolveAnchor(object, anchor) {
  const w = object.w;
  const h = object.h;
  switch (anchor) {
    case "top":
      return [object.x + w / 2, object.y];
    case "right":
      return [object.x + w, object.y + h / 2];
    case "bottom":
      return [object.x + w / 2, object.y + h];
    case "left":
      return [object.x, object.y + h / 2];
    case "center":
    default:
      return [object.x + w / 2, object.y + h / 2];
  }
}

function connectorPoints(object, byId) {
  const source = object.sourceId ? byId.get(object.sourceId) : undefined;
  const target = object.targetId ? byId.get(object.targetId) : undefined;
  const [startX, startY] = source
    ? resolveAnchor(source, object.sourceAnchor)
    : [object.x, object.y];
  const [endX, endY] = target
    ? resolveAnchor(target, object.targetAnchor)
    : [object.x + object.w, object.y + object.h];
  return [startX, startY, endX, endY];
}

export function buildScene(objects) {
  const sorted = [...objects].sort((a, b) => a.z - b.z || a.id.localeCompare(b.id));
  const byId = new Map(objects.map((object) => [object.id, object]));
  const nodes = [];

  for (const object of sorted) {
    const style = object.style ?? {};
    const fill = styleColor(style, "fill", "#FFFFFF");
    const stroke = styleColor(style, "stroke", "#334155");
    const strokeWidth = style.strokeWidth ?? 1;
    const textColor = styleColor(style, "textColor", "#0F172A");
    const fontSize = style.fontSize ?? 16;
    const fontFamily = style.fontFamily ?? "Inter";

    switch (object.type) {
      case "frame":
        nodes.push({
          key: `${object.id}:rect`,
          kind: "rect",
          x: object.x,
          y: object.y,
          width: object.w,
          height: object.h,
          fill,
          stroke,
          strokeWidth,
          cornerRadius: style.cornerRadius ?? 0,
        });
        nodes.push({
          key: `${object.id}:text`,
          kind: "text",
          x: object.x + 12,
          y: object.y + 10,
          width: Math.max(0, object.w - 24),
          height: Math.max(0, object.h - 20),
          text: object.text ?? "",
          fill: textColor,
          fontSize,
          fontFamily,
          align: "left",
          verticalAlign: "top",
        });
        break;
      case "sticky":
        nodes.push({
          key: `${object.id}:rect`,
          kind: "rect",
          x: object.x,
          y: object.y,
          width: object.w,
          height: object.h,
          fill,
          stroke,
          strokeWidth,
          cornerRadius: style.cornerRadius ?? 0,
        });
        nodes.push({
          key: `${object.id}:text`,
          kind: "text",
          x: object.x + 10,
          y: object.y + 10,
          width: Math.max(0, object.w - 20),
          height: Math.max(0, object.h - 20),
          text: object.text ?? "",
          fill: textColor,
          fontSize,
          fontFamily,
          align: "center",
          verticalAlign: "middle",
        });
        break;
      case "rect":
        nodes.push({
          key: object.id,
          kind: "rect",
          x: object.x,
          y: object.y,
          width: object.w,
          height: object.h,
          fill,
          stroke,
          strokeWidth,
          cornerRadius: style.cornerRadius ?? 0,
        });
        break;
      case "ellipse":
        nodes.push({
          key: object.id,
          kind: "ellipse",
          x: object.x + object.w / 2,
          y: object.y + object.h / 2,
          radiusX: object.w / 2,
          radiusY: object.h / 2,
          fill,
          stroke,
          strokeWidth,
        });
        break;
      case "text":
        nodes.push({
          key: object.id,
          kind: "text",
          x: object.x,
          y: object.y,
          width: object.w,
          height: object.h,
          text: object.text ?? "",
          fill: textColor,
          fontSize,
          fontFamily,
          align: "left",
          verticalAlign: "top",
        });
        break;
      case "connector": {
        const points = connectorPoints(object, byId);
        const arrow = style.endArrow !== false;
        nodes.push({
          key: object.id,
          kind: arrow ? "arrow" : "line",
          points,
          stroke,
          strokeWidth,
          fill: stroke,
        });
        break;
      }
      default:
        throw new Error(`Unknown object type: ${object.type}`);
    }
  }

  return nodes;
}
