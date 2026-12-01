import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../src/App.css", import.meta.url), "utf8");

test("bottom status bar defaults to hidden, persists preference, and toggles above Node ID search", () => {
  assert.match(
    appSource,
    /const \[showStatusBar, setShowStatusBar\] = useState\(\s*\(\) => window\.localStorage\.getItem\("infinite-canvas:show-status-bar"\) === "true",\s*\);/,
  );
  assert.match(
    appSource,
    /window\.localStorage\.setItem\("infinite-canvas:show-status-bar", String\(showStatusBar\)\);/,
  );

  // Order inside bottom-left Controls: edge toggle -> status bar toggle -> Node ID search toggle.
  assert.match(
    appSource,
    /<Controls position="bottom-left" showInteractive=\{false\}>[\s\S]*?className="canvas-edge-visibility-toggle"[\s\S]*?<\/ControlButton>[\s\S]*?className="canvas-status-bar-toggle"[\s\S]*?aria-pressed=\{showStatusBar\}[\s\S]*?<Info size=\{14\} \/>[\s\S]*?<\/ControlButton>[\s\S]*?className="canvas-node-search-toggle"[\s\S]*?<\/Controls>/,
  );

  // Bottom status panel is gated on showStatusBar.
  assert.match(
    appSource,
    /\{showStatusBar && \(\s*<Panel position="bottom-center" className="status-panel">[\s\S]*?<\/Panel>\s*\)\}/,
  );

  // Control icon stroke override and dark/light active styles.
  assert.match(cssSource, /\.react-flow__controls \.canvas-status-bar-toggle svg[\s\S]*?fill:\s*none\s*!important;/);
  assert.match(cssSource, /\.react-flow__controls \.canvas-status-bar-toggle\[aria-pressed="true"\]/);
  assert.match(cssSource, /:root\[data-theme="light"\] \.react-flow__controls \.canvas-status-bar-toggle\[aria-pressed="true"\]/);
});
