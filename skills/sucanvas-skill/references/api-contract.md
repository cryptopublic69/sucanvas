# SuCanvas Web Agent API (`/v1/agent/*`)

All endpoints require `Authorization: Bearer <token>` (from SuCanvas Web `data/web-integration-token`). Requests do not require cookies or browser `Origin` headers. Built for unified SuCanvas canvas automation across MiniMax H3 video, external Seedance 2.0/2.5 video platforms, and future image/media generation workflows.

## Endpoints

### 1. Discover capabilities, presets & external providers
`GET /v1/agent/capabilities`

Returns:
- `features`: `{ assetReplace: true, nodeReplace: true, nodeDelete: true, edgeMutations: true, nodePatch: true, nodeLookup: true, nodeLocate: true, nodeDownload: true, promptVersionControl: true }` (use for capability detection before invoking canvas mutation, node lookup, node download, prompt version control, or live UI locate commands)
- `kinds`: `["h3-video", "external-video"]`
- `channels.local`: `{ configured, inputDirectoryConfigured, outputDirectoryConfigured, defaultSampler, defaultScheduler, samplerOptions, schedulerOptions }`
- `channels.colab`: `{ configured, reachable, available, effectiveProfile, label, diffusionModelName, allowedLoras, defaultSampler, defaultScheduler, samplerOptions, schedulerOptions, error }` (`allowedLoras` dynamically reflects startup-pulled LoRAs reported by Colab `sucanvas_colab_profile.json`)
- `channels.jimeng-cn` / `channels.dreamina-jp` / `channels.libtv` / `channels.lovart`: `{ label, installed, loggedIn, ready, statusText, error, defaultModelId, modelIds }`
- `externalProviders`: full `ProviderStatusSnapshot[]` array including each provider's `models[]` (`id`, `label`, `series`, `resolutions`, `defaultResolution`, `minDuration`, `maxDuration`, `defaultDuration`, `aspectRatios`, `modes`, `supportsAudioToggle`, `maxImages`, `maxVideos`, `maxAudios`, `maxPromptLength`)
- `workflows`: active `video-generation` modules (`id`, `name`, `variant`, `revision`, `isDefault`, `defaultDiffusionModelName`)
- `presets.local`: `{ defaultPresetId, items: [{ id, name, isDefault, summary }] }`
- `presets.colab.dasiwa` / `presets.colab.cobijada` / `presets.colab.triprism_turbofusion`: `{ defaultPresetId, items: [...] }`

### 2. List & create canvases
- `GET /v1/agent/canvases?query=<keyword>&includeFolders=true|false`
- `POST /v1/agent/canvases`
  - Body: `{ "name": "Canvas Name", "shared": false, "requestId": "stable-id" }`
  - Returns `201 Created` (or `200 OK` on idempotent retry) with `{ ok, created, canvas }`.

### 3. Inspect canvas nodes & direct node lookup
- `GET /v1/agent/nodes/{nodeId}`: resolves any node across all canvases by its copied `node:...` ID without requiring `canvasId`.
- `GET /v1/agent/canvases/{canvasId}/nodes/{nodeId}`: resolves a specific node inside `canvasId` (`404` if not in that canvas).
  - Both single-node endpoints reject empty or `"n/a"` IDs with `400 Bad Request` and missing nodes with `404 Not Found`.
  - Both return `200 OK` `{ ok, canvasId, canvas, node, incomingEdges, outgoingEdges, relatedNodes }` (where `relatedNodes` contains summarized immediate neighbor nodes plus `sourceGeneratorId` if present; for `text` nodes, `node` also includes full `promptVersions[]`).
