// Zero relative runtime imports: keep `import type` only so `tests/webColabChannel.test.mjs`
// can load this module standalone under Node.
import type {
  VideoRegenerationPreset,
  VideoRegenerationPresetCollection,
  VideoRegenerationSettings,
} from "../video/videoRegenerationPresets";
import type { ColabProfileId, ColabProfileOption } from "./types";

type PresetStorage = Pick<Storage, "getItem" | "setItem">;

export const COLAB_WORKFLOW_MODULE_ID = "colab:minimax-h3-fla-v3-ss";
export const COLAB_LIVE_PREVIEW_NODE_ID = "141";
export const COLAB_WORKFLOW_DEFAULT_LABEL = "Colab 专用 · Fla全能参考 V3.1 (1采 SS)";
export const H3_DEFAULT_SAMPLER = "euler";
export const H3_FALLBACK_SAMPLERS: readonly string[] = [
  "euler",
  "euler_cfg_pp",
  "euler_ancestral",
  "euler_ancestral_cfg_pp",
  "heun",
  "heunpp2",
  "exp_heun_2_x0",
  "exp_heun_2_x0_sde",
  "dpm_2",
  "dpm_2_ancestral",
  "lms",
  "dpm_fast",
  "dpm_adaptive",
  "dpmpp_2s_ancestral",
  "dpmpp_2s_ancestral_cfg_pp",
  "dpmpp_sde",
  "dpmpp_sde_gpu",
  "dpmpp_2m",
  "dpmpp_2m_cfg_pp",
  "dpmpp_2m_sde",
  "dpmpp_2m_sde_gpu",
  "dpmpp_2m_sde_heun",
  "dpmpp_2m_sde_heun_gpu",
  "dpmpp_3m_sde",
  "dpmpp_3m_sde_gpu",
  "ddpm",
  "lcm",
  "ipndm",
  "ipndm_v",
  "deis",
  "cfgpp_ud10_ab",
  "res_multistep",
  "res_multistep_cfg_pp",
  "res_multistep_ancestral",
  "res_multistep_ancestral_cfg_pp",
  "gradient_estimation",
  "gradient_estimation_cfg_pp",
  "er_sde",
  "seeds_2",
  "seeds_3",
  "sa_solver",
  "sa_solver_pece",
  "ddim",
  "uni_pc",
  "uni_pc_bh2",
  "legacy_rk",
  "rk",
  "rk_beta",
  "deis_3m_ode",
  "deis_2m_ode",
  "deis_3m",
  "deis_2m",
  "res_6s_ode",
  "res_5s_ode",
  "res_3s_ode",
  "res_2s_ode",
  "res_3m_ode",
  "res_2m_ode",
  "res_6s",
  "res_5s",
  "res_3s",
  "res_2s",
  "res_3m",
  "res_2m",
];
export const H3_DEFAULT_SCHEDULER = "beta";
export const H3_FALLBACK_SCHEDULERS: readonly string[] = [
  "beta",
  "simple",
  "sgm_uniform",
  "karras",
  "exponential",
  "ddim_uniform",
  "normal",
  "linear_quadratic",
  "kl_optimal",
  "FlowMatchEulerDiscreteScheduler",
  "bong_tangent",
  "beta57",
];

export const COLAB_DEFAULT_SAMPLER = H3_DEFAULT_SAMPLER;
export const COLAB_FALLBACK_SAMPLERS: readonly string[] = H3_FALLBACK_SAMPLERS;
export const COLAB_DEFAULT_SCHEDULER = H3_DEFAULT_SCHEDULER;
export const COLAB_FALLBACK_SCHEDULERS: readonly string[] = H3_FALLBACK_SCHEDULERS;

export type ColabVideoPresetSettings = VideoRegenerationSettings & {
  colabSampler?: string;
  colabScheduler?: string;
};

export const COLAB_ALLOWED_LORAS: readonly string[] = [
  "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
  "MinimaxH3/MysticXXX_MMH3-V1.safetensors",
  "MinimaxH3/H3_VBVR_Pro-V2.safetensors",
];

