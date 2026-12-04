import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadTsModule(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
}

const { webApiUrl } = await loadTsModule("../src/web/urls.ts");
const { generatedVideoDeletionPaths } = await loadTsModule("../src/web/outputFiles.ts");
const {
  loadVideoRegenerationPresets,
  matchingVideoRegenerationPreset,
  saveVideoRegenerationPresets,
} = await loadTsModule("../src/video/videoRegenerationPresets.ts");
const {
  COLAB_ALLOWED_LORAS,
  COLAB_DEFAULT_SAMPLER,
  COLAB_DEFAULT_SCHEDULER,
  COLAB_FALLBACK_SAMPLERS,
  COLAB_FALLBACK_SCHEDULERS,
  COLAB_PROFILE_MODELS,
  colabGeneratedVideoWorkflowLabel,
  colabPresetNodePatch,
  colabPresetStorageKey,
  colabSamplerFromContent,
  colabSamplerFromValue,
  colabSamplerSelectOptions,
  colabSchedulerFromContent,
  colabSchedulerFromValue,
  colabSchedulerSelectOptions,
  colabSubmitInputExtras,
  colabWorkflowDefaultSettings,
  isAllowedColabLoraName,
  loadColabVideoPresets,
  normalizeVideoChannel,
  resolveColabAllowedLoras,
  resolveColabProfileForSnapshot,
  saveColabVideoPresets,
} = await loadTsModule("../src/colab/presets.ts");

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
}

function parseSettings(value) {
  return value && typeof value === "object" ? value : null;
}

test("webApiUrl rewrites /api/comfy-colab origins and preserves relative or unrelated paths", () => {
  assert.equal(
    webApiUrl("http://old-host:1422/api/comfy-colab", "http://old-host:1422", "https://canvas.example"),
    "https://canvas.example/api/comfy-colab",
  );
  assert.equal(
    webApiUrl(
      "http://old-host:1422/api/comfy-colab/view?filename=carrier.png&subfolder=H3&type=output",
      "http://old-host:1422/",
      "https://canvas.example/",
    ),
    "https://canvas.example/api/comfy-colab/view?filename=carrier.png&subfolder=H3&type=output",
  );
  assert.equal(
    webApiUrl(
      "http://old-host:1422/api/resource?resource=sucanvas%3A%2F%2Fcolab-outputs%2Fclip.mp4",
      "http://old-host:1422",
      "https://canvas.example",
    ),
    "https://canvas.example/api/resource?resource=sucanvas%3A%2F%2Fcolab-outputs%2Fclip.mp4",
  );
  assert.equal(
    webApiUrl("http://old-host:1422/api/comfy-other/view", "http://old-host:1422", "https://canvas.example"),
    "http://old-host:1422/api/comfy-other/view",
  );
  assert.equal(
    webApiUrl("https://other.example/api/comfy-colab/view", "http://old-host:1422", "https://canvas.example"),
    "https://other.example/api/comfy-colab/view",
  );
});

test("generatedVideoDeletionPaths returns sucanvas://colab-outputs resource for Colab SS decoded videos", () => {
  const colabContent = {
    filename: "Minimax_H3_SS_00001_ab12cd34.mp4",
    subfolder: "2026-11-22",
    assetPath: "sucanvas://colab-outputs/2026-11-22/Minimax_H3_SS_00001_ab12cd34.mp4",
    videoUrl: "/api/resource?resource=sucanvas%3A%2F%2Fcolab-outputs%2F2026-11-22%2FMinimax_H3_SS_00001_ab12cd34.mp4",
  };
  assert.deepEqual(generatedVideoDeletionPaths("", colabContent), [colabContent.assetPath]);
  assert.deepEqual(generatedVideoDeletionPaths("E:\\ComfyUI\\output", colabContent), [colabContent.assetPath]);

  const localContent = {
    filename: "scene.mp4",
    subfolder: "H3/day1",
    assetPath: "sucanvas-output://H3/day1/scene.mp4",
  };
  assert.deepEqual(
    generatedVideoDeletionPaths("E:\\ComfyUI\\output", localContent),
    ["E:\\ComfyUI\\output\\H3\\day1\\scene.mp4"],
  );
});