- `POST /v1/agent/nodes/{nodeId}/locate` and `POST /v1/agent/canvases/{canvasId}/nodes/{nodeId}/locate`:
  - Body (optional JSON): `{ "openCanvas": true }` (`openCanvas` defaults to `true`; empty POST body is accepted).
  - Matches exact `nodeId`, case-insensitive ID, bare ID without the `node:` prefix, or a unique partial ID substring (>= 4 chars; returns `409 Conflict` with `{ error, candidates }` if multiple nodes match, `400` on empty/`"n/a"`, `404` if missing).
  - Broadcasts `canvas://node-locate` over SSE (`canvasId`, `nodeId`, `query`, `title`, `kind`, `openCanvas`, `ancestors`, `source: "agent"`, `requestedAt`) to authorized viewers so the open SuCanvas Web UI mirrors the local Node ID search bar — jumping to the target canvas/subcanvas when needed, centering the viewport on the node, selecting it, and pulsing its highlight ring.
  - Returns `200 OK` `{ ok, located, broadcast, event, canvasId, canvas, ancestors, openCanvas, node }`.
- `GET /v1/agent/canvases/{canvasId}/nodes?kind=<optional-kind>&nodeId=<optional-node-id>&includeVersions=true|false`:
  - Returns `{ ok, canvas, nodes, edges }`:
  - Every summarized node includes `id`, `canvasId`, `kind`, `title`, `x`, `y`, `width`, `height`, `status`, `incomingNodeIds` (ordered by `edges.created_at ASC`), and `outgoingNodeIds`.
  - `text` nodes also include `contentType`, active `text`, `information`, `activeVersionId`, `activeVersionLabel`, `bestVersionId`, `bestVersionLabel`, `versionCount`, `versionLabels`, `generationOptions`, `durationOverrideSeconds`, `durationSeconds`, `referenceSelection`, and (when `includeVersions=true`, `nodeId` filter is set, or via single-node `GET`) full `promptVersions[]` (`{ id, label, title, text, information, createdAt, source, generationOptions, durationOverrideSeconds, durationSeconds, referenceSelection, isActive, isBest }`).
  - `video-generation` nodes also include `workflowModuleId`, `generationMode`, `generationChannel`, `presetId`, `presetName`, `aspectRatio`, `durationSeconds`, `samplerName`, `scheduler`.
  - Media, generated, and folder nodes (`image`, `audio`, `video`, `generated-image`, `generated-video`, `folder`, etc.) also include `originalName`, `assetPath`, `videoUrl`, `sourceGeneratorId`, `materialNote`, `childCanvasId`, `externalProvider`, `externalModelId`, `externalModelLabel`, `costCredits`, `generationPlaceholder`, plus **`downloadUrl`** (`"/v1/agent/nodes/<nodeId>/asset"` when the node is a ready downloadable media asset, otherwise `null` for non-media nodes, placeholders, queued/running/failed nodes, or missing sources).

### 4. Upload reference assets
`POST /v1/agent/assets` (`multipart/form-data`)
- `file` (required): image (`png/jpg/jpeg/webp/gif/bmp/avif`), audio (`mp3/wav/flac/m4a/aac/ogg`), or video (`mp4/mov/webm/mkv/avi`).
- `canvasId` (required if `createNode=true`).
- `createNode` (`"true"` | `"false"`, default `"false"`). Always pass `"true"` when referencing uploaded assets in `submit` (CLI rejects raw `assetRef` values to avoid unlinked generators); when `"true"`, automatically top-aligns (`y`) the created media node with the target scene row (or to the left of `anchorNodeId`) and returns `node.id` (`node:...`).
- `anchorNodeId` (optional): existing `text` / `video-generation` / reference node ID whose row top edge (`y`) this uploaded reference node should align with.
- Returns `201 Created` with `{ ok, assetRef, mediaKind, filename, node? }`.

### 5. Submit async H3 or external Seedance video job
`POST /v1/agent/jobs`

Key fields:
- `requestId`: stable idempotency ID. Retrying with the same `requestId` returns `200 OK` (`deduplicated: true`) and the original `job` without re-queuing.
- `kind`: `"h3-video"` (default for `local`/`colab`) or `"external-video"` (default when `channel` is one of the 4 external providers).
- Target canvas (exactly one):
  - `canvasId`: existing canvas or folder subcanvas ID (users can copy this from the `i` badge in the UI).
  - `createCanvas`: `{ "name": "...", "shared": false }`.