export const COLAB_PROFILE_MODELS: Record<ColabProfileId, string> = {
  dasiwa:
    "MinimaxH3/dasiwa_minimax_h3_ref2va_v5xs_pruned_graviton_int8_row-wise_convrot_runtime_mixed.safetensors",
  cobijada:
    "MinimaxH3/Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors",
  triprism_turbofusion:
    "MinimaxH3/Sulphur3_10ErosMax_SingularityV2_TriPRISM_TurboFusion_realism_int8_convrot.safetensors",
};

export const COLAB_PROFILE_LABELS: Record<ColabProfileId, string> = {
  dasiwa: "DaSiWa V5xs",
  cobijada: "Cobijada",
  triprism_turbofusion: "TriPRISM-TurboFusion",
};

export function normalizeVideoChannel(
  generationChannel: unknown,
  enabled: boolean,
  isWebMode: boolean,
): "local" | "colab" {
  return enabled && isWebMode && generationChannel === "colab" ? "colab" : "local";
}

export function canonicalColabLoraName(
  name: string | undefined,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): string | null {
  const normalized = (name ?? "").trim().replace(/\\/g, "/").toLowerCase();
  if (!normalized) return null;
  return (
    allowedLoras.find(
      (candidate) => candidate.trim().replace(/\\/g, "/").toLowerCase() === normalized,
    ) ?? null
  );
}

export function isAllowedColabLoraName(
  name: string,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): boolean {
  return canonicalColabLoraName(name, allowedLoras) !== null;
}

export function resolveColabAllowedLoras(
  profileStatus: { available?: boolean; allowedLoras?: readonly string[] } | null | undefined,
  fallbackLoraOptions?: readonly string[],
): string[] {
  if (profileStatus?.available && Array.isArray(profileStatus.allowedLoras)) {
    return [...profileStatus.allowedLoras];
  }
  if (profileStatus?.allowedLoras?.length) {
    return [...profileStatus.allowedLoras];
  }
  if (fallbackLoraOptions?.length) {
    return [...fallbackLoraOptions];
  }
  return [...COLAB_ALLOWED_LORAS];
}

export function h3SamplerFromValue(value: unknown, fallback = H3_DEFAULT_SAMPLER): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function h3SamplerFromContent(
  content: Record<string, unknown>,
  fallback = H3_DEFAULT_SAMPLER,
): string {
  return h3SamplerFromValue(content.generationSamplerName, fallback);
}

export function h3SchedulerFromValue(value: unknown, fallback = H3_DEFAULT_SCHEDULER): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function h3SchedulerFromContent(
  content: Record<string, unknown>,
  fallback = H3_DEFAULT_SCHEDULER,
): string {
  return h3SchedulerFromValue(content.generationScheduler, fallback);
}

export function colabSamplerFromValue(value: unknown): string {
  return h3SamplerFromValue(value, COLAB_DEFAULT_SAMPLER);
}

export function colabSamplerFromContent(content: Record<string, unknown>): string {
  return colabSamplerFromValue(content.generationColabSampler);
}

export function colabSchedulerFromValue(value: unknown): string {
  return h3SchedulerFromValue(value, COLAB_DEFAULT_SCHEDULER);
}

export function colabSchedulerFromContent(content: Record<string, unknown>): string {
  return colabSchedulerFromValue(content.generationColabScheduler);
}

function buildOrderedSamplingOptions(
  liveOptions: readonly string[] | undefined,
  fallbackOptions: readonly string[],
  defaultValue: string,
  current: string,
): Array<{ value: string; label: string }> {
  const source = liveOptions?.length ? liveOptions : fallbackOptions;
  const seen = new Set<string>();
  const ordered: string[] = [];
  const pushUnique = (item: string) => {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };
  pushUnique(defaultValue);
  for (const item of source) pushUnique(item);
  pushUnique(current);
  return ordered.map((item) => ({
    value: item,
    label: item,
  }));
}