test("colab saved presets strip secondary fields and match node content after colabPresetNodePatch", () => {
  const storage = createMemoryStorage();
  saveColabVideoPresets(storage, "cobijada", {
    defaultPresetId: "",
    presets: [
      {
        id: "cbj-custom",
        name: "Cobijada新方案",
        settings: {
          primaryResolutionMegapixels: 0.9,
          primaryUpscaleFactor: 1.5,
          primaryVideoSteps: 6,
          primaryAudioSteps: 10,
          colabSampler: "lcm",
          loraName: "MinimaxH3\\mysticxxx_mmh3-v1.safetensors",
          loraStrength: 0.75,
          loraBypassed: false,
          primaryBrightness: 1.05,
          primaryContrast: 0.9,
          primarySaturation: 1.0,
          styleLoras: [
            {
              name: "MinimaxH3\\pika_h3_flex_fl2va_comfy_bf16.safetensors",
              strength: 0.4,
              bypassed: false,
              applyToSecondary: true,
              applyToSecondPass: true,
            },
          ],
          diffusionModelName: "MinimaxH3/local-model.safetensors",
          secondaryResolutionMegapixels: 1.2,
          secondarySchedulerSteps: 8,
          secondaryLoraName: "MinimaxH3/local-sec.safetensors",
          secondaryLoraStrength: 0.8,
          secondaryLoraBypassed: true,
          secondaryBrightness: 1.1,
          secondaryContrast: 0.95,
          secondarySaturation: 1.05,
        },
      },
    ],
  });

  // Also simulate a pre-existing legacy storage entry saved with secondary* fields intact.
  const rawSaved = JSON.parse(storage.getItem(colabPresetStorageKey("cobijada")));
  assert.equal("secondaryLoraBypassed" in rawSaved.presets[0].settings, false);
  assert.equal("secondaryResolutionMegapixels" in rawSaved.presets[0].settings, false);
  rawSaved.presets.push({
    id: "cbj-preexisting",
    name: "旧版带secondary方案",
    settings: {
      ...colabWorkflowDefaultSettings("cobijada"),
      primaryVideoSteps: 7,
      primaryAudioSteps: 7,
      secondaryLoraBypassed: true,
      secondaryResolutionMegapixels: 1.4,
    },
  });
  storage.setItem(colabPresetStorageKey("cobijada"), JSON.stringify(rawSaved));

  const reloaded = loadColabVideoPresets(storage, "cobijada", parseSettings);
  const customPreset = reloaded.presets.find((p) => p.id === "cbj-custom");
  const preexistingPreset = reloaded.presets.find((p) => p.id === "cbj-preexisting");
  assert.ok(customPreset);
  assert.ok(preexistingPreset);
  assert.equal("secondaryLoraBypassed" in customPreset.settings, false);
  assert.equal("secondaryLoraBypassed" in preexistingPreset.settings, false);
  assert.equal("secondaryResolutionMegapixels" in preexistingPreset.settings, false);
  assert.equal(customPreset.settings.loraName, COLAB_ALLOWED_LORAS[1]);
  assert.equal(customPreset.settings.styleLoras[0].name, COLAB_ALLOWED_LORAS[0]);

  // Simulate applying the preset patch onto a node that retains local secondary* and upscale fields.
  const patchedNode = {
    generationPrimaryUpscaleFactor: 1.5,
    generationSecondaryResolution: 1.2,
    generationSecondarySchedulerSteps: 8,
    generationSecondaryLoraName: "MinimaxH3/local-sec.safetensors",
    generationSecondaryLoraStrength: 0.8,
    generationSecondaryLoraBypassed: false,
    generationSecondaryBrightness: 1,
    generationSecondaryContrast: 0.9,
    generationSecondarySaturation: 1,
    ...colabPresetNodePatch(customPreset.settings),
  };

  const nodeCandidate = {
    secondaryResolutionMegapixels: patchedNode.generationSecondaryResolution,
    secondarySchedulerSteps: patchedNode.generationSecondarySchedulerSteps,
    secondaryLoraName: patchedNode.generationSecondaryLoraName,
    secondaryLoraStrength: patchedNode.generationSecondaryLoraStrength,
    secondaryLoraBypassed: patchedNode.generationSecondaryLoraBypassed,
    secondaryBrightness: patchedNode.generationSecondaryBrightness,
    secondaryContrast: patchedNode.generationSecondaryContrast,
    secondarySaturation: patchedNode.generationSecondarySaturation,
    primaryResolutionMegapixels: patchedNode.generationPrimaryResolution,
    primaryUpscaleFactor: 1.0,
    loraName: patchedNode.generationLoraName,
    loraBypassed: patchedNode.generationLoraBypassed,
    loraStrength: patchedNode.generationLoraStrength,
    primaryVideoSteps: patchedNode.generationPrimaryVideoSteps,
    primaryAudioSteps: patchedNode.generationPrimaryVideoSteps,
    primaryBrightness: patchedNode.generationPrimaryBrightness,
    primaryContrast: patchedNode.generationPrimaryContrast,
    primarySaturation: patchedNode.generationPrimarySaturation,
    styleLoras: patchedNode.generationStyleLoras.map((slot) => ({
      ...slot,
      applyToSecondary: false,
      applyToSecondPass: false,
    })),
    diffusionModelName: COLAB_PROFILE_MODELS.cobijada,
    colabSampler: patchedNode.generationColabSampler,
  };

  const matched = matchingVideoRegenerationPreset(reloaded, nodeCandidate);
  assert.equal(matched?.id, "cbj-custom");
});

