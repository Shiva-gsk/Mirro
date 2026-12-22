import { createRoot } from "react-dom/client";
import { Arrow, Ellipse, Group, Layer, Line, Rect, Stage, Text as KonvaText } from "react-konva";
import { createBoardFixture } from "../fixture.mjs";
import { runPan } from "../pan.mjs";
import { buildScene } from "../scene.mjs";

const WIDTH = 1280;
const HEIGHT = 800;

function SceneNode({ node }) {
  switch (node.kind) {
    case "rect":
      return (
        <Rect
          x={node.x}
          y={node.y}
          width={node.width}
          height={node.height}
          fill={node.fill}
          stroke={node.stroke}
          strokeWidth={node.strokeWidth}
          cornerRadius={node.cornerRadius}
        />
      );
    case "ellipse":
      return (
        <Ellipse
          x={node.x}
          y={node.y}
          radiusX={node.radiusX}
          radiusY={node.radiusY}
          fill={node.fill}
          stroke={node.stroke}
          strokeWidth={node.strokeWidth}
        />
      );
    case "text":
      return (
        <KonvaText
          x={node.x}
          y={node.y}
          width={node.width}
          height={node.height}
          text={node.text}
          fill={node.fill}
          fontSize={node.fontSize}
          fontFamily={node.fontFamily}
          align={node.align}
          verticalAlign={node.verticalAlign}
          wrap="word"
        />
      );
    case "arrow":
      return (
        <Arrow
          points={node.points}
          stroke={node.stroke}
          strokeWidth={node.strokeWidth}
          fill={node.fill}
          pointerLength={10}
          pointerWidth={10}
        />
      );
    case "line":
      return (
        <Line points={node.points} stroke={node.stroke} strokeWidth={node.strokeWidth} />
      );
    default:
      throw new Error(`Unknown scene node kind: ${node.kind}`);
  }
}

function BenchmarkApp({ scene, onStage }) {
  return (
    <Stage width={WIDTH} height={HEIGHT} ref={onStage}>
      <Layer>
        <Group>
          {scene.map((node) => (
            <SceneNode key={node.key} node={node} />
          ))}
        </Group>
      </Layer>
    </Stage>
  );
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
  const container = document.querySelector("#app");
  const root = createRoot(container);
  root.render(
    <BenchmarkApp
      scene={scene}
      onStage={(node) => {
        if (node) stage = node;
      }}
    />,
  );

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      try {
        if (!stage) throw new Error("React-Konva stage did not mount");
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
