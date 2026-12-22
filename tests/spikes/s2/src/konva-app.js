import Konva from "konva";
import { createBoardFixture } from "../fixture.mjs";
import { runPan } from "../pan.mjs";
import { buildScene } from "../scene.mjs";

const WIDTH = 1280;
const HEIGHT = 800;

function createNode(node) {
  switch (node.kind) {
    case "rect":
      return new Konva.Rect({
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        fill: node.fill,
        stroke: node.stroke,
        strokeWidth: node.strokeWidth,
        cornerRadius: node.cornerRadius,
      });
    case "ellipse":
      return new Konva.Ellipse({
        x: node.x,
        y: node.y,
        radiusX: node.radiusX,
        radiusY: node.radiusY,
        fill: node.fill,
        stroke: node.stroke,
        strokeWidth: node.strokeWidth,
      });
    case "text":
      return new Konva.Text({
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        text: node.text,
        fill: node.fill,
        fontSize: node.fontSize,
        fontFamily: node.fontFamily,
        align: node.align,
        verticalAlign: node.verticalAlign,
        wrap: "word",
      });
    case "arrow":
      return new Konva.Arrow({
        points: node.points,
        stroke: node.stroke,
        strokeWidth: node.strokeWidth,
        fill: node.fill,
        pointerLength: 10,
        pointerWidth: 10,
      });
    case "line":
      return new Konva.Line({
        points: node.points,
        stroke: node.stroke,
        strokeWidth: node.strokeWidth,
      });
    default:
      throw new Error(`Unknown scene node kind: ${node.kind}`);
  }
}

let resolveReady;
let rejectReady;
const ready = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});

const stats = {};
let stage = null;
window.__spike = {
  ready,
  stats,
  runPan: () => runPan(() => stage),
};

try {
  const fixtureStart = performance.now();
  const objects = createBoardFixture(2000);
  stats.fixtureMs = performance.now() - fixtureStart;
  const scene = buildScene(objects);
  stats.nodeCount = scene.length;

  const mountStart = performance.now();
  stage = new Konva.Stage({
    container: document.querySelector("#app"),
    width: WIDTH,
    height: HEIGHT,
  });
  const layer = new Konva.Layer();
  const group = new Konva.Group();
  for (const node of scene) {
    group.add(createNode(node));
  }
  layer.add(group);
  stage.add(layer);
  stage.draw();

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      try {
        stats.mountMs = performance.now() - mountStart;
        stats.objectCount = objects.length;
        stats.navToReadyMs = performance.now();
        resolveReady(stats);
      } catch (error) {
        rejectReady(error);
      }
    });
  });
} catch (error) {
  rejectReady(error);
}