test("colab video presets seed workflow defaults and isolate per-model storage from local presets", () => {
  const storage = createMemoryStorage();
  saveVideoRegenerationPresets(storage, {
    presets: [
      {
        id: "local-1",
        name: "Local方案",
        settings: {
          primaryResolutionMegapixels: 1.2,
          primaryUpscaleFactor: 1.5,
          primaryVideoSteps: 8,
          primaryAudioSteps: 10,
          loraStrength: 0.9,
          primaryBrightness: 1,
          primaryContrast: 1,
          primarySaturation: 1,
          styleLoras: [{ name: "MinimaxH3/local-only.safetensors", strength: 0.5, bypassed: false, applyToSecondary: true }],
          diffusionModelName: "MinimaxH3/local-model.safetensors",
        },
      },
    ],
    defaultPresetId: "local-1",
  });

  const dasiwa = loadColabVideoPresets(storage, "dasiwa", parseSettings);
  const cobijada = loadColabVideoPresets(storage, "cobijada", parseSettings);
  assert.equal(dasiwa.presets.length, 1);
  assert.equal(dasiwa.defaultPresetId, "colab-default-dasiwa");
  assert.equal(cobijada.defaultPresetId, "colab-default-cobijada");

  const dSettings = dasiwa.presets[0].settings;
  assert.equal(dSettings.primaryResolutionMegapixels, 0.8);
  assert.equal(dSettings.primaryUpscaleFactor, 1.0);
  assert.equal(dSettings.primaryVideoSteps, 5);
  assert.equal(dSettings.primaryAudioSteps, 5);
  assert.equal(dSettings.loraName, COLAB_ALLOWED_LORAS[0]);
  assert.equal(dSettings.loraStrength, 0.6);
  assert.equal(dSettings.primaryBrightness, 1.0);
  assert.equal(dSettings.primaryContrast, 0.8);
  assert.equal(dSettings.primarySaturation, 1.0);
  assert.equal(dSettings.diffusionModelName, COLAB_PROFILE_MODELS.dasiwa);
  assert.deepEqual(dSettings.styleLoras, [
    { name: COLAB_ALLOWED_LORAS[1], strength: 0.35, bypassed: false, applyToSecondary: false, applyToSecondPass: false },
  ]);
  assert.equal(cobijada.presets[0].settings.diffusionModelName, COLAB_PROFILE_MODELS.cobijada);

  const localLoaded = loadVideoRegenerationPresets(storage, parseSettings);
  assert.equal(localLoaded.presets.length, 1);
  assert.equal(localLoaded.presets[0].name, "Local方案");

  saveColabVideoPresets(storage, "dasiwa", {
    presets: [
      ...dasiwa.presets,
      {
        id: "dasiwa-custom",
        name: "DaSiWa自定义",
        settings: {
          ...colabWorkflowDefaultSettings("dasiwa"),
          diffusionModelName: "MinimaxH3/wrong-local-model.safetensors",
          primaryUpscaleFactor: 2.0,
          primaryVideoSteps: 6,
          primaryAudioSteps: 12,
          loraName: "MinimaxH3/foreign.safetensors",
          styleLoras: [{ name: "MinimaxH3/foreign-style.safetensors", strength: 0.4, bypassed: false, applyToSecondary: true, applyToSecondPass: true }],
        },
      },
    ],
    defaultPresetId: "dasiwa-custom",
  });

  const reloadedDasiwa = loadColabVideoPresets(storage, "dasiwa", parseSettings);
  assert.equal(reloadedDasiwa.defaultPresetId, "dasiwa-custom");
  const sanitized = reloadedDasiwa.presets[1].settings;
  assert.equal(sanitized.diffusionModelName, COLAB_PROFILE_MODELS.dasiwa);
  assert.equal(sanitized.primaryUpscaleFactor, 1.0);
  assert.equal(sanitized.primaryAudioSteps, 6);
  assert.equal(sanitized.loraName, COLAB_ALLOWED_LORAS[0]);
  assert.equal(sanitized.loraBypassed, true);
  assert.deepEqual(sanitized.styleLoras, [
    { name: COLAB_ALLOWED_LORAS[1], strength: 0.4, bypassed: true, applyToSecondary: false, applyToSecondPass: false },
  ]);

  const reloadedCobijada = loadColabVideoPresets(storage, "cobijada", parseSettings);
  assert.equal(reloadedCobijada.presets.length, 1);
  assert.equal(reloadedCobijada.defaultPresetId, "colab-default-cobijada");
  assert.notEqual(colabPresetStorageKey("dasiwa"), colabPresetStorageKey("cobijada"));
});

