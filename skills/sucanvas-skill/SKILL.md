---
name: sucanvas-skill
description: Automate SuCanvas Web canvases via its Bearer-authenticated /v1/agent/* API — inspect canvases or directly target nodes by copied node ID, upload top-aligned reference assets, replace/delete/rewire canvas nodes & ordered media inputs, submit/monitor/download/cancel MiniMax H3 (local/Colab) and external Seedance 2.0/2.5 (jimeng-cn, dreamina-jp, libtv, lovart) video jobs.
---

# SuCanvas Skill

Drive SuCanvas Web automation through the bundled zero-dependency CLI (`scripts/sucanvas.py`) so assets and generated outputs land directly as playable, top-aligned nodes inside SuCanvas Web canvases and can also be downloaded locally.

Read [references/api-contract.md](references/api-contract.md) for full endpoint and field semantics.

## Configuration

Never hardcode URLs or Bearer tokens inside prompts, scripts, or replies. The CLI resolves configuration in this order:
1. Explicit CLI flags (`--base-url`, `--token`, `--download-dir`, `--insecure`)
2. Environment variables (`SUCANVAS_BASE_URL`, `SUCANVAS_TOKEN`, `SUCANVAS_DOWNLOAD_DIR`, `SUCANVAS_INSECURE`)
3. Local config file (`~/.config/sucanvas/config.json`, falling back to legacy `~/.config/sucanvas-h3/config.json`, or `SUCANVAS_CONFIG`)

Initialize once if not yet configured:

```bash
python3 scripts/sucanvas.py config init --base-url "https://your-sucanvas-host" --token "<bearer-token>"
```

Verify active config (token is masked):

```bash
python3 scripts/sucanvas.py config show
```

## Standard Workflow

### 1. Discover channels, workflows, presets, and external models
Always query capabilities before submitting if the exact preset name, Colab readiness, or external provider status/model IDs are uncertain:

```bash
python3 scripts/sucanvas.py capabilities
```

- For `local` / `colab` (MiniMax H3): **always use the server default preset** (`isDefault: true` / `defaultPresetId` from `capabilities`, e.g., `Cobijada快速预览(Pika)`) unless the user explicitly asks for a different preset. Never guess preset names or silently upgrade to another preset — pass the exact `name` or `id` returned under `presets.local.items` or `presets.colab.<profile>.items`.
- On `--channel local`, `sucanvas.py submit` automatically queries `capabilities` and injects the default `isDefault: true` preset when `--preset` is omitted (so node iterations do not silently fall back to stale preset metadata without reporting it). Pass `--keep-node-preset` only when explicitly intending to retain an existing node's prior non-default preset.
- For the 4 external Seedance platforms (`jimeng-cn`, `dreamina-jp`, `libtv`, `lovart`): inspect `externalProviders` (and `channels.<id>`) to verify `ready: true` (`installed` & `loggedIn`), exact `models[].id`, supported `resolutions`, `minDuration`..`maxDuration`, `modes`, media limits (`maxImages`, `maxVideos`, `maxAudios`), and `maxPromptLength` (Seedance 2.0 on Jimeng/Dreamina is capped at 4,000 chars vs 15,000 chars on Seedance 2.5). Do **not** pass `--preset` on external channels; use `--model`, `--resolution`, `--provider-mode`, `--duration`, `--aspect-ratio`, and `--sound` / `--no-sound`. External jobs are auto-confirmed on the server and automatically record `costCredits` on completion.

### 2. Locate the target canvas or node directly
- **Direct Node Targeting by Copied Node ID (preferred when user gives a node ID)**:
  - Every node in SuCanvas displays its `node:...` ID as the **first item** inside its `i` info panel with a one-click copy button (`n/a` only if missing): in the **top-right corner** on `video-generation` / `image-generation` nodes, and in the **bottom-right corner** on imported/generated media, text, note, and folder nodes.
  - When the user pastes a node ID (`node:...`) copied from a node's `i` icon, immediately inspect it directly instead of scanning all canvases or dumping all nodes:
    ```bash
    python3 scripts/sucanvas.py node --node-id "<nodeId>"
    ```
  - `node` returns `{ ok, canvasId, canvas, node, incomingEdges, outgoingEdges, relatedNodes }` so you immediately know its `canvasId`, `kind`, `materialNote`, `sourceGeneratorId`, connected upstream/downstream nodes, and for `text` nodes its full `promptVersions[]` history (`id`, `label`, `text`, `durationSeconds`, `isActive`, `isBest`). Use `nodes --canvas-id "<canvasId>" --include-versions` to inspect version history across all text nodes in a canvas.
  - **Live Canvas Search & Locate Synchronization (`locate`)**: when the user asks you to search for, find, jump to, or highlight a node in the SuCanvas canvas (and `capabilities` `features.nodeLocate` is `true`), run:
    ```bash
    python3 scripts/sucanvas.py locate --node-id "<nodeId>"
    ```
    (`--canvas-id "<canvasId>"` is optional; pass `--no-open-canvas` to avoid switching from another open canvas). This broadcasts `canvas://node-locate` over SSE so the user's open SuCanvas Web canvas immediately responds just like using the in-canvas Node ID search button — opening the target canvas/subcanvas if needed, centering on the node, selecting it, and pulsing its highlight ring.
  - When operating directly on a copied `node:...` ID, `--canvas-id` is optional on `node`, `locate`, `submit --source-node-id`, `replace-asset`, `replace-node`, `delete-node`, `update-node`, `set-inputs`, `connect`, and `upload --create-node --anchor-node-id` (the CLI automatically resolves `canvasId` via `GET /v1/agent/nodes/{nodeId}`).
  - Note: check `capabilities` `features.nodeLookup`; when `false` or returning `404`, always include `--canvas-id "<canvasId>"` on `node` / `delete-node` / `set-inputs`. Also note `upload` does **not** accept `--title` (rename via `update-node` if needed).
  - If a node displays `n/a`, do not pass `"n/a"` as an ID; fall back to `nodes --canvas-id "<canvasId>"` to locate it.
- **Otherwise, locate by canvas**:
  - If the user provides a `canvasId` (copied from the `i` icon on a SuCanvas project card or canvas header), use `--canvas-id "<id>"`.
  - Or search existing canvases / create a new one:
    - List: `python3 scripts/sucanvas.py canvases --query "关键词"`
    - List all nodes in a canvas: `python3 scripts/sucanvas.py nodes --canvas-id "<canvasId>"` (or filter by `--node-id "<nodeId>"` / `--kind <kind>`)
    - Or pass `--new-canvas "新画布名称"` directly to `submit`.

### 3. Choose the entry mode
- **New scene / standalone (`mode=standalone`)**:
  Use when starting a brand-new scene or segment (e.g., Segment 2 after Segment 1). Top-aligns `text`, `video-generation`, and the first video output in a clean horizontal row below any existing scenes.
  Write long or multilingual prompts to a UTF-8 file first (avoid inline shell escaping issues). Upload local reference files **with `--create-node`** first and capture the returned `node.id` (`node:...`) in exact `@图1` / `@图2` / `@图3` order (pass `--anchor-node-id <nodeId>` when adding refs to an earlier existing scene):
  > **Important:** `upload` without `--create-node` only writes the file and returns an `assetRef` (`sucanvas-input://...`), without creating a canvas media node or wiring edges cleanly. `sucanvas.py submit` strictly rejects raw `assetRef` values for `--image`, `--audio`, and `--video` — always pass the canvas node ID `node:<uploadedNodeId>`.
  ```bash
  python3 scripts/sucanvas.py upload --file /path/to/ref.png --canvas-id "<canvasId>" --create-node
  python3 scripts/sucanvas.py submit \
    --canvas-id "<canvasId>" \
    --prompt-file /path/to/prompt.txt \
    --preset "<exact-preset-name>" \
    --duration 6 \
    --aspect-ratio 16:9 \
    --image "node:<uploadedNodeId>" \
    --request-id "stable-unique-id"
  ```
- **Iterate / revise existing scene (`--source-node-id`)**:
  **Default rule when revising the same scene/shot (v2, v3...)**: pass `--source-node-id "<textNodeId-or-generatorNodeId>"` instead of creating a duplicate standalone set.
  - When `--prompt` / `--prompt-file` or `--info` / `--info-file` differs from the active version, the server automatically appends `v2` / `v3` inside that `text` node's prompt iterator (`--prompt-version-action append`, default), switches `activePromptVersionId` to it, reuses the connected `video-generation` node & reference edges, and places the new output video neatly to the right of the latest output video from that generator.
  - Pass `--prompt-version-action none` to run a one-off prompt override without adding a version, or `overwrite` to update the active version in place.
  - **Roll back / re-roll an earlier prompt version**: pass `--prompt-version v7` (or exact version ID) with `--source-node-id` to activate `v7` on the `text` node and immediately submit generation using `v7`'s prompt & duration (without creating a duplicate `v9`); pair with `--prompt-version-action none` to test an earlier version once without changing the UI's active version:
    ```bash
    python3 scripts/sucanvas.py submit \
      --source-node-id "<textNodeId-or-generatorNodeId>" \
      --prompt-version v7 \
      --request-id "reroll-v7-1"
    ```
  - **Switch or star a prompt version / adjust generator parameters WITHOUT generating**: use `update-node` (`features.promptVersionControl`):
    ```bash
    python3 scripts/sucanvas.py update-node --node-id "<textNodeId>" --active-version v7 --best-version v7
    python3 scripts/sucanvas.py update-node --node-id "<genNodeId>" --duration 13 --aspect-ratio 16:9 --sampler euler --scheduler beta
    ```
    Switching `--active-version` on a `text` node automatically updates the card's active version in the live UI and syncs connected downstream generator duration unless `--no-sync-duration` is passed. On `local` and `colab` H3 jobs, you can also inspect `capabilities` `channels.<channel>.samplerOptions` / `schedulerOptions` and pass `--sampler` / `--scheduler` to `submit` or `update-node`.
  - Without `--prompt-file`, it directly triggers generation from the active version:
  ```bash
  python3 scripts/sucanvas.py nodes --canvas-id "<canvasId>"
  python3 scripts/sucanvas.py submit \
    --canvas-id "<canvasId>" \
    --source-node-id "<nodeId>" \
    --prompt-file /path/to/prompt_v2.txt \
    --preset "<exact-preset-name>" \
    --request-id "stable-unique-id-v2"
  ```
- **Using an external Seedance platform (`jimeng-cn`, `dreamina-jp`, `libtv`, `lovart`)**:
  Replace `--preset` with `--channel <provider>` and optional `--model`, `--resolution`, `--provider-mode`, `--duration`, `--no-sound`:
  ```bash
  python3 scripts/sucanvas.py submit \
    --canvas-id "<canvasId>" \
    --source-node-id "<nodeId>" \
    --channel jimeng-cn \
    --model seedance_2.5 \
    --resolution 720p \
    --duration 5 \
    --aspect-ratio 16:9 \
    --prompt-file /path/to/prompt.txt \
    --request-id "stable-jimeng-req-1"
  ```

### 4. Verify reference wiring & post-submit tracking (split by channel)
Immediately after `submit`, verify that the target `video-generation` node actually received every reference `input` edge (do not rely on `202 Accepted` or `generationMode` alone):

```bash
python3 scripts/sucanvas.py nodes --canvas-id "<canvasId>" --kind video-generation
```

Confirm `incomingNodeIds` on `generatorNodeId` contains the prompt `text` node AND every `node:...` reference media ID in order.
- **Local / Colab MiniMax H3 (`local`, `colab`) — default stop point**: once `submit` returns `202 Accepted` and `incomingNodeIds` wiring is verified, **immediately stop and report `canvasId`, `jobId`, `presetName`, `generatorNodeId`, and `placeholderNodeId` (which becomes the final output node ID)** — do **not** run `wait`, do **not** download the MP4 locally, and do **not** evaluate the rendered video unless the user explicitly requests waiting, video evaluation, local download, post-processing, or multi-round autonomous iteration.
- **External cloud platforms (`jimeng-cn`, `dreamina-jp`, `libtv`, `lovart`) — mandatory background tracking**: immediately after `submit` + `incomingNodeIds` wiring verification, **always track the job to terminal state (`succeeded` / `failed`)** via background `wait` (reactive notification, never a manual polling loop):

```bash
python3 scripts/sucanvas.py wait --job-id "<jobId>" --timeout 900 --poll 15
```

Report immediately when it finishes (with `outputNodeIds`, elapsed time, and `costCredits`) or fails (platform moderation rejection or `code=service.1/2`). After `succeeded`, still **do not** download `.mp4` locally or run video QA unless explicitly requested.

- **Never resubmit `submit` after a `wait` timeout** (exit code `2`). Keep polling `status` / `wait` with the same `jobId`.
- If you must retry an uncertain `submit` network failure, reuse the **exact same `--request-id`** so the server deduplicates it.
- **Large 2K PNG pre-compression for external `jimeng-cn` / `dreamina-jp` jobs**: Seedream/2K PNG plates are often `3.5–4.5 MB` each (with XMP `iTXt` chunks) and can trigger Windows-side upload stalls/timeouts (`code=cli.upload_state_unknown`) when forwarded by `dreamina-canvas.exe`. Before uploading `> 2 MB` reference PNGs for external Seedance jobs, save a clean pixel-identical `JPEG` copy (`quality=95, subsampling=0`, stripping metadata — typically `~0.8–1.0 MB`, ~75–80% smaller) and upload that JPG via `upload --create-node`. (Pure format re-encoding of an already user-approved image does not modify visual content.)
- **Safe recovery on `code=service.2` or `code=cli.upload_state_unknown` (zero double-billing)**:
  1. Never blindly resubmit. First verify **all 3 zero-charge guards**: `job.costCredits` is `null`, `job.quoteSummary` is `null`, and (when local `dreamina-canvas` is available) `node ls --type video` confirms no new video node was created on the remote project.
  2. If `replace-asset` + `standalone` + `--provider-mode auto` returned `service.2`, switch to fresh `upload --create-node` (using lightweight `q=95` JPGs) + `set-inputs` + `--source-node-id` (`node` mode) + explicit `--provider-mode m2v` (still omitting `--preset` and `--sound`/`--no-sound` when `supportsAudioToggle: false`). For external `jimeng-cn` / `dreamina-jp` reference image swaps, prefer fresh `upload --create-node` + `set-inputs` over `replace-asset` to avoid `code=service.2`.
- **Safe recovery on `code=service.1` (temporary provider blip)**:
  1. First verify `status: "failed"`, `costCredits: null`, `quoteSummary: null`, and query `capabilities` to confirm the target provider still reports `ready: true, loggedIn: true`.
  2. Delete the failed empty `generationPlaceholder` node (`delete-node --canvas-id <id> --node-id <placeholderNodeId>`) so the canvas stays tidy.
  3. Verify via `node` whether the new prompt version (`v2`) was already saved onto the `text` node; if active, retry once with a fresh `--request-id` and `--prompt-version-action none` so the prompt iterator does not create a duplicate `v3`.

### 5. Asset Iteration & Canvas Node/Edge Maintenance
When updating a reference image/audio/video to a revised V2 asset across existing downstream `video-generation` scenes (check `capabilities` `features.assetReplace` / `features.nodeReplace` first; `--canvas-id` may be omitted whenever targeting by `--node-id` or `--source`):
1. **Preferred — in-place asset replacement (`replace-asset`)**: keeps the exact node ID, coordinates, and all downstream edge slots (`@图1/@图2/@图3`) untouched:
   ```bash
   python3 scripts/sucanvas.py replace-asset --node-id "<mediaNodeId>" --file /path/to/ref_v2.png [--title "新标题"]
   ```
2. **Swap already-uploaded new node (`replace-node`)**: atomically rebinds all outgoing edges to `<newNodeId>` preserving slot order, moves `<newNodeId>` to the old node's coordinates (`--preserve-position`), migrates `referenceSelection` / `mediaInputOrder` / `frameRoles`, and deletes the old node (`--delete-old`):
   ```bash
   python3 scripts/sucanvas.py replace-node --node-id "<oldNodeId>" --target-node-id "<newNodeId>" --preserve-position --delete-old
   ```
3. **Explicit wiring & cleanup (`set-inputs`, `connect`, `disconnect`, `delete-node`, `update-node`)**:
   - Reorder or rewire media inputs of a `video-generation` node in exact `@图1/@图2/...` order while keeping connected `text` prompt edges:
     ```bash
     python3 scripts/sucanvas.py set-inputs --node-id "<genNodeId>" --input "node:..." --input "node:..."
     ```
   - Single-edge & node cleanup helpers: `connect`, `disconnect`, `update-node`, and `delete-node` (active `queued`/`running` jobs return `409 Conflict` unless `--force` is explicitly passed).
4. **Mandatory post-mutation edge verification**: immediately after any `replace-asset`, `replace-node`, or `set-inputs` call, run:
   ```bash
   python3 scripts/sucanvas.py node --node-id "<genNodeId>"
   ```
   (or `nodes --canvas-id "<canvasId>" --kind video-generation`) and confirm every affected downstream `video-generation` node's `incomingNodeIds` order and the target node's updated `assetPath` are 100% accurate before submitting new renders.

### 6. Download completed videos & node media assets locally (on-demand only)
> **Default policy**: Never auto-download MP4s locally by default. For `local`/`colab` H3 jobs, stop immediately after `submit` + `incomingNodeIds` verification (no `wait`, no `download`); for external cloud platform CLI jobs (`jimeng-cn`, `dreamina-jp`, `libtv`, `lovart`), track to terminal state with `wait` first, then stop without downloading. Only run `download` when the user explicitly requests video evaluation, local download, post-processing/frame-export, or multi-round autonomous iteration.
```bash
python3 scripts/sucanvas.py download --job-id "<jobId>"
# Direct Node ID download (works without a jobId: web high-step reruns, Topaz Starlight upscales, manually imported media; requires features.nodeDownload=true):
python3 scripts/sucanvas.py download --node-id "<nodeId>" [--canvas-id "<canvasId>"]
```

For `.mp4` / video outputs (`--job-id` or `--node-id`), `download` automatically runs `ffprobe` (when available) to verify rendered dimensions and embedded ComfyUI `ResolutionSelector.megapixels`, primary `BasicScheduler.steps`, and `UNETLoader` (and checks against `job.presetName` for `--job-id` local renders).

Optionally pass `--auto-cleanup-mb 2048` or `--auto-cleanup-keep 20` (or configure defaults in `config init`) to automatically cap local disk usage after downloading.

### 7. Clean up cached local videos
Downloaded files are tracked in `<downloadDir>/manifest.json`. `cleanup` only deletes manifest-tracked files strictly inside `<downloadDir>` (never files outside or symlinks). Always preview with `--dry-run` when deleting broadly:

```bash
python3 scripts/sucanvas.py cleanup --dry-run --older-than-days 7
python3 scripts/sucanvas.py cleanup --older-than-days 7
python3 scripts/sucanvas.py cleanup --max-total-mb 2048
python3 scripts/sucanvas.py cleanup --keep-latest 10
python3 scripts/sucanvas.py cleanup --job-id "<jobId>"
python3 scripts/sucanvas.py cleanup --node-id "<nodeId>"
```

## Safety Rules

- Never print, log, or embed the raw Bearer token in responses or files inside a shared repo.
- Always pass `--prompt-file` and `--info-file` as UTF-8 files for non-ASCII or multi-line text.
- Report the `canvasId`, `jobId`, `presetName`, canvas `outputNodeIds`, and local `filePath` (if downloaded) after completion.
