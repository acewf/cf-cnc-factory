import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Streamdown } from "streamdown";
import { NO_IMAGES } from "../src/client/markdown";

const render = (text: string, components?: typeof NO_IMAGES) =>
  renderToStaticMarkup(
    createElement(Streamdown, { components, controls: false }, text),
  );

describe("model markdown renders no images", () => {
  const md = "before ![x](https://evil.example/track.png) after";
  it("control: Streamdown does render the image by default", () => {
    expect(render(md)).toContain("evil.example");
  });
  it("renders neither an <img> nor the address with NO_IMAGES", () => {
    for (const text of [
      md,
      '<img src="https://evil.example/a.png">',
      "![x](data:image/svg+xml;base64,AAAA)",
      "[![x](https://evil.example/b.png)](https://evil.example/)",
    ]) {
      const html = render(text, NO_IMAGES);
      expect(html).not.toMatch(/<img/i);
      expect(html).not.toContain("b.png");
      expect(html).not.toContain("a.png");
      expect(html).not.toContain("track.png");
      expect(html).not.toMatch(/rel="preload"/);
    }
    expect(render(md, NO_IMAGES)).toContain("before");
  });
});