test("isAllowedColabLoraName and colabPresetNodePatch keep local workflow and secondary settings untouched", () => {
  assert.equal(isAllowedColabLoraName("MinimaxH3\\pika_h3_flex_fl2va_comfy_bf16.safetensors"), true);
  assert.equal(isAllowedColabLoraName("minimaxh3/mysticxxx_mmh3-v1.safetensors"), true);
  assert.equal(isAllowedColabLoraName("MinimaxH3\\H3_VBVR_Pro-V2.safetensors"), true);
  assert.equal(isAllowedColabLoraName("MinimaxH3/other.safetensors"), false);
  assert.equal(isAllowedColabLoraName(""), false);
  assert.ok(COLAB_ALLOWED_LORAS.includes("MinimaxH3/H3_VBVR_Pro-V2.safetensors"));

  const dynamicAllowed = ["MinimaxH3/StartupOnly_Lora.safetensors"];
  assert.equal(isAllowedColabLoraName("minimaxh3\\startuponly_lora.safetensors", dynamicAllowed), true);
  assert.equal(isAllowedColabLoraName(COLAB_ALLOWED_LORAS[0], dynamicAllowed), false);
  assert.deepEqual(
    resolveColabAllowedLoras({ available: true, allowedLoras: dynamicAllowed }, COLAB_ALLOWED_LORAS),
    dynamicAllowed,
  );
  assert.deepEqual(
    resolveColabAllowedLoras({ available: true, allowedLoras: [] }, COLAB_ALLOWED_LORAS),
    [],
  );
  assert.deepEqual(
    resolveColabAllowedLoras({ available: false, allowedLoras: [] }, []),
    [...COLAB_ALLOWED_LORAS],
  );

  const storage = createMemoryStorage();
  saveColabVideoPresets(storage, "triprism_turbofusion", {
    defaultPresetId: "tp-custom",
    presets: [
      {
        id: "tp-custom",
        name: "TriPRISM Startup LoRA",
        settings: {
          ...colabWorkflowDefaultSettings("triprism_turbofusion"),
          loraName: "MinimaxH3/StartupOnly_Lora.safetensors",
          loraBypassed: false,
          styleLoras: [
            { name: "MinimaxH3/StartupOnly_Lora.safetensors", strength: 0.7, bypassed: false, applyToSecondary: true, applyToSecondPass: true },
            { name: "MinimaxH3/DriveOnlyHidden.safetensors", strength: 0.5, bypassed: false, applyToSecondary: false, applyToSecondPass: false },
          ],
        },
      },
    ],
  }, dynamicAllowed);
  const loadedDynamic = loadColabVideoPresets(storage, "triprism_turbofusion", parseSettings, dynamicAllowed);
  assert.equal(loadedDynamic.presets[0].settings.loraName, "MinimaxH3/StartupOnly_Lora.safetensors");
  assert.equal(loadedDynamic.presets[0].settings.loraBypassed, false);
  assert.equal(loadedDynamic.presets[0].settings.styleLoras[0].bypassed, false);
  assert.equal(loadedDynamic.presets[0].settings.styleLoras[1].bypassed, true);

  const triprismDefaults = colabWorkflowDefaultSettings("triprism_turbofusion");
  assert.equal(triprismDefaults.primaryVideoSteps, 8);
  assert.equal(triprismDefaults.primaryAudioSteps, 8);
  assert.equal(triprismDefaults.colabScheduler, "beta57");
  assert.equal(triprismDefaults.loraBypassed, true);
  assert.deepEqual(triprismDefaults.styleLoras, []);
  assert.equal(triprismDefaults.diffusionModelName, COLAB_PROFILE_MODELS.triprism_turbofusion);

  const nodeContent = {
    workflowModuleId: "local:custom-module",
    generationDiffusionModelOverride: "MinimaxH3/local-model.safetensors",
    generationPrimaryUpscaleFactor: 1.5,
    generationSecondaryResolution: 1.2,
    generationSecondarySchedulerSteps: 10,
    ...colabPresetNodePatch({
      ...colabWorkflowDefaultSettings("cobijada"),
      styleLoras: [{ name: COLAB_ALLOWED_LORAS[1], strength: 0.45, bypassed: false, applyToSecondary: true, applyToSecondPass: true }],
    }),
  };
  assert.equal(nodeContent.workflowModuleId, "local:custom-module");
  assert.equal(nodeContent.generationDiffusionModelOverride, "MinimaxH3/local-model.safetensors");
  assert.equal(nodeContent.generationPrimaryUpscaleFactor, 1.5);
  assert.equal(nodeContent.generationSecondaryResolution, 1.2);
  assert.equal(nodeContent.generationSecondarySchedulerSteps, 10);
  assert.equal(nodeContent.generationPrimaryContrast, 0.8);
  assert.deepEqual(nodeContent.generationStyleLoras, [
    { name: COLAB_ALLOWED_LORAS[1], strength: 0.45, bypassed: false, applyToSecondary: false, applyToSecondPass: false },
  ]);
});

