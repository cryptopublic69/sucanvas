import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const nodeIdSource = await readFile(new URL("../src/canvas/nodeId.ts", import.meta.url), "utf8");
const nodeSearchSource = await readFile(new URL("../src/canvas/nodeSearch.ts", import.meta.url), "utf8");
const canvasNodeSource = await readFile(new URL("../src/CanvasNode.tsx", import.meta.url), "utf8");
const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../src/App.css", import.meta.url), "utf8");

function transpileCjs(source) {
  return ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function loadNodeSearchHelpers() {
  const nodeIdMod = { exports: {} };
  new Function("exports", "module", transpileCjs(nodeIdSource))(nodeIdMod.exports, nodeIdMod);

  const searchMod = { exports: {} };
  const customRequire = (specifier) => {
    if (specifier === "./nodeId") return nodeIdMod.exports;
    if (specifier === "./viewport") return {};
    throw new Error(`Unexpected import in nodeSearch.ts: ${specifier}`);
  };
  new Function("exports", "module", "require", transpileCjs(nodeSearchSource))(
    searchMod.exports,
    searchMod,
    customRequire,
  );
  return searchMod.exports;
}

test("normalizeNodeIdSearchQuery, stripNodeIdPrefix, and findNodesByIdQuery resolve Node IDs accurately", () => {
  const { normalizeNodeIdSearchQuery, stripNodeIdPrefix, findNodesByIdQuery } = loadNodeSearchHelpers();
  const sampleNodes = [
    { id: "node:11111111-aaaa-4bbb-8ccc-000000000001", label: "A" },
    { id: "node:22222222-aaaa-4bbb-8ccc-000000000002", label: "B" },
    { id: "node:custom-scene-alpha", label: "C" },
  ];

  assert.equal(normalizeNodeIdSearchQuery("  `\"node:abc\"`  "), "node:abc");
  assert.equal(normalizeNodeIdSearchQuery("  'node:xyz'  "), "node:xyz");
  assert.equal(stripNodeIdPrefix("NODE:abc-123"), "abc-123");

  // Exact match
  const exact = findNodesByIdQuery(sampleNodes, "node:11111111-aaaa-4bbb-8ccc-000000000001");
  assert.equal(exact.mode, "exact");
  assert.deepEqual(exact.matches.map((n) => n.label), ["A"]);

  // Case-insensitive exact match
  const caseExact = findNodesByIdQuery(sampleNodes, "NODE:CUSTOM-SCENE-ALPHA");
  assert.equal(caseExact.mode, "exact");
  assert.deepEqual(caseExact.matches.map((n) => n.label), ["C"]);

  // Prefix-normalized bare UUID without `node:`
  const bare = findNodesByIdQuery(sampleNodes, "22222222-aaaa-4bbb-8ccc-000000000002");
  assert.equal(bare.mode, "prefix-normalized");
  assert.deepEqual(bare.matches.map((n) => n.label), ["B"]);

  // Partial unique substring
  const partialUnique = findNodesByIdQuery(sampleNodes, "scene-alpha");
  assert.equal(partialUnique.mode, "partial");
  assert.deepEqual(partialUnique.matches.map((n) => n.label), ["C"]);

  // Partial multi-match
  const partialMulti = findNodesByIdQuery(sampleNodes, "aaaa-4bbb");
  assert.equal(partialMulti.mode, "partial");
  assert.deepEqual(partialMulti.matches.map((n) => n.label), ["A", "B"]);

  // Rejects bare prefix, single character, n/a, and unknown IDs
  assert.deepEqual(findNodesByIdQuery(sampleNodes, "node:").matches, []);
  assert.deepEqual(findNodesByIdQuery(sampleNodes, "a").matches, []);
  assert.deepEqual(findNodesByIdQuery(sampleNodes, "n/a").matches, []);
  assert.deepEqual(findNodesByIdQuery(sampleNodes, "node:missing").matches, []);
});

test("computeNodeFocusViewport centers node and clamps zoom within [0.2, 1]", () => {
  const { computeNodeFocusViewport } = loadNodeSearchHelpers();

  const normal = computeNodeFocusViewport({ x: 100, y: 200, width: 320, height: 240 }, 1280, 800);
  assert.equal(normal.centerX, 260);
  assert.equal(normal.centerY, 320);
  assert.equal(normal.zoom, 1);
  assert.deepEqual(normal.viewport, { x: 380, y: 80, zoom: 1 });

  const oversized = computeNodeFocusViewport({ x: 0, y: 0, width: 2000, height: 1500 }, 1280, 800);
  assert.ok(oversized.zoom >= 0.2 && oversized.zoom < 1, `Expected scaled zoom, got ${oversized.zoom}`);
  assert.equal(oversized.centerX, 1000);
  assert.equal(oversized.centerY, 750);
});

test("bottom-left Controls search button, collapsible search bar, SSE sync, and pulse CSS are wired", () => {
  assert.match(canvasNodeSource, /const SHOW_NODE_SEARCH = true;/);
  assert.match(canvasNodeSource, /searchLocated\?: boolean;/);
  assert.match(canvasNodeSource, /\$\{searchLocated \? "is-search-located" : ""\}/);

  // Search button lives inside bottom-left Controls right below the edge visibility toggle.
  assert.match(
    appSource,
    /<Controls position="bottom-left" showInteractive=\{false\}>[\s\S]*?canvas-edge-visibility-toggle[\s\S]*?<\/ControlButton>[\s\S]*?\{SHOW_NODE_SEARCH && \([\s\S]*?canvas-node-search-toggle[\s\S]*?<Search size=\{14\} \/>[\s\S]*?<\/ControlButton>[\s\S]*?<\/Controls>/,
  );
  // Collapsible search form sits beside Controls at bottom-left, not in top-center.
  assert.match(
    appSource,
    /\{SHOW_NODE_SEARCH && nodeSearchOpen && \(\s*<Panel position="bottom-left" className="toolbar-panel node-id-search-panel nodrag nopan">[\s\S]*?className="node-id-search-form"[\s\S]*?type="submit"[\s\S]*?className="node-id-search-submit"/,
  );
  assert.doesNotMatch(appSource, /<Panel position="top-center" className="toolbar-panel">/);

  // Live SSE listener + cleanup wired for canvas://node-locate.
  assert.match(appSource, /unlistenLocate = await listen<CanvasNodeLocateEvent>\("canvas:\/\/node-locate"/);
  assert.match(appSource, /unlistenLocate\?\.\(\);/);

  // Control icon stroke override, light theme, and pulse highlight CSS present.
  assert.match(cssSource, /\.react-flow__controls \.canvas-node-search-toggle svg \{ fill: none !important; \}/);
  assert.match(cssSource, /\.canvas-node\.is-search-located\s*\{[\s\S]*?animation:\s*node-search-locate-pulse/);
  assert.match(cssSource, /:root\[data-theme="light"\] \.canvas-node\.is-search-located/);
  assert.match(cssSource, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.canvas-node\.is-search-located \{ animation: none; \}/);
});
