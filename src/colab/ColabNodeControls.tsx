import type { ReactElement } from "react";
import type { H3StyleLora } from "../styleLoras";
import {
  COLAB_WORKFLOW_DEFAULT_LABEL,
  COLAB_WORKFLOW_MODULE_ID,
  H3_DEFAULT_SAMPLER,
  H3_DEFAULT_SCHEDULER,
  colabPresetNodePatch,
  colabSamplerFromValue,
  colabSamplerSelectOptions,
  colabSchedulerFromValue,
  colabWorkflowDefaultSettings,
  h3SamplerFromValue,
  h3SamplerSelectOptions,
  h3SchedulerFromValue,
  h3SchedulerSelectOptions,
} from "./presets";
import type { ColabNodeContext, ColabProfileId } from "./types";

export type ColabSelectProps = {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  title?: string;
};

export type ColabSelectComponent = (props: ColabSelectProps) => ReactElement;

export function ColabChannelToggle({
  colab,
  channel,
  onSelect,
}: {
  colab?: ColabNodeContext;
  channel: "local" | "colab";
  onSelect: (nextChannel: "local" | "colab") => void;
}) {
  if (!colab?.enabled) return null;
  const { available, configured, profileStatus } = colab;
  return (
    <div
      className="video-workflow-module-select video-channel-select"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span>执行渠道</span>
      <div className="video-channel-options" role="radiogroup" aria-label="视频执行渠道">
        <button
          type="button"
          role="radio"
          aria-checked={channel === "local"}
          className={channel === "local" ? "is-active" : ""}
          onClick={() => onSelect("local")}
        >
          本地
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={channel === "colab"}
          disabled={!available}
          title={available
            ? `提交到 Colab ComfyUI（${profileStatus?.label ?? "已就绪"}）执行并使用 SS_tools 回传`
            : (profileStatus?.error ?? (configured ? "Colab 实例当前不可用" : "管理员尚未配置 Colab ComfyUI 服务地址"))}
          className={channel === "colab" ? "is-active" : ""}
          onClick={() => onSelect("colab")}
        >
          Colab
        </button>
      </div>
    </div>
  );
}

export function ColabLockedWorkflowField({ colab }: { colab?: ColabNodeContext }) {
  const available = Boolean(colab?.available);
  const status = colab?.profileStatus;
  return (
    <div
      className={`video-locked-value ${available ? "" : "is-offline"}`}
      title={available
        ? (status?.workflowLabel ?? COLAB_WORKFLOW_DEFAULT_LABEL)
        : (status?.error ?? "Colab 实例当前未运行或无法连接")}
    >
      {available
        ? (status?.workflowLabel ?? COLAB_WORKFLOW_DEFAULT_LABEL)
        : "Colab 实例未连接（请切回本地）"}
    </div>
  );
}

export function ColabLockedModelField({ colab }: { colab?: ColabNodeContext }) {
  const available = Boolean(colab?.available);
  const status = colab?.profileStatus;
  return (
    <div
      className={`video-locked-value ${available ? "" : "is-offline"}`}
      title={available
        ? (status?.diffusionModelName ?? "")
        : (status?.error ?? "Colab 实例当前未运行")}
    >
      {available && status?.effectiveProfile
        ? `${status.label} · ${status.source === "detected" ? "自动识别锁定" : "手动锁定"}`
        : (status?.error ?? "Colab 实例未连接")}
    </div>
  );
}

export function VideoSamplerSchedulerRow({
  samplerValue,
  schedulerValue,
  samplerOptions,
  schedulerOptions,
  defaultSampler = H3_DEFAULT_SAMPLER,
  defaultScheduler = H3_DEFAULT_SCHEDULER,
  onSamplerChange,
  onSchedulerChange,
  Select,
  ariaPrefix = "",
  isColab = false,
}: {
  samplerValue: string;
  schedulerValue: string;
  samplerOptions?: readonly string[];
  schedulerOptions?: readonly string[];
  defaultSampler?: string;
  defaultScheduler?: string;
  onSamplerChange: (nextValue: string) => void;
  onSchedulerChange: (nextValue: string) => void;
  Select: ColabSelectComponent;
  ariaPrefix?: string;
  isColab?: boolean;
}) {
  const normalizedSampler = h3SamplerFromValue(samplerValue, defaultSampler);
  const normalizedScheduler = h3SchedulerFromValue(schedulerValue, defaultScheduler);
  return (
    <div
      className={`video-sampler-scheduler-row ${isColab ? "is-colab" : ""}`}
      role="group"
      aria-label={`${ariaPrefix}采样器与调度器`}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="video-sampler-scheduler-field">
        <span>K采样器</span>
        <Select
          value={normalizedSampler}
          options={h3SamplerSelectOptions(samplerOptions, normalizedSampler, defaultSampler)}
          ariaLabel={`${ariaPrefix}K采样器`}
          title={`KSamplerSelect：${normalizedSampler}`}
          onChange={onSamplerChange}
        />
      </div>
      <div className="video-sampler-scheduler-field">
        <span>调度器</span>
        <Select
          value={normalizedScheduler}
          options={h3SchedulerSelectOptions(schedulerOptions, normalizedScheduler, defaultScheduler)}
          ariaLabel={`${ariaPrefix}基本调度器`}
          title={`BasicScheduler：${normalizedScheduler}`}
          onChange={onSchedulerChange}
        />
      </div>
    </div>
  );
}