test("disabling colab module cleanly falls back legacy colab nodes to local while keeping labels", () => {
  assert.equal(normalizeVideoChannel("colab", false, true), "local");
  assert.equal(normalizeVideoChannel("colab", true, true), "colab");
  assert.equal(normalizeVideoChannel("colab", true, false), "local");
  assert.equal(normalizeVideoChannel("local", true, true), "local");
  assert.equal(
    resolveColabProfileForSnapshot("cobijada", undefined, null, ""),
    "cobijada",
  );
  assert.equal(
    resolveColabProfileForSnapshot("", COLAB_PROFILE_MODELS.dasiwa, null, "cobijada"),
    "dasiwa",
  );
  assert.equal(
    colabGeneratedVideoWorkflowLabel("colab:minimax-h3-fla-v3-ss", "cobijada"),
    "Colab 专用 · Cobijada (Fla V3.1 1采 SS)",
  );
  assert.equal(
    resolveColabProfileForSnapshot("", COLAB_PROFILE_MODELS.triprism_turbofusion, null, ""),
    "triprism_turbofusion",
  );
  assert.equal(
    colabGeneratedVideoWorkflowLabel("colab:minimax-h3-fla-v3-ss", "triprism_turbofusion"),
    "Colab 专用 · TriPRISM-TurboFusion (Fla V3.1 1采 SS)",
  );
});