export function h3SamplerSelectOptions(
  liveOptions: readonly string[] | undefined,
  current: string,
  defaultValue = H3_DEFAULT_SAMPLER,
): Array<{ value: string; label: string }> {
  return buildOrderedSamplingOptions(liveOptions, H3_FALLBACK_SAMPLERS, defaultValue, current);
}

export function h3SchedulerSelectOptions(
  liveOptions: readonly string[] | undefined,
  current: string,
  defaultValue = H3_DEFAULT_SCHEDULER,
): Array<{ value: string; label: string }> {
  return buildOrderedSamplingOptions(liveOptions, H3_FALLBACK_SCHEDULERS, defaultValue, current);
}

export function colabSamplerSelectOptions(
  liveOptions: readonly string[] | undefined,
  current: string,
): Array<{ value: string; label: string }> {
  return h3SamplerSelectOptions(liveOptions, current, COLAB_DEFAULT_SAMPLER);
}

export function colabSchedulerSelectOptions(
  liveOptions: readonly string[] | undefined,
  current: string,
): Array<{ value: string; label: string }> {
  return h3SchedulerSelectOptions(liveOptions, current, COLAB_DEFAULT_SCHEDULER);
}

export function colabSubmitInputExtras(
  channel: "local" | "colab",
  snapshot: { colabSampler?: string; colabScheduler?: string },
): Record<string, unknown> {
  return channel === "colab"
    ? {
      colabSampler: colabSamplerFromValue(snapshot.colabSampler),
      colabScheduler: colabSchedulerFromValue(snapshot.colabScheduler),
    }
    : {};
}

export function withColabSamplerSetting(
  settings: VideoRegenerationSettings | null,
  colabSampler?: unknown,
  colabScheduler?: unknown,
): ColabVideoPresetSettings | null {
  if (!settings) return null;
  const {
    samplerName: _localSampler,
    scheduler: _localScheduler,
    ...rest
  } = settings as VideoRegenerationSettings & { samplerName?: unknown; scheduler?: unknown };
  return {
    ...rest,
    primaryUpscaleFactor: 1.0,
    colabSampler: colabSamplerFromValue(
      colabSampler ?? (settings as ColabVideoPresetSettings).colabSampler,
    ),
    colabScheduler: colabSchedulerFromValue(
      colabScheduler ?? (settings as ColabVideoPresetSettings).colabScheduler,
    ),
    styleLoras: settings.styleLoras.map((slot) => ({
      ...slot,
      applyToSecondary: false,
      applyToSecondPass: false,
    })),
  };
}

export function colabPresetStorageKey(profile: ColabProfileId): string {
  return `infinite-canvas:colab-video-presets:${profile}:v1`;
}

export function colabWorkflowDefaultSettings(profile: ColabProfileId): ColabVideoPresetSettings {
  const isTriprism = profile === "triprism_turbofusion";
  return {
    primaryResolutionMegapixels: 0.8,
    primaryUpscaleFactor: 1.0,
    primaryVideoSteps: isTriprism ? 8 : 5,
    primaryAudioSteps: isTriprism ? 8 : 5,
    colabSampler: COLAB_DEFAULT_SAMPLER,
    colabScheduler: isTriprism ? "beta57" : COLAB_DEFAULT_SCHEDULER,
    loraName: COLAB_ALLOWED_LORAS[0],
    loraStrength: 0.6,
    loraBypassed: isTriprism,
    primaryBrightness: 1.0,
    primaryContrast: 0.8,
    primarySaturation: 1.0,
    styleLoras: isTriprism
      ? []
      : [
        {
          name: COLAB_ALLOWED_LORAS[1],
          strength: 0.35,
          bypassed: false,
          applyToSecondary: false,
          applyToSecondPass: false,
        },
      ],
    diffusionModelName: COLAB_PROFILE_MODELS[profile],
  };
}

