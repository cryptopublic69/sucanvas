import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const nodeIdSource = await readFile(new URL("../src/canvas/nodeId.ts", import.meta.url), "utf8");
const canvasNodeSource = await readFile(new URL("../src/CanvasNode.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../src/App.css", import.meta.url), "utf8");

function loadNodeIdHelpers() {
  const compiled = ts.transpileModule(nodeIdSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function("exports", "module", compiled);
  fn(mod.exports, mod);
  return mod.exports;
}

test("nodeId helpers normalize valid IDs and fall back to n/a when missing", () => {
  const { MISSING_NODE_ID_LABEL, normalizeNodeId, formatNodeIdDisplay, hasCopyableNodeId } = loadNodeIdHelpers();

  assert.equal(MISSING_NODE_ID_LABEL, "n/a");
  assert.equal(normalizeNodeId("  node:abc-123  "), "node:abc-123");
  assert.equal(normalizeNodeId(""), "");
  assert.equal(normalizeNodeId(null), "");
  assert.equal(normalizeNodeId(undefined), "");

  assert.equal(formatNodeIdDisplay("node:abc-123"), "node:abc-123");
  assert.equal(formatNodeIdDisplay("  node:xyz  "), "node:xyz");
  assert.equal(formatNodeIdDisplay(""), "n/a");
  assert.equal(formatNodeIdDisplay("   "), "n/a");
  assert.equal(formatNodeIdDisplay(null), "n/a");
  assert.equal(formatNodeIdDisplay(undefined), "n/a");

  assert.equal(hasCopyableNodeId("node:abc-123"), true);
  assert.equal(hasCopyableNodeId("   "), false);
  assert.equal(hasCopyableNodeId(null), false);
});

test("CanvasNode renders node ID first with copy button across header and footer info panels", () => {
  assert.match(canvasNodeSource, /import\s*\{\s*copyCanvasIdText\s*\}\s*from\s*"\.\/canvas\/CanvasIdBadge"/);
  assert.match(canvasNodeSource, /const hasHeaderNodeInfoButton = isVideoGeneration \|\| isImageGeneration;/);
  assert.match(canvasNodeSource, /const nodeIdSummaryRow = \(/);
  assert.match(canvasNodeSource, /nodeIdSummaryRow[\s\S]*data-readonly-allow=""[\s\S]*void copyNodeId\(\)/);

  // Every summary panel (standardNodeInfoPanel, generated-video, generated-image) mounts nodeIdSummaryRow first.
  const summaryMatches = [...canvasNodeSource.matchAll(/<section className="generated-video-info-summary">\s*\{nodeIdSummaryRow\}/g)];
  assert.equal(summaryMatches.length, 3, "Expected nodeIdSummaryRow first in standard, generated-video, and generated-image info panels");

  // Generator nodes render the info button in the top-right node-header; other non-generated nodes use node-footer.
  assert.match(canvasNodeSource, /\{hasHeaderNodeInfoButton && \([\s\S]*?node-header-info-button[\s\S]*?data-readonly-allow=""[\s\S]*?\{standardNodeInfoPanel\}/);
  assert.match(canvasNodeSource, /\{!hasHeaderNodeInfoButton && \(\s*<div className="generated-video-actions"[\s\S]*?\{standardNodeInfoPanel\}/);
  assert.match(canvasNodeSource, /const preferredTop = hasHeaderNodeInfoButton\s*\?\s*\(nodeBounds\?\.top \?\? buttonBounds\.top\)/);

  // Info icon is no longer gated on snapshot, generatedImageUrl, or isImage-only.
  assert.doesNotMatch(canvasNodeSource, /\{generatedVideoSnapshot && \(\s*<div ref=\{generatedInfoRef\}/);
  assert.doesNotMatch(canvasNodeSource, /\{generatedImageUrl && \(\s*<div ref=\{generatedInfoRef\}/);
  assert.doesNotMatch(canvasNodeSource, /\{isImage && \(\s*<div className="generated-video-actions"/);

  // Light-theme overrides preserve contrast on header and footer info buttons.
  assert.match(cssSource, /:root\[data-theme="light"\]\s+\.generated-video-actions\s+\.generated-video-info-button/);
  assert.match(cssSource, /:root\[data-theme="light"\]\s+\.node-header-info-button\.is-active/);
  assert.match(cssSource, /\.node-info-id-value\s*\{[^}]*user-select:\s*text/);
});
