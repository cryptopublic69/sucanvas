import { normalizeNodeId } from "./nodeId";
import type { CanvasViewport } from "./viewport";

export type NodeIdSearchMatchMode = "exact" | "prefix-normalized" | "partial";

export interface NodeIdSearchResult<T> {
  matches: T[];
  mode: NodeIdSearchMatchMode;
  normalizedQuery: string;
}

export interface NodeFocusViewportResult {
  centerX: number;
  centerY: number;
  zoom: number;
  viewport: CanvasViewport;
}

export function normalizeNodeIdSearchQuery(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
}

export function stripNodeIdPrefix(id: string): string {
  return id.replace(/^node:/i, "");
}

export function findNodesByIdQuery<T extends { id: string }>(
  nodes: readonly T[],
  rawQuery: string,
): NodeIdSearchResult<T> {
  const normalizedQuery = normalizeNodeIdSearchQuery(rawQuery);
  if (!normalizedQuery || normalizedQuery.toLowerCase() === "n/a") {
    return { matches: [], mode: "exact", normalizedQuery };
  }

  const exact = nodes.filter((node) => normalizeNodeId(node.id) === normalizedQuery);
  if (exact.length > 0) {
    return { matches: exact, mode: "exact", normalizedQuery };
  }

  const lower = normalizedQuery.toLowerCase();
  const caseExact = nodes.filter((node) => normalizeNodeId(node.id).toLowerCase() === lower);
  if (caseExact.length > 0) {
    return { matches: caseExact, mode: "exact", normalizedQuery };
  }

  const bare = stripNodeIdPrefix(lower);
  if (bare.length > 0) {
    const prefixNormalized = nodes.filter(
      (node) => stripNodeIdPrefix(normalizeNodeId(node.id).toLowerCase()) === bare,
    );
    if (prefixNormalized.length > 0) {
      return { matches: prefixNormalized, mode: "prefix-normalized", normalizedQuery };
    }
  }

  if (bare.length >= 2) {
    const partial = nodes.filter((node) => {
      const candidateLower = normalizeNodeId(node.id).toLowerCase();
      return (
        candidateLower.includes(lower)
        || stripNodeIdPrefix(candidateLower).includes(bare)
      );
    });
    if (partial.length > 0) {
      return { matches: partial, mode: "partial", normalizedQuery };
    }
  }

  return { matches: [], mode: "exact", normalizedQuery };
}

export function computeNodeFocusViewport(
  node: { x: number; y: number; width: number; height: number },
  viewportWidth: number,
  viewportHeight: number,
): NodeFocusViewportResult {
  const safeW = Math.max(node.width, 1);
  const safeH = Math.max(node.height, 1);
  const centerX = node.x + safeW / 2;
  const centerY = node.y + safeH / 2;
  const fitZoom = Math.min(
    Math.max(viewportWidth - 160, 240) / safeW,
    Math.max(viewportHeight - 180, 240) / safeH,
  );
  const zoom = Math.max(0.2, Math.min(1, fitZoom));
  const viewport: CanvasViewport = {
    x: viewportWidth / 2 - centerX * zoom,
    y: viewportHeight / 2 - centerY * zoom,
    zoom,
  };
  return { centerX, centerY, zoom, viewport };
}