export function ColabSamplerRow({
  colab,
  value,
  schedulerValue,
  onChange,
  onSchedulerChange,
  Select,
}: {
  colab?: ColabNodeContext;
  value: string;
  schedulerValue?: string;
  onChange: (nextValue: string) => void;
  onSchedulerChange?: (nextValue: string) => void;
  Select: ColabSelectComponent;
}) {
  if (onSchedulerChange) {
    return (
      <VideoSamplerSchedulerRow
        samplerValue={colabSamplerFromValue(value)}
        schedulerValue={colabSchedulerFromValue(schedulerValue)}
        samplerOptions={colab?.samplerOptions}
        schedulerOptions={colab?.schedulerOptions}
        onSamplerChange={onChange}
        onSchedulerChange={onSchedulerChange}
        Select={Select}
        ariaPrefix="Colab "
        isColab
      />
    );
  }
  const normalized = colabSamplerFromValue(value);
  return (
    <div
      className="colab-sampler-row"
      role="group"
      aria-label="Colab 采样器"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span>采样器</span>
      <Select
        value={normalized}
        options={colabSamplerSelectOptions(colab?.samplerOptions, normalized)}
        ariaLabel="Colab 采样器"
        title="Colab 1采工作流采样器（默认 euler，可随 Colab 专属预设保存）"
        onChange={onChange}
      />
    </div>
  );
}

export function VideoRegenerationSamplingFields({
  samplerValue,
  schedulerValue,
  samplerOptions,
  schedulerOptions,
  defaultSampler = H3_DEFAULT_SAMPLER,
  defaultScheduler = H3_DEFAULT_SCHEDULER,
  onSamplerChange,
  onSchedulerChange,
  Select,
  ariaPrefix = "",
}: {
  samplerValue?: string;
  schedulerValue?: string;
  samplerOptions?: readonly string[];
  schedulerOptions?: readonly string[];
  defaultSampler?: string;
  defaultScheduler?: string;
  onSamplerChange: (nextValue: string) => void;
  onSchedulerChange: (nextValue: string) => void;
  Select: ColabSelectComponent;
  ariaPrefix?: string;
}) {
  const normalizedSampler = h3SamplerFromValue(samplerValue, defaultSampler);
  const normalizedScheduler = h3SchedulerFromValue(schedulerValue, defaultScheduler);
  return (
    <div className="video-regeneration-sampling-grid">
      <label className="colab-regeneration-sampler-field">
        K采样器
        <Select
          value={normalizedSampler}
          options={h3SamplerSelectOptions(samplerOptions, normalizedSampler, defaultSampler)}
          ariaLabel={`${ariaPrefix}预设 K采样器`}
          title={`KSamplerSelect：${normalizedSampler}`}
          onChange={onSamplerChange}
        />
      </label>
      <label className="colab-regeneration-sampler-field">
        基本调度器
        <Select
          value={normalizedScheduler}
          options={h3SchedulerSelectOptions(schedulerOptions, normalizedScheduler, defaultScheduler)}
          ariaLabel={`${ariaPrefix}预设基本调度器`}
          title={`BasicScheduler：${normalizedScheduler}`}
          onChange={onSchedulerChange}
        />
      </label>
    </div>
  );
}

export function ColabRegenerationSamplerField({
  colabProfile,
  colab,
  value,
  onChange,
  Select,
}: {
  colabProfile?: ColabProfileId;
  colab?: ColabNodeContext;
  value?: string;
  onChange: (nextValue: string) => void;
  Select: ColabSelectComponent;
}) {
  if (!colabProfile) return null;
  const normalized = colabSamplerFromValue(value);
  return (
    <label className="colab-regeneration-sampler-field">
      K采样器
      <Select
        value={normalized}
        options={colabSamplerSelectOptions(colab?.samplerOptions, normalized)}
        ariaLabel="Colab 预设采样器"
        onChange={onChange}
      />
    </label>
  );
}