export function emptyColabVideoPresetsByProfile(
  storage: PresetStorage,
  parseSettings: (value: unknown) => VideoRegenerationSettings | null,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): Record<ColabProfileId, VideoRegenerationPresetCollection> {
  return {
    dasiwa: loadColabVideoPresets(storage, "dasiwa", parseSettings, allowedLoras),
    cobijada: loadColabVideoPresets(storage, "cobijada", parseSettings, allowedLoras),
    triprism_turbofusion: loadColabVideoPresets(
      storage,
      "triprism_turbofusion",
      parseSettings,
      allowedLoras,
    ),
  };
}

function stripColabPresetUnusedFields(settings: ColabVideoPresetSettings): ColabVideoPresetSettings {
  const {
    durationSeconds: _duration,
    seed: _seed,
    refImageSize: _refImageSize,
    samplerName: _localSampler,
    scheduler: _localScheduler,
    secondaryResolutionMegapixels: _secRes,
    secondarySchedulerSteps: _secSteps,
    secondaryLoraName: _secLora,
    secondaryLoraStrength: _secLoraStrength,
    secondaryLoraBypassed: _secLoraBypassed,
    secondaryBrightness: _secBrightness,
    secondaryContrast: _secContrast,
    secondarySaturation: _secSaturation,
    ...parameters
  } = settings as ColabVideoPresetSettings & {
    durationSeconds?: unknown;
    seed?: unknown;
    refImageSize?: unknown;
  };
  return parameters;
}

function sanitizeColabPresetSettings(
  profile: ColabProfileId,
  settings: ColabVideoPresetSettings,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): ColabVideoPresetSettings {
  const lockedModel = COLAB_PROFILE_MODELS[profile];
  const canonicalPrimaryLora = canonicalColabLoraName(settings.loraName, allowedLoras);
  const fallbackPrimaryLora = allowedLoras[0] ?? "";
  const fallbackStyleLora = allowedLoras[1] ?? allowedLoras[0] ?? "";
  return {
    ...stripColabPresetUnusedFields(settings),
    diffusionModelName: lockedModel,
    primaryUpscaleFactor: 1.0,
    primaryAudioSteps: settings.primaryVideoSteps,
    colabSampler: colabSamplerFromValue(settings.colabSampler),
    colabScheduler: colabSchedulerFromValue(settings.colabScheduler),
    loraName: canonicalPrimaryLora ?? fallbackPrimaryLora,
    loraBypassed: canonicalPrimaryLora ? (settings.loraBypassed ?? false) : true,
    styleLoras: settings.styleLoras.map((slot) => {
      const canonicalStyleLora = canonicalColabLoraName(slot.name, allowedLoras);
      return canonicalStyleLora
        ? { ...slot, name: canonicalStyleLora, applyToSecondary: false, applyToSecondPass: false }
        : {
          ...slot,
          name: fallbackStyleLora,
          bypassed: true,
          applyToSecondary: false,
          applyToSecondPass: false,
        };
    }),
  };
}

export function loadColabVideoPresets(
  storage: PresetStorage,
  profile: ColabProfileId,
  parseSettings: (value: unknown) => VideoRegenerationSettings | null,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): VideoRegenerationPresetCollection {
  const key = colabPresetStorageKey(profile);
  const seededDefaultId = `colab-default-${profile}`;
  const seeded: VideoRegenerationPresetCollection = {
    presets: [
      {
        id: seededDefaultId,
        name: `${COLAB_PROFILE_LABELS[profile]} 默认方案`,
        settings: sanitizeColabPresetSettings(
          profile,
          colabWorkflowDefaultSettings(profile),
          allowedLoras,
        ),
      },
    ],
    defaultPresetId: seededDefaultId,
  };
  try {
    const stored = storage.getItem(key);
    if (stored === null) return seeded;
    const value = JSON.parse(stored);
    if (!value || !Array.isArray(value.presets)) return seeded;
    const presets: VideoRegenerationPreset[] = [];
    for (const entry of value.presets) {
      if (!entry || typeof entry.id !== "string" || !entry.id
        || typeof entry.name !== "string" || !entry.name.trim()
        || presets.some((preset) => preset.id === entry.id)) continue;
      const settings = parseSettings(entry.settings);
      if (settings) {
        const rawEntry = entry.settings && typeof entry.settings === "object"
          ? (entry.settings as Record<string, unknown>)
          : undefined;
        presets.push({
          id: entry.id,
          name: entry.name.trim(),
          settings: sanitizeColabPresetSettings(profile, {
            ...settings,
            colabSampler: colabSamplerFromValue(rawEntry?.colabSampler),
            colabScheduler: colabSchedulerFromValue(rawEntry?.colabScheduler),
          }, allowedLoras),
        });
      }
    }
    return {
      presets,
      defaultPresetId: presets.some((preset) => preset.id === value.defaultPresetId)
        ? value.defaultPresetId : "",
    };
  } catch {
    return seeded;
  }
}