- Entry mode:
  - `mode: "standalone"` (default when `sourceNodeId` omitted): requires `prompt`; optional `title`, `information`, `createPromptNode` (default `true`), `images` / `audios` / `videos` (prefer `node:...` / `{ nodeId: "node:...", role }` created via `upload --create-node`; `sucanvas.py` enforces `node:` IDs, while the HTTP API also auto-links/creates top-aligned media nodes + `input` edges if a raw `assetRef` is supplied). Places new prompt & `video-generation` nodes column-aligned below existing ones.
  - `mode: "node"` (inferred when `sourceNodeId` is set): `sourceNodeId` points to an existing `text` or `video-generation` node in `canvasId`.
  - `promptVersion` (optional in `mode: "node"`, aliases `promptVersionId` / `promptVersionLabel`): selects a specific historical version on the target `text` node by version ID, label (e.g. `"v7"`, case-insensitive), or bare number (`"7"`). Reads that version's `text`, `information`, `referenceSelection`, and `durationSeconds`, and activates it on the `text` node unless `promptVersionAction: "none"`.
  - `promptVersionAction` (used in `mode: "node"`, default `"append"`): `"append"` automatically appends `v2`/`v3` in the target `text` node's `promptVersions` and activates it when `prompt`/`information` changes; `"overwrite"` updates the selected/active version in place; `"none"` keeps `promptVersions` and `activePromptVersionId` unchanged.