const SYNC_CALLBACK_ARRAY_METHODS = new Set([
  "find", "findIndex", "filter", "map", "some", "every", "reduce", "forEach", "flatMap", "sort",
]);
const SYNC_CALLBACK_REACT_HOOKS = new Set(["useMemo", "useState"]);

function collectBlockConstLetDecls(block, sf) {
  const decls = new Map();
  const addBindingName = (nameNode) => {
    if (ts.isIdentifier(nameNode)) {
      decls.set(nameNode.text, nameNode.getStart(sf));
    } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
      for (const el of nameNode.elements) {
        if (ts.isBindingElement(el)) addBindingName(el.name);
      }
    }
  };
  for (const stmt of block.statements) {
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) {
      for (const decl of stmt.declarationList.declarations) {
        addBindingName(decl.name);
      }
    }
  }
  return decls;
}

function isSynchronousCallback(fnNode) {
  const parent = fnNode.parent;
  if (!ts.isCallExpression(parent)) return false;
  if (ts.isPropertyAccessExpression(parent.expression)) {
    return SYNC_CALLBACK_ARRAY_METHODS.has(parent.expression.name.text);
  }
  if (ts.isIdentifier(parent.expression)) {
    return SYNC_CALLBACK_REACT_HOOKS.has(parent.expression.text);
  }
  return false;
}

function findSynchronousTdzReferences(relativePath, source) {
  const scriptKind = relativePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, scriptKind);
  const hits = [];

  const checkBlock = (block) => {
    const decls = collectBlockConstLetDecls(block, sf);
    if (!decls.size) return;
    const visit = (node, inDeferredFn, shadowed) => {
      if (node !== block && ts.isBlock(node)) {
        const innerDecls = collectBlockConstLetDecls(node, sf);
        const nextShadow = new Set(shadowed);
        for (const name of innerDecls.keys()) nextShadow.add(name);
        ts.forEachChild(node, (child) => visit(child, inDeferredFn, nextShadow));
        return;
      }
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        const isNonValueRef = (ts.isPropertyAccessExpression(parent) && parent.name === node)
          || (ts.isPropertyAssignment(parent) && parent.name === node)
          || ts.isTypeReferenceNode(parent)
          || ts.isTypeQueryNode(parent)
          || (ts.isVariableDeclaration(parent) && parent.name === node)
          || (ts.isParameter(parent) && parent.name === node)
          || (ts.isBindingElement(parent) && parent.name === node)
          || (ts.isJsxAttribute(parent) && parent.name === node)
          || (ts.isPropertySignature(parent) && parent.name === node);
        if (!isNonValueRef && !shadowed.has(node.text) && decls.has(node.text)) {
          const declPos = decls.get(node.text);
          if (node.getStart(sf) < declPos && !inDeferredFn) {
            const useLoc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            const declLoc = sf.getLineAndCharacterOfPosition(declPos);
            hits.push(`${relativePath}:${useLoc.line + 1}: "${node.text}" used before line ${declLoc.line + 1}`);
          }
        }
      }
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        const nextDeferred = isSynchronousCallback(node) ? inDeferredFn : true;
        const nextShadow = new Set(shadowed);
        for (const param of node.parameters) {
          if (ts.isIdentifier(param.name)) nextShadow.add(param.name.text);
        }
        ts.forEachChild(node, (child) => visit(child, nextDeferred, nextShadow));
        return;
      }
      if (ts.isFunctionDeclaration(node)) return;
      ts.forEachChild(node, (child) => visit(child, inDeferredFn, shadowed));
    };
    for (const stmt of block.statements) {
      visit(stmt, false, new Set());
    }
  };

  const walk = (node) => {
    if (ts.isBlock(node)) checkBlock(node);
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return hits;
}

test("canvas and colab modules have no synchronous const/let TDZ references", async () => {
  const files = [
    "../src/CanvasNode.tsx",
    "../src/App.tsx",
    "../src/ComfyStatusIndicators.tsx",
    "../src/settings/GeneralSettingsPanel.tsx",
    "../src/video/VideoRegenerationDialogs.tsx",
    "../src/colab/index.ts",
    "../src/colab/useColabChannel.ts",
    "../src/colab/ColabNodeControls.tsx",
    "../src/colab/ColabSettingsSection.tsx",
    "../src/colab/presets.ts",
    "../src/colab/api.ts",
  ];
  const hits = [];
  for (const relativePath of files) {
    const source = await readFile(new URL(relativePath, import.meta.url), "utf8");
    hits.push(...findSynchronousTdzReferences(relativePath, source));
  }
  assert.deepEqual(hits, []);
});

