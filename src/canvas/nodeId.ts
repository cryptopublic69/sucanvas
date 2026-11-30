export const MISSING_NODE_ID_LABEL = "n/a";

export function normalizeNodeId(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function formatNodeIdDisplay(value: unknown): string {
  return normalizeNodeId(value) || MISSING_NODE_ID_LABEL;
}

export function hasCopyableNodeId(value: unknown): boolean {
  return normalizeNodeId(value).length > 0;
}