- Channel & options:
  - `channel`: `"local"` (default), `"colab"`, `"jimeng-cn"`, `"dreamina-jp"`, `"libtv"`, or `"lovart"`.
  - For H3 (`local` / `colab`): `preset` (exact name or ID from `capabilities`; default to the `isDefault: true` preset unless explicitly overridden). Note: in `mode: "node"`, always send `preset` explicitly when switching presets (`sucanvas.py submit` auto-populates the local default preset unless `--keep-node-preset` is passed); also note a known server edge case where stale generator-node parameters may take precedence in ComfyUI even when `job.presetName` reports otherwise — verify downloaded MP4s with `ffprobe` (`sucanvas.py download` checks this automatically). Supported options: `durationSeconds` (2..15), `aspectRatio` (`16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `1:1`), `seedMode` (`random`|`fixed`), `seed`, `refImageSize` (`match`|`max`), `workflowModuleId`, `samplerName` (`--sampler`), `scheduler` (`--scheduler`), `colabSampler`, `colabScheduler`, `secondarySamplingEnabled`.
  - For external platforms (`jimeng-cn` / `dreamina-jp` / `libtv` / `lovart`): `preset` is not required; optional `modelId` (from `externalProviders[].models[].id`), `resolution`, `externalMode` (e.g. `auto`, `t2v`, `first_last_frame`, `m2v`, `text2video`, `singleImage2video`, `frames2video`, `image2video`, `mixed2video`), `enableSound` (`true`/`false`, default `true`), `durationSeconds` (clamped to model bounds, e.g. 4..15 or 4..30), `aspectRatio`. Prompt length & media counts are validated upfront before mutating canvas nodes, and credits/quotes are auto-confirmed on the server.

Returns `202 Accepted` immediately with `{ ok, canvasCreated, deduplicated, job }` (including `promptNodeId`, `promptVersionId`, `promptVersionLabel`, `generatorNodeId`, `placeholderNodeId`; plus `externalJobId`, `externalProvider`, `externalProviderLabel`, `externalModelId`, `externalModelLabel`, `stageMessage`, `costCredits`, `quoteSummary` for external channels). The server creates placeholder canvas nodes immediately, runs ComfyUI or the external provider CLI in the background, and automatically updates the canvas placeholder into playable `generated-video` nodes + SSE events even if the caller disconnects.

### 6. Poll, cancel, and download outputs or node media assets
- `GET /v1/agent/jobs/{jobId}`: returns `{ ok, job }` (`status`: `queued` | `running` | `succeeded` | `failed` | `cancelled`; external jobs also report live `stageMessage` and `costCredits`; ComfyUI jobs also include `presetId`, `presetName`, `durationSeconds`, `aspectRatio`, `effectiveMegapixels`, `effectiveSteps`, `effectiveDiffusionModel`). Reconciles orphaned jobs automatically.
- `POST /v1/agent/jobs/{jobId}/cancel`: cancels the ComfyUI prompt or external provider job and marks the canvas placeholder `cancelled`.
- `GET /v1/agent/jobs/{jobId}/outputs/{index}`: streams the generated video file with `Content-Disposition`.
- `GET / HEAD /v1/agent/nodes/{nodeId}/asset?disposition=attachment|inline` and `GET / HEAD /v1/agent/canvases/{canvasId}/nodes/{nodeId}/asset?disposition=attachment|inline`:
  - Bearer-authenticated streaming download for any ready canvas media node (`generated-video`, `video`, `generated-image`, `image`, `audio`, `generated-audio`) even when created in the web UI without an Agent `jobId` (e.g., manual high-step reruns, Topaz Starlight upscales with Windows `\` or `/` subfolders, or uploaded reference media).
  - Supports `?disposition=attachment|inline` (default `attachment`, preserving `originalName` with RFC 5987 UTF-8 filename), `HEAD` (`200 OK` + `Content-Length`), and `Range` requests (`206 Partial Content` + `Content-Range`, `Accept-Ranges: bytes`, `416` if unsatisfiable).
  - Resolves `assetPath` (`sucanvas-output://`, `sucanvas-input://`, `sucanvas://colab-outputs/...`, `sucanvas://provider-outputs/...`, `/api/resource?resource=...`) or legacy `videoUrl`/`/api/comfy/view` query paths with strict canonical `realpath` containment against configured media roots; never opens `/api/comfy/view` to Bearer auth.
  - Errors: `400` on invalid `nodeId` (`n/a`), non-media node `kind`, or invalid `disposition`; `401` on missing/invalid Bearer token; `403` on path traversal / symlink escape outside media roots; `404` on missing node, canvas mismatch, or missing file; `409` on `generationPlaceholder: true` or `queued`/`running`/`pending`/`failed`/`cancelled` states.

### 7. Replace media asset in place (symmetrical `PUT` / `POST` on `/asset`)
`PUT /v1/agent/canvases/{canvasId}/nodes/{nodeId}/asset` (also accepts `POST`) (`multipart/form-data`)
- `file` (required): replacement media file matching the existing node's kind (`image`, `audio`, or `video`; mismatched kinds return `400`).
- `title` (optional): updates node title when non-empty.
- Preserves `node.id`, canvas `(x, y)` coordinates, and all incoming/outgoing `edges` & order 100%, clears stale preview/thumbnail metadata, touches `canvas.updatedAt`, and broadcasts `canvas://node-updated`.
- Returns `200 OK` `{ ok, node, assetRef, previousAssetPath, affectedTargetNodeIds }`.

### 8. Replace node & rebind outgoing edges atomically
`POST /v1/agent/canvases/{canvasId}/nodes/{nodeId}/replace`
- Body: `{ "targetNodeId": "node:...", "deleteOld": false, "preservePosition": false, "force": false }`
- Rebinds all outgoing edges from `{nodeId}` to `targetNodeId` in place (`UPDATE edges SET source_node_id`), strictly preserving original `created_at` slot ordering (deduplicating against already-existing edges while keeping the earlier slot), migrates hidden node references (`text.referenceSelection`, `promptVersions[].referenceSelection`, `promptVersions[].derivedFrom`, `mediaInputOrder`, `textInputOrder`, `activeTextInputId`, `frameRoles`, `sourceGeneratorId`), optionally moves `targetNodeId` to the old `(x, y)` coordinates, and optionally deletes `{nodeId}`.
- Active-job protection: when `deleteOld=true` and `force=false`, returns `409 Conflict` with `{ error, blockingJobIds }` if `{nodeId}` is referenced by `queued` or `running` jobs/placeholders.
- Emits `canvas://edge-deleted`, `canvas://edge-updated`, `canvas://node-updated`, and `canvas://node-deleted`.
- Returns `200 OK` `{ ok, replacedNodeId, targetNodeId, updatedEdgeIds, deletedEdgeIds, affectedTargetNodeIds, updatedReferenceNodeIds, deletedOld }`.

### 9. Delete node & clean dangling references
`DELETE /v1/agent/canvases/{canvasId}/nodes/{nodeId}?force=false`
- Cascades incident edges, strips dangling node references from `referenceSelection` / `mediaInputOrder` / `textInputOrder` / `activeTextInputId` / `frameRoles`, touches `canvas.updatedAt`, and broadcasts `canvas://edge-deleted`, `canvas://node-updated`, and `canvas://node-deleted`.
- Returns `409 Conflict` with `blockingJobIds` if referenced by active `queued`/`running` jobs unless `force=true`. Rejects deleting `folder` nodes (`400`).
- Returns `200 OK` `{ ok, deletedNodeId, deletedEdgeIds }`.

### 10. Update node metadata, coordinates, prompt versions & generator parameters
`PATCH /v1/agent/canvases/{canvasId}/nodes/{nodeId}`
- Body (optional fields):
  - Common: `{ "title": "...", "x": 120, "y": 3040 }`
  - `text` prompt version controls (without triggering generation):
    - `activePromptVersion` (aliases `activeVersion`, `activePromptVersionId`): `"v7"`, `"7"`, or exact version ID — switches `activePromptVersionId`, syncs top-level `text`/`information`/`referenceSelection`, clears stale `manualSavedPromptContent`, and (when `syncDownstreamDuration` is not `false`) syncs connected active downstream `video-generation` node `generationDuration` to that version's `durationSeconds` if within bounds.
    - `bestPromptVersion` (aliases `bestVersion`, `bestPromptVersionId`): marks a version as `bestPromptVersionId` (starred); pass `""` or `clearBestPromptVersion: true` to clear.
    - `durationSeconds` (`2..30`): updates active version's `generationOptions.durationSeconds` (clearing stale `durationOverrideSeconds`) and syncs downstream generator duration when `syncDownstreamDuration` is not `false`.
    - `syncDownstreamDuration` (default `true`): set `false` to update the `text` node without modifying downstream `video-generation` duration.
  - `video-generation` parameter controls (without triggering generation):
    - `durationSeconds` (`2..15` local/colab, model bounds on external channels), `aspectRatio`, `seedMode` (`"random"` | `"fixed"`), `seed`, `samplerName` (aliases `sampler`, `colabSampler`), `scheduler` (alias `colabScheduler`) for local/Colab H3 nodes.
- Touches `canvas.updatedAt`, broadcasts `canvas://node-updated` (for the target node and any synced downstream generator nodes), and returns `200 OK` `{ ok, node, summary, syncedGeneratorNodeIds }`.

### 11. Edge mutations & ordered generation inputs
- `POST /v1/agent/canvases/{canvasId}/edges`
  - Body: `{ "sourceNodeId": "node:...", "targetNodeId": "node:...", "kind": "input", "metadata": {} }`
  - Rejects cross-canvas (`400`/`404`) and self-loop (`400`) edges; idempotent on duplicates (`200 OK` `{ ok, created: false, edge }`, vs `201 Created` when newly created). Emits `canvas://edge-created` (+ `canvas://node-updated` if target input order synced).
- `DELETE /v1/agent/canvases/{canvasId}/edges/{edgeId}`
  - Deletes the edge (`404` if not in `canvasId`, `409` if protected generation output edge), updates `canvas.updatedAt` & target input order, emits `canvas://edge-deleted` (+ `canvas://node-updated`), returns `200 OK` `{ ok, deletedEdgeId }`.
- `PUT /v1/agent/canvases/{canvasId}/nodes/{nodeId}/inputs`
  - Body: `{ "inputNodeIds": ["node:img1", "node:img2"], "preserveTextInputs": true }`
  - Replaces incoming `input` edges in exact requested order (preserving connected `text` edges when `preserveTextInputs: true`), updates `mediaInputOrder` (and `frameRoles` cleanup), touches `canvas.updatedAt`, emits `canvas://edge-deleted`, `canvas://edge-created`, and `canvas://node-updated`.
  - Returns `200 OK` `{ ok, nodeId, inputNodeIds, incomingNodeIds, deletedEdgeIds, edges }`.