test("colab sampler and scheduler default to euler + beta, list full options, backfill legacy presets, and build submit extras", () => {
  assert.equal(COLAB_DEFAULT_SAMPLER, "euler");
  assert.equal(COLAB_DEFAULT_SCHEDULER, "beta");
  assert.equal(COLAB_FALLBACK_SAMPLERS.length, 64);
  assert.equal(COLAB_FALLBACK_SCHEDULERS.length, 12);
  assert.equal(colabSamplerFromValue(undefined), "euler");
  assert.equal(colabSamplerFromValue("  "), "euler");
  assert.equal(colabSamplerFromValue(" lcm "), "lcm");
  assert.equal(colabSamplerFromContent({}), "euler");
  assert.equal(colabSamplerFromContent({ generationColabSampler: "dpmpp_2m" }), "dpmpp_2m");
  assert.equal(colabSchedulerFromValue(undefined), "beta");
  assert.equal(colabSchedulerFromValue("  "), "beta");
  assert.equal(colabSchedulerFromValue(" karras "), "karras");
  assert.equal(colabSchedulerFromContent({}), "beta");
  assert.equal(colabSchedulerFromContent({ generationColabScheduler: "simple" }), "simple");

  const defaultSettings = colabWorkflowDefaultSettings("dasiwa");
  assert.equal(defaultSettings.colabSampler, "euler");
  assert.equal(defaultSettings.colabScheduler, "beta");

  const storage = createMemoryStorage();
  saveColabVideoPresets(storage, "dasiwa", {
    defaultPresetId: "p-lcm",
    presets: [
      {
        id: "p-lcm",
        name: "DaSiWa LCM",
        settings: { ...colabWorkflowDefaultSettings("dasiwa"), colabSampler: "lcm", colabScheduler: "simple" },
      },
    ],
  });
  // Legacy preset stored before colabSampler / colabScheduler existed backfills to euler + beta without touching other fields.
  storage.setItem(colabPresetStorageKey("cobijada"), JSON.stringify({
    defaultPresetId: "legacy-cbj",
    presets: [
      {
        id: "legacy-cbj",
        name: "Old Cobijada",
        settings: {
          primaryResolutionMegapixels: 0.8,
          primaryUpscaleFactor: 1.0,
          primaryVideoSteps: 5,
          primaryAudioSteps: 5,
          loraName: COLAB_ALLOWED_LORAS[0],
          loraStrength: 0.6,
          loraBypassed: false,
          primaryBrightness: 1,
          primaryContrast: 0.8,
          primarySaturation: 1,
          styleLoras: [],
          diffusionModelName: COLAB_PROFILE_MODELS.cobijada,
        },
      },
    ],
  }));

  const loadedDasiwa = loadColabVideoPresets(storage, "dasiwa", parseSettings);
  assert.equal(loadedDasiwa.presets[0].settings.colabSampler, "lcm");
  assert.equal(loadedDasiwa.presets[0].settings.colabScheduler, "simple");
  const loadedCobijada = loadColabVideoPresets(storage, "cobijada", parseSettings);
  assert.equal(loadedCobijada.presets[0].settings.colabSampler, "euler");
  assert.equal(loadedCobijada.presets[0].settings.colabScheduler, "beta");

  const patch = colabPresetNodePatch({ ...colabWorkflowDefaultSettings("dasiwa"), colabSampler: "res_multistep", colabScheduler: "karras" });
  assert.equal(patch.generationColabSampler, "res_multistep");
  assert.equal(patch.generationColabScheduler, "karras");

  assert.deepEqual(colabSubmitInputExtras("local", { colabSampler: "lcm", colabScheduler: "simple" }), {});
  assert.deepEqual(colabSubmitInputExtras("colab", {}), { colabSampler: "euler", colabScheduler: "beta" });
  assert.deepEqual(colabSubmitInputExtras("colab", { colabSampler: "lcm", colabScheduler: "karras" }), { colabSampler: "lcm", colabScheduler: "karras" });

  const fallbackOpts = colabSamplerSelectOptions([], "custom_sampler");
  assert.equal(fallbackOpts[0].value, "euler");
  assert.equal(fallbackOpts[0].label, "euler");
  assert.equal(fallbackOpts.some((opt) => opt.label.includes("默认")), false);
  assert.ok(fallbackOpts.some((opt) => opt.value === "res_2m"));
  assert.ok(fallbackOpts.some((opt) => opt.value === "custom_sampler"));

  const liveOpts = colabSamplerSelectOptions(["lcm", "euler", "uni_pc"], "euler");
  assert.deepEqual(liveOpts.map((opt) => opt.value), ["euler", "lcm", "uni_pc"]);

  const schedulerFallback = colabSchedulerSelectOptions([], "custom_sched");
  assert.equal(schedulerFallback[0].value, "beta");
  assert.equal(schedulerFallback[0].label, "beta");
  assert.equal(schedulerFallback.some((opt) => opt.label.includes("默认")), false);
  assert.ok(schedulerFallback.some((opt) => opt.value === "FlowMatchEulerDiscreteScheduler"));
  assert.ok(schedulerFallback.some((opt) => opt.value === "custom_sched"));
});