export function VideoSamplingSnapshotMeta({
  snapshot,
}: {
  snapshot?: {
    channel?: unknown;
    workflowModuleId?: unknown;
    externalProvider?: unknown;
    videoUpscale?: unknown;
    samplerName?: unknown;
    scheduler?: unknown;
    colabSampler?: unknown;
    colabScheduler?: unknown;
  } | null;
}) {
  if (!snapshot || snapshot.externalProvider || snapshot.videoUpscale) {
    return null;
  }
  const isColab = snapshot.channel === "colab" || snapshot.workflowModuleId === COLAB_WORKFLOW_MODULE_ID;
  const sampler = isColab
    ? colabSamplerFromValue(snapshot.colabSampler ?? snapshot.samplerName)
    : h3SamplerFromValue(snapshot.samplerName);
  const scheduler = isColab
    ? colabSchedulerFromValue(snapshot.colabScheduler ?? snapshot.scheduler)
    : h3SchedulerFromValue(snapshot.scheduler);
  return (
    <>
      <div>
        <span>K采样器</span>
        <strong title={sampler}>{sampler}</strong>
      </div>
      <div>
        <span>基本调度器</span>
        <strong title={scheduler}>{scheduler}</strong>
      </div>
    </>
  );
}

export function ColabSnapshotMetaItem({
  snapshot,
}: {
  snapshot?: {
    channel?: unknown;
    workflowModuleId?: unknown;
    externalProvider?: unknown;
    videoUpscale?: unknown;
    samplerName?: unknown;
    scheduler?: unknown;
    colabSampler?: unknown;
    colabScheduler?: unknown;
  } | null;
}) {
  return <VideoSamplingSnapshotMeta snapshot={snapshot} />;
}

/** Kept unconditional so existing Colab-generated video cards keep their badge even if disabled. */
export function ColabVideoChannelBadge({ comfyChannel }: { comfyChannel: unknown }) {
  if (comfyChannel !== "colab") return null;
  return (
    <span
      className="generated-video-channel-badge"
      title="通过 Colab ComfyUI + SS_tools 执行并解码保存"
    >
      Colab
    </span>
  );
}

export type LocalChannelBackupInput = {
  primaryVideoResolution: number;
  primaryVideoSteps: number;
  samplerName: string;
  scheduler: string;
  h3LoraName: string;
  h3LoraStrength: number;
  h3LoraBypassed: boolean;
  primaryBrightness: number;
  primaryContrast: number;
  primarySaturation: number;
  styleLoras: H3StyleLora[];
};

export function buildColabChannelSwitchPatch(
  content: Record<string, unknown>,
  colab: ColabNodeContext | undefined,
  backupInput: LocalChannelBackupInput,
): Record<string, unknown> {
  const localBackup = {
    generationPrimaryResolution: backupInput.primaryVideoResolution,
    generationPrimaryVideoSteps: backupInput.primaryVideoSteps,
    generationSamplerName: backupInput.samplerName,
    generationScheduler: backupInput.scheduler,
    generationLoraName: backupInput.h3LoraName,
    generationLoraStrength: backupInput.h3LoraStrength,
    generationLoraBypassed: backupInput.h3LoraBypassed,
    generationPrimaryBrightness: backupInput.primaryBrightness,
    generationPrimaryContrast: backupInput.primaryContrast,
    generationPrimarySaturation: backupInput.primarySaturation,
    generationStyleLoras: backupInput.styleLoras.map((slot) => ({ ...slot })),
  };
  const targetProfile: ColabProfileId = colab?.profileStatus?.effectiveProfile ?? "dasiwa";
  const profileCollection = colab?.presetsByProfile[targetProfile];
  const defaultColabPreset = profileCollection?.presets.find(
    (preset) => preset.id === profileCollection.defaultPresetId,
  ) ?? profileCollection?.presets[0];
  const colabSettings = defaultColabPreset?.settings ?? colabWorkflowDefaultSettings(targetProfile);
  return {
    ...content,
    localChannelBackup: localBackup,
    generationChannel: "colab",
    ...colabPresetNodePatch(colabSettings),
    status: "idle",
    validationMessage: "",
  };
}

export function buildLocalChannelRestorePatch(
  content: Record<string, unknown>,
): Record<string, unknown> {
  const backup = content.localChannelBackup;
  const restored = backup && typeof backup === "object" && !Array.isArray(backup)
    ? (backup as Record<string, unknown>)
    : {};
  const nextContent: Record<string, unknown> = {
    ...content,
    ...restored,
    generationChannel: "local",
    status: "idle",
    validationMessage: "",
  };
  delete nextContent.localChannelBackup;
  delete nextContent.generationColabSampler;
  delete nextContent.generationColabScheduler;
  return nextContent;
}