export function saveColabVideoPresets(
  storage: PresetStorage,
  profile: ColabProfileId,
  collection: VideoRegenerationPresetCollection,
  allowedLoras: readonly string[] = COLAB_ALLOWED_LORAS,
): void {
  storage.setItem(keyForColabProfile(profile), JSON.stringify({
    ...collection,
    presets: collection.presets.map((preset) => ({
      ...preset,
      settings: sanitizeColabPresetSettings(
        profile,
        preset.settings as ColabVideoPresetSettings,
        allowedLoras,
      ),
    })),
  }));
}

function keyForColabProfile(profile: ColabProfileId): string {
  return colabPresetStorageKey(profile);
}

/** Node content patch for Colab presets without overwriting local workflow/model bindings. */
export function colabPresetNodePatch(settings: ColabVideoPresetSettings) {
  return {
    generationPrimaryResolution: settings.primaryResolutionMegapixels,
    generationLoraStrength: settings.loraStrength,
    ...(settings.loraName !== undefined ? { generationLoraName: settings.loraName } : {}),
    ...(settings.loraBypassed !== undefined ? { generationLoraBypassed: settings.loraBypassed } : {}),
    generationPrimaryVideoSteps: settings.primaryVideoSteps,
    generationPrimaryAudioSteps: settings.primaryVideoSteps,
    generationColabSampler: colabSamplerFromValue(settings.colabSampler),
    generationColabScheduler: colabSchedulerFromValue(settings.colabScheduler),
    generationPrimaryBrightness: settings.primaryBrightness,
    generationPrimaryContrast: settings.primaryContrast,
    generationPrimarySaturation: settings.primarySaturation,
    generationStyleLoras: settings.styleLoras.map((slot) => ({
      ...slot,
      applyToSecondary: false,
      applyToSecondPass: false,
    })),
  };
}

function isColabProfileId(value: string | undefined): value is ColabProfileId {
  return value === "dasiwa" || value === "cobijada" || value === "triprism_turbofusion";
}

export function resolveColabProfileForSnapshot(
  workflowModuleRevision: string | undefined,
  diffusionModelName: string | undefined,
  activeProfile?: ColabProfileId | null,
  fallbackDraft?: ColabProfileOption,
): ColabProfileId {
  if (activeProfile && isColabProfileId(activeProfile)) return activeProfile;
  if (isColabProfileId(workflowModuleRevision)) {
    return workflowModuleRevision;
  }
  const normalizedModel = (diffusionModelName ?? "").trim().replace(/\\/g, "/").toLowerCase();
  for (const [profile, model] of Object.entries(COLAB_PROFILE_MODELS) as Array<[ColabProfileId, string]>) {
    if (model.toLowerCase() === normalizedModel) return profile;
  }
  return fallbackDraft && isColabProfileId(fallbackDraft) ? fallbackDraft : "dasiwa";
}

export function colabGeneratedVideoWorkflowLabel(
  workflowModuleId?: string,
  workflowModuleRevision?: string,
): string | null {
  if (workflowModuleId !== COLAB_WORKFLOW_MODULE_ID) return null;
  if (isColabProfileId(workflowModuleRevision)) {
    return `Colab 专用 · ${COLAB_PROFILE_LABELS[workflowModuleRevision]} (Fla V3.1 1采 SS)`;
  }
  return COLAB_WORKFLOW_DEFAULT_LABEL;
}