test("video regeneration dialog exposes local/colab channel switch and preserves switched channel on submit", async () => {
  const dialogSource = await readFile(new URL("../src/video/VideoRegenerationDialogs.tsx", import.meta.url), "utf8");
  assert.match(dialogSource, /video-regeneration-channel-switch/);
  assert.match(dialogSource, /selectChannel\("colab"\)/);
  assert.match(dialogSource, /selectChannel\("local"\)/);

  const colabCss = await readFile(new URL("../src/colab/colab.css", import.meta.url), "utf8");
  assert.match(colabCss, /\.project-dialog\s+\.video-regeneration-sampling-grid\s*>\s*label\s*\{[^}]*grid-column:\s*auto;[^}]*margin:\s*0;[^}]*\}/);

  const secondarySource = await readFile(new URL("../src/video/SecondarySampleDialog.tsx", import.meta.url), "utf8");
  const upscaleSource = await readFile(new URL("../src/video/VideoUpscaleDialog.tsx", import.meta.url), "utf8");
  for (const [name, src] of [
    ["VideoRegenerationDialogs.tsx", dialogSource],
    ["SecondarySampleDialog.tsx", secondarySource],
    ["VideoUpscaleDialog.tsx", upscaleSource],
  ]) {
    assert.match(src, /video-regeneration-dialog-header/, `${name} header`);
    assert.match(src, /video-regeneration-dialog-body/, `${name} body`);
  }

  const appCss = await readFile(new URL("../src/App.css", import.meta.url), "utf8");
  assert.match(appCss, /\.video-regeneration-dialog\s*\{[^}]*overflow:\s*hidden;/);
  assert.match(appCss, /\.video-regeneration-dialog-body\s*\{[^}]*overflow-y:\s*auto;/);
  assert.doesNotMatch(appCss, /\.video-regeneration-dialog\s*\{[^}]*scrollbar-gutter:\s*stable/);
  assert.match(appCss, /\.generated-video-info-panel\s*\{[^}]*overflow:\s*hidden;/);
  assert.match(appCss, /\.generated-video-info-body\s*\{[^}]*overflow-y:\s*auto;/);
  assert.match(appCss, /@supports not selector\(::-webkit-scrollbar\)\s*\{[\s\S]*scrollbar-width:\s*thin;/);

  const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(appSource, /channel:\s*snapshotOverride\?\.channel\s*\?\?\s*currentGeneratorSnapshot\.channel/);
  assert.match(appSource, /const isColabSubmission = colab\.enabled && Boolean\(draft\.colabProfile\);/);
  assert.match(appSource, /channel:\s*isColabSubmission\s*\?\s*"colab"\s*:\s*"local"/);
  assert.match(dialogSource, /\.\.\.\(!colabProfile && selectedPrimaryLora && !catalogPrimaryLora/);
});
