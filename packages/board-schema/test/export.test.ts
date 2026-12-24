import { describe, expect, it } from "vitest";
import { BOARD_TEMPLATES, objectsToSvg } from "../src/index.js";

describe("board-schema export and templates", () => {
  it("renders valid SVG from board objects and escapes XML", () => {
    const svg = objectsToSvg([
      {
        id: "obj_11111111",
        type: "sticky",
        x: 50,
        y: 60,
        w: 200,
        h: 160,
        z: 1,
        text: "A & B <test>",
      },
    ]);
    expect(svg).toContain("<svg");
    expect(svg).toContain("A &amp; B &lt;test&gt;");
    expect(svg).toContain("</svg>");
  });

  it("exposes retro and user_journey templates", () => {
    expect(BOARD_TEMPLATES.retro.objects.length).toBeGreaterThanOrEqual(6);
    expect(BOARD_TEMPLATES.user_journey.objects.length).toBeGreaterThanOrEqual(6);
  });
});
