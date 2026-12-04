import { withSubmissionWaitNotice } from "./video/submissionWait";
import { takeUploadedVideoMetadata } from "./media/uploadedVideoMetadata";
import { videoAssetLayout } from "./media/videoAssetLayout";
import { measureImageUrl, withGeneratedImageLayout } from "./media/generatedImageLayout";
import { latestGeneratorResult } from "./canvas/generatorResults";
import type { ComfySocket } from "./web/comfySocket";
import { generatedVideoDeletionPaths } from "./web/outputFiles";
import { WebRequestTimeoutError } from "./web/requestTimeout";
import { recoverableWebGenerationFailure } from "./web/generationRequest";
import { imageRegenerationPrompt, type WebImagePromptRequest } from "./web/imageGenerationPrompt";
import { deduplicateRegenerationPromptOptions } from "./video/regenerationPromptOptions";
import { choiceKey, createChoiceStore } from "./workflow/choiceCache";
import { convertLegacyImageNodeContent, needsLegacyImageConversion, NODE_SHELL_VERSION } from "./workflow/legacyImageNode";
import {
  buildOperationRequest,
  choiceInDirectories,
  controlValue,
  settingControl,
  operationRequestError,
  imageConnectionLimitError,
  isImageConnectionLimitNotice,
  UPSCALE_OPERATION,
  upscaleModuleFor,
  WORKFLOW_NODE_SHELL,
  type ComfyFilesOption,
  type ControlValues,
  type OperationDescription,
  type PackageDescription,
  type WorkflowMediaItem,
} from "./workflow/workflowPackage";
import { generationQueuePositions } from "./generationQueuePositions";
import { VideoPosterViewportCache } from "./VideoPosterViewportCache";
import { summarizeProject } from "./projects/projectSummaries";
import { GraphRelations } from "./canvas/graphRelations";
import { NodeHandleScaleSync } from "./canvas/NodeHandleScaleSync";
import { initialCanvasViewport, readCanvasViewport, saveCanvasViewport } from "./canvas/viewport";
import type { SetStateAction } from "react";
import { ComfyStatusIndicators } from "./ComfyStatusIndicators";
import { comfyStatusMessage, createComfyPreviewReceiver, livePreviewResources } from "./comfyLivePreview";
import {
  loadVideoRegenerationPresets,
  matchingVideoRegenerationPreset,
  reorderVideoRegenerationPresets,
  saveVideoRegenerationPresets,
  videoPresetNodePatch,
  videoNodeExtraParameters,
  videoNodeSecondaryColors,
} from "./video/videoRegenerationPresets";
import type { VideoRegenerationPresetCollection, VideoRegenerationSettings } from "./video/videoRegenerationPresets";
import {
  COLAB_CHANNEL_ENABLED,
  COLAB_LIVE_PREVIEW_NODE_ID,
  COLAB_PROFILE_LABELS,
  COLAB_PROFILE_MODELS,
  COLAB_WORKFLOW_MODULE_ID,
  H3_DEFAULT_SAMPLER,
  H3_FALLBACK_SAMPLERS,
  H3_FALLBACK_SCHEDULERS,
  colabPresetNodePatch,
  colabProxyServerUrl,
  colabSamplerFromContent,
  colabSamplerFromValue,
  colabSchedulerFromContent,
  colabSchedulerFromValue,
  colabSubmitInputExtras,
  colabWorkflowDefaultSettings,
  h3SamplerFromContent,
  h3SamplerFromValue,
  h3SchedulerFromContent,
  h3SchedulerFromValue,
  isAllowedColabLoraName,
  resolveColabAllowedLoras,
  resolveColabProfileForSnapshot,
  useColabChannel,
  withColabSamplerSetting,
  type ColabProfileId,
  type ColabVideoPresetSettings,
} from "./colab";
import {
  EXTERNAL_PROVIDER_LABELS,
  isExternalVideoChannel,
  normalizeVideoExecutionChannel,
  resolveExternalModelSpec,
  useExternalProviders,
} from "./providers";
import { findDuplicateVideoRequest } from "./video/activeVideoSeed";
import { VideoRegenerationDialogs } from "./video/VideoRegenerationDialogs";
import { useVideoUpscale } from "./video/useVideoUpscale";
import { VideoUpscaleDialog } from "./video/VideoUpscaleDialog";
import type { VideoUpscaleSnapshot } from "./video/videoUpscale";
import {
  isReferenceLimitNotice,
  referenceBatchConnectionError,
  referenceConnectionError,
  referenceConnectionLimitApplies,
  referenceCounts,
  referenceLimits,
  referenceModuleFor,
  referenceSubmitError,
} from "./video/referenceLimits";
import { SecondarySampleDialog } from "./video/SecondarySampleDialog";
import { h3StyleLorasFromContent, styleLoraValidationError, usedStyleLoras, styleLoraUsageFromSnapshot } from "./styleLoras";
import { Channel, invoke } from "@tauri-apps/api/core";
import { currentSampler, samplerDefaults, samplerDraftDefaults } from "./workflow/samplerSetting";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Background,
  BackgroundVariant,
  Connection,
  ControlButton,
  Controls,
  Edge,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  ViewportPortal,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStoreApi,
} from "@xyflow/react";
import {
  ArrowLeft,
  Check,
  Clapperboard,
  Copy,
  DatabaseBackup,
  Download,
  FileText,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  History,
  Image as ImageIcon,
  Info,
  Link2,
  LockKeyhole,
  Map as MapIcon,
  Minimize2,
  Moon,
  Palette,
  Pencil,
  Radio,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  Sun,
  Trash2,
  Upload,
  Unlink2,
  X
} from "lucide-react";
import {
  MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import suCanvasLogo from "../src-tauri/icons/128x128@2x.png";
import "./App.css";
import type {
  AlignmentGuide,
  AppBackupSummary,
  AppLockStatus,
  AppRestoreSummary,
  CancelFolderResult,
  CanvasContextMenuState,
  CanvasEdgeData,
  CanvasFlowNode,
  CanvasNodeBounds,
  CanvasNodeData,
  CanvasRecord,
  CanvasUndoEntry,
  ComfyClientTaskStatus,
  ComfySubmitResult,
  CreateEmptyFolderResult,
  CreateNodeResult,
  DeleteFolderResult,
  DeletedBatch,
  EdgeRecord,
  GenerationSnapshot,
  GroupNodesIntoFolderResult,
  H3LoraPreferencePatch,
  ImageDeletionRequest,
  ImageRecoverySnapshot,
  JsonObject,
  MergeFoldersResult,
  NodeClipboard,
  NodeClipboardEdge,
  NodePatch,
  NodeRecord,
  PersistedComfyTask,
  ResizeImageResult,
  RestoreNodeReplacementResult,
  RuntimeInfo,
  SecondarySampleDraft,
  SecondarySampleOverrides,
  SpacingGuide,
  StoryboardReferenceSelection,
  UiFontSize,
  VideoAspectRatio,
  VideoDeletionChoice,
  VideoDeletionRequest,
  ImageExecutionRequest,
  VideoExecutionChannel,
  VideoExecutionOptions,
  VideoGenerationMode,
  VideoRegenerationDraft,
  VideoRegenerationNumericField,
  VideoRegenerationPromptOption,
  VideoRegenerationRequest,
  VisibleNodeCacheEntry,
  WorkflowBindings,
  WorkflowAdapter,
  WorkflowUiSchema,
  WorkflowCapability,
  WorkflowModuleRecord,
  WorkflowModuleValidation,
  WorkflowVariant,
  WorkspaceSnapshot,
} from "./CanvasNode";
import {
  ALIGNMENT_SNAP_TOLERANCE_PX,
  AUDIO_NODE_MIN_HEIGHT,
  CANVAS_GRID_SIZE,
  COMFYUI_SERVER_URL_STORAGE_KEY,
  COMFY_TASK_STORAGE_KEY,
  DEFAULT_COMFYUI_SERVER_URL,
  DEFAULT_H3_DIFFUSION_MODEL_NAME,
  DEFAULT_H3_FLA_REFERENCE_V3_WORKFLOW_PATH,
  DEFAULT_H3_LORA_NAME,
  DEFAULT_H3_REFERENCE_WORKFLOW_PATH,
  DEFAULT_KREA2_IMAGE_EDIT_WORKFLOW_PATH,
  DEFAULT_KREA2_IMAGE_WORKFLOW_PATH,
  EMPTY_NODE_RECORDS,
  GENERATED_IMAGE_CHROME_HEIGHT,
  GENERATED_VIDEO_FOOTER_HEIGHT,
  GENERATED_VIDEO_PORTRAIT_PREVIEW_WIDTH,
  H3_LORA_PREFERENCE_STORAGE_KEY,
  H3_MODEL_PARAMETERS_STORAGE_KEY,
  H3_REFERENCE_WORKFLOW_STORAGE_KEY,
  IMAGE_NODE_CHROME_HEIGHT,
  LEGACY_VIDEO_GENERATION_NODE_WIDTH,
  LIVE_COMFY_PREVIEW_EVENT,
  PRIVATE_PROJECT_VISIBILITY_STORAGE_KEY,
  SHOW_NODE_SEARCH,
  UI_FONT_SIZE_STORAGE_KEY,
  VIDEO_GENERATION_DEFAULTS_BY_WORKFLOW_STORAGE_KEY,
  VIDEO_GENERATION_DEFAULTS_STORAGE_KEY,
  VIDEO_GENERATION_NODE_WIDTH,
  VIDEO_NODE_BASE_HEIGHT,
  VIDEO_NODE_COMPACT_BASE_HEIGHT,
  VIDEO_REGENERATION_NUMBER_CONFIG,
  WORKFLOW_MODULE_DEFAULTS_STORAGE_KEY,
  WORKFLOW_MODULE_SLOTS,
  WORKFLOW_MODULE_VISIBLE_IDS_STORAGE_KEY,
  WORKFLOW_PACKAGE_ENGINE,
  WORKFLOW_VIDEO_VARIANTS,
  activePromptVersionFromContent,
  activeTextInputFromContent,
  appendUniqueById,
  batchGenerationPreviewStep,
  boundsIntersect,
  canvasGridColor,
  canvasNodeBounds,
  comfyOutputFromContent,
  comfyPreviewRequestId,
  comfyProgressFromSocketData,
  copiedNodeContentForProject,
  copiedPromptVersionContent,
  copiedVideoGenerationContent,
  edgeTypes,
  findEdgeAlignment,
  findEqualSpacing,
  fixedSeedFromContent,
  frameRoleFromContent,
  generatedPreviewPosition,
  generatedPreviewPositionBelow,
  generatedSeedsFromContent,
  generatedVideoPreviewWidthForRatio,
  generationSnapshotFromContent,
  guidesEqual,
  h3DiffusionModelNameFromContent,
  nodeH3DiffusionModelName,
  h3LoraBypassedFromContent,
  h3LoraNameFromContent,
  h3LoraPreferenceFromStorage,
  h3LoraStrengthFromContent,
  h3ModelParametersFromStorage,
  h3SecondaryLoraBypassedFromContent,
  h3SecondaryLoraNameFromContent,
  h3SecondaryLoraStrengthFromContent,
  h3StyleLoraApplyToSecondaryFromContent,
  h3StyleLoraBypassedFromContent,
  h3StyleLoraNameFromContent,
  h3StyleLoraStrengthFromContent,
  imageGenerationAutoHeight,
  incomingNodePosition,
  informationFromContent,
  isContentIterationContent,
  isImageComfyTask,
  isSecondaryComfyTask,
  loadImageNaturalSize,
  mappedComfyOutputPath,
  nodeRecordArraysEqual,
  nodeTypes,
  nonOverlappingNodePosition,
  openComfyProgressSocket,
  orderedNodeRecordsFromContent,
  persistedComfyTaskFromPlaceholder,
  persistedComfyTasksFromStorage,
  primaryUpscaleFactorFromContent,
  primaryVideoResolutionFromContent,
  primaryVideoStepsFromContent,
  promptDurationSecondsFromVersion,
  promptVersionsFromContent,
  randomFixedSeed,
  recordAtCurrentFlowPosition,
  refImageSizeFromContent,
  referenceSelectionFromContent,
  resolveStoryboardReferenceSelection,
  sameH3DiffusionModelName,
  sameH3LoraName,
  secondarySchedulerStepsFromContent,
  secondaryVideoResolutionFromContent,
  seedModeFromContent,
  snapCanvasCoordinate,
  strictPromptTagsFromContent,
  textFromContent,
  toFlowEdge,
  validCanvasColor,
  validExecutionElapsedSeconds,
  videoAspectRatioFromContent,
  videoAspectRatioValue,
  videoDurationFromContent,
  videoExecutionChannelFromContent,
  videoGenerationAutoHeight,
  videoGenerationDefaultsByWorkflowFromStorage,
  videoGenerationDefaultsFromStorage,
  videoGenerationModeFromContent,
  workflowBindingsFromDraft,
  workflowCapabilityForVideoMode,
  workflowModuleDefaultsFromStorage,
  workflowModuleFamilyKey,
  workflowModuleVisibleIdsFromStorage,
  workflowSlotForModule,
  workflowSlotForVideoMode
} from "./CanvasNode";
import { ProjectHome } from "./projects/ProjectHome";
import {
  isAdministrator,
  ownerLabel,
  pasteAllowed,
  projectSection,
  readOnlyCanvas,
  requestEditMode,
  useAccess
} from "./account/access";
import { CanvasAccessChip, CanvasPresenceAvatars } from "./canvas/CanvasAccessIndicators";
import { CanvasIdBadge } from "./canvas/CanvasIdBadge";
import {
  computeNodeFocusViewport,
  findNodesByIdQuery,
  normalizeNodeIdSearchQuery,
} from "./canvas/nodeSearch";
import { CanvasReadOnlyContext } from "./canvas/readOnly";
import {
  ACCESS_EVENT,
  accessChangeAction,
  accessChangeNotice,
  othersPresent,
  useCanvasPresence,
  type AccessChange
} from "./account/presence";
import { AppLockScreen } from "./security/AppLockScreen";
import { BackupSettingsPanel } from "./settings/BackupSettingsPanel";
import { GeneralSettingsPanel } from "./settings/GeneralSettingsPanel";
import { ImageModelSettingsPanel } from "./settings/ImageModelSettingsPanel";
import { PrivacySettingsPanel } from "./settings/PrivacySettingsPanel";
import { SecuritySettingsPanel } from "./settings/SecuritySettingsPanel";
import { VideoDefaultsSettingsPanel } from "./settings/VideoDefaultsSettingsPanel";
import { VideoModelSettingsPanel } from "./settings/VideoModelSettingsPanel";
import { WorkflowSettingsPanel } from "./settings/WorkflowSettingsPanel";

/** Connection refusals for a full input (reference or image-edit) go to the top notice as well as the status bar. */
const isConnectionLimitNotice = (message: string | null | undefined) =>
  isReferenceLimitNotice(message) || isImageConnectionLimitNotice(message);

const H3_FLA_REFERENCE_V3_BINDINGS: WorkflowBindings = {
  promptNodeId: "138",
  seedNodeId: "129",
  durationNodeId: "132",
  primaryResolutionNodeId: "115",
  secondaryResolutionNodeId: "398",
  primaryLoraNodeId: "147",
  secondaryLoraNodeId: "401",
  primaryStyleLoraNodeId: "9200",
  secondaryStyleLoraNodeId: "9201",
  primaryStyleLoraNodeIds: ["9200", "9500", "9502", "9504", "9506", "9508"],
  secondaryStyleLoraNodeIds: ["9201", "9501", "9503", "9505", "9507", "9509"],
  primarySolAttnNodeId: "",
  secondarySolAttnNodeId: "9202",
  primarySamplerNodeId: "125",
  primaryModelTargetNodeId: "142",
  primaryStepsNodeId: "124",
  primaryVideoStepsInputName: "steps",
  primaryAudioStepsInputName: "",
  primaryUpscaleNodeId: "210",
  livePreviewNodeId: "141",
  secondarySchedulerNodeId: "391",
  secondaryGuiderNodeId: "393",
  primaryOutputNodeId: "221",
  secondaryOutputNodeId: "397",
  primaryColorNodeId: "259",
  secondaryColorNodeId: "403",
  cleanVideoNodeId: "9000",
  cleanSaveNodeId: "9001",
  secondaryVideoInputNodeId: "9002",
  conditioningNodeId: "136",
  audioNodeIds: ["268", "270", "9607"],
  imageNodeIds: ["139", "258", "263", "264", "266", "262", "261", "265", "267"],
  primaryAudioOutputNodeId: "218",
  primaryAudioOutputIndex: 0,
  secondaryAudioOutputNodeId: "218",
  secondaryAudioOutputIndex: 0,
  secondaryResizeNodeId: "383",
  secondaryAudioEncodeNodeId: "388",
  diffusionModelNodeId: "127",
  diffusionModelClassType: "UNETLoader",
  diffusionModelDirectory: "MinimaxH3",
  secondaryDiffusionModelNodeId: "358",
  loraClassType: "LoraLoaderModelOnly",
  loraDirectory: "MinimaxH3",
};



function livePreviewNodeIdForBindings(bindings: WorkflowBindings | undefined): string {
  return bindings?.livePreviewNodeId.trim() ?? "";
}

function workflowUsesSharedPrimarySteps(workflowModule: WorkflowModuleRecord | undefined): boolean {
  return Boolean(workflowModule && !workflowModule.bindings.primaryAudioStepsInputName.trim());
}

function videoRegenerationSettingsFromValue(value: unknown): VideoRegenerationSettings | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const numbers = {} as Record<Exclude<VideoRegenerationNumericField, "durationSeconds">, number>;
  for (const field of Object.keys(VIDEO_REGENERATION_NUMBER_CONFIG) as VideoRegenerationNumericField[]) {
    if (field === "durationSeconds") continue;
    const number = source[field];
    if (field.startsWith("secondary") && number === undefined) continue;
    const { min, max, step } = VIDEO_REGENERATION_NUMBER_CONFIG[field];
    if (typeof number !== "number" || !Number.isFinite(number) || number < min || number > max
      || (step === 1 && !Number.isInteger(number))) return null;
    numbers[field] = number;
  }
  if (numbers.primaryAudioSteps < numbers.primaryVideoSteps
    || !Array.isArray(source.styleLoras)) return null;
  const styleLoras = h3StyleLorasFromContent(source);
  if (styleLoraValidationError(styleLoras)) return null;
  if (source.loraName !== undefined && typeof source.loraName !== "string") return null;
  if (source.secondaryLoraName !== undefined && typeof source.secondaryLoraName !== "string") return null;
  if (source.loraBypassed !== undefined && typeof source.loraBypassed !== "boolean") return null;
  if (source.secondaryLoraBypassed !== undefined && typeof source.secondaryLoraBypassed !== "boolean") return null;
  let samplerName: string | undefined;
  if (source.samplerName !== undefined) {
    if (typeof source.samplerName !== "string") return null;
    const trimmed = source.samplerName.trim();
    if (!trimmed || trimmed.length > 128 || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
    samplerName = trimmed;
  }
  let scheduler: string | undefined;
  if (source.scheduler !== undefined) {
    if (typeof source.scheduler !== "string") return null;
    const trimmed = source.scheduler.trim();
    if (!trimmed || trimmed.length > 128 || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
    scheduler = trimmed;
  }
  return {
    ...numbers, styleLoras,
    ...(typeof source.diffusionModelName === "string" && source.diffusionModelName.trim()
      ? { diffusionModelName: source.diffusionModelName.trim() } : {}),
    ...(typeof source.loraName === "string" ? { loraName: source.loraName.trim() } : {}),
    ...(typeof source.secondaryLoraName === "string" ? { secondaryLoraName: source.secondaryLoraName.trim() } : {}),
    ...(typeof source.loraBypassed === "boolean" ? { loraBypassed: source.loraBypassed } : {}),
    ...(typeof source.secondaryLoraBypassed === "boolean" ? { secondaryLoraBypassed: source.secondaryLoraBypassed } : {}),
    ...(samplerName !== undefined ? { samplerName } : {}),
    ...(scheduler !== undefined ? { scheduler } : {}),
  };
}

function isHighlightedMinimapVideo(record: NodeRecord | undefined): boolean {
  if (record?.kind !== "generated-video") return false;
  if (record.content.generationPlaceholder === true) {
    return ["running", "pending", "queued", "cancelling"].includes(String(record.content.status));
  }
  return typeof record.content.videoUrl === "string"
    && Boolean(record.content.videoUrl)
    && record.content.hasBeenPlayed === false;
}

function videoInputMediaKind(record: NodeRecord): "image" | "audio" | "video" | null {
  if (record.kind === "image" || record.kind === "generated-image") return "image";
  if (record.kind === "audio" || record.kind === "video") return record.kind;
  return null;
}

const NO_CHOICES: string[] = [];

// Admin on another user's private canvas without edit mode (Web).
const READ_ONLY_NOTICE = "这是其他用户的私有画布，开启编辑模式后才能修改";

interface CanvasNodeLocateEvent {
  canvasId: string;
  nodeId: string;
  query?: string;
  title?: string;
  kind?: string;
  openCanvas?: boolean;
  ancestors?: CanvasRecord[];
  source?: string;
  requestedAt?: string;
}

interface NodeSearchFeedback {
  kind: "located" | "not-found" | "empty";
  text: string;
  query: string;
  matchIndex?: number;
  matchCount?: number;
}

function CanvasWorkspace() {
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [minimapHidden, setMinimapHidden] = useState(false);
  const [hideUnselectedEdges, setHideUnselectedEdges] = useState(
    () => window.localStorage.getItem("infinite-canvas:hide-unselected-edges") === "true",
  );

  useEffect(() => {
    window.localStorage.setItem("infinite-canvas:hide-unselected-edges", String(hideUnselectedEdges));
  }, [hideUnselectedEdges]);
  const [showStatusBar, setShowStatusBar] = useState(
    () => window.localStorage.getItem("infinite-canvas:show-status-bar") === "true",
  );

  useEffect(() => {
    window.localStorage.setItem("infinite-canvas:show-status-bar", String(showStatusBar));
  }, [showStatusBar]);
  const [canvasName, setCanvasName] = useState("SuCanvas");
  const [editingProjectName, setEditingProjectName] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [projects, setProjectSummaries] = useState<WorkspaceSnapshot[]>([]);
  const setProjects = useCallback((update: SetStateAction<WorkspaceSnapshot[]>) => {
    setProjectSummaries((current) => {
      const next = typeof update === "function" ? update(current) : update;
      return next.map(summarizeProject);
    });
  }, []);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [canvasPath, setCanvasPath] = useState<CanvasRecord[]>([]);
  const [canvasBackground, setCanvasBackground] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] = useState<"general" | "workflows" | "video-defaults" | "video-model" | "image-model" | "backup" | "privacy" | "security">("general");
  const [appBackupBusy, setAppBackupBusy] = useState(false);
  const [appBackupMessage, setAppBackupMessage] = useState("");
  const [appBackupMessageKind, setAppBackupMessageKind] = useState<"success" | "error">("success");
  const [appBackupRestorePath, setAppBackupRestorePath] = useState<string | null>(null);
  const [showPrivateProjects, setShowPrivateProjects] = useState(() =>
    window.localStorage.getItem(PRIVATE_PROJECT_VISIBILITY_STORAGE_KEY) !== "false",
  );
  const [privateProjectVisibilityUnlockOpen, setPrivateProjectVisibilityUnlockOpen] = useState(false);
  const [privateProjectVisibilityPassword, setPrivateProjectVisibilityPassword] = useState("");
  const [privateProjectVisibilityUnlockBusy, setPrivateProjectVisibilityUnlockBusy] = useState(false);
  const [privateProjectVisibilityUnlockError, setPrivateProjectVisibilityUnlockError] = useState("");
  const [privateProjectSearch, setPrivateProjectSearch] = useState("");
  const [privateProjectBusyId, setPrivateProjectBusyId] = useState<string | null>(null);
  const [appLockEnabled, setAppLockEnabled] = useState(false);
  const [appLockStatusReady, setAppLockStatusReady] = useState(false);
  const [appLockCurrentPassword, setAppLockCurrentPassword] = useState("");
  const [appLockNewPassword, setAppLockNewPassword] = useState("");
  const [appLockConfirmPassword, setAppLockConfirmPassword] = useState("");
  const [appLockPasswordVisible, setAppLockPasswordVisible] = useState(false);
  const [appLockBusy, setAppLockBusy] = useState(false);
  const [appLockMessage, setAppLockMessage] = useState("");
  const [appLockMessageKind, setAppLockMessageKind] = useState<"success" | "error">("success");
  const [comfyOutputRoot, setComfyOutputRoot] = useState(() =>
    window.localStorage.getItem("infinite-canvas:comfy-output-root") ?? "",
  );
  const [comfyOutputRootDraft, setComfyOutputRootDraft] = useState(() =>
    window.localStorage.getItem("infinite-canvas:comfy-output-root") ?? "",
  );
  const [comfyInputRoot, setComfyInputRoot] = useState(() =>
    window.localStorage.getItem("infinite-canvas:comfy-input-root") ?? "",
  );
  const [comfyInputRootDraft, setComfyInputRootDraft] = useState(() =>
    window.localStorage.getItem("infinite-canvas:comfy-input-root") ?? "",
  );
  const [comfyUiServerUrl, setComfyUiServerUrl] = useState(() =>
    window.localStorage.getItem(COMFYUI_SERVER_URL_STORAGE_KEY) ?? DEFAULT_COMFYUI_SERVER_URL,
  );
  const [comfyUiServerUrlDraft, setComfyUiServerUrlDraft] = useState(() =>
    window.localStorage.getItem(COMFYUI_SERVER_URL_STORAGE_KEY) ?? DEFAULT_COMFYUI_SERVER_URL,
  );
  const [comfySettingsBusy, setComfySettingsBusy] = useState(false);
  const [comfySettingsError, setComfySettingsError] = useState("");
  const [comfyConnectionRevision, setComfyConnectionRevision] = useState(0);
  const [h3WorkflowPath, setH3WorkflowPath] = useState(() =>
    window.localStorage.getItem(H3_REFERENCE_WORKFLOW_STORAGE_KEY)
    ?? DEFAULT_H3_REFERENCE_WORKFLOW_PATH,
  );
  const [h3WorkflowPathDraft, setH3WorkflowPathDraft] = useState(() =>
    window.localStorage.getItem(H3_REFERENCE_WORKFLOW_STORAGE_KEY)
    ?? DEFAULT_H3_REFERENCE_WORKFLOW_PATH,
  );
  const [projectHomeReady, setProjectHomeReady] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState<WorkspaceSnapshot | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectShared, setNewProjectShared] = useState(false);
  const [sharingBusyId, setSharingBusyId] = useState<string | null>(null);
  const [copyingProjectId, setCopyingProjectId] = useState<string | null>(null);
  // Web accounts: role, edit mode and the open canvas's owner decide what the UI offers.
  const { user: accessUser, editModeActive } = useAccess();
  const colab = useColabChannel({
    accessUser,
    comfyConnectionRevision,
    parseSettings: videoRegenerationSettingsFromValue,
  });
  const activeColabAllowedLoras = useMemo(
    () => resolveColabAllowedLoras(colab.profileStatus, colab.loraOptions),
    [colab.loraOptions, colab.profileStatus],
  );
  const externalProviders = useExternalProviders({
    enabled: import.meta.env.MODE === "web",
    authenticated: Boolean(accessUser),
  });
  // CANVAS-012c3: who else is on the canvas on screen (Web accounts only).
  const presentUsers = useCanvasPresence(
    canvasPath.length ? canvasPath[canvasPath.length - 1].id : null,
    import.meta.env.MODE === "web" && Boolean(accessUser),
  );
  const openRootIdRef = useRef<string | null>(null);
  openRootIdRef.current = canvasPath[0]?.id ?? null;
  const globalAdmin = isAdministrator(accessUser);
  const activeCanvasRecordRef = useRef<CanvasRecord | null>(null);
  const canvasReadOnlyRef = useRef(false);
  const canDeleteFilesRef = useRef(true);
  canDeleteFilesRef.current = import.meta.env.MODE !== "web" || globalAdmin;
  const [projectColumns, setProjectColumns] = useState(() => {
    const saved = Number(window.localStorage.getItem("infinite-canvas:project-columns"));
    return Number.isFinite(saved) && saved >= 3 && saved <= 8 ? saved : 4;
  });
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    window.localStorage.getItem("infinite-canvas:theme") === "light" ? "light" : "dark",
  );
  const [uiFontSize, setUiFontSize] = useState<UiFontSize>(() =>
    window.localStorage.getItem(UI_FONT_SIZE_STORAGE_KEY) === "medium" ? "medium" : "small",
  );
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [search, setSearch] = useState("");
  const [nodeSearchOpen, setNodeSearchOpen] = useState(false);
  const [nodeSearchBusy, setNodeSearchBusy] = useState(false);
  const [nodeSearchFeedback, setNodeSearchFeedback] = useState<NodeSearchFeedback | null>(null);
  const [searchLocatedNodeId, setSearchLocatedNodeId] = useState<string | null>(null);
  const searchLocateTimerRef = useRef<number | null>(null);
  const searchLocateFrameRef = useRef<number | null>(null);
  const nodeSearchInputRef = useRef<HTMLInputElement | null>(null);
  const nodeSearchSequenceRef = useRef(0);
  const [relationAnchorId, setRelationAnchorId] = useState<string | null>(null);
  const [ctrlNodeSelectionActive, setCtrlNodeSelectionActive] = useState(false);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [middlePanActive, setMiddlePanActive] = useState(false);
  const [notice, setNoticeValue] = useState("正在打开画布…");
  const [noticeToastMessage, setNoticeToastMessage] = useState("");
  const [noticeToastSequence, setNoticeToastSequence] = useState(0);
  const [noticeToastVisible, setNoticeToastVisible] = useState(false);
  const setNotice = useCallback((message: string) => {
    setNoticeValue(message);
  }, []);
  const showGlobalNotice = useCallback((message: string) => {
    setNoticeValue(message);
    setNoticeToastMessage(message);
    setNoticeToastSequence((current) => current + 1);
  }, []);
  const clearSearchLocateHighlight = useCallback(() => {
    if (searchLocateTimerRef.current !== null) {
      window.clearTimeout(searchLocateTimerRef.current);
      searchLocateTimerRef.current = null;
    }
    if (searchLocateFrameRef.current !== null) {
      window.cancelAnimationFrame(searchLocateFrameRef.current);
      searchLocateFrameRef.current = null;
    }
    setSearchLocatedNodeId(null);
  }, []);
  const triggerSearchLocateHighlight = useCallback((nodeId: string) => {
    clearSearchLocateHighlight();
    searchLocateFrameRef.current = window.requestAnimationFrame(() => {
      searchLocateFrameRef.current = null;
      setSearchLocatedNodeId(nodeId);
      searchLocateTimerRef.current = window.setTimeout(() => {
        searchLocateTimerRef.current = null;
        setSearchLocatedNodeId((current) => (current === nodeId ? null : current));
      }, 2600);
    });
  }, [clearSearchLocateHighlight]);
  const resetNodeSearchState = useCallback((closePanel = false) => {
    nodeSearchSequenceRef.current += 1;
    setSearch("");
    setNodeSearchBusy(false);
    setNodeSearchFeedback(null);
    clearSearchLocateHighlight();
    if (closePanel) {
      setNodeSearchOpen(false);
    }
  }, [clearSearchLocateHighlight]);
  useEffect(() => clearSearchLocateHighlight, [clearSearchLocateHighlight]);
  useEffect(() => {
    if (!nodeSearchOpen) return;
    const frame = window.requestAnimationFrame(() => {
      nodeSearchInputRef.current?.focus();
      nodeSearchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [nodeSearchOpen]);
  const [h3LoraOptions, setH3LoraOptions] = useState<string[]>([]);
  // CANVAS-024c: package descriptions of the image modules (the generic node draws itself from
  // them) and the ComfyUI file lists their select controls choose from.
  const [workflowPackages, setWorkflowPackages] = useState<Record<string, PackageDescription>>({});
  const [workflowPackageFailures, setWorkflowPackageFailures] = useState<Record<string, string>>({});
  const workflowChoices = useMemo(() => createChoiceStore(), []);
  const [workflowChoicesVersion, setWorkflowChoicesVersion] = useState(0);
  const workflowChoiceRequests = useRef(new Set<string>());
  const [h3LoraCatalogLoaded, setH3LoraCatalogLoaded] = useState(false);
  const [h3LoraPreference, setH3LoraPreference] = useState(h3LoraPreferenceFromStorage);
  const [h3DiffusionModelOptions, setH3DiffusionModelOptions] = useState<string[]>([DEFAULT_H3_DIFFUSION_MODEL_NAME]);
  const [h3DiffusionModelCatalogLoaded, setH3DiffusionModelCatalogLoaded] = useState(false);
  const [h3SamplerOptions, setH3SamplerOptions] = useState<string[]>(() => [...H3_FALLBACK_SAMPLERS]);
  const [h3SchedulerOptions, setH3SchedulerOptions] = useState<string[]>(() => [...H3_FALLBACK_SCHEDULERS]);
  const [h3DiffusionModelName, setH3DiffusionModelName] = useState(DEFAULT_H3_DIFFUSION_MODEL_NAME);
  const [selectedImageWorkflowModuleId, setSelectedImageWorkflowModuleId] = useState("");
  const [krea2DiffusionModelName, setKrea2DiffusionModelName] = useState("");
  const [h3ModelParameters, setH3ModelParameters] = useState(h3ModelParametersFromStorage);
  const [h3ModelParametersDraft, setH3ModelParametersDraft] = useState(h3ModelParameters);
  const [videoGenerationDefaults, setVideoGenerationDefaults] = useState(videoGenerationDefaultsFromStorage);
  const [videoGenerationDefaultsDraft, setVideoGenerationDefaultsDraft] = useState(videoGenerationDefaults);
  const [videoGenerationDefaultsByWorkflow, setVideoGenerationDefaultsByWorkflow] = useState(() => {
    const savedDefaults = videoGenerationDefaultsByWorkflowFromStorage();
    const legacyDefaults = videoGenerationDefaultsFromStorage();
    if (!legacyDefaults.workflowModuleId || savedDefaults[legacyDefaults.workflowModuleId]) {
      return savedDefaults;
    }
    return {
      ...savedDefaults,
      [legacyDefaults.workflowModuleId]: legacyDefaults,
    };
  });
  const [workflowModules, setWorkflowModules] = useState<WorkflowModuleRecord[]>([]);
  const [workflowModuleDefaults, setWorkflowModuleDefaults] = useState(workflowModuleDefaultsFromStorage);
  const initialWorkflowModuleVisibleIds = useRef(workflowModuleVisibleIdsFromStorage());
  const [workflowModuleVisibleIds, setWorkflowModuleVisibleIds] = useState<string[]>(
    initialWorkflowModuleVisibleIds.current ?? [],
  );
  const [workflowModuleVisibilityReady, setWorkflowModuleVisibilityReady] = useState(
    initialWorkflowModuleVisibleIds.current !== null,
  );
  const [workflowModulesReady, setWorkflowModulesReady] = useState(false);
  const [workflowModulesBusy, setWorkflowModulesBusy] = useState(false);
  const [showDeletedWorkflowModules, setShowDeletedWorkflowModules] = useState(false);
  const [workflowModuleSearch, setWorkflowModuleSearch] = useState("");
  const [workflowModuleSortDirection, setWorkflowModuleSortDirection] = useState<"asc" | "desc">("asc");
  const [selectedWorkflowModuleId, setSelectedWorkflowModuleId] = useState("");
  const [workflowModuleNameDraft, setWorkflowModuleNameDraft] = useState("MiniMax H3 全能参考");
  const [workflowModuleRevisionDraft, setWorkflowModuleRevisionDraft] = useState("V2");
  // CANVAS-041: the selected scheme's sampler as a draft ("" = unset), like the name.
  const [workflowModuleSamplerDraft, setWorkflowModuleSamplerDraft] = useState("");
  const [workflowModuleCapabilityDraft, setWorkflowModuleCapabilityDraft] = useState<WorkflowCapability>("video-generation");
  const [workflowModuleVariantDraft, setWorkflowModuleVariantDraft] = useState<WorkflowVariant>("reference-to-video");
  const [workflowModulePathDraft, setWorkflowModulePathDraft] = useState(h3WorkflowPath);
  const [workflowModuleValidation, setWorkflowModuleValidation] = useState<WorkflowModuleValidation | null>(null);
  const [workflowModuleReplacementId, setWorkflowModuleReplacementId] = useState("");
  const [workflowModuleBindingsDraft, setWorkflowModuleBindingsDraft] = useState("");
  const [workflowModuleDeletionMode, setWorkflowModuleDeletionMode] = useState<"trash" | "purge" | null>(null);
  const [workflowModuleRestoreRequest, setWorkflowModuleRestoreRequest] = useState<{
    moduleId: string;
    moduleName: string;
    bundlePath: string;
  } | null>(null);
  const workflowModulesInitializationRef = useRef<Promise<WorkflowModuleRecord[]> | null>(null);
  const [activeComfyTaskCounts, setActiveComfyTaskCounts] = useState<Record<string, number>>({});
  const [copiedApi, setCopiedApi] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);
  const [spacingGuides, setSpacingGuides] = useState<SpacingGuide[]>([]);
  const [canvasContextMenu, setCanvasContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [folderGroupingBusy, setFolderGroupingBusy] = useState(false);
  const [videoDeletionRequest, setVideoDeletionRequest] = useState<VideoDeletionRequest | null>(null);
  const [imageDeletionRequest, setImageDeletionRequest] = useState<ImageDeletionRequest | null>(null);
  // Without file deletion rights (Web, regular users): confirm removing the node only.
  const [nodeOnlyDeletionRequest, setNodeOnlyDeletionRequest] = useState<{
    count: number;
    media: "视频" | "图片";
    resolve: (choice: VideoDeletionChoice) => void;
  } | null>(null);
  const [videoRegenerationDraft, setVideoRegenerationDraft] = useState<VideoRegenerationDraft | null>(null);
  const [videoRegenerationInformationOpen, setVideoRegenerationInformationOpen] = useState(false);
  const [videoRegenerationPresets, setVideoRegenerationPresets] = useState<VideoRegenerationPresetCollection>(
    () => loadVideoRegenerationPresets(window.localStorage, videoRegenerationSettingsFromValue),
  );
  const [selectedVideoRegenerationPresetId, setSelectedVideoRegenerationPresetId] = useState("");
  const [videoRegenerationPresetName, setVideoRegenerationPresetName] = useState("");
  const [secondarySampleDraft, setSecondarySampleDraft] = useState<SecondarySampleDraft | null>(null);
  const selectedVideoRegenerationPrompt = videoRegenerationDraft?.promptOptions.find(
    (option) => option.key === videoRegenerationDraft.selectedPromptKey,
  ) ?? null;
  const saveTimers = useRef(new Map<string, number>());
  const pendingPatches = useRef(new Map<string, NodePatch>());
  const contentGraphSyncTimer = useRef<number | null>(null);
  const contentGraphSyncSequence = useRef(0);
  const nodesSnapshot = useRef<CanvasFlowNode[]>([]);
  const edgesSnapshot = useRef<Edge[]>([]);
  const contentNodesCache = useRef<CanvasFlowNode[]>([]);
  const visibleNodeCache = useRef(new Map<string, VisibleNodeCacheEntry>());
  const graphRelations = useRef(new GraphRelations<NodeRecord>());
  const openProjectSequence = useRef(0);
  const [initialViewport, setInitialViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const alignmentGuidesSnapshot = useRef<AlignmentGuide[]>([]);
  const spacingGuidesSnapshot = useRef<SpacingGuide[]>([]);
  const incomingPlacementReservations = useRef<NodeRecord[]>([]);
  const runningComfyClients = useRef(new Map<string, Set<string>>());
  const cancelledComfyClients = useRef(new Set<string>());
  const ownedComfyClients = useRef(new Set<string>());
  const recoveringComfyClients = useRef(new Set<string>());
  const missingRecoveredTaskPolls = useRef(new Map<string, number>());
  const recoveredComfySockets = useRef(new Map<string, ComfySocket>());
  const connectingRecoveredComfyClients = useRef(new Set<string>());
  const externalFileDragActive = useRef(false);
  const recoveredNodeActiveKeys = useRef(new Map<string, string>());
  const completedGenerationPlaceholders = useRef(new Set<string>());
  const liveComfyPreviews = useRef(new Map<string, { url: string; mimeType: string }>());
  const persistedComfyTasks = useRef<PersistedComfyTask[]>(persistedComfyTasksFromStorage());
  const comfyOutputRootRef = useRef(comfyOutputRoot);
  const comfyInputRootRef = useRef(comfyInputRoot);
  const comfyUiServerUrlRef = useRef(comfyUiServerUrl);
  const h3WorkflowPathRef = useRef(h3WorkflowPath);
  const executeImageNodeRef = useRef<(id: string, placementSourceId?: string, promptRequest?: WebImagePromptRequest) => Promise<void>>(async () => { });
  const upscaleGeneratedImageRef = useRef<(id: string) => Promise<void>>(async () => { });
  const regenerateGeneratedImageRef = useRef<(id: string) => Promise<void>>(async () => { });
  const makeFlowNodeRef = useRef<((record: NodeRecord, matched?: boolean) => CanvasFlowNode) | null>(null);
  const openFolderRef = useRef<(nodeId: string) => void>(() => undefined);
  const handleRemoteNodeLocateRef = useRef<(payload: CanvasNodeLocateEvent) => Promise<void>>(async () => undefined);
  const activeProjectIdRef = useRef<string | null>(null);
  const projectNameInputRef = useRef<HTMLInputElement>(null);
  const videoRegenerationDialogRef = useRef<HTMLFormElement>(null);
  const secondarySampleDialogRef = useRef<HTMLFormElement>(null);
  const undoStack = useRef<CanvasUndoEntry[]>([]);
  const nodeDeletionInProgress = useRef(false);
  const nodeClipboard = useRef<NodeClipboard | null>(null);
  const alignedDragPositions = useRef(new Map<string, { x: number; y: number }>());
  const { setCenter, screenToFlowPosition, getViewport } = useReactFlow<CanvasFlowNode, Edge>();
  const flowStore = useStoreApi<CanvasFlowNode, Edge>();

  const resetReactFlowGraphState = useCallback(() => {
    const state = flowStore.getState();
    state.cancelConnection();
    state.setEdges([]);
    state.setNodes([]);
    flowStore.setState({
      multiSelectionActive: false,
      nodesSelectionActive: false,
      userSelectionActive: false,
      userSelectionRect: null,
    });
  }, [flowStore]);

  const reserveNodePlacement = useCallback((
    canvasId: string,
    requestedPosition: { x: number; y: number } | undefined,
    width: number,
    height: number,
  ) => {
    const viewportCenter = screenToFlowPosition({
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    });
    const startingPosition = requestedPosition ?? {
      x: viewportCenter.x - width / 2,
      y: viewportCenter.y - height / 2,
    };
    const position = nonOverlappingNodePosition(
      startingPosition,
      width,
      height,
      [
        ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
        ...incomingPlacementReservations.current,
      ],
    );
    const reservationId = `node-placement:${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    incomingPlacementReservations.current.push({
      id: reservationId,
      canvasId,
      kind: "placement-reservation",
      title: "",
      content: {},
      source: "placement-reservation",
      requestId: reservationId,
      ...position,
      width,
      height,
      status: "reserved",
      createdAt: now,
      updatedAt: now,
    });
    return { reservationId, position };
  }, [screenToFlowPosition]);

  const finishNodePlacementReservation = useCallback((
    reservationId: string,
    createdNodes: NodeRecord[] = [],
  ) => {
    incomingPlacementReservations.current = [
      ...incomingPlacementReservations.current.filter((node) => node.id !== reservationId),
      ...createdNodes,
    ];
    if (!createdNodes.length) return;
    const createdIds = new Set(createdNodes.map((node) => node.id));
    window.setTimeout(() => {
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .filter((node) => !createdIds.has(node.id));
    }, 0);
  }, []);

  const savePersistedComfyTasks = useCallback((tasks: PersistedComfyTask[]) => {
    persistedComfyTasks.current = tasks;
    window.localStorage.setItem(COMFY_TASK_STORAGE_KEY, JSON.stringify(tasks));
  }, []);

  const rememberComfyTask = useCallback((task: PersistedComfyTask) => {
    savePersistedComfyTasks([
      ...persistedComfyTasks.current.filter((candidate) => candidate.clientId !== task.clientId),
      task,
    ]);
  }, [savePersistedComfyTasks]);

  const forgetComfyTask = useCallback((clientId: string) => {
    savePersistedComfyTasks(
      persistedComfyTasks.current.filter((task) => task.clientId !== clientId),
    );
  }, [savePersistedComfyTasks]);

  const registerComfyTask = useCallback((nodeId: string, clientId: string) => {
    const clients = runningComfyClients.current.get(nodeId) ?? new Set<string>();
    clients.add(clientId);
    runningComfyClients.current.set(nodeId, clients);
    setActiveComfyTaskCounts((current) => ({ ...current, [nodeId]: clients.size }));
  }, []);

  const unregisterComfyTask = useCallback((nodeId: string, clientId: string) => {
    const clients = runningComfyClients.current.get(nodeId);
    if (!clients) return;
    clients.delete(clientId);
    if (clients.size) {
      setActiveComfyTaskCounts((current) => ({ ...current, [nodeId]: clients.size }));
      return;
    }
    runningComfyClients.current.delete(nodeId);
    setActiveComfyTaskCounts((current) => {
      const next = { ...current };
      delete next[nodeId];
      return next;
    });
  }, []);

  useEffect(() => {
    if (!noticeToastMessage.trim()) return;
    setNoticeToastVisible(true);
    const timer = window.setTimeout(() => setNoticeToastVisible(false), 2600);
    return () => window.clearTimeout(timer);
  }, [noticeToastMessage, noticeToastSequence]);

  useEffect(() => {
    nodesSnapshot.current = nodes;
    edgesSnapshot.current = edges;
  }, [edges, nodes]);

  useEffect(() => () => {
    liveComfyPreviews.current.clear();
    livePreviewResources.clear();
  }, []);

  const contentNodes = useMemo(() => {
    const previous = contentNodesCache.current;
    const contentUnchanged = previous.length === nodes.length
      && previous.every((node, index) => (
        node.id === nodes[index].id
        && node.data === nodes[index].data
        && node.selected === nodes[index].selected
      ));
    if (contentUnchanged) return previous;
    contentNodesCache.current = nodes;
    return nodes;
  }, [nodes]);
  const multiNodeSelectionActive = useMemo(
    () => nodes.filter((node) => node.selected).length > 1,
    [nodes],
  );
  const canvasSelectionSyncKey = useRef("");

  useEffect(() => {
    const nodeIds = nodes.filter((node) => node.selected).map((node) => node.id);
    const syncKey = `${activeProjectId ?? ""}:${nodeIds.join(",")}`;
    if (canvasSelectionSyncKey.current === syncKey) return;
    canvasSelectionSyncKey.current = syncKey;
    void invoke("update_canvas_selection", {
      canvasId: activeProjectId,
      nodeIds,
    }).catch(() => undefined);
  }, [activeProjectId, nodes]);

  useEffect(() => {
    if (!multiNodeSelectionActive) return;
    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement
      && activeElement.closest(".react-flow__node.selected")
    ) {
      activeElement.blur();
    }
  }, [multiNodeSelectionActive]);

  const protectedGenerationEdgeIds = useMemo(() => {
    const nodeKinds = new Map(contentNodes.map((node) => [node.id, node.data.record.kind]));
    return new Set(edges.filter((edge) => {
      const kind = (edge.data as CanvasEdgeData | undefined)?.record?.kind;
      return kind === "content-derivation"
        || kind === "scene-branch"
        || (
          kind === "output"
          && (
            (
              nodeKinds.get(edge.source) === "video-generation"
              && nodeKinds.get(edge.target) === "generated-video"
            )
            || (
              nodeKinds.get(edge.source) === "image-generation"
              && nodeKinds.get(edge.target) === "generated-image"
            )
          )
        );
    }).map((edge) => edge.id));
  }, [contentNodes, edges]);

  useEffect(() => {
    const pauseOtherVideos = (event: Event) => {
      const playingVideo = event.target;
      if (!(playingVideo instanceof HTMLVideoElement)) return;
      document.querySelectorAll("video").forEach((video) => {
        if (video !== playingVideo && !video.paused) video.pause();
      });
    };
    document.addEventListener("play", pauseOtherVideos, true);
    return () => document.removeEventListener("play", pauseOtherVideos, true);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Control") setCtrlNodeSelectionActive(true);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Control") setCtrlNodeSelectionActive(false);
    };
    const stopCtrlNodeSelection = () => setCtrlNodeSelectionActive(false);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", stopCtrlNodeSelection);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", stopCtrlNodeSelection);
    };
  }, []);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => (
      target instanceof HTMLElement
      && (target.isContentEditable || target.matches("input, textarea, select"))
    );
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || isEditableTarget(event.target)) return;
      event.preventDefault();
      setSpacePanActive(true);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpacePanActive(false);
    };
    const stopSpacePan = () => setSpacePanActive(false);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", stopSpacePan);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", stopSpacePan);
    };
  }, []);

  useEffect(() => {
    const stopMiddlePan = () => setMiddlePanActive(false);
    const preventMiddleAutoScroll = (event: MouseEvent) => {
      if (event.button !== 1) return;
      const target = event.target;
      if (target instanceof Element && target.closest(".react-flow, .generated-video-info-panel")) {
        event.preventDefault();
      }
    };
    document.addEventListener("mousedown", preventMiddleAutoScroll, true);
    document.addEventListener("auxclick", preventMiddleAutoScroll, true);
    window.addEventListener("pointerup", stopMiddlePan);
    window.addEventListener("pointercancel", stopMiddlePan);
    window.addEventListener("blur", stopMiddlePan);
    return () => {
      document.removeEventListener("mousedown", preventMiddleAutoScroll, true);
      document.removeEventListener("auxclick", preventMiddleAutoScroll, true);
      window.removeEventListener("pointerup", stopMiddlePan);
      window.removeEventListener("pointercancel", stopMiddlePan);
      window.removeEventListener("blur", stopMiddlePan);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem("infinite-canvas:project-columns", String(projectColumns));
  }, [projectColumns]);

  useEffect(() => {
    window.localStorage.setItem(
      PRIVATE_PROJECT_VISIBILITY_STORAGE_KEY,
      String(showPrivateProjects),
    );
  }, [showPrivateProjects]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("infinite-canvas:theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.fontSize = uiFontSize;
    window.localStorage.setItem(UI_FONT_SIZE_STORAGE_KEY, uiFontSize);
  }, [uiFontSize]);

  useEffect(() => {
    let disposed = false;
    void invoke<AppLockStatus>("get_app_lock_status")
      .then((status) => {
        if (!disposed) setAppLockEnabled(status.enabled);
      })
      .catch((error) => {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setAppLockMessageKind("error");
        setAppLockMessage(`无法读取应用锁状态：${message}`);
      })
      .finally(() => {
        if (!disposed) setAppLockStatusReady(true);
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem(
      H3_LORA_PREFERENCE_STORAGE_KEY,
      JSON.stringify(h3LoraPreference),
    );
  }, [h3LoraPreference]);

  useEffect(() => {
    comfyOutputRootRef.current = comfyOutputRoot;
  }, [comfyOutputRoot]);

  useEffect(() => {
    comfyInputRootRef.current = comfyInputRoot;
  }, [comfyInputRoot]);

  useEffect(() => {
    comfyUiServerUrlRef.current = comfyUiServerUrl;
  }, [comfyUiServerUrl]);

  const comfyServerUrlForChannel = useCallback((channel?: VideoExecutionChannel) => (
    import.meta.env.MODE === "web" && channel === "colab"
      ? colabProxyServerUrl()
      : comfyUiServerUrlRef.current
  ), []);

  useEffect(() => {
    h3WorkflowPathRef.current = h3WorkflowPath;
  }, [h3WorkflowPath]);

  const defaultH3WorkflowModuleId = workflowModuleDefaults["video-generation:reference-to-video"] ?? "";

  useEffect(() => {
    if (!workflowModulesReady) return;
    let disposed = false;
    const refresh = async () => {
      setH3LoraCatalogLoaded(false);
      try {
        // The picker is intentionally scoped to the complete MinimaxH3 directory,
        // not to a possibly stale per-workflow binding or a single bootstrap item.
        const loras = await invoke<string[]>("get_comfyui_h3_loras", {
          serverUrl: comfyUiServerUrl,
        });
        if (!disposed) {
          setH3LoraOptions((current) => (
            current.length === loras.length
              && current.every((item, index) => sameH3LoraName(item, loras[index]))
              ? current
              : loras
          ));
          setH3LoraCatalogLoaded(true);
          if (loras.length) {
            setH3LoraPreference((current) => {
              const fallback = loras.find((lora) => sameH3LoraName(lora, DEFAULT_H3_LORA_NAME))
                ?? loras[0];
              const primaryAvailable = loras.some(
                (lora) => sameH3LoraName(lora, current.loraName),
              );
              const secondaryAvailable = current.secondaryLoraBypassed || loras.some(
                (lora) => sameH3LoraName(lora, current.secondaryLoraName),
              );
              const styleAvailable = current.styleLoraBypassed || loras.some(
                (lora) => sameH3LoraName(lora, current.styleLoraName),
              );
              if (primaryAvailable && secondaryAvailable && styleAvailable) return current;
              return {
                ...current,
                ...(!primaryAvailable ? { loraName: fallback } : {}),
                ...(!secondaryAvailable ? { secondaryLoraName: fallback } : {}),
                ...(!styleAvailable ? { styleLoraName: fallback } : {}),
              };
            });
          }
        }
      } catch (error) {
        if (!disposed) {
          setH3LoraCatalogLoaded(false);
          if (settingsOpen && activeSettingsSection === "video-defaults") {
            const message = error instanceof Error ? error.message : String(error);
            showGlobalNotice(`读取 MinimaxH3 LoRA 列表失败：${message}`);
          }
        }
      }
    };
    void refresh();
    return () => {
      disposed = true;
    };
  }, [activeProjectId, activeSettingsSection, comfyUiServerUrl, settingsOpen, showGlobalNotice, workflowModulesReady]);

  useEffect(() => workflowChoices.subscribe(() => setWorkflowChoicesVersion((version) => version + 1)), [workflowChoices]);

  useEffect(() => {
    if (!workflowModulesReady) return;
    let disposed = false;
    const modules = workflowModules.filter((module) => !module.deletedAt && module.capability === "image-generation");
    void Promise.all(modules.map(async (module) => {
      try {
        const description = await invoke<PackageDescription>("get_workflow_package", { workflowModuleId: module.id });
        return { id: module.id, description, error: "" };
      } catch (error) {
        return { id: module.id, description: null, error: error instanceof Error ? error.message : String(error) };
      }
    })).then((results) => {
      if (disposed) return;
      setWorkflowPackages(Object.fromEntries(results.flatMap(({ id, description }) => (description ? [[id, description]] : []))));
      setWorkflowPackageFailures(Object.fromEntries(results.flatMap(({ id, error }) => (error ? [[id, error]] : []))));
    });
    return () => { disposed = true; };
  }, [workflowModules, workflowModulesReady]);

  // Lists are read again when a canvas opens or the ComfyUI address changes; until a list is
  // in, its controls say 加载中.
  useEffect(() => {
    workflowChoiceRequests.current.clear();
    workflowChoices.forget();
  }, [activeProjectId, comfyUiServerUrl, workflowChoices]);

  useEffect(() => {
    if (!workflowModulesReady) return;
    const wanted = new Map<string, ComfyFilesOption>();
    for (const description of Object.values(workflowPackages)) {
      for (const operation of Object.values(description.operations)) {
        for (const control of operation.controls ?? []) {
          for (const candidate of [control, ...(control.fields ?? [])]) {
            const files = candidate.options?.comfyui;
            if (files) wanted.set(choiceKey(candidate), files);
          }
        }
      }
    }
    const serverUrl = comfyUiServerUrl;
    for (const [key, files] of wanted) {
      if (workflowChoices.has(key) || workflowChoiceRequests.current.has(key)) continue;
      workflowChoiceRequests.current.add(key);
      void invoke<string[]>("get_comfyui_control_choices", {
        serverUrl,
        classType: files.classType,
        input: files.input,
        dirs: files.dirs,
      }).then((values) => {
        if (comfyUiServerUrlRef.current === serverUrl) workflowChoices.set(key, values);
      }).catch((error) => {
        if (comfyUiServerUrlRef.current === serverUrl) {
          workflowChoices.fail(key, error instanceof Error ? error.message : String(error));
        }
      }).finally(() => {
        workflowChoiceRequests.current.delete(key);
      });
    }
  }, [activeProjectId, comfyUiServerUrl, workflowChoices, workflowChoicesVersion, workflowModulesReady, workflowPackages]);

  useEffect(() => {
    if (!workflowModulesReady) return;
    let disposed = false;
    setH3DiffusionModelCatalogLoaded(false);
    void invoke<string[]>("get_comfyui_h3_diffusion_models", {
      serverUrl: comfyUiServerUrl,
      workflowModuleId: defaultH3WorkflowModuleId || undefined,
    }).then((models) => {
      if (disposed) return;
      setH3DiffusionModelOptions(models);
      setH3DiffusionModelCatalogLoaded(true);
      if (!models.length) return;
      setH3DiffusionModelName((current) => (
        models.some((model) => sameH3DiffusionModelName(model, current))
          ? current
          : models.find((model) => sameH3DiffusionModelName(model, DEFAULT_H3_DIFFUSION_MODEL_NAME))
          ?? models[0]
      ));
    }).catch(() => {
      // Preserve the last successful catalog while ComfyUI is temporarily offline.
    });
    return () => {
      disposed = true;
    };
  }, [comfyUiServerUrl, defaultH3WorkflowModuleId, workflowModulesReady]);

  useEffect(() => {
    if (!workflowModulesReady) return;
    const serverUrl = comfyUiServerUrl.trim();
    if (!serverUrl) {
      setH3SamplerOptions([...H3_FALLBACK_SAMPLERS]);
      setH3SchedulerOptions([...H3_FALLBACK_SCHEDULERS]);
      return;
    }
    let disposed = false;
    void invoke<{ samplerOptions: string[]; schedulerOptions: string[] }>(
      "get_comfyui_h3_sampling_options",
      { serverUrl },
    ).then((result) => {
      if (disposed) return;
      if (result.samplerOptions?.length) {
        setH3SamplerOptions((current) => (
          current.length === result.samplerOptions.length
            && current.every((item, index) => item === result.samplerOptions[index])
            ? current
            : result.samplerOptions
        ));
      }
      if (result.schedulerOptions?.length) {
        setH3SchedulerOptions((current) => (
          current.length === result.schedulerOptions.length
            && current.every((item, index) => item === result.schedulerOptions[index])
            ? current
            : result.schedulerOptions
        ));
      }
    }).catch(() => {
      // Keep fallback or last known ComfyUI sampler/scheduler catalog while offline.
    });
    return () => {
      disposed = true;
    };
  }, [comfyUiServerUrl, workflowModulesReady]);

  const toggleTheme = () => setTheme((current) => current === "dark" ? "light" : "dark");

  const reportError = useCallback((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(error);
    showGlobalNotice(`操作失败：${message}`);
  }, [showGlobalNotice]);

  useEffect(() => {
    void invoke<Record<string, string> | null>("take_restored_frontend_settings")
      .then((settings) => {
        if (!settings) return;
        Object.keys(window.localStorage)
          .filter((key) => key.startsWith("infinite-canvas:"))
          .forEach((key) => window.localStorage.removeItem(key));
        Object.entries(settings).forEach(([key, value]) => {
          window.localStorage.setItem(key, value);
        });
        window.location.reload();
      })
      .catch(reportError);
  }, [reportError]);

  const portableFrontendSettings = useCallback(() => {
    const settings: Record<string, string> = {};
    Object.keys(window.localStorage)
      .filter((key) => key.startsWith("infinite-canvas:") && key !== COMFY_TASK_STORAGE_KEY)
      .forEach((key) => {
        const value = window.localStorage.getItem(key);
        if (value !== null) settings[key] = value;
      });
    return settings;
  }, []);

  const exportFullAppBackup = useCallback(async () => {
    let destinationPath: string | null;
    const now = new Date();
    const timestamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
      "-",
      String(now.getHours()).padStart(2, "0"),
      String(now.getMinutes()).padStart(2, "0"),
      String(now.getSeconds()).padStart(2, "0"),
    ].join("");
    try {
      destinationPath = await saveDialog({
        title: "保存 SuCanvas 软件备份",
        defaultPath: `SuCanvas-软件备份-${timestamp}.sucanvas-backup`,
        filters: [{ name: "SuCanvas 软件备份", extensions: ["sucanvas-backup"] }],
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (!destinationPath) return;
    setAppBackupBusy(true);
    setAppBackupMessage("");
    try {
      const result = await invoke<AppBackupSummary>("export_app_backup", {
        destinationPath,
        frontendSettings: portableFrontendSettings(),
      });
      setAppBackupMessageKind("success");
      setAppBackupMessage(`备份完成：${result.fileCount} 个数据文件`);
      showGlobalNotice(`软件备份已保存到 ${result.path}`);
      await revealItemInDir(result.path);
    } catch (error) {
      setAppBackupMessageKind("error");
      setAppBackupMessage(error instanceof Error ? error.message : String(error));
      reportError(error);
    } finally {
      setAppBackupBusy(false);
    }
  }, [portableFrontendSettings, reportError, showGlobalNotice]);

  const chooseFullAppBackupToRestore = useCallback(async () => {
    let bundlePath: string | null;
    try {
      bundlePath = await openDialog({
        directory: false,
        multiple: false,
        title: "选择 SuCanvas 软件备份",
        filters: [{ name: "SuCanvas 软件备份", extensions: ["sucanvas-backup"] }],
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (bundlePath) setAppBackupRestorePath(bundlePath);
  }, [reportError]);

  const restoreFullAppBackup = useCallback(async () => {
    if (!appBackupRestorePath) return;
    setAppBackupBusy(true);
    setAppBackupMessage("");
    try {
      const result = await invoke<AppRestoreSummary>("stage_app_backup_restore", {
        bundlePath: appBackupRestorePath,
      });
      setAppBackupRestorePath(null);
      setAppBackupMessageKind("success");
      setAppBackupMessage(`备份已校验，${result.fileCount} 个数据文件将在下次启动时恢复。${import.meta.env.MODE === "web" ? "请在服务器上重启 Web 服务，再刷新网页。" : "请关闭并重新打开软件。"}`);
      showGlobalNotice(import.meta.env.MODE === "web" ? "恢复已准备完成，请重启服务器上的 Web 服务" : "恢复已准备完成，请关闭并重新打开 SuCanvas");
    } catch (error) {
      setAppBackupMessageKind("error");
      setAppBackupMessage(error instanceof Error ? error.message : String(error));
      reportError(error);
    } finally {
      setAppBackupBusy(false);
    }
  }, [appBackupRestorePath, reportError, showGlobalNotice]);

  const refreshWorkflowModules = useCallback(async (includeDeleted = true) => {
    const modules = await invoke<WorkflowModuleRecord[]>("list_workflow_modules", {
      includeDeleted,
    });
    setWorkflowModules(modules);
    return modules;
  }, []);

  useEffect(() => {
    window.localStorage.setItem(
      WORKFLOW_MODULE_DEFAULTS_STORAGE_KEY,
      JSON.stringify(workflowModuleDefaults),
    );
  }, [workflowModuleDefaults]);

  useEffect(() => {
    if (!workflowModuleVisibilityReady) return;
    window.localStorage.setItem(
      WORKFLOW_MODULE_VISIBLE_IDS_STORAGE_KEY,
      JSON.stringify(workflowModuleVisibleIds),
    );
  }, [workflowModuleVisibilityReady, workflowModuleVisibleIds]);

  useEffect(() => {
    let disposed = false;
    const loadOrCreate = async () => {
      let modules = await invoke<WorkflowModuleRecord[]>("list_workflow_modules", {
        includeDeleted: true,
      });
      // Seeding is desktop-only. The built-in sources are desktop workflow paths
      // the server cannot reach (admins get "outside the configured storage
      // directories"), and saving modules is admin-only (regular users get a
      // 403 on every load). The Web installs modules from bundles instead.
      if (import.meta.env.MODE === "web") return modules;
      if (!modules.some((module) => module.capability === "video-generation")) {
        const created = await invoke<WorkflowModuleRecord>("save_workflow_module", {
          input: {
            name: "MiniMax H3 全能参考",
            capability: "video-generation",
            variant: "reference-to-video",
            revision: "V2",
            adapterKind: WORKFLOW_PACKAGE_ENGINE,
            sourceWorkflowPath: h3WorkflowPathRef.current,
            defaults: {
              ...h3ModelParameters,
              diffusionModelName: h3DiffusionModelName,
              loraName: h3LoraPreference.loraName,
              loraStrength: h3LoraPreference.loraStrength,
            },
          },
        });
        modules = [...modules, created];
      }
      if (!modules.some((module) => (
        !module.deletedAt
        && module.name === "MiniMax H3 Fla全能参考"
        && module.revision.toLocaleLowerCase() === "v3-highmotion"
      ))) {
        const created = await invoke<WorkflowModuleRecord>("save_workflow_module", {
          input: {
            name: "MiniMax H3 Fla全能参考",
            capability: "video-generation",
            variant: "reference-to-video",
            revision: "V3-HighMotion",
            adapterKind: WORKFLOW_PACKAGE_ENGINE,
            sourceWorkflowPath: DEFAULT_H3_FLA_REFERENCE_V3_WORKFLOW_PATH,
            bindings: H3_FLA_REFERENCE_V3_BINDINGS,
            defaults: {
              primaryVideoSteps: 8,
              primaryAudioSteps: 8,
              secondarySchedulerSteps: 4,
              primaryUpscaleFactor: 1,
              primaryBrightness: 1,
              primaryContrast: 0.8,
              primarySaturation: 1,
              secondaryBrightness: 1,
              secondaryContrast: 0.9,
              secondarySaturation: 1,
              diffusionModelName: "MinimaxH3\\minimax_h3_fl2va_int8_convrot.safetensors",
              loraName: DEFAULT_H3_LORA_NAME,
              loraStrength: 0.7,
            },
          },
        });
        modules = [...modules, created];
      }
      if (!modules.some((module) => !module.deletedAt && module.capability === "image-generation")) {
        const created = await invoke<WorkflowModuleRecord>("save_workflow_module", {
          input: {
            name: "Krea2 文生图（可选放大）",
            capability: "image-generation",
            variant: "image-generation",
            revision: "v1",
            adapterKind: WORKFLOW_PACKAGE_ENGINE,
            sourceWorkflowPath: DEFAULT_KREA2_IMAGE_WORKFLOW_PATH,
          },
        });
        modules = [...modules, created];
      }
      if (!modules.some((module) => !module.deletedAt && module.capability === "image-generation" && module.variant === "image-edit")) {
        const created = await invoke<WorkflowModuleRecord>("save_workflow_module", {
          input: {
            name: "Krea2 图像编辑（单图或双图）",
            capability: "image-generation",
            variant: "image-edit",
            revision: "v1",
            adapterKind: WORKFLOW_PACKAGE_ENGINE,
            sourceWorkflowPath: DEFAULT_KREA2_IMAGE_EDIT_WORKFLOW_PATH,
          },
        });
        modules = [...modules, created];
      }
      return modules;
    };
    const initialize = async () => {
      try {
        if (!workflowModulesInitializationRef.current) {
          workflowModulesInitializationRef.current = loadOrCreate().catch((error) => {
            workflowModulesInitializationRef.current = null;
            throw error;
          });
        }
        const modules = await workflowModulesInitializationRef.current;
        if (disposed) return;
        setWorkflowModules(modules);
        const activeModules = modules.filter((module) => !module.deletedAt);
        // Enable the processing capability on first installation, while respecting
        // visibility choices once a processing default has already been saved.
        if (!workflowModuleDefaults["video-upscale"]) {
          const processingModule = activeModules.find((module) => module.capability === "video-upscale");
          if (processingModule) setWorkflowModuleVisibleIds((current) => current.includes(processingModule.id)
            ? current : [...current, processingModule.id]);
        }
        setWorkflowModuleDefaults((current) => {
          const next = { ...current };
          // Legacy defaults were stored by capability + variant.  Keep those values
          // for old nodes, and migrate the matching workflow family on first load.
          for (const module of activeModules) {
            const familyKey = workflowModuleFamilyKey(module);
            const configured = next[familyKey];
            if (configured && activeModules.some((candidate) => candidate.id === configured && workflowModuleFamilyKey(candidate) === familyKey)) continue;
            if (next[workflowSlotForModule(module)] === module.id) next[familyKey] = module.id;
          }
          for (const slot of WORKFLOW_MODULE_SLOTS) {
            const configured = next[slot];
            if (configured && activeModules.some((module) => module.id === configured && workflowSlotForModule(module) === slot)) {
              continue;
            }
            const fallback = activeModules.find((module) => workflowSlotForModule(module) === slot);
            if (fallback) next[slot] = fallback.id;
            else delete next[slot];
          }
          return next;
        });
        const selected = activeModules[0] ?? modules[0];
        if (selected) setSelectedWorkflowModuleId(selected.id);
      } catch (error) {
        if (!disposed) reportError(error);
      } finally {
        if (!disposed) setWorkflowModulesReady(true);
      }
    };
    void initialize();
    return () => {
      disposed = true;
    };
  }, [reportError]);

  useEffect(() => {
    if (!workflowModulesReady || workflowModuleVisibilityReady) return;
    const activeModules = workflowModules.filter((module) => !module.deletedAt);
    const migratedVisibleIds = activeModules
      .filter((module) => (
        module.capability === "image-generation"
        || workflowModuleDefaults[workflowModuleFamilyKey(module)] === module.id
      ))
      .map((module) => module.id);
    for (const slot of WORKFLOW_MODULE_SLOTS) {
      const alreadyVisible = activeModules.some((module) => (
        workflowSlotForModule(module) === slot && migratedVisibleIds.includes(module.id)
      ));
      if (alreadyVisible) continue;
      const moduleId = workflowModuleDefaults[slot];
      if (moduleId && activeModules.some((module) => module.id === moduleId)) {
        migratedVisibleIds.push(moduleId);
      }
    }
    setWorkflowModuleVisibleIds(Array.from(new Set(migratedVisibleIds)));
    setWorkflowModuleVisibilityReady(true);
  }, [workflowModuleDefaults, workflowModuleVisibilityReady, workflowModules, workflowModulesReady]);

  const selectedWorkflowModule = workflowModules.find(
    (module) => module.id === selectedWorkflowModuleId,
  ) ?? null;
  const selectedImageWorkflowModule = workflowModules.find((module) => (
    !module.deletedAt
    && module.capability === "image-generation"
    && module.id === selectedImageWorkflowModuleId
  )) ?? null;

  useEffect(() => {
    if (!selectedWorkflowModule) return;
    setWorkflowModuleNameDraft(selectedWorkflowModule.name);
    setWorkflowModuleRevisionDraft(selectedWorkflowModule.revision);
    setWorkflowModuleSamplerDraft(currentSampler(selectedWorkflowModule));
    setWorkflowModuleCapabilityDraft(selectedWorkflowModule.capability);
    setWorkflowModuleVariantDraft(selectedWorkflowModule.variant);
    setWorkflowModulePathDraft(selectedWorkflowModule.workflowPath);
    setWorkflowModuleValidation(null);
    setWorkflowModuleReplacementId("");
    setWorkflowModuleBindingsDraft(JSON.stringify(selectedWorkflowModule.capability === "video-upscale"
      ? { adapter: selectedWorkflowModule.adapter, uiSchema: selectedWorkflowModule.uiSchema }
      : selectedWorkflowModule.bindings, null, 2));
    setH3DiffusionModelName(selectedWorkflowModule.defaults.diffusionModelName);
  }, [selectedWorkflowModule]);

  // CANVAS-024d: the image model setting is the package control that declares
  // `setting: "diffusionModelName"`; its directories and file list come from the package.
  const imageModelSettingControl = (module: WorkflowModuleRecord | null) => (
    settingControl(module ? workflowPackages[module.id] : undefined, "diffusionModelName")
  );
  const isImageModelNameForModule = useCallback((value: string, module: WorkflowModuleRecord | null) => (
    choiceInDirectories(settingControl(module ? workflowPackages[module.id] : undefined, "diffusionModelName"), value)
  ), [workflowPackages]);
  const imageModelDirectoryLabel = useCallback((module: WorkflowModuleRecord | null) => (
    settingControl(module ? workflowPackages[module.id] : undefined, "diffusionModelName")?.options?.comfyui?.dirs.join(" / ") ?? ""
  ), [workflowPackages]);
  const selectedImageModelControl = imageModelSettingControl(selectedImageWorkflowModule);
  const selectedImageModelChoices = selectedImageModelControl
    ? workflowChoices.get(choiceKey(selectedImageModelControl))
    : null;
  const krea2DiffusionModelCatalogLoaded = selectedImageModelChoices?.status !== "loading";
  const krea2DiffusionModelOptions = selectedImageModelChoices?.status === "ready" ? selectedImageModelChoices.values : NO_CHOICES;

  useEffect(() => {
    if (
      !settingsOpen
      || activeSettingsSection !== "image-model"
      || !selectedImageWorkflowModule
      || !krea2DiffusionModelCatalogLoaded
    ) return;
    const models = krea2DiffusionModelOptions;
    const configured = selectedImageWorkflowModule.defaults.diffusionModelName;
    setKrea2DiffusionModelName((current) => (
      models.some((model) => sameH3DiffusionModelName(model, current))
        ? current
        : models.find((model) => sameH3DiffusionModelName(model, configured))
        ?? models[0]
        ?? ""
    ));
  }, [activeSettingsSection, krea2DiffusionModelCatalogLoaded, krea2DiffusionModelOptions, selectedImageWorkflowModule, settingsOpen]);

  const workflowModuleUsageCount = useCallback((moduleId: string) => {
    const records = new Map<string, NodeRecord>();
    for (const project of projects) {
      for (const record of project.nodes) records.set(record.id, record);
    }
    for (const node of nodesSnapshot.current) records.set(node.id, node.data.record);
    let count = 0;
    for (const record of records.values()) {
      const explicitModuleId = typeof record.content.workflowModuleId === "string"
        ? record.content.workflowModuleId
        : "";
      const implicitModuleId = record.kind === "video-generation"
        ? workflowModuleDefaults[workflowSlotForVideoMode(videoGenerationModeFromContent(record.content))] ?? ""
        : "";
      if ((explicitModuleId || implicitModuleId) === moduleId) count += 1;
      const processing = generationSnapshotFromContent(record.content)?.videoUpscale;
      if (processing?.workflowModuleId === moduleId) count += 1;
      const snapshot = record.content.generationSnapshot;
      if (
        snapshot
        && typeof snapshot === "object"
        && !Array.isArray(snapshot)
      ) {
        const snapshotModuleId = typeof (snapshot as JsonObject).workflowModuleId === "string"
          ? (snapshot as JsonObject).workflowModuleId as string
          : workflowModuleDefaults["video-generation:reference-to-video"] ?? "";
        if (snapshotModuleId === moduleId) count += 1;
      }
    }
    return count;
  }, [projects, workflowModuleDefaults]);

  const validateWorkflowModuleDraft = useCallback(async () => {
    setWorkflowModulesBusy(true);
    try {
      const processingPackage = workflowModuleCapabilityDraft === "video-upscale"
        ? JSON.parse(workflowModuleBindingsDraft) as { adapter: WorkflowAdapter; uiSchema: WorkflowUiSchema } : null;
      const validation = await invoke<WorkflowModuleValidation>("validate_workflow_module_source", {
        sourceWorkflowPath: workflowModulePathDraft,
        adapterKind: selectedWorkflowModule?.adapterKind ?? WORKFLOW_PACKAGE_ENGINE,
        variant: workflowModuleVariantDraft,
        bindings: processingPackage ? undefined : workflowBindingsFromDraft(workflowModuleBindingsDraft),
        adapter: processingPackage?.adapter, uiSchema: processingPackage?.uiSchema,
      });
      setWorkflowModuleValidation(validation);
      if (validation.compatible) setNotice("工作流与当前适配规则兼容");
      else showGlobalNotice("工作流兼容性检查未通过");
    } catch (error) {
      setWorkflowModuleValidation(null);
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [reportError, selectedWorkflowModule, showGlobalNotice, workflowModuleBindingsDraft, workflowModuleCapabilityDraft, workflowModulePathDraft, workflowModuleVariantDraft]);

  const saveWorkflowModuleDraft = useCallback(async (overwrite: boolean) => {
    if (overwrite && !selectedWorkflowModule) return;
    setWorkflowModulesBusy(true);
    try {
      const processingPackage = workflowModuleCapabilityDraft === "video-upscale"
        ? JSON.parse(workflowModuleBindingsDraft) as { adapter: WorkflowAdapter; uiSchema: WorkflowUiSchema } : null;
      if (processingPackage && (!processingPackage.adapter || !processingPackage.uiSchema)) throw new Error("视频超分模块需要 adapter 和 uiSchema");
      const bindings = processingPackage ? processingPackage.adapter.bindings : workflowBindingsFromDraft(workflowModuleBindingsDraft);
      const saved = await invoke<WorkflowModuleRecord>("save_workflow_module", {
        input: {
          id: overwrite ? selectedWorkflowModule?.id : undefined,
          name: workflowModuleNameDraft,
          capability: workflowModuleCapabilityDraft,
          variant: workflowModuleVariantDraft,
          revision: workflowModuleRevisionDraft,
          adapterKind: selectedWorkflowModule?.adapterKind ?? WORKFLOW_PACKAGE_ENGINE,
          sourceWorkflowPath: workflowModulePathDraft,
          bindings,
          adapter: processingPackage?.adapter ?? (overwrite && selectedWorkflowModule
            ? {
              ...selectedWorkflowModule.adapter,
              capability: workflowModuleCapabilityDraft,
              variant: workflowModuleVariantDraft,
              bindings: bindings ?? selectedWorkflowModule.bindings,
            }
            : undefined),
          uiSchema: processingPackage?.uiSchema ?? (overwrite ? selectedWorkflowModule?.uiSchema : undefined),
          // CANVAS-041: saving and saving as both start from the selected scheme's own settings
          // plus the sampler draft; only a brand-new scheme takes the global video settings.
          defaults: selectedWorkflowModule
            ? samplerDraftDefaults(selectedWorkflowModule, workflowModuleSamplerDraft)
            : {
              ...h3ModelParameters,
              diffusionModelName: h3DiffusionModelName,
              loraName: h3LoraPreference.loraName,
              loraStrength: h3LoraPreference.loraStrength,
            },
        },
      });
      // The store keeps a scheme's sampler when a save names none (so restores keep it): a draft
      // back at "unset" is cleared with the settings command.
      if (overwrite && !workflowModuleSamplerDraft.trim() && currentSampler(saved)) {
        await invoke<WorkflowModuleRecord>("update_workflow_module_defaults", {
          workflowModuleId: saved.id,
          defaults: samplerDefaults(saved.defaults, ""),
        });
      }
      await refreshWorkflowModules(true);
      setSelectedWorkflowModuleId(saved.id);
      const savedFamilyKey = workflowModuleFamilyKey(saved);
      setWorkflowModuleDefaults((current) => current[savedFamilyKey]
        ? current
        : { ...current, [savedFamilyKey]: saved.id });
      setWorkflowModuleValidation({ compatible: true, issues: [] });
      showGlobalNotice(overwrite ? `方案“${saved.name}”已覆盖，并建立恢复点` : `方案“${saved.name}”已创建`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [h3DiffusionModelName, h3LoraPreference, h3ModelParameters, refreshWorkflowModules, reportError, selectedWorkflowModule, showGlobalNotice, workflowModuleBindingsDraft, workflowModuleCapabilityDraft, workflowModuleNameDraft, workflowModulePathDraft, workflowModuleRevisionDraft, workflowModuleSamplerDraft, workflowModuleVariantDraft]);

  const setWorkflowModuleFrontendVisibility = useCallback((
    module: WorkflowModuleRecord,
    visible: boolean,
  ) => {
    setWorkflowModuleVisibleIds((current) => {
      const nextVisibleIds = visible
        ? Array.from(new Set([...current, module.id]))
        : current.filter((moduleId) => moduleId !== module.id);
      setWorkflowModuleDefaults((currentDefaults) => {
        const nextDefaults = { ...currentDefaults };
        const slot = workflowSlotForModule(module);
        const familyKey = workflowModuleFamilyKey(module);
        const visibleSlotModules = workflowModules.filter((candidate) => (
          !candidate.deletedAt
          && workflowSlotForModule(candidate) === slot
          && nextVisibleIds.includes(candidate.id)
        ));
        const visibleFamilyModules = visibleSlotModules.filter(
          (candidate) => workflowModuleFamilyKey(candidate) === familyKey,
        );
        if (!nextDefaults[slot] || !nextVisibleIds.includes(nextDefaults[slot]!)) {
          if (visibleSlotModules[0]) nextDefaults[slot] = visibleSlotModules[0].id;
          else delete nextDefaults[slot];
        }
        if (!nextDefaults[familyKey] || !nextVisibleIds.includes(nextDefaults[familyKey]!)) {
          if (visibleFamilyModules[0]) nextDefaults[familyKey] = visibleFamilyModules[0].id;
          else delete nextDefaults[familyKey];
        }
        return nextDefaults;
      });
      return nextVisibleIds;
    });
    showGlobalNotice(visible
      ? `“${module.name} · ${module.revision}”已显示在前端方案列表`
      : `“${module.name} · ${module.revision}”已从前端方案列表隐藏`);
  }, [showGlobalNotice, workflowModules]);

  const replaceWorkflowModuleReferences = useCallback(async (
    sourceModuleId: string,
    replacement: WorkflowModuleRecord,
  ) => {
    const records = new Map<string, NodeRecord>();
    // Summary content is deliberately incomplete; writes require fresh full records.
    const fullProjects = await invoke<WorkspaceSnapshot[]>("list_projects");
    for (const project of fullProjects) {
      for (const record of project.nodes) records.set(record.id, record);
    }
    for (const node of nodesSnapshot.current) records.set(node.id, node.data.record);
    const updatedRecords = new Map<string, NodeRecord>();
    for (const record of records.values()) {
      let changed = false;
      let content = record.content;
      const contentModuleId = typeof content.workflowModuleId === "string"
        ? content.workflowModuleId
        : "";
      const implicitContentModuleId = record.kind === "video-generation"
        ? workflowModuleDefaults[workflowSlotForVideoMode(videoGenerationModeFromContent(content))] ?? ""
        : "";
      if ((contentModuleId || implicitContentModuleId) === sourceModuleId) {
        content = {
          ...content,
          workflowModuleReplacedFrom: typeof content.workflowModuleReplacedFrom === "string"
            ? content.workflowModuleReplacedFrom
            : sourceModuleId,
          workflowModuleId: replacement.id,
          workflowModuleRevision: replacement.revision,
        };
        changed = true;
      }
      const snapshotValue = content.generationSnapshot;
      if (
        snapshotValue
        && typeof snapshotValue === "object"
        && !Array.isArray(snapshotValue)
      ) {
        const snapshotModuleId = typeof (snapshotValue as JsonObject).workflowModuleId === "string"
          ? (snapshotValue as JsonObject).workflowModuleId as string
          : workflowModuleDefaults["video-generation:reference-to-video"] ?? "";
        if (snapshotModuleId === sourceModuleId) {
          content = {
            ...content,
            generationSnapshot: {
              ...(snapshotValue as JsonObject),
              workflowModuleReplacedFrom: typeof (snapshotValue as JsonObject).workflowModuleReplacedFrom === "string"
                ? (snapshotValue as JsonObject).workflowModuleReplacedFrom
                : sourceModuleId,
              workflowModuleId: replacement.id,
              workflowModuleRevision: replacement.revision,
            },
          };
          changed = true;
        }
      }
      const processing = generationSnapshotFromContent(content)?.videoUpscale;
      if (processing?.workflowModuleId === sourceModuleId) {
        const migrated = { ...processing, workflowModuleReplacedFrom: sourceModuleId, workflowModuleId: replacement.id,
          workflowModuleName: replacement.name, workflowModuleRevision: replacement.revision };
        content = { ...content, videoUpscale: migrated,
          generationSnapshot: { ...(content.generationSnapshot as JsonObject), videoUpscale: migrated } };
        changed = true;
      }
      if (!changed) continue;
      const updated = await invoke<NodeRecord>("update_node", {
        input: { id: record.id, content },
      });
      updatedRecords.set(updated.id, updated);
    }
    if (!updatedRecords.size) return;
    setProjects((current) => current.map((project) => ({
      ...project,
      nodes: project.nodes.map((record) => updatedRecords.get(record.id) ?? record),
    })));
    setNodes((current) => current.map((node) => {
      const updated = updatedRecords.get(node.id);
      return updated ? { ...node, data: { ...node.data, record: updated } } : node;
    }));
  }, [projects, setNodes, workflowModuleDefaults]);

  const trashSelectedWorkflowModule = useCallback(async () => {
    if (!selectedWorkflowModule || selectedWorkflowModule.deletedAt) return;
    const replacement = workflowModules.find((module) => (
      !module.deletedAt
      && module.id === workflowModuleReplacementId
      && workflowModuleFamilyKey(module) === workflowModuleFamilyKey(selectedWorkflowModule)
    ));
    setWorkflowModulesBusy(true);
    try {
      if (replacement) {
        await replaceWorkflowModuleReferences(selectedWorkflowModule.id, replacement);
      }
      await invoke("trash_workflow_module", { id: selectedWorkflowModule.id });
      const modules = await refreshWorkflowModules(true);
      const remainingVisibleIds = workflowModuleVisibleIds.filter(
        (moduleId) => moduleId !== selectedWorkflowModule.id,
      );
      setWorkflowModuleVisibleIds(remainingVisibleIds);
      const next = modules.find((module) => !module.deletedAt);
      setSelectedWorkflowModuleId(next?.id ?? selectedWorkflowModule.id);
      setWorkflowModuleDefaults((current) => {
        const nextDefaults = { ...current };
        const familyKey = workflowModuleFamilyKey(selectedWorkflowModule);
        if (nextDefaults[familyKey] === selectedWorkflowModule.id) {
          const fallback = modules.find((module) => (
            !module.deletedAt
            && remainingVisibleIds.includes(module.id)
            && workflowModuleFamilyKey(module) === familyKey
          ));
          if (fallback) nextDefaults[familyKey] = fallback.id;
          else delete nextDefaults[familyKey];
        }
        const slot = workflowSlotForModule(selectedWorkflowModule);
        if (nextDefaults[slot] === selectedWorkflowModule.id) {
          const fallback = modules.find((module) => (
            !module.deletedAt
            && remainingVisibleIds.includes(module.id)
            && workflowSlotForModule(module) === slot
          ));
          if (fallback) nextDefaults[slot] = fallback.id;
          else delete nextDefaults[slot];
        }
        return nextDefaults;
      });
      setNotice(`方案“${selectedWorkflowModule.name}”已移入回收站`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, replaceWorkflowModuleReferences, reportError, selectedWorkflowModule, workflowModuleReplacementId, workflowModuleVisibleIds, workflowModules]);

  const restoreSelectedWorkflowModule = useCallback(async () => {
    if (!selectedWorkflowModule?.deletedAt) return;
    setWorkflowModulesBusy(true);
    try {
      const restored = await invoke<WorkflowModuleRecord>("restore_workflow_module", {
        id: selectedWorkflowModule.id,
      });
      await refreshWorkflowModules(true);
      setSelectedWorkflowModuleId(restored.id);
      setNotice(`方案“${restored.name}”已恢复`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, reportError, selectedWorkflowModule]);

  const purgeSelectedWorkflowModule = useCallback(async () => {
    if (!selectedWorkflowModule?.deletedAt) return;
    setWorkflowModulesBusy(true);
    try {
      await invoke("purge_workflow_module", { id: selectedWorkflowModule.id });
      const modules = await refreshWorkflowModules(true);
      setWorkflowModuleVisibleIds((current) => current.filter(
        (moduleId) => moduleId !== selectedWorkflowModule.id,
      ));
      setSelectedWorkflowModuleId(modules[0]?.id ?? "");
      setNotice("方案已彻底删除");
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, reportError, selectedWorkflowModule]);

  const restoreSelectedWorkflowModuleBackup = useCallback(async () => {
    if (!selectedWorkflowModule) return;
    setWorkflowModulesBusy(true);
    try {
      const restored = await invoke<WorkflowModuleRecord>("restore_workflow_module_backup", {
        id: selectedWorkflowModule.id,
      });
      await refreshWorkflowModules(true);
      setSelectedWorkflowModuleId(restored.id);
      setNotice(`方案“${restored.name}”已恢复到上一个覆盖前状态`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, reportError, selectedWorkflowModule]);

  const exportSelectedWorkflowModule = useCallback(async () => {
    if (!selectedWorkflowModule) return;
    setWorkflowModulesBusy(true);
    try {
      const exportPath = await invoke<string>("export_workflow_module", {
        id: selectedWorkflowModule.id,
      });
      await revealItemInDir(exportPath);
      setNotice(`方案已导出到 ${exportPath}`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [reportError, selectedWorkflowModule]);

  const importWorkflowModuleBundle = useCallback(async () => {
    let bundlePath: string | null;
    try {
      bundlePath = await openDialog({
        directory: false,
        multiple: false,
        title: "选择工作流方案备份",
        filters: [{ name: "工作流方案备份", extensions: ["zip"] }],
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (!bundlePath) return;
    setWorkflowModulesBusy(true);
    try {
      const imported = await invoke<WorkflowModuleRecord>("import_workflow_module_bundle", {
        bundlePath,
      });
      await refreshWorkflowModules(true);
      setSelectedWorkflowModuleId(imported.id);
      const importedFamilyKey = workflowModuleFamilyKey(imported);
      setWorkflowModuleDefaults((current) => current[importedFamilyKey]
        ? current
        : { ...current, [importedFamilyKey]: imported.id });
      setNotice(`备份已导入为新方案“${imported.name}”`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, reportError]);

  const requestWorkflowModuleRestore = useCallback(async () => {
    if (!selectedWorkflowModule) return;
    let bundlePath: string | null;
    try {
      bundlePath = await openDialog({
        directory: false,
        multiple: false,
        title: "选择用于恢复当前方案的备份",
        filters: [{ name: "工作流方案备份", extensions: ["zip"] }],
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (!bundlePath) return;
    setWorkflowModuleRestoreRequest({
      moduleId: selectedWorkflowModule.id,
      moduleName: selectedWorkflowModule.name,
      bundlePath,
    });
  }, [reportError, selectedWorkflowModule]);

  const restoreWorkflowModuleFromBundle = useCallback(async () => {
    if (!workflowModuleRestoreRequest) return;
    setWorkflowModulesBusy(true);
    try {
      const restored = await invoke<WorkflowModuleRecord>("restore_workflow_module_bundle", {
        id: workflowModuleRestoreRequest.moduleId,
        bundlePath: workflowModuleRestoreRequest.bundlePath,
      });
      await refreshWorkflowModules(true);
      setSelectedWorkflowModuleId(restored.id);
      setWorkflowModuleRestoreRequest(null);
      setNotice(`当前方案已从备份恢复为“${restored.name}”，覆盖前状态已保存为恢复点`);
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [refreshWorkflowModules, reportError, workflowModuleRestoreRequest]);

  const persistPatch = useCallback(
    (id: string, patch: NodePatch) => {
      // Read-only canvas: changes made by viewing (e.g. measured media size)
      // stay local; the server would refuse them (CANVAS-012c2 rework).
      if (canvasReadOnlyRef.current) return;
      const previous = pendingPatches.current.get(id) ?? {};
      pendingPatches.current.set(id, { ...previous, ...patch });
      const activeTimer = saveTimers.current.get(id);
      if (activeTimer) window.clearTimeout(activeTimer);
      const timer = window.setTimeout(async () => {
        const nextPatch = pendingPatches.current.get(id);
        pendingPatches.current.delete(id);
        saveTimers.current.delete(id);
        if (!nextPatch) return;
        try {
          const updated = await invoke<NodeRecord>("update_node", { input: { id, ...nextPatch } });
          if (!pendingPatches.current.has(id)) {
            setNodes((current) => current.map((node) => (
              node.id === id
                ? {
                  ...node,
                  width: updated.width,
                  height: updated.height,
                  style: { ...node.style, width: updated.width, height: updated.height },
                  data: { ...node.data, record: updated },
                }
                : node
            )));
          }
          setNotice("所有更改已保存");
        } catch (error) {
          reportError(error);
        }
      }, 450);
      saveTimers.current.set(id, timer);
      setNotice("正在保存…");
    },
    [reportError, setNodes],
  );

  const persistPatchImmediately = useCallback(
    async (id: string, patch: NodePatch) => {
      if (canvasReadOnlyRef.current) return;
      const activeTimer = saveTimers.current.get(id);
      if (activeTimer) window.clearTimeout(activeTimer);
      saveTimers.current.delete(id);
      const pendingPatch = pendingPatches.current.get(id) ?? {};
      pendingPatches.current.delete(id);
      const nextPatch = { ...pendingPatch, ...patch };
      setNotice("正在保存…");
      try {
        const updated = await invoke<NodeRecord>("update_node", { input: { id, ...nextPatch } });
        if (!pendingPatches.current.has(id)) {
          setNodes((current) => current.map((node) => (
            node.id === id
              ? {
                ...node,
                width: updated.width,
                height: updated.height,
                style: { ...node.style, width: updated.width, height: updated.height },
                data: { ...node.data, record: updated },
              }
              : node
          )));
        }
        setNotice("所有更改已保存");
      } catch (error) {
        reportError(error);
      }
    },
    [reportError, setNodes],
  );

  const manualSavedPromptContent = (content: JsonObject): JsonObject | null => {
    const saved = content.manualSavedPromptContent;
    return saved && typeof saved === "object" && !Array.isArray(saved)
      ? saved as JsonObject
      : null;
  };

  const changeNode = useCallback(
    (id: string, patch: NodePatch) => {
      const currentRecord = nodesSnapshot.current.find((node) => node.id === id)?.data.record;
      const nextPatch = currentRecord?.kind === "text"
        && isContentIterationContent(currentRecord.content)
        && patch.content
        && !manualSavedPromptContent(currentRecord.content)
        ? {
          ...patch,
          content: {
            ...patch.content,
            manualSavedPromptContent: { ...currentRecord.content },
          },
        }
        : patch;
      setNodes((current) =>
        current.map((node) => {
          if (node.id !== id) return node;
          const record = { ...node.data.record, ...nextPatch };
          return {
            ...node,
            width: nextPatch.width ?? node.width,
            height: nextPatch.height ?? node.height,
            style: {
              ...node.style,
              width: nextPatch.width ?? node.style?.width,
              height: nextPatch.height ?? node.style?.height,
            },
            data: { ...node.data, record },
          };
        }),
      );
      if ("title" in nextPatch) {
        void persistPatchImmediately(id, nextPatch);
      } else {
        persistPatch(id, nextPatch);
      }
    },
    [persistPatch, persistPatchImmediately, setNodes],
  );

  const replaceNodeRecord = useCallback((record: NodeRecord) => {
    setNodes((current) => current.map((node) => (
      node.id === record.id
        ? {
          ...node,
          width: record.width,
          height: record.height,
          position: { x: record.x, y: record.y },
          style: { ...node.style, width: record.width, height: record.height },
          data: { ...node.data, record },
        }
        : node
    )));
  }, [setNodes]);

  const rememberH3LoraPreference = useCallback((patch: H3LoraPreferencePatch) => {
    setH3LoraPreference((current) => {
      const next = { ...current, ...patch };
      const content: JsonObject = {
        loraName: next.loraName,
        loraStrength: next.loraStrength,
        loraBypassed: next.loraBypassed,
        secondaryLoraName: next.secondaryLoraName,
        secondaryLoraStrength: next.secondaryLoraStrength,
        secondaryLoraBypassed: next.secondaryLoraBypassed,
        styleLoras: next.styleLoras,
        styleLoraName: next.styleLoraName,
        styleLoraStrength: next.styleLoraStrength,
        styleLoraBypassed: next.styleLoraBypassed,
        styleLoraApplyToSecondary: next.styleLoraApplyToSecondary,
      };
      return {
        loraName: h3LoraNameFromContent(content),
        loraStrength: h3LoraStrengthFromContent(content),
        loraBypassed: h3LoraBypassedFromContent(content),
        secondaryLoraName: h3SecondaryLoraNameFromContent(content),
        secondaryLoraStrength: h3SecondaryLoraStrengthFromContent(content),
        secondaryLoraBypassed: h3SecondaryLoraBypassedFromContent(content),
        styleLoras: h3StyleLorasFromContent(content),
        styleLoraName: h3StyleLoraNameFromContent(content),
        styleLoraStrength: h3StyleLoraStrengthFromContent(content),
        styleLoraBypassed: h3StyleLoraBypassedFromContent(content),
        styleLoraApplyToSecondary: h3StyleLoraApplyToSecondaryFromContent(content),
      };
    });
  }, []);

  useEffect(() => {
    if (!h3LoraCatalogLoaded || !h3LoraOptions.length) return;
    const fallback = h3LoraOptions.find((lora) => sameH3LoraName(lora, DEFAULT_H3_LORA_NAME))
      ?? h3LoraOptions[0];
    for (const node of nodesSnapshot.current) {
      const record = node.data.record;
      if (record.kind !== "video-generation") continue;
      if (import.meta.env.MODE === "web" && videoExecutionChannelFromContent(record.content) === "colab") {
        continue;
      }
      const currentLoraName = h3LoraNameFromContent(record.content);
      const currentSecondaryLoraName = h3SecondaryLoraNameFromContent(record.content);
      const currentStyleLoraName = h3StyleLoraNameFromContent(record.content);
      const primaryNeedsReplacement = Boolean(currentLoraName) && !h3LoraOptions.some(
        (lora) => sameH3LoraName(lora, currentLoraName),
      );
      const secondaryNeedsReplacement = Boolean(currentSecondaryLoraName)
        && !h3SecondaryLoraBypassedFromContent(record.content)
        && !h3LoraOptions.some((lora) => sameH3LoraName(lora, currentSecondaryLoraName));
      const styleNeedsReplacement = !Array.isArray(record.content.generationStyleLoras) && Boolean(currentStyleLoraName)
        && !h3StyleLoraBypassedFromContent(record.content)
        && !h3LoraOptions.some((lora) => sameH3LoraName(lora, currentStyleLoraName));
      if (!primaryNeedsReplacement && !secondaryNeedsReplacement && !styleNeedsReplacement) continue;
      changeNode(record.id, {
        content: {
          ...record.content,
          ...(primaryNeedsReplacement ? { generationLoraName: fallback } : {}),
          ...(secondaryNeedsReplacement ? { generationSecondaryLoraName: fallback } : {}),
          ...(styleNeedsReplacement ? { generationStyleLoraName: fallback } : {}),
          status: "idle",
          validationMessage: "",
        },
      });
    }
  }, [changeNode, h3LoraCatalogLoaded, h3LoraOptions]);

  useEffect(() => {
    if (!workflowModulesReady) return;
    const activeModules = workflowModules.filter((module) => !module.deletedAt);
    for (const node of nodesSnapshot.current) {
      const record = node.data.record;
      if (record.kind === "video-generation") {
        const configuredId = typeof record.content.workflowModuleId === "string"
          ? record.content.workflowModuleId
          : "";
        if (configuredId) continue;
        const slot = workflowSlotForVideoMode(videoGenerationModeFromContent(record.content));
        const fallbackId = workflowModuleDefaults[slot] ?? "";
        const fallback = activeModules.find((module) => module.id === fallbackId && workflowSlotForModule(module) === slot);
        if (!fallback) continue;
        changeNode(record.id, {
          content: {
            ...record.content,
            workflowModuleId: fallback.id,
            workflowModuleRevision: fallback.revision,
          },
        });
        continue;
      }
      if (record.kind !== "generated-video") continue;
      const snapshotValue = record.content.generationSnapshot;
      if (!snapshotValue || typeof snapshotValue !== "object" || Array.isArray(snapshotValue)) continue;
      const snapshot = snapshotValue as JsonObject;
      if (typeof snapshot.workflowModuleId === "string" && snapshot.workflowModuleId) continue;
      const sourceGeneratorId = typeof record.content.sourceGeneratorId === "string"
        ? record.content.sourceGeneratorId
        : "";
      const sourceGenerator = nodesSnapshot.current.find((candidate) => candidate.id === sourceGeneratorId)?.data.record;
      const sourceModuleId = sourceGenerator && typeof sourceGenerator.content.workflowModuleId === "string"
        ? sourceGenerator.content.workflowModuleId
        : workflowModuleDefaults["video-generation:reference-to-video"] ?? "";
      const fallback = activeModules.find((module) => module.id === sourceModuleId);
      if (!fallback) continue;
      changeNode(record.id, {
        content: {
          ...record.content,
          generationSnapshot: {
            ...snapshot,
            workflowModuleId: fallback.id,
            workflowModuleRevision: fallback.revision,
          },
        },
      });
    }
  }, [changeNode, workflowModuleDefaults, workflowModules, workflowModulesReady]);

  useEffect(() => {
    if (!activeProjectId) return;
    const prunedPersisted = persistedComfyTasks.current.filter(
      (task) => !isExternalVideoChannel(task.snapshot.channel),
    );
    if (prunedPersisted.length !== persistedComfyTasks.current.length) {
      savePersistedComfyTasks(prunedPersisted);
    }
    const reconstructedTasks = contentNodes
      .map((node) => node.data.record)
      .filter((record) => {
        if (
          isExternalVideoChannel(record.content.externalProvider)
          || isExternalVideoChannel(record.content.generationChannel)
          || typeof record.content.externalJobId === "string"
        ) {
          return false;
        }
        const status = record.content.status;
        const validationMessage = typeof record.content.validationMessage === "string"
          ? record.content.validationMessage
          : "";
        const failedImageRecovery = record.kind === "generated-image"
          && record.content.generationPlaceholder === true
          && status === "invalid"
          && /^图片(?:生成|放大)恢复失败：/.test(validationMessage);
        const interruptedWebGeneration = import.meta.env.MODE === "web"
          && recoverableWebGenerationFailure(record.content);
        return status === "running"
          || status === "cancelling"
          || (status === "invalid" && (
            validationMessage === "生成任务已中断或未记录" || failedImageRecovery || interruptedWebGeneration
          ));
      })
      .map(persistedComfyTaskFromPlaceholder)
      .filter((task): task is PersistedComfyTask => Boolean(task))
      .filter((task) => !persistedComfyTasks.current.some(
        (candidate) => candidate.clientId === task.clientId,
      ));
    if (reconstructedTasks.length) {
      savePersistedComfyTasks([
        ...persistedComfyTasks.current,
        ...reconstructedTasks,
      ]);
    }
    const persistedNodeIds = new Set(
      persistedComfyTasks.current
        .filter((task) => task.canvasId === activeProjectId)
        .flatMap((task) => [task.nodeId, task.placeholderNodeId].filter(
          (nodeId): nodeId is string => Boolean(nodeId),
        )),
    );
    contentNodes.forEach((node) => {
      if (
        isExternalVideoChannel(node.data.record.content.externalProvider)
        || isExternalVideoChannel(node.data.record.content.generationChannel)
        || typeof node.data.record.content.externalJobId === "string"
      ) {
        return;
      }
      const status = node.data.record.content.status;
      if (status !== "running" && status !== "cancelling") return;
      const isPlaceholder = node.data.record.content.generationPlaceholder === true;
      const sourceGeneratorId = isPlaceholder && typeof node.data.record.content.sourceGeneratorId === "string"
        ? node.data.record.content.sourceGeneratorId
        : "";
      if (
        persistedNodeIds.has(node.id)
        || runningComfyClients.current.has(node.id)
        || (sourceGeneratorId && runningComfyClients.current.has(sourceGeneratorId))
      ) return;
      changeNode(node.id, {
        content: {
          ...node.data.record.content,
          status: isPlaceholder ? "invalid" : "idle",
          executionProgress: null,
          validationMessage: isPlaceholder ? "生成任务已中断或未记录" : "",
        },
      });
    });
  }, [activeProjectId, changeNode, contentNodes, savePersistedComfyTasks]);

  useEffect(() => {
    const recordsById = new Map(contentNodes.map((node) => [node.id, node.data.record]));
    const mediaKindsByTarget = new Map<string, string[]>();
    const textInputCountByTarget = new Map<string, number>();
    const textInputIdsByTarget = new Map<string, string[]>();

    for (const edge of edges) {
      const source = recordsById.get(edge.source);
      if (!source) continue;
      if (source.kind === "text") {
        textInputCountByTarget.set(
          edge.target,
          (textInputCountByTarget.get(edge.target) ?? 0) + 1,
        );
        textInputIdsByTarget.set(edge.target, [
          ...(textInputIdsByTarget.get(edge.target) ?? []),
          source.id,
        ]);
        continue;
      }
      const mediaKind = videoInputMediaKind(source);
      if (!mediaKind) continue;
      const kinds = mediaKindsByTarget.get(edge.target) ?? [];
      kinds.push(mediaKind);
      mediaKindsByTarget.set(edge.target, kinds);
    }

    for (const node of contentNodes) {
      const record = node.data.record;
      if (record.kind === "audio") {
        if (record.height < AUDIO_NODE_MIN_HEIGHT) {
          changeNode(node.id, { height: AUDIO_NODE_MIN_HEIGHT });
        }
        continue;
      }
      if (record.kind === "image-generation") {
        const currentTextInputCount = textInputCountByTarget.get(node.id) ?? 0;
        const configuredModuleId = typeof record.content.workflowModuleId === "string"
          ? record.content.workflowModuleId
          : workflowModuleDefaults["image-generation"] ?? "";
        // CANVAS-024c: an old image node becomes the generic node in place, once its package
        // is known (or cannot be: module gone or unreadable). Read-only canvases are shown
        // converted but not written.
        const moduleKnown = workflowModules.some((module) => !module.deletedAt && module.id === configuredModuleId);
        const generate = workflowPackages[configuredModuleId]?.operations.generate;
        if (
          needsLegacyImageConversion(record.content)
          && !canvasReadOnlyRef.current
          && (generate || workflowPackageFailures[configuredModuleId] || !moduleKnown)
        ) {
          changeNode(node.id, { content: convertLegacyImageNodeContent(record.content, generate) });
          continue;
        }
        const imageInputCount = (mediaKindsByTarget.get(node.id) ?? [])
          .filter((kind) => kind === "image")
          .length;
        const connectedTextRecords = (textInputIdsByTarget.get(node.id) ?? [])
          .map((inputId) => recordsById.get(inputId))
          .filter((input): input is NodeRecord => input?.kind === "text");
        const connectedTextIds = orderedNodeRecordsFromContent(
          record.content,
          "textInputOrder",
          connectedTextRecords,
        ).map((input) => input.id);
        const storedActiveTextId = typeof record.content.activeTextInputId === "string"
          ? record.content.activeTextInputId
          : "";
        const activeTextInputId = connectedTextIds.includes(storedActiveTextId)
          ? storedActiveTextId
          : connectedTextIds[0] ?? "";
        const storedLayoutTextInputCount = typeof record.content.layoutTextInputCount === "number"
          && Number.isFinite(record.content.layoutTextInputCount)
          ? Math.max(0, Math.floor(record.content.layoutTextInputCount))
          : null;
        const storedLayoutImageInputCount = typeof record.content.layoutImageInputCount === "number"
          && Number.isFinite(record.content.layoutImageInputCount)
          ? Math.max(0, Math.floor(record.content.layoutImageInputCount))
          : null;
        // The generic node fits its own height to what it draws (CanvasNode measures it).
        if (
          storedLayoutTextInputCount === currentTextInputCount
          && storedLayoutImageInputCount === imageInputCount
          && storedActiveTextId === activeTextInputId
        ) continue;
        changeNode(node.id, {
          content: {
            ...record.content,
            activeTextInputId,
            layoutTextInputCount: currentTextInputCount,
            layoutImageInputCount: imageInputCount,
          },
        });
        continue;
      }
      if (record.kind !== "video-generation") continue;
      const storedManualHeight = typeof record.content.manualHeight === "number"
        ? record.content.manualHeight
        : null;
      const currentStyleLoraCount = h3StyleLorasFromContent(record.content).length;
      const detailsExpanded = record.content.videoDetailsExpanded === true;
      const layoutDetailsChanged = record.content.layoutVideoDetailsExpanded !== detailsExpanded
        || record.content.layoutVideoDetailsVersion !== 4;
      const minimumHeight = detailsExpanded ? VIDEO_NODE_BASE_HEIGHT : VIDEO_NODE_COMPACT_BASE_HEIGHT;
      const storedLayoutStyleLoraCount = typeof record.content.layoutStyleLoraCount === "number"
        ? record.content.layoutStyleLoraCount
        : null;
      const currentTextInputCount = textInputCountByTarget.get(node.id) ?? 0;
      const storedLayoutTextInputCount = typeof record.content.layoutTextInputCount === "number"
        && Number.isFinite(record.content.layoutTextInputCount)
        ? Math.max(0, Math.floor(record.content.layoutTextInputCount))
        : null;
      const mediaKinds = mediaKindsByTarget.get(node.id) ?? [];
      // Upgrade only nodes that still use the former default width. Any other
      // width is an intentional user resize and must remain untouched.
      const shouldUpgradeLegacyWidth = record.width === LEGACY_VIDEO_GENERATION_NODE_WIDTH;
      const targetWidth = shouldUpgradeLegacyWidth
        ? VIDEO_GENERATION_NODE_WIDTH
        : record.width;
      const shouldRenameStoryboardGenerator = record.content.storyboardReferenceCompiler === true
        && record.title === "分镜联动视频生成";
      const configuredModuleId = typeof record.content.workflowModuleId === "string"
        ? record.content.workflowModuleId
        : workflowModuleDefaults[
        workflowSlotForVideoMode(videoGenerationModeFromContent(record.content))
        ] ?? "";
      const supportsPrimaryUpscaleFactor = workflowModules.some((module) => (
        !module.deletedAt
        && module.id === configuredModuleId
        && Boolean(module.bindings.primaryUpscaleNodeId?.trim())
      ));
      const fullContentHeight = videoGenerationAutoHeight(
        mediaKinds,
        currentTextInputCount,
        targetWidth,
        record.content.storyboardReferenceCompiler === true,
        supportsPrimaryUpscaleFactor,
        h3StyleLorasFromContent(record.content).length,
        detailsExpanded,
      );
      // Media groups do not scroll: let a newly connected reference asset grow
      // the outer node until its complete group is visible. Text rows remain
      // capped by videoGenerationAutoHeight at VIDEO_NODE_MAX_VISIBLE_TEXT_INPUTS.
      let desiredHeight = Math.max(
        minimumHeight,
        record.height,
        fullContentHeight,
      );
      if (storedLayoutTextInputCount === null) {
        const currentTextOnlyHeight = videoGenerationAutoHeight(
          [],
          currentTextInputCount,
          targetWidth,
          record.content.storyboardReferenceCompiler === true,
          supportsPrimaryUpscaleFactor,
          h3StyleLorasFromContent(record.content).length,
          detailsExpanded,
        );
        desiredHeight = Math.min(
          fullContentHeight,
          Math.max(desiredHeight, currentTextOnlyHeight),
        );
      } else if (storedLayoutTextInputCount !== currentTextInputCount) {
        const previousContentHeight = videoGenerationAutoHeight(
          mediaKinds,
          storedLayoutTextInputCount,
          targetWidth,
          record.content.storyboardReferenceCompiler === true,
          supportsPrimaryUpscaleFactor,
          h3StyleLorasFromContent(record.content).length,
          detailsExpanded,
        );
        desiredHeight = Math.min(
          fullContentHeight,
          Math.max(
            minimumHeight,
            record.height + fullContentHeight - previousContentHeight,
          ),
        );
      }
      // Slot removal must release the previous rows' space instead of keeping
      // record.height as a permanent lower bound. Also normalize older nodes.
      if (storedLayoutStyleLoraCount !== currentStyleLoraCount || layoutDetailsChanged) {
        desiredHeight = fullContentHeight;
      }
      const connectedTextRecords = (textInputIdsByTarget.get(node.id) ?? [])
        .map((inputId) => recordsById.get(inputId))
        .filter((input): input is NodeRecord => input?.kind === "text");
      const connectedTextIds = orderedNodeRecordsFromContent(
        record.content,
        "textInputOrder",
        connectedTextRecords,
      ).map((input) => input.id);
      const storedActiveTextId = typeof record.content.activeTextInputId === "string"
        ? record.content.activeTextInputId
        : "";
      const activeTextInputId = connectedTextIds.includes(storedActiveTextId)
        ? storedActiveTextId
        : connectedTextIds[0] ?? "";
      if (
        !shouldUpgradeLegacyWidth
        && !shouldRenameStoryboardGenerator
        && Math.abs(record.height - desiredHeight) < 0.5
        && storedManualHeight !== null
        && Math.abs(storedManualHeight - desiredHeight) < 0.5
        && storedActiveTextId === activeTextInputId
        && storedLayoutTextInputCount === currentTextInputCount
        && storedLayoutStyleLoraCount === currentStyleLoraCount
        && !layoutDetailsChanged
      ) continue;
      changeNode(node.id, {
        ...(shouldRenameStoryboardGenerator ? { title: "智能视频生成" } : {}),
        width: targetWidth,
        height: desiredHeight,
        content: {
          ...record.content,
          manualHeight: desiredHeight,
          activeTextInputId,
          layoutTextInputCount: currentTextInputCount,
          layoutStyleLoraCount: currentStyleLoraCount,
          layoutVideoDetailsExpanded: detailsExpanded,
          layoutVideoDetailsVersion: 4,
        },
      });
    }
  }, [changeNode, contentNodes, edges, workflowModuleDefaults, workflowModules, workflowPackageFailures, workflowPackages]);

  const rememberDeletedBatch = useCallback((batch: DeletedBatch) => {
    undoStack.current.push({ kind: "node-delete", batch });
    if (undoStack.current.length > 50) undoStack.current.shift();
  }, []);

  const rememberUndoEntry = useCallback((entry: CanvasUndoEntry) => {
    undoStack.current.push(entry);
    if (undoStack.current.length > 50) undoStack.current.shift();
  }, []);

  const flushNodePatches = useCallback(async (ids: string[]) => {
    await Promise.all(ids.map(async (id) => {
      const timer = saveTimers.current.get(id);
      if (timer) window.clearTimeout(timer);
      saveTimers.current.delete(id);
      const patch = pendingPatches.current.get(id);
      pendingPatches.current.delete(id);
      if (patch) await invoke<NodeRecord>("update_node", { input: { id, ...patch } });
    }));
  }, []);

  const saveTextNodeImmediately = useCallback(async (nodeId: string) => {
    const timer = saveTimers.current.get(nodeId);
    if (timer) window.clearTimeout(timer);
    saveTimers.current.delete(nodeId);
    const pendingPatch = pendingPatches.current.get(nodeId) ?? {};
    pendingPatches.current.delete(nodeId);
    const currentRecord = nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record;
    const draftContent = pendingPatch.content ?? currentRecord?.content;
    if (!currentRecord || currentRecord.kind !== "text" || !draftContent) {
      await flushNodePatches([nodeId]);
      setNotice("已手动保存到数据库");
      return;
    }
    if (!isContentIterationContent(currentRecord.content)) {
      const automaticContent = { ...draftContent };
      delete automaticContent.manualSavedPromptContent;
      const updated = await invoke<NodeRecord>("update_node", {
        input: {
          id: nodeId,
          ...pendingPatch,
          content: automaticContent,
        },
      });
      setNodes((current) => current.map((node) => (
        node.id === nodeId
          ? {
            ...node,
            width: updated.width,
            height: updated.height,
            style: { ...node.style, width: updated.width, height: updated.height },
            data: { ...node.data, record: updated },
          }
          : node
      )));
      setNotice("已自动保存到数据库");
      return;
    }
    const confirmedContent = { ...draftContent };
    delete confirmedContent.manualSavedPromptContent;
    try {
      const updated = await invoke<NodeRecord>("update_node", {
        input: {
          id: nodeId,
          ...pendingPatch,
          content: {
            ...draftContent,
            manualSavedPromptContent: confirmedContent,
          },
        },
      });
      setNodes((current) => current.map((node) => (
        node.id === nodeId
          ? {
            ...node,
            width: updated.width,
            height: updated.height,
            style: { ...node.style, width: updated.width, height: updated.height },
            data: { ...node.data, record: updated },
          }
          : node
      )));
      setNotice("已手动保存到数据库");
    } catch (error) {
      reportError(error);
      throw error;
    }
  }, [flushNodePatches, reportError, setNodes]);

  const markGeneratedVideoFullyPlayed = useCallback((nodeId: string) => {
    const node = nodesSnapshot.current.find((candidate) => candidate.id === nodeId);
    if (!node || node.data.record.kind !== "generated-video") return;
    if (node.data.record.content.hasBeenPlayed !== false) return;
    changeNode(nodeId, {
      content: {
        ...node.data.record.content,
        hasBeenPlayed: true,
      },
    });
    void flushNodePatches([nodeId]).catch(reportError);
  }, [changeNode, flushNodePatches, reportError]);

  const deletePromptVersionFromNode = useCallback(async (nodeId: string, versionId: string) => {
    const flowNode = nodesSnapshot.current.find((node) => node.id === nodeId);
    const record = flowNode?.data.record;
    if (!record || !isContentIterationContent(record.content)) {
      setNotice("找不到内容迭代节点");
      return;
    }
    const versions = promptVersionsFromContent(record.content);
    const version = versions.find((candidate) => candidate.id === versionId);
    if (!version) {
      setNotice("要删除的历史版本不存在");
      return;
    }
    const remaining = versions
      .filter((candidate) => candidate.id !== versionId)
      .map((candidate, index) => ({ ...candidate, label: `v${index + 1}` }));
    const activeId = typeof record.content.activePromptVersionId === "string"
      ? record.content.activePromptVersionId
      : "";
    const nextActive = remaining.length
      ? activeId === versionId
        ? remaining[remaining.length - 1]
        : remaining.find((candidate) => candidate.id === activeId) ?? remaining[0]
      : null;
    const nextContent: JsonObject = {
      ...record.content,
      text: nextActive?.text ?? "",
      information: nextActive?.information ?? "",
      promptVersions: remaining,
      activePromptVersionId: nextActive?.id ?? "",
      bestPromptVersionId: record.content.bestPromptVersionId === versionId
        ? ""
        : record.content.bestPromptVersionId,
    };
    try {
      await flushNodePatches([nodeId]);
      const updated = await invoke<NodeRecord>("update_node", {
        input: { id: nodeId, content: nextContent },
      });
      replaceNodeRecord(updated);
      rememberUndoEntry({
        kind: "prompt-version-delete",
        previousNode: structuredClone(record),
      });
      setNotice(`已删除 ${version.label}，按 Ctrl+Z 恢复`);
    } catch (error) {
      reportError(error);
    }
  }, [flushNodePatches, rememberUndoEntry, replaceNodeRecord, reportError]);

  const videoFilePathsForRecords = useCallback((records: NodeRecord[]) => {
    const paths = records.flatMap((record) => {
      if (record.kind === "video") {
        const assetPath = typeof record.content.assetPath === "string"
          ? record.content.assetPath.trim()
          : "";
        return assetPath ? [assetPath] : [];
      }
      if (record.kind === "generated-video") {
        if (import.meta.env.MODE === "web") return generatedVideoDeletionPaths(comfyOutputRootRef.current, record.content);
        const mappedPath = mappedComfyOutputPath(comfyOutputRootRef.current, record.content);
        return mappedPath ? [mappedPath] : [];
      }
      return [];
    });
    return [...new Set(paths)];
  }, []);

  const requestVideoDeletionChoice = useCallback((records: NodeRecord[]) => {
    const videoRecords = records.filter(
      (record) => record.content.generationPlaceholder !== true
        && (record.kind === "video" || record.kind === "generated-video"),
    );
    if (!videoRecords.length) return Promise.resolve<VideoDeletionChoice>("node-only");
    // Without file deletion rights only the node can go; confirm that once.
    if (!canDeleteFilesRef.current) {
      return new Promise<VideoDeletionChoice>((resolve) => setNodeOnlyDeletionRequest({ count: videoRecords.length, media: "视频", resolve }));
    }
    const filePaths = videoFilePathsForRecords(videoRecords);
    return new Promise<VideoDeletionChoice>((resolve) => {
      setVideoDeletionRequest({
        videoCount: videoRecords.length,
        filePaths,
        resolve,
      });
    });
  }, [videoFilePathsForRecords]);

  const finishVideoDeletionChoice = useCallback((choice: VideoDeletionChoice) => {
    const request = videoDeletionRequest;
    if (!request) return;
    setVideoDeletionRequest(null);
    request.resolve(choice);
  }, [videoDeletionRequest]);

  const imageFilePathsForRecords = useCallback((records: NodeRecord[]) => {
    const paths = records.flatMap((record) => {
      if (record.kind !== "generated-image") return [];
      const mappedPath = mappedComfyOutputPath(comfyOutputRootRef.current, record.content);
      return mappedPath ? [mappedPath] : [];
    });
    return [...new Set(paths)];
  }, []);

  const isDirectGeneratedImageOutput = useCallback((record: NodeRecord) => {
    if (
      record.kind !== "generated-image"
      || record.content.generationPlaceholder === true
      || record.content.generatedImageCopy === true
      || record.source === "clipboard"
    ) return false;
    return edgesSnapshot.current.some((edge) => {
      if (edge.target !== record.id) return false;
      const kind = (edge.data as CanvasEdgeData | undefined)?.record?.kind;
      return kind === "output";
    });
  }, []);

  const requestImageDeletionChoice = useCallback((records: NodeRecord[]) => {
    const imageRecords = records.filter(
      (record) => isDirectGeneratedImageOutput(record),
    );
    if (!imageRecords.length) return Promise.resolve<VideoDeletionChoice>("node-only");
    if (!canDeleteFilesRef.current) {
      return new Promise<VideoDeletionChoice>((resolve) => setNodeOnlyDeletionRequest({ count: imageRecords.length, media: "图片", resolve }));
    }
    const filePaths = imageFilePathsForRecords(imageRecords);
    return new Promise<VideoDeletionChoice>((resolve) => {
      setImageDeletionRequest({
        imageCount: imageRecords.length,
        filePaths,
        resolve,
      });
    });
  }, [imageFilePathsForRecords, isDirectGeneratedImageOutput]);

  const finishImageDeletionChoice = useCallback((choice: VideoDeletionChoice) => {
    const request = imageDeletionRequest;
    if (!request) return;
    setImageDeletionRequest(null);
    request.resolve(choice);
  }, [imageDeletionRequest]);

  const cancelTasksForDeletedPlaceholders = useCallback(async (records: NodeRecord[]) => {
    type PlaceholderTask = Pick<PersistedComfyTask, "clientId" | "nodeId" | "kind" | "placeholderNodeId"> & {
      channel?: VideoExecutionChannel;
    };
    const externalPlaceholderJobIds = records
      .filter((record) => (
        record.content.generationPlaceholder === true
        && typeof record.content.externalJobId === "string"
        && record.content.externalJobId
        && ["queued", "running", "awaiting_confirmation", "confirming"].includes(String(record.content.status ?? ""))
      ))
      .map((record) => String(record.content.externalJobId));
    for (const jobId of [...new Set(externalPlaceholderJobIds)]) {
      try {
        await externalProviders.cancelVideo(jobId);
      } catch (error) {
        reportError(error);
      }
    }
    const tasks: PlaceholderTask[] = records
      .filter((record) => (
        record.content.generationPlaceholder === true
        && !isExternalVideoChannel(record.content.externalProvider)
        && typeof record.content.externalJobId !== "string"
      ))
      .flatMap<PlaceholderTask>((record) => {
        const clientId = typeof record.content.placeholderClientId === "string"
          ? record.content.placeholderClientId
          : "";
        if (!clientId) return [];
        const persisted = persistedComfyTasks.current.find((task) => task.clientId === clientId);
        if (persisted) return [{ ...persisted, channel: persisted.snapshot.channel }];
        const sourceGeneratorId = typeof record.content.sourceGeneratorId === "string"
          ? record.content.sourceGeneratorId
          : "";
        const sourcePreviewId = typeof record.content.sourcePreviewId === "string"
          ? record.content.sourcePreviewId
          : "";
        const nodeId = sourcePreviewId || sourceGeneratorId;
        if (!nodeId) return [];
        return [{
          clientId,
          nodeId,
          placeholderNodeId: record.id,
          channel: generationSnapshotFromContent(record.content)?.channel,
          kind: record.kind === "generated-image"
            ? sourcePreviewId ? "image-upscale" as const : "image-generation" as const
            : record.content.videoUpscale ? "video-upscale" as const : sourcePreviewId ? "secondary" as const : "generation" as const,
        }];
      })
      .filter((task) => Boolean(task.clientId));
    const uniqueTasks = [...new Map(tasks.map((task) => [task.clientId, task])).values()];

    for (const task of uniqueTasks) {

      cancelledComfyClients.current.add(task.clientId);
      try {
        await invoke<string | null>("cancel_comfyui_workflow", {
          serverUrl: comfyServerUrlForChannel(task.channel),
          clientId: task.clientId,
        });
      } catch (error) {
        cancelledComfyClients.current.delete(task.clientId);
        throw error;
      }

      const remainingTaskCount = [...(runningComfyClients.current.get(task.nodeId) ?? [])]
        .filter((clientId) => clientId !== task.clientId)
        .length;
      const sourceNode = nodesSnapshot.current.find((node) => node.id === task.nodeId)?.data.record;
      if (sourceNode) {
        changeNode(task.nodeId, {
          content: {
            ...sourceNode.content,
            status: remainingTaskCount ? "running" : "cancelled",
            executionProgress: null,
            validationMessage: remainingTaskCount
              ? `已通过删除占位取消任务，仍有 ${remainingTaskCount} 个任务`
              : `已通过删除占位取消 ComfyUI ${(task.kind === "image-generation" || task.kind === "image-upscale")
                ? task.kind === "image-upscale" ? "图片放大" : "图片生成"
                : task.kind === "video-upscale" ? "超分" : task.kind === "secondary" ? "2采" : "生成"}`,
          },
        });
      }
      if (task.placeholderNodeId) {
        const placeholderNode = nodesSnapshot.current.find(
          (node) => node.id === task.placeholderNodeId,
        )?.data.record;
        if (placeholderNode?.content.generationPlaceholder === true) {
          changeNode(task.placeholderNodeId, {
            content: {
              ...placeholderNode.content,
              status: "cancelled",
              executionProgress: null,
              validationMessage: "已通过删除占位取消任务",
            },
          });
        }
        completedGenerationPlaceholders.current.add(task.placeholderNodeId);
      }
      if (!ownedComfyClients.current.has(task.clientId)) {
        forgetComfyTask(task.clientId);
        unregisterComfyTask(task.nodeId, task.clientId);
        cancelledComfyClients.current.delete(task.clientId);
      }
    }
    return uniqueTasks.length;
  }, [changeNode, comfyServerUrlForChannel, forgetComfyTask, unregisterComfyTask]);

  const deleteCanvasNodes = useCallback(
    async (nodesToDelete: CanvasFlowNode[], requestedFileDeletion = false) => {
      if (!nodesToDelete.length || nodeDeletionInProgress.current) return;
      if (canvasReadOnlyRef.current) {
        setNotice(READ_ONLY_NOTICE);
        return;
      }
      // Deleting the generated files themselves is admin-only on the Web.
      const deleteSourceFiles = requestedFileDeletion && canDeleteFilesRef.current;
      nodeDeletionInProgress.current = true;
      const initialRecords = nodesToDelete.map((node) => node.data.record);
      const deletedOriginalImageIds = new Set(
        initialRecords
          .filter((record) => isDirectGeneratedImageOutput(record))
          .map((record) => record.id),
      );
      const copiedImageRecords = deletedOriginalImageIds.size
        ? nodesSnapshot.current
          .map((node) => node.data.record)
          .filter((record) => (
            record.kind === "generated-image"
            && typeof record.content.generatedImageCopyOriginId === "string"
            && deletedOriginalImageIds.has(record.content.generatedImageCopyOriginId)
          ))
        : [];
      const records = [...new Map(
        [...initialRecords, ...copiedImageRecords].map((record) => [record.id, record]),
      ).values()];
      try {
        const generatedVideoRecords = records.filter((record) => (
          record.content.generationPlaceholder !== true
          && record.kind === "generated-video"
        ));
        const generatedImageRecords = records.filter((record) => record.kind === "generated-image"
          && record.content.generationPlaceholder !== true);
        const generatedImageFileOwners = generatedImageRecords.filter(isDirectGeneratedImageOutput);
        const deletingGeneratedImages = generatedImageRecords.length > 0 && !generatedVideoRecords.length;
        const choice = deleteSourceFiles && (generatedVideoRecords.length > 0 || generatedImageFileOwners.length > 0)
          ? "node-and-file"
          : deletingGeneratedImages
            ? await requestImageDeletionChoice(records)
            : await requestVideoDeletionChoice(records);
        if (choice === "cancel") return;

        if (import.meta.env.MODE === "web" && choice === "node-and-file" && generatedVideoRecords.some(
          (record) => !generatedVideoDeletionPaths(comfyOutputRootRef.current, record.content).length,
        )) {
          throw new Error("无法定位 ComfyUI 视频原件，请先在设置中填写服务器可访问的输出映射目录，并确认视频文件信息完整。");
        }

        const cancelledPlaceholderTaskCount = await cancelTasksForDeletedPlaceholders(records);

        const ids = records.map((record) => record.id);
        await flushNodePatches(ids);
        const batch = await invoke<DeletedBatch>("delete_nodes_undoable", {
          input: { ids },
        });

        if (choice === "node-and-file") {
          try {
            if (generatedVideoRecords.length || (import.meta.env.MODE === "web" && records.some((record) => record.kind === "video" || record.kind === "generated-video"))) {
              const videoFilePaths = videoFilePathsForRecords(
                deleteSourceFiles ? generatedVideoRecords : records,
              );
              await invoke<number>("delete_video_files", { paths: videoFilePaths });
            }
            if (generatedImageFileOwners.length) {
              const imageFilePaths = imageFilePathsForRecords(generatedImageFileOwners);
              await invoke<number>("delete_image_files", { paths: imageFilePaths });
            }
          } catch (error) {
            // A timed-out file operation may still be running on the server.
            // Do not recreate nodes pointing at originals that may already be deleted.
            if (!(import.meta.env.MODE === "web" && error instanceof WebRequestTimeoutError)) {
              await invoke<DeletedBatch>("restore_deleted_nodes", { batch });
            }
            throw error;
          }
        } else if (!cancelledPlaceholderTaskCount) {
          rememberDeletedBatch(batch);
        }

        const deletedIds = new Set(ids);
        setNodes((current) => current.filter((node) => !deletedIds.has(node.id)));
        setEdges((current) => current.filter(
          (edge) => !deletedIds.has(edge.source) && !deletedIds.has(edge.target),
        ));
        setNotice(choice === "node-and-file"
          ? `${ids.length} 个节点及其真实媒体文件已永久删除`
          : cancelledPlaceholderTaskCount
            ? `已取消 ${cancelledPlaceholderTaskCount} 个任务并删除对应占位节点`
            : `${ids.length} 个节点已删除，按 Ctrl+Z 撤销`);
      } catch (error) {
        reportError(error);
      } finally {
        nodeDeletionInProgress.current = false;
      }
    },
    [
      flushNodePatches,
      cancelTasksForDeletedPlaceholders,
      rememberDeletedBatch,
      reportError,
      imageFilePathsForRecords,
      isDirectGeneratedImageOutput,
      requestImageDeletionChoice,
      requestVideoDeletionChoice,
      setEdges,
      setNodes,
      videoFilePathsForRecords,
    ],
  );

  const deleteNode = useCallback(
    async (id: string, deleteSourceFile = false) => {
      const node = nodesSnapshot.current.find((candidate) => candidate.id === id);
      if (node) await deleteCanvasNodes([node], deleteSourceFile);
    },
    [deleteCanvasNodes],
  );

  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("内容已复制");
    } catch {
      setNotice("复制失败，请手动选择文本");
    }
  }, []);

  const reportExecutionCheck = useCallback((message: string, valid: boolean) => {
    setNotice(valid ? message : `无法执行：${message}`);
  }, []);

  const revealGeneratedVideo = useCallback(async (previewId: string) => {
    const preview = nodesSnapshot.current.find(
      (node) => node.id === previewId,
    )?.data.record;
    if (!preview) return;
    const currentOutputRoot = comfyOutputRootRef.current;
    if (!currentOutputRoot.trim() && import.meta.env.MODE !== "web") {
      setComfyOutputRootDraft("");
      setSettingsOpen(true);
      setNotice("请先在设置中填写 ComfyUI 输出映射目录");
      return;
    }
    const mappedPath = mappedComfyOutputPath(currentOutputRoot, preview.content);
    const videoUrl = typeof preview.content.videoUrl === "string" ? preview.content.videoUrl : "";
    if (!mappedPath) {
      setNotice("当前预览缺少可定位的文件信息");
      return;
    }
    try {
      await revealItemInDir(mappedPath);
      setNotice(`已在资源管理器中定位：${mappedPath}`);
    } catch (error) {
      if (videoUrl) {
        await openUrl(videoUrl);
        setNotice("映射路径无法定位，已改为打开远程视频链接");
        return;
      }
      reportError(error);
    }
  }, [reportError]);

  const revealGeneratedImage = useCallback(async (previewId: string) => {
    const preview = nodesSnapshot.current.find(
      (node) => node.id === previewId && node.data.record.kind === "generated-image",
    )?.data.record;
    if (!preview) return;
    const currentOutputRoot = comfyOutputRootRef.current;
    if (!currentOutputRoot.trim() && import.meta.env.MODE !== "web") {
      setComfyOutputRootDraft("");
      setSettingsOpen(true);
      setNotice("请先在设置中填写 ComfyUI 输出映射目录");
      return;
    }
    const mappedPath = mappedComfyOutputPath(currentOutputRoot, preview.content);
    const imageUrl = typeof preview.content.imageUrl === "string" ? preview.content.imageUrl : "";
    if (!mappedPath) {
      setNotice("当前图片缺少可定位的文件信息");
      return;
    }
    try {
      await revealItemInDir(mappedPath);
      setNotice(`已在资源管理器中定位：${mappedPath}`);
    } catch (error) {
      if (imageUrl) {
        await openUrl(imageUrl);
        setNotice("映射路径无法定位，已改为打开远程图片链接");
        return;
      }
      reportError(error);
    }
  }, [reportError]);

  const downloadUploadedMedia = useCallback(async (nodeId: string) => {
    const media = nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record;
    if (!media || !["image", "audio", "video"].includes(media.kind)) return;
    const sourcePath = typeof media.content.assetPath === "string" ? media.content.assetPath.trim() : "";
    if (!sourcePath) {
      setNotice("当前素材缺少可下载的文件");
      return;
    }
    const originalName = typeof media.content.originalName === "string"
      ? media.content.originalName.trim()
      : "";
    const defaultPath = originalName || media.title || `素材.${media.kind === "image" ? "png" : media.kind === "audio" ? "mp3" : "mp4"}`;
    const extension = defaultPath.includes(".")
      ? defaultPath.slice(defaultPath.lastIndexOf(".") + 1).toLowerCase()
      : "";
    const label = media.kind === "image" ? "图片" : media.kind === "audio" ? "音频" : "视频";
    setCanvasContextMenu(null);
    if (import.meta.env.MODE === "web") {
      try {
        const { download } = await import("./web/bridge");
        download(sourcePath, defaultPath.split(/[\\/]/).pop() || "素材");
        setNotice(`${label}下载已开始`);
      } catch (error) { reportError(error); }
      return;
    }
    let destinationPath: string | null;
    try {
      destinationPath = await saveDialog({
        title: `下载${label}`,
        defaultPath,
        ...(extension ? { filters: [{ name: label, extensions: [extension] }] } : {}),
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (!destinationPath) return;
    try {
      const savedPath = await invoke<string>("export_media_asset", {
        sourcePath,
        destinationPath,
      });
      setNotice(import.meta.env.MODE === "web" ? "下载已开始" : `已下载到：${savedPath}`);
    } catch (error) {
      reportError(error);
    }
  }, [reportError]);

  const downloadGeneratedVideo = useCallback(async (previewId: string) => {
    const preview = nodesSnapshot.current.find((node) => node.id === previewId)?.data.record;
    if (!preview || preview.kind !== "generated-video") return;
    if (import.meta.env.MODE === "web") {
      setCanvasContextMenu(null);
      try {
        const { downloadGeneratedMedia } = await import("./web/download");
        downloadGeneratedMedia(preview.content, "video");
        setNotice("视频下载已开始");
      } catch (error) { reportError(error); }
      return;
    }
    const currentOutputRoot = comfyOutputRootRef.current;
    if (!currentOutputRoot.trim() && import.meta.env.MODE !== "web") {
      setComfyOutputRootDraft("");
      setSettingsOpen(true);
      setNotice("请先在设置中填写 ComfyUI 输出映射目录");
      return;
    }
    const sourcePath = mappedComfyOutputPath(currentOutputRoot, preview.content);
    if (!sourcePath) {
      setNotice("当前视频缺少可下载的文件信息");
      return;
    }
    const originalName = typeof preview.content.originalName === "string"
      ? preview.content.originalName.trim()
      : "";
    const defaultPath = originalName || preview.title || "生成视频.mp4";
    const extension = defaultPath.includes(".")
      ? defaultPath.slice(defaultPath.lastIndexOf(".") + 1).toLowerCase()
      : "";
    setCanvasContextMenu(null);
    let destinationPath: string | null;
    try {
      destinationPath = await saveDialog({
        title: "下载视频",
        defaultPath,
        ...(extension ? { filters: [{ name: "视频", extensions: [extension] }] } : {}),
      });
    } catch (error) {
      reportError(error);
      return;
    }
    if (!destinationPath) return;
    try {
      const savedPath = await invoke<string>("export_generated_video", {
        sourcePath,
        destinationPath,
      });
      setNotice(import.meta.env.MODE === "web" ? "下载已开始" : `已下载到：${savedPath}`);
    } catch (error) {
      reportError(error);
    }
  }, [reportError]);

  const downloadGeneratedImage = useCallback(async (previewId: string) => {
    const preview = nodesSnapshot.current.find((node) => node.id === previewId)?.data.record;
    if (!preview || preview.kind !== "generated-image") return;
    if (import.meta.env.MODE === "web") {
      setCanvasContextMenu(null);
      try {
        const { downloadGeneratedMedia } = await import("./web/download");
        downloadGeneratedMedia(preview.content, "image");
        setNotice("图片下载已开始");
      } catch (error) { reportError(error); }
      return;
    }
    const currentOutputRoot = comfyOutputRootRef.current;
    if (!currentOutputRoot.trim() && import.meta.env.MODE !== "web") {
      setComfyOutputRootDraft("");
      setSettingsOpen(true);
      setNotice("请先在设置中填写 ComfyUI 输出映射目录");
      return;
    }
    const sourcePath = mappedComfyOutputPath(currentOutputRoot, preview.content);
    if (!sourcePath) { setNotice("当前图片缺少可下载的文件信息"); return; }
    const originalName = typeof preview.content.originalName === "string" ? preview.content.originalName.trim() : "";
    const defaultPath = originalName || preview.title || "生成图片.png";
    const extension = defaultPath.includes(".") ? defaultPath.slice(defaultPath.lastIndexOf(".") + 1).toLowerCase() : "";
    setCanvasContextMenu(null);
    let destinationPath: string | null;
    try { destinationPath = await saveDialog({ title: "下载图片", defaultPath, ...(extension ? { filters: [{ name: "图片", extensions: [extension] }] } : {}) }); }
    catch (error) { reportError(error); return; }
    if (!destinationPath) return;
    try {
      const savedPath = await invoke<string>("export_generated_image", { sourcePath, destinationPath });
      setNotice(import.meta.env.MODE === "web" ? "下载已开始" : `已下载到：${savedPath}`);
    } catch (error) { reportError(error); }
  }, [reportError]);

  useEffect(() => {
    if (!settingsOpen || import.meta.env.MODE !== "web") return;
    if (colab.enabled) void colab.refreshProfile();
    if (!globalAdmin) return;
    let cancelled = false;
    setComfySettingsBusy(true);
    setComfySettingsError("");
    void import("./web/connection").then(({ readComfyConnection }) => readComfyConnection())
      .then((connection) => {
        if (cancelled) return;
        setComfyUiServerUrlDraft(connection.comfyUrl);
        setComfyInputRootDraft(connection.comfyInputDirectory);
        setComfyOutputRootDraft(connection.comfyOutputDirectory);
        colab.syncFromConnection(connection);
      }).catch((error: unknown) => {
        if (!cancelled) setComfySettingsError(String(error));
      }).finally(() => { if (!cancelled) setComfySettingsBusy(false); });
    return () => { cancelled = true; };
  }, [colab.enabled, colab.refreshProfile, colab.syncFromConnection, globalAdmin, settingsOpen]);

  const saveComfySettings = useCallback(async () => {
    if (comfySettingsBusy) return;
    const normalizePath = (path: string) => path
      .trim()
      .replace(/^"|"$/g, "")
      .replace(/[\\/]+$/, "");
    const serverUrl = comfyUiServerUrlDraft
      .trim()
      .replace(/^"|"$/g, "")
      .replace(/\/+$/, "");
    try {
      const parsed = new URL(serverUrl);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
        throw new Error();
      }
    } catch {
      showGlobalNotice("ComfyUI 服务地址无效，请填写 http:// 或 https:// 开头的完整地址");
      return;
    }
    let colabPatch: ReturnType<typeof colab.buildConnectionPatch>;
    try {
      colabPatch = colab.buildConnectionPatch();
    } catch (error) {
      showGlobalNotice(error instanceof Error ? error.message : String(error));
      return;
    }
    let outputRoot = normalizePath(comfyOutputRootDraft);
    let inputRoot = normalizePath(comfyInputRootDraft);
    let connectionUrl = serverUrl;
    if (import.meta.env.MODE === "web") {
      setComfySettingsBusy(true);
      setComfySettingsError("");
      try {
        const { saveComfyConnection } = await import("./web/connection");
        const saved = await saveComfyConnection({
          comfyUrl: serverUrl,
          comfyInputDirectory: comfyInputRootDraft.trim().replace(/^"|"$/g, ""),
          comfyOutputDirectory: comfyOutputRootDraft.trim().replace(/^"|"$/g, ""),
          ...colabPatch,
        });
        outputRoot = saved.comfyOutputDirectory;
        inputRoot = saved.comfyInputDirectory;
        setComfyUiServerUrlDraft(saved.comfyUrl);
        setComfyInputRootDraft(inputRoot);
        setComfyOutputRootDraft(outputRoot);
        colab.syncFromConnection(saved);
        connectionUrl = `${window.location.origin}/api/comfy`;
        setComfyConnectionRevision((current) => current + 1);
      } catch (error) {
        setComfySettingsError(String(error));
        showGlobalNotice(`ComfyUI 设置保存失败：${String(error)}`);
        return;
      } finally {
        setComfySettingsBusy(false);
      }
    }
    const workflowPath = normalizePath(h3WorkflowPathDraft)
      || DEFAULT_H3_REFERENCE_WORKFLOW_PATH;
    comfyOutputRootRef.current = outputRoot;
    comfyInputRootRef.current = inputRoot;
    comfyUiServerUrlRef.current = connectionUrl;
    h3WorkflowPathRef.current = workflowPath;
    setComfyOutputRoot(outputRoot);
    setComfyInputRoot(inputRoot);
    setComfyUiServerUrl(connectionUrl);
    if (import.meta.env.MODE !== "web") setComfyUiServerUrlDraft(serverUrl);
    setH3WorkflowPath(workflowPath);
    if (outputRoot) window.localStorage.setItem("infinite-canvas:comfy-output-root", outputRoot);
    else window.localStorage.removeItem("infinite-canvas:comfy-output-root");
    if (inputRoot) window.localStorage.setItem("infinite-canvas:comfy-input-root", inputRoot);
    else window.localStorage.removeItem("infinite-canvas:comfy-input-root");
    window.localStorage.setItem(COMFYUI_SERVER_URL_STORAGE_KEY, connectionUrl);
    window.localStorage.setItem(H3_REFERENCE_WORKFLOW_STORAGE_KEY, workflowPath);
    showGlobalNotice("ComfyUI 设置已保存");
  }, [colab.buildConnectionPatch, colab.syncFromConnection, comfySettingsBusy, comfyInputRootDraft, comfyOutputRootDraft, comfyUiServerUrlDraft, h3WorkflowPathDraft, showGlobalNotice]);

  const saveH3ModelParameters = useCallback(async () => {
    const {
      primaryVideoSteps,
      primaryAudioSteps,
      secondarySchedulerSteps,
      primaryBrightness,
      primaryContrast,
      primarySaturation,
      secondaryBrightness,
      secondaryContrast,
      secondarySaturation,
    } = h3ModelParametersDraft;
    const module = selectedWorkflowModule?.capability === "video-generation"
      && selectedWorkflowModule.variant !== "text-to-video"
      && !selectedWorkflowModule.deletedAt
      ? selectedWorkflowModule
      : workflowModules.find((candidate) => (
        !candidate.deletedAt
        && candidate.id === workflowModuleDefaults["video-generation:reference-to-video"]
      ));
    if (!module) {
      showGlobalNotice("没有可保存模型参数的视频生成方案");
      return;
    }
    const savedPrimaryAudioSteps = workflowUsesSharedPrimarySteps(module)
      ? primaryVideoSteps
      : primaryAudioSteps;
    if (!Number.isInteger(primaryVideoSteps) || primaryVideoSteps < 1 || primaryVideoSteps > 1000) {
      showGlobalNotice("1采 Video Steps 必须是 1 到 1000 的整数");
      return;
    }
    if (!Number.isInteger(savedPrimaryAudioSteps) || savedPrimaryAudioSteps < primaryVideoSteps || savedPrimaryAudioSteps > 1000) {
      showGlobalNotice("1采 Audio Steps 必须是 1 到 1000 的整数，且不能小于 Video Steps");
      return;
    }
    if (!Number.isInteger(secondarySchedulerSteps) || secondarySchedulerSteps < 1 || secondarySchedulerSteps > 10000) {
      showGlobalNotice("2采基本调度器 Steps 必须是 1 到 10000 的整数");
      return;
    }
    const invalidColorAdjustment = ([
      ["1采亮度", primaryBrightness],
      ["1采对比度", primaryContrast],
      ["1采饱和度", primarySaturation],
      ["2采亮度", secondaryBrightness],
      ["2采对比度", secondaryContrast],
      ["2采饱和度", secondarySaturation],
    ] as const).find(([, value]) => (
      typeof value !== "number"
      || !Number.isFinite(value)
      || value < 0
      || value > 3
    ));
    if (invalidColorAdjustment) {
      showGlobalNotice(`${invalidColorAdjustment[0]}必须是 0.00 到 3.00 之间的数值`);
      return;
    }
    const savedModelParameters = {
      ...h3ModelParametersDraft,
      primaryAudioSteps: savedPrimaryAudioSteps,
    };
    setWorkflowModulesBusy(true);
    try {
      await invoke<WorkflowModuleRecord>("save_workflow_module", {
        input: {
          id: module.id,
          name: module.name,
          capability: module.capability,
          variant: module.variant,
          revision: module.revision,
          adapterKind: module.adapterKind,
          sourceWorkflowPath: module.workflowPath,
          bindings: module.bindings,
          adapter: module.adapter,
          uiSchema: module.uiSchema,
          // Settings this page does not edit (the scheme's sampler) stay as they are.
          defaults: {
            ...module.defaults,
            ...savedModelParameters,
            diffusionModelName: h3DiffusionModelName,
            loraName: h3LoraPreference.loraName,
            loraStrength: h3LoraPreference.loraStrength,
          },
        },
      });
      await refreshWorkflowModules(true);
    } catch (error) {
      reportError(error);
      return;
    } finally {
      setWorkflowModulesBusy(false);
    }
    setH3ModelParametersDraft(savedModelParameters);
    setH3ModelParameters(savedModelParameters);
    window.localStorage.setItem(
      H3_MODEL_PARAMETERS_STORAGE_KEY,
      JSON.stringify(savedModelParameters),
    );
    showGlobalNotice("模型参数已保存");
  }, [h3DiffusionModelName, h3LoraPreference, h3ModelParametersDraft, refreshWorkflowModules, reportError, selectedWorkflowModule, showGlobalNotice, workflowModuleDefaults, workflowModules]);

  const saveKrea2ModelParameters = useCallback(async () => {
    const module = selectedImageWorkflowModule
      ?? workflowModules.find((candidate) => (
        !candidate.deletedAt
        && candidate.id === workflowModuleDefaults["image-generation"]
      ))
      ?? workflowModules.find((candidate) => (
        !candidate.deletedAt && candidate.capability === "image-generation"
      ));
    if (!module) {
      showGlobalNotice("没有可保存模型参数的图片生成方案");
      return;
    }
    if (!isImageModelNameForModule(krea2DiffusionModelName, module)) {
      showGlobalNotice(`请先选择 ${imageModelDirectoryLabel(module)} 基础模型`);
      return;
    }
    if (
      krea2DiffusionModelCatalogLoaded
      && !krea2DiffusionModelOptions.some((model) => (
        sameH3DiffusionModelName(model, krea2DiffusionModelName)
      ))
    ) {
      showGlobalNotice(`所选 ${imageModelDirectoryLabel(module)} 基础模型已不在 ComfyUI 模型目录中，请重新选择`);
      return;
    }
    setWorkflowModulesBusy(true);
    try {
      // Only the module setting changes; the package files stay (a v2 package included).
      await invoke<WorkflowModuleRecord>("update_workflow_module_defaults", {
        workflowModuleId: module.id,
        defaults: {
          ...module.defaults,
          diffusionModelName: krea2DiffusionModelName,
        },
      });
      await refreshWorkflowModules(true);
      showGlobalNotice("图片模型参数已保存");
    } catch (error) {
      reportError(error);
    } finally {
      setWorkflowModulesBusy(false);
    }
  }, [imageModelDirectoryLabel, isImageModelNameForModule, krea2DiffusionModelCatalogLoaded, krea2DiffusionModelName, krea2DiffusionModelOptions, refreshWorkflowModules, reportError, selectedImageWorkflowModule, showGlobalNotice, workflowModuleDefaults, workflowModules]);

  const saveVideoGenerationDefaults = useCallback(() => {
    if (!Number.isInteger(videoGenerationDefaultsDraft.generationDuration)
      || videoGenerationDefaultsDraft.generationDuration < 2
      || videoGenerationDefaultsDraft.generationDuration > 15) {
      showGlobalNotice("默认生成时长必须是 2 到 15 秒的整数");
      return;
    }
    if (!Number.isInteger(videoGenerationDefaultsDraft.generationPrimaryVideoSteps)
      || videoGenerationDefaultsDraft.generationPrimaryVideoSteps < 1
      || videoGenerationDefaultsDraft.generationPrimaryVideoSteps > 1000
      || !Number.isInteger(videoGenerationDefaultsDraft.generationSecondarySchedulerSteps)
      || videoGenerationDefaultsDraft.generationSecondarySchedulerSteps < 1
      || videoGenerationDefaultsDraft.generationSecondarySchedulerSteps > 10000) {
      showGlobalNotice("默认 Steps 数值无效");
      return;
    }
    if (videoGenerationDefaultsDraft.seedMode === "fixed" && !videoGenerationDefaultsDraft.generationSeed) {
      showGlobalNotice("固定种子不能为空");
      return;
    }
    const defaultsToSave = { ...videoGenerationDefaultsDraft };
    setVideoGenerationDefaults(defaultsToSave);
    window.localStorage.setItem(
      VIDEO_GENERATION_DEFAULTS_STORAGE_KEY,
      JSON.stringify(defaultsToSave),
    );
    if (defaultsToSave.workflowModuleId) {
      const nextByWorkflow = {
        ...videoGenerationDefaultsByWorkflow,
        [defaultsToSave.workflowModuleId]: defaultsToSave,
      };
      setVideoGenerationDefaultsByWorkflow(nextByWorkflow);
      window.localStorage.setItem(
        VIDEO_GENERATION_DEFAULTS_BY_WORKFLOW_STORAGE_KEY,
        JSON.stringify(nextByWorkflow),
      );
    }
    showGlobalNotice("视频生成默认值已保存，新建节点会使用这些参数");
  }, [showGlobalNotice, videoGenerationDefaultsByWorkflow, videoGenerationDefaultsDraft]);

  const clearAppLockPasswordFields = useCallback(() => {
    setAppLockCurrentPassword("");
    setAppLockNewPassword("");
    setAppLockConfirmPassword("");
    setAppLockPasswordVisible(false);
  }, []);

  const saveAppLockPassword = useCallback(async () => {
    if (appLockNewPassword.length < 4) {
      setAppLockMessageKind("error");
      setAppLockMessage("新密码至少需要 4 个字符");
      showGlobalNotice("新密码至少需要 4 个字符");
      return;
    }
    if (appLockNewPassword !== appLockConfirmPassword) {
      setAppLockMessageKind("error");
      setAppLockMessage("两次输入的新密码不一致");
      showGlobalNotice("两次输入的新密码不一致");
      return;
    }
    setAppLockBusy(true);
    setAppLockMessage("");
    try {
      await invoke("set_app_lock_password", {
        input: {
          currentPassword: appLockEnabled ? appLockCurrentPassword : null,
          newPassword: appLockNewPassword,
        },
      });
      setAppLockEnabled(true);
      clearAppLockPasswordFields();
      setAppLockMessageKind("success");
      const message = appLockEnabled ? "应用锁密码已修改" : "应用锁已启用，下次启动时需要输入密码";
      setAppLockMessage(message);
      showGlobalNotice(message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAppLockMessageKind("error");
      setAppLockMessage(message);
      showGlobalNotice(`操作失败：${message}`);
    } finally {
      setAppLockBusy(false);
    }
  }, [appLockConfirmPassword, appLockCurrentPassword, appLockEnabled, appLockNewPassword, clearAppLockPasswordFields, showGlobalNotice]);

  const turnOffAppLock = useCallback(async () => {
    setAppLockBusy(true);
    setAppLockMessage("");
    try {
      await invoke("disable_app_lock", { password: appLockCurrentPassword });
      setAppLockEnabled(false);
      clearAppLockPasswordFields();
      setAppLockMessageKind("success");
      setAppLockMessage("应用锁已关闭");
      showGlobalNotice("应用锁已关闭");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAppLockMessageKind("error");
      setAppLockMessage(message);
      showGlobalNotice(`操作失败：${message}`);
    } finally {
      setAppLockBusy(false);
    }
  }, [appLockCurrentPassword, clearAppLockPasswordFields, showGlobalNotice]);

  const changeProjectPrivacy = useCallback(async (projectId: string, isPrivate: boolean) => {
    if (privateProjectBusyId) return;
    setPrivateProjectBusyId(projectId);
    try {
      const updated = await invoke<CanvasRecord>("set_project_private", {
        input: { id: projectId, isPrivate },
      });
      setProjects((current) => current.map((project) =>
        project.canvas.id === updated.id
          ? { ...project, canvas: updated }
          : project,
      ));
      setNotice(isPrivate ? `项目“${updated.name}”已设为私密` : `项目“${updated.name}”已取消私密`);
    } catch (error) {
      reportError(error);
    } finally {
      setPrivateProjectBusyId(null);
    }
  }, [privateProjectBusyId, reportError]);

  const generationSnapshotForGenerator = useCallback((
    generatorId: string,
    promptNodeId?: string,
    promptOverride?: {
      prompt: string;
      information: string;
      referenceSelection: StoryboardReferenceSelection | null;
      durationSeconds?: number;
    },
  ): GenerationSnapshot | null => {
    const generator = nodesSnapshot.current.find(
      (node) => node.id === generatorId,
    )?.data.record;
    if (!generator || generator.kind !== "video-generation") return null;
    const recordsById = new Map(
      nodesSnapshot.current.map((node) => [node.id, node.data.record]),
    );
    const inputRecords = edgesSnapshot.current
      .filter((edge) => edge.target === generatorId)
      .map((edge) => recordsById.get(edge.source))
      .filter((record): record is NodeRecord => Boolean(record));
    const textInputs = inputRecords.filter((record) => record.kind === "text");
    const mediaInputs = inputRecords.filter((record) => videoInputMediaKind(record) !== null);
    const savedOrder = Array.isArray(generator.content.mediaInputOrder)
      ? generator.content.mediaInputOrder.filter(
        (inputId): inputId is string => typeof inputId === "string",
      )
      : [];
    const mediaById = new Map(mediaInputs.map((record) => [record.id, record]));
    const orderedMedia = savedOrder
      .map((inputId) => mediaById.get(inputId))
      .filter((record): record is NodeRecord => Boolean(record));
    const orderedIds = new Set(orderedMedia.map((record) => record.id));
    orderedMedia.push(...mediaInputs.filter((record) => !orderedIds.has(record.id)));
    const generatorChannel: VideoExecutionChannel = import.meta.env.MODE === "web"
      ? videoExecutionChannelFromContent(generator.content)
      : "local";
    const isColabGenerator = generatorChannel === "colab";
    const isExternalGenerator = isExternalVideoChannel(generatorChannel);
    const externalModelSpec = isExternalGenerator
      ? resolveExternalModelSpec(
        generatorChannel,
        generator.content.externalModelId,
        externalProviders.providersById[generatorChannel],
      )
      : undefined;
    const mode = isColabGenerator || isExternalGenerator
      ? "reference-to-video"
      : videoGenerationModeFromContent(generator.content);
    const capability = workflowCapabilityForVideoMode(mode);
    const slot = workflowSlotForVideoMode(mode);
    const configuredModuleId = typeof generator.content.workflowModuleId === "string"
      ? generator.content.workflowModuleId
      : workflowModuleDefaults[slot] ?? "";
    const workflowModule = isColabGenerator || isExternalGenerator
      ? undefined
      : workflowModules.find((module) => (
        !module.deletedAt
        && module.capability === capability
        && module.variant === mode
        && module.id === configuredModuleId
      ));
    const moduleParameters = workflowModule?.defaults ?? {
      ...h3ModelParameters,
      diffusionModelName: isColabGenerator
        ? (colab.profileStatus?.diffusionModelName || h3DiffusionModelNameFromContent(generator.content))
        : h3DiffusionModelNameFromContent(generator.content),
      loraName: h3LoraNameFromContent(generator.content),
      loraStrength: h3LoraStrengthFromContent(generator.content),
    };
    const generatorReferenceLimits = externalModelSpec
      ? { images: externalModelSpec.maxImages, audios: externalModelSpec.maxAudios }
      : isColabGenerator
      ? { images: 9, audios: 3 }
      : referenceLimits(workflowModule);
    const orderedTextInputs = orderedNodeRecordsFromContent(
      generator.content,
      "textInputOrder",
      textInputs,
    );
    const activeTextInput = promptNodeId
      ? orderedTextInputs.find((input) => input.id === promptNodeId) ?? null
      : activeTextInputFromContent(generator.content, orderedTextInputs);
    const activePromptContent = activeTextInput
      ? (isContentIterationContent(activeTextInput.content)
        ? manualSavedPromptContent(activeTextInput.content) ?? activeTextInput.content
        : activeTextInput.content)
      : null;
    const activePromptVersion = activePromptContent
      ? activePromptVersionFromContent(activePromptContent)
      : null;
    const prompt = promptOverride?.prompt
      ?? (activePromptContent ? textFromContent(activePromptContent) : "");
    const promptInformation = promptOverride?.information
      ?? activePromptVersion?.information
      ?? (activePromptContent ? informationFromContent(activePromptContent) : "");
    const promptReferenceSelection = promptOverride?.referenceSelection
      ?? activePromptVersion?.referenceSelection
      ?? (activePromptContent ? referenceSelectionFromContent(activePromptContent) : null);
    const referenceCompilerMode = generator.content.storyboardReferenceCompiler === true;
    const promptDurationSeconds = promptOverride?.durationSeconds
      ?? promptDurationSecondsFromVersion(activePromptVersion);
    const referenceSelection = referenceCompilerMode
      ? resolveStoryboardReferenceSelection(
        prompt,
        promptReferenceSelection,
        orderedMedia,
        generatorReferenceLimits,
      )
      : null;
    // A compiler error must produce an empty submission list. Never fall back to
    // uploading every connected candidate, because that reintroduces pollution.
    const submittedMedia = referenceCompilerMode
      ? referenceSelection?.selectedMedia ?? []
      : orderedMedia;
    const imagePathForRecord = (record: NodeRecord) => {
      const assetPath = typeof record.content.assetPath === "string"
        ? record.content.assetPath.trim()
        : "";
      return assetPath || (record.kind === "generated-image"
        ? mappedComfyOutputPath(comfyOutputRootRef.current, record.content) ?? ""
        : "");
    };
    const assetPaths = (kind: string) => submittedMedia
      .filter((record) => videoInputMediaKind(record) === kind)
      .map((record) => typeof record.content.assetPath === "string" ? record.content.assetPath : "")
      .filter(Boolean);
    const imageAssets = submittedMedia
      .filter((record) => videoInputMediaKind(record) === "image")
      .map((record, index) => ({
        path: imagePathForRecord(record),
        role: frameRoleFromContent(generator.content, record.id, index),
      }))
      .filter((asset) => Boolean(asset.path));
    const primaryVideoSteps = primaryVideoStepsFromContent(
      generator.content,
      moduleParameters.primaryVideoSteps,
    );
    const extraParameters = videoNodeExtraParameters(
      generator.content,
      moduleParameters,
      primaryVideoSteps,
      isColabGenerator || workflowUsesSharedPrimarySteps(workflowModule),
    );
    return {
      prompt,
      promptInformation,
      promptNodeId: activeTextInput?.id ?? "",
      promptNodeTitle: activePromptVersion?.title || activeTextInput?.title || "",
      promptNodeIdSource: activeTextInput ? "captured" : "",
      promptVersionId: activePromptVersion?.id ?? "",
      promptVersionLabel: activePromptVersion?.label ?? "",
      durationSeconds: referenceCompilerMode
        ? promptDurationSeconds ?? 0
        : videoDurationFromContent(generator.content),
      aspectRatio: videoAspectRatioFromContent(generator.content),
      primaryResolutionMegapixels: primaryVideoResolutionFromContent(generator.content),
      secondaryResolutionMegapixels: secondaryVideoResolutionFromContent(generator.content),
      primaryVideoSteps,
      primaryAudioSteps: extraParameters.primaryAudioSteps,
      secondarySchedulerSteps: secondarySchedulerStepsFromContent(
        generator.content,
        moduleParameters.secondarySchedulerSteps,
      ),
      primaryUpscaleFactor: isColabGenerator
        ? 1.0
        : primaryUpscaleFactorFromContent(
          generator.content,
          moduleParameters.primaryUpscaleFactor,
        ),
      primaryBrightness: extraParameters.primaryBrightness,
      primaryContrast: extraParameters.primaryContrast,
      primarySaturation: extraParameters.primarySaturation,
      ...videoNodeSecondaryColors(generator.content, moduleParameters),
      diffusionModelName: isColabGenerator
        ? (colab.profileStatus?.diffusionModelName || nodeH3DiffusionModelName(generator.content, moduleParameters.diffusionModelName))
        : nodeH3DiffusionModelName(generator.content, moduleParameters.diffusionModelName),
      loraName: h3LoraNameFromContent(generator.content),
      loraStrength: h3LoraStrengthFromContent(generator.content),
      loraStrengthRecorded: true,
      loraBypassed: h3LoraBypassedFromContent(generator.content),
      secondaryLoraName: isColabGenerator ? "" : h3SecondaryLoraNameFromContent(generator.content),
      secondaryLoraStrength: h3SecondaryLoraStrengthFromContent(generator.content),
      secondaryLoraStrengthRecorded: true,
      secondaryLoraBypassed: isColabGenerator ? true : h3SecondaryLoraBypassedFromContent(generator.content),
      styleLoras: h3StyleLorasFromContent(generator.content),
      styleLoraName: h3StyleLoraNameFromContent(generator.content),
      styleLoraStrength: h3StyleLoraStrengthFromContent(generator.content),
      styleLoraStrengthRecorded: true,
      styleLoraBypassed: h3StyleLoraBypassedFromContent(generator.content),
      styleLoraApplyToSecondary: isColabGenerator ? false : h3StyleLoraApplyToSecondaryFromContent(generator.content),
      refImageSize: refImageSizeFromContent(generator.content),
      refImageSizeRecorded: true,
      strictPromptTags: strictPromptTagsFromContent(generator.content),
      imagePaths: imageAssets.map((asset) => asset.path),
      imageRoles: mode === "first-last-frame"
        ? imageAssets.map((asset) => asset.role)
        : [],
      audioPaths: assetPaths("audio"),
      videoPaths: assetPaths("video"),
      ...(referenceCompilerMode ? {
        referenceCompilerMode: true,
        referenceSelection: referenceSelection?.selection ?? null,
        referenceSelectionError: referenceSelection?.error ?? "",
        referenceMappings: referenceSelection?.mappings ?? [],
        referenceCandidateCount: orderedMedia.length,
      } : {}),
      workflowModuleId: isColabGenerator ? COLAB_WORKFLOW_MODULE_ID : (workflowModule?.id ?? ""),
      workflowModuleRevision: isColabGenerator ? (colab.profileStatus?.effectiveProfile ?? "") : (workflowModule?.revision ?? ""),
      channel: generatorChannel,
      ...(isColabGenerator ? {
        colabSampler: colabSamplerFromContent(generator.content),
        colabScheduler: colabSchedulerFromContent(generator.content),
      } : !isExternalGenerator ? {
        samplerName: h3SamplerFromContent(
          generator.content,
          workflowModule?.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER,
        ),
        scheduler: h3SchedulerFromContent(generator.content),
      } : {}),
      ...(isExternalGenerator && externalModelSpec ? {
        externalProvider: generatorChannel,
        externalProviderLabel: EXTERNAL_PROVIDER_LABELS[generatorChannel],
        externalModelId: externalModelSpec.id,
        externalModelLabel: externalModelSpec.label,
        externalResolution: typeof generator.content.externalResolution === "string"
          ? generator.content.externalResolution
          : externalModelSpec.defaultResolution,
        externalMode: typeof generator.content.externalMode === "string"
          ? generator.content.externalMode
          : (externalModelSpec.modes[0] ?? "auto"),
        externalEnableSound: generator.content.externalEnableSound !== false,
      } : {}),
    };
  }, [colab.profileStatus, externalProviders.providersById, h3ModelParameters, workflowModuleDefaults, workflowModules]);

  const generatedPreviewHeightForAspectRatio = useCallback((aspectRatio: VideoAspectRatio) => {
    const previewWidth = generatedVideoPreviewWidthForRatio(videoAspectRatioValue(aspectRatio));
    return Math.min(
      2400,
      Math.max(
        180,
        previewWidth / videoAspectRatioValue(aspectRatio)
        + GENERATED_VIDEO_FOOTER_HEIGHT,
      ),
    );
  }, []);

  const createGenerationPlaceholder = useCallback(async ({
    source,
    clientId,
    snapshot,
    seed,
    secondary,
    sourceGeneratorId,
    edgeSourceId = source.id,
    placeBelowSource = false,
    positionOverride,
    processing,
  }: {
    processing?: VideoUpscaleSnapshot;
    source: NodeRecord;
    clientId: string;
    snapshot: GenerationSnapshot;
    seed?: string;
    secondary: boolean;
    sourceGeneratorId: string;
    edgeSourceId?: string;
    placeBelowSource?: boolean;
    positionOverride?: { x: number; y: number };
  }) => {
    const ratio = processing?.aspectRatio ?? videoAspectRatioValue(snapshot.aspectRatio);
    const previewWidth = generatedVideoPreviewWidthForRatio(ratio);
    const previewHeight = processing ? Math.round(Math.max(180, previewWidth / ratio + GENERATED_VIDEO_FOOTER_HEIGHT)) : generatedPreviewHeightForAspectRatio(snapshot.aspectRatio);
    const placementRecords = [
      ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
      ...incomingPlacementReservations.current,
    ];
    const position = positionOverride ?? (placeBelowSource
      ? generatedPreviewPositionBelow(source, placementRecords, previewWidth, previewHeight)
      : generatedPreviewPosition(source, placementRecords, previewWidth, previewHeight));
    const isExternalSnapshot = isExternalVideoChannel(snapshot.channel);
    const reservationId = `generation-placeholder:${clientId}`;
    const placeholderContent: JsonObject = {
      generationPlaceholder: true,
      ...(!isExternalSnapshot ? { placeholderClientId: clientId } : {}),
      status: "running",
      executionProgress: null,
      validationMessage: processing ? "正在准备视频超分…" : secondary
        ? `正在准备二次采样（${snapshot.secondaryResolutionMegapixels.toFixed(1)} MP）…`
        : isExternalSnapshot
          ? `正在上传素材并提交到 ${snapshot.externalProviderLabel ?? snapshot.channel}…`
        : snapshot.channel === "colab"
          ? "正在上传素材并提交到 Colab ComfyUI…"
          : "正在上传素材并提交到远程 ComfyUI…",
      sourceGeneratorId,
      ...(secondary ? { sourcePreviewId: source.id } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(snapshot.channel === "colab" ? { comfyChannel: "colab" } : {}),
      ...(isExternalSnapshot && snapshot.externalProvider ? {
        externalProvider: snapshot.externalProvider,
        ...(snapshot.externalProviderLabel ? { externalProviderLabel: snapshot.externalProviderLabel } : {}),
        ...(snapshot.externalModelId ? { externalModelId: snapshot.externalModelId } : {}),
        ...(snapshot.externalModelLabel ? { externalModelLabel: snapshot.externalModelLabel } : {}),
      } : {}),
      generationSnapshot: snapshot,
      ...(processing ? { videoUpscale: processing } : {}),
    };
    const reservation: NodeRecord = {
      ...source,
      id: reservationId,
      kind: "generated-video",
      title: processing ? "超分预览（生成中）" : secondary ? "2采预览（生成中）" : "视频预览（生成中）",
      content: placeholderContent,
      source: isExternalSnapshot ? "external-provider-placeholder" : "comfyui-placeholder",
      requestId: reservationId,
      x: position.x,
      y: position.y,
      width: previewWidth,
      height: previewHeight,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    incomingPlacementReservations.current.push(reservation);
    let createdNodeId = "";
    try {
      const result = await withSubmissionWaitNotice(() => invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: source.canvasId,
          kind: "generated-video",
          title: reservation.title,
          content: placeholderContent,
          source: reservation.source,
          requestId: reservation.requestId,
          x: position.x,
          y: position.y,
          width: previewWidth,
          height: previewHeight,
        },
      }), "生成提交仍在等待：创建视频预览节点。请求尚未结束，请勿重复点击。", showGlobalNotice);
      createdNodeId = result.node.id;
      completedGenerationPlaceholders.current.delete(result.node.id);
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .map((candidate) => candidate.id === reservationId ? result.node : candidate);
      const edgeRecord = await withSubmissionWaitNotice(() => invoke<EdgeRecord>("create_edge", {
        input: {
          canvasId: source.canvasId,
          sourceNodeId: edgeSourceId,
          targetNodeId: result.node.id,
          kind: secondary ? "secondary-output" : "output",
          metadata: {
            placeholder: true,
            clientId,
            ...(processing ? { videoUpscale: processing } : secondary ? {
              secondaryResolutionMegapixels: snapshot.secondaryResolutionMegapixels,
            } : {}),
          },
        },
      }), "生成提交仍在等待：创建视频预览连线。请求尚未结束，请勿重复点击。", showGlobalNotice);
      const flowNode = makeFlowNodeRef.current?.(result.node);
      if (flowNode) setNodes((current) => appendUniqueById(current, [flowNode]));
      setEdges((current) => appendUniqueById(current, [toFlowEdge(edgeRecord)]));
      return result.node;
    } catch (error) {
      if (createdNodeId) {
        try {
          await invoke<DeletedBatch>("delete_nodes_undoable", {
            input: { ids: [createdNodeId] },
          });
        } catch {
          // Preserve the original placeholder creation error.
        }
      }
      throw error;
    } finally {
      window.setTimeout(() => {
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .filter((candidate) => candidate.id !== reservationId && candidate.id !== createdNodeId);
      }, 0);
    }
  }, [generatedPreviewHeightForAspectRatio, setEdges, setNodes, showGlobalNotice]);

  const createImageGenerationPlaceholder = useCallback(async ({
    source,
    clientId,
    width,
    height,
    upscaleEnabled,
    snapshot,
    title = "图片预览（生成中）",
    sourceGeneratorId = source.id,
    sourcePreviewId,
    edgeSourceId = source.id,
    placeBelowSource = false,
  }: {
    source: NodeRecord;
    clientId: string;
    width: number;
    height: number;
    upscaleEnabled: boolean;
    snapshot: GenerationSnapshot;
    title?: string;
    sourceGeneratorId?: string;
    sourcePreviewId?: string;
    edgeSourceId?: string;
    placeBelowSource?: boolean;
  }) => {
    const previewWidth = 420;
    const previewHeight = Math.min(
      1200,
      Math.max(180, Math.round(previewWidth * height / width) + GENERATED_IMAGE_CHROME_HEIGHT),
    );
    const placementRecords = [
      ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
      ...incomingPlacementReservations.current,
    ];
    const position = placeBelowSource
      ? generatedPreviewPositionBelow(source, placementRecords, previewWidth, previewHeight)
      : generatedPreviewPosition(
        source,
        placementRecords,
        previewWidth,
        previewHeight,
        "generated-image",
        "right",
      );
    const reservationId = `image-generation-placeholder:${clientId}`;
    const placeholderContent: JsonObject = {
      generationPlaceholder: true,
      placeholderClientId: clientId,
      status: "running",
      executionProgress: null,
      validationMessage: "正在连接 ComfyUI…",
      sourceGeneratorId,
      ...(sourcePreviewId ? { sourcePreviewId, imageUpscale: true } : {}),
      imageGeneration: true,
      expectedAspectRatio: width / height,
      upscaleEnabled,
      generationSnapshot: snapshot,
    };
    const reservation: NodeRecord = {
      ...source,
      id: reservationId,
      kind: "generated-image",
      title,
      content: placeholderContent,
      source: "comfyui-placeholder",
      requestId: reservationId,
      x: position.x,
      y: position.y,
      width: previewWidth,
      height: previewHeight,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    incomingPlacementReservations.current.push(reservation);
    let createdNodeId = "";
    try {
      const result = await invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: source.canvasId,
          kind: "generated-image",
          title: reservation.title,
          content: placeholderContent,
          source: reservation.source,
          requestId: reservation.requestId,
          x: position.x,
          y: position.y,
          width: previewWidth,
          height: previewHeight,
        },
      });
      createdNodeId = result.node.id;
      completedGenerationPlaceholders.current.delete(result.node.id);
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .map((candidate) => candidate.id === reservationId ? result.node : candidate);
      const edgeRecord = await invoke<EdgeRecord>("create_edge", {
        input: {
          canvasId: source.canvasId,
          sourceNodeId: edgeSourceId,
          targetNodeId: result.node.id,
          kind: "output",
          metadata: { placeholder: true, clientId, imageGeneration: true },
        },
      });
      const flowNode = makeFlowNodeRef.current?.(result.node);
      if (flowNode) setNodes((current) => appendUniqueById(current, [flowNode]));
      setEdges((current) => appendUniqueById(current, [toFlowEdge(edgeRecord)]));
      return result.node;
    } catch (error) {
      if (createdNodeId) {
        try {
          await invoke<DeletedBatch>("delete_nodes_undoable", {
            input: { ids: [createdNodeId] },
          });
        } catch {
          // Preserve the original placeholder creation error.
        }
      }
      throw error;
    } finally {
      window.setTimeout(() => {
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .filter((candidate) => candidate.id !== reservationId && candidate.id !== createdNodeId);
      }, 0);
    }
  }, [setEdges, setNodes]);

  const imageRecoveryGenerationSnapshot = useCallback((
    imageRecovery: ImageRecoverySnapshot,
  ): GenerationSnapshot => ({
    prompt: imageRecovery.prompt,
    promptInformation: "",
    promptNodeId: imageRecovery.promptSourceNodeId,
    promptNodeTitle: "",
    promptNodeIdSource: "",
    promptVersionId: "",
    promptVersionLabel: "",
    durationSeconds: 15,
    aspectRatio: "16:9",
    primaryResolutionMegapixels: 0.4,
    secondaryResolutionMegapixels: 0.5,
    primaryVideoSteps: 8,
    primaryAudioSteps: 8,
    secondarySchedulerSteps: 8,
    primaryUpscaleFactor: 1,
    primaryBrightness: 1,
    primaryContrast: 1,
    primarySaturation: 1,
    secondaryBrightness: 1,
    secondaryContrast: 1,
    secondarySaturation: 1,
    diffusionModelName: "",
    loraName: "",
    loraStrength: 1,
    loraBypassed: true,
    secondaryLoraName: "",
    secondaryLoraStrength: 1,
    secondaryLoraBypassed: true,
    styleLoras: [],
    styleLoraName: "",
    styleLoraStrength: 1,
    styleLoraBypassed: true,
    styleLoraApplyToSecondary: false,
    refImageSize: "match",
    imagePaths: [],
    imageRoles: [],
    audioPaths: [],
    videoPaths: [],
    workflowModuleId: imageRecovery.workflowModuleId,
    workflowModuleRevision: imageRecovery.workflowModuleRevision,
    imageRecovery,
  }), []);

  const updateGenerationPlaceholder = useCallback((
    placeholderNodeId: string | undefined,
    patch: JsonObject,
  ) => {
    if (!placeholderNodeId || completedGenerationPlaceholders.current.has(placeholderNodeId)) return;
    const placeholder = nodesSnapshot.current.find(
      (node) => node.id === placeholderNodeId,
    )?.data.record;
    if (!placeholder || placeholder.content.generationPlaceholder !== true) return;
    changeNode(placeholderNodeId, {
      content: {
        ...placeholder.content,
        ...patch,
      },
    });
  }, [changeNode]);

  const clearGenerationLivePreview = useCallback((placeholderNodeId: string | undefined) => {
    if (!placeholderNodeId) return;
    const previousPreview = liveComfyPreviews.current.get(placeholderNodeId);
    liveComfyPreviews.current.delete(placeholderNodeId);
    window.dispatchEvent(new CustomEvent(LIVE_COMFY_PREVIEW_EVENT, {
      detail: { nodeId: placeholderNodeId },
    }));
    if (previousPreview) livePreviewResources.retire(previousPreview.url);
  }, []);

  const showGenerationLivePreview = useCallback((placeholderNodeId: string, image: Blob) => {
    if (completedGenerationPlaceholders.current.has(placeholderNodeId)) return;
    const previousPreview = liveComfyPreviews.current.get(placeholderNodeId);
    const nextUrl = livePreviewResources.create(image);
    if (!nextUrl) return;
    liveComfyPreviews.current.set(placeholderNodeId, { url: nextUrl, mimeType: image.type });
    window.dispatchEvent(new CustomEvent(LIVE_COMFY_PREVIEW_EVENT, {
      detail: { nodeId: placeholderNodeId, url: nextUrl, mimeType: image.type },
    }));
    if (previousPreview) livePreviewResources.retire(previousPreview.url);
  }, []);

  const finalizeGenerationPlaceholder = useCallback(async (
    placeholder: NodeRecord,
    patch: JsonObject,
  ): Promise<NodeRecord | null> => {
    if (completedGenerationPlaceholders.current.has(placeholder.id)) return null;
    completedGenerationPlaceholders.current.add(placeholder.id);
    const visiblePlaceholder = nodesSnapshot.current.find(
      (node) => node.id === placeholder.id,
    )?.data.record;
    const latestPlaceholder = visiblePlaceholder?.content.generationPlaceholder === true
      ? visiblePlaceholder
      : placeholder;
    try {
      await flushNodePatches([placeholder.id]);
      const record = await invoke<NodeRecord>("update_node", {
        input: {
          id: placeholder.id,
          content: {
            ...latestPlaceholder.content,
            ...patch,
          },
        },
      });
      setNodes((current) => current.map((node) => node.id === placeholder.id
        ? { ...node, data: { ...node.data, record } }
        : node));
      return record;
    } catch (error) {
      if (String(error).includes("node not found")) {
        return null;
      }
      completedGenerationPlaceholders.current.delete(placeholder.id);
      throw error;
    }
  }, [flushNodePatches, setNodes]);

  const completeGenerationPlaceholder = useCallback(async (
    placeholderNodeId: string | undefined,
    title: string,
    content: JsonObject,
  ): Promise<NodeRecord | null> => {
    if (!placeholderNodeId) return null;
    completedGenerationPlaceholders.current.add(placeholderNodeId);
    try {
      // An image result takes its real shape here, whatever the zoom (CANVAS-036).
      const placeholderWidth = nodesSnapshot.current.find((node) => node.id === placeholderNodeId)?.data.record.width ?? 420;
      const shaped = await withGeneratedImageLayout(content, placeholderWidth, measureImageUrl);
      await flushNodePatches([placeholderNodeId]);
      const record = await invoke<NodeRecord>("update_node", {
        input: {
          id: placeholderNodeId,
          title,
          content: shaped.content,
          ...(shaped.height === undefined ? {} : { width: shaped.width, height: shaped.height }),
        },
      });
      setNodes((current) => current.map((node) => node.id === placeholderNodeId
        ? {
          ...node,
          width: record.width,
          height: record.height,
          style: { ...node.style, width: record.width, height: record.height },
          data: { ...node.data, record },
        }
        : node));
      return record;
    } catch (error) {
      completedGenerationPlaceholders.current.delete(placeholderNodeId);
      throw error;
    }
  }, [flushNodePatches, setNodes]);

  const removeGenerationPlaceholder = useCallback(async (
    placeholderNodeId: string | undefined,
  ): Promise<boolean> => {
    if (!placeholderNodeId) return false;
    const placeholder = nodesSnapshot.current.find(
      (node) => node.id === placeholderNodeId,
    )?.data.record;
    if (!placeholder || placeholder.content.generationPlaceholder !== true) return false;

    const wasAlreadyCompleted = completedGenerationPlaceholders.current.has(placeholderNodeId);
    completedGenerationPlaceholders.current.add(placeholderNodeId);
    const removeFromCanvas = () => {
      setNodes((current) => current.filter((node) => node.id !== placeholderNodeId));
      setEdges((current) => current.filter(
        (edge) => edge.source !== placeholderNodeId && edge.target !== placeholderNodeId,
      ));
    };
    try {
      await flushNodePatches([placeholderNodeId]);
      await invoke("delete_node", { id: placeholderNodeId });
      removeFromCanvas();
      return true;
    } catch (error) {
      if (String(error).includes("node not found")) {
        removeFromCanvas();
        return true;
      }
      if (!wasAlreadyCompleted) completedGenerationPlaceholders.current.delete(placeholderNodeId);
      throw error;
    }
  }, [flushNodePatches, setEdges, setNodes]);

  const flushVideoGenerationInputs = useCallback(async (targetId: string) => {
    const nodeIds = new Set([targetId]);
    edgesSnapshot.current
      .filter((edge) => edge.target === targetId)
      .forEach((edge) => nodeIds.add(edge.source));
    await flushNodePatches([...nodeIds]);
  }, [flushNodePatches]);

  const executeVideoNode = useCallback(async (
    targetId: string,
    regeneration?: VideoRegenerationRequest,
    options?: VideoExecutionOptions,
  ) => {
    const rejectSubmission = showGlobalNotice;

    try {
      await withSubmissionWaitNotice(
        () => flushVideoGenerationInputs(targetId),
        "生成提交仍在等待：保存提示词和节点参数。请求尚未结束，请勿重复点击。",
        showGlobalNotice,
      );
    } catch (error) {
      reportError(error);
      rejectSubmission("无法生成：提示词或节点参数保存失败");
      return;
    }
    const targetNode = nodesSnapshot.current.find((node) => node.id === targetId);
    if (!targetNode) {
      rejectSubmission("无法执行：找不到视频生成节点");
      return;
    }
    let target = recordAtCurrentFlowPosition(targetNode);
    if (options?.saveSnapshotParameters && options.snapshot) {
      const parameters = options.snapshot;
      target = {
        ...target,
        content: {
          ...target.content,
          ...(parameters.channel === "colab"
            ? colabPresetNodePatch(parameters)
            : videoPresetNodePatch(parameters, false)),
          ...(parameters.channel === "colab" || parameters.channel === "local"
            ? { generationChannel: parameters.channel }
            : {}),
          generationDuration: parameters.durationSeconds,
          generationRefImageSize: parameters.refImageSize,
          generationSeed: options.seed ?? fixedSeedFromContent(target.content),
        },
      };
      changeNode(targetId, { content: target.content });
      try {
        await flushNodePatches([targetId]);
      } catch (error) {
        reportError(error);
        rejectSubmission("无法生成：节点参数保存失败");
        return;
      }
    }
    const requestedSeedMode = regeneration || options?.seed ? "fixed" : seedModeFromContent(target.content);
    const requestedFixedSeed = regeneration?.seed ?? options?.seed ?? fixedSeedFromContent(target.content);
    const activeClients = runningComfyClients.current.get(targetId);
    const reservations = incomingPlacementReservations.current.filter(
      (record) => record.content.sourceGeneratorId === targetId && record.content.generationPlaceholder === true,
    );
    const activeSeedClients = new Set(activeClients);
    for (const record of reservations) {
      if (typeof record.content.placeholderClientId === "string") activeSeedClients.add(record.content.placeholderClientId);
    }
    if (target.content.status === "cancelling") {

      rejectSubmission("当前任务正在取消，请稍后再提交");
      return;
    }
    let snapshot = regeneration?.snapshot
      ?? options?.snapshot
      ?? generationSnapshotForGenerator(targetId);
    if (!snapshot?.prompt.trim()) {
      rejectSubmission("无法执行：找不到已保存的提示词与素材参数");
      return;
    }
    const referenceCompilerMode = target.content.storyboardReferenceCompiler === true
      || snapshot.referenceCompilerMode === true;
    const executionChannel: VideoExecutionChannel = normalizeVideoExecutionChannel(
      snapshot.channel ?? target.content.generationChannel,
      COLAB_CHANNEL_ENABLED && colab.enabled,
      import.meta.env.MODE === "web",
    );
    if (referenceCompilerMode && !isExternalVideoChannel(executionChannel)) {
      if (!Number.isInteger(snapshot.durationSeconds) || snapshot.durationSeconds < 2 || snapshot.durationSeconds > 15) {
        const message = "当前分镜提示词尚未设置时长，请在生成提示词节点中填写 2–15 秒";
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: message },
        });
        rejectSubmission(`无法执行：${message}`);
        return;
      }
      const imageMappingCount = snapshot.referenceMappings?.filter(
        (mapping) => mapping.kind === "image",
      ).length ?? 0;
      const audioMappingCount = snapshot.referenceMappings?.filter(
        (mapping) => mapping.kind === "audio",
      ).length ?? 0;
      const videoMappingCount = snapshot.referenceMappings?.filter(
        (mapping) => mapping.kind === "video",
      ).length ?? 0;
      const executionChannelCheck: VideoExecutionChannel = import.meta.env.MODE === "web" && snapshot.channel === "colab"
        ? "colab"
        : "local";
      const snapshotModuleId = snapshot.workflowModuleId;
      const shotLimits = executionChannelCheck === "colab"
        ? { images: 9, audios: 3 }
        : referenceLimits(workflowModules.find((module) => (
          !module.deletedAt && module.id === snapshotModuleId
        )));
      const referenceError = snapshot.referenceSelectionError
        || (!snapshot.referenceSelection ? "当前提示词缺少内部素材选择数据" : "")
        || (snapshot.imagePaths.length !== imageMappingCount
          ? "内部选择的图片与实际提交路径数量不一致"
          : "")
        || (snapshot.audioPaths.length !== audioMappingCount
          ? "内部选择的音频与实际提交路径数量不一致"
          : "")
        || (snapshot.videoPaths.length !== videoMappingCount
          ? "内部选择的视频与实际提交路径数量不一致"
          : "")
        || (referenceSubmitError(
          { images: snapshot.imagePaths.length, audios: snapshot.audioPaths.length },
          shotLimits,
          "storyboard",
        ) ?? "")
        || (snapshot.videoPaths.length ? "当前 H3 工作流适配器尚未配置视频参考输入" : "")
        || (!snapshot.imagePaths.length && !snapshot.audioPaths.length
          ? "当前分镜没有可提交的图片或音频参考"
          : "");
      if (referenceError) {
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: referenceError },
        });
        rejectSubmission(`无法执行：${referenceError}`);
        return;
      }
    }
    if (isExternalVideoChannel(executionChannel)) {
      const extSpec = resolveExternalModelSpec(
        executionChannel,
        snapshot.externalModelId ?? target.content.externalModelId,
        externalProviders.providersById[executionChannel],
      );
      const promptChars = snapshot.prompt.trim().length;
      if (extSpec.maxPromptLength && promptChars > extSpec.maxPromptLength) {
        const message = `提示词长度（${promptChars} 字）超过 ${extSpec.label} 上限（${extSpec.maxPromptLength} 字），请精简提示词或切换至 Seedance 2.5（支持 15000 字）`;
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: message },
        });
        rejectSubmission(message);
        return;
      }
      if (snapshot.imagePaths.length > extSpec.maxImages
        || snapshot.videoPaths.length > extSpec.maxVideos
        || snapshot.audioPaths.length > extSpec.maxAudios) {
        const message = `${extSpec.label} 参考数量超出上限（图≤${extSpec.maxImages}、视频≤${extSpec.maxVideos}、音频≤${extSpec.maxAudios}）`;
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: message },
        });
        rejectSubmission(message);
        return;
      }
      const clientId = options?.clientId ?? crypto.randomUUID();
      const placementSourceNode = options?.placementSourceNodeId
        ? nodesSnapshot.current.find((node) => node.id === options.placementSourceNodeId)
        : undefined;
      const placementSource = placementSourceNode
        ? recordAtCurrentFlowPosition(placementSourceNode)
        : regeneration?.sourcePreview;
      let placeholder: NodeRecord;
      try {
        placeholder = await createGenerationPlaceholder({
          source: placementSource ?? target,
          clientId,
          snapshot,
          seed: undefined,
          secondary: false,
          sourceGeneratorId: targetId,
          edgeSourceId: targetId,
          placeBelowSource: Boolean(placementSource),
          positionOverride: options?.placeholderPosition,
        });
      } catch (error) {
        reportError(error);
        return;
      }
      const statusMsg = `正在提交到 ${EXTERNAL_PROVIDER_LABELS[executionChannel]} · ${extSpec.label}…`;
      changeNode(targetId, {
        content: {
          ...target.content,
          status: "running",
          executionProgress: null,
          validationMessage: statusMsg,
          externalJobStatus: "queued",
          externalStageMessage: statusMsg,
        },
      });
      setNotice(statusMsg);
      try {
        const job = await externalProviders.submitVideo({
          canvasId: target.canvasId,
          provider: executionChannel,
          modelId: extSpec.id,
          prompt: snapshot.prompt,
          durationSeconds: Math.max(
            extSpec.minDuration,
            Math.min(extSpec.maxDuration, Math.round(snapshot.durationSeconds || extSpec.defaultDuration)),
          ),
          aspectRatio: snapshot.aspectRatio,
          resolution: snapshot.externalResolution ?? extSpec.defaultResolution,
          mode: snapshot.externalMode ?? "auto",
          enableSound: snapshot.externalEnableSound !== false,
          generatorNodeId: targetId,
          placeholderNodeId: placeholder.id,
          imagePaths: snapshot.imagePaths,
          videoPaths: snapshot.videoPaths,
          audioPaths: snapshot.audioPaths,
          promptVersionLabel: snapshot.promptVersionLabel || undefined,
          promptSourceNodeId: snapshot.promptNodeId || undefined,
          promptSourceTitle: snapshot.promptNodeTitle || undefined,
          title: target.title,
        });
        changeNode(targetId, {
          content: {
            ...target.content,
            status: "running",
            externalJobId: job.id,
            externalJobStatus: job.status,
            externalStageMessage: job.stageMessage,
            validationMessage: job.stageMessage,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        changeNode(targetId, {
          content: {
            ...target.content,
            status: "invalid",
            validationMessage: message,
            externalJobStatus: "failed",
            externalStageMessage: message,
          },
        });
        updateGenerationPlaceholder(placeholder.id, {
          status: "invalid",
          validationMessage: message,
        });
        rejectSubmission(message);
      }
      return;
    }
    let livePreviewNodeId = "";
    if (executionChannel === "colab") {
      if (!colab.available || !colab.profileStatus?.effectiveProfile || !colab.profileStatus.diffusionModelName) {
        const message = colab.profileStatus?.error
          || (colab.configured ? "Colab 实例当前未运行或无法连接，请启动 Colab 或切回本地渠道" : "管理员尚未配置 Colab ComfyUI 服务地址");
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: message },
        });
        rejectSubmission(message);
        return;
      }
      const activeColabProfile = colab.profileStatus.effectiveProfile;
      const lockedModelName = colab.profileStatus.diffusionModelName;
      snapshot = {
        ...snapshot,
        channel: "colab",
        colabSampler: colabSamplerFromValue(snapshot.colabSampler),
        colabScheduler: colabSchedulerFromValue(snapshot.colabScheduler),
        workflowModuleId: COLAB_WORKFLOW_MODULE_ID,
        workflowModuleRevision: activeColabProfile,
        diffusionModelName: lockedModelName,
        primaryAudioSteps: snapshot.primaryVideoSteps,
        primaryUpscaleFactor: 1.0,
        primaryUpscaleFactorRecorded: true,
        secondaryLoraName: "",
        secondaryLoraBypassed: true,
        styleLoraApplyToSecondary: false,
        styleLorasRecorded: true,
        primaryStyleLoras: usedStyleLoras(snapshot.styleLoras),
        secondaryStyleLoras: undefined,
        styleLoraHasSecondStage: false,
      };
      const colabPresets = colab.presetsByProfile[activeColabProfile];
      const matchedColabPreset = matchingVideoRegenerationPreset({
        ...colabPresets,
        presets: colabPresets.presets.map((preset) => ({
          ...preset,
          settings: {
            ...preset.settings,
            diffusionModelName: lockedModelName,
            primaryAudioSteps: preset.settings.primaryVideoSteps,
            colabSampler: colabSamplerFromValue((preset.settings as ColabVideoPresetSettings).colabSampler),
            colabScheduler: colabSchedulerFromValue((preset.settings as ColabVideoPresetSettings).colabScheduler),
          },
        })),
      }, withColabSamplerSetting(
        videoRegenerationSettingsFromValue(snapshot),
        snapshot.colabSampler,
        snapshot.colabScheduler,
      ));
      snapshot = { ...snapshot, presetName: matchedColabPreset?.name ?? "自定义参数" };
      livePreviewNodeId = COLAB_LIVE_PREVIEW_NODE_ID;
    } else {
      const mode = videoGenerationModeFromContent(target.content);
      const capability = workflowCapabilityForVideoMode(mode);
      const slot = workflowSlotForVideoMode(mode);
      const configuredModuleId = regeneration
        ? snapshot.workflowModuleId
        : typeof target.content.workflowModuleId === "string"
          ? target.content.workflowModuleId
          : workflowModuleDefaults[slot] ?? "";
      const configuredModule = workflowModules.find((module) => (
        !module.deletedAt
        && module.id === configuredModuleId
        && (regeneration || (
          module.capability === capability
          && module.variant === mode
        ))
      ));
      if (!configuredModule) {
        const label = WORKFLOW_VIDEO_VARIANTS.find((item) => item.value === mode)?.label ?? mode;
        const message = configuredModuleId
          ? `当前节点绑定的${label}方案已缺失，请重新选择`
          : `${label}尚未配置工作流方案`;
        changeNode(targetId, {
          content: { ...target.content, status: "invalid", validationMessage: message },
        });
        rejectSubmission(`无法执行：${message}`);
        return;
      }
      const localSamplerDefault = configuredModule.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER;
      snapshot = {
        ...snapshot,
        samplerName: h3SamplerFromValue(snapshot.samplerName, localSamplerDefault),
        scheduler: h3SchedulerFromValue(snapshot.scheduler),
        primaryUpscaleFactorRecorded: true,
        styleLorasRecorded: true,
        primaryStyleLoras: usedStyleLoras(snapshot.styleLoras),
        secondaryStyleLoras: undefined,
        styleLoraHasSecondStage: Boolean(configuredModule.bindings.livePreviewNodeId),
      };
      const currentPresets = loadVideoRegenerationPresets(window.localStorage, videoRegenerationSettingsFromValue);
      const submittedModelName = snapshot.diffusionModelName;
      const matchedPreset = matchingVideoRegenerationPreset({
        ...currentPresets,
        presets: currentPresets.presets.map((preset) => ({
          ...preset,
          settings: {
            ...preset.settings,
            diffusionModelName: preset.settings.diffusionModelName ?? submittedModelName,
            primaryAudioSteps: workflowUsesSharedPrimarySteps(configuredModule)
              ? preset.settings.primaryVideoSteps : preset.settings.primaryAudioSteps,
          },
        })),
      }, videoRegenerationSettingsFromValue(snapshot));
      snapshot = { ...snapshot, presetName: matchedPreset?.name ?? "自定义参数" };
      livePreviewNodeId = livePreviewNodeIdForBindings(configuredModule.bindings);

      if (configuredModule.variant === "first-last-frame") {
        const mediaError = snapshot.audioPaths.length || snapshot.videoPaths.length
          ? "首尾帧模式不能包含音频或视频参考"
          : snapshot.imagePaths.length !== 2
            ? `首尾帧模式必须提供两张有效图片（首帧和尾帧），当前为 ${snapshot.imagePaths.length} 张`
            : null;
        if (mediaError) {
          changeNode(targetId, {
            content: { ...target.content, status: "invalid", validationMessage: mediaError },
          });
          rejectSubmission(`无法执行：${mediaError}`);
          return;
        }
      }
      if (configuredModule.variant === "image-to-video") {
        const mediaError = snapshot.audioPaths.length || snapshot.videoPaths.length
          ? "图生视频模式不能包含音频或视频参考"
          : snapshot.imagePaths.length !== 1
            ? `图生视频模式必须提供一张有效的首帧图片，当前为 ${snapshot.imagePaths.length} 张`
            : null;
        if (mediaError) {
          changeNode(targetId, {
            content: { ...target.content, status: "invalid", validationMessage: mediaError },
          });
          rejectSubmission(`无法执行：${mediaError}`);
          return;
        }
      }
      if (configuredModule.variant === "last-frame-to-video") {
        const mediaError = snapshot.audioPaths.length || snapshot.videoPaths.length
          ? "尾帧生视频模式不能包含音频或视频参考"
          : snapshot.imagePaths.length !== 1
            ? `尾帧生视频模式必须提供一张有效的尾帧图片，当前为 ${snapshot.imagePaths.length} 张`
            : null;
        if (mediaError) {
          changeNode(targetId, {
            content: { ...target.content, status: "invalid", validationMessage: mediaError },
          });
          rejectSubmission(`无法执行：${mediaError}`);
          return;
        }
      }
    }

    if (!snapshot.loraBypassed && !snapshot.loraName) {
      const message = "请先选择1采 LoRA";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (executionChannel === "local" && !snapshot.secondaryLoraBypassed && !snapshot.secondaryLoraName) {
      const message = "请先选择2采 LoRA";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (styleLoraValidationError(snapshot.styleLoras)) {
      const message = styleLoraValidationError(snapshot.styleLoras)!;
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    const targetServerUrl = comfyServerUrlForChannel(executionChannel);
    const activeLoraCatalogLoaded = executionChannel === "colab" ? colab.loraCatalogLoaded : h3LoraCatalogLoaded;
    const activeLoraOptions = executionChannel === "colab"
      ? activeColabAllowedLoras
      : h3LoraOptions;
    const activeDiffusionCatalogLoaded = executionChannel === "colab"
      ? colab.diffusionModelCatalogLoaded
      : h3DiffusionModelCatalogLoaded;
    const activeDiffusionOptions = executionChannel === "colab"
      ? colab.diffusionModelOptions
      : h3DiffusionModelOptions;
    if (
      (executionChannel === "colab" || activeLoraCatalogLoaded)
      && !snapshot.loraBypassed
      && !(executionChannel === "colab"
        ? isAllowedColabLoraName(snapshot.loraName, activeLoraOptions)
        : activeLoraOptions.some((lora) => sameH3LoraName(lora, snapshot.loraName)))
    ) {
      const message = executionChannel === "colab"
        ? "Colab 渠道 1采 LoRA 仅允许选择本实例启动拉取的 LoRA 或开启 Bypass"
        : activeLoraOptions.length
          ? "所选 LoRA 已不在 MinimaxH3 目录中，请重新选择"
          : "MinimaxH3 目录中没有可用 LoRA，请添加 LoRA 或开启 Bypass";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (
      executionChannel === "local"
      && activeLoraCatalogLoaded
      && !snapshot.secondaryLoraBypassed
      && !activeLoraOptions.some((lora) => sameH3LoraName(lora, snapshot.secondaryLoraName))
    ) {
      const message = activeLoraOptions.length
        ? "所选2采 LoRA 已不在 MinimaxH3 目录中，请重新选择"
        : "MinimaxH3 目录中没有可用2采 LoRA，请添加 LoRA 或开启2采 Bypass";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (
      (executionChannel === "colab" || activeLoraCatalogLoaded)
      && snapshot.styleLoras.some((slot) => !slot.bypassed && !(
        executionChannel === "colab"
          ? isAllowedColabLoraName(slot.name, activeLoraOptions)
          : activeLoraOptions.some((lora) => sameH3LoraName(lora, slot.name))
      ))
    ) {
      const message = executionChannel === "colab"
        ? "Colab 渠道风格 LoRA 仅允许选择本实例启动拉取的 LoRA 或开启 Bypass"
        : activeLoraOptions.length
          ? "所选风格化 LoRA 已不在 MinimaxH3 目录中，请重新选择"
          : "MinimaxH3 目录中没有可用风格化 LoRA，请添加 LoRA 或开启 Bypass";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (
      executionChannel === "local"
      && activeDiffusionCatalogLoaded
      && !activeDiffusionOptions.some((model) => (
        sameH3DiffusionModelName(model, snapshot.diffusionModelName)
      ))
    ) {
      const message = activeDiffusionOptions.length
        ? "所选 MiniMax H3 基础模型已不在 diffusion_models/MinimaxH3 目录中，请重新选择"
        : "diffusion_models/MinimaxH3 目录中没有可用基础模型";
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      rejectSubmission(`无法执行：${message}`);
      return;
    }
    if (!regeneration && !options?.allowFixedSeedRepeat && requestedSeedMode === "fixed") {
      const duplicate = findDuplicateVideoRequest([
        ...nodesSnapshot.current.map((node) => node.data.record.content),
        ...reservations.map((record) => record.content),
      ], activeSeedClients, requestedFixedSeed, snapshot, targetId);
      if (duplicate) {
        rejectSubmission(duplicate === "active"
          ? `种子 ${requestedFixedSeed} 和生成参数完全相同的任务正在执行，不能重复排队`
          : `种子 ${requestedFixedSeed} 和生成参数完全相同的视频已经生成过，无需重复生成`);
        return;
      }
    }
    const clientId = options?.clientId ?? crypto.randomUUID();
    const taskSubmittedAt = Date.now();
    const placementSourceNode = options?.placementSourceNodeId
      ? nodesSnapshot.current.find((node) => node.id === options.placementSourceNodeId)
      : undefined;
    const placementSource = placementSourceNode ? recordAtCurrentFlowPosition(placementSourceNode)
      : regeneration?.sourcePreview;
    let placeholder: NodeRecord;
    try {
      placeholder = await createGenerationPlaceholder({
        source: placementSource ?? target,
        clientId,
        snapshot,
        seed: requestedSeedMode === "fixed" ? requestedFixedSeed : undefined,
        secondary: false,
        sourceGeneratorId: targetId,
        edgeSourceId: targetId,
        placeBelowSource: Boolean(placementSource),
        positionOverride: options?.placeholderPosition,
      });
    } catch (error) {
      reportError(error);
      return;
    }
    ownedComfyClients.current.add(clientId);
    rememberComfyTask({
      clientId,
      nodeId: targetId,
      canvasId: target.canvasId,
      snapshot,
      startedAt: taskSubmittedAt,
      kind: "generation",
      placeholderNodeId: placeholder.id,
    });
    cancelledComfyClients.current.delete(clientId);
    registerComfyTask(targetId, clientId);
    const queuedTaskCount = runningComfyClients.current.get(targetId)?.size ?? 1;
    changeNode(targetId, {
      content: {
        ...target.content,
        status: "running",
        executionProgress: null,
        validationMessage: queuedTaskCount > 1
          ? `已提交第 ${queuedTaskCount} 个任务，正在等待 ComfyUI 执行…`
          : executionChannel === "colab"
            ? "正在上传素材并提交到 Colab ComfyUI…"
            : "正在上传素材并提交到远程 ComfyUI…",
      },
    });
    setNotice(queuedTaskCount > 1
      ? `已为当前节点排队 ${queuedTaskCount} 个生成任务`
      : executionChannel === "colab"
        ? "正在上传素材并提交到 Colab ComfyUI…"
        : "正在上传素材并提交到远程 ComfyUI…");

    let progressSocket: ComfySocket | null = null;
    let preserveComfyTaskRecord = false;
    try {
      progressSocket = await openComfyProgressSocket(clientId, targetServerUrl);
      if (cancelledComfyClients.current.has(clientId)) {
        throw new Error("ComfyUI 生成已取消");
      }
      const receivePreview = createComfyPreviewReceiver(
        livePreviewNodeId,
        () => Boolean(livePreviewNodeId) && activeProjectIdRef.current === target.canvasId
          && !document.hidden && !cancelledComfyClients.current.has(clientId)
          && !completedGenerationPlaceholders.current.has(placeholder.id),
        (image) => showGenerationLivePreview(placeholder.id, image),
      );
      progressSocket?.addEventListener("message", (event) => {
        if (cancelledComfyClients.current.has(clientId)) return;
        receivePreview(event.data);
        if (typeof event.data !== "string") return;
        const update = comfyProgressFromSocketData(event.data);
        if (!update) return;
        const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
        changeNode(targetId, {
          content: {
            ...latest.content,
            status: "running",
            executionProgress: update.progress,
            validationMessage: `ComfyUI 正在生成：当前步骤 ${update.value}/${update.maximum}`,
          },
        });
        updateGenerationPlaceholder(placeholder.id, {
          status: "running",
          executionProgress: update.progress,
          validationMessage: `ComfyUI 正在生成：当前步骤 ${update.value}/${update.maximum}`,
        });
      });
      const onSubmitted = new Channel<null>();
      onSubmitted.onmessage = () => {
        if (!cancelledComfyClients.current.has(clientId)) {
          showGlobalNotice("任务提交成功");
        }
      };
      const result = await invoke<ComfySubmitResult>("submit_comfyui_workflow", {
        onSubmitted,
        input: {
          serverUrl: targetServerUrl,
          workflowModuleId: snapshot.workflowModuleId,
          workflowPath: h3WorkflowPathRef.current,
          inputRootPath: comfyInputRootRef.current,
          clientId,
          prompt: snapshot.prompt,
          seedMode: requestedSeedMode,
          seed: requestedFixedSeed,
          durationSeconds: snapshot.durationSeconds,
          aspectRatio: snapshot.aspectRatio,
          primaryResolutionMegapixels: snapshot.primaryResolutionMegapixels,
          secondaryResolutionMegapixels: snapshot.secondaryResolutionMegapixels,
          primaryVideoSteps: snapshot.primaryVideoSteps,
          primaryAudioSteps: snapshot.primaryAudioSteps,
          secondarySchedulerSteps: snapshot.secondarySchedulerSteps,
          primaryUpscaleFactor: snapshot.primaryUpscaleFactor,
          primaryBrightness: snapshot.primaryBrightness,
          primaryContrast: snapshot.primaryContrast,
          primarySaturation: snapshot.primarySaturation,
          secondaryBrightness: snapshot.secondaryBrightness,
          secondaryContrast: snapshot.secondaryContrast,
          secondarySaturation: snapshot.secondarySaturation,
          secondarySamplingEnabled: false,
          diffusionModelName: snapshot.diffusionModelName,
          loraName: snapshot.loraName,
          loraStrength: snapshot.loraStrength,
          loraBypassed: snapshot.loraBypassed,
          secondaryLoraName: snapshot.secondaryLoraName,
          secondaryLoraStrength: snapshot.secondaryLoraStrength,
          secondaryLoraBypassed: snapshot.secondaryLoraBypassed,
          styleLoras: snapshot.styleLoras,
          styleLoraName: snapshot.styleLoraName,
          styleLoraStrength: snapshot.styleLoraStrength,
          styleLoraBypassed: snapshot.styleLoraBypassed,
          styleLoraApplyToSecondary: snapshot.styleLoraApplyToSecondary,
          refImageSize: snapshot.refImageSize,
          strictPromptTags: snapshot.strictPromptTags,
          imagePaths: snapshot.imagePaths,
          imageRoles: snapshot.imageRoles,
          audioPaths: snapshot.audioPaths,
          videoPaths: snapshot.videoPaths,
          secondarySource: null,
          ...(executionChannel === "local"
            ? {
              samplerName: snapshot.samplerName,
              scheduler: snapshot.scheduler,
            }
            : {}),
          ...colabSubmitInputExtras(executionChannel, snapshot),
        },
      });
      if (!result.outputs.length) throw new Error("ComfyUI 没有返回视频输出");
      if (cancelledComfyClients.current.has(clientId)) return;
      const generationElapsedSeconds = validExecutionElapsedSeconds(result.executionElapsedSeconds);

      const previewWidth = generatedVideoPreviewWidthForRatio(videoAspectRatioValue(snapshot.aspectRatio));
      const previewHeight = generatedPreviewHeightForAspectRatio(snapshot.aspectRatio);
      const placementRecords = [
        ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
        ...incomingPlacementReservations.current,
      ];
      const createdNodes: CanvasFlowNode[] = [];
      const createdEdges: Edge[] = [];
      const reservationIds = new Set<string>();
      try {
        for (const [index, output] of result.outputs.entries()) {
          const title = result.outputs.length > 1
            ? `视频预览 ${index + 1}`
            : "视频预览";
          const outputContent: JsonObject = {
            videoUrl: output.url,
            ...(output.assetPath ? { assetPath: output.assetPath } : {}),
            originalName: output.filename,
            filename: output.filename,
            subfolder: output.subfolder,
            fileType: output.fileType,
            seed: result.seed,
            comfyPromptId: result.promptId,
            comfyServerUrl: targetServerUrl,
            ...(executionChannel === "colab" ? { comfyChannel: "colab" } : {}),
            sourceGeneratorId: targetId,
            outputIndex: index,
            aspectRatio: videoAspectRatioValue(snapshot.aspectRatio),
            generationSnapshot: snapshot,
            hasBeenPlayed: false,
            ...(generationElapsedSeconds === null ? {} : { generationElapsedSeconds }),
          };
          if (index === 0) {
            const completedPlaceholder = await completeGenerationPlaceholder(
              placeholder.id,
              title,
              outputContent,
            );
            if (completedPlaceholder) {
              placementRecords.push(completedPlaceholder);
              continue;
            }
          }
          const position = placementSource
            ? generatedPreviewPositionBelow(
              placementSource,
              placementRecords,
              previewWidth,
              previewHeight,
            )
            : generatedPreviewPosition(target, placementRecords, previewWidth, previewHeight);
          const reservationId = `generated-preview:${clientId}:${index}`;
          const reservedRecord: NodeRecord = {
            ...target,
            id: reservationId,
            kind: "generated-video",
            content: { sourceGeneratorId: targetId },
            x: position.x,
            y: position.y,
            width: previewWidth,
            height: previewHeight,
            createdAt: new Date().toISOString(),
          };
          reservationIds.add(reservationId);
          incomingPlacementReservations.current.push(reservedRecord);
          const previewResult = await invoke<CreateNodeResult>("create_node", {
            input: {
              canvasId: target.canvasId,
              kind: "generated-video",
              title,
              content: outputContent,
              source: "comfyui",
              requestId: comfyPreviewRequestId(target.canvasId, targetId, result.promptId, index),
              x: position.x,
              y: position.y,
              width: previewWidth,
              height: previewHeight,
            },
          });
          incomingPlacementReservations.current = incomingPlacementReservations.current
            .map((candidate) => candidate.id === reservationId ? previewResult.node : candidate);
          reservationIds.delete(reservationId);
          reservationIds.add(previewResult.node.id);
          placementRecords.push(previewResult.node);
          const flowNode = makeFlowNodeRef.current?.(previewResult.node);
          if (flowNode) createdNodes.push(flowNode);

          const edgeRecord = await invoke<EdgeRecord>("create_edge", {
            input: {
              canvasId: target.canvasId,
              sourceNodeId: targetId,
              targetNodeId: previewResult.node.id,
              kind: "output",
              metadata: {
                seed: result.seed,
                promptId: result.promptId,
                outputIndex: index,
              },
            },
          });
          createdEdges.push(toFlowEdge(edgeRecord));
        }
      } catch (error) {
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .filter((candidate) => !reservationIds.has(candidate.id));
        throw error;
      }
      if (createdNodes.length) setNodes((current) => appendUniqueById(current, createdNodes));
      if (createdEdges.length) setEdges((current) => appendUniqueById(current, createdEdges));
      window.setTimeout(() => {
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .filter((candidate) => !reservationIds.has(candidate.id));
      }, 0);

      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      const nextContent = { ...latest.content };
      delete nextContent.generatedVideos;
      const generatedSeeds = [...new Set([
        ...generatedSeedsFromContent(latest.content),
        result.seed,
      ])];
      const remainingTaskCount = Math.max(
        0,
        (runningComfyClients.current.get(targetId)?.size ?? 1) - 1,
      );
      changeNode(targetId, {
        content: {
          ...nextContent,
          status: remainingTaskCount ? "running" : "succeeded",
          executionProgress: remainingTaskCount ? null : 100,
          validationMessage: remainingTaskCount
            ? `本次生成完成，仍有 ${remainingTaskCount} 个任务正在执行或排队`
            : `生成完成，已创建 ${result.outputs.length} 个独立预览节点`,
          comfyPromptId: result.promptId,
          comfyServerUrl: targetServerUrl,
          lastGenerationSeed: result.seed,
          generatedSeeds,
          generationCount: (typeof latest.content.generationCount === "number"
            ? latest.content.generationCount
            : 0) + 1,
          generationDuration: snapshot.durationSeconds,
          generationPrimaryResolution: primaryVideoResolutionFromContent(latest.content),
          generationSecondaryResolution: secondaryVideoResolutionFromContent(latest.content),
          secondarySamplingEnabled: false,
        },
      });
      setNotice(result.cleanupWarning
        ? `视频生成完成，但输入缓存清理失败：${result.cleanupWarning}`
        : `视频生成完成：已创建 ${result.outputs.length} 个预览节点`);
    } catch (error) {
      const registeredClients = runningComfyClients.current.get(targetId);
      const remainingTaskCount = registeredClients
        ? Math.max(0, registeredClients.size - (registeredClients.has(clientId) ? 1 : 0))
        : 0;
      if (cancelledComfyClients.current.has(clientId)) {
        const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;

        changeNode(targetId, {
          content: {
            ...latest.content,
            // This task has finished cancelling. Other queued/running tasks
            // must not leave the whole generator stuck in the cancellation gate.
            status: remainingTaskCount ? "running" : "cancelled",
            executionProgress: null,
            validationMessage: remainingTaskCount
              ? `已取消一个任务，仍有 ${remainingTaskCount} 个任务正在执行或排队`
              : "已取消 ComfyUI 生成",
          },
        });
        try {
          await finalizeGenerationPlaceholder(placeholder, {
            status: "cancelled",
            executionProgress: null,
            validationMessage: "已取消 ComfyUI 生成",
          });
        } catch (error) {
          preserveComfyTaskRecord = true;
          reportError(error);
        }
        setNotice(remainingTaskCount
          ? `已取消一个任务，仍有 ${remainingTaskCount} 个任务`
          : "已取消 ComfyUI 生成");
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      changeNode(targetId, {
        content: {
          ...latest.content,
          status: remainingTaskCount ? "running" : "invalid",
          executionProgress: null,
          validationMessage: remainingTaskCount
            ? `一个任务生成失败，仍有 ${remainingTaskCount} 个任务正在执行或排队`
            : `生成失败：${message}`,
        },
      });
      try {
        await finalizeGenerationPlaceholder(placeholder, {
          status: "invalid",
          executionProgress: null,
          validationMessage: `生成失败：${message}`,
        });
      } catch (placeholderError) {
        preserveComfyTaskRecord = true;
        reportError(placeholderError);
      }
      reportError(error);
    } finally {
      progressSocket?.close();
      clearGenerationLivePreview(placeholder.id);
      cancelledComfyClients.current.delete(clientId);
      ownedComfyClients.current.delete(clientId);
      if (!preserveComfyTaskRecord) forgetComfyTask(clientId);
      unregisterComfyTask(targetId, clientId);
    }
  }, [activeColabAllowedLoras, changeNode, clearGenerationLivePreview, colab.available, colab.configured, colab.diffusionModelCatalogLoaded, colab.diffusionModelOptions, colab.enabled, colab.loraCatalogLoaded, colab.presetsByProfile, colab.profileStatus, comfyServerUrlForChannel, completeGenerationPlaceholder, createGenerationPlaceholder, finalizeGenerationPlaceholder, flushNodePatches, flushVideoGenerationInputs, forgetComfyTask, generatedPreviewHeightForAspectRatio, generationSnapshotForGenerator, h3DiffusionModelCatalogLoaded, h3DiffusionModelOptions, h3LoraCatalogLoaded, h3LoraOptions, registerComfyTask, rememberComfyTask, reportError, setEdges, setNodes, showGenerationLivePreview, showGlobalNotice, unregisterComfyTask, updateGenerationPlaceholder, workflowModuleDefaults, workflowModules]);

  const executeVideoNodeBatch = useCallback(async (targetId: string) => {
    const targetNode = nodesSnapshot.current.find((node) => node.id === targetId);
    if (!targetNode || targetNode.data.record.kind !== "video-generation") {
      setNotice("无法批量提交：找不到视频生成节点");
      return;
    }
    const target = recordAtCurrentFlowPosition(targetNode);
    if (target.content.status === "cancelling") {
      setNotice("当前任务正在取消，请稍后再批量提交");
      return;
    }
    const recordsById = new Map(
      nodesSnapshot.current.map((node) => [node.id, node.data.record]),
    );
    const connectedTextInputs = edgesSnapshot.current
      .filter((edge) => edge.target === targetId)
      .map((edge) => recordsById.get(edge.source))
      .filter((record): record is NodeRecord => record?.kind === "text");
    const orderedTextInputs = orderedNodeRecordsFromContent(
      target.content,
      "textInputOrder",
      connectedTextInputs,
    );
    if (orderedTextInputs.length < 2) {
      setNotice("批量提交至少需要接入两个文字提示词");
      return;
    }

    const snapshots = orderedTextInputs.map(
      (input) => generationSnapshotForGenerator(targetId, input.id),
    );
    const invalidSnapshotIndex = snapshots.findIndex((snapshot) => !snapshot?.prompt.trim());
    if (invalidSnapshotIndex >= 0) {
      const message = `第 ${invalidSnapshotIndex + 1} 个文字提示词内容为空，无法批量提交`;
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      setNotice(message);
      return;
    }
    const invalidDurationIndex = snapshots.findIndex((snapshot) => (
      snapshot?.referenceCompilerMode === true
      && (!Number.isInteger(snapshot.durationSeconds) || snapshot.durationSeconds < 2 || snapshot.durationSeconds > 15)
    ));
    if (invalidDurationIndex >= 0) {
      const message = `第 ${invalidDurationIndex + 1} 个分镜尚未设置时长，请在生成提示词节点中填写 2–15 秒`;
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      setNotice(message);
      return;
    }
    const invalidReferenceIndex = snapshots.findIndex((snapshot) => (
      snapshot?.referenceCompilerMode === true
      && Boolean(snapshot.referenceSelectionError || !snapshot.referenceSelection)
    ));
    if (invalidReferenceIndex >= 0) {
      const invalidSnapshot = snapshots[invalidReferenceIndex];
      const detail = invalidSnapshot?.referenceSelectionError
        || "缺少内部素材选择数据";
      const message = `第 ${invalidReferenceIndex + 1} 个分镜不可执行：${detail}`;
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: message },
      });
      setNotice(message);
      return;
    }
    const validSnapshots = snapshots.filter(
      (snapshot): snapshot is GenerationSnapshot => Boolean(snapshot),
    );
    const firstSnapshot = validSnapshots[0];
    if (!firstSnapshot) {
      setNotice("无法批量提交：没有可用的提示词快照");
      return;
    }

    const firstPreviewWidth = generatedVideoPreviewWidthForRatio(
      videoAspectRatioValue(firstSnapshot.aspectRatio),
    );
    const firstPreviewHeight = generatedPreviewHeightForAspectRatio(firstSnapshot.aspectRatio);
    const placementRecords = [
      ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
      ...incomingPlacementReservations.current,
    ];
    const firstPosition = generatedPreviewPosition(
      target,
      placementRecords,
      firstPreviewWidth,
      firstPreviewHeight,
    );
    let nextX = firstPosition.x;
    const batchItems = validSnapshots.map((snapshot) => {
      const placeholderPosition = { x: nextX, y: firstPosition.y };
      const previewWidth = generatedVideoPreviewWidthForRatio(
        videoAspectRatioValue(snapshot.aspectRatio),
      );
      nextX += batchGenerationPreviewStep(previewWidth);
      return { clientId: crypto.randomUUID(), snapshot, placeholderPosition };
    });
    changeNode(targetId, {
      content: {
        ...target.content,
        status: "running",
        executionProgress: null,
        validationMessage: `正在批量提交 ${batchItems.length} 个生成任务…`,
      },
    });
    setNotice(`正在按文本顺序批量提交 ${batchItems.length} 个生成任务`);
    const tasks: Promise<void>[] = [];
    for (const [index, item] of batchItems.entries()) {
      let taskSettled = false;
      const task = executeVideoNode(targetId, undefined, {
        clientId: item.clientId,
        snapshot: item.snapshot,
        placeholderPosition: item.placeholderPosition,
        allowFixedSeedRepeat: true,
      });
      tasks.push(task);
      void task.then(
        () => { taskSettled = true; },
        () => { taskSettled = true; },
      );

      let submissionObserved = false;
      for (let attempt = 0; attempt < 240 && !taskSettled; attempt += 1) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 500));
        try {
          const [status] = await invoke<ComfyClientTaskStatus[]>(
            "get_comfyui_client_task_statuses",
            { serverUrl: comfyServerUrlForChannel(item.snapshot.channel), clientIds: [item.clientId] },
          );
          if (status && status.status !== "missing") {
            submissionObserved = true;
            break;
          }
        } catch {
          // Keep waiting; falling back to completion preserves queue order if status checks fail.
        }
      }
      if (!submissionObserved && !taskSettled) await task;
      if (index + 1 < batchItems.length) {
        setNotice(`已按顺序提交 ${index + 1}/${batchItems.length}，正在准备下一项`);
      }
    }
    setNotice(`已按文本顺序发起 ${batchItems.length} 个生成任务`);
    void Promise.allSettled(tasks);
  }, [changeNode, comfyServerUrlForChannel, executeVideoNode, generatedPreviewHeightForAspectRatio, generationSnapshotForGenerator]);

  const regenerateGeneratedVideo = useCallback(async (
    previewId: string,
    snapshotOverride?: GenerationSnapshot,
    seedOverride?: string,
  ) => {
    const previewNode = nodesSnapshot.current.find((node) => node.id === previewId);
    if (!previewNode || previewNode.data.record.kind !== "generated-video") {
      showGlobalNotice("无法重新生成：找不到视频预览节点");
      return;
    }
    const sourcePreview = recordAtCurrentFlowPosition(previewNode);
    if (typeof sourcePreview.content.sourcePreviewId === "string") {
      showGlobalNotice("2采视频不支持重新生成");
      return;
    }
    if (sourcePreview.content.generationPlaceholder === true) {
      showGlobalNotice("当前视频仍在生成中");
      return;
    }
    const storedSnapshot = generationSnapshotFromContent(sourcePreview.content);
    const snapshot = snapshotOverride ?? storedSnapshot;
    const sourceGeneratorId = typeof sourcePreview.content.sourceGeneratorId === "string"
      ? sourcePreview.content.sourceGeneratorId
      : "";
    const sourceGenerator = nodesSnapshot.current.find(
      (node) => node.id === sourceGeneratorId && node.data.record.kind === "video-generation",
    )?.data.record;
    if (!snapshot || !sourceGenerator) {
      showGlobalNotice("无法重新生成：该视频缺少历史参数快照或原视频生成节点");
      return;
    }
    const currentGeneratorSnapshot = generationSnapshotForGenerator(
      sourceGeneratorId,
      snapshot.promptNodeId,
      {
        prompt: snapshot.prompt,
        information: snapshot.promptInformation,
        referenceSelection: snapshot.referenceSelection ?? null,
        durationSeconds: snapshot.durationSeconds,
      },
    );
    const snapshotWithCurrentMedia = currentGeneratorSnapshot
      ? {
        ...snapshot,
        imagePaths: currentGeneratorSnapshot.imagePaths,
        imageRoles: currentGeneratorSnapshot.imageRoles,
        audioPaths: currentGeneratorSnapshot.audioPaths,
        videoPaths: currentGeneratorSnapshot.videoPaths,
        referenceCompilerMode: currentGeneratorSnapshot.referenceCompilerMode,
        referenceSelection: currentGeneratorSnapshot.referenceSelection,
        referenceSelectionError: currentGeneratorSnapshot.referenceSelectionError,
        referenceMappings: currentGeneratorSnapshot.referenceMappings,
        referenceCandidateCount: currentGeneratorSnapshot.referenceCandidateCount,
        channel: snapshotOverride?.channel ?? currentGeneratorSnapshot.channel,
      }
      : snapshot;

    let seed = seedOverride;
    if (!seed) {
      const excludedSeeds = new Set([
        ...generatedSeedsFromContent(sourceGenerator.content),
        typeof sourcePreview.content.seed === "string" ? sourcePreview.content.seed : "",
      ]);
      seed = randomFixedSeed();
      while (excludedSeeds.has(seed)) seed = randomFixedSeed();
    }
    await executeVideoNode(sourceGeneratorId, {
      sourcePreview,
      snapshot: snapshotWithCurrentMedia,
      seed,
    });
  }, [executeVideoNode, generationSnapshotForGenerator, showGlobalNotice]);

  const configureGeneratedVideoRegeneration = useCallback(async (previewId: string, useSnapshotSettings = false, start?: { promptNodeId?: string }) => {
    if (start) {
      try { await flushVideoGenerationInputs(previewId); }
      catch (error) { reportError(error); return; }
    }
    const previewNode = nodesSnapshot.current.find((node) => node.id === previewId);
    const fromGenerator = previewNode?.data.record.kind === "video-generation";
    const presetEditor = fromGenerator && !start;
    if (presetEditor) useSnapshotSettings = true;
    if (!previewNode || (!fromGenerator && previewNode.data.record.kind !== "generated-video")) {
      setNotice("无法设置重新生成参数：找不到视频预览节点");
      return;
    }
    const preview = previewNode.data.record;
    if (typeof preview.content.sourcePreviewId === "string") {
      setNotice("2采视频不支持重新生成");
      return;
    }
    const snapshot = fromGenerator ? generationSnapshotForGenerator(previewId, start?.promptNodeId) : generationSnapshotFromContent(preview.content);
    if (!snapshot) {
      setNotice("无法设置重新生成参数：该视频没有完整的历史参数快照");
      return;
    }
    const isColabGenerator = fromGenerator && videoExecutionChannelFromContent(preview.content) === "colab";
    const isColabGeneratedVideo = !fromGenerator && (
      snapshot.channel === "colab" || snapshot.workflowModuleId === COLAB_WORKFLOW_MODULE_ID
    );
    const isColabTarget = colab.enabled && (
      isColabGenerator || (isColabGeneratedVideo && import.meta.env.MODE === "web")
    );
    const colabProfile: ColabProfileId | undefined = isColabTarget
      ? resolveColabProfileForSnapshot(
        snapshot.workflowModuleRevision,
        snapshot.diffusionModelName,
        colab.profileStatus?.effectiveProfile,
        colab.profileDraft,
      )
      : undefined;
    const workflowModule = colabProfile
      ? undefined
      : workflowModules.find((module) => (
        !module.deletedAt && module.id === snapshot.workflowModuleId
      ));
    const primaryAudioSteps = colabProfile || (!useSnapshotSettings && workflowUsesSharedPrimarySteps(workflowModule))
      ? snapshot.primaryVideoSteps
      : snapshot.primaryAudioSteps;
    const seed = presetEditor ? "0" : fromGenerator
      ? seedModeFromContent(preview.content) === "fixed" ? fixedSeedFromContent(preview.content) : randomFixedSeed()
      : typeof preview.content.seed === "string" ? preview.content.seed.trim() : "";
    if (!/^\d+$/.test(seed)) {
      setNotice("无法设置重新生成参数：该视频没有有效的历史 Seed");
      return;
    }
    const snapshotPromptOption: VideoRegenerationPromptOption = {
      key: "snapshot",
      label: `${snapshot.promptVersionLabel ? `${snapshot.promptVersionLabel} · ` : ""}${snapshot.promptNodeTitle || "生成时提示词"}（历史快照）`,
      prompt: snapshot.prompt,
      information: snapshot.promptInformation,
      referenceSelection: snapshot.referenceSelection ?? null,
      promptNodeId: snapshot.promptNodeId,
      promptNodeTitle: snapshot.promptNodeTitle,
      promptNodeIdSource: snapshot.promptNodeIdSource,
      promptVersionId: snapshot.promptVersionId,
      promptVersionLabel: snapshot.promptVersionLabel,
    };
    const allTextNodes = nodesSnapshot.current.filter(
      (node) => node.data.record.kind === "text",
    );
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    const connectedPromptNodeIds = new Set(
      edgesSnapshot.current
        .filter((edge) => edge.target === sourceGeneratorId)
        .map((edge) => edge.source),
    );
    const connectedTextNodes = allTextNodes.filter((node) => connectedPromptNodeIds.has(node.id));
    const nodeMatchesSnapshot = (node: CanvasFlowNode) => {
      const record = node.data.record;
      const versions = promptVersionsFromContent(record.content);
      if (snapshot.promptVersionId && versions.some((version) => version.id === snapshot.promptVersionId)) {
        return true;
      }
      return versions.some((version) => version.text === snapshot.prompt)
        || textFromContent(record.content) === snapshot.prompt;
    };
    let promptNode = snapshot.promptNodeId
      ? allTextNodes.find((node) => node.id === snapshot.promptNodeId)
      : undefined;
    if (!promptNode) {
      const connectedMatches = connectedTextNodes.filter(nodeMatchesSnapshot);
      promptNode = connectedMatches.length === 1
        ? connectedMatches[0]
        : connectedTextNodes.length === 1
          ? connectedTextNodes[0]
          : undefined;
    }
    if (!promptNode) {
      const globalMatches = allTextNodes.filter(nodeMatchesSnapshot);
      if (globalMatches.length === 1) promptNode = globalMatches[0];
    }

    let promptOptions: VideoRegenerationPromptOption[] = [snapshotPromptOption];
    let selectedPromptKey = snapshotPromptOption.key;
    if (promptNode && isContentIterationContent(promptNode.data.record.content)) {
      const promptRecord = promptNode.data.record;
      const versions = promptVersionsFromContent(promptRecord.content);
      const usedVersion = versions.find((version) => (
        Boolean(snapshot.promptVersionId) && version.id === snapshot.promptVersionId
      )) ?? versions.find((version) => (
        Boolean(snapshot.promptVersionLabel)
        && version.label === snapshot.promptVersionLabel
        && version.text === snapshot.prompt
      )) ?? versions.find((version) => version.text === snapshot.prompt);
      promptOptions = [...versions].reverse().map((version) => {
        const isUsedVersion = version.id === usedVersion?.id;
        return {
          key: `version:${version.id}`,
          label: `${version.label} · ${isUsedVersion
            ? snapshot.promptNodeTitle || version.title || promptRecord.title
            : version.title || promptRecord.title}${isUsedVersion ? "（当前视频）" : ""}`,
          prompt: isUsedVersion ? snapshot.prompt : version.text,
          information: isUsedVersion ? snapshot.promptInformation : version.information,
          referenceSelection: isUsedVersion
            ? snapshot.referenceSelection ?? null
            : version.referenceSelection ?? null,
          promptNodeId: promptRecord.id,
          promptNodeTitle: isUsedVersion
            ? snapshot.promptNodeTitle || version.title || promptRecord.title
            : version.title || promptRecord.title,
          promptNodeIdSource: "captured" as const,
          promptVersionId: version.id,
          promptVersionLabel: version.label,
        };
      });
      if (usedVersion) {
        selectedPromptKey = `version:${usedVersion.id}`;
      } else {
        promptOptions.unshift({
          ...snapshotPromptOption,
          promptNodeId: promptRecord.id,
          promptNodeIdSource: "verified",
        });
      }
    } else if (promptNode) {
      const promptRecord = promptNode.data.record;
      const currentTextOption: VideoRegenerationPromptOption = {
        key: `text:${promptRecord.id}`,
        label: promptRecord.title || "提示词",
        prompt: textFromContent(promptRecord.content),
        information: informationFromContent(promptRecord.content),
        referenceSelection: referenceSelectionFromContent(promptRecord.content),
        promptNodeId: promptRecord.id,
        promptNodeTitle: promptRecord.title,
        promptNodeIdSource: "captured",
        promptVersionId: "",
        promptVersionLabel: "",
      };
      if (currentTextOption.prompt === snapshot.prompt) {
        promptOptions = [{
          ...currentTextOption,
          prompt: snapshot.prompt,
          information: snapshot.promptInformation,
          referenceSelection: snapshot.referenceSelection ?? null,
          label: `${currentTextOption.label}（当前视频）`,
        }];
        selectedPromptKey = currentTextOption.key;
      } else {
        promptOptions.push(currentTextOption);
      }
    }
    const deduplicatedPrompts = deduplicateRegenerationPromptOptions(promptOptions, selectedPromptKey);
    promptOptions = deduplicatedPrompts.options;
    selectedPromptKey = deduplicatedPrompts.selectedKey;
    const presetCollection = colabProfile
      ? colab.loadProfilePresets(colabProfile)
      : loadVideoRegenerationPresets(window.localStorage, videoRegenerationSettingsFromValue);
    const defaultPreset = useSnapshotSettings ? undefined : presetCollection.presets.find(
      (preset) => preset.id === presetCollection.defaultPresetId,
    );
    const savedSettings = defaultPreset?.settings;
    if (!colabProfile) {
      setVideoRegenerationPresets(presetCollection);
    }
    setVideoRegenerationInformationOpen(false);
    const colabDefaults = colabProfile ? colabWorkflowDefaultSettings(colabProfile) : null;
    const initialLoraName = colabProfile
      ? (isAllowedColabLoraName(snapshot.loraName, activeColabAllowedLoras)
        ? snapshot.loraName
        : (activeColabAllowedLoras[0] ?? colabDefaults!.loraName ?? ""))
      : snapshot.loraName;
    const initialLoraBypassed = colabProfile
      ? (isAllowedColabLoraName(snapshot.loraName, activeColabAllowedLoras)
        ? snapshot.loraBypassed
        : (activeColabAllowedLoras.length === 0 || !snapshot.loraName.trim()))
      : snapshot.loraBypassed;
    const initialStyleLoras = colabProfile
      ? snapshot.styleLoras
        .filter((slot) => isAllowedColabLoraName(slot.name, activeColabAllowedLoras))
        .map((slot) => ({ ...slot, applyToSecondary: false, applyToSecondPass: false }))
      : snapshot.styleLoras.map((slot) => ({ ...slot }));
    const draft: VideoRegenerationDraft = {
      ...(colabProfile ? { colabProfile } : {}),
      presetEditor,
      generatorId: start && fromGenerator ? previewId : undefined,
      placementSourceNodeId: start?.promptNodeId,
      secondaryResolutionMegapixels: snapshot.secondaryResolutionMegapixels,
      secondarySchedulerSteps: snapshot.secondarySchedulerSteps,
      loraName: initialLoraName,
      secondaryLoraName: snapshot.secondaryLoraName,
      secondaryLoraStrength: snapshot.secondaryLoraStrength,
      loraBypassed: initialLoraBypassed,
      secondaryLoraBypassed: colabProfile ? true : snapshot.secondaryLoraBypassed,
      secondaryBrightness: snapshot.secondaryBrightness,
      secondaryContrast: snapshot.secondaryContrast,
      secondarySaturation: snapshot.secondarySaturation,
      diffusionModelName: colabProfile ? COLAB_PROFILE_MODELS[colabProfile] : snapshot.diffusionModelName,
      useSnapshotSettings,
      previewId,
      previewTitle: preview.title || "视频预览",
      originalSnapshot: snapshot,
      promptOptions,
      selectedPromptKey,
      seed,
      durationSeconds: snapshot.durationSeconds,
      primaryResolutionMegapixels: snapshot.primaryResolutionMegapixels,
      primaryUpscaleFactor: colabProfile ? 1 : snapshot.primaryUpscaleFactor,
      styleLoras: initialStyleLoras,
      loraStrength: snapshot.loraStrength,
      primaryVideoSteps: snapshot.primaryVideoSteps,
      primaryAudioSteps,
      primaryBrightness: snapshot.primaryBrightness,
      primaryContrast: snapshot.primaryContrast,
      primarySaturation: snapshot.primarySaturation,
      refImageSize: snapshot.refImageSize,
      ...savedSettings,
      ...(savedSettings ? { styleLoras: savedSettings.styleLoras.map((slot) => ({ ...slot })) } : {}),
      ...(colabProfile ? {
        diffusionModelName: COLAB_PROFILE_MODELS[colabProfile],
        primaryUpscaleFactor: 1,
        primaryAudioSteps: savedSettings ? savedSettings.primaryVideoSteps : snapshot.primaryVideoSteps,
        colabSampler: colabSamplerFromValue(
          (savedSettings as ColabVideoPresetSettings | undefined)?.colabSampler ?? snapshot.colabSampler,
        ),
        colabScheduler: colabSchedulerFromValue(
          (savedSettings as ColabVideoPresetSettings | undefined)?.colabScheduler ?? snapshot.colabScheduler,
        ),
      } : {}),
      ...(!colabProfile ? {
        samplerName: h3SamplerFromValue(
          savedSettings?.samplerName ?? snapshot.samplerName,
          workflowModule?.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER,
        ),
        scheduler: h3SchedulerFromValue(savedSettings?.scheduler ?? snapshot.scheduler),
      } : {}),
      ...(savedSettings && !colabProfile && workflowUsesSharedPrimarySteps(workflowModule)
        ? { primaryAudioSteps: savedSettings.primaryVideoSteps }
        : {}),
    };
    const selectedPreset = useSnapshotSettings
      ? matchingVideoRegenerationPreset(
        colabProfile
          ? {
            ...presetCollection,
            presets: presetCollection.presets.map((preset) => ({
              ...preset,
              settings: {
                ...preset.settings,
                colabSampler: colabSamplerFromValue((preset.settings as ColabVideoPresetSettings).colabSampler),
                colabScheduler: colabSchedulerFromValue((preset.settings as ColabVideoPresetSettings).colabScheduler),
              },
            })),
          }
          : presetCollection,
        colabProfile
          ? withColabSamplerSetting(
            videoRegenerationSettingsFromValue(draft),
            draft.colabSampler,
            draft.colabScheduler,
          )
          : videoRegenerationSettingsFromValue(draft),
      )
      : defaultPreset;
    setSelectedVideoRegenerationPresetId(selectedPreset?.id ?? "");
    setVideoRegenerationPresetName(selectedPreset?.name ?? "");
    setVideoRegenerationDraft(draft);
  }, [activeColabAllowedLoras, colab.enabled, colab.loadProfilePresets, colab.profileDraft, colab.profileStatus, workflowModules, generationSnapshotForGenerator, flushVideoGenerationInputs, reportError]);

  const activeVideoRegenerationPresets = videoRegenerationDraft?.colabProfile
    ? colab.presetsByProfile[videoRegenerationDraft.colabProfile]
    : videoRegenerationPresets;

  const selectedVideoRegenerationPresetModified = useMemo(() => {
    if (!videoRegenerationDraft) return false;
    const selectedPreset = activeVideoRegenerationPresets.presets.find(
      (preset) => preset.id === selectedVideoRegenerationPresetId,
    );
    if (!selectedPreset) return false;
    const module = videoRegenerationDraft.colabProfile
      ? undefined
      : workflowModules.find((entry) => entry.id === videoRegenerationDraft.originalSnapshot.workflowModuleId);
    const sharedSteps = Boolean(videoRegenerationDraft.colabProfile) || workflowUsesSharedPrimarySteps(module);
    const colabProfile = videoRegenerationDraft.colabProfile;
    const matchedPreset = matchingVideoRegenerationPreset({
      ...activeVideoRegenerationPresets,
      presets: [selectedPreset].map((preset) => ({
        ...preset,
        settings: {
          ...preset.settings,
          diffusionModelName: preset.settings.diffusionModelName ?? videoRegenerationDraft.diffusionModelName,
          primaryAudioSteps: sharedSteps ? preset.settings.primaryVideoSteps : preset.settings.primaryAudioSteps,
          ...(colabProfile
            ? {
              colabSampler: colabSamplerFromValue((preset.settings as ColabVideoPresetSettings).colabSampler),
              colabScheduler: colabSchedulerFromValue((preset.settings as ColabVideoPresetSettings).colabScheduler),
            }
            : {}),
        },
      })),
    }, colabProfile
      ? withColabSamplerSetting(
        videoRegenerationSettingsFromValue(videoRegenerationDraft),
        videoRegenerationDraft.colabSampler,
        videoRegenerationDraft.colabScheduler,
      )
      : videoRegenerationSettingsFromValue(videoRegenerationDraft));
    return !matchedPreset || videoRegenerationPresetName.trim() !== selectedPreset.name;
  }, [activeVideoRegenerationPresets, videoRegenerationDraft, workflowModules, selectedVideoRegenerationPresetId, videoRegenerationPresetName]);

  const persistVideoRegenerationPresets = useCallback((
    collection: VideoRegenerationPresetCollection,
    colabProfile?: ColabProfileId,
  ) => {
    try {
      if (colabProfile) {
        colab.saveProfilePresets(colabProfile, collection);
      } else {
        saveVideoRegenerationPresets(window.localStorage, collection);
        setVideoRegenerationPresets(collection);
      }
      return true;
    } catch {
      setNotice("预设保存失败，请重试");
      return false;
    }
  }, [colab.saveProfilePresets]);

  const selectVideoRegenerationPreset = useCallback((id: string) => {
    const preset = activeVideoRegenerationPresets.presets.find((entry) => entry.id === id);
    if (!preset) return;
    setSelectedVideoRegenerationPresetId(id);
    setVideoRegenerationPresetName(preset.name);
    setVideoRegenerationDraft((current) => {
      if (!current) return current;
      const colabProfile = current.colabProfile;
      const module = colabProfile
        ? undefined
        : workflowModules.find((entry) => entry.id === current.originalSnapshot.workflowModuleId);
      const sharedSteps = Boolean(colabProfile) || workflowUsesSharedPrimarySteps(module);
      return {
        ...current,
        ...preset.settings,
        secondaryResolutionMegapixels: preset.settings.secondaryResolutionMegapixels ?? current.originalSnapshot.secondaryResolutionMegapixels,
        secondarySchedulerSteps: preset.settings.secondarySchedulerSteps ?? current.originalSnapshot.secondarySchedulerSteps,
        loraName: preset.settings.loraName ?? current.originalSnapshot.loraName,
        secondaryLoraName: preset.settings.secondaryLoraName ?? current.originalSnapshot.secondaryLoraName,
        secondaryLoraStrength: preset.settings.secondaryLoraStrength ?? current.originalSnapshot.secondaryLoraStrength,
        loraBypassed: preset.settings.loraBypassed ?? current.originalSnapshot.loraBypassed,
        secondaryLoraBypassed: colabProfile ? true : (preset.settings.secondaryLoraBypassed ?? current.originalSnapshot.secondaryLoraBypassed),
        secondaryBrightness: preset.settings.secondaryBrightness ?? current.originalSnapshot.secondaryBrightness,
        secondaryContrast: preset.settings.secondaryContrast ?? current.originalSnapshot.secondaryContrast,
        secondarySaturation: preset.settings.secondarySaturation ?? current.originalSnapshot.secondarySaturation,
        diffusionModelName: colabProfile
          ? COLAB_PROFILE_MODELS[colabProfile]
          : (preset.settings.diffusionModelName ?? current.originalSnapshot.diffusionModelName),
        primaryUpscaleFactor: colabProfile ? 1 : preset.settings.primaryUpscaleFactor,
        styleLoras: preset.settings.styleLoras.map((slot) => (
          colabProfile ? { ...slot, applyToSecondary: false, applyToSecondPass: false } : { ...slot }
        )),
        primaryAudioSteps: sharedSteps
          ? preset.settings.primaryVideoSteps : preset.settings.primaryAudioSteps,
        ...(colabProfile
          ? {
            colabSampler: colabSamplerFromValue((preset.settings as ColabVideoPresetSettings).colabSampler),
            colabScheduler: colabSchedulerFromValue((preset.settings as ColabVideoPresetSettings).colabScheduler),
          }
          : {
            samplerName: h3SamplerFromValue(
              preset.settings.samplerName,
              module?.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER,
            ),
            scheduler: h3SchedulerFromValue(preset.settings.scheduler),
          }),
        useSnapshotSettings: false,
      };
    });
  }, [activeVideoRegenerationPresets, workflowModules]);

  const selectVideoRegenerationChannel = useCallback((channel: "local" | "colab") => {
    if (!videoRegenerationDraft || videoRegenerationDraft.presetEditor) return;
    if (channel === "colab") {
      if (!colab.enabled || !colab.available) {
        showGlobalNotice(colab.profileStatus?.error || "Colab 渠道当前未连接或未配置");
        return;
      }
      const targetProfile: ColabProfileId = colab.profileStatus?.effectiveProfile ?? (colab.profileDraft || "dasiwa");
      const collection = colab.loadProfilePresets(targetProfile);
      const chosenPreset = collection.presets.find((preset) => preset.id === collection.defaultPresetId)
        ?? collection.presets[0];
      const nextSettings = chosenPreset?.settings ?? colabWorkflowDefaultSettings(targetProfile);
      const allowedStyleLoras = nextSettings.styleLoras
        .filter((slot) => isAllowedColabLoraName(slot.name, activeColabAllowedLoras))
        .map((slot) => ({ ...slot, applyToSecondary: false, applyToSecondPass: false }));
      const rawLora = nextSettings.loraName ?? "";
      const nextLoraName = isAllowedColabLoraName(rawLora, activeColabAllowedLoras)
        ? rawLora
        : (activeColabAllowedLoras[0] ?? "");
      const nextLoraBypassed = nextLoraName.trim()
        ? (nextSettings.loraBypassed ?? false)
        : true;
      setSelectedVideoRegenerationPresetId(chosenPreset?.id ?? "");
      setVideoRegenerationPresetName(chosenPreset?.name ?? "");
      setVideoRegenerationDraft((current) => current && ({
        ...current,
        ...nextSettings,
        colabProfile: targetProfile,
        diffusionModelName: COLAB_PROFILE_MODELS[targetProfile],
        primaryUpscaleFactor: 1,
        primaryAudioSteps: nextSettings.primaryVideoSteps,
        loraName: nextLoraName,
        loraBypassed: nextLoraBypassed,
        secondaryLoraBypassed: true,
        styleLoras: allowedStyleLoras,
        samplerName: undefined,
        scheduler: undefined,
        colabSampler: colabSamplerFromValue((nextSettings as ColabVideoPresetSettings).colabSampler),
        colabScheduler: colabSchedulerFromValue((nextSettings as ColabVideoPresetSettings).colabScheduler),
        useSnapshotSettings: false,
      }));
      return;
    }

    const collection = loadVideoRegenerationPresets(window.localStorage, videoRegenerationSettingsFromValue);
    setVideoRegenerationPresets(collection);
    const wasColabOrigin = videoRegenerationDraft.originalSnapshot.channel === "colab";
    const chosenPreset = collection.presets.find((preset) => preset.id === collection.defaultPresetId)
      ?? (wasColabOrigin ? collection.presets[0] : undefined);
    setSelectedVideoRegenerationPresetId(chosenPreset?.id ?? "");
    setVideoRegenerationPresetName(chosenPreset?.name ?? "");
    const fallbackLocalModule = workflowModules.find((entry) => (
      !entry.deletedAt
      && entry.capability === "video-generation"
      && entry.id !== COLAB_WORKFLOW_MODULE_ID
      && (entry.id === videoRegenerationDraft.originalSnapshot.workflowModuleId
        || entry.id === workflowModuleDefaults["video-generation:reference-to-video"])
    )) ?? workflowModules.find((entry) => !entry.deletedAt && entry.capability === "video-generation");
    const sharedSteps = workflowUsesSharedPrimarySteps(fallbackLocalModule);
    setVideoRegenerationDraft((current) => {
      if (!current) return current;
      const base = chosenPreset?.settings;
      const rawModel = base?.diffusionModelName ?? current.originalSnapshot.diffusionModelName;
      const isColabModel = Object.values(COLAB_PROFILE_MODELS).includes(rawModel);
      const diffusionModelName = isColabModel
        ? (h3DiffusionModelOptions[0] ?? DEFAULT_H3_DIFFUSION_MODEL_NAME)
        : rawModel;
      const primaryVideoSteps = base?.primaryVideoSteps ?? current.originalSnapshot.primaryVideoSteps;
      return {
        ...current,
        colabProfile: undefined,
        colabSampler: undefined,
        colabScheduler: undefined,
        ...(base ?? {}),
        samplerName: h3SamplerFromValue(
          base?.samplerName ?? current.originalSnapshot.samplerName,
          fallbackLocalModule?.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER,
        ),
        scheduler: h3SchedulerFromValue(base?.scheduler ?? current.originalSnapshot.scheduler),
        diffusionModelName,
        primaryResolutionMegapixels: base?.primaryResolutionMegapixels ?? current.originalSnapshot.primaryResolutionMegapixels,
        secondaryResolutionMegapixels: base?.secondaryResolutionMegapixels ?? current.originalSnapshot.secondaryResolutionMegapixels,
        secondarySchedulerSteps: base?.secondarySchedulerSteps ?? current.originalSnapshot.secondarySchedulerSteps,
        loraName: base?.loraName ?? current.originalSnapshot.loraName,
        secondaryLoraName: base?.secondaryLoraName ?? current.originalSnapshot.secondaryLoraName,
        secondaryLoraStrength: base?.secondaryLoraStrength ?? current.originalSnapshot.secondaryLoraStrength,
        loraBypassed: base?.loraBypassed ?? current.originalSnapshot.loraBypassed,
        secondaryLoraBypassed: base?.secondaryLoraBypassed ?? current.originalSnapshot.secondaryLoraBypassed,
        primaryUpscaleFactor: base?.primaryUpscaleFactor ?? current.originalSnapshot.primaryUpscaleFactor,
        primaryVideoSteps,
        primaryAudioSteps: sharedSteps
          ? primaryVideoSteps
          : (base?.primaryAudioSteps ?? current.originalSnapshot.primaryAudioSteps),
        primaryBrightness: base?.primaryBrightness ?? current.originalSnapshot.primaryBrightness,
        primaryContrast: base?.primaryContrast ?? current.originalSnapshot.primaryContrast,
        primarySaturation: base?.primarySaturation ?? current.originalSnapshot.primarySaturation,
        secondaryBrightness: base?.secondaryBrightness ?? current.originalSnapshot.secondaryBrightness,
        secondaryContrast: base?.secondaryContrast ?? current.originalSnapshot.secondaryContrast,
        secondarySaturation: base?.secondarySaturation ?? current.originalSnapshot.secondarySaturation,
        styleLoras: (base?.styleLoras ?? current.originalSnapshot.styleLoras).map((slot) => ({ ...slot })),
        useSnapshotSettings: false,
      };
    });
  }, [activeColabAllowedLoras, colab.available, colab.enabled, colab.loadProfilePresets, colab.profileDraft, colab.profileStatus, h3DiffusionModelOptions, showGlobalNotice, videoRegenerationDraft, workflowModuleDefaults, workflowModules]);

  const saveVideoRegenerationSettings = useCallback((asNew = false) => {
    if (!videoRegenerationDraft) return;
    const settings = videoRegenerationSettingsFromValue(videoRegenerationDraft);
    if (!settings) {
      setNotice("无法保存：请检查参数范围、采样步数和风格 LoRA 设置");
      return;
    }
    const colabProfile = videoRegenerationDraft.colabProfile;
    if (colabProfile) {
      if (!settings.loraBypassed && settings.loraName?.trim() && !isAllowedColabLoraName(settings.loraName, activeColabAllowedLoras)) {
        showGlobalNotice("无法保存：Colab 渠道 1采主 LoRA 仅允许选择本实例启动拉取的 LoRA");
        return;
      }
      if (settings.styleLoras.some((slot) => !slot.bypassed && !isAllowedColabLoraName(slot.name, activeColabAllowedLoras))) {
        showGlobalNotice("无法保存：Colab 渠道风格 LoRA 仅允许选择本实例启动拉取的 LoRA");
        return;
      }
    }
    const targetCollection = colabProfile ? colab.presetsByProfile[colabProfile] : videoRegenerationPresets;
    const id = asNew || !selectedVideoRegenerationPresetId
      ? crypto.randomUUID() : selectedVideoRegenerationPresetId;
    const name = videoRegenerationPresetName.trim() || `预设 ${targetCollection.presets.length + 1}`;
    if (targetCollection.presets.some((entry) => entry.id !== id && entry.name.trim() === name)) {
      showGlobalNotice(`无法保存：预设名称“${name}”已存在，请使用其他名称`);
      return;
    }
    const normalizedSettings: ColabVideoPresetSettings = colabProfile
      ? {
        ...settings,
        diffusionModelName: COLAB_PROFILE_MODELS[colabProfile],
        primaryUpscaleFactor: 1,
        primaryAudioSteps: settings.primaryVideoSteps,
        colabSampler: colabSamplerFromValue(videoRegenerationDraft.colabSampler),
        colabScheduler: colabSchedulerFromValue(videoRegenerationDraft.colabScheduler),
        styleLoras: settings.styleLoras.map((slot) => ({
          ...slot,
          applyToSecondary: false,
          applyToSecondPass: false,
        })),
      }
      : {
        ...settings,
        samplerName: h3SamplerFromValue(videoRegenerationDraft.samplerName),
        scheduler: h3SchedulerFromValue(videoRegenerationDraft.scheduler),
      };
    const preset = { id, name, settings: normalizedSettings };
    const existing = targetCollection.presets.some((entry) => entry.id === id);
    const next = {
      presets: existing
        ? targetCollection.presets.map((entry) => entry.id === id ? preset : entry)
        : [...targetCollection.presets, preset],
      defaultPresetId: targetCollection.presets.length
        ? targetCollection.defaultPresetId : id,
    };
    if (!persistVideoRegenerationPresets(next, colabProfile)) return;
    setSelectedVideoRegenerationPresetId(id);
    setVideoRegenerationPresetName(name);
    showGlobalNotice(
      `保存成功：${colabProfile ? `Colab（${COLAB_PROFILE_LABELS[colabProfile]}）` : ""}预设“${name}”已保存${next.defaultPresetId === id ? (colabProfile ? "，下次使用该 Colab 模型时自动套用" : "，下次 Alt＋重新生成自动套用") : ""}`,
    );
  }, [activeColabAllowedLoras, colab.presetsByProfile, videoRegenerationDraft, selectedVideoRegenerationPresetId, videoRegenerationPresetName, videoRegenerationPresets, persistVideoRegenerationPresets, showGlobalNotice]);

  const setDefaultVideoRegenerationPreset = useCallback(() => {
    const colabProfile = videoRegenerationDraft?.colabProfile;
    const targetCollection = colabProfile ? colab.presetsByProfile[colabProfile] : videoRegenerationPresets;
    if (!targetCollection.presets.some((preset) => preset.id === selectedVideoRegenerationPresetId)) return;
    const defaultPresetId = targetCollection.defaultPresetId === selectedVideoRegenerationPresetId ? "" : selectedVideoRegenerationPresetId;
    if (persistVideoRegenerationPresets({ ...targetCollection, defaultPresetId }, colabProfile)) {
      setNotice(defaultPresetId ? "已设为默认预设，下次 Alt＋重新生成自动套用其已保存参数" : "已取消默认预设，恢复原有排序");
    }
  }, [colab.presetsByProfile, videoRegenerationDraft?.colabProfile, videoRegenerationPresets, selectedVideoRegenerationPresetId, persistVideoRegenerationPresets]);

  const deleteVideoRegenerationPreset = useCallback(() => {
    if (!selectedVideoRegenerationPresetId) return;
    const colabProfile = videoRegenerationDraft?.colabProfile;
    const targetCollection = colabProfile ? colab.presetsByProfile[colabProfile] : videoRegenerationPresets;
    const wasDefault = targetCollection.defaultPresetId === selectedVideoRegenerationPresetId;
    const next = {
      presets: targetCollection.presets.filter((preset) => preset.id !== selectedVideoRegenerationPresetId),
      defaultPresetId: wasDefault ? "" : targetCollection.defaultPresetId,
    };
    if (!persistVideoRegenerationPresets(next, colabProfile)) return;
    setSelectedVideoRegenerationPresetId("");
    setVideoRegenerationPresetName("");
    setNotice(wasDefault ? "默认预设已删除，下次打开使用视频生成快照；可重新指定默认预设" : "预设已删除，当前编辑参数保留");
  }, [colab.presetsByProfile, videoRegenerationDraft?.colabProfile, videoRegenerationPresets, selectedVideoRegenerationPresetId, persistVideoRegenerationPresets]);

  const moveVideoRegenerationPreset = useCallback((id: string, destination: number) => {
    const colabProfile = videoRegenerationDraft?.colabProfile;
    const targetCollection = colabProfile ? colab.presetsByProfile[colabProfile] : videoRegenerationPresets;
    const presets = reorderVideoRegenerationPresets(targetCollection, id, destination);
    if (presets.every((preset, index) => preset.id === targetCollection.presets[index]?.id)) return;
    if (persistVideoRegenerationPresets({ ...targetCollection, presets }, colabProfile)) {
      setNotice("预设顺序已保存");
    }
  }, [colab.presetsByProfile, videoRegenerationDraft?.colabProfile, videoRegenerationPresets, persistVideoRegenerationPresets]);

  useEffect(() => {
    // Blur number inputs before the browser can step them, without blocking page scrolling.
    const preventWheelNumberChanges = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && focused.type === "number") focused.blur();
    };
    window.addEventListener("wheel", preventWheelNumberChanges, { capture: true, passive: true });
    return () => window.removeEventListener("wheel", preventWheelNumberChanges, true);
  }, []);

  const submitConfiguredVideoRegeneration = useCallback(async () => {
    const draft = videoRegenerationDraft;
    if (!draft || draft.presetEditor) return;

    const setNotice = showGlobalNotice;
    if (!videoRegenerationSettingsFromValue(draft)) {
      setNotice("生成参数无效，请检查1采和2采参数范围及采样步数");
      return;
    }
    if (!/^\d+$/.test(draft.seed) || BigInt(draft.seed) > 18446744073709551615n) {
      setNotice("Seed 必须是 0 到 18446744073709551615 之间的整数");
      return;
    }
    const selectedPrompt = draft.promptOptions.find((option) => option.key === draft.selectedPromptKey);
    if (!selectedPrompt || !selectedPrompt.prompt.trim()) {
      setNotice("请选择包含正文的提示词版本");
      return;
    }
    if (!Number.isInteger(draft.durationSeconds) || draft.durationSeconds < 2 || draft.durationSeconds > 15) {
      setNotice("时长必须是 2 到 15 秒之间的整数");
      return;
    }
    if (
      !Number.isFinite(draft.primaryResolutionMegapixels)
      || draft.primaryResolutionMegapixels < 0.2
      || draft.primaryResolutionMegapixels > 2
    ) {
      setNotice("1采分辨率必须在 0.2 到 2.0 MP 之间");
      return;
    }
    if (!Number.isFinite(draft.loraStrength) || draft.loraStrength < 0 || draft.loraStrength > 10) {
      setNotice("1采 LoRA 强度必须在 0.00 到 10.00 之间");
      return;
    }
    if (!Number.isInteger(draft.primaryVideoSteps) || draft.primaryVideoSteps < 1 || draft.primaryVideoSteps > 1000) {
      setNotice("1采 Video Steps 必须是 1 到 1000 的整数");
      return;
    }
    if (
      !Number.isInteger(draft.primaryAudioSteps)
      || draft.primaryAudioSteps < draft.primaryVideoSteps
      || draft.primaryAudioSteps > 1000
    ) {
      setNotice("1采 Audio Steps 必须是整数，且不能小于 Video Steps");
      return;
    }
    const invalidColorValue = [
      draft.primaryBrightness,
      draft.primaryContrast,
      draft.primarySaturation,
    ].some((value) => !Number.isFinite(value) || value < 0 || value > 3);
    if (invalidColorValue) {
      setNotice("亮度、对比度和饱和度必须在 0.00 到 3.00 之间");
      return;
    }
    if (!Number.isFinite(draft.primaryUpscaleFactor) || draft.primaryUpscaleFactor < 1 || draft.primaryUpscaleFactor > 4) {
      setNotice("放大倍率必须在 1.0 到 4.0 之间");
      return;
    }
    const styleLoraError = styleLoraValidationError(draft.styleLoras);
    if (styleLoraError) {
      setNotice(styleLoraError);
      return;
    }
    const isColabSubmission = colab.enabled && Boolean(draft.colabProfile);
    if (isColabSubmission) {
      if (!draft.loraBypassed && draft.loraName.trim() && !isAllowedColabLoraName(draft.loraName, activeColabAllowedLoras)) {
        setNotice("Colab 渠道 1采主 LoRA 仅允许选择本实例启动拉取的 LoRA");
        return;
      }
      if (draft.styleLoras.some((slot) => !slot.bypassed && !isAllowedColabLoraName(slot.name, activeColabAllowedLoras))) {
        setNotice("Colab 渠道风格 LoRA 仅允许选择本实例启动拉取的 LoRA");
        return;
      }
    }
    const resolvedColabModel = draft.colabProfile
      ? COLAB_PROFILE_MODELS[draft.colabProfile]
      : (colab.profileStatus?.diffusionModelName || draft.diffusionModelName);
    const localWorkflowModule = !isColabSubmission
      ? (() => {
        const generatorContent = draft.generatorId
          ? nodesSnapshot.current.find((node) => node.id === draft.generatorId)?.data.record.content
          : undefined;
        const preferredId = draft.originalSnapshot.workflowModuleId !== COLAB_WORKFLOW_MODULE_ID
          ? draft.originalSnapshot.workflowModuleId
          : (typeof generatorContent?.workflowModuleId === "string" && generatorContent.workflowModuleId !== COLAB_WORKFLOW_MODULE_ID
            ? generatorContent.workflowModuleId
            : (workflowModuleDefaults["video-generation:reference-to-video"] ?? ""));
        return workflowModules.find((module) => !module.deletedAt && module.id === preferredId)
          ?? workflowModules.find((module) => !module.deletedAt && module.capability === "video-generation");
      })()
      : undefined;
    const snapshot: GenerationSnapshot = {
      ...draft.originalSnapshot,
      channel: isColabSubmission ? "colab" : "local",
      ...(localWorkflowModule ? { workflowModuleId: localWorkflowModule.id } : {}),
      secondaryResolutionMegapixels: draft.secondaryResolutionMegapixels,
      secondarySchedulerSteps: draft.secondarySchedulerSteps,
      loraName: draft.loraName,
      secondaryLoraName: draft.secondaryLoraName,
      secondaryLoraStrength: draft.secondaryLoraStrength,
      secondaryLoraStrengthRecorded: true,
      loraBypassed: draft.loraBypassed,
      secondaryLoraBypassed: isColabSubmission ? true : draft.secondaryLoraBypassed,
      secondaryBrightness: draft.secondaryBrightness,
      secondaryContrast: draft.secondaryContrast,
      secondarySaturation: draft.secondarySaturation,
      diffusionModelName: isColabSubmission ? resolvedColabModel : draft.diffusionModelName,
      prompt: selectedPrompt.prompt,
      promptInformation: selectedPrompt.information,
      promptNodeId: selectedPrompt.promptNodeId,
      promptNodeTitle: selectedPrompt.promptNodeTitle,
      promptNodeIdSource: selectedPrompt.promptNodeIdSource,
      promptVersionId: selectedPrompt.promptVersionId,
      promptVersionLabel: selectedPrompt.promptVersionLabel,
      referenceSelection: selectedPrompt.referenceSelection,
      durationSeconds: draft.durationSeconds,
      primaryResolutionMegapixels: Math.round(draft.primaryResolutionMegapixels * 10) / 10,
      primaryUpscaleFactor: isColabSubmission ? 1 : Math.round(draft.primaryUpscaleFactor * 10) / 10,
      styleLoras: draft.styleLoras.map((slot) => (
        isColabSubmission ? { ...slot, applyToSecondary: false } : { ...slot }
      )),
      styleLorasRecorded: true,
      loraStrength: Math.round(draft.loraStrength * 100) / 100,
      loraStrengthRecorded: true,
      primaryVideoSteps: draft.primaryVideoSteps,
      primaryAudioSteps: (isColabSubmission || workflowUsesSharedPrimarySteps(localWorkflowModule))
        ? draft.primaryVideoSteps
        : draft.primaryAudioSteps,
      primaryBrightness: Math.round(draft.primaryBrightness * 100) / 100,
      primaryContrast: Math.round(draft.primaryContrast * 100) / 100,
      primarySaturation: Math.round(draft.primarySaturation * 100) / 100,
      refImageSize: draft.refImageSize,
      refImageSizeRecorded: true,
      ...(isColabSubmission ? {
        colabSampler: colabSamplerFromValue(draft.colabSampler),
        colabScheduler: colabSchedulerFromValue(draft.colabScheduler),
        samplerName: undefined,
        scheduler: undefined,
      } : {
        samplerName: h3SamplerFromValue(
          draft.samplerName,
          localWorkflowModule?.defaults.samplerName?.trim() || H3_DEFAULT_SAMPLER,
        ),
        scheduler: h3SchedulerFromValue(draft.scheduler),
        colabSampler: undefined,
        colabScheduler: undefined,
      }),
    };
    setVideoRegenerationDraft(null);
    try {
      if (draft.generatorId) {
        await executeVideoNode(draft.generatorId, undefined, {
          snapshot, seed: draft.seed, placementSourceNodeId: draft.placementSourceNodeId,
          saveSnapshotParameters: true,
        });
      } else {
        await regenerateGeneratedVideo(draft.previewId, snapshot, draft.seed);
      }
    } catch (error) {
      reportError(error);
    }
  }, [activeColabAllowedLoras, colab.enabled, colab.profileStatus, executeVideoNode, regenerateGeneratedVideo, reportError, showGlobalNotice, videoRegenerationDraft, workflowModuleDefaults, workflowModules]);

  const configureSecondarySample = useCallback((previewId: string) => {
    const previewNode = nodesSnapshot.current.find((node) => node.id === previewId);
    if (!previewNode || previewNode.data.record.kind !== "generated-video") {
      setNotice("无法设置2采参数：找不到视频预览节点");
      return;
    }
    const preview = previewNode.data.record;
    if (preview.content.generationPlaceholder === true) {
      setNotice("当前视频仍在生成中");
      return;
    }
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    const sourceGenerator = nodesSnapshot.current.find(
      (node) => node.id === sourceGeneratorId,
    )?.data.record;
    const storedSnapshot = generationSnapshotFromContent(preview.content);
    const fallbackSnapshot = sourceGeneratorId
      ? generationSnapshotForGenerator(sourceGeneratorId)
      : null;
    const baseSnapshot = storedSnapshot ?? fallbackSnapshot;
    if (!baseSnapshot?.prompt.trim()) {
      setNotice("无法设置2采参数：该视频没有完整的历史参数快照");
      return;
    }
    const targetChannel: VideoExecutionChannel = import.meta.env.MODE === "web"
      ? (sourceGenerator?.kind === "video-generation"
        ? videoExecutionChannelFromContent(sourceGenerator.content)
        : baseSnapshot.channel === "colab" ? "colab" : "local")
      : "local";
    if (targetChannel === "colab") {
      setNotice("无法设置2采参数：Colab 渠道仅锁定 1采专用工作流，不支持在 Colab 上执行 2采");
      return;
    }
    const workflowModule = workflowModules.find((module) => (
      !module.deletedAt && module.id === baseSnapshot.workflowModuleId
    ));
    if (!workflowModule) {
      setNotice("无法设置2采参数：该视频使用的工作流方案已缺失");
      return;
    }
    const seed = typeof preview.content.seed === "string" ? preview.content.seed.trim() : "";
    if (!/^\d+$/.test(seed)) {
      setNotice("无法设置2采参数：该视频没有有效的历史 Seed");
      return;
    }
    setSecondarySampleDraft({
      previewId,
      previewTitle: preview.title || "视频预览",
      seed,
      secondaryResolutionMegapixels: sourceGenerator?.kind === "video-generation"
        ? secondaryVideoResolutionFromContent(sourceGenerator.content)
        : baseSnapshot.secondaryResolutionMegapixels,
      secondarySchedulerSteps: sourceGenerator?.kind === "video-generation"
        ? secondarySchedulerStepsFromContent(
          sourceGenerator.content,
          workflowModule.defaults.secondarySchedulerSteps,
        )
        : baseSnapshot.secondarySchedulerSteps,
      secondaryLoraStrength: 0,
      ...videoNodeSecondaryColors(sourceGenerator?.kind === "video-generation" ? sourceGenerator.content : {}, workflowModule.defaults),
      refImageSize: baseSnapshot.refImageSize,
    });
  }, [generationSnapshotForGenerator, workflowModules]);

  const executeSecondarySample = useCallback(async (
    previewId: string,
    overrides?: SecondarySampleOverrides,
    seedOverride?: string,
  ) => {
    const previewNode = nodesSnapshot.current.find((node) => node.id === previewId);
    if (!previewNode || previewNode.data.record.kind !== "generated-video") {
      setNotice("无法2采：找不到视频预览节点");
      return;
    }
    const preview = recordAtCurrentFlowPosition(previewNode);
    const secondarySource = comfyOutputFromContent(preview.content);
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    const sourceGenerator = nodesSnapshot.current.find(
      (node) => node.id === sourceGeneratorId,
    )?.data.record;
    const storedSnapshot = generationSnapshotFromContent(preview.content);
    const fallbackSnapshot = sourceGeneratorId
      ? generationSnapshotForGenerator(sourceGeneratorId)
      : null;
    const baseSnapshot = storedSnapshot ?? fallbackSnapshot;
    const previewSeed = typeof preview.content.seed === "string" ? preview.content.seed : "";
    const requestedSeed = seedOverride ?? previewSeed;
    if (!secondarySource) {
      setNotice("无法2采：当前预览缺少远程视频文件信息");
      return;
    }
    if (!baseSnapshot?.prompt.trim()) {
      setNotice("无法2采：找不到该视频生成时使用的提示词与参考素材参数");
      return;
    }
    if (!requestedSeed) {
      setNotice("无法2采：当前预览缺少生成 seed");
      return;
    }
    const secondaryChannel: VideoExecutionChannel = import.meta.env.MODE === "web"
      ? (sourceGenerator?.kind === "video-generation"
        ? videoExecutionChannelFromContent(sourceGenerator.content)
        : baseSnapshot.channel === "colab" ? "colab" : "local")
      : "local";
    if (secondaryChannel === "colab") {
      const message = "Colab 渠道仅锁定 1采专用工作流，不支持在 Colab 上执行 2采";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    const workflowModule = workflowModules.find((module) => (
      !module.deletedAt && module.id === baseSnapshot.workflowModuleId
    ));
    if (!workflowModule) {
      const message = baseSnapshot.workflowModuleId
        ? "该视频生成时使用的工作流方案已缺失，请先恢复方案"
        : "该视频没有记录工作流方案，无法安全2采";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    const snapshot: GenerationSnapshot = {
      ...baseSnapshot,
      channel: secondaryChannel,
      diffusionModelName: baseSnapshot.diffusionModelName,
      secondaryResolutionMegapixels: sourceGenerator?.kind === "video-generation"
        ? secondaryVideoResolutionFromContent(sourceGenerator.content)
        : baseSnapshot.secondaryResolutionMegapixels,
      secondarySchedulerSteps: sourceGenerator?.kind === "video-generation"
        ? secondarySchedulerStepsFromContent(
          sourceGenerator.content,
          workflowModule.defaults.secondarySchedulerSteps,
        )
        : baseSnapshot.secondarySchedulerSteps,
      ...videoNodeSecondaryColors(sourceGenerator?.kind === "video-generation" ? sourceGenerator.content : {}, workflowModule.defaults),
      secondaryLoraName: sourceGenerator?.kind === "video-generation"
        ? h3SecondaryLoraNameFromContent(sourceGenerator.content)
        : baseSnapshot.secondaryLoraName,
      secondaryLoraStrength: sourceGenerator?.kind === "video-generation"
        ? h3SecondaryLoraStrengthFromContent(sourceGenerator.content)
        : baseSnapshot.secondaryLoraStrength,
      secondaryLoraStrengthRecorded: true,
      secondaryLoraBypassed: sourceGenerator?.kind === "video-generation"
        ? h3SecondaryLoraBypassedFromContent(sourceGenerator.content)
        : baseSnapshot.secondaryLoraBypassed,
      styleLoras: sourceGenerator?.kind === "video-generation" ? h3StyleLorasFromContent(sourceGenerator.content) : baseSnapshot.styleLoras,
      styleLoraName: sourceGenerator?.kind === "video-generation"
        ? h3StyleLoraNameFromContent(sourceGenerator.content)
        : baseSnapshot.styleLoraName,
      styleLoraStrength: sourceGenerator?.kind === "video-generation"
        ? h3StyleLoraStrengthFromContent(sourceGenerator.content)
        : baseSnapshot.styleLoraStrength,
      styleLoraStrengthRecorded: true,
      styleLoraBypassed: sourceGenerator?.kind === "video-generation"
        ? h3StyleLoraBypassedFromContent(sourceGenerator.content)
        : baseSnapshot.styleLoraBypassed,
      styleLoraApplyToSecondary: sourceGenerator?.kind === "video-generation"
        ? h3StyleLoraApplyToSecondaryFromContent(sourceGenerator.content)
        : baseSnapshot.styleLoraApplyToSecondary,
      ...overrides,
      ...(overrides ? { refImageSizeRecorded: true } : {}),
    };
    const sourceStyleUsage = storedSnapshot
      ? styleLoraUsageFromSnapshot({ ...storedSnapshot }, typeof preview.content.sourcePreviewId === "string")
      : { primary: null };
    snapshot.primaryStyleLoras = sourceStyleUsage.primary;
    snapshot.secondaryStyleLoras = usedStyleLoras(snapshot.styleLoras, true);
    snapshot.styleLorasRecorded = true;
    snapshot.styleLoraHasSecondStage = storedSnapshot?.styleLoraHasSecondStage
      ?? Boolean(workflowModule.bindings.livePreviewNodeId);
    if (!snapshot.secondaryLoraBypassed && !snapshot.secondaryLoraName) {
      const message = "请先选择2采 LoRA";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    if (styleLoraValidationError(snapshot.styleLoras)) {
      const message = styleLoraValidationError(snapshot.styleLoras)!;
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    const targetServerUrl = comfyServerUrlForChannel(secondaryChannel);
    const activeLoraCatalogLoaded = h3LoraCatalogLoaded;
    const activeLoraOptions = h3LoraOptions;
    const activeDiffusionCatalogLoaded = h3DiffusionModelCatalogLoaded;
    const activeDiffusionOptions = h3DiffusionModelOptions;
    if (
      activeLoraCatalogLoaded
      && !snapshot.secondaryLoraBypassed
      && !activeLoraOptions.some((lora) => sameH3LoraName(lora, snapshot.secondaryLoraName))
    ) {
      const message = activeLoraOptions.length
        ? "2采使用的 LoRA 已不在 MinimaxH3 目录中，请重新选择"
        : "MinimaxH3 目录中没有可用 LoRA，请添加 LoRA 或开启 Bypass";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    if (
      activeLoraCatalogLoaded
      && snapshot.styleLoras.some((slot) => !slot.bypassed && !activeLoraOptions.some((lora) => sameH3LoraName(lora, slot.name)))
    ) {
      const message = activeLoraOptions.length
        ? "所选风格化 LoRA 已不在 MinimaxH3 目录中，请重新选择"
        : "MinimaxH3 目录中没有可用风格化 LoRA，请添加 LoRA 或开启 Bypass";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    if (
      activeDiffusionCatalogLoaded
      && !activeDiffusionOptions.some((model) => (
        sameH3DiffusionModelName(model, snapshot.diffusionModelName)
      ))
    ) {
      const message = activeDiffusionOptions.length
        ? "2采使用的基础模型已不在 diffusion_models/MinimaxH3 目录中，请重新选择"
        : "diffusion_models/MinimaxH3 目录中没有可用基础模型";
      changeNode(previewId, {
        content: { ...preview.content, status: "invalid", validationMessage: message },
      });
      setNotice(`无法2采：${message}`);
      return;
    }
    const clientId = crypto.randomUUID();
    const taskSubmittedAt = Date.now();
    let placeholder: NodeRecord;
    try {
      placeholder = await createGenerationPlaceholder({
        source: preview,
        clientId,
        snapshot,
        seed: requestedSeed,
        secondary: true,
        sourceGeneratorId,
      });
    } catch (error) {
      reportError(error);
      return;
    }
    ownedComfyClients.current.add(clientId);
    rememberComfyTask({
      clientId,
      nodeId: previewId,
      canvasId: preview.canvasId,
      snapshot,
      startedAt: taskSubmittedAt,
      kind: "secondary",
      sourceGeneratorId,
      placeholderNodeId: placeholder.id,
    });
    cancelledComfyClients.current.delete(clientId);
    registerComfyTask(previewId, clientId);
    changeNode(previewId, {
      content: {
        ...preview.content,
        status: "running",
        executionProgress: null,
        validationMessage: `正在准备当前视频的2采（${snapshot.secondaryResolutionMegapixels.toFixed(1)} MP）…`,
      },
    });
    setNotice("正在上传当前预览并提交2采…");

    let progressSocket: ComfySocket | null = null;
    let preserveComfyTaskRecord = false;
    try {
      progressSocket = await openComfyProgressSocket(clientId, targetServerUrl);
      if (cancelledComfyClients.current.has(clientId)) {
        throw new Error("ComfyUI 2采已取消");
      }
      let executingNodeId = "";
      progressSocket?.addEventListener("message", (event) => {
        if (cancelledComfyClients.current.has(clientId) || typeof event.data !== "string") return;
        try {
          const message = comfyStatusMessage(event.data);
          if (!message || !message.data || typeof message.data !== "object") return;
          const data = message.data as JsonObject;
          const updateProgress = (progress: number | null, validationMessage: string) => {
            const latest = nodesSnapshot.current.find(
              (node) => node.id === previewId,
            )?.data.record ?? preview;
            changeNode(previewId, {
              content: {
                ...latest.content,
                status: "running",
                executionProgress: progress,
                validationMessage,
              },
            });
            updateGenerationPlaceholder(placeholder.id, {
              status: "running",
              executionProgress: progress,
              validationMessage,
            });
          };
          if (message.type === "executing") {
            executingNodeId = typeof data.node === "string" ? data.node : "";
            const stages: Record<string, { progress: number | null; label: string }> = {
              "9002": { progress: null, label: "正在读取选中的预览视频…" },
              "383": { progress: null, label: "正在调整2采画面尺寸…" },
              "386": { progress: null, label: "正在编码2采画面…" },
              "388": { progress: null, label: "正在编码视频音频…" },
              "390": { progress: null, label: "正在组合2采视频与音频…" },
              "363": { progress: null, label: "正在准备提示词与参考条件…" },
              "391": { progress: 8, label: "正在准备2采采样参数…" },
              "393": { progress: 8, label: "正在准备2采引导条件…" },
              "387": { progress: 10, label: "正在加载2采模型并准备采样…" },
              "395": { progress: 92, label: "采样完成，正在解码视频…" },
              "403": { progress: 95, label: "正在处理2采画面…" },
              "9000": { progress: 97, label: "正在合成2采视频…" },
              "9001": { progress: 99, label: "正在保存2采视频…" },
              "9300": { progress: null, label: "正在读取选中的预览视频…" },
              "9383": { progress: null, label: "正在调整2采画面尺寸…" },
              "9386": { progress: null, label: "正在编码2采画面…" },
              "9388": { progress: null, label: "正在编码视频音频…" },
              "9390": { progress: null, label: "正在组合2采视频与音频…" },
              "9391": { progress: 8, label: "正在准备2采采样参数…" },
              "9393": { progress: 8, label: "正在准备2采引导条件…" },
              "9387": { progress: 10, label: "正在加载2采模型并准备采样…" },
              "9395": { progress: 92, label: "采样完成，正在解码视频…" },
              "9403": { progress: 95, label: "正在处理2采画面…" },
            };
            const stage = stages[executingNodeId];
            if (stage) updateProgress(stage.progress, stage.label);
            return;
          }
          if (message.type !== "progress") return;
          const progressNodeId = typeof data.node === "string" ? data.node : executingNodeId;
          if (progressNodeId !== "387" && progressNodeId !== "9387") return;
          const value = typeof data.value === "number" ? data.value : null;
          const maximum = typeof data.max === "number" ? data.max : null;
          if (value === null || maximum === null || maximum <= 0) return;
          const progress = Math.max(10, Math.min(90, 10 + (value / maximum) * 80));
          updateProgress(progress, `正在2采采样：${value}/${maximum}`);
        } catch {
          // ComfyUI binary preview frames are intentionally ignored.
        }
      });
      const result = await invoke<ComfySubmitResult>("submit_comfyui_workflow", {
        onSubmitted: new Channel<null>(),
        input: {
          serverUrl: targetServerUrl,
          workflowModuleId: snapshot.workflowModuleId,
          workflowPath: h3WorkflowPathRef.current,
          inputRootPath: comfyInputRootRef.current,
          clientId,
          prompt: snapshot.prompt,
          seedMode: "fixed",
          seed: requestedSeed,
          durationSeconds: snapshot.durationSeconds,
          aspectRatio: snapshot.aspectRatio,
          primaryResolutionMegapixels: snapshot.primaryResolutionMegapixels,
          secondaryResolutionMegapixels: snapshot.secondaryResolutionMegapixels,
          primaryVideoSteps: snapshot.primaryVideoSteps,
          primaryAudioSteps: snapshot.primaryAudioSteps,
          secondarySchedulerSteps: snapshot.secondarySchedulerSteps,
          primaryUpscaleFactor: snapshot.primaryUpscaleFactor,
          primaryBrightness: snapshot.primaryBrightness,
          primaryContrast: snapshot.primaryContrast,
          primarySaturation: snapshot.primarySaturation,
          secondaryBrightness: snapshot.secondaryBrightness,
          secondaryContrast: snapshot.secondaryContrast,
          secondarySaturation: snapshot.secondarySaturation,
          secondarySamplingEnabled: true,
          diffusionModelName: snapshot.diffusionModelName,
          loraName: snapshot.loraName,
          loraStrength: snapshot.loraStrength,
          loraBypassed: snapshot.loraBypassed,
          secondaryLoraName: snapshot.secondaryLoraName,
          secondaryLoraStrength: snapshot.secondaryLoraStrength,
          secondaryLoraBypassed: snapshot.secondaryLoraBypassed,
          styleLoras: snapshot.styleLoras,
          styleLoraName: snapshot.styleLoraName,
          styleLoraStrength: snapshot.styleLoraStrength,
          styleLoraBypassed: snapshot.styleLoraBypassed,
          styleLoraApplyToSecondary: snapshot.styleLoraApplyToSecondary,
          refImageSize: snapshot.refImageSize,
          strictPromptTags: snapshot.strictPromptTags,
          imagePaths: snapshot.imagePaths,
          imageRoles: snapshot.imageRoles,
          audioPaths: snapshot.audioPaths,
          videoPaths: snapshot.videoPaths,
          secondarySource,
          ...(typeof preview.content.assetPath === "string"
            && preview.content.assetPath.trim()
            && (
              preview.content.assetPath.startsWith("sucanvas://colab-outputs/")
              || preview.content.comfyChannel === "colab"
            )
            ? { secondarySourcePath: preview.content.assetPath.trim() }
            : {}),
        },
      });
      if (!result.outputs.length) throw new Error("ComfyUI 2采没有返回视频输出");
      if (cancelledComfyClients.current.has(clientId)) return;
      const generationElapsedSeconds = validExecutionElapsedSeconds(result.executionElapsedSeconds);

      const previewWidth = generatedVideoPreviewWidthForRatio(videoAspectRatioValue(snapshot.aspectRatio));
      const previewHeight = generatedPreviewHeightForAspectRatio(snapshot.aspectRatio);
      const placementRecords = nodesSnapshot.current.map(recordAtCurrentFlowPosition);
      const createdNodes: CanvasFlowNode[] = [];
      const createdEdges: Edge[] = [];
      for (const [index, output] of result.outputs.entries()) {
        const title = result.outputs.length > 1 ? `2采预览 ${index + 1}` : "2采预览";
        const outputContent: JsonObject = {
          videoUrl: output.url,
          ...(output.assetPath ? { assetPath: output.assetPath } : {}),
          originalName: output.filename,
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
          seed: result.seed,
          comfyPromptId: result.promptId,
          comfyServerUrl: targetServerUrl,
          sourceGeneratorId,
          sourcePreviewId: previewId,
          outputIndex: index,
          aspectRatio: videoAspectRatioValue(snapshot.aspectRatio),
          generationSnapshot: snapshot,
          hasBeenPlayed: false,
          ...(generationElapsedSeconds === null ? {} : { generationElapsedSeconds }),
        };
        if (index === 0) {
          const completedPlaceholder = await completeGenerationPlaceholder(
            placeholder.id,
            title,
            outputContent,
          );
          if (completedPlaceholder) {
            placementRecords.push(completedPlaceholder);
            continue;
          }
        }
        const position = generatedPreviewPosition(
          preview,
          placementRecords,
          previewWidth,
          previewHeight,
        );
        const previewResult = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: preview.canvasId,
            kind: "generated-video",
            title,
            content: outputContent,
            source: "comfyui",
            requestId: comfyPreviewRequestId(preview.canvasId, previewId, result.promptId, index),
            x: position.x,
            y: position.y,
            width: previewWidth,
            height: previewHeight,
          },
        });
        placementRecords.push(previewResult.node);
        const flowNode = makeFlowNodeRef.current?.(previewResult.node);
        if (flowNode) createdNodes.push(flowNode);
        const edgeRecord = await invoke<EdgeRecord>("create_edge", {
          input: {
            canvasId: preview.canvasId,
            sourceNodeId: previewId,
            targetNodeId: previewResult.node.id,
            kind: "secondary-output",
            metadata: {
              seed: result.seed,
              promptId: result.promptId,
              outputIndex: index,
              secondaryResolutionMegapixels: snapshot.secondaryResolutionMegapixels,
            },
          },
        });
        createdEdges.push(toFlowEdge(edgeRecord));
      }
      if (createdNodes.length) setNodes((current) => appendUniqueById(current, createdNodes));
      if (createdEdges.length) setEdges((current) => appendUniqueById(current, createdEdges));

      const latest = nodesSnapshot.current.find(
        (node) => node.id === previewId,
      )?.data.record ?? preview;
      changeNode(previewId, {
        content: {
          ...latest.content,
          status: "idle",
          executionProgress: null,
          validationMessage: "",
          generationSnapshot: snapshot,
        },
      });
      setNotice(result.cleanupWarning
        ? `2采完成，但输入缓存清理失败：${result.cleanupWarning}`
        : `2采完成：已创建 ${result.outputs.length} 个新预览节点`);
    } catch (error) {
      const latest = nodesSnapshot.current.find(
        (node) => node.id === previewId,
      )?.data.record ?? preview;
      if (cancelledComfyClients.current.has(clientId)) {
        changeNode(previewId, {
          content: {
            ...latest.content,
            status: "cancelled",
            executionProgress: null,
            validationMessage: "已取消 ComfyUI 2采",
          },
        });
        try {
          await finalizeGenerationPlaceholder(placeholder, {
            status: "cancelled",
            executionProgress: null,
            validationMessage: "已取消 ComfyUI 2采",
          });
        } catch (error) {
          preserveComfyTaskRecord = true;
          reportError(error);
        }
        setNotice("已取消 ComfyUI 2采");
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      changeNode(previewId, {
        content: {
          ...latest.content,
          status: "invalid",
          executionProgress: null,
          validationMessage: `2采失败：${message}`,
        },
      });
      try {
        await finalizeGenerationPlaceholder(placeholder, {
          status: "invalid",
          executionProgress: null,
          validationMessage: `2采失败：${message}`,
        });
      } catch (placeholderError) {
        preserveComfyTaskRecord = true;
        reportError(placeholderError);
      }
      reportError(error);
    } finally {
      progressSocket?.close();
      cancelledComfyClients.current.delete(clientId);
      ownedComfyClients.current.delete(clientId);
      if (!preserveComfyTaskRecord) forgetComfyTask(clientId);
      unregisterComfyTask(previewId, clientId);
    }
  }, [changeNode, comfyServerUrlForChannel, completeGenerationPlaceholder, createGenerationPlaceholder, finalizeGenerationPlaceholder, forgetComfyTask, generatedPreviewHeightForAspectRatio, generationSnapshotForGenerator, h3DiffusionModelCatalogLoaded, h3DiffusionModelOptions, h3LoraCatalogLoaded, h3LoraOptions, registerComfyTask, rememberComfyTask, reportError, setEdges, setNodes, unregisterComfyTask, updateGenerationPlaceholder, workflowModules]);

  const submitConfiguredSecondarySample = useCallback(async () => {
    const draft = secondarySampleDraft;
    if (!draft) return;
    if (!/^\d+$/.test(draft.seed) || BigInt(draft.seed) > 18446744073709551615n) {
      setNotice("Seed 必须是 0 到 18446744073709551615 之间的整数");
      return;
    }
    if (
      !Number.isFinite(draft.secondaryResolutionMegapixels)
      || draft.secondaryResolutionMegapixels < 0.2
      || draft.secondaryResolutionMegapixels > 2
    ) {
      setNotice("2采分辨率必须在 0.2 到 2.0 MP 之间");
      return;
    }
    if (
      !Number.isFinite(draft.secondaryLoraStrength)
      || draft.secondaryLoraStrength < 0
      || draft.secondaryLoraStrength > 10
    ) {
      setNotice("2采 LoRA 强度必须在 0.00 到 10.00 之间");
      return;
    }
    if (
      !Number.isInteger(draft.secondarySchedulerSteps)
      || draft.secondarySchedulerSteps < 1
      || draft.secondarySchedulerSteps > 10000
    ) {
      setNotice("2采 Scheduler Steps 必须是 1 到 10000 的整数");
      return;
    }
    const invalidColorValue = [
      draft.secondaryBrightness,
      draft.secondaryContrast,
      draft.secondarySaturation,
    ].some((value) => !Number.isFinite(value) || value < 0 || value > 3);
    if (invalidColorValue) {
      setNotice("2采亮度、对比度和饱和度必须在 0.00 到 3.00 之间");
      return;
    }
    const secondaryLoraStrength = Math.round(draft.secondaryLoraStrength * 100) / 100;
    const overrides: SecondarySampleOverrides = {
      secondaryResolutionMegapixels: Math.round(draft.secondaryResolutionMegapixels * 10) / 10,
      secondaryLoraStrength,
      secondarySchedulerSteps: draft.secondarySchedulerSteps,
      secondaryBrightness: Math.round(draft.secondaryBrightness * 100) / 100,
      secondaryContrast: Math.round(draft.secondaryContrast * 100) / 100,
      secondarySaturation: Math.round(draft.secondarySaturation * 100) / 100,
      secondaryLoraBypassed: secondaryLoraStrength === 0,
      refImageSize: draft.refImageSize,
    };
    setSecondarySampleDraft(null);
    await executeSecondarySample(draft.previewId, overrides, draft.seed);
  }, [executeSecondarySample, secondarySampleDraft]);

  const videoUpscaleDependencies = useMemo(() => ({
    nodesSnapshot, modules: workflowModules, defaults: workflowModuleDefaults, visibleIds: workflowModuleVisibleIds,
    setDefaults: setWorkflowModuleDefaults, serverUrl: comfyUiServerUrlRef, inputRoot: comfyInputRootRef,
    ownedClients: ownedComfyClients, cancelledClients: cancelledComfyClients,
    register: registerComfyTask, unregister: unregisterComfyTask, remember: rememberComfyTask, forget: forgetComfyTask,
    changeNode, updatePlaceholder: updateGenerationPlaceholder, createPlaceholder: createGenerationPlaceholder,
    completePlaceholder: completeGenerationPlaceholder, finalizePlaceholder: finalizeGenerationPlaceholder,
    notice: showGlobalNotice, reportError,
  }), [workflowModules, workflowModuleDefaults, workflowModuleVisibleIds, registerComfyTask, unregisterComfyTask, rememberComfyTask, forgetComfyTask, changeNode, updateGenerationPlaceholder, createGenerationPlaceholder, completeGenerationPlaceholder, finalizeGenerationPlaceholder, showGlobalNotice, reportError]);
  const videoUpscale = useVideoUpscale(videoUpscaleDependencies);

  const cancelVideoExecution = useCallback(async (targetId: string) => {
    const clientIds = [...(runningComfyClients.current.get(targetId) ?? [])];
    const clientId = clientIds.find(
      (candidate) => !cancelledComfyClients.current.has(candidate),
    );
    const target = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record;
    if (!clientId && target && typeof target.content.externalJobId === "string" && target.content.externalJobId) {
      try {
        await externalProviders.cancelVideo(target.content.externalJobId);
        setNotice("已请求取消外部平台视频任务");
      } catch (error) {
        reportError(error);
      }
      return;
    }
    if (!clientId || !target) {
      setNotice("当前没有可取消的 ComfyUI 任务");
      return;
    }
    const persistedTask = persistedComfyTasks.current.find(
      (task) => task.clientId === clientId,
    );
    const cancelChannel: VideoExecutionChannel = persistedTask?.snapshot.channel
      ?? (target.kind === "video-generation"
        ? videoExecutionChannelFromContent(target.content)
        : generationSnapshotFromContent(target.content)?.channel ?? "local");
    const taskLabel = persistedTask && isImageComfyTask(persistedTask)
      ? persistedTask.kind === "image-upscale" ? "图片放大" : "图片生成"
      : persistedTask?.kind === "video-upscale" ? "视频超分" : persistedTask && isSecondaryComfyTask(persistedTask) ? "2采" : "生成";
    cancelledComfyClients.current.add(clientId);
    changeNode(targetId, {
      content: {
        ...target.content,
        status: "cancelling",
        validationMessage: clientIds.length > 1
          ? `正在取消最早提交的任务，之后还剩 ${clientIds.length - 1} 个…`
          : `正在取消 ComfyUI ${taskLabel}…`,
      },
    });
    updateGenerationPlaceholder(persistedTask?.placeholderNodeId, {
      status: "cancelling",
      validationMessage: `正在取消 ComfyUI ${taskLabel}…`,
    });
    setNotice(clientIds.length > 1
      ? `正在取消最早提交的任务，之后还剩 ${clientIds.length - 1} 个…`
      : `正在取消 ComfyUI ${taskLabel}…`);

    try {
      const cleanupWarning = await invoke<string | null>("cancel_comfyui_workflow", {
        serverUrl: comfyServerUrlForChannel(cancelChannel),
        clientId,
      });
      forgetComfyTask(clientId);
      unregisterComfyTask(targetId, clientId);
      if (!ownedComfyClients.current.has(clientId)) {
        cancelledComfyClients.current.delete(clientId);
      }
      const remainingTaskCount = [...(runningComfyClients.current.get(targetId) ?? [])]
        .filter((candidate) => candidate !== clientId)
        .length;
      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      changeNode(targetId, {
        content: {
          ...latest.content,
          status: remainingTaskCount ? "running" : "cancelled",
          executionProgress: null,
          validationMessage: remainingTaskCount
            ? `已取消最早提交的任务，仍有 ${remainingTaskCount} 个任务`
            : `已取消 ComfyUI ${taskLabel}`,
        },
      });
      const cancellationWarnings: string[] = [];
      if (cleanupWarning) cancellationWarnings.push(`输入缓存清理失败：${cleanupWarning}`);
      try {
        await removeGenerationPlaceholder(persistedTask?.placeholderNodeId);
      } catch (placeholderError) {
        const placeholderMessage = placeholderError instanceof Error
          ? placeholderError.message
          : String(placeholderError);
        cancellationWarnings.push(`占位框移除失败：${placeholderMessage}`);
        updateGenerationPlaceholder(persistedTask?.placeholderNodeId, {
          status: "cancelled",
          executionProgress: null,
          validationMessage: `已取消 ComfyUI ${taskLabel}`,
        });
      }
      setNotice(cancellationWarnings.length
        ? `${taskLabel}已取消，但${cancellationWarnings.join("；")}`
        : remainingTaskCount
          ? `已取消最早提交的任务，仍有 ${remainingTaskCount} 个任务`
          : `已取消 ComfyUI ${taskLabel}`);
    } catch (error) {
      cancelledComfyClients.current.delete(clientId);
      const message = error instanceof Error ? error.message : String(error);
      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      changeNode(targetId, {
        content: {
          ...latest.content,
          status: "running",
          executionProgress: null,
          validationMessage: `取消${taskLabel}失败：${message}`,
        },
      });
      updateGenerationPlaceholder(persistedTask?.placeholderNodeId, {
        status: "running",
        executionProgress: null,
        validationMessage: `取消${taskLabel}失败：${message}`,
      });
      reportError(error);
    }
  }, [changeNode, comfyServerUrlForChannel, forgetComfyTask, removeGenerationPlaceholder, reportError, unregisterComfyTask, updateGenerationPlaceholder]);

  const disconnectEdge = useCallback(async (
    edgeId: string,
    successMessage = "连线已断开",
  ) => {
    const inputEdge = edgesSnapshot.current.find((edge) => edge.id === edgeId);
    if (!inputEdge) {
      setNotice("该连线已经断开");
      return;
    }
    if (protectedGenerationEdgeIds.has(inputEdge.id)) {
      setNotice("生成节点与其输出预览之间的来源连线不可移除");
      return;
    }

    try {
      await invoke("delete_edge", { id: inputEdge.id });
      setEdges((current) => current.filter((edge) => edge.id !== inputEdge.id));

      const target = nodesSnapshot.current.find(
        (node) => node.id === inputEdge.target,
      )?.data.record;
      if (target?.kind === "video-generation" || target?.kind === "image-generation") {
        const mediaInputOrder = Array.isArray(target.content.mediaInputOrder)
          ? target.content.mediaInputOrder.filter((inputId) => inputId !== inputEdge.source)
          : [];
        const textInputOrder = Array.isArray(target.content.textInputOrder)
          ? target.content.textInputOrder.filter((inputId) => inputId !== inputEdge.source)
          : [];
        const frameRoles = target.content.frameRoles
          && typeof target.content.frameRoles === "object"
          && !Array.isArray(target.content.frameRoles)
          ? { ...(target.content.frameRoles as Record<string, unknown>) }
          : {};
        delete frameRoles[inputEdge.source];
        changeNode(inputEdge.target, {
          content: {
            ...target.content,
            mediaInputOrder,
            textInputOrder,
            frameRoles,
            ...(target.kind === "image-generation" ? {
              activeTextInputId: target.content.activeTextInputId === inputEdge.source
                ? ""
                : target.content.activeTextInputId,
            } : {}),
            status: "idle",
            validationMessage: "",
          },
        });
      }
      setNotice(successMessage);
    } catch (error) {
      reportError(error);
    }
  }, [changeNode, protectedGenerationEdgeIds, reportError, setEdges]);

  const handleEdgesChange = useCallback((changes: Parameters<typeof onEdgesChange>[0]) => {
    const removals = changes.filter((change) => change.type === "remove");
    const nonRemovalChanges = changes.filter((change) => change.type !== "remove");
    if (nonRemovalChanges.length) onEdgesChange(nonRemovalChanges);

    // React Flow only removes an edge from its local state. Persist removals through
    // the same path as the edge disconnect action so canvas state cannot diverge
    // from the database. Ownership edges are rejected by disconnectEdge.
    removals.forEach((change) => {
      void disconnectEdge(change.id);
    });
  }, [disconnectEdge, onEdgesChange]);

  const removeInputFromVideoNode = useCallback(async (targetId: string, sourceId: string) => {
    const inputEdge = edgesSnapshot.current.find(
      (edge) => edge.source === sourceId && edge.target === targetId,
    );
    if (!inputEdge) {
      setNotice("该输入已经不在视频节点中");
      return;
    }
    await disconnectEdge(inputEdge.id, "输入已从视频节点移除");
  }, [disconnectEdge]);

  const activateTextInput = useCallback((targetId: string, sourceId: string) => {
    const target = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record;
    const source = nodesSnapshot.current.find((node) => node.id === sourceId)?.data.record;
    const isConnected = edgesSnapshot.current.some(
      (edge) => edge.source === sourceId && edge.target === targetId,
    );
    if ((target?.kind !== "video-generation" && target?.kind !== "image-generation") || source?.kind !== "text" || !isConnected) return;
    setRelationAnchorId(sourceId);
    if (target.content.activeTextInputId === sourceId) return;
    changeNode(targetId, {
      content: {
        ...target.content,
        activeTextInputId: sourceId,
        status: "idle",
        validationMessage: "",
      },
    });
    setNotice(`已切换当前${target.kind === "image-generation" ? "正向提示词" : "文本"}：${source.title || "未命名文本"}`);
  }, [changeNode]);

  const locateGeneratedVideoPrompt = useCallback((
    previewId: string,
    target: "prompt" | "generator" = "prompt",
  ) => {
    const previewNode = nodesSnapshot.current.find(
      (node) => node.id === previewId && node.data.record.kind === "generated-video",
    );
    const preview = previewNode?.data.record;
    if (!preview) {
      setNotice("无法定位：找不到当前视频预览节点");
      return;
    }
    if (target === "generator") {
      const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
        ? preview.content.sourceGeneratorId
        : "";
      const generatorNode = sourceGeneratorId
        ? nodesSnapshot.current.find((node) => (
          node.id === sourceGeneratorId && node.data.record.kind === "video-generation"
        ))
        : undefined;
      if (!generatorNode) {
        setNotice(sourceGeneratorId
          ? "无法定位：关联的视频生成节点已被删除"
          : "无法定位：该视频没有记录关联的视频生成节点");
        return;
      }
      const width = generatorNode.width ?? generatorNode.data.record.width ?? 360;
      const height = generatorNode.height ?? generatorNode.data.record.height ?? VIDEO_NODE_BASE_HEIGHT;
      setRelationAnchorId(null);
      flowStore.setState({ nodesSelectionActive: false });
      setNodes((current) => current.map((node) => ({
        ...node,
        selected: node.id === generatorNode.id,
      })));
      void setCenter(
        generatorNode.position.x + width / 2,
        generatorNode.position.y + height / 2,
        { zoom: 1, duration: 350 },
      );
      setNotice(`已定位视频生成节点：${generatorNode.data.record.title || "视频生成"}`);
      return;
    }
    const snapshot = preview ? generationSnapshotFromContent(preview.content) : null;
    if (!snapshot) {
      setNotice("无法定位：该视频没有保存生成提示词信息");
      return;
    }

    let promptNode = snapshot.promptNodeId
      ? nodesSnapshot.current.find((node) => (
        node.id === snapshot.promptNodeId && node.data.record.kind === "text"
      ))
      : undefined;
    if (!promptNode && !snapshot.promptNodeId) {
      const exactMatches = nodesSnapshot.current.filter((node) => (
        node.data.record.kind === "text"
        && textFromContent(node.data.record.content) === snapshot.prompt
      ));
      if (exactMatches.length === 1) promptNode = exactMatches[0];
    }
    if (!promptNode) {
      setNotice(snapshot.promptNodeId
        ? "无法定位：该视频使用的提示词文本框已被删除"
        : "无法定位：没有找到唯一匹配的提示词文本框");
      return;
    }

    const width = promptNode.width ?? promptNode.data.record.width ?? 320;
    const height = promptNode.height ?? promptNode.data.record.height ?? 240;
    setRelationAnchorId(promptNode.id);
    flowStore.setState({ nodesSelectionActive: false });
    setNodes((current) => current.map((node) => ({
      ...node,
      selected: node.id === promptNode.id,
    })));
    void setCenter(
      promptNode.position.x + width / 2,
      promptNode.position.y + height / 2,
      { zoom: 1, duration: 350 },
    );
    setNotice(`已定位提示词：${promptNode.data.record.title || "未命名文本"}`);
  }, [flowStore, setCenter, setNodes]);

  const locateGeneratedImageOrigin = useCallback((
    previewId: string,
    target: "prompt" | "generator" = "prompt",
  ) => {
    const previewNode = nodesSnapshot.current.find(
      (node) => node.id === previewId && node.data.record.kind === "generated-image",
    );
    const preview = previewNode?.data.record;
    if (!preview) {
      setNotice("无法定位：找不到当前图片预览节点");
      return;
    }
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    if (target === "generator") {
      const generator = sourceGeneratorId
        ? nodesSnapshot.current.find((node) => (
          node.id === sourceGeneratorId && node.data.record.kind === "image-generation"
        ))
        : undefined;
      if (!generator) {
        setNotice(sourceGeneratorId
          ? "无法定位：关联的图片生成节点已被删除"
          : "无法定位：该图片没有记录关联的图片生成节点");
        return;
      }
      const width = generator.width ?? generator.data.record.width ?? 420;
      const height = generator.height ?? generator.data.record.height ?? 624;
      setRelationAnchorId(null);
      flowStore.setState({ nodesSelectionActive: false });
      setNodes((current) => current.map((node) => ({ ...node, selected: node.id === generator.id })));
      void setCenter(generator.position.x + width / 2, generator.position.y + height / 2, {
        zoom: 1,
        duration: 350,
      });
      setNotice(`已定位图片生成节点：${generator.data.record.title || "图片生成"}`);
      return;
    }
    const promptSourceNodeId = typeof preview.content.promptSourceNodeId === "string"
      ? preview.content.promptSourceNodeId
      : "";
    const promptNode = promptSourceNodeId
      ? nodesSnapshot.current.find((node) => node.id === promptSourceNodeId && node.data.record.kind === "text")
      : undefined;
    if (!promptNode) {
      setNotice(promptSourceNodeId
        ? "无法定位：该图片使用的提示词文本节点已被删除"
        : "无法定位：该图片没有记录提示词文本节点");
      return;
    }
    const width = promptNode.width ?? promptNode.data.record.width ?? 320;
    const height = promptNode.height ?? promptNode.data.record.height ?? 240;
    setRelationAnchorId(promptNode.id);
    flowStore.setState({ nodesSelectionActive: false });
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === promptNode.id })));
    void setCenter(promptNode.position.x + width / 2, promptNode.position.y + height / 2, {
      zoom: 1,
      duration: 350,
    });
    setNotice(`已定位提示词：${promptNode.data.record.title || "未命名文本"}`);
  }, [flowStore, setCenter, setNodes]);

  // Alt on a generator's start button (CANVAS-038): move to its latest result like the locate actions above,
  // but keep the current zoom. Nothing is submitted.
  const jumpToLatestGeneratedResult = useCallback((generatorId: string) => {
    const generator = nodesSnapshot.current.find((node) => node.id === generatorId)?.data.record;
    const latest = generator
      ? latestGeneratorResult(generator, nodesSnapshot.current.map((node) => node.data.record))
      : null;
    const target = latest ? nodesSnapshot.current.find((node) => node.id === latest.id) : undefined;
    if (!target) {
      showGlobalNotice("还没有生成内容");
      return;
    }
    const width = target.width ?? target.data.record.width;
    const height = target.height ?? target.data.record.height;
    setRelationAnchorId(null);
    flowStore.setState({ nodesSelectionActive: false });
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === target.id })));
    void setCenter(target.position.x + width / 2, target.position.y + height / 2, {
      zoom: getViewport().zoom,
      duration: 350,
    });
    setNotice(`已定位最新生成内容：${target.data.record.title || "生成结果"}`);
  }, [flowStore, getViewport, setCenter, setNodes, showGlobalNotice]);

  const copyNodesToClipboard = useCallback((nodeIds: string[]) => {
    const copiedIds = new Set(nodeIds);
    const copiedNodes = nodesSnapshot.current
      .filter((node) => copiedIds.has(node.id))
      .map((node) => ({
        ...recordAtCurrentFlowPosition(node),
        content: structuredClone(node.data.record.content),
      }));
    if (!copiedNodes.length) return;

    const copiedVideoIds = new Set(
      copiedNodes
        .filter((node) => node.kind === "video-generation")
        .map((node) => node.id),
    );
    const videoInputEdges = edgesSnapshot.current
      .filter((edge) => {
        if (copiedVideoIds.has(edge.target)) return true;
        const kind = (edge.data as CanvasEdgeData | undefined)?.record?.kind;
        return copiedIds.has(edge.target)
          && (kind === "content-derivation" || kind === "scene-branch");
      })
      .map((edge): NodeClipboardEdge => {
        const edgeRecord = (edge.data as { record?: EdgeRecord } | undefined)?.record;
        return {
          sourceId: edge.source,
          targetId: edge.target,
          kind: edgeRecord?.kind ?? "input",
          metadata: edgeRecord?.metadata
            ? structuredClone(edgeRecord.metadata)
            : {},
        };
      });

    nodeClipboard.current = {
      nodes: copiedNodes,
      videoInputEdges,
      sourceCanvasId: copiedNodes[0].canvasId,
      sourceOwnership: activeCanvasRecordRef.current,
      pasteCount: 0,
    };
    setNotice(
      copiedNodes.length === 1
        ? `已复制节点“${copiedNodes[0].title || "未命名节点"}”`
        : `已复制 ${copiedNodes.length} 个节点`,
    );
  }, []);

  const resizeImageNode = useCallback(async (nodeId: string, maxEdge: number) => {
    const sourceNode = nodesSnapshot.current.find((node) => node.id === nodeId);
    const source = sourceNode ? recordAtCurrentFlowPosition(sourceNode) : null;
    if (!source || source.kind !== "image") {
      throw new Error("找不到需要 Resize 的原图片节点");
    }
    const currentProjectId = activeProjectIdRef.current;
    if (!currentProjectId || source.canvasId !== currentProjectId) {
      throw new Error("原图片不在当前项目中");
    }
    const sourcePath = typeof source.content.assetPath === "string"
      ? source.content.assetPath.trim()
      : "";
    if (!sourcePath) throw new Error("原图片文件路径为空");
    const originalName = typeof source.content.originalName === "string"
      ? source.content.originalName
      : source.title;
    const position = {
      x: snapCanvasCoordinate(source.x + source.width + CANVAS_GRID_SIZE * 2),
      y: snapCanvasCoordinate(source.y),
    };

    try {
      const result = await invoke<ResizeImageResult>("resize_image", {
        sourceNodeId: source.id,
        sourcePath,
        originalName,
        canvasId: currentProjectId,
        maxEdge,
        x: position.x,
        y: position.y,
        width: source.width,
        height: source.height,
      });
      const resizedNode = makeFlowNodeRef.current?.(result.node);
      if (!resizedNode) throw new Error("Resize 图片节点尚未初始化");
      setNodes((current) => [...current, resizedNode]);
      setEdges((current) => [...current, toFlowEdge(result.edge)]);
      const resizedWidth = Number(result.node.content.naturalWidth);
      const resizedHeight = Number(result.node.content.naturalHeight);
      setNotice(
        Number.isFinite(resizedWidth) && Number.isFinite(resizedHeight)
          ? `Resize 完成：${resizedWidth} × ${resizedHeight}`
          : "Resize 图片已生成并连接到原图",
      );
    } catch (error) {
      reportError(error);
      throw error;
    }
  }, [reportError, setEdges, setNodes]);

  const makeFlowNode = useCallback(
    (record: NodeRecord, matched = true): CanvasFlowNode => {
      const livePreview = liveComfyPreviews.current.get(record.id);
      return {
        id: record.id,
        type: "canvasNode",
        position: { x: record.x, y: record.y },
        width: record.width,
        height: record.height,
        style: { width: record.width, height: record.height },
        data: {
          record,
          matched,
          relationHighlighted: false,
          relationPromptVersionLabel: "",
          activeTaskCount: activeComfyTaskCounts[record.id] ?? 0,
          inputCount: 0,
          outputCount: 0,
          contentParents: [],
          mediaInputs: [],
          textInputCount: 0,
          textInputs: [],
          promptNodeTitle: "",
          videoRegenerationPresets,
          h3LoraOptions,
          h3DiffusionModelOptions,
          h3SamplerOptions,
          h3SchedulerOptions,
          colab: colab.nodeContext,
          externalProviders: externalProviders.nodeContext,
          workflowPackages,
          workflowChoices,
          workflowChoicesVersion,
          workflowModules,
          workflowModuleDefaults,
          workflowModuleVisibleIds,
          ...(livePreview
            ? {
              liveComfyPreviewUrl: livePreview.url,
              liveComfyPreviewMimeType: livePreview.mimeType,
            }
            : {}),
          ...(import.meta.env.MODE === "web"
            ? { getLiveComfyPreview: () => liveComfyPreviews.current.get(record.id) }
            : {}),
          onH3LoraPreferenceChange: rememberH3LoraPreference,
          onChange: changeNode,
          onSaveNode: saveTextNodeImmediately,
          onMarkGeneratedVideoFullyPlayed: markGeneratedVideoFullyPlayed,
          onExecutionCheck: reportExecutionCheck,
          onExecute: executeVideoNode,
          // Web only: the prompt text and the placement source arrive separately (CANVAS-037).
          onExecuteImage: (nodeId: string, request?: ImageExecutionRequest) => executeImageNodeRef.current(
            nodeId, import.meta.env.MODE === "web" ? request?.placementSourceId : undefined,
            import.meta.env.MODE === "web" && request?.promptNodeId ? { kind: "text", promptNodeId: request.promptNodeId } : undefined,
          ),
          onBatchExecute: executeVideoNodeBatch,
          onVideoUpscale: videoUpscale.execute,
          onConfigureVideoUpscale: videoUpscale.configure,
          onSecondarySample: executeSecondarySample,
          onConfigureSecondarySample: configureSecondarySample,
          onRegenerateVideo: regenerateGeneratedVideo,
          onConfigureRegenerateVideo: configureGeneratedVideoRegeneration,
          onLocatePrompt: locateGeneratedVideoPrompt,
          onUpscaleGeneratedImage: (nodeId: string) => upscaleGeneratedImageRef.current(nodeId),
          onRegenerateGeneratedImage: (nodeId: string) => regenerateGeneratedImageRef.current(nodeId),
          onLocateGeneratedImage: locateGeneratedImageOrigin,
          onJumpToLatestResult: jumpToLatestGeneratedResult,
          onCancelExecution: cancelVideoExecution,
          onRevealGeneratedVideo: import.meta.env.MODE === "web" ? downloadGeneratedVideo : revealGeneratedVideo,
          onRevealGeneratedImage: import.meta.env.MODE === "web" ? downloadGeneratedImage : revealGeneratedImage,
          onRemoveInput: removeInputFromVideoNode,
          onActivateTextInput: activateTextInput,
          onDeletePromptVersion: deletePromptVersionFromNode,
          onResizeImage: resizeImageNode,
          onOpenFolder: (nodeId: string) => openFolderRef.current(nodeId),
          onCopy: copyText,
          onNotice: showGlobalNotice,
        },
      };
    },
    [videoUpscale.execute, videoUpscale.configure, activeComfyTaskCounts, activateTextInput, cancelVideoExecution, changeNode, colab.nodeContext, configureGeneratedVideoRegeneration, configureSecondarySample, copyText, deleteNode, deletePromptVersionFromNode, downloadGeneratedImage, downloadGeneratedVideo, executeSecondarySample, executeVideoNode, executeVideoNodeBatch, externalProviders.nodeContext, h3DiffusionModelOptions, h3LoraOptions, h3SamplerOptions, h3SchedulerOptions, locateGeneratedImageOrigin, locateGeneratedVideoPrompt, markGeneratedVideoFullyPlayed, regenerateGeneratedVideo, rememberH3LoraPreference, removeInputFromVideoNode, reportExecutionCheck, resizeImageNode, revealGeneratedImage, revealGeneratedVideo, saveTextNodeImmediately, showGlobalNotice, videoRegenerationPresets, workflowChoices, workflowChoicesVersion, workflowModuleDefaults, workflowModuleVisibleIds, workflowModules, workflowPackages],
  );
  makeFlowNodeRef.current = makeFlowNode;

  const scheduleContentGraphReconciliation = useCallback((canvasId: string) => {
    const sequence = ++contentGraphSyncSequence.current;
    if (contentGraphSyncTimer.current) {
      window.clearTimeout(contentGraphSyncTimer.current);
    }

    const reconcile = async () => {
      if (sequence !== contentGraphSyncSequence.current || activeProjectIdRef.current !== canvasId) return;
      const hasPendingActiveCanvasPatches = [...pendingPatches.current.keys()].some((nodeId) => (
        nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record.canvasId === canvasId
      ));
      if (hasPendingActiveCanvasPatches) {
        contentGraphSyncTimer.current = window.setTimeout(() => void reconcile(), 220);
        return;
      }

      try {
        const snapshot = await invoke<WorkspaceSnapshot>("inspect_workspace", { canvasId });
        if (
          sequence !== contentGraphSyncSequence.current
          || activeProjectIdRef.current !== canvasId
          || [...pendingPatches.current.keys()].some((nodeId) => (
            nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record.canvasId === canvasId
          ))
        ) return;

        setProjects((current) => current.map((project) => (
          project.canvas.id === canvasId ? snapshot : project
        )));
        setNodes((current) => {
          const selectedNodeIds = new Set(current.filter((node) => node.selected).map((node) => node.id));
          return snapshot.nodes.map((record) => ({
            ...makeFlowNode(record),
            selected: selectedNodeIds.has(record.id),
          }));
        });
        setEdges(snapshot.edges.map(toFlowEdge));
      } catch (error) {
        reportError(error);
      }
    };

    contentGraphSyncTimer.current = window.setTimeout(() => void reconcile(), 260);
  }, [makeFlowNode, reportError, setEdges, setNodes]);

  const restoreCompletedImageComfyTask = useCallback(async (
    task: PersistedComfyTask,
    recovered: ComfyClientTaskStatus,
  ) => {
    const imageRecovery = task.snapshot.imageRecovery;
    const sourceNode = nodesSnapshot.current.find((node) => node.id === task.nodeId);
    if (!imageRecovery || !sourceNode || recovered.status !== "success" || !recovered.promptId) {
      return null;
    }
    const alreadyRestored = nodesSnapshot.current.find((node) => (
      node.data.record.kind === "generated-image"
      && node.data.record.content.comfyPromptId === recovered.promptId
    ));
    if (alreadyRestored) {
      if (task.placeholderNodeId && task.placeholderNodeId !== alreadyRestored.id) {
        await flushNodePatches([task.placeholderNodeId]);
        try {
          await invoke("delete_node", { id: task.placeholderNodeId });
        } catch (error) {
          if (!String(error).includes("node not found")) throw error;
        }
        completedGenerationPlaceholders.current.add(task.placeholderNodeId);
        setNodes((current) => current.filter((node) => node.id !== task.placeholderNodeId));
        setEdges((current) => current.filter((edge) => (
          edge.source !== task.placeholderNodeId && edge.target !== task.placeholderNodeId
        )));
      }
      return sourceNode.data.record.content;
    }

    const source = recordAtCurrentFlowPosition(sourceNode);
    const sourceGeneratorId = imageRecovery.sourceGeneratorId || task.sourceGeneratorId || "";
    const imageUpscale = imageRecovery.kind === "upscale";
    const previewWidth = 420;
    const previewHeight = Math.min(
      1200,
      Math.max(180, Math.round(previewWidth * imageRecovery.height / imageRecovery.width) + GENERATED_IMAGE_CHROME_HEIGHT),
    );
    const placementRecords = [
      ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
      ...incomingPlacementReservations.current,
    ];
    const createdNodes: CanvasFlowNode[] = [];
    const createdEdges: Edge[] = [];
    const reservationIds = new Set<string>();
    const generationElapsedSeconds = validExecutionElapsedSeconds(recovered.executionElapsedSeconds);
    const imageContent = (output: ComfyClientTaskStatus["outputs"][number], outputIndex: number): JsonObject => {
      const assetPath = output.assetPath || mappedComfyOutputPath(comfyOutputRootRef.current, {
        filename: output.filename,
        subfolder: output.subfolder,
        fileType: output.fileType,
      });
      return {
        imageUrl: output.url,
        ...(assetPath ? { assetPath } : {}),
        originalName: output.filename,
        filename: output.filename,
        subfolder: output.subfolder,
        fileType: output.fileType,
        seed: recovered.seed ?? "",
        comfyPromptId: recovered.promptId,
        comfyServerUrl: comfyUiServerUrlRef.current,
        sourceGeneratorId,
        ...(imageRecovery.sourcePreviewId ? { sourcePreviewId: imageRecovery.sourcePreviewId } : {}),
        outputIndex,
        promptSourceNodeId: imageRecovery.promptSourceNodeId,
        generationPrompt: imageRecovery.prompt,
        generationNegativePrompt: imageRecovery.negativePrompt,
        generationWorkflowModuleId: imageRecovery.workflowModuleId,
        generationWorkflowModuleRevision: imageRecovery.workflowModuleRevision,
        generationModelName: imageRecovery.modelName,
        generationWidth: imageRecovery.width,
        generationHeight: imageRecovery.height,
        ...(imageRecovery.upscaleMegapixels === undefined
          ? {}
          : { generationUpscaleMegapixels: imageRecovery.upscaleMegapixels }),
        generationLoraName: imageRecovery.loraName,
        imageUpscale,
        upscaleEnabled: imageRecovery.upscaleEnabled,
        ...(generationElapsedSeconds === null ? {} : { generationElapsedSeconds }),
      };
    };
    try {
      for (const [index, output] of recovered.outputs.entries()) {
        const title = imageUpscale
          ? recovered.outputs.length > 1 ? `图片放大预览 ${index + 1}` : "图片放大预览"
          : recovered.outputs.length > 1 ? `图片预览 ${index + 1}` : "图片预览";
        const outputContent = imageContent(output, index);
        if (index === 0) {
          const completedPlaceholder = await completeGenerationPlaceholder(
            task.placeholderNodeId,
            title,
            outputContent,
          );
          if (completedPlaceholder) {
            placementRecords.push(completedPlaceholder);
            continue;
          }
        }
        const shapedOutput = await withGeneratedImageLayout(outputContent, previewWidth, measureImageUrl);
        const shapedHeight = shapedOutput.height ?? previewHeight;
        const position = generatedPreviewPosition(
          source,
          placementRecords,
          previewWidth,
          shapedHeight,
          "generated-image",
          "right",
        );
        const reservationId = `recovered-image-preview:${task.clientId}:${index}`;
        const reservation: NodeRecord = {
          ...source,
          id: reservationId,
          kind: "generated-image",
          content: { sourceGeneratorId },
          x: position.x,
          y: position.y,
          width: previewWidth,
          height: shapedHeight,
          createdAt: new Date().toISOString(),
        };
        reservationIds.add(reservationId);
        incomingPlacementReservations.current.push(reservation);
        const previewResult = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: task.canvasId,
            kind: "generated-image",
            title,
            content: shapedOutput.content,
            source: "comfyui-recovery",
            requestId: comfyPreviewRequestId(
              task.canvasId,
              task.nodeId,
              recovered.promptId,
              index,
            ),
            x: position.x,
            y: position.y,
            width: previewWidth,
            height: shapedHeight,
          },
        });
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .map((candidate) => candidate.id === reservationId ? previewResult.node : candidate);
        reservationIds.delete(reservationId);
        reservationIds.add(previewResult.node.id);
        placementRecords.push(previewResult.node);
        const flowNode = makeFlowNodeRef.current?.(previewResult.node);
        if (flowNode) createdNodes.push(flowNode);
        const edgeRecord = await invoke<EdgeRecord>("create_edge", {
          input: {
            canvasId: task.canvasId,
            sourceNodeId: task.nodeId,
            targetNodeId: previewResult.node.id,
            kind: imageUpscale ? "secondary-output" : "output",
            metadata: {
              seed: recovered.seed ?? "",
              promptId: recovered.promptId,
              outputIndex: index,
              recovered: true,
              ...(imageUpscale ? { imageUpscale: true, megapixels: imageRecovery.upscaleMegapixels } : {}),
            },
          },
        });
        createdEdges.push(toFlowEdge(edgeRecord));
      }
    } catch (error) {
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .filter((candidate) => !reservationIds.has(candidate.id));
      throw error;
    }
    if (createdNodes.length) setNodes((current) => appendUniqueById(current, createdNodes));
    if (createdEdges.length) setEdges((current) => appendUniqueById(current, createdEdges));
    window.setTimeout(() => {
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .filter((candidate) => !reservationIds.has(candidate.id));
    }, 0);

    const latest = nodesSnapshot.current.find((node) => node.id === task.nodeId)?.data.record ?? source;
    const remainingTaskCount = Math.max(
      0,
      (runningComfyClients.current.get(task.nodeId)?.size ?? 1) - 1,
    );
    const restoredContent: JsonObject = {
      ...latest.content,
      status: remainingTaskCount ? "running" : "succeeded",
      executionProgress: remainingTaskCount ? null : 100,
      validationMessage: remainingTaskCount
        ? `已恢复一个完成图片任务，仍有 ${remainingTaskCount} 个任务正在执行或排队`
        : imageUpscale
          ? "已恢复完成图片放大"
          : `已恢复完成任务并创建 ${recovered.outputs.length} 个图片预览`,
    };
    changeNode(task.nodeId, { content: restoredContent });
    return restoredContent;
  }, [changeNode, completeGenerationPlaceholder, flushNodePatches, setEdges, setNodes]);

  const restoreCompletedComfyTask = useCallback(async (
    task: PersistedComfyTask,
    recovered: ComfyClientTaskStatus,
  ) => {
    if (isImageComfyTask(task)) {
      return restoreCompletedImageComfyTask(task, recovered);
    }
    const sourceNode = nodesSnapshot.current.find((node) => node.id === task.nodeId);
    if (!sourceNode || recovered.status !== "success" || !recovered.promptId) return null;
    const alreadyRestored = nodesSnapshot.current.find((node) => (
      node.data.record.kind === "generated-video"
      && node.data.record.content.comfyPromptId === recovered.promptId
    ));
    if (alreadyRestored) {
      if (task.placeholderNodeId && task.placeholderNodeId !== alreadyRestored.id) {
        await flushNodePatches([task.placeholderNodeId]);
        try {
          await invoke("delete_node", { id: task.placeholderNodeId });
        } catch (error) {
          if (!String(error).includes("node not found")) throw error;
        }
        completedGenerationPlaceholders.current.add(task.placeholderNodeId);
        setNodes((current) => current.filter((node) => node.id !== task.placeholderNodeId));
        setEdges((current) => current.filter((edge) => (
          edge.source !== task.placeholderNodeId && edge.target !== task.placeholderNodeId
        )));
      }
      return sourceNode.data.record.content;
    }

    const processing = task.kind === "video-upscale" ? task.snapshot.videoUpscale : undefined;
    const secondaryTask = isSecondaryComfyTask(task) || Boolean(processing);
    const taskChannel: VideoExecutionChannel = task.snapshot.channel === "colab" ? "colab" : "local";
    const taskServerUrl = comfyServerUrlForChannel(taskChannel);
    const source = recordAtCurrentFlowPosition(sourceNode);
    const sourceGeneratorId = secondaryTask
      ? task.sourceGeneratorId
      || (typeof source.content.sourceGeneratorId === "string"
        ? source.content.sourceGeneratorId
        : "")
      : task.nodeId;
    const generationElapsedSeconds = validExecutionElapsedSeconds(
      recovered.executionElapsedSeconds,
    );
    const ratio = processing?.aspectRatio ?? videoAspectRatioValue(task.snapshot.aspectRatio);
    const previewWidth = generatedVideoPreviewWidthForRatio(ratio);
    const previewHeight = processing ? Math.round(Math.max(180, previewWidth / ratio + GENERATED_VIDEO_FOOTER_HEIGHT)) : generatedPreviewHeightForAspectRatio(task.snapshot.aspectRatio);
    const placementRecords = [
      ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
      ...incomingPlacementReservations.current,
    ];
    const createdNodes: CanvasFlowNode[] = [];
    const createdEdges: Edge[] = [];
    const reservationIds = new Set<string>();
    try {
      for (const [index, output] of recovered.outputs.entries()) {
        const title = processing ? recovered.outputs.length > 1 ? `超分预览 ${index + 1}` : "超分预览" : secondaryTask
          ? recovered.outputs.length > 1 ? `2采预览 ${index + 1}` : "2采预览"
          : recovered.outputs.length > 1 ? `视频预览 ${index + 1}` : "视频预览";
        const outputContent: JsonObject = {
          videoUrl: output.url,
            ...(output.assetPath ? { assetPath: output.assetPath } : {}),
          originalName: output.filename,
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
          seed: recovered.seed ?? "",
          comfyPromptId: recovered.promptId,
          comfyServerUrl: taskServerUrl,
          ...(taskChannel === "colab" ? { comfyChannel: "colab" } : {}),
          sourceGeneratorId,
          ...(secondaryTask ? { sourcePreviewId: task.nodeId } : {}),
          outputIndex: index,
          aspectRatio: ratio,
          ...(processing ? { videoUpscale: processing } : {}),
          generationSnapshot: task.snapshot,
          hasBeenPlayed: false,
          ...(generationElapsedSeconds === null ? {} : { generationElapsedSeconds }),
        };
        if (index === 0) {
          const completedPlaceholder = await completeGenerationPlaceholder(
            task.placeholderNodeId,
            title,
            outputContent,
          );
          if (completedPlaceholder) {
            placementRecords.push(completedPlaceholder);
            continue;
          }
        }
        const position = generatedPreviewPosition(
          source,
          placementRecords,
          previewWidth,
          previewHeight,
        );
        const reservationId = `recovered-preview:${task.clientId}:${index}`;
        const reservation: NodeRecord = {
          ...source,
          id: reservationId,
          kind: "generated-video",
          content: {
            sourceGeneratorId,
            ...(secondaryTask ? { sourcePreviewId: task.nodeId } : {}),
          },
          x: position.x,
          y: position.y,
          width: previewWidth,
          height: previewHeight,
          createdAt: new Date().toISOString(),
        };
        reservationIds.add(reservationId);
        incomingPlacementReservations.current.push(reservation);
        const previewResult = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: task.canvasId,
            kind: "generated-video",
            title,
            content: outputContent,
            source: "comfyui-recovery",
            requestId: comfyPreviewRequestId(
              task.canvasId,
              task.nodeId,
              recovered.promptId,
              index,
            ),
            x: position.x,
            y: position.y,
            width: previewWidth,
            height: previewHeight,
          },
        });
        incomingPlacementReservations.current = incomingPlacementReservations.current
          .map((candidate) => candidate.id === reservationId ? previewResult.node : candidate);
        reservationIds.delete(reservationId);
        reservationIds.add(previewResult.node.id);
        placementRecords.push(previewResult.node);
        const flowNode = makeFlowNodeRef.current?.(previewResult.node);
        if (flowNode) createdNodes.push(flowNode);
        const edgeRecord = await invoke<EdgeRecord>("create_edge", {
          input: {
            canvasId: task.canvasId,
            sourceNodeId: task.nodeId,
            targetNodeId: previewResult.node.id,
            kind: secondaryTask ? "secondary-output" : "output",
            metadata: {
              seed: recovered.seed ?? "",
              promptId: recovered.promptId,
              outputIndex: index,
              recovered: true,
              ...(processing ? { videoUpscale: processing } : secondaryTask ? {
                secondaryResolutionMegapixels: task.snapshot.secondaryResolutionMegapixels,
              } : {}),
            },
          },
        });
        createdEdges.push(toFlowEdge(edgeRecord));
      }
    } catch (error) {
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .filter((candidate) => !reservationIds.has(candidate.id));
      throw error;
    }
    if (createdNodes.length) setNodes((current) => appendUniqueById(current, createdNodes));
    if (createdEdges.length) setEdges((current) => appendUniqueById(current, createdEdges));
    window.setTimeout(() => {
      incomingPlacementReservations.current = incomingPlacementReservations.current
        .filter((candidate) => !reservationIds.has(candidate.id));
    }, 0);

    const latest = nodesSnapshot.current.find((node) => node.id === task.nodeId)?.data.record
      ?? source;
    if (secondaryTask) {
      const restoredContent: JsonObject = {
        ...latest.content,
        status: "idle",
        executionProgress: null,
        validationMessage: "",
        ...(processing ? {} : { generationSnapshot: task.snapshot }),
      };
      changeNode(task.nodeId, { content: restoredContent });
      return restoredContent;
    }
    const generatedSeeds = recovered.seed
      ? [...new Set([...generatedSeedsFromContent(latest.content), recovered.seed])]
      : generatedSeedsFromContent(latest.content);
    const remainingTaskCount = Math.max(
      0,
      (runningComfyClients.current.get(task.nodeId)?.size ?? 1) - 1,
    );
    const restoredContent: JsonObject = {
      ...latest.content,
      status: remainingTaskCount ? "running" : "succeeded",
      executionProgress: remainingTaskCount ? null : 100,
      validationMessage: remainingTaskCount
        ? `已恢复一个完成任务，仍有 ${remainingTaskCount} 个任务正在执行或排队`
        : `已恢复完成任务并创建 ${recovered.outputs.length} 个视频预览`,
      comfyPromptId: recovered.promptId,
      comfyServerUrl: taskServerUrl,
      lastGenerationSeed: recovered.seed ?? "",
      generatedSeeds,
      generationCount: (typeof latest.content.generationCount === "number"
        ? latest.content.generationCount
        : 0) + 1,
    };
    changeNode(task.nodeId, { content: restoredContent });
    return restoredContent;
  }, [changeNode, comfyServerUrlForChannel, completeGenerationPlaceholder, flushNodePatches, generatedPreviewHeightForAspectRatio, restoreCompletedImageComfyTask, setEdges, setNodes]);

  useEffect(() => {
    if (!activeProjectId) return;
    let disposed = false;
    let timer: number | null = null;
    let consecutivePollFailures = 0;
    const closeRecoveredProgressSocket = (clientId: string) => {
      const socket = recoveredComfySockets.current.get(clientId);
      recoveredComfySockets.current.delete(clientId);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
    const ensureRecoveredProgressSocket = (task: PersistedComfyTask) => {
      if (
        recoveredComfySockets.current.has(task.clientId)
        || connectingRecoveredComfyClients.current.has(task.clientId)
      ) return;
      connectingRecoveredComfyClients.current.add(task.clientId);
      void openComfyProgressSocket(task.clientId, comfyServerUrlForChannel(task.snapshot.channel)).then((socket) => {
        connectingRecoveredComfyClients.current.delete(task.clientId);
        if (
          !socket
          || disposed
          || !persistedComfyTasks.current.some((candidate) => candidate.clientId === task.clientId)
        ) {
          socket?.close();
          return;
        }
        recoveredComfySockets.current.set(task.clientId, socket);
        const workflowModule = workflowModules.find((module) => (
          !module.deletedAt && module.id === task.snapshot.workflowModuleId
        ));
        const livePreviewNodeId = !isImageComfyTask(task) && !isSecondaryComfyTask(task) && task.kind !== "video-upscale"
          ? (task.snapshot.channel === "colab" ? COLAB_LIVE_PREVIEW_NODE_ID : livePreviewNodeIdForBindings(workflowModule?.bindings))
          : "";
        const receivePreview = createComfyPreviewReceiver(
          livePreviewNodeId,
          () => Boolean(livePreviewNodeId && task.placeholderNodeId) && !disposed
            && !document.hidden && activeProjectIdRef.current === task.canvasId
            && !completedGenerationPlaceholders.current.has(task.placeholderNodeId!)
            && !cancelledComfyClients.current.has(task.clientId),
          (image) => showGenerationLivePreview(task.placeholderNodeId!, image),
        );
        socket.addEventListener("message", (event) => {
          if (disposed) return;
          receivePreview(event.data);
          if (typeof event.data !== "string") return;
          const update = comfyProgressFromSocketData(event.data);
          if (!update) return;
          const node = nodesSnapshot.current.find((candidate) => candidate.id === task.nodeId);
          if (!node) return;
          const secondaryTask = isSecondaryComfyTask(task);
          const imageTask = isImageComfyTask(task);
          const taskLabel = imageTask
            ? task.kind === "image-upscale" ? "放大图片" : "生成图片"
            : task.kind === "video-upscale" ? "超分" : secondaryTask ? "2采" : "生成";
          recoveredNodeActiveKeys.current.set(task.nodeId, `${task.clientId}:running`);
          changeNode(task.nodeId, {
            content: {
              ...node.data.record.content,
              status: "running",
              executionProgress: update.progress,
              validationMessage: `ComfyUI 正在${taskLabel}：当前步骤 ${update.value}/${update.maximum}`,
            },
          });
          updateGenerationPlaceholder(task.placeholderNodeId, {
            status: "running",
            executionProgress: update.progress,
            validationMessage: `ComfyUI 正在${taskLabel}：当前步骤 ${update.value}/${update.maximum}`,
          });
        });
        socket.addEventListener("close", () => {
          if (recoveredComfySockets.current.get(task.clientId) === socket) {
            recoveredComfySockets.current.delete(task.clientId);
          }
          if (recoveredNodeActiveKeys.current.get(task.nodeId)?.startsWith(`${task.clientId}:`)) {
            recoveredNodeActiveKeys.current.delete(task.nodeId);
          }
        }, { once: true });
      });
    };
    const pollRecoveredTasks = async () => {
      const tasks = persistedComfyTasks.current.filter((task) => (
        task.canvasId === activeProjectId
        && !ownedComfyClients.current.has(task.clientId)
        && !isExternalVideoChannel(task.snapshot.channel)
      ));
      if (tasks.length) {
        tasks.forEach((task) => {
          const clients = runningComfyClients.current.get(task.nodeId);
          if (!clients?.has(task.clientId)) registerComfyTask(task.nodeId, task.clientId);
        });
        try {
          const tasksByServerUrl = new Map<string, PersistedComfyTask[]>();
          for (const task of tasks) {
            const url = comfyServerUrlForChannel(task.snapshot.channel);
            const bucket = tasksByServerUrl.get(url);
            if (bucket) bucket.push(task);
            else tasksByServerUrl.set(url, [task]);
          }
          const settled = await Promise.allSettled(
            [...tasksByServerUrl.entries()].map(([serverUrl, group]) =>
              invoke<ComfyClientTaskStatus[]>(
                "get_comfyui_client_task_statuses",
                {
                  serverUrl,
                  clientIds: group.map((task) => task.clientId),
                  videoOutputNodeIds: Object.fromEntries(
                    group
                      .filter((task) => task.kind === "video-upscale" && task.snapshot.videoUpscale)
                      .map((task) => [task.clientId, task.snapshot.videoUpscale!.outputNodeId]),
                  ),
                  imageClientIds: group
                    .filter(isImageComfyTask)
                    .map((task) => task.clientId),
                },
              ),
            ),
          );
          const statuses: ComfyClientTaskStatus[] = [];
          let firstError: unknown = null;
          let fulfilledCount = 0;
          for (const result of settled) {
            if (result.status === "fulfilled") {
              fulfilledCount += 1;
              statuses.push(...result.value);
            } else if (firstError === null) {
              firstError = result.reason;
            }
          }
          if (!fulfilledCount && firstError !== null) {
            throw firstError;
          }
          const updatedNodeContents = new Map<string, JsonObject>();
          for (const recovered of statuses) {
            if (disposed) return;
            const task = tasks.find((candidate) => candidate.clientId === recovered.clientId);
            if (!task || !persistedComfyTasks.current.some(
              (candidate) => candidate.clientId === task.clientId,
            )) continue;
            if (recovered.status !== "missing") {
              missingRecoveredTaskPolls.current.delete(task.clientId);
            }
            if (recovered.status === "running" || recovered.status === "pending") {
              ensureRecoveredProgressSocket(task);
              continue;
            }
            if (recovered.status === "success" && recovered.outputs.length) {
              closeRecoveredProgressSocket(task.clientId);
              if (recoveringComfyClients.current.has(task.clientId)) continue;
              recoveringComfyClients.current.add(task.clientId);
              try {
                const restoredContent = await restoreCompletedComfyTask(task, recovered);
                if (restoredContent) updatedNodeContents.set(task.nodeId, restoredContent);
                clearGenerationLivePreview(task.placeholderNodeId);
                forgetComfyTask(task.clientId);
                unregisterComfyTask(task.nodeId, task.clientId);
                setNotice(isImageComfyTask(task)
                  ? task.kind === "image-upscale"
                    ? "已恢复 ComfyUI 完成图片放大"
                    : "已恢复 ComfyUI 完成任务及图片预览"
                  : task.kind === "video-upscale" ? "已恢复 ComfyUI 完成超分及超分预览" : isSecondaryComfyTask(task)
                    ? "已恢复 ComfyUI 完成2采及2采预览"
                    : "已恢复 ComfyUI 完成任务及视频预览");
              } finally {
                recoveringComfyClients.current.delete(task.clientId);
              }
              continue;
            }
            if (recovered.status === "missing") {
              const missingPolls = (missingRecoveredTaskPolls.current.get(task.clientId) ?? 0) + 1;
              missingRecoveredTaskPolls.current.set(task.clientId, missingPolls);
              if (missingPolls < 3) continue;
            }
            if (
              recovered.status === "error"
              || recovered.status === "cancelled"
              || recovered.status === "missing"
              || (recovered.status === "success" && !recovered.outputs.length)
            ) {
              closeRecoveredProgressSocket(task.clientId);
              clearGenerationLivePreview(task.placeholderNodeId);
              const node = nodesSnapshot.current.find((candidate) => candidate.id === task.nodeId);
              if (node) {
                const secondaryTask = isSecondaryComfyTask(task);
                const imageTask = isImageComfyTask(task);
                const recoveryLabel = imageTask
                  ? task.kind === "image-upscale" ? "图片放大恢复" : "图片生成恢复"
                  : task.kind === "video-upscale" ? "超分恢复" : secondaryTask ? "2采恢复" : "恢复";
                const validationMessage = recovered.status === "missing"
                  ? `${recoveryLabel}失败：任务不在 ComfyUI 队列或最近历史记录中`
                  : recovered.status === "success"
                    ? `${recoveryLabel}失败：ComfyUI 历史记录中没有${imageTask ? "图片" : "视频"}输出`
                    : recovered.status === "cancelled"
                      ? `已取消恢复的 ComfyUI ${imageTask
                        ? task.kind === "image-upscale" ? "图片放大" : "图片任务"
                        : task.kind === "video-upscale" ? "超分" : secondaryTask ? "2采" : "任务"}`
                      : `恢复的 ComfyUI ${imageTask
                        ? task.kind === "image-upscale" ? "图片放大" : "图片任务"
                        : task.kind === "video-upscale" ? "超分" : secondaryTask ? "2采" : "任务"}执行失败`;
                changeNode(task.nodeId, {
                  content: {
                    ...node.data.record.content,
                    status: recovered.status === "cancelled" ? "cancelled" : "invalid",
                    executionProgress: null,
                    validationMessage,
                  },
                });
                updateGenerationPlaceholder(task.placeholderNodeId, {
                  status: recovered.status === "cancelled" ? "cancelled" : "invalid",
                  executionProgress: null,
                  validationMessage,
                });
              }
              missingRecoveredTaskPolls.current.delete(task.clientId);
              forgetComfyTask(task.clientId);
              unregisterComfyTask(task.nodeId, task.clientId);
            }
          }

          const activeByNode = new Map<string, {
            task: PersistedComfyTask;
            status: "running" | "pending";
          }>();
          for (const recovered of statuses) {
            if (recovered.status !== "running" && recovered.status !== "pending") continue;
            const task = tasks.find((candidate) => candidate.clientId === recovered.clientId);
            if (!task || !persistedComfyTasks.current.some(
              (candidate) => candidate.clientId === task.clientId,
            )) continue;
            const placeholder = nodesSnapshot.current.find(
              (node) => node.id === task.placeholderNodeId,
            )?.data.record;
            if (recovered.seed && placeholder?.content.seed !== recovered.seed) {
              updateGenerationPlaceholder(task.placeholderNodeId, { seed: recovered.seed });
            }
            const current = activeByNode.get(task.nodeId);
            if (!current || (current.status === "pending" && recovered.status === "running")) {
              activeByNode.set(task.nodeId, { task, status: recovered.status });
            }
          }
          const recoveredNodeIds = new Set(tasks.map((task) => task.nodeId));
          for (const nodeId of recoveredNodeIds) {
            const active = activeByNode.get(nodeId);
            if (!active) {
              recoveredNodeActiveKeys.current.delete(nodeId);
              continue;
            }
            const activeKey = `${active.task.clientId}:${active.status}`;
            if (recoveredNodeActiveKeys.current.get(nodeId) === activeKey) continue;
            recoveredNodeActiveKeys.current.set(nodeId, activeKey);
            const node = nodesSnapshot.current.find((candidate) => candidate.id === nodeId);
            if (!node) continue;
            const secondaryTask = isSecondaryComfyTask(active.task);
            const imageTask = isImageComfyTask(active.task);
            const taskLabel = imageTask
              ? active.task.kind === "image-upscale" ? "图片放大" : "图片任务"
              : active.task.kind === "video-upscale" ? "超分" : secondaryTask ? "2采" : "任务";
            changeNode(nodeId, {
              content: {
                ...(updatedNodeContents.get(nodeId) ?? node.data.record.content),
                status: "running",
                executionProgress: null,
                validationMessage: active.status === "running"
                  ? `已恢复 ComfyUI 执行中的${taskLabel}，正在重新接收进度…`
                  : `已恢复 ComfyUI 排队中的${taskLabel}`,
              },
            });
            updateGenerationPlaceholder(active.task.placeholderNodeId, {
              status: "running",
              executionProgress: null,
              validationMessage: active.status === "running"
                ? `已恢复 ComfyUI 执行中的${taskLabel}，正在重新接收进度…`
                : `已恢复 ComfyUI 排队中的${taskLabel}`,
            });
          }
          consecutivePollFailures = 0;
        } catch (error) {
          if (disposed) return;
          consecutivePollFailures++;
          if (consecutivePollFailures === 1) reportError(error);
        }
      } else {
        consecutivePollFailures = 0;
      }
      // Background failures must not flood the UI or hammer an unreachable server.
      const retryDelay = consecutivePollFailures
        ? Math.min(30000, 2000 * 2 ** Math.min(consecutivePollFailures, 4))
        : 2000;
      if (!disposed) timer = window.setTimeout(() => void pollRecoveredTasks(), retryDelay);
    };
    void pollRecoveredTasks();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      persistedComfyTasks.current
        .filter((task) => task.canvasId === activeProjectId)
        .forEach((task) => closeRecoveredProgressSocket(task.clientId));
    };
  }, [activeProjectId, changeNode, clearGenerationLivePreview, comfyServerUrlForChannel, forgetComfyTask, registerComfyTask, reportError, restoreCompletedComfyTask, showGenerationLivePreview, unregisterComfyTask, updateGenerationPlaceholder, workflowModules]);

  const pasteCopiedNodes = useCallback(async (placeAtViewportCenter = true) => {
    const clipboard = nodeClipboard.current;
    if (!activeProjectId || !clipboard?.nodes.length) return;
    if (canvasReadOnlyRef.current) {
      setNotice(READ_ONLY_NOTICE);
      return;
    }
    // Front-end rule (CANVAS-012b decision 1): private content stays out of
    // shared canvases and other users' canvases.
    if (import.meta.env.MODE === "web" && !pasteAllowed(clipboard.sourceOwnership, activeCanvasRecordRef.current)) {
      setNotice("不能把私有画布的内容粘贴到共享画布或其他用户的画布");
      return;
    }

    const pasteOffset = CANVAS_GRID_SIZE * 2 * (clipboard.pasteCount + 1);
    const sourceLeft = Math.min(...clipboard.nodes.map((node) => node.x));
    const sourceTop = Math.min(...clipboard.nodes.map((node) => node.y));
    const sourceRight = Math.max(...clipboard.nodes.map((node) => node.x + node.width));
    const sourceBottom = Math.max(...clipboard.nodes.map((node) => node.y + node.height));
    const sourceOffsetPosition = { x: sourceLeft + pasteOffset, y: sourceTop + pasteOffset };
    const placement = placeAtViewportCenter
      ? reserveNodePlacement(
        activeProjectId,
        undefined,
        sourceRight - sourceLeft,
        sourceBottom - sourceTop,
      )
      : null;
    const targetPosition = placement?.position ?? sourceOffsetPosition;
    const placementDelta = {
      x: targetPosition.x - sourceLeft,
      y: targetPosition.y - sourceTop,
    };
    const createdByOriginalId = new Map<string, NodeRecord>();
    const createdNodes: CanvasFlowNode[] = [];
    const versionIdMap = new Map<string, string>();
    clipboard.nodes.forEach((sourceNode) => {
      promptVersionsFromContent(sourceNode.content).forEach((version) => {
        versionIdMap.set(version.id, crypto.randomUUID());
      });
    });
    const preparedContentByOriginalId = new Map<string, JsonObject>();
    clipboard.nodes.forEach((sourceNode) => {
      const sourceContent = sourceNode.kind === "video-generation"
        ? copiedVideoGenerationContent(sourceNode.content)
        : structuredClone(sourceNode.content);
      const copiedContent = sourceNode.kind === "generated-image"
        ? {
          ...sourceContent,
          generatedImageCopy: true,
          generatedImageCopyOriginId: typeof sourceContent.generatedImageCopyOriginId === "string"
            && sourceContent.generatedImageCopyOriginId
            ? sourceContent.generatedImageCopyOriginId
            : sourceNode.id,
        }
        : sourceContent;
      preparedContentByOriginalId.set(
        sourceNode.id,
        copiedPromptVersionContent(copiedContent, versionIdMap),
      );
    });
    const existingVideoGenerationTitles = new Set(
      nodesSnapshot.current
        .filter((node) => node.data.record.canvasId === activeProjectId && node.data.record.kind === "video-generation")
        .map((node) => node.data.record.title.replace(/\s+/g, "")),
    );
    const copiedNodeTitle = (sourceNode: NodeRecord) => {
      if (sourceNode.kind !== "video-generation") {
        return `${sourceNode.title || "未命名节点"} 副本`;
      }
      let baseTitle = (sourceNode.title || "视频生成").trim();
      while (/副本\s*\d*$/u.test(baseTitle)) {
        baseTitle = baseTitle.replace(/\s*副本\s*\d*$/u, "").trim();
      }
      baseTitle ||= "视频生成";
      let copyNumber = 1;
      let nextTitle = `${baseTitle} 副本${copyNumber}`;
      while (existingVideoGenerationTitles.has(nextTitle.replace(/\s+/g, ""))) {
        copyNumber += 1;
        nextTitle = `${baseTitle} 副本${copyNumber}`;
      }
      existingVideoGenerationTitles.add(nextTitle.replace(/\s+/g, ""));
      return nextTitle;
    };
    try {
      for (const sourceNode of clipboard.nodes) {
        const result = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: activeProjectId,
            kind: sourceNode.kind,
            title: copiedNodeTitle(sourceNode),
            content: preparedContentByOriginalId.get(sourceNode.id) ?? {},
            source: "clipboard",
            x: snapCanvasCoordinate(sourceNode.x + placementDelta.x),
            y: snapCanvasCoordinate(sourceNode.y + placementDelta.y),
            width: sourceNode.width,
            height: sourceNode.height,
          },
        });
        createdByOriginalId.set(sourceNode.id, result.node);
      }

      for (const sourceNode of clipboard.nodes) {
        const createdNode = createdByOriginalId.get(sourceNode.id);
        if (!createdNode) continue;
        const remappedContent = copiedNodeContentForProject(
          preparedContentByOriginalId.get(sourceNode.id) ?? {},
          clipboard.sourceCanvasId,
          activeProjectId,
          new Map([...createdByOriginalId].map(([originalId, node]) => [originalId, node.id])),
          versionIdMap,
        );
        const updatedNode = await invoke<NodeRecord>("update_node", {
          input: { id: createdNode.id, content: remappedContent },
        });
        createdByOriginalId.set(sourceNode.id, updatedNode);
        createdNodes.push({ ...makeFlowNode(updatedNode), selected: true });
      }

      const createdEdges: Edge[] = [];
      let missingLinks = 0;
      for (const copiedEdge of clipboard.videoInputEdges) {
        const pastedTarget = createdByOriginalId.get(copiedEdge.targetId);
        const pastedSource = createdByOriginalId.get(copiedEdge.sourceId);
        const sourceNodeId = pastedSource?.id ?? (
          clipboard.sourceCanvasId === activeProjectId
            && nodesSnapshot.current.some((node) => node.id === copiedEdge.sourceId)
            ? copiedEdge.sourceId
            : ""
        );
        if (!pastedTarget || !sourceNodeId) {
          missingLinks += 1;
          continue;
        }
        try {
          const edgeRecord = await invoke<EdgeRecord>("create_edge", {
            input: {
              canvasId: activeProjectId,
              sourceNodeId,
              targetNodeId: pastedTarget.id,
              kind: copiedEdge.kind,
              metadata: structuredClone(copiedEdge.metadata),
            },
          });
          createdEdges.push(toFlowEdge(edgeRecord));
        } catch {
          missingLinks += 1;
        }
      }

      if (placement) {
        finishNodePlacementReservation(
          placement.reservationId,
          [...createdByOriginalId.values()],
        );
      }
      setNodes((current) => [
        ...current.map((node) => ({ ...node, selected: false })),
        ...createdNodes,
      ]);
      if (createdEdges.length) {
        setEdges((current) => [...current, ...createdEdges]);
      }
      clipboard.pasteCount += 1;
      setNotice(
        missingLinks
          ? `已粘贴 ${createdNodes.length} 个节点，${missingLinks} 条原素材连线已失效`
          : `已粘贴 ${createdNodes.length} 个节点${createdEdges.length ? `，恢复 ${createdEdges.length} 条素材连线` : ""}`,
      );
    } catch (error) {
      if (placement) finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setEdges, setNodes]);

  useEffect(() => {
    const handleNodeClipboardShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat) return;
      if (document.querySelector(".expanded-editor-backdrop")) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "c" && !event.shiftKey) {
        const selectedIds = nodesSnapshot.current
          .filter((node) => node.selected)
          .map((node) => node.id);
        if (!selectedIds.length) return;
        event.preventDefault();
        copyNodesToClipboard(selectedIds);
      } else if (key === "d" && !event.shiftKey) {
        const selectedIds = nodesSnapshot.current
          .filter((node) => node.selected)
          .map((node) => node.id);
        if (!selectedIds.length) return;
        event.preventDefault();
        copyNodesToClipboard(selectedIds);
        void pasteCopiedNodes(false);
      } else if (key === "v" && nodeClipboard.current) {
        event.preventDefault();
        void pasteCopiedNodes();
      }
    };

    window.addEventListener("keydown", handleNodeClipboardShortcut);
    return () => window.removeEventListener("keydown", handleNodeClipboardShortcut);
  }, [copyNodesToClipboard, pasteCopiedNodes]);

  const undoLastCanvasAction = useCallback(async () => {
    const entry = undoStack.current.pop();
    if (!entry) {
      setNotice("没有可撤销的操作");
      return;
    }
    try {
      if (entry.kind === "folder-delete") {
        const restored = await invoke<WorkspaceSnapshot>("undo_delete_folder_tree", {
          input: { deletion: entry.deletion },
        });
        setNodes(restored.nodes.map((record) => makeFlowNode(record)));
        setEdges(restored.edges.map(toFlowEdge));
        setCanvasName(restored.canvas.name);
        setCanvasPath((current) => current.map((canvas, index) => (
          index === current.length - 1 ? restored.canvas : canvas
        )));
        setNotice("已撤销删除目录，目录及全部内容已恢复");
        return;
      }

      if (entry.kind === "folder-cancel") {
        await flushNodePatches(entry.cancellation.source.nodes.map((node) => node.id));
        const restored = await invoke<WorkspaceSnapshot>("undo_cancel_folder", {
          input: { cancellation: entry.cancellation },
        });
        setNodes(restored.nodes.map((record) => makeFlowNode(record)));
        setEdges(restored.edges.map(toFlowEdge));
        setCanvasName(restored.canvas.name);
        setCanvasPath((current) => current.map((canvas, index) => (
          index === current.length - 1 ? restored.canvas : canvas
        )));
        setNotice("已撤销取消目录，目录结构已恢复");
        return;
      }

      if (entry.kind === "folder-merge") {
        await flushNodePatches(entry.merge.sources.flatMap((source) => (
          source.nodes.map((node) => node.id)
        )));
        const restored = await invoke<WorkspaceSnapshot>("undo_folder_merge", {
          input: { merge: entry.merge },
        });
        activeProjectIdRef.current = restored.canvas.id;
        setActiveProjectId(restored.canvas.id);
        setCanvasBackground(validCanvasColor(
          window.localStorage.getItem(`infinite-canvas:canvas-background:${restored.canvas.id}`),
        ));
        setNodes(restored.nodes.map((record) => makeFlowNode(record)));
        setEdges(restored.edges.map(toFlowEdge));
        setCanvasName(restored.canvas.name);
        setProjectNameDraft(restored.canvas.name);
        setEditingProjectName(false);
        setCanvasPath((current) => {
          const restoredIndex = current.findIndex((canvas) => canvas.id === restored.canvas.id);
          return restoredIndex >= 0
            ? [...current.slice(0, restoredIndex), restored.canvas]
            : [restored.canvas];
        });
        resetNodeSearchState(true);
        setRelationAnchorId(null);
        setNotice(`已撤销目录合并，恢复 ${entry.merge.sources.length} 个目录`);
        return;
      }

      if (entry.kind === "folder-group") {
        await flushNodePatches([
          ...entry.grouping.nodes.map((node) => node.id),
          ...entry.grouping.duplicatedInputNodes.map((node) => node.duplicateNodeId),
        ]);
        const restored = await invoke<WorkspaceSnapshot>("undo_folder_grouping", {
          input: { grouping: entry.grouping },
        });
        activeProjectIdRef.current = restored.canvas.id;
        setActiveProjectId(restored.canvas.id);
        setCanvasBackground(validCanvasColor(
          window.localStorage.getItem(`infinite-canvas:canvas-background:${restored.canvas.id}`),
        ));
        setNodes(restored.nodes.map((record) => makeFlowNode(record)));
        setEdges(restored.edges.map(toFlowEdge));
        setCanvasName(restored.canvas.name);
        setProjectNameDraft(restored.canvas.name);
        setEditingProjectName(false);
        setCanvasPath((current) => {
          const restoredIndex = current.findIndex((canvas) => canvas.id === restored.canvas.id);
          return restoredIndex >= 0
            ? [...current.slice(0, restoredIndex), restored.canvas]
            : [restored.canvas];
        });
        resetNodeSearchState(true);
        setRelationAnchorId(null);
        const discardedCopies = entry.grouping.duplicatedInputNodes.length;
        setNotice(
          `已撤销归入目录，恢复 ${entry.grouping.nodes.length} 个原节点${discardedCopies ? `，并移除 ${discardedCopies} 个目录内共享输入副本` : ""}`,
        );
        return;
      }

      if (entry.kind === "prompt-version-delete") {
        await flushNodePatches([entry.previousNode.id]);
        const restoredNode = await invoke<NodeRecord>("update_node", {
          input: {
            id: entry.previousNode.id,
            title: entry.previousNode.title,
            content: entry.previousNode.content,
            status: entry.previousNode.status,
          },
        });
        replaceNodeRecord(restoredNode);
        setNotice("已恢复删除的提示词历史版本");
        return;
      }

      const restored = entry.kind === "prompt-migration"
        ? await invoke<RestoreNodeReplacementResult>("restore_node_replacement", {
          input: {
            previousNode: entry.previousNode,
            deleted: entry.deleted,
          },
        })
        : {
          node: null,
          restored: await invoke<DeletedBatch>("restore_deleted_nodes", { batch: entry.batch }),
        };
      setNodes((current) => {
        const restoredTarget = restored.node;
        const withTarget = restoredTarget
          ? current.map((node) => (
            node.id === restoredTarget.id
              ? {
                ...node,
                width: restoredTarget.width,
                height: restoredTarget.height,
                position: { x: restoredTarget.x, y: restoredTarget.y },
                style: {
                  ...node.style,
                  width: restoredTarget.width,
                  height: restoredTarget.height,
                },
                data: { ...node.data, record: restoredTarget },
              }
              : node
          ))
          : current;
        const currentIds = new Set(withTarget.map((node) => node.id));
        return [
          ...withTarget,
          ...restored.restored.nodes
            .filter((record) => !currentIds.has(record.id))
            .map((record) => makeFlowNode(record)),
        ];
      });
      setEdges((current) => {
        const currentIds = new Set(current.map((edge) => edge.id));
        return [
          ...current,
          ...restored.restored.edges
            .filter((record) => !currentIds.has(record.id))
            .map(toFlowEdge),
        ];
      });
      setNotice(entry.kind === "prompt-migration"
        ? "已撤销接入，恢复文本节点及内容迭代节点"
        : `已撤销删除，恢复 ${restored.restored.nodes.length} 个节点`);
    } catch (error) {
      undoStack.current.push(entry);
      reportError(error);
    }
  }, [flushNodePatches, makeFlowNode, replaceNodeRecord, reportError, resetNodeSearchState, setEdges, setNodes]);

  useEffect(() => {
    const handleUndoShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== "z") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      void undoLastCanvasAction();
    };
    window.addEventListener("keydown", handleUndoShortcut);
    return () => window.removeEventListener("keydown", handleUndoShortcut);
  }, [undoLastCanvasAction]);

  const flushPendingPatches = useCallback(async () => {
    for (const timer of saveTimers.current.values()) window.clearTimeout(timer);
    saveTimers.current.clear();
    const patches = [...pendingPatches.current.entries()];
    pendingPatches.current.clear();
    await Promise.all(
      patches.map(([id, patch]) => invoke<NodeRecord>("update_node", { input: { id, ...patch } })),
    );
  }, []);

  const openProject = useCallback(
    async (
      projectId: string,
      ancestors: CanvasRecord[] = [],
      preserveFolderUndo = false,
      options?: {
        focusNodeId?: string;
        preserveSearch?: string;
        locateNotice?: string;
        feedbackText?: string;
        openSearchPanel?: boolean;
      },
    ) => {
      try {
        const sequence = ++openProjectSequence.current;
        const started = performance.now();
        if (activeProjectIdRef.current) saveCanvasViewport(window.localStorage, activeProjectIdRef.current, getViewport());
        await flushPendingPatches();
        if (sequence !== openProjectSequence.current) return;
        const savedAt = performance.now();
        setNotice("正在打开项目…");
        const snapshot = await invoke<WorkspaceSnapshot>("load_workspace", {
          canvasId: projectId,
        });
        if (sequence !== openProjectSequence.current) return;
        const loadedAt = performance.now();
        const targetRecord = options?.focusNodeId
          ? snapshot.nodes.find((record) => record.id === options.focusNodeId)
          : undefined;
        const viewport = targetRecord
          ? computeNodeFocusViewport(targetRecord, window.innerWidth, window.innerHeight).viewport
          : (readCanvasViewport(window.localStorage, projectId)
            ?? initialCanvasViewport(snapshot.nodes, window.innerWidth, window.innerHeight));
        const savedBackground = validCanvasColor(
          window.localStorage.getItem(`infinite-canvas:canvas-background:${projectId}`),
        );
        if (preserveFolderUndo) {
          const navigationCanvasIds = new Set([
            ...ancestors.map((canvas) => canvas.id),
            projectId,
          ]);
          undoStack.current = undoStack.current.filter((entry) => {
            if (entry.kind === "folder-group") {
              return navigationCanvasIds.has(entry.grouping.parentCanvasId);
            }
            if (entry.kind === "folder-merge") {
              return navigationCanvasIds.has(entry.merge.parentCanvasId);
            }
            return false;
          });
        } else {
          undoStack.current = [];
        }
        resetReactFlowGraphState();
        visibleNodeCache.current.clear();
        graphRelations.current = new GraphRelations<NodeRecord>();
        setInitialViewport(viewport);
        activeProjectIdRef.current = projectId;
        setActiveProjectId(projectId);
        setCanvasBackground(savedBackground);
        setCanvasName(snapshot.canvas.name);
        setCanvasPath([...ancestors, snapshot.canvas]);
        setProjectNameDraft(snapshot.canvas.name);
        setEditingProjectName(false);
        setNodes(snapshot.nodes.map((record) => ({
          ...makeFlowNode(record),
          selected: targetRecord ? record.id === targetRecord.id : false,
        })));
        setEdges(snapshot.edges.map(toFlowEdge));
        if (targetRecord) {
          const displayQuery = options?.preserveSearch ?? targetRecord.id;
          setSearch(displayQuery);
          setNodeSearchBusy(false);
          setNodeSearchOpen(options?.openSearchPanel ?? true);
          setNodeSearchFeedback({
            kind: "located",
            text: options?.feedbackText ?? "已定位",
            query: displayQuery,
          });
          triggerSearchLocateHighlight(targetRecord.id);
          setNotice(
            options?.locateNotice
              ?? `已定位节点：${targetRecord.title || targetRecord.kind} (${targetRecord.id})`,
          );
        } else if (options?.focusNodeId) {
          const missingQuery = options.preserveSearch ?? options.focusNodeId;
          setSearch(missingQuery);
          setNodeSearchBusy(false);
          setNodeSearchOpen(options.openSearchPanel ?? true);
          setNodeSearchFeedback({
            kind: "not-found",
            text: "未找到节点",
            query: missingQuery,
          });
          clearSearchLocateHighlight();
          setNotice(`未找到 Node ID：${missingQuery}`);
        } else {
          resetNodeSearchState(true);
          setNotice(snapshot.nodes.length ? "所有更改已保存" : "空白画布，创建第一个节点吧");
        }
        setRelationAnchorId(null);
        const preparedAt = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (sequence !== openProjectSequence.current) return;
          console.info("[canvas-load]", { projectId, nodes: snapshot.nodes.length, edges: snapshot.edges.length,
            saveMs: Math.round(savedAt - started), readMs: Math.round(loadedAt - savedAt),
            prepareMs: Math.round(preparedAt - loadedAt), firstPaintMs: Math.round(performance.now() - preparedAt) });
        }));
      } catch (error) {
        reportError(error);
      }
    },
    [clearSearchLocateHighlight, flushPendingPatches, getViewport, makeFlowNode, reportError, resetNodeSearchState, resetReactFlowGraphState, setEdges, setNodes, triggerSearchLocateHighlight],
  );

  const openFolder = useCallback((nodeId: string) => {
    const folderNode = nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record;
    const childCanvasId = folderNode && typeof folderNode.content.childCanvasId === "string"
      ? folderNode.content.childCanvasId
      : "";
    if (!folderNode || folderNode.kind !== "folder" || !childCanvasId) {
      setNotice("这个目录没有可打开的子画布");
      return;
    }
    void openProject(childCanvasId, canvasPath, true);
  }, [canvasPath, openProject]);
  openFolderRef.current = openFolder;

  const navigateToCanvasPath = useCallback((index: number) => {
    const target = canvasPath[index];
    if (!target) return;
    void openProject(target.id, canvasPath.slice(0, index), true);
  }, [canvasPath, openProject]);

  // `discardPending`: the project was deleted or is no longer readable
  // (CANVAS-012c3); unsaved patches are dropped instead of being refused.
  const returnToProjects = useCallback(async (discardPending = false) => {
    try {
      ++openProjectSequence.current;
      if (activeProjectIdRef.current) saveCanvasViewport(window.localStorage, activeProjectIdRef.current, getViewport());
      if (discardPending) {
        saveTimers.current.forEach((timer) => window.clearTimeout(timer));
        saveTimers.current.clear();
        pendingPatches.current.clear();
      } else {
        await flushPendingPatches();
      }
      const snapshots = await invoke<WorkspaceSnapshot[]>("list_project_summaries");
      undoStack.current = [];
      try {
        await invoke<number>("cleanup_resize_images");
      } catch (cleanupError) {
        console.error("Resize 临时文件清理失败", cleanupError);
      }
      setProjects(snapshots);
      resetReactFlowGraphState();
      activeProjectIdRef.current = null;
      setActiveProjectId(null);
      setCanvasPath([]);
      resetNodeSearchState(true);
      setRelationAnchorId(null);
      setCanvasBackground(null);
      setNodes([]);
      setEdges([]);
      setDropActive(false);
    } catch (error) {
      reportError(error);
    }
  }, [getViewport, flushPendingPatches, reportError, resetNodeSearchState, resetReactFlowGraphState, setEdges, setNodes]);

  // CANVAS-012c3: a project was deleted, moved or re-shared by an admin. The
  // server only tells users whose access changed. An open project that is gone
  // or no longer readable is left with a notice; otherwise lists refresh and
  // the open project picks up its new owner/sharing.
  const returnToProjectsRef = useRef(returnToProjects);
  returnToProjectsRef.current = returnToProjects;
  useEffect(() => {
    if (import.meta.env.MODE !== "web") return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<AccessChange>(ACCESS_EVENT, (event) => {
      if (disposed) return;
      const change = event.payload;
      if (accessChangeAction(change, openRootIdRef.current) === "leave") {
        // A global toast: the canvas notice is not shown on the project list.
        void returnToProjectsRef.current(true).then(() => showGlobalNotice(accessChangeNotice(change)));
        return;
      }
      void invoke<WorkspaceSnapshot[]>("list_project_summaries").then((snapshots) => {
        if (disposed) return;
        setProjects(snapshots);
        const root = snapshots.find((project) => project.canvas.id === change.canvasId)?.canvas;
        if (!root || openRootIdRef.current !== change.canvasId) return;
        const ownership = {
          ownerUserId: root.ownerUserId,
          ownerUsername: root.ownerUsername,
          ownerDisplayName: root.ownerDisplayName,
          isShared: root.isShared,
        };
        setCanvasPath((path) => path.map((record) => ({ ...record, ...ownership })));
      }).catch(() => undefined);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [showGlobalNotice]);

  const togglePrivateProjectVisibility = useCallback(() => {
    if (showPrivateProjects) {
      const activeProjectIsPrivate = activeProjectId !== null
        && projects.some((project) => (
          project.canvas.id === activeProjectId && project.canvas.isPrivate
        ));
      setShowPrivateProjects(false);
      if (activeProjectIsPrivate) void returnToProjects();
      return;
    }
    setPrivateProjectVisibilityPassword("");
    setPrivateProjectVisibilityUnlockError("");
    setPrivateProjectVisibilityUnlockOpen(true);
  }, [activeProjectId, projects, returnToProjects, showPrivateProjects]);

  const confirmPrivateProjectVisibility = useCallback(async () => {
    if (!privateProjectVisibilityPassword || privateProjectVisibilityUnlockBusy) return;
    setPrivateProjectVisibilityUnlockBusy(true);
    setPrivateProjectVisibilityUnlockError("");
    try {
      const accepted = await invoke<boolean>("verify_app_lock_password", {
        password: privateProjectVisibilityPassword,
      });
      if (!accepted) {
        setPrivateProjectVisibilityPassword("");
        setPrivateProjectVisibilityUnlockError("密码错误，请重新输入");
        return;
      }
      setShowPrivateProjects(true);
      setPrivateProjectVisibilityUnlockOpen(false);
      setPrivateProjectVisibilityPassword("");
      setNotice("已显示私密项目");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPrivateProjectVisibilityUnlockError(message);
    } finally {
      setPrivateProjectVisibilityUnlockBusy(false);
    }
  }, [privateProjectVisibilityPassword, privateProjectVisibilityUnlockBusy]);

  useEffect(() => {
    // Web accounts replace private-project hiding with server-side ownership.
    if (import.meta.env.MODE === "web") return;
    const handlePrivateProjectVisibilityShortcut = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.repeat) return;
      if (event.key.toLowerCase() !== "h") return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      togglePrivateProjectVisibility();
    };

    window.addEventListener("keydown", handlePrivateProjectVisibilityShortcut, true);
    return () => window.removeEventListener("keydown", handlePrivateProjectVisibilityShortcut, true);
  }, [togglePrivateProjectVisibility]);

  const createProject = useCallback(async () => {
    const name = newProjectName.trim();
    if (!name) {
      setNotice("请输入项目名称");
      return;
    }
    try {
      const snapshot = await invoke<WorkspaceSnapshot>("create_project", {
        input: import.meta.env.MODE === "web" ? { name, shared: newProjectShared } : { name },
      });
      setProjects((current) => [snapshot, ...current]);
      setCreateProjectOpen(false);
      setNewProjectName("");
      setNewProjectShared(false);
      await openProject(snapshot.canvas.id);
    } catch (error) {
      reportError(error);
    }
  }, [newProjectName, newProjectShared, openProject, reportError]);

  // Web, admin only: one "画布设置" dialog for owner and private <-> shared
  // (whole project tree). Returns whether everything was saved.
  const saveCanvasSettings = useCallback(async (
    project: WorkspaceSnapshot,
    settings: { ownerUserId: string; shared: boolean },
  ) => {
    setSharingBusyId(project.canvas.id);
    let saved = false;
    try {
      // One command, one server transaction: both changes land or neither does.
      const ownerChanged = Boolean(settings.ownerUserId) && settings.ownerUserId !== project.canvas.ownerUserId;
      const sharingChanged = settings.shared !== Boolean(project.canvas.isShared);
      if (ownerChanged || sharingChanged) {
        await invoke("update_canvas_settings", {
          id: project.canvas.id,
          ...(ownerChanged ? { ownerUserId: settings.ownerUserId } : {}),
          ...(sharingChanged ? { isShared: settings.shared } : {}),
        });
      }
      saved = true;
      setNotice(`已保存“${project.canvas.name}”的画布设置`);
    } catch (error) {
      reportError(error);
    }
    try {
      setProjects(await invoke<WorkspaceSnapshot[]>("list_project_summaries"));
    } catch (error) {
      reportError(error);
    } finally {
      setSharingBusyId(null);
    }
    return saved;
  }, [reportError]);

  // Web: copy any project the user can read into their own private canvases.
  const copyProject = useCallback(async (project: WorkspaceSnapshot) => {
    setCopyingProjectId(project.canvas.id);
    try {
      const snapshot = await invoke<WorkspaceSnapshot>("copy_project", { id: project.canvas.id });
      setProjects((current) => [snapshot, ...current]);
      setNotice(`已复制到我的画布：“${snapshot.canvas.name}”`);
    } catch (error) {
      reportError(error);
    } finally {
      setCopyingProjectId(null);
    }
  }, [reportError]);

  const deleteProject = useCallback(async () => {
    if (!projectToDelete || deletingProjectId) return;
    const projectId = projectToDelete.canvas.id;
    const projectName = projectToDelete.canvas.name;
    setDeletingProjectId(projectId);
    try {
      // Another user's private canvas: the separate, audited admin delete.
      const othersPrivate = import.meta.env.MODE === "web" && accessUser?.role === "admin"
        && projectSection(projectToDelete.canvas, accessUser) === "others";
      await invoke(othersPrivate ? "admin_delete_project" : "delete_project", { id: projectId });
      setProjects((current) => current.filter((project) => project.canvas.id !== projectId));
      window.localStorage.removeItem(`infinite-canvas:canvas-background:${projectId}`);
      setProjectToDelete(null);
      setNotice(`项目“${projectName}”已删除`);
    } catch (error) {
      reportError(error);
    } finally {
      setDeletingProjectId(null);
    }
  }, [accessUser, deletingProjectId, projectToDelete, reportError]);

  const canvasEventHandlers = useRef({ makeFlowNode, reportError, scheduleContentGraphReconciliation, screenToFlowPosition });
  canvasEventHandlers.current = { makeFlowNode, reportError, scheduleContentGraphReconciliation, screenToFlowPosition };
  useEffect(() => {
    const makeFlowNode = (...args: Parameters<typeof canvasEventHandlers.current.makeFlowNode>) => canvasEventHandlers.current.makeFlowNode(...args);
    const reportError = (error: unknown) => canvasEventHandlers.current.reportError(error);
    const scheduleContentGraphReconciliation = (canvasId: string) => canvasEventHandlers.current.scheduleContentGraphReconciliation(canvasId);
    const screenToFlowPosition = (...args: Parameters<typeof canvasEventHandlers.current.screenToFlowPosition>) => canvasEventHandlers.current.screenToFlowPosition(...args);
    let mounted = true;
    let unlistenCreated: (() => void) | undefined;
    let unlistenCreatedBatch: (() => void) | undefined;
    let unlistenUpdated: (() => void) | undefined;
    let unlistenDeleted: (() => void) | undefined;
    let unlistenEdgeCreated: (() => void) | undefined;
    let unlistenEdgeUpdated: (() => void) | undefined;
    let unlistenEdgeDeleted: (() => void) | undefined;
    let unlistenLocate: (() => void) | undefined;

    const load = async () => {
      try {
        const [snapshots, runtimeInfo] = await Promise.all([
          invoke<WorkspaceSnapshot[]>("list_project_summaries"),
          invoke<RuntimeInfo>("get_runtime_info"),
        ]);
        if (!mounted) return;
        setProjects(snapshots);
        setRuntime(runtimeInfo);
        setProjectHomeReady(true);

        unlistenCreated = await listen<NodeRecord>("canvas://node-created", (event) => {
          if (!mounted) return;
          void (async () => {
            let record = event.payload;
            const preserveServerPlacement =
              record.source === "agent" ||
              record.source === "comfyui-placeholder" ||
              record.source === "comfyui" ||
              record.source === "external-provider-placeholder" ||
              record.source === "external-provider";
            if (activeProjectIdRef.current === record.canvasId && !preserveServerPlacement) {
              const viewportCenter = screenToFlowPosition({
                x: window.innerWidth / 2,
                y: window.innerHeight / 2,
              });
              const position = incomingNodePosition(
                record,
                [
                  ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
                  ...incomingPlacementReservations.current,
                ],
                viewportCenter,
              );
              const reservedRecord = { ...record, ...position };
              incomingPlacementReservations.current.push(reservedRecord);
              try {
                record = await invoke<NodeRecord>("update_node", {
                  input: { id: record.id, ...position },
                });
              } catch (error) {
                reportError(error);
              }
            }
            if (!mounted) return;
            setProjects((current) => current.map((project) => {
              if (project.canvas.id !== record.canvasId) return project;
              if (project.nodes.some((node) => node.id === record.id)) return project;
              return {
                ...project,
                canvas: { ...project.canvas, updatedAt: record.updatedAt },
                nodes: [...project.nodes, record],
              };
            }));
            if (activeProjectIdRef.current !== record.canvasId) return;
            setNodes((current) => {
              if (current.some((node) => node.id === record.id)) return current;
              return [...current, makeFlowNode(record)];
            });
            window.setTimeout(() => {
              incomingPlacementReservations.current = incomingPlacementReservations.current
                .filter((candidate) => candidate.id !== record.id);
            }, 0);
            setNotice(`已接收来自 ${record.source} 的新节点`);
          })();
        });
        if (!mounted) { unlistenCreated(); return; }
        unlistenCreatedBatch = await listen<NodeRecord[]>("canvas://nodes-created", (event) => {
          void (async () => {
            if (!mounted || !event.payload.length) return;
            let records = event.payload;
            const activeCanvasId = activeProjectIdRef.current;
            const activeRecords = records.filter((record) => record.canvasId === activeCanvasId);
            const preserveServerBatchPlacement = activeRecords.every((record) => (
              record.source === "agent" ||
              record.source === "comfyui-placeholder" ||
              record.source === "comfyui" ||
              record.source === "external-provider-placeholder" ||
              record.source === "external-provider"
            ));
            if (activeCanvasId && activeRecords.length && !preserveServerBatchPlacement) {
              const minX = Math.min(...activeRecords.map((record) => record.x));
              const minY = Math.min(...activeRecords.map((record) => record.y));
              const maxX = Math.max(...activeRecords.map((record) => record.x + record.width));
              const maxY = Math.max(...activeRecords.map((record) => record.y + record.height));
              const batchWidth = Math.max(1, maxX - minX);
              const batchHeight = Math.max(1, maxY - minY);
              const viewportCenter = screenToFlowPosition({
                x: window.innerWidth / 2,
                y: window.innerHeight / 2,
              });
              const incomingIds = new Set(activeRecords.map((record) => record.id));
              const position = nonOverlappingNodePosition(
                {
                  x: viewportCenter.x - batchWidth / 2,
                  y: viewportCenter.y - batchHeight / 2,
                },
                batchWidth,
                batchHeight,
                [
                  ...nodesSnapshot.current
                    .map(recordAtCurrentFlowPosition)
                    .filter((record) => !incomingIds.has(record.id)),
                  ...incomingPlacementReservations.current,
                ],
              );
              const deltaX = position.x - minX;
              const deltaY = position.y - minY;
              const reservationId = `incoming-batch-placement:${crypto.randomUUID()}`;
              const now = new Date().toISOString();
              incomingPlacementReservations.current.push({
                id: reservationId,
                canvasId: activeCanvasId,
                kind: "placement-reservation",
                title: "",
                content: {},
                source: "placement-reservation",
                requestId: reservationId,
                x: position.x,
                y: position.y,
                width: batchWidth,
                height: batchHeight,
                status: "reserved",
                createdAt: now,
                updatedAt: now,
              });
              try {
                const relocated = await Promise.all(activeRecords.map((record) => (
                  invoke<NodeRecord>("update_node", {
                    input: {
                      id: record.id,
                      x: snapCanvasCoordinate(record.x + deltaX),
                      y: snapCanvasCoordinate(record.y + deltaY),
                    },
                  })
                )));
                const relocatedById = new Map(relocated.map((record) => [record.id, record]));
                records = records.map((record) => relocatedById.get(record.id) ?? record);
              } catch (error) {
                reportError(error);
              } finally {
                incomingPlacementReservations.current = incomingPlacementReservations.current
                  .filter((record) => record.id !== reservationId);
              }
            }

            if (!mounted) return;
            const recordsByCanvas = new Map<string, NodeRecord[]>();
            for (const record of records) {
              const grouped = recordsByCanvas.get(record.canvasId) ?? [];
              grouped.push(record);
              recordsByCanvas.set(record.canvasId, grouped);
            }
            setProjects((current) => current.map((project) => {
              const additions = recordsByCanvas.get(project.canvas.id) ?? [];
              if (!additions.length) return project;
              const existingIds = new Set(project.nodes.map((node) => node.id));
              const missing = additions.filter((record) => !existingIds.has(record.id));
              if (!missing.length) return project;
              const updatedAt = missing.reduce(
                (latest, record) => record.updatedAt > latest ? record.updatedAt : latest,
                project.canvas.updatedAt,
              );
              return {
                ...project,
                canvas: { ...project.canvas, updatedAt },
                nodes: [...project.nodes, ...missing],
              };
            }));
            const visibleRecords = records.filter(
              (record) => record.canvasId === activeProjectIdRef.current,
            );
            if (!visibleRecords.length) return;
            setNodes((current) => appendUniqueById(
              current,
              visibleRecords.map((record) => makeFlowNode(record)),
            ));
            setNotice(`已接收 ${visibleRecords.length} 个内容节点`);
          })();
        });
        if (!mounted) { unlistenCreatedBatch(); return; }
        unlistenUpdated = await listen<NodeRecord>("canvas://node-updated", (event) => {
          if (!mounted) return;
          const record = event.payload;
          setProjects((current) => current.map((project) => {
            if (project.canvas.id !== record.canvasId) return project;
            const nodeExists = project.nodes.some((node) => node.id === record.id);
            return {
              ...project,
              canvas: { ...project.canvas, updatedAt: record.updatedAt },
              nodes: nodeExists
                ? project.nodes.map((node) => node.id === record.id ? record : node)
                : [...project.nodes, record],
            };
          }));
          if (activeProjectIdRef.current !== record.canvasId) return;
          setNodes((current) => {
            const nodeExists = current.some((node) => node.id === record.id);
            return nodeExists
              ? current.map((node) => node.id === record.id
                ? {
                  ...node,
                  width: record.width,
                  height: record.height,
                  position: { x: record.x, y: record.y },
                  style: { ...node.style, width: record.width, height: record.height },
                  data: { ...node.data, record },
                }
                : node)
              : [...current, makeFlowNode(record)];
          });
          if (record.kind === "text") {
            setNotice(`已接收来自 ${record.source} 的提示词新版本`);
          } else if (
            record.kind === "generated-video"
            && record.content.generationPlaceholder !== true
            && typeof record.content.externalProvider === "string"
          ) {
            setNotice(`${String(record.content.externalProviderLabel || "外部平台")}视频生成完成`);
          }
        });
        if (!mounted) { unlistenUpdated(); return; }
        unlistenDeleted = await listen<string>("canvas://node-deleted", (event) => {
          if (!mounted) return;
          const deletedNodeId = event.payload;
          setProjects((current) => current.map((project) => {
            if (!project.nodes.some((node) => node.id === deletedNodeId)) return project;
            return {
              ...project,
              canvas: { ...project.canvas, updatedAt: new Date().toISOString() },
              nodes: project.nodes.filter((node) => node.id !== deletedNodeId),
              edges: project.edges.filter(
                (edge) => edge.sourceNodeId !== deletedNodeId && edge.targetNodeId !== deletedNodeId,
              ),
            };
          }));
          setNodes((current) => current.filter((node) => node.id !== deletedNodeId));
          setEdges((current) => current.filter(
            (edge) => edge.source !== deletedNodeId && edge.target !== deletedNodeId,
          ));
        });
        if (!mounted) { unlistenDeleted(); return; }
        unlistenEdgeCreated = await listen<EdgeRecord>("canvas://edge-created", (event) => {
          if (!mounted) return;
          const record = event.payload;
          setProjects((current) => current.map((project) => {
            if (project.canvas.id !== record.canvasId) return project;
            if (project.edges.some((edge) => edge.id === record.id)) return project;
            return {
              ...project,
              edges: [...project.edges, record],
            };
          }));
          if (activeProjectIdRef.current !== record.canvasId) return;
          setEdges((current) => current.some((edge) => edge.id === record.id)
            ? current
            : [...current, toFlowEdge(record)]);
          scheduleContentGraphReconciliation(record.canvasId);
          setNotice("内容关系已连接");
        });
        if (!mounted) { unlistenEdgeCreated(); return; }
        unlistenEdgeUpdated = await listen<EdgeRecord>("canvas://edge-updated", (event) => {
          if (!mounted) return;
          const record = event.payload;
          setProjects((current) => current.map((project) => {
            if (project.canvas.id !== record.canvasId) return project;
            const exists = project.edges.some((edge) => edge.id === record.id);
            return {
              ...project,
              edges: exists
                ? project.edges.map((edge) => edge.id === record.id ? record : edge)
                : [...project.edges, record],
            };
          }));
          if (activeProjectIdRef.current !== record.canvasId) return;
          setEdges((current) => current.some((edge) => edge.id === record.id)
            ? current.map((edge) => edge.id === record.id ? toFlowEdge(record) : edge)
            : [...current, toFlowEdge(record)]);
          scheduleContentGraphReconciliation(record.canvasId);
        });
        if (!mounted) { unlistenEdgeUpdated(); return; }
        unlistenEdgeDeleted = await listen<string>("canvas://edge-deleted", (event) => {
          if (!mounted) return;
          const edgeId = event.payload;
          const deletedEdge = edgesSnapshot.current.find((edge) => edge.id === edgeId);
          const deletedEdgeData = deletedEdge?.data as CanvasEdgeData | undefined;
          const deletedCanvasId = deletedEdgeData?.record?.canvasId;
          setProjects((current) => current.map((project) => ({
            ...project,
            edges: project.edges.filter((edge) => edge.id !== edgeId),
          })));
          setEdges((current) => current.filter((edge) => edge.id !== edgeId));
          if (deletedCanvasId) scheduleContentGraphReconciliation(deletedCanvasId);
          setNotice("内容关系已断开");
        });
        if (!mounted) { unlistenEdgeDeleted(); return; }
        unlistenLocate = await listen<CanvasNodeLocateEvent>("canvas://node-locate", (event) => {
          if (!mounted) return;
          void handleRemoteNodeLocateRef.current(event.payload);
        });
        if (!mounted) { unlistenLocate(); return; }
      } catch (error) {
        reportError(error);
      }
    };

    void load();
    return () => {
      mounted = false;
      unlistenCreated?.();
      unlistenCreatedBatch?.();
      unlistenUpdated?.();
      unlistenDeleted?.();
      unlistenEdgeCreated?.();
      unlistenEdgeUpdated?.();
      unlistenEdgeDeleted?.();
      unlistenLocate?.();
    };
  }, [setEdges, setNodes]);

  const addTextNode = useCallback(async (position?: { x: number; y: number }) => {
    if (!activeProjectId) return;
    const placement = reserveNodePlacement(
      activeProjectId,
      position,
      VIDEO_GENERATION_NODE_WIDTH,
      320,
    );
    try {
      const result = await invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: activeProjectId,
          kind: "text",
          title: "新文本",
          content: { text: "", information: "" },
          source: "manual",
          x: placement.position.x,
          y: placement.position.y,
          width: VIDEO_GENERATION_NODE_WIDTH,
          height: 320,
        },
      });
      finishNodePlacementReservation(placement.reservationId, [result.node]);
      setNodes((current) => [...current, makeFlowNode(result.node)]);
      setNotice("新文本节点已创建");
      if (!position) window.setTimeout(() => {
        void setCenter(
          result.node.x + result.node.width / 2,
          result.node.y + result.node.height / 2,
          { zoom: 1, duration: 350 },
        );
      }, 60);
    } catch (error) {
      finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setCenter, setNodes]);

  const addPromptVersionNode = useCallback(async (position?: { x: number; y: number }) => {
    if (!activeProjectId) return;
    const placement = reserveNodePlacement(
      activeProjectId,
      position,
      VIDEO_GENERATION_NODE_WIDTH,
      320,
    );
    try {
      const result = await invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: activeProjectId,
          kind: "text",
          title: "内容迭代",
          content: {
            text: "",
            information: "",
            contentNode: true,
            contentType: "plot",
            promptVersions: [],
            activePromptVersionId: "",
            bestPromptVersionId: "",
          },
          source: "manual",
          x: placement.position.x,
          y: placement.position.y,
          width: VIDEO_GENERATION_NODE_WIDTH,
          height: 320,
        },
      });
      finishNodePlacementReservation(placement.reservationId, [result.node]);
      setNodes((current) => [...current, makeFlowNode(result.node)]);
      setNotice("内容迭代节点已创建");
      if (!position) window.setTimeout(() => {
        void setCenter(
          result.node.x + result.node.width / 2,
          result.node.y + result.node.height / 2,
          { zoom: 1, duration: 350 },
        );
      }, 60);
    } catch (error) {
      finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setCenter, setNodes]);

  const addNoteNode = useCallback(async (position?: { x: number; y: number }) => {
    if (!activeProjectId) return;
    const placement = reserveNodePlacement(activeProjectId, position, 300, 200);
    try {
      const result = await invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: activeProjectId,
          kind: "note",
          title: "备注",
          content: { text: "" },
          source: "manual",
          x: placement.position.x,
          y: placement.position.y,
          width: 300,
          height: 200,
        },
      });
      finishNodePlacementReservation(placement.reservationId, [result.node]);
      setNodes((current) => [...current, makeFlowNode(result.node)]);
      setNotice("备注节点已创建");
      if (!position) window.setTimeout(() => {
        void setCenter(
          result.node.x + result.node.width / 2,
          result.node.y + result.node.height / 2,
          { zoom: 1, duration: 350 },
        );
      }, 60);
    } catch (error) {
      finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setCenter, setNodes]);

  const addEmptyFolder = useCallback(async (position?: { x: number; y: number }) => {
    if (!activeProjectId || folderGroupingBusy) return;
    const placement = reserveNodePlacement(activeProjectId, position, 420, 274.25);
    setFolderGroupingBusy(true);
    try {
      const result = await invoke<CreateEmptyFolderResult>("create_empty_folder", {
        input: {
          canvasId: activeProjectId,
          x: placement.position.x,
          y: placement.position.y,
        },
      });
      const folder = result.parent.nodes.find((node) => node.id === result.folderNodeId);
      if (!folder) throw new Error("新建文件夹后未找到目录节点");
      finishNodePlacementReservation(placement.reservationId, [folder]);
      setNodes(result.parent.nodes.map((record) => ({
        ...makeFlowNode(record),
        selected: record.id === result.folderNodeId,
      })));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      setNotice(`已新建文件夹“${folder.title}”`);
      if (!position) window.setTimeout(() => {
        void setCenter(
          folder.x + folder.width / 2,
          folder.y + folder.height / 2,
          { zoom: 1, duration: 350 },
        );
      }, 60);
    } catch (error) {
      finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeProjectId, finishNodePlacementReservation, folderGroupingBusy, makeFlowNode, reportError, reserveNodePlacement, setEdges, setNodes, setCenter]);

  const addVideoNode = useCallback(async (
    position?: { x: number; y: number },
    storyboardReferenceCompiler = false,
  ) => {
    if (!activeProjectId) return;
    const initialHeight = storyboardReferenceCompiler
      ? videoGenerationAutoHeight([], 0, VIDEO_GENERATION_NODE_WIDTH, true)
      : VIDEO_NODE_BASE_HEIGHT;
    const placement = reserveNodePlacement(
      activeProjectId,
      position,
      VIDEO_GENERATION_NODE_WIDTH,
      initialHeight,
    );
    const visibleVideoModules = workflowModules.filter((module) => (
      !module.deletedAt
      && module.capability === "video-generation"
      && workflowModuleVisibleIds.includes(module.id)
    ));
    const defaultWorkflowModule = storyboardReferenceCompiler
      ? visibleVideoModules.find((module) => module.variant === "reference-to-video")
      ?? visibleVideoModules[0]
      : visibleVideoModules[0];
    const defaultPreset = videoRegenerationPresets.presets.find(
      (preset) => preset.id === videoRegenerationPresets.defaultPresetId,
    );
    const nodeDefaults = storyboardReferenceCompiler
      ? {
        ...videoGenerationDefaults,
        generationMode: "reference-to-video" as VideoGenerationMode,
        workflowModuleId: defaultWorkflowModule?.id ?? "",
        workflowModuleRevision: defaultWorkflowModule?.revision ?? "",
        generationDiffusionModelName: defaultWorkflowModule?.defaults.diffusionModelName
          ?? videoGenerationDefaults.generationDiffusionModelName,
      }
      : {
        ...videoGenerationDefaults,
        generationMode: defaultWorkflowModule?.variant as VideoGenerationMode ?? videoGenerationDefaults.generationMode,
        workflowModuleId: defaultWorkflowModule?.id ?? "",
        workflowModuleRevision: defaultWorkflowModule?.revision ?? "",
        generationDiffusionModelName: defaultWorkflowModule?.defaults.diffusionModelName
          ?? videoGenerationDefaults.generationDiffusionModelName,
      };
    try {
      const result = await invoke<CreateNodeResult>("create_node", {
        input: {
          canvasId: activeProjectId,
          kind: "video-generation",
          title: storyboardReferenceCompiler ? "智能视频生成" : "视频生成",
          content: {
            provider: "",
            model: "",
            status: "idle",
            secondarySamplingEnabled: false,
            ...nodeDefaults,
            ...(defaultPreset ? videoPresetNodePatch(
              defaultPreset.settings, workflowUsesSharedPrimarySteps(defaultWorkflowModule),
            ) : {}),
            ...(storyboardReferenceCompiler ? { storyboardReferenceCompiler: true } : {}),
            manualHeight: initialHeight,
            layoutTextInputCount: 0,
          },
          source: "manual",
          x: placement.position.x,
          y: placement.position.y,
          width: VIDEO_GENERATION_NODE_WIDTH,
          height: initialHeight,
        },
      });
      finishNodePlacementReservation(placement.reservationId, [result.node]);
      setNodes((current) => [...current, makeFlowNode(result.node)]);
      setNotice(storyboardReferenceCompiler ? "智能视频生成节点已创建" : "视频生成节点已创建");
      if (!position) window.setTimeout(() => {
        void setCenter(
          result.node.x + result.node.width / 2,
          result.node.y + result.node.height / 2,
          { zoom: 1, duration: 350 },
        );
      }, 60);
    } catch (error) {
      finishNodePlacementReservation(placement.reservationId);
      reportError(error);
    }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setCenter, setNodes, videoGenerationDefaults, videoRegenerationPresets, workflowModuleVisibleIds, workflowModules]);

  const addImageGenerationNode = useCallback(async (position?: { x: number; y: number }) => {
    if (!activeProjectId) return;
    const width = 420;
    const visibleImageModules = workflowModules.filter((candidate) => (
      !candidate.deletedAt
      && candidate.capability === "image-generation"
      && workflowModuleVisibleIds.includes(candidate.id)
    ));
    const module = visibleImageModules.find((candidate) => candidate.id === workflowModuleDefaults["image-generation"])
      ?? visibleImageModules[0];
    // The generic node starts with the package's defaults (no values of its own) and then
    // fits its height to what the package draws.
    const operation = module ? workflowPackages[module.id]?.operations.generate : undefined;
    const height = imageGenerationAutoHeight(0, Boolean(operation?.inputs?.some((port) => port.type === "image")), 0);
    const placement = reserveNodePlacement(activeProjectId, position, width, height);
    try {
      const result = await invoke<CreateNodeResult>("create_node", { input: { canvasId: activeProjectId, kind: "image-generation", title: "图片生成", content: { status: "idle", nodeShell: WORKFLOW_NODE_SHELL, nodeShellVersion: NODE_SHELL_VERSION, operation: "generate", workflowModuleId: module?.id ?? "", workflowModuleRevision: module?.revision ?? "", activeTextInputId: "", controlValues: {}, seedMode: "random", seed: "" }, source: "manual", x: placement.position.x, y: placement.position.y, width, height } });
      finishNodePlacementReservation(placement.reservationId, [result.node]);
      setNodes((current) => [...current, makeFlowNode(result.node)]);
      setNotice("图片生成节点已创建");
    } catch (error) { finishNodePlacementReservation(placement.reservationId); reportError(error); }
  }, [activeProjectId, finishNodePlacementReservation, makeFlowNode, reportError, reserveNodePlacement, setNodes, workflowModuleDefaults, workflowModuleVisibleIds, workflowModules, workflowPackages]);

  const executeImageNode = useCallback(async (targetId: string, placementSourceId?: string, promptRequest?: WebImagePromptRequest) => {
    const webPromptRequest = import.meta.env.MODE === "web" ? promptRequest : undefined;
    await flushNodePatches(import.meta.env.MODE === "web"
      ? [targetId, ...edgesSnapshot.current.filter((edge) => edge.target === targetId).map((edge) => edge.source)]
      : [targetId]);
    const flowNode = nodesSnapshot.current.find((node) => node.id === targetId);
    if (!flowNode) return;
    const target = recordAtCurrentFlowPosition(flowNode);
    const placementSourceFlowNode = placementSourceId
      ? nodesSnapshot.current.find((node) => node.id === placementSourceId)
      : undefined;
    const placementSource = placementSourceFlowNode
      ? recordAtCurrentFlowPosition(placementSourceFlowNode)
      : undefined;
    const moduleId = typeof target.content.workflowModuleId === "string" ? target.content.workflowModuleId : workflowModuleDefaults["image-generation"] ?? "";
    // CANVAS-024c: the generic node. What it needs and sends comes from the package.
    const operation: OperationDescription | undefined = workflowPackages[moduleId]?.operations.generate;
    const nodeContent = convertLegacyImageNodeContent(target.content, operation);
    const controlValues = nodeContent.controlValues && typeof nodeContent.controlValues === "object"
      && !Array.isArray(nodeContent.controlValues)
      ? nodeContent.controlValues as ControlValues
      : {};
    const recordsById = new Map(
      nodesSnapshot.current.map((node) => [node.id, node.data.record]),
    );
    const connectedTextInputs = edgesSnapshot.current
      .filter((edge) => edge.target === targetId)
      .map((edge) => recordsById.get(edge.source))
      .filter((record): record is NodeRecord => record?.kind === "text");
    const textInputs = orderedNodeRecordsFromContent(
      target.content,
      "textInputOrder",
      connectedTextInputs,
    );
    const connectedImageInputs = edgesSnapshot.current
      .filter((edge) => edge.target === targetId)
      .map((edge) => recordsById.get(edge.source))
      .filter((record): record is NodeRecord => (
        Boolean(record) && videoInputMediaKind(record!) === "image"
      ));
    const imageInputs = orderedNodeRecordsFromContent(
      target.content,
      "mediaInputOrder",
      connectedImageInputs,
    );
    // A connected image goes as its local file when there is one, else as the ComfyUI output.
    const imageItems = imageInputs.map((record): WorkflowMediaItem | null => {
      if (typeof record.content.assetPath === "string" && record.content.assetPath.trim()) {
        return { path: record.content.assetPath.trim() };
      }
      const mapped = mappedComfyOutputPath(comfyOutputRootRef.current, {
        filename: typeof record.content.filename === "string" ? record.content.filename : "",
        subfolder: typeof record.content.subfolder === "string" ? record.content.subfolder : "",
        fileType: typeof record.content.fileType === "string" ? record.content.fileType : "",
      });
      if (mapped) return { path: mapped };
      const output = comfyOutputFromContent(record.content);
      return output ? { output } : null;
    });
    const positiveInput = webPromptRequest?.kind === "text"
      ? textInputs.find((input) => input.id === webPromptRequest.promptNodeId) ?? null
      : activeTextInputFromContent(target.content, textInputs);
    const promptFromInput = (input: NodeRecord | null): string => {
      if (!input) return "";
      const content = isContentIterationContent(input.content)
        ? manualSavedPromptContent(input.content) ?? input.content
        : input.content;
      return activePromptVersionFromContent(content)?.text ?? textFromContent(content);
    };
    const prompt = webPromptRequest?.kind === "snapshot"
      ? webPromptRequest.prompt : promptFromInput(positiveInput).trim();
    const promptSourceNodeId = webPromptRequest?.kind === "snapshot"
      ? webPromptRequest.promptSourceNodeId : positiveInput?.id ?? "";
    // Regenerating from a recorded image keeps that image's negative prompt.
    const requestValues: ControlValues = webPromptRequest?.kind === "snapshot"
      && operation?.controls?.some((control) => control.id === "negativePrompt")
      ? { ...controlValues, negativePrompt: webPromptRequest.negativePrompt }
      : controlValues;
    const request = operation
      ? buildOperationRequest("generate", operation, requestValues, {
        text: positiveInput || webPromptRequest?.kind === "snapshot" ? [{ text: prompt }] : [],
        image: imageItems.filter((item): item is WorkflowMediaItem => Boolean(item)),
      }, {
        seedMode: nodeContent.seedMode === "fixed" ? "fixed" : "random",
        seed: typeof nodeContent.seed === "string" ? nodeContent.seed : "",
      })
      : null;
    const requestProblem = !moduleId
      ? "请先选择图片生成方案"
      : !operation || !request
        ? workflowPackageFailures[moduleId] ? `方案无法使用：${workflowPackageFailures[moduleId]}` : "方案描述尚未读取完成，请稍后再试"
        : imageItems.some((item) => !item)
          ? "接入图片缺少本地文件路径，无法提交到 ComfyUI"
          : !positiveInput && webPromptRequest?.kind !== "snapshot" && operation.inputs?.some((port) => port.type === "text" && (port.min ?? 0) > 0)
            ? "请通过连线接入正向提示词文本节点"
            : operationRequestError(operation, request);
    if (requestProblem || !operation || !request) {
      const message = requestProblem || "方案描述尚未读取完成，请稍后再试";
      changeNode(targetId, { content: { ...nodeContent, status: "invalid", validationMessage: message } });
      setNotice(message);
      return;
    }
    // What the generated image records about its settings (effective values, defaults included).
    const effective = (id: string): unknown => {
      const control = operation.controls?.find((candidate) => candidate.id === id);
      return control ? controlValue(control, request.values) : undefined;
    };
    const negativePrompt = typeof effective("negativePrompt") === "string" ? String(effective("negativePrompt")).trim() : "";
    const width = Number(effective("width")) || 1024;
    const height = Number(effective("height")) || 1024;
    const imageLoraName = typeof effective("loraName") === "string" ? String(effective("loraName")).trim() : "";
    const effectiveUpscaleEnabled = effective("upscaleEnabled") === true;
    const upscaleMegapixels = Number(effective("upscaleMegapixels")) || 8;
    const clientId = crypto.randomUUID();
    const imageRecoverySnapshot = imageRecoveryGenerationSnapshot({
      kind: "generation",
      prompt,
      negativePrompt,
      promptSourceNodeId,
      sourceGeneratorId: targetId,
      workflowModuleId: moduleId,
      workflowModuleRevision: typeof target.content.workflowModuleRevision === "string"
        ? target.content.workflowModuleRevision
        : "",
      modelName: typeof effective("modelName") === "string" ? String(effective("modelName")) : "",
      width,
      height,
      loraName: imageLoraName,
      upscaleEnabled: effectiveUpscaleEnabled,
      ...(effectiveUpscaleEnabled ? { upscaleMegapixels } : {}),
    });
    const taskSubmittedAt = Date.now();
    let placeholder: NodeRecord;
    try {
      placeholder = await createImageGenerationPlaceholder({
        source: placementSource ?? target,
        clientId,
        width,
        height,
        upscaleEnabled: effectiveUpscaleEnabled,
        snapshot: imageRecoverySnapshot,
        sourceGeneratorId: targetId,
        ...(import.meta.env.MODE === "web" ? { edgeSourceId: targetId } : {}),
        placeBelowSource: Boolean(placementSource),
      });
    } catch (error) {
      changeNode(targetId, {
        content: { ...target.content, status: "invalid", validationMessage: "无法创建图片预览占位节点" },
      });
      reportError(error);
      return;
    }

    ownedComfyClients.current.add(clientId);
    rememberComfyTask({
      clientId,
      nodeId: targetId,
      canvasId: target.canvasId,
      snapshot: imageRecoverySnapshot,
      startedAt: taskSubmittedAt,
      kind: "image-generation",
      placeholderNodeId: placeholder.id,
    });
    cancelledComfyClients.current.delete(clientId);
    registerComfyTask(targetId, clientId);
    const queuedTaskCount = runningComfyClients.current.get(targetId)?.size ?? 1;
    changeNode(targetId, {
      content: {
        ...target.content,
        status: "running",
        executionProgress: null,
        validationMessage: queuedTaskCount > 1
          ? `已提交第 ${queuedTaskCount} 个图片任务，正在等待 ComfyUI 执行…`
          : "正在提交 ComfyUI 图片任务…",
      },
    });
    setNotice(queuedTaskCount > 1
      ? `已为当前图片生成节点排队 ${queuedTaskCount} 个任务`
      : "正在提交 ComfyUI 图片任务…");
    let progressSocket: ComfySocket | null = null;
    let preserveComfyTaskRecord = false;
    try {
      progressSocket = await openComfyProgressSocket(clientId, comfyUiServerUrlRef.current);
      if (cancelledComfyClients.current.has(clientId)) {
        throw new Error("ComfyUI 图片生成已取消");
      }
      // Sampler previews when the package names a preview node.
      const livePreviewNodeId = operation.livePreviewNode ?? "";
      const receivePreview = createComfyPreviewReceiver(
        livePreviewNodeId,
        () => Boolean(livePreviewNodeId) && activeProjectIdRef.current === target.canvasId
          && !document.hidden && !cancelledComfyClients.current.has(clientId)
          && !completedGenerationPlaceholders.current.has(placeholder.id),
        (image) => showGenerationLivePreview(placeholder.id, image),
      );
      progressSocket?.addEventListener("message", (event) => {
        if (cancelledComfyClients.current.has(clientId)) return;
        receivePreview(event.data);
        if (typeof event.data !== "string") return;
        const update = comfyProgressFromSocketData(event.data);
        if (!update) return;
        const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
        const validationMessage = `ComfyUI 正在生成图片：当前步骤 ${update.value}/${update.maximum}`;
        changeNode(targetId, {
          content: {
            ...latest.content,
            status: "running",
            executionProgress: update.progress,
            validationMessage,
          },
        });
        updateGenerationPlaceholder(placeholder.id, {
          status: "running",
          executionProgress: update.progress,
          validationMessage,
        });
      });
      updateGenerationPlaceholder(placeholder.id, {
        validationMessage: "正在提交到远程 ComfyUI…",
      });
      if (cancelledComfyClients.current.has(clientId)) {
        throw new Error("ComfyUI 图片生成已取消");
      }
      const result = await invoke<ComfySubmitResult>("submit_comfyui_workflow_operation", {
        input: {
          serverUrl: comfyUiServerUrlRef.current,
          workflowModuleId: moduleId,
          clientId,
          ...request,
        },
      });
      const [firstOutput, ...additionalOutputs] = result.outputs;
      if (!firstOutput) throw new Error("ComfyUI 没有返回图片输出");
      const generationElapsedSeconds = validExecutionElapsedSeconds(result.executionElapsedSeconds);

      const imageContent = (output: typeof firstOutput): JsonObject => {
        const assetPath = output.assetPath || mappedComfyOutputPath(comfyOutputRootRef.current, {
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
        });
        return {
          imageUrl: output.url,
          ...(assetPath ? { assetPath } : {}),
          originalName: output.filename,
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
          seed: result.seed,
          comfyPromptId: result.promptId,
          comfyServerUrl: comfyUiServerUrlRef.current,
          sourceGeneratorId: targetId,
          promptSourceNodeId,
          generationPrompt: prompt,
          generationNegativePrompt: negativePrompt,
          generationWorkflowModuleId: moduleId,
          generationWorkflowModuleRevision: typeof target.content.workflowModuleRevision === "string"
            ? target.content.workflowModuleRevision
            : "",
          generationModelName: typeof result.modelName === "string" ? result.modelName : "",
          generationWidth: width,
          generationHeight: height,
          ...(effectiveUpscaleEnabled ? { generationUpscaleMegapixels: upscaleMegapixels } : {}),
          generationLoraName: imageLoraName,
          upscaleEnabled: effectiveUpscaleEnabled,
          generationControlValues: request.values,
          ...(generationElapsedSeconds === null ? {} : { generationElapsedSeconds }),
        };
      };
      await completeGenerationPlaceholder(
        placeholder.id,
        result.outputs.length > 1 ? "图片预览 1" : "图片预览",
        imageContent(firstOutput),
      );

      const createdNodes: CanvasFlowNode[] = [];
      const createdEdges: Edge[] = [];
      for (const [index, output] of additionalOutputs.entries()) {
        const previewWidth = 420;
        const shapedOutput = await withGeneratedImageLayout(imageContent(output), previewWidth, measureImageUrl);
        const previewHeight = shapedOutput.height ?? Math.min(
          1200,
          Math.max(180, Math.round(previewWidth * height / width) + GENERATED_IMAGE_CHROME_HEIGHT),
        );
        const position = import.meta.env.MODE === "web" && placementSource
          ? generatedPreviewPositionBelow(placementSource, [
            ...nodesSnapshot.current.map(recordAtCurrentFlowPosition),
            ...incomingPlacementReservations.current,
            placeholder,
            ...createdNodes.map(recordAtCurrentFlowPosition),
          ], previewWidth, previewHeight)
          : { x: target.x + target.width + 116 + index * 36, y: target.y + 36 + index * 36 };
        const preview = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: target.canvasId,
            kind: "generated-image",
            title: `图片预览 ${index + 2}`,
            content: shapedOutput.content,
            source: "comfyui",
            x: position.x,
            y: position.y,
            width: previewWidth,
            height: previewHeight,
          },
        });
        const edgeResult = await invoke<EdgeRecord>("create_edge", {
          input: {
            canvasId: target.canvasId,
            sourceNodeId: targetId,
            targetNodeId: preview.node.id,
            kind: "output",
            metadata: {},
          },
        });
        createdNodes.push(makeFlowNode(preview.node));
        createdEdges.push(toFlowEdge(edgeResult));
      }
      if (createdNodes.length) {
        setNodes((current) => [...current, ...createdNodes]);
        setEdges((current) => [...current, ...createdEdges]);
      }
      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      changeNode(targetId, {
        content: {
          ...latest.content,
          status: "succeeded",
          executionProgress: 100,
          validationMessage: effectiveUpscaleEnabled ? "已生成放大图" : "图片生成完成",
        },
      });
      setNotice(effectiveUpscaleEnabled ? "图片生成与放大完成" : "图片生成完成");
    } catch (error) {
      if (cancelledComfyClients.current.has(clientId)) return;
      const message = error instanceof Error ? error.message : String(error);
      try {
        await finalizeGenerationPlaceholder(placeholder, {
          status: "invalid",
          executionProgress: null,
          validationMessage: `图片生成失败：${message}`,
        });
      } catch {
        // Keep the original ComfyUI error visible on the source node.
        preserveComfyTaskRecord = true;
      }
      const latest = nodesSnapshot.current.find((node) => node.id === targetId)?.data.record ?? target;
      changeNode(targetId, {
        content: { ...latest.content, status: "invalid", executionProgress: null, validationMessage: message },
      });
      reportError(error);
    } finally {
      progressSocket?.close();
      cancelledComfyClients.current.delete(clientId);
      ownedComfyClients.current.delete(clientId);
      if (!preserveComfyTaskRecord) forgetComfyTask(clientId);
      unregisterComfyTask(targetId, clientId);
      clearGenerationLivePreview(placeholder.id);
    }
  }, [changeNode, clearGenerationLivePreview, completeGenerationPlaceholder, createImageGenerationPlaceholder, finalizeGenerationPlaceholder, flushNodePatches, forgetComfyTask, imageRecoveryGenerationSnapshot, makeFlowNode, registerComfyTask, rememberComfyTask, reportError, setEdges, setNodes, showGenerationLivePreview, unregisterComfyTask, updateGenerationPlaceholder, workflowModuleDefaults, workflowPackageFailures, workflowPackages]);
  executeImageNodeRef.current = executeImageNode;

  const upscaleGeneratedImage = useCallback(async (previewId: string) => {
    const previewNode = nodesSnapshot.current.find(
      (node) => node.id === previewId && node.data.record.kind === "generated-image",
    );
    if (!previewNode) {
      setNotice("无法放大：找不到图片预览节点");
      return;
    }
    const preview = recordAtCurrentFlowPosition(previewNode);
    if (preview.content.generationPlaceholder === true) {
      setNotice("当前图片仍在生成中");
      return;
    }
    const source = comfyOutputFromContent(preview.content);
    if (!source) {
      setNotice("无法放大：当前图片缺少 ComfyUI 输出文件信息");
      return;
    }
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    const sourceGenerator = sourceGeneratorId
      ? nodesSnapshot.current.find((node) => node.id === sourceGeneratorId)?.data.record
      : undefined;
    // CANVAS-024c: the toolbar runs a package's upscaleImage operation (the image's own
    // package if it has one, else the default image module's, else the first offering it).
    const generatingModuleId = typeof preview.content.generationWorkflowModuleId === "string"
      ? preview.content.generationWorkflowModuleId
      : "";
    const moduleId = upscaleModuleFor(
      generatingModuleId,
      workflowModuleDefaults["image-generation"] ?? "",
      workflowModules.filter((module) => !module.deletedAt && module.capability === "image-generation").map((module) => module.id),
      workflowPackages,
    );
    const upscaleOperation = moduleId ? workflowPackages[moduleId]?.operations[UPSCALE_OPERATION] : undefined;
    if (!moduleId || !upscaleOperation) {
      setNotice("无法放大：没有提供图片放大的生成方案");
      return;
    }
    const sourceGeneratorValues = sourceGenerator
      ? convertLegacyImageNodeContent(sourceGenerator.content, workflowPackages[
        typeof sourceGenerator.content.workflowModuleId === "string" ? sourceGenerator.content.workflowModuleId : ""
      ]?.operations.generate).controlValues as ControlValues | undefined
      : undefined;
    const megapixels = Number(
      preview.content.generationUpscaleMegapixels
      ?? sourceGeneratorValues?.upscaleMegapixels
      ?? 8,
    );
    const upscaleRequest = buildOperationRequest(UPSCALE_OPERATION, upscaleOperation, { megapixels }, {
      image: [{ output: source }],
    }, { seedMode: "random", seed: "" });
    const upscaleProblem = operationRequestError(upscaleOperation, upscaleRequest);
    if (upscaleProblem) {
      setNotice(`无法放大：${upscaleProblem}`);
      return;
    }
    const upscaleModel = upscaleOperation.controls?.find((control) => control.id === "modelName");
    const imageModelName = upscaleModel && typeof controlValue(upscaleModel, upscaleRequest.values) === "string"
      ? String(controlValue(upscaleModel, upscaleRequest.values))
      : "";
    const sourceWidth = Number(preview.content.generationWidth)
      || Number(sourceGenerator?.content.width)
      || 1280;
    const sourceHeight = Number(preview.content.generationHeight)
      || Number(sourceGenerator?.content.height)
      || 720;
    const aspectRatio = sourceWidth / sourceHeight;
    const outputHeight = Math.max(64, Math.round(Math.sqrt((megapixels * 1_000_000) / aspectRatio)));
    const outputWidth = Math.max(64, Math.round(outputHeight * aspectRatio));
    const clientId = crypto.randomUUID();
    const imageRecoverySnapshot = imageRecoveryGenerationSnapshot({
      kind: "upscale",
      prompt: typeof preview.content.generationPrompt === "string"
        ? preview.content.generationPrompt
        : "",
      negativePrompt: typeof preview.content.generationNegativePrompt === "string"
        ? preview.content.generationNegativePrompt
        : "",
      promptSourceNodeId: typeof preview.content.promptSourceNodeId === "string"
        ? preview.content.promptSourceNodeId
        : "",
      sourceGeneratorId,
      sourcePreviewId: previewId,
      workflowModuleId: moduleId,
      workflowModuleRevision: typeof preview.content.generationWorkflowModuleRevision === "string"
        ? preview.content.generationWorkflowModuleRevision
        : "",
      modelName: imageModelName || (typeof preview.content.generationModelName === "string"
        ? preview.content.generationModelName
        : ""),
      width: outputWidth,
      height: outputHeight,
      loraName: typeof preview.content.generationLoraName === "string"
        ? preview.content.generationLoraName
        : "",
      upscaleEnabled: true,
      upscaleMegapixels: megapixels,
    });
    const taskSubmittedAt = Date.now();
    let placeholder: NodeRecord;
    try {
      placeholder = await createImageGenerationPlaceholder({
        source: preview,
        clientId,
        width: outputWidth,
        height: outputHeight,
        upscaleEnabled: true,
        snapshot: imageRecoverySnapshot,
        title: "图片放大预览（生成中）",
        sourceGeneratorId,
        sourcePreviewId: previewId,
      });
    } catch (error) {
      reportError(error);
      return;
    }
    ownedComfyClients.current.add(clientId);
    rememberComfyTask({
      clientId,
      nodeId: previewId,
      canvasId: preview.canvasId,
      snapshot: imageRecoverySnapshot,
      startedAt: taskSubmittedAt,
      kind: "image-upscale",
      sourceGeneratorId,
      placeholderNodeId: placeholder.id,
    });
    cancelledComfyClients.current.delete(clientId);
    registerComfyTask(previewId, clientId);
    changeNode(previewId, {
      content: {
        ...preview.content,
        status: "running",
        executionProgress: null,
        validationMessage: `正在放大图片（${megapixels.toFixed(1)} MP）…`,
      },
    });
    let progressSocket: ComfySocket | null = null;
    let preserveComfyTaskRecord = false;
    try {
      progressSocket = await openComfyProgressSocket(clientId, comfyUiServerUrlRef.current);
      if (cancelledComfyClients.current.has(clientId)) {
        throw new Error("ComfyUI 图片放大已取消");
      }
      progressSocket?.addEventListener("message", (event) => {
        if (cancelledComfyClients.current.has(clientId)) return;
        const update = comfyProgressFromSocketData(event.data);
        if (!update) return;
        const validationMessage = `ComfyUI 正在放大图片：当前步骤 ${update.value}/${update.maximum}`;
        const latest = nodesSnapshot.current.find((node) => node.id === previewId)?.data.record ?? preview;
        changeNode(previewId, {
          content: {
            ...latest.content,
            status: "running",
            executionProgress: update.progress,
            validationMessage,
          },
        });
        updateGenerationPlaceholder(placeholder.id, {
          status: "running",
          executionProgress: update.progress,
          validationMessage,
        });
      });
      const result = await invoke<ComfySubmitResult>("submit_comfyui_workflow_operation", {
        input: {
          serverUrl: comfyUiServerUrlRef.current,
          workflowModuleId: moduleId,
          clientId,
          ...upscaleRequest,
        },
      });
      const [firstOutput, ...additionalOutputs] = result.outputs;
      if (!firstOutput) throw new Error("ComfyUI 没有返回放大后的图片");
      const imageContent = (output: typeof firstOutput): JsonObject => {
        const assetPath = output.assetPath || mappedComfyOutputPath(comfyOutputRootRef.current, {
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
        });
        return {
          imageUrl: output.url,
          ...(assetPath ? { assetPath } : {}),
          originalName: output.filename,
          filename: output.filename,
          subfolder: output.subfolder,
          fileType: output.fileType,
          seed: typeof preview.content.seed === "string" ? preview.content.seed : "",
          comfyPromptId: result.promptId,
          comfyServerUrl: comfyUiServerUrlRef.current,
          sourceGeneratorId,
          sourcePreviewId: previewId,
          promptSourceNodeId: typeof preview.content.promptSourceNodeId === "string"
            ? preview.content.promptSourceNodeId
            : "",
          generationPrompt: typeof preview.content.generationPrompt === "string"
            ? preview.content.generationPrompt
            : "",
          generationNegativePrompt: typeof preview.content.generationNegativePrompt === "string"
            ? preview.content.generationNegativePrompt
            : "",
          generationWorkflowModuleId: moduleId,
          generationWorkflowModuleRevision: typeof preview.content.generationWorkflowModuleRevision === "string"
            ? preview.content.generationWorkflowModuleRevision
            : "",
          generationModelName: typeof result.modelName === "string"
            ? result.modelName
            : typeof preview.content.generationModelName === "string"
              ? preview.content.generationModelName
              : "",
          generationWidth: outputWidth,
          generationHeight: outputHeight,
          generationUpscaleMegapixels: megapixels,
          generationLoraName: typeof preview.content.generationLoraName === "string"
            ? preview.content.generationLoraName
            : "",
          imageUpscale: true,
          upscaleEnabled: true,
          ...(validExecutionElapsedSeconds(result.executionElapsedSeconds) === null
            ? {}
            : { generationElapsedSeconds: validExecutionElapsedSeconds(result.executionElapsedSeconds) }),
        };
      };
      await completeGenerationPlaceholder(
        placeholder.id,
        result.outputs.length > 1 ? "图片放大预览 1" : "图片放大预览",
        imageContent(firstOutput),
      );
      const createdNodes: CanvasFlowNode[] = [];
      const createdEdges: Edge[] = [];
      for (const [index, output] of additionalOutputs.entries()) {
        const shapedOutput = await withGeneratedImageLayout(imageContent(output), 420, measureImageUrl);
        const previewResult = await invoke<CreateNodeResult>("create_node", {
          input: {
            canvasId: preview.canvasId,
            kind: "generated-image",
            title: `图片放大预览 ${index + 2}`,
            content: shapedOutput.content,
            source: "comfyui",
            x: preview.x + preview.width + 116 + index * 36,
            y: preview.y + 36 + index * 36,
            width: 420,
            height: shapedOutput.height ?? Math.min(
              1200,
              Math.max(180, Math.round(420 * outputHeight / outputWidth) + GENERATED_IMAGE_CHROME_HEIGHT),
            ),
          },
        });
        const edgeResult = await invoke<EdgeRecord>("create_edge", {
          input: {
            canvasId: preview.canvasId,
            sourceNodeId: previewId,
            targetNodeId: previewResult.node.id,
            kind: "secondary-output",
            metadata: { imageUpscale: true, megapixels },
          },
        });
        createdNodes.push(makeFlowNode(previewResult.node));
        createdEdges.push(toFlowEdge(edgeResult));
      }
      if (createdNodes.length) setNodes((current) => appendUniqueById(current, createdNodes));
      if (createdEdges.length) setEdges((current) => appendUniqueById(current, createdEdges));
      const latest = nodesSnapshot.current.find((node) => node.id === previewId)?.data.record ?? preview;
      changeNode(previewId, {
        content: {
          ...latest.content,
          status: "succeeded",
          executionProgress: 100,
          validationMessage: "图片放大完成",
        },
      });
      setNotice("图片放大完成");
    } catch (error) {
      if (cancelledComfyClients.current.has(clientId)) return;
      const message = error instanceof Error ? error.message : String(error);
      try {
        await finalizeGenerationPlaceholder(placeholder, {
          status: "invalid",
          executionProgress: null,
          validationMessage: `图片放大失败：${message}`,
        });
      } catch {
        // Preserve the original error on the source preview.
        preserveComfyTaskRecord = true;
      }
      const latest = nodesSnapshot.current.find((node) => node.id === previewId)?.data.record ?? preview;
      changeNode(previewId, {
        content: { ...latest.content, status: "invalid", executionProgress: null, validationMessage: message },
      });
      reportError(error);
    } finally {
      progressSocket?.close();
      cancelledComfyClients.current.delete(clientId);
      ownedComfyClients.current.delete(clientId);
      if (!preserveComfyTaskRecord) forgetComfyTask(clientId);
      unregisterComfyTask(previewId, clientId);
    }
  }, [changeNode, completeGenerationPlaceholder, createImageGenerationPlaceholder, finalizeGenerationPlaceholder, forgetComfyTask, imageRecoveryGenerationSnapshot, makeFlowNode, registerComfyTask, rememberComfyTask, reportError, setEdges, setNodes, unregisterComfyTask, updateGenerationPlaceholder, workflowModuleDefaults, workflowModules, workflowPackages]);
  upscaleGeneratedImageRef.current = upscaleGeneratedImage;

  const regenerateGeneratedImage = useCallback(async (previewId: string) => {
    const preview = nodesSnapshot.current.find(
      (node) => node.id === previewId && node.data.record.kind === "generated-image",
    )?.data.record;
    if (!preview) {
      setNotice("无法重新生成：找不到图片预览节点");
      return;
    }
    if (typeof preview.content.sourcePreviewId === "string") {
      setNotice("图片放大预览不支持重新生成，请回到原始图片重新操作");
      return;
    }
    const sourceGeneratorId = typeof preview.content.sourceGeneratorId === "string"
      ? preview.content.sourceGeneratorId
      : "";
    const generator = sourceGeneratorId
      ? nodesSnapshot.current.find((node) => (
        node.id === sourceGeneratorId && node.data.record.kind === "image-generation"
      ))
      : undefined;
    if (!generator) {
      setNotice("无法重新生成：关联的图片生成节点已被删除");
      return;
    }
    if (import.meta.env.MODE === "web") {
      const promptRequest = imageRegenerationPrompt(preview.content);
      if (!promptRequest) {
        setNotice("无法重新生成：这张图片未记录原始提示词，请从文本节点发起生成");
        return;
      }
      await executeImageNodeRef.current(generator.id, preview.id, promptRequest);
    } else {
      await executeImageNodeRef.current(generator.id, preview.id);
    }
  }, []);
  regenerateGeneratedImageRef.current = regenerateGeneratedImage;

  const openCanvasContextMenu = useCallback((event: MouseEvent | ReactMouseEvent) => {
    event.preventDefault();
    // Read-only canvas: every item in this menu would write.
    if (canvasReadOnlyRef.current) return;
    const flowPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const menuWidth = uiFontSize === "medium" ? 220 : 190;
    const menuHeight = uiFontSize === "medium" ? 410 : 360;
    setCanvasContextMenu({
      screenX: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      screenY: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
      flowX: snapCanvasCoordinate(flowPosition.x),
      flowY: snapCanvasCoordinate(flowPosition.y),
    });
  }, [screenToFlowPosition, uiFontSize]);

  const openNodeContextMenu = useCallback((event: ReactMouseEvent, node: CanvasFlowNode) => {
    event.preventDefault();
    event.stopPropagation();
    if (canvasReadOnlyRef.current) return;
    const flowPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const selectedNodeIds = node.selected
      ? nodesSnapshot.current.filter((candidate) => candidate.selected).map((candidate) => candidate.id)
      : [node.id];
    if (!node.selected) {
      setNodes((current) => current.map((candidate) => ({
        ...candidate,
        selected: candidate.id === node.id,
      })));
    }
    const hasDeletableSelectedNode = selectedNodeIds.some((nodeId) => (
      nodesSnapshot.current.find((candidate) => candidate.id === nodeId)?.data.record.kind !== "folder"
    ));
    const menuWidth = uiFontSize === "medium" ? 252 : 224;
    const menuBaseHeight = node.data.record.kind === "video-generation"
      ? 158
      : node.data.record.kind === "image"
        ? 176
        : node.data.record.kind === "folder" && selectedNodeIds.length === 1
          ? 176
          : 104;
    const menuHeight = menuBaseHeight
      + (["image", "audio", "video", "generated-video"].includes(node.data.record.kind) ? 52 : 0)
      + (hasDeletableSelectedNode ? 52 : 0);
    setCanvasContextMenu({
      screenX: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      screenY: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
      flowX: snapCanvasCoordinate(flowPosition.x),
      flowY: snapCanvasCoordinate(flowPosition.y),
      nodeIds: selectedNodeIds,
      clickedNodeId: node.id,
    });
  }, [screenToFlowPosition, setNodes, uiFontSize]);

  const downstreamNodeIds = useCallback((sourceNodeId: string): string[] => {
    const adjacency = new Map<string, string[]>();
    for (const edge of edgesSnapshot.current) {
      const targets = adjacency.get(edge.source) ?? [];
      targets.push(edge.target);
      adjacency.set(edge.source, targets);
    }
    const collected = new Set<string>();
    const pending = [sourceNodeId];
    while (pending.length) {
      const nodeId = pending.pop()!;
      if (collected.has(nodeId)) continue;
      collected.add(nodeId);
      for (const targetId of adjacency.get(nodeId) ?? []) pending.push(targetId);
    }
    return nodesSnapshot.current
      .filter((node) => collected.has(node.id))
      .map((node) => node.id);
  }, []);

  const groupNodesIntoFolder = useCallback(async (nodeIds: string[]) => {
    if (!activeProjectId || folderGroupingBusy || !nodeIds.length) return;
    if (nodeIds.some((nodeId) => (activeComfyTaskCounts[nodeId] ?? 0) > 0)) {
      setCanvasContextMenu(null);
      setNotice("生成任务运行期间不能移动对应节点，请等待任务结束或先取消任务");
      return;
    }
    const nodeIdSet = new Set(nodeIds);
    const protectedCrossingEdgeCount = edgesSnapshot.current.filter((edge) => (
      protectedGenerationEdgeIds.has(edge.id)
      && nodeIdSet.has(edge.source) !== nodeIdSet.has(edge.target)
    )).length;
    if (protectedCrossingEdgeCount > 0) {
      setCanvasContextMenu(null);
      setNotice("不能跨目录切断视频生成来源连线，请改用“生成链路归入目录”");
      return;
    }
    const crossingEdgeCount = edgesSnapshot.current.filter((edge) => (
      nodeIdSet.has(edge.source) !== nodeIdSet.has(edge.target)
    )).length;
    if (crossingEdgeCount > 0 && !window.confirm(
      `所选范围与目录外还有 ${crossingEdgeCount} 条连线。归入目录后这些跨目录连线会断开，是否继续？`,
    )) {
      setCanvasContextMenu(null);
      return;
    }
    setFolderGroupingBusy(true);
    setCanvasContextMenu(null);
    try {
      await flushPendingPatches();
      const result = await invoke<GroupNodesIntoFolderResult>("group_nodes_into_folder", {
        input: { canvasId: activeProjectId, nodeIds },
      });
      rememberUndoEntry({ kind: "folder-group", grouping: result.undo });
      setNodes(result.parent.nodes.map((record) => ({
        ...makeFlowNode(record),
        selected: record.id === result.folderNodeId,
      })));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      const folderNode = result.parent.nodes.find((node) => node.id === result.folderNodeId);
      const crossingNotice = result.removedCrossingEdgeCount
        ? `，并断开 ${result.removedCrossingEdgeCount} 条跨目录连线`
        : "";
      setNotice(`已将 ${nodeIds.length} 个节点归入“${folderNode?.title ?? "新建目录"}”${crossingNotice}，按 Ctrl+Z 撤销`);
    } catch (error) {
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeComfyTaskCounts, activeProjectId, folderGroupingBusy, flushPendingPatches, makeFlowNode, protectedGenerationEdgeIds, rememberUndoEntry, reportError, setEdges, setNodes]);

  const groupRelatedNodesIntoFolder = useCallback(async (rootNodeId: string) => {
    if (!activeProjectId || folderGroupingBusy || !rootNodeId) return;
    const downstreamIds = downstreamNodeIds(rootNodeId);
    if (downstreamIds.some((nodeId) => (activeComfyTaskCounts[nodeId] ?? 0) > 0)) {
      setCanvasContextMenu(null);
      setNotice("生成任务运行期间不能移动对应节点，请等待任务结束或先取消任务");
      return;
    }
    setFolderGroupingBusy(true);
    setCanvasContextMenu(null);
    try {
      await flushPendingPatches();
      const result = await invoke<GroupNodesIntoFolderResult>("group_related_nodes_into_folder", {
        input: { canvasId: activeProjectId, rootNodeId },
      });
      rememberUndoEntry({ kind: "folder-group", grouping: result.undo });
      setNodes(result.parent.nodes.map((record) => ({
        ...makeFlowNode(record),
        selected: record.id === result.folderNodeId,
      })));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      const folderNode = result.parent.nodes.find((node) => node.id === result.folderNodeId);
      const copiedNotice = result.copiedInputNodeCount
        ? `，其中 ${result.copiedInputNodeCount} 个共享输入已在目录内创建独立副本`
        : "";
      setNotice(
        `已将生成节点、输入素材和下游节点归入“${folderNode?.title ?? "新建目录"}”${copiedNotice}，按 Ctrl+Z 撤销`,
      );
    } catch (error) {
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeComfyTaskCounts, activeProjectId, downstreamNodeIds, folderGroupingBusy, flushPendingPatches, makeFlowNode, rememberUndoEntry, reportError, setEdges, setNodes]);

  const mergeFolders = useCallback(async (folderNodeIds: string[]) => {
    if (!activeProjectId || folderGroupingBusy || folderNodeIds.length < 2) return;
    setFolderGroupingBusy(true);
    setCanvasContextMenu(null);
    try {
      await flushPendingPatches();
      const childCanvasIds = folderNodeIds.map((folderNodeId) => {
        const folder = nodesSnapshot.current.find((node) => node.id === folderNodeId)?.data.record;
        return folder && typeof folder.content.childCanvasId === "string"
          ? folder.content.childCanvasId
          : "";
      });
      if (childCanvasIds.some((childCanvasId) => !childCanvasId)) {
        setNotice("所选目录中存在无法打开的子画布");
        return;
      }
      const childSnapshots = await Promise.all(childCanvasIds.map((childCanvasId) => (
        invoke<WorkspaceSnapshot>("inspect_workspace", { canvasId: childCanvasId })
      )));
      if (childSnapshots.some((snapshot) => snapshot.nodes.some(
        (node) => (activeComfyTaskCounts[node.id] ?? 0) > 0,
      ))) {
        setNotice("目录内有正在运行的生成任务，请等待任务结束或先取消任务");
        return;
      }
      const result = await invoke<MergeFoldersResult>("merge_folders", {
        input: { canvasId: activeProjectId, folderNodeIds },
      });
      rememberUndoEntry({ kind: "folder-merge", merge: result.undo });
      setNodes(result.parent.nodes.map((record) => ({
        ...makeFlowNode(record),
        selected: record.id === result.folderNodeId,
      })));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      const folderNode = result.parent.nodes.find((node) => node.id === result.folderNodeId);
      const deduplicatedNotice = result.deduplicatedInputNodeCount
        ? `，共享输入去重 ${result.deduplicatedInputNodeCount} 个`
        : "";
      setNotice(
        `已将 ${result.sourceFolderCount} 个目录中的 ${result.mergedNodeCount} 个节点合并到“${folderNode?.title ?? "新建目录"}”${deduplicatedNotice}，按 Ctrl+Z 撤销`,
      );
    } catch (error) {
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeComfyTaskCounts, activeProjectId, folderGroupingBusy, flushPendingPatches, makeFlowNode, rememberUndoEntry, reportError, setEdges, setNodes]);

  const loadFolderContentNodes = useCallback(async (
    folderNodeId: string,
    recursive: boolean,
  ): Promise<NodeRecord[]> => {
    const folder = nodesSnapshot.current.find((node) => node.id === folderNodeId)?.data.record;
    const childCanvasId = folder && typeof folder.content.childCanvasId === "string"
      ? folder.content.childCanvasId
      : "";
    if (!childCanvasId) throw new Error("这个目录没有可打开的子画布");
    const pending = [childCanvasId];
    const visited = new Set<string>();
    const collected: NodeRecord[] = [];
    while (pending.length) {
      const canvasId = pending.shift()!;
      if (visited.has(canvasId)) continue;
      visited.add(canvasId);
      const snapshot = await invoke<WorkspaceSnapshot>("inspect_workspace", { canvasId });
      collected.push(...snapshot.nodes);
      if (recursive) {
        for (const node of snapshot.nodes) {
          if (node.kind === "folder" && typeof node.content.childCanvasId === "string") {
            pending.push(node.content.childCanvasId);
          }
        }
      }
    }
    return collected;
  }, []);

  const cancelFolder = useCallback(async (folderNodeId: string) => {
    if (!activeProjectId || folderGroupingBusy) return;
    setFolderGroupingBusy(true);
    setCanvasContextMenu(null);
    try {
      await flushPendingPatches();
      const contentNodes = await loadFolderContentNodes(folderNodeId, false);
      if (contentNodes.some((node) => (activeComfyTaskCounts[node.id] ?? 0) > 0)) {
        setNotice("目录内有正在运行的生成任务，请等待任务结束或先取消任务");
        return;
      }
      const result = await invoke<CancelFolderResult>("cancel_folder", {
        input: { canvasId: activeProjectId, folderNodeId },
      });
      rememberUndoEntry({ kind: "folder-cancel", cancellation: result.undo });
      const movedIds = new Set(result.undo.source.nodes.map((node) => node.id));
      setNodes(result.parent.nodes.map((record) => ({
        ...makeFlowNode(record),
        selected: movedIds.has(record.id),
      })));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      const restoredConnectionNotice = result.undo.restoredSourceEdges.length
        ? `，恢复 ${result.undo.restoredSourceEdges.length} 条视频来源连线`
        : "";
      setNotice(`已取消目录，${result.movedNodeCount} 个节点已移到上一层${restoredConnectionNotice}，按 Ctrl+Z 撤销`);
    } catch (error) {
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeComfyTaskCounts, activeProjectId, folderGroupingBusy, flushPendingPatches, loadFolderContentNodes, makeFlowNode, rememberUndoEntry, reportError, setEdges, setNodes]);

  const deleteFolderWithContents = useCallback(async (folderNodeId: string) => {
    if (!activeProjectId || folderGroupingBusy) return;
    const folder = nodesSnapshot.current.find((node) => node.id === folderNodeId)?.data.record;
    if (!folder || folder.kind !== "folder") return;
    setCanvasContextMenu(null);
    if (!window.confirm(
      `确定删除目录“${folder.title}”及其中全部内容吗？删除后可按 Ctrl+Z 撤销。`,
    )) return;
    setFolderGroupingBusy(true);
    try {
      await flushPendingPatches();
      const contentNodes = await loadFolderContentNodes(folderNodeId, true);
      if (contentNodes.some((node) => (activeComfyTaskCounts[node.id] ?? 0) > 0)) {
        setNotice("目录或子目录内有正在运行的生成任务，请等待任务结束或先取消任务");
        return;
      }
      const result = await invoke<DeleteFolderResult>("delete_folder_tree", {
        input: { canvasId: activeProjectId, folderNodeId },
      });
      rememberUndoEntry({ kind: "folder-delete", deletion: result.undo });
      setNodes(result.parent.nodes.map((record) => makeFlowNode(record)));
      setEdges(result.parent.edges.map(toFlowEdge));
      setCanvasName(result.parent.canvas.name);
      setCanvasPath((current) => current.map((canvas, index) => (
        index === current.length - 1 ? result.parent.canvas : canvas
      )));
      setNotice(`已删除目录及其中 ${result.deletedContentNodeCount} 个节点，按 Ctrl+Z 撤销`);
    } catch (error) {
      reportError(error);
    } finally {
      setFolderGroupingBusy(false);
    }
  }, [activeComfyTaskCounts, activeProjectId, folderGroupingBusy, flushPendingPatches, loadFolderContentNodes, makeFlowNode, rememberUndoEntry, reportError, setEdges, setNodes]);

  const createNodeFromContextMenu = useCallback((kind: "folder" | "text" | "prompt-version" | "note" | "video-generation" | "image-generation" | "storyboard-video-generation") => {
    if (!canvasContextMenu) return;
    const position = { x: canvasContextMenu.flowX, y: canvasContextMenu.flowY };
    setCanvasContextMenu(null);
    if (kind === "folder") void addEmptyFolder(position);
    else if (kind === "text") void addTextNode(position);
    else if (kind === "prompt-version") void addPromptVersionNode(position);
    else if (kind === "note") void addNoteNode(position);
    else if (kind === "image-generation") void addImageGenerationNode(position);
    else void addVideoNode(position, kind === "storyboard-video-generation");
  }, [addEmptyFolder, addImageGenerationNode, addNoteNode, addPromptVersionNode, addTextNode, addVideoNode, canvasContextMenu]);

  useEffect(() => {
    if (!canvasContextMenu) return;
    const closeOnPointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest(".canvas-context-menu")) return;
      setCanvasContextMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCanvasContextMenu(null);
    };
    const closeMenu = () => setCanvasContextMenu(null);
    window.addEventListener("pointerdown", closeOnPointerDown);
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("blur", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", closeOnPointerDown);
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("blur", closeMenu);
    };
  }, [canvasContextMenu]);

  const importMedia = useCallback(
    async (paths: string[], screenPosition: { x: number; y: number }) => {
      if (!activeProjectId) return;
      if (canvasReadOnlyRef.current) {
        setNotice(READ_ONLY_NOTICE);
        return;
      }
      const flowPosition = screenToFlowPosition(screenPosition);
      const basePosition = {
        x: snapCanvasCoordinate(flowPosition.x),
        y: snapCanvasCoordinate(flowPosition.y),
      };
      let imported = 0;
      const failures: string[] = [];
      let nextX = basePosition.x;
      const rowY = basePosition.y;

      for (const path of paths) {
        try {
          const result = await invoke<CreateNodeResult>("import_media", {
            path,
            canvasId: activeProjectId,
            x: nextX,
            y: rowY,
          });
          let importedNode = result.node;
          if (importedNode.kind === "image") {
            const importedAssetPath = typeof importedNode.content.assetPath === "string"
              ? importedNode.content.assetPath
              : "";
            if (importedAssetPath) {
              try {
                const naturalSize = await loadImageNaturalSize(importedAssetPath);
                const aspectRatio = naturalSize.width / naturalSize.height;
                const fittedWidth = aspectRatio < 1
                  ? GENERATED_VIDEO_PORTRAIT_PREVIEW_WIDTH
                  : importedNode.width;
                const fittedHeight = Math.min(
                  2400,
                  fittedWidth / aspectRatio + IMAGE_NODE_CHROME_HEIGHT,
                );
                importedNode = await invoke<NodeRecord>("update_node", {
                  input: {
                    id: importedNode.id,
                    width: fittedWidth,
                    height: fittedHeight,
                    content: {
                      ...importedNode.content,
                      aspectRatio,
                      naturalWidth: naturalSize.width,
                      naturalHeight: naturalSize.height,
                      imageLayoutVersion: 1,
                    },
                  },
                });
              } catch {
                // Fall back to the existing on-load ratio correction if metadata cannot be read here.
              }
            }
          } else if (importedNode.kind === "video") {
            // Web drops read the ratio locally before upload, so the node appears at its final generated-video-style size.
            const metadata = takeUploadedVideoMetadata(path);
            const layout = metadata ? videoAssetLayout(metadata.width, metadata.height) : null;
            if (layout) {
              try {
                importedNode = await invoke<NodeRecord>("update_node", {
                  input: {
                    id: importedNode.id,
                    width: layout.width,
                    height: layout.height,
                    content: { ...importedNode.content, ...layout.content },
                  },
                });
              } catch {
                // Fall back to the existing on-load ratio correction.
              }
            }
          }
          const placement = reserveNodePlacement(
            activeProjectId,
            {
              x: nextX,
              y: rowY,
            },
            importedNode.width,
            importedNode.height,
          );
          try {
            importedNode = await invoke<NodeRecord>("update_node", {
              input: {
                id: importedNode.id,
                x: placement.position.x,
                y: placement.position.y,
              },
            });
            finishNodePlacementReservation(placement.reservationId, [importedNode]);
            nextX = placement.position.x + importedNode.width + CANVAS_GRID_SIZE;
          } catch (error) {
            finishNodePlacementReservation(placement.reservationId);
            throw error;
          }
          setNodes((current) => [...current, makeFlowNode(importedNode)]);
          imported += 1;
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }

      if (imported && !failures.length) {
        setNotice(`已导入 ${imported} 个媒体文件`);
      } else if (imported) {
        setNotice(`已导入 ${imported} 个媒体文件，${failures.length} 个文件未导入`);
      } else {
        setNotice(`媒体导入失败：${failures[0] ?? "没有可用文件"}`);
      }
    },
    [activeProjectId, finishNodePlacementReservation, makeFlowNode, reserveNodePlacement, screenToFlowPosition, setNodes],
  );

  const dropEventHandlers = useRef({ importMedia, reportError });
  dropEventHandlers.current = { importMedia, reportError };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const registerDropHandler = async () => {
      unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (disposed) return;
        if (!activeProjectIdRef.current) return;
        if (event.payload.type === "enter") {
          externalFileDragActive.current = event.payload.paths.some((path) => path.trim());
          setDropActive(externalFileDragActive.current);
          return;
        }
        if (event.payload.type === "over") {
          setDropActive(externalFileDragActive.current);
          return;
        }
        if (event.payload.type === "leave") {
          externalFileDragActive.current = false;
          setDropActive(false);
          return;
        }
        const paths = event.payload.paths.filter((path) => path.trim());
        externalFileDragActive.current = false;
        setDropActive(false);
        if (!paths.length) return;
        const ratio = window.devicePixelRatio || 1;
        void dropEventHandlers.current.importMedia(paths, {
          x: event.payload.position.x / ratio,
          y: event.payload.position.y / ratio,
        });
      });
      if (disposed) unlisten();
    };

    void registerDropHandler().catch((error) => dropEventHandlers.current.reportError(error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const connectionValidationError = useCallback(
    (
      connection: Connection | Edge,
      validationEdges: Edge[] = edges,
    ): string | null => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return "无效的节点连接";
      }
      const source = contentNodes.find((node) => node.id === connection.source)?.data.record;
      const target = contentNodes.find((node) => node.id === connection.target)?.data.record;
      if (!source || !target) return "找不到要连接的节点";
      if (validationEdges.some(
        (edge) => edge.source === connection.source && edge.target === connection.target,
      )) {
        return "这两个节点已经连接";
      }

      const sourceIsContent = source.kind === "text" && isContentIterationContent(source.content);
      const targetIsContent = target.kind === "text" && isContentIterationContent(target.content);
      if (sourceIsContent && targetIsContent) {
        const derivationEdges = validationEdges.filter((edge) => {
          const edgeKind = (edge.data as CanvasEdgeData | undefined)?.record?.kind;
          return edgeKind === "content-derivation" || edgeKind === "scene-branch";
        });
        const visited = new Set<string>();
        const pending = [target.id];
        while (pending.length) {
          const current = pending.pop()!;
          if (current === source.id) return "这条关联会形成内容循环";
          if (visited.has(current)) continue;
          visited.add(current);
          derivationEdges
            .filter((edge) => edge.source === current)
            .forEach((edge) => pending.push(edge.target));
        }
        return null;
      }
      if (targetIsContent) {
        return "内容迭代节点的左侧只能连接另一个内容迭代节点";
      }
      if (sourceIsContent && target.kind !== "video-generation" && target.kind !== "image-generation") {
        return "内容迭代节点只能连接下游内容、视频生成或图片生成节点";
      }
      if (target.kind === "image-generation") {
        if (source.kind === "text") return null;
        const imageModuleId = typeof target.content.workflowModuleId === "string"
          ? target.content.workflowModuleId
          : workflowModuleDefaults["image-generation"] ?? "";
        const imageModule = workflowModules.find((module) => (
          !module.deletedAt
          && module.id === imageModuleId
          && module.capability === "image-generation"
        ));
        if (imageModule?.variant !== "image-edit" || videoInputMediaKind(source) !== "image") {
          return "当前图片方案只允许连接文本或提示词迭代节点";
        }
        const imageCount = validationEdges
          .filter((edge) => edge.target === target.id)
          .map((edge) => contentNodes.find((node) => node.id === edge.source)?.data.record)
          .filter((record): record is NodeRecord => Boolean(record) && videoInputMediaKind(record!) === "image")
          .length;
        // CANVAS-031a: the package's image port max (packages without one keep the old limit).
        return imageConnectionLimitError(
          imageModule ? workflowPackages[imageModule.id]?.operations.generate : undefined,
          imageCount,
        );
      }
      const sourceMediaKind = videoInputMediaKind(source);
      if (!(source.kind === "text" || sourceMediaKind) || target.kind !== "video-generation") {
        return "只能连接到视频生成节点";
      }

      if (source.kind === "text" && validationEdges.some((edge) => (
        edge.source === source.id
        && edge.target !== target.id
        && contentNodes.some((node) => node.id === edge.target && node.data.record.kind === "video-generation")
      ))) {
        return "一个文本或内容迭代节点只能连接一个视频生成或智能视频生成节点";
      }

      const mode = videoGenerationModeFromContent(target.content);
      if (mode === "text-to-video" && source.kind !== "text") {
        return "文生视频只允许连接文字节点";
      }
      if (mode === "first-last-frame") {
        if (sourceMediaKind === "audio" || sourceMediaKind === "video") {
          return "首尾帧模式不能连接音频或视频";
        }
        if (sourceMediaKind === "image") {
          const imageCount = validationEdges
            .filter((edge) => edge.target === target.id)
            .map((edge) => contentNodes.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => Boolean(record) && videoInputMediaKind(record!) === "image")
            .length;
          if (imageCount >= 2) return "首尾帧模式最多只能连接两张图片";
        }
      }
      if (mode === "image-to-video") {
        if (sourceMediaKind === "audio" || sourceMediaKind === "video") {
          return "图生视频模式不能连接音频或视频参考";
        }
        if (sourceMediaKind === "image") {
          const imageCount = validationEdges
            .filter((edge) => edge.target === target.id)
            .map((edge) => contentNodes.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => Boolean(record) && videoInputMediaKind(record!) === "image")
            .length;
          if (imageCount >= 1) return "图生视频模式只能连接一张首帧图片";
        }
      }
      if (mode === "last-frame-to-video") {
        if (sourceMediaKind === "audio" || sourceMediaKind === "video") {
          return "尾帧生视频模式不能连接音频或视频参考";
        }
        if (sourceMediaKind === "image") {
          const imageCount = validationEdges
            .filter((edge) => edge.target === target.id)
            .map((edge) => contentNodes.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => Boolean(record) && videoInputMediaKind(record!) === "image")
            .length;
          if (imageCount >= 1) return "尾帧生视频模式只能连接一张尾帧图片";
        }
      }
      if (
        referenceConnectionLimitApplies(target, mode)
        && (sourceMediaKind === "image" || sourceMediaKind === "audio")
      ) {
        const connected = referenceCounts(
          validationEdges
            .filter((edge) => edge.target === target.id)
            .map((edge) => contentNodes.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => Boolean(record))
            .map((record) => videoInputMediaKind(record)),
        );
        const limitError = referenceConnectionError(
          connected,
          [sourceMediaKind],
          referenceLimits(referenceModuleFor(target.content, workflowModules, workflowModuleDefaults)),
        );
        if (limitError) return limitError;
      }

      return null;
    },
    [contentNodes, edges, workflowModuleDefaults, workflowModules, workflowPackages],
  );

  // Same batch as connectNodes picks, so hovering, dropping and connecting agree on
  // refusing the whole multi-selection when it would overflow a reference node.
  const referenceBatchError = useCallback(
    (sourceId: string, targetId: string, nodes: CanvasFlowNode[], currentEdges: Edge[]): string | null => {
      const target = nodes.find((node) => node.id === targetId)?.data.record;
      if (!target || !referenceConnectionLimitApplies(target, videoGenerationModeFromContent(target.content))) {
        return null;
      }
      return referenceBatchConnectionError(
        sourceId,
        targetId,
        nodes.map((node) => ({
          id: node.id,
          selected: Boolean(node.selected),
          kind: node.data.record.kind,
          mediaKind: videoInputMediaKind(node.data.record),
        })),
        currentEdges,
        referenceLimits(referenceModuleFor(target.content, workflowModules, workflowModuleDefaults)),
      );
    },
    [workflowModuleDefaults, workflowModules],
  );

  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      // A multi-selection that would overflow a reference node is refused as a whole,
      // including while hovering over a source that is itself already connected.
      if (
        connection.source
        && connection.target
        && referenceBatchError(connection.source, connection.target, contentNodes, edges)
      ) {
        return false;
      }
      const validationError = connectionValidationError(connection);
      if (!validationError) return true;
      if (validationError !== "这两个节点已经连接" || !connection.source || !connection.target) {
        return false;
      }
      const targetNode = contentNodes.find((node) => node.id === connection.target);
      if (targetNode?.data.record.kind !== "video-generation" && targetNode?.data.record.kind !== "image-generation") return false;
      const sourceNode = contentNodes.find((node) => node.id === connection.source);
      if (!sourceNode?.selected) return false;
      return contentNodes.some((node) => (
        node.selected
        && (node.data.record.kind === "text" || videoInputMediaKind(node.data.record) !== null)
        && !edges.some((edge) => (
          edge.source === node.id && edge.target === connection.target
        ))
      ));
    },
    [connectionValidationError, contentNodes, edges, referenceBatchError],
  );

  const connectNodes = useCallback(
    async (connection: Connection) => {
      if (!activeProjectId) return;
      const sourceNode = nodesSnapshot.current.find((node) => node.id === connection.source);
      const targetNode = nodesSnapshot.current.find((node) => node.id === connection.target);
      if (!sourceNode || !targetNode || !connection.target) {
        setNotice("找不到要连接的节点");
        return;
      }
      const sourceIsContent = sourceNode.data.record.kind === "text"
        && isContentIterationContent(sourceNode.data.record.content);
      const targetIsContent = targetNode.data.record.kind === "text"
        && isContentIterationContent(targetNode.data.record.content);
      if (sourceIsContent && targetIsContent) {
        const validationError = connectionValidationError(connection, edgesSnapshot.current);
        if (validationError) {
          setNotice(validationError);
          return;
        }
        try {
          const record = await invoke<EdgeRecord>("create_edge", {
            input: {
              canvasId: activeProjectId,
              sourceNodeId: sourceNode.id,
              targetNodeId: targetNode.id,
              kind: "content-derivation",
              metadata: {
                relation: "content-derivation",
                sourceKind: "content",
                targetKind: "content",
                captureInitialVersionSources: true,
              },
            },
          });
          setEdges((current) => appendUniqueById(current, [toFlowEdge(record)]));
          setNotice(`已建立“${sourceNode.data.record.title}”到“${targetNode.data.record.title}”的内容关联`);
        } catch (error) {
          reportError(error);
        }
        return;
      }
      const inputKinds = new Set(["text", "image", "audio", "video"]);
      const selectedInputNodes = sourceNode.selected && inputKinds.has(sourceNode.data.record.kind)
        ? nodesSnapshot.current.filter((node) => (
          node.selected && inputKinds.has(node.data.record.kind)
        ))
        : [sourceNode];
      const batchIsTextOnly = selectedInputNodes.every(
        (node) => node.data.record.kind === "text",
      );
      const batchUsesHorizontalPromptOrder = selectedInputNodes.length > 1
        && batchIsTextOnly
        && selectedInputNodes.every((node) => (
          isContentIterationContent(node.data.record.content)
        ));
      if (selectedInputNodes.length > 1) {
        selectedInputNodes.sort((left, right) => {
          if (!batchIsTextOnly || batchUsesHorizontalPromptOrder) {
            return left.position.x - right.position.x
              || left.position.y - right.position.y
              || left.id.localeCompare(right.id);
          }
          const leftTitle = left.data.record.title.trim() || "未命名文本";
          const rightTitle = right.data.record.title.trim() || "未命名文本";
          return leftTitle.localeCompare(rightTitle, "zh-CN", {
            numeric: true,
            sensitivity: "base",
          }) || left.id.localeCompare(right.id);
        });
      }
      const batchSources = selectedInputNodes.length > 1 ? selectedInputNodes : [sourceNode];
      const alreadyConnectedSourceIds = new Set(
        edgesSnapshot.current
          .filter((edge) => edge.target === connection.target)
          .map((edge) => edge.source),
      );
      const sourcesToConnect = batchSources.filter(
        (node) => !alreadyConnectedSourceIds.has(node.id),
      );
      if (!sourcesToConnect.length) {
        setNotice("选中的输入素材已经全部连接");
        return;
      }
      const batchError = referenceBatchError(
        sourceNode.id,
        connection.target,
        nodesSnapshot.current,
        edgesSnapshot.current,
      );
      if (batchError) {
        showGlobalNotice(batchError);
        return;
      }
      const validationEdges = [...edgesSnapshot.current];
      for (const source of sourcesToConnect) {
        const validationConnection: Connection = {
          source: source.id,
          target: connection.target,
          sourceHandle: connection.sourceHandle,
          targetHandle: connection.targetHandle,
        };
        const validationError = connectionValidationError(
          validationConnection,
          validationEdges,
        );
        if (validationError) {
          const sourceTitle = source.data.record.title.trim() || "未命名素材";
          (isConnectionLimitNotice(validationError) ? showGlobalNotice : setNotice)(
            batchSources.length > 1
              ? `批量连接失败：“${sourceTitle}”${validationError}`
              : validationError,
          );
          return;
        }
        validationEdges.push({
          id: `batch-validation:${source.id}`,
          source: source.id,
          target: connection.target,
        });
      }
      try {
        const createdEdges: Edge[] = [];
        const createdSourceIds: string[] = [];
        const failures: string[] = [];
        for (const source of sourcesToConnect) {
          try {
            const record = await invoke<EdgeRecord>("create_edge", {
              input: {
                canvasId: activeProjectId,
                sourceNodeId: source.id,
                targetNodeId: connection.target,
                kind: "input",
                metadata: { sourceKind: source.data.record.kind },
              },
            });
            createdEdges.push(toFlowEdge(record));
            createdSourceIds.push(source.id);
          } catch (error) {
            failures.push(error instanceof Error ? error.message : String(error));
          }
        }
        if (createdEdges.length) {
          setEdges((current) => {
            const currentIds = new Set(current.map((edge) => edge.id));
            return [
              ...current,
              ...createdEdges.filter((edge) => !currentIds.has(edge.id)),
            ];
          });
        }

        if (createdSourceIds.length && targetNode.data.record.kind === "video-generation") {
          const connectedInputRecords = edgesSnapshot.current
            .filter((edge) => edge.target === targetNode.id)
            .map((edge) => nodesSnapshot.current.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => Boolean(record));
          const existingTextRecords = connectedInputRecords.filter(
            (record) => record.kind === "text",
          );
          const existingMediaRecords = connectedInputRecords.filter(
            (record) => record.kind === "image" || record.kind === "audio" || record.kind === "video",
          );
          const existingTextOrder = orderedNodeRecordsFromContent(
            targetNode.data.record.content,
            "textInputOrder",
            existingTextRecords,
          ).map((record) => record.id);
          const existingMediaOrder = orderedNodeRecordsFromContent(
            targetNode.data.record.content,
            "mediaInputOrder",
            existingMediaRecords,
          ).map((record) => record.id);
          const createdTextSourceIds = createdSourceIds.filter((sourceId) => (
            nodesSnapshot.current.find((node) => node.id === sourceId)?.data.record.kind === "text"
          ));
          const createdMediaSourceIds = createdSourceIds.filter((sourceId) => (
            ["image", "audio", "video"].includes(
              nodesSnapshot.current.find((node) => node.id === sourceId)?.data.record.kind ?? "",
            )
          ));
          changeNode(targetNode.id, {
            content: {
              ...targetNode.data.record.content,
              textInputOrder: [...existingTextOrder, ...createdTextSourceIds],
              mediaInputOrder: [...existingMediaOrder, ...createdMediaSourceIds],
            },
          });
        }

        if (createdSourceIds.length && targetNode.data.record.kind === "image-generation") {
          const connectedTextRecords = edgesSnapshot.current
            .filter((edge) => edge.target === targetNode.id)
            .map((edge) => nodesSnapshot.current.find((node) => node.id === edge.source)?.data.record)
            .filter((record): record is NodeRecord => record?.kind === "text");
          const existingTextOrder = orderedNodeRecordsFromContent(
            targetNode.data.record.content,
            "textInputOrder",
            connectedTextRecords,
          ).map((record) => record.id);
          const createdTextSourceIds = createdSourceIds.filter((sourceId) => (
            nodesSnapshot.current.find((node) => node.id === sourceId)?.data.record.kind === "text"
          ));
          const nextTextInputOrder = [...existingTextOrder, ...createdTextSourceIds];
          const configuredActiveTextId = typeof targetNode.data.record.content.activeTextInputId === "string"
            ? targetNode.data.record.content.activeTextInputId
            : "";
          changeNode(targetNode.id, {
            content: {
              ...targetNode.data.record.content,
              textInputOrder: nextTextInputOrder,
              activeTextInputId: nextTextInputOrder.includes(configuredActiveTextId)
                ? configuredActiveTextId
                : nextTextInputOrder[0] ?? "",
            },
          });
        }

        if (!createdEdges.length) {
          setNotice(`输入素材连接失败：${failures[0] ?? "没有可连接的节点"}`);
        } else if (batchSources.length > 1) {
          const orderLabel = batchIsTextOnly && !batchUsesHorizontalPromptOrder
            ? "标题升序"
            : "画布从左到右";
          const skippedCount = batchSources.length - sourcesToConnect.length;
          const skippedNotice = skippedCount ? `，跳过 ${skippedCount} 个已连接素材` : "";
          setNotice(
            failures.length
              ? `已按${orderLabel}连接 ${createdEdges.length} 个输入素材，${failures.length} 个失败${skippedNotice}`
              : `已按${orderLabel}批量连接 ${createdEdges.length} 个输入素材${skippedNotice}`,
          );
        } else {
          setNotice("节点已连接");
        }
      } catch (error) {
        reportError(error);
      }
    },
    [activeProjectId, changeNode, connectionValidationError, referenceBatchError, reportError, setEdges, setNodes, showGlobalNotice],
  );

  const deleteSelectedElements = useCallback(async (deleteSourceFiles = false) => {
    const selectedNodes = nodesSnapshot.current.filter((node) => node.selected);
    if (selectedNodes.length) {
      if (deleteSourceFiles) {
        const generatedMedia = selectedNodes.filter((node) => (
          (node.data.record.kind === "generated-video" || node.data.record.kind === "generated-image")
          && node.data.record.content.generationPlaceholder !== true
        ));
        if (generatedMedia.length) {
          await deleteCanvasNodes(generatedMedia, true);
          return;
        }
      }
      await deleteCanvasNodes(selectedNodes, false);
      return;
    }
    const selectedEdges = edgesSnapshot.current.filter((edge) => edge.selected);
    if (!selectedEdges.length) return;
    const deletableEdges = selectedEdges.filter((edge) => !protectedGenerationEdgeIds.has(edge.id));
    const protectedEdgeCount = selectedEdges.length - deletableEdges.length;
    if (!deletableEdges.length) {
      setNotice("视频生成节点与其输出视频之间的来源连线不可移除");
      return;
    }
    try {
      await Promise.all(deletableEdges.map((edge) => invoke("delete_edge", { id: edge.id })));
      const deletedEdgeIds = new Set(deletableEdges.map((edge) => edge.id));
      setEdges((current) => current.filter((edge) => !deletedEdgeIds.has(edge.id)));
      setNotice(protectedEdgeCount > 0
        ? `${deletableEdges.length} 条普通连线已删除；${protectedEdgeCount} 条生成来源连线已保留`
        : `${deletableEdges.length} 条连线已删除`);
    } catch (error) {
      reportError(error);
    }
  }, [deleteCanvasNodes, protectedGenerationEdgeIds, reportError, setEdges]);

  useEffect(() => {
    const handleDeleteShortcut = (event: KeyboardEvent) => {
      if (event.key !== "Delete") return;
      if (document.querySelector(".expanded-editor-backdrop")) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      const hasSelection = nodesSnapshot.current.some((node) => node.selected)
        || edgesSnapshot.current.some((edge) => edge.selected);
      if (!hasSelection) return;
      event.preventDefault();
      void deleteSelectedElements(event.ctrlKey);
    };
    window.addEventListener("keydown", handleDeleteShortcut);
    return () => window.removeEventListener("keydown", handleDeleteShortcut);
  }, [deleteSelectedElements]);

  useEffect(() => {
    const promptNodeIdsByText = new Map<string, Set<string>>();
    const promptNodeIdsByVersionId = new Map<string, Set<string>>();
    contentNodes.forEach((node) => {
      const record = node.data.record;
      if (record.kind !== "text") return;
      const versions = promptVersionsFromContent(record.content);
      const prompts = versions.length
        ? versions.map((version) => version.text)
        : [textFromContent(record.content)];
      prompts.forEach((prompt) => {
        if (!prompt) return;
        const nodeIds = promptNodeIdsByText.get(prompt) ?? new Set<string>();
        nodeIds.add(record.id);
        promptNodeIdsByText.set(prompt, nodeIds);
      });
      versions.forEach((version) => {
        const nodeIds = promptNodeIdsByVersionId.get(version.id) ?? new Set<string>();
        nodeIds.add(record.id);
        promptNodeIdsByVersionId.set(version.id, nodeIds);
      });
    });

    const updatedVideoIds: string[] = [];
    contentNodes.forEach((node) => {
      const record = node.data.record;
      if (record.kind !== "generated-video") return;
      const snapshotValue = record.content.generationSnapshot;
      if (!snapshotValue || typeof snapshotValue !== "object" || Array.isArray(snapshotValue)) return;
      const snapshot = snapshotValue as JsonObject;
      if (
        snapshot.promptNodeIdSource === "captured"
        && typeof snapshot.promptNodeId === "string"
        && snapshot.promptNodeId
      ) {
        return;
      }
      const prompt = typeof snapshot.prompt === "string" ? snapshot.prompt : "";
      const promptVersionId = typeof snapshot.promptVersionId === "string"
        ? snapshot.promptVersionId
        : "";
      const versionMatches = promptVersionId
        ? [...(promptNodeIdsByVersionId.get(promptVersionId) ?? [])]
        : [];
      const textMatches = [...(promptNodeIdsByText.get(prompt) ?? [])];
      const promptNodeId = versionMatches.length === 1
        ? versionMatches[0]
        : textMatches.length === 1
          ? textMatches[0]
          : "";
      const promptNodeIdSource = promptNodeId ? "verified" : "";
      if (
        snapshot.promptNodeId === promptNodeId
        && snapshot.promptNodeIdSource === promptNodeIdSource
      ) {
        return;
      }
      changeNode(record.id, {
        content: {
          ...record.content,
          generationSnapshot: { ...snapshot, promptNodeId, promptNodeIdSource },
        },
      });
      updatedVideoIds.push(record.id);
    });
    if (updatedVideoIds.length) {
      void flushNodePatches(updatedVideoIds).catch(reportError);
    }
  }, [changeNode, contentNodes, flushNodePatches, reportError]);

  const relationHighlightedIds = useMemo(() => {
    if (!relationAnchorId) return new Set<string>();
    const recordsById = new Map(contentNodes.map((node) => [node.id, node.data.record]));
    const anchor = recordsById.get(relationAnchorId);
    if (!anchor || (anchor.kind !== "text" && anchor.kind !== "generated-video")) {
      return new Set<string>();
    }

    if (anchor.kind === "text") {
      if (isContentIterationContent(anchor.content)) {
        return new Set<string>();
      }
      const relatedIds = new Set<string>([anchor.id]);
      const activePromptVersionId = isContentIterationContent(anchor.content)
        ? activePromptVersionFromContent(anchor.content)?.id ?? ""
        : null;
      contentNodes.forEach((node) => {
        const record = node.data.record;
        if (record.kind !== "generated-video") return;
        const snapshot = generationSnapshotFromContent(record.content);
        if (!snapshot) return;
        if (
          snapshot.promptNodeId === anchor.id
          && (
            activePromptVersionId === null
            || (activePromptVersionId !== "" && snapshot.promptVersionId === activePromptVersionId)
          )
        ) {
          relatedIds.add(record.id);
        }
      });
      return relatedIds;
    }

    const relatedIds = new Set<string>([anchor.id]);
    const snapshot = generationSnapshotFromContent(anchor.content);
    if (!snapshot) return relatedIds;
    if (snapshot.promptNodeId) {
      const promptNode = recordsById.get(snapshot.promptNodeId);
      if (promptNode?.kind === "text") relatedIds.add(promptNode.id);
    }
    return relatedIds;
  }, [contentNodes, edges, relationAnchorId]);

  const relationPromptVersionLabels = useMemo(() => {
    const labels = new Map<string, string>();
    if (!relationAnchorId) return labels;
    const recordsById = new Map(contentNodes.map((node) => [node.id, node.data.record]));
    const anchor = recordsById.get(relationAnchorId);
    if (anchor?.kind !== "generated-video") return labels;
    const snapshot = generationSnapshotFromContent(anchor.content);
    if (!snapshot?.promptNodeId) return labels;
    const promptNode = recordsById.get(snapshot.promptNodeId);
    if (promptNode?.kind !== "text" || !isContentIterationContent(promptNode.content)) return labels;
    const versionLabel = snapshot.promptVersionLabel
      || promptVersionsFromContent(promptNode.content).find(
        (version) => version.id === snapshot.promptVersionId,
      )?.label
      || "";
    if (versionLabel) labels.set(promptNode.id, versionLabel);
    return labels;
  }, [contentNodes, relationAnchorId]);

  const handleNodeRelationClick = useCallback((node: CanvasFlowNode) => {
    const kind = node.data.record.kind;
    if (kind === "text") {
      const targetIds = new Set(
        edgesSnapshot.current
          .filter((edge) => edge.source === node.id)
          .map((edge) => edge.target),
      );
      targetIds.forEach((targetId) => activateTextInput(targetId, node.id));
    }
    if (kind === "generated-video") {
      const snapshot = generationSnapshotFromContent(node.data.record.content);
      const sourceGeneratorId = typeof node.data.record.content.sourceGeneratorId === "string"
        ? node.data.record.content.sourceGeneratorId
        : "";
      // A generated video is a historical execution of one concrete prompt.
      // Restore that prompt as the generator's active text input when the video
      // is selected, mirroring the existing prompt-node -> generator behavior.
      if (sourceGeneratorId && snapshot?.promptNodeId) {
        activateTextInput(sourceGeneratorId, snapshot.promptNodeId);
      }
    }
    setRelationAnchorId(
      kind === "generated-video" || (kind === "text" && !isContentIterationContent(node.data.record.content))
        ? node.id
        : null,
    );
  }, [activateTextInput]);

  const selectionVisibleEdgeIds = useMemo(() => {
    const visibleIds = new Set<string>();
    const selected = nodes.filter((node) => node.selected);
    if (selected.length !== 1) return visibleIds;
    const selectedNode = selected[0];
    const kind = selectedNode.data.record.kind;
    const usedVideoPromptId = kind === "generated-video"
      ? generationSnapshotFromContent(selectedNode.data.record.content)?.promptNodeId ?? ""
      : "";
    const generatorKind = kind === "generated-video"
      ? "video-generation"
      : kind === "generated-image" ? "image-generation" : null;
    const generatorIds = new Set<string>();
    const nodeKinds = new Map(nodes.map((node) => [node.id, node.data.record.kind]));

    edges.forEach((edge) => {
      if (edge.source === selectedNode.id || edge.target === selectedNode.id) {
        visibleIds.add(edge.id);
      }
      if (generatorKind && edge.target === selectedNode.id
        && nodeKinds.get(edge.source) === generatorKind
        && (edge.data as CanvasEdgeData | undefined)?.record?.kind === "output") {
        generatorIds.add(edge.source);
      }
    });
    // Include generator inputs, without revealing its other outputs or recursing upstream.
    edges.forEach((edge) => {
      if (!generatorIds.has(edge.target)) return;
      // Historical results use their captured prompt, never the generator's current selection.
      if (kind === "generated-video" && nodeKinds.get(edge.source) === "text"
        && edge.source !== usedVideoPromptId) return;
      visibleIds.add(edge.id);
    });
    return visibleIds;
  }, [edges, nodes]);

  const suppressEdgeFlow = nodes.some(
    (node) => node.selected && node.data.record.kind === "video-generation",
  );

  const interactiveEdges = useMemo(
    () => edges.map((edge) => {
      const protectedRelationshipEdge = protectedGenerationEdgeIds.has(edge.id);
      return {
        ...edge,
        type: "canvasEdge",
        hidden: edge.hidden || (hideUnselectedEdges && !selectionVisibleEdgeIds.has(edge.id)),
        selectable: !protectedRelationshipEdge,
        deletable: !protectedRelationshipEdge,
        focusable: !protectedRelationshipEdge,
        data: {
          ...edge.data,
          flowHighlighted: !suppressEdgeFlow && selectionVisibleEdgeIds.has(edge.id),
          onDisconnect: protectedRelationshipEdge
            ? undefined
            : (edgeId: string) => void disconnectEdge(edgeId),
        },
      };
    }),
    [disconnectEdge, edges, hideUnselectedEdges, protectedGenerationEdgeIds, selectionVisibleEdgeIds, suppressEdgeFlow],
  );

  const queuePositions = useMemo(() => generationQueuePositions(contentNodes.map((node) => node.data.record)), [contentNodes]);
  const relations = useMemo(() => {
    const index = graphRelations.current;
    index.update(contentNodes.map((node) => node.data.record), edges.map((edge) => ({
      id: edge.id, source: edge.source, target: edge.target,
      kind: (edge.data as CanvasEdgeData | undefined)?.record?.kind,
    })));
    return index;
  }, [contentNodes, edges]);
  const visibleNodes = useMemo(
    () => {
      const recordsById = relations.records;
      const inputRecordsByTarget = relations.inputs;
      const contentParentsByTarget = relations.parents;
      const outputCountBySource = relations.outputCounts;
      const previousCache = visibleNodeCache.current;
      const nextCache = new Map<string, VisibleNodeCacheEntry>();
      const results = nodes.map((node) => {
        const previous = previousCache.get(node.id);
        const inputRecords = (node.data.record.kind === "video-generation" || node.data.record.kind === "image-generation")
          ? inputRecordsByTarget.get(node.id) ?? EMPTY_NODE_RECORDS
          : EMPTY_NODE_RECORDS;
        const previousData = previous?.result.data;
        const inputsUnchanged = previous?.source.data.record.content === node.data.record.content
          && previous.inputRecords === inputRecords;
        let orderedMedia = previousData?.mediaInputs ?? EMPTY_NODE_RECORDS;
        let orderedText = previousData?.textInputs ?? EMPTY_NODE_RECORDS;
        if (!inputsUnchanged) {
          const connectedMedia = inputRecords.filter((record) => videoInputMediaKind(record) !== null);
          orderedText = orderedNodeRecordsFromContent(node.data.record.content, "textInputOrder",
            inputRecords.filter((record) => record.kind === "text"));
          const connectedMediaById = new Map(connectedMedia.map((record) => [record.id, record]));
          const savedOrder = Array.isArray(node.data.record.content.mediaInputOrder)
            ? node.data.record.content.mediaInputOrder.filter((inputId): inputId is string => typeof inputId === "string") : [];
          orderedMedia = savedOrder.map((inputId) => connectedMediaById.get(inputId))
            .filter((record): record is NodeRecord => Boolean(record));
          const orderedIds = new Set(orderedMedia.map((record) => record.id));
          orderedMedia.push(...connectedMedia.filter((record) => !orderedIds.has(record.id)));
        }
        const rawContentParents = contentParentsByTarget.get(node.id) ?? EMPTY_NODE_RECORDS;
        const contentParents = previousData && nodeRecordArraysEqual(previousData.contentParents, rawContentParents)
          ? previousData.contentParents
          : rawContentParents;
        const mediaInputs = previousData && nodeRecordArraysEqual(previousData.mediaInputs, orderedMedia)
          ? previousData.mediaInputs
          : orderedMedia;
        const textInputs = previousData && nodeRecordArraysEqual(previousData.textInputs, orderedText)
          ? previousData.textInputs
          : orderedText;
        const matched = true;
        const searchLocated = searchLocatedNodeId === node.id;
        const relationHighlighted = relationHighlightedIds.has(node.id);
        const relationPromptVersionLabel = relationHighlighted
          ? relationPromptVersionLabels.get(node.id) ?? ""
          : "";
        const activeTaskCount = activeComfyTaskCounts[node.id] ?? 0;
        const generationQueuePosition = queuePositions.get(node.id);
        const outputCount = outputCountBySource.get(node.id) ?? 0;
        const generationSnapshot = previous?.source.data.record.content === node.data.record.content
          ? previous.generationSnapshot
          : node.data.record.kind === "generated-video" ? generationSnapshotFromContent(node.data.record.content) : null;
        const linkedPromptNode = generationSnapshot?.promptNodeId
          ? recordsById.get(generationSnapshot.promptNodeId)
          : null;
        const promptNodeTitle = linkedPromptNode?.kind === "text"
          ? linkedPromptNode.title
          : generationSnapshot?.promptNodeTitle ?? "";
        const presentationUnchanged = Boolean(
          previous
          && previous.source.data === node.data
          && previousData?.matched === matched
          && previousData.searchLocated === searchLocated
          && previousData.relationHighlighted === relationHighlighted
          && previousData.relationPromptVersionLabel === relationPromptVersionLabel
          && previousData.activeTaskCount === activeTaskCount
          && previousData.generationQueuePosition === generationQueuePosition
          && previousData.inputCount === inputRecords.length
          && previousData.outputCount === outputCount
          && previousData.contentParents === contentParents
          && previousData.mediaInputs === mediaInputs
          && previousData.textInputCount === orderedText.length
          && previousData.textInputs === textInputs
          && previousData.promptNodeTitle === promptNodeTitle
          && previousData.h3DiffusionModelOptions === h3DiffusionModelOptions
          && previousData.h3SamplerOptions === h3SamplerOptions
          && previousData.h3SchedulerOptions === h3SchedulerOptions
          && previousData.videoRegenerationPresets === videoRegenerationPresets
          && previousData.h3LoraOptions === h3LoraOptions
          && previousData.colab === colab.nodeContext
          && previousData.workflowPackages === workflowPackages
          && previousData.workflowChoicesVersion === workflowChoicesVersion
          && previousData.workflowModules === workflowModules
          && previousData.workflowModuleDefaults === workflowModuleDefaults
          && previousData.workflowModuleVisibleIds === workflowModuleVisibleIds,
        );
        const data = presentationUnchanged
          ? previousData!
          : {
            ...node.data,
            matched,
            searchLocated,
            relationHighlighted,
            relationPromptVersionLabel,
            activeTaskCount,
            generationQueuePosition,
            inputCount: inputRecords.length,
            outputCount,
            contentParents,
            mediaInputs,
            textInputCount: orderedText.length,
            textInputs,
            promptNodeTitle,
            videoRegenerationPresets,
            h3LoraOptions,
            h3DiffusionModelOptions,
            h3SamplerOptions,
            h3SchedulerOptions,
            colab: colab.nodeContext,
            externalProviders: externalProviders.nodeContext,
            workflowPackages,
            workflowChoices,
            workflowChoicesVersion,
            workflowModules,
            workflowModuleDefaults,
            workflowModuleVisibleIds,
          };
        const result = previous?.source === node && previous.result.data === data
          ? previous.result
          : { ...node, data };
        nextCache.set(node.id, { source: node, result, inputRecords, generationSnapshot });
        return result;
      });
      visibleNodeCache.current = nextCache;
      return results;
    },
    [activeComfyTaskCounts, contentNodes, edges, relations, queuePositions, colab.nodeContext, externalProviders.nodeContext, h3DiffusionModelOptions, h3LoraOptions, h3SamplerOptions, h3SchedulerOptions, searchLocatedNodeId, nodes, relationHighlightedIds, relationPromptVersionLabels, videoRegenerationPresets, workflowChoices, workflowChoicesVersion, workflowModuleDefaults, workflowModuleVisibleIds, workflowModules, workflowPackages],
  );

  const updateGuideOverlays = useCallback((nextAlignment: AlignmentGuide[], nextSpacing: SpacingGuide[]) => {
    if (!guidesEqual(alignmentGuidesSnapshot.current, nextAlignment)) {
      alignmentGuidesSnapshot.current = nextAlignment;
      setAlignmentGuides(nextAlignment);
    }
    if (!guidesEqual(spacingGuidesSnapshot.current, nextSpacing)) {
      spacingGuidesSnapshot.current = nextSpacing;
      setSpacingGuides(nextSpacing);
    }
  }, []);

  const restoreMultiSelectionOutline = useCallback(() => {
    const selectedNodeCount = flowStore.getState().nodes.filter((node) => node.selected).length;
    if (selectedNodeCount > 1) {
      flowStore.setState({ nodesSelectionActive: true });
    }
  }, [flowStore]);

  const beginAlignedNodeDrag = useCallback(() => {
    alignedDragPositions.current.clear();
    updateGuideOverlays([], []);
    restoreMultiSelectionOutline();
  }, [restoreMultiSelectionOutline, updateGuideOverlays]);

  const updateAlignedNodeDrag = useCallback((node: CanvasFlowNode, draggedNodes: CanvasFlowNode[]) => {
    const movingNodes = draggedNodes.length ? draggedNodes : [node];
    const movingIds = new Set(movingNodes.map((movingNode) => movingNode.id));
    const candidateNodes = nodesSnapshot.current.filter((candidate) => !movingIds.has(candidate.id));
    const viewport = getViewport();
    const zoom = Math.max(viewport.zoom, 0.01);
    const tolerance = ALIGNMENT_SNAP_TOLERANCE_PX / zoom;
    const visibleBounds: CanvasNodeBounds = {
      left: -viewport.x / zoom,
      right: (window.innerWidth - viewport.x) / zoom,
      top: -viewport.y / zoom,
      bottom: (window.innerHeight - viewport.y) / zoom,
    };
    const visibleCandidateNodes = candidateNodes.filter((candidate) => (
      boundsIntersect(canvasNodeBounds(candidate), visibleBounds)
    ));
    const edgeAlignment = findEdgeAlignment(movingNodes, visibleCandidateNodes, tolerance);
    const spacing = findEqualSpacing(movingNodes, visibleCandidateNodes, tolerance);
    const edgeVerticalGuide = edgeAlignment.guides.find((guide) => guide.orientation === "vertical");
    const edgeHorizontalGuide = edgeAlignment.guides.find((guide) => guide.orientation === "horizontal");
    const useHorizontalSpacing = Boolean(
      spacing.horizontal
      && (!edgeVerticalGuide || spacing.horizontal.distance <= Math.abs(edgeAlignment.deltaX)),
    );
    const useVerticalSpacing = Boolean(
      spacing.vertical
      && (!edgeHorizontalGuide || spacing.vertical.distance <= Math.abs(edgeAlignment.deltaY)),
    );
    const deltaX = useHorizontalSpacing ? spacing.horizontal!.delta : edgeAlignment.deltaX;
    const deltaY = useVerticalSpacing ? spacing.vertical!.delta : edgeAlignment.deltaY;
    const guides = edgeAlignment.guides.filter((guide) => (
      !(useHorizontalSpacing && guide.orientation === "vertical")
      && !(useVerticalSpacing && guide.orientation === "horizontal")
    ));
    const activeSpacingGuides = [
      ...(useHorizontalSpacing ? spacing.horizontal!.guides : []),
      ...(useVerticalSpacing ? spacing.vertical!.guides : []),
    ];
    const finalPositions = new Map(
      movingNodes.map((movingNode) => [
        movingNode.id,
        {
          x: movingNode.position.x + deltaX,
          y: movingNode.position.y + deltaY,
        },
      ]),
    );
    alignedDragPositions.current = finalPositions;
    updateGuideOverlays(guides, activeSpacingGuides);

    if (deltaX === 0 && deltaY === 0) return;
    setNodes((current) => current.map((candidate) => {
      const position = finalPositions.get(candidate.id);
      return position ? { ...candidate, position } : candidate;
    }));
  }, [getViewport, setNodes, updateGuideOverlays]);

  const finishAlignedNodeDrag = useCallback((node: CanvasFlowNode, draggedNodes: CanvasFlowNode[]) => {
    const movedNodes = draggedNodes.length ? draggedNodes : [node];
    const finalPositions = new Map(
      movedNodes.map((movedNode) => [
        movedNode.id,
        alignedDragPositions.current.get(movedNode.id) ?? movedNode.position,
      ]),
    );
    setNodes((current) => current.map((candidate) => {
      const position = finalPositions.get(candidate.id);
      return position ? { ...candidate, position } : candidate;
    }));
    finalPositions.forEach((position, nodeId) => {
      persistPatch(nodeId, { x: position.x, y: position.y });
    });
    alignedDragPositions.current.clear();
    updateGuideOverlays([], []);
    restoreMultiSelectionOutline();
  }, [persistPatch, restoreMultiSelectionOutline, setNodes, updateGuideOverlays]);

  const focusCanvasNodeRecord = useCallback((
    target: CanvasFlowNode,
    options?: {
      searchQuery?: string;
      feedbackText?: string;
      matchIndex?: number;
      matchCount?: number;
      noticeText?: string;
    },
  ) => {
    const width = target.measured?.width ?? target.width ?? target.data.record.width ?? 320;
    const height = target.measured?.height ?? target.height ?? target.data.record.height ?? 240;
    const { centerX, centerY, zoom } = computeNodeFocusViewport(
      { x: target.position.x, y: target.position.y, width, height },
      window.innerWidth,
      window.innerHeight,
    );
    setRelationAnchorId(null);
    flowStore.setState({ nodesSelectionActive: false });
    setNodes((current) => current.map((node) => ({
      ...node,
      selected: node.id === target.id,
    })));
    void setCenter(centerX, centerY, { zoom, duration: 350 });
    triggerSearchLocateHighlight(target.id);
    const query = options?.searchQuery ?? target.id;
    const matchCount = options?.matchCount ?? 1;
    const matchIndex = options?.matchIndex ?? 0;
    const feedbackText = options?.feedbackText
      ?? (matchCount > 1 ? `已定位 ${matchIndex + 1}/${matchCount}` : "已定位");
    setNodeSearchFeedback({
      kind: "located",
      text: feedbackText,
      query,
      matchIndex,
      matchCount,
    });
    setNotice(
      options?.noticeText
        ?? `已定位节点：${target.data.record.title || target.data.record.kind} (${target.id})`,
    );
  }, [flowStore, setCenter, setNodes, triggerSearchLocateHighlight]);

  const searchAndLocateNodeById = useCallback(async () => {
    const normalizedQuery = normalizeNodeIdSearchQuery(search);
    if (!normalizedQuery || normalizedQuery.toLowerCase() === "n/a") {
      setNodeSearchFeedback({
        kind: "empty",
        text: "请输入 Node ID",
        query: normalizedQuery,
      });
      setNotice("请输入要定位的 Node ID");
      nodeSearchInputRef.current?.focus();
      return;
    }

    const sequence = ++nodeSearchSequenceRef.current;
    const localResult = findNodesByIdQuery(nodesSnapshot.current, normalizedQuery);
    if (localResult.matches.length > 0) {
      const canCycle = nodeSearchFeedback?.kind === "located"
        && nodeSearchFeedback.query === normalizedQuery
        && localResult.matches.length > 1;
      const nextIndex = canCycle
        ? ((nodeSearchFeedback.matchIndex ?? 0) + 1) % localResult.matches.length
        : 0;
      const target = localResult.matches[nextIndex];
      focusCanvasNodeRecord(target, {
        searchQuery: normalizedQuery,
        matchIndex: nextIndex,
        matchCount: localResult.matches.length,
      });
      return;
    }

    const folderQueue: Array<{ canvasId: string; ancestors: CanvasRecord[] }> = [];
    for (const node of nodesSnapshot.current) {
      const record = node.data.record;
      const childCanvasId = typeof record.content.childCanvasId === "string"
        ? record.content.childCanvasId
        : "";
      if (record.kind === "folder" && childCanvasId) {
        folderQueue.push({ canvasId: childCanvasId, ancestors: [...canvasPath] });
      }
    }

    if (folderQueue.length > 0) {
      setNodeSearchBusy(true);
      try {
        const visited = new Set<string>(canvasPath.map((canvas) => canvas.id));
        let partialMatch: {
          canvas: CanvasRecord;
          ancestors: CanvasRecord[];
          node: NodeRecord;
        } | null = null;
        let exactMatch: {
          canvas: CanvasRecord;
          ancestors: CanvasRecord[];
          node: NodeRecord;
        } | null = null;

        while (folderQueue.length > 0 && visited.size < 64) {
          if (sequence !== nodeSearchSequenceRef.current) return;
          const next = folderQueue.shift()!;
          if (visited.has(next.canvasId)) continue;
          visited.add(next.canvasId);
          const snapshot = await invoke<WorkspaceSnapshot>("inspect_workspace", {
            canvasId: next.canvasId,
          });
          if (sequence !== nodeSearchSequenceRef.current) return;

          const subResult = findNodesByIdQuery(snapshot.nodes, normalizedQuery);
          if (subResult.matches.length > 0) {
            if (subResult.mode !== "partial") {
              exactMatch = {
                canvas: snapshot.canvas,
                ancestors: next.ancestors,
                node: subResult.matches[0],
              };
              break;
            }
            if (!partialMatch) {
              partialMatch = {
                canvas: snapshot.canvas,
                ancestors: next.ancestors,
                node: subResult.matches[0],
              };
            }
          }

          for (const childNode of snapshot.nodes) {
            const childId = typeof childNode.content.childCanvasId === "string"
              ? childNode.content.childCanvasId
              : "";
            if (childNode.kind === "folder" && childId && !visited.has(childId)) {
              folderQueue.push({
                canvasId: childId,
                ancestors: [...next.ancestors, snapshot.canvas],
              });
            }
          }
        }

        const found = exactMatch ?? partialMatch;
        if (found) {
          await openProject(found.canvas.id, found.ancestors, true, {
            focusNodeId: found.node.id,
            preserveSearch: normalizedQuery,
            feedbackText: "子画布",
            openSearchPanel: true,
            locateNotice: `已在子画布“${found.canvas.name}”中定位节点：${found.node.title || found.node.kind} (${found.node.id})`,
          });
          return;
        }
      } catch (error) {
        reportError(error);
        return;
      } finally {
        if (sequence === nodeSearchSequenceRef.current) {
          setNodeSearchBusy(false);
        }
      }
    }

    if (sequence !== nodeSearchSequenceRef.current) return;
    setNodeSearchFeedback({
      kind: "not-found",
      text: "未找到节点",
      query: normalizedQuery,
    });
    setNotice(`未找到 Node ID：${normalizedQuery}`);
    nodeSearchInputRef.current?.focus();
    nodeSearchInputRef.current?.select();
  }, [canvasPath, focusCanvasNodeRecord, nodeSearchFeedback, openProject, reportError, search]);

  const handleRemoteNodeLocate = useCallback(async (payload: CanvasNodeLocateEvent) => {
    if (!payload || typeof payload.nodeId !== "string" || typeof payload.canvasId !== "string") {
      return;
    }
    const sequence = ++nodeSearchSequenceRef.current;
    const displayQuery = normalizeNodeIdSearchQuery(payload.query || payload.nodeId) || payload.nodeId;
    setNodeSearchOpen(true);
    setNodeSearchBusy(false);
    setSearch(displayQuery);

    if (activeProjectIdRef.current === payload.canvasId) {
      let target = nodesSnapshot.current.find((node) => node.id === payload.nodeId);
      if (!target) {
        try {
          const snapshot = await invoke<WorkspaceSnapshot>("inspect_workspace", {
            canvasId: payload.canvasId,
          });
          if (
            sequence !== nodeSearchSequenceRef.current
            || activeProjectIdRef.current !== payload.canvasId
          ) {
            return;
          }
          const missingRecord = snapshot.nodes.find((record) => record.id === payload.nodeId);
          if (missingRecord) {
            const flowNode = makeFlowNode(missingRecord);
            setNodes((current) => (
              current.some((node) => node.id === missingRecord.id)
                ? current
                : [...current, flowNode]
            ));
            target = flowNode;
          }
        } catch {
          // Ignore sync lookup error and fall through to not-found feedback.
        }
      }
      if (!target) {
        setNodeSearchFeedback({
          kind: "not-found",
          text: "未找到节点",
          query: displayQuery,
        });
        setNotice(`未找到 Node ID：${displayQuery}`);
        return;
      }
      focusCanvasNodeRecord(target, {
        searchQuery: displayQuery,
        feedbackText: "已定位",
        noticeText: `已同步定位节点：${target.data.record.title || payload.title || target.data.record.kind} (${target.id})`,
      });
      return;
    }

    const isChildOfActive = (payload.ancestors ?? []).some(
      (ancestor) => ancestor.id === activeProjectIdRef.current,
    );
    if (isChildOfActive || payload.openCanvas !== false) {
      await openProject(payload.canvasId, payload.ancestors ?? [], true, {
        focusNodeId: payload.nodeId,
        preserveSearch: displayQuery,
        feedbackText: "已定位",
        openSearchPanel: true,
        locateNotice: `已同步跳转并定位节点：${payload.title || payload.kind || payload.nodeId} (${payload.nodeId})`,
      });
    }
  }, [focusCanvasNodeRecord, makeFlowNode, openProject, setNodes]);
  handleRemoteNodeLocateRef.current = handleRemoteNodeLocate;

  useEffect(() => {
    const handleFindNodeShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat) {
        return;
      }
      if (event.key.toLowerCase() !== "f") return;
      if (!activeProjectId || settingsOpen || !SHOW_NODE_SEARCH) return;
      if (document.querySelector(".expanded-editor-backdrop")) return;
      const target = event.target;
      if (
        target instanceof HTMLElement
        && target !== nodeSearchInputRef.current
        && (target.isContentEditable || target.matches("input, textarea, select"))
      ) {
        return;
      }
      event.preventDefault();
      setNodeSearchOpen(true);
      window.requestAnimationFrame(() => {
        nodeSearchInputRef.current?.focus();
        nodeSearchInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", handleFindNodeShortcut);
    return () => window.removeEventListener("keydown", handleFindNodeShortcut);
  }, [activeProjectId, settingsOpen]);

  const copyApiAddress = async () => {
    if (!runtime) return;
    await copyText(runtime.baseUrl);
    setCopiedApi(true);
    window.setTimeout(() => setCopiedApi(false), 1200);
  };

  const changeCanvasBackground = (color: string) => {
    if (!activeProjectId) return;
    const nextColor = validCanvasColor(color);
    if (!nextColor) return;
    setCanvasBackground(nextColor);
    window.localStorage.setItem(
      `infinite-canvas:canvas-background:${activeProjectId}`,
      nextColor,
    );
    setNotice("画布背景颜色已保存");
  };

  const resetCanvasBackground = () => {
    if (!activeProjectId) return;
    window.localStorage.removeItem(`infinite-canvas:canvas-background:${activeProjectId}`);
    setCanvasBackground(null);
    setNotice("画布背景颜色已恢复默认");
  };

  const beginProjectNameEdit = () => {
    setProjectNameDraft(canvasName);
    setEditingProjectName(true);
    window.setTimeout(() => {
      projectNameInputRef.current?.focus();
      projectNameInputRef.current?.select();
    });
  };

  const saveProjectName = async () => {
    if (!activeProjectId) return;
    const name = projectNameDraft.trim();
    setEditingProjectName(false);
    if (!name) {
      setProjectNameDraft(canvasName);
      setNotice("项目名称不能为空");
      return;
    }
    if (name === canvasName) return;
    try {
      const updated = await invoke<CanvasRecord>("update_project", {
        input: { id: activeProjectId, name },
      });
      setCanvasName(updated.name);
      setProjectNameDraft(updated.name);
      setCanvasPath((current) => current.map((canvas) => (
        canvas.id === updated.id ? updated : canvas
      )));
      setProjects((current) => current.map((project) =>
        project.canvas.id === updated.id
          ? { ...project, canvas: updated }
          : project,
      ));
      setNotice("项目名称已保存");
    } catch (error) {
      setProjectNameDraft(canvasName);
      reportError(error);
    }
  };

  const setImageAsProjectPreview = useCallback(async (imageNodeId: string) => {
    const rootProject = canvasPath[0];
    if (!rootProject) {
      setCanvasContextMenu(null);
      setNotice("无法定位当前项目");
      return;
    }
    try {
      const updated = await invoke<CanvasRecord>("set_project_preview_image", {
        input: { projectId: rootProject.id, imageNodeId },
      });
      setCanvasPath((current) => current.map((canvas) => (
        canvas.id === updated.id ? updated : canvas
      )));
      setProjects((current) => current.map((project) => (
        project.canvas.id === updated.id
          ? { ...project, canvas: updated }
          : project
      )));
      setCanvasContextMenu(null);
      setNotice("已设为项目预览图");
    } catch (error) {
      setCanvasContextMenu(null);
      reportError(error);
    }
  }, [canvasPath, reportError]);

  const openAppSettings = () => {
    setComfyOutputRootDraft(comfyOutputRoot);
    setComfyInputRootDraft(comfyInputRoot);
    setComfyUiServerUrlDraft(comfyUiServerUrl);
    setH3WorkflowPathDraft(h3WorkflowPath);
    setH3ModelParametersDraft(h3ModelParameters);
    setVideoGenerationDefaultsDraft(videoGenerationDefaults);
    clearAppLockPasswordFields();
    setAppLockMessage("");
    setPrivateProjectSearch("");
    setActiveSettingsSection("general");
    setSettingsOpen(true);
  };

  const comfyQueueIndicator = (
    <ComfyStatusIndicators
      key={comfyConnectionRevision}
      serverUrl={comfyUiServerUrl}
      colabServerUrl={colab.monitorServerUrl}
      colabLabel={colab.monitorLabel}
      showGpu={Boolean(activeProjectId)}
    />
  );

  const privateProjectCount = projects.filter((project) => project.canvas.isPrivate).length;
  const normalizedPrivateProjectSearch = privateProjectSearch.trim().toLocaleLowerCase();
  const filteredPrivateProjects = normalizedPrivateProjectSearch
    ? projects.filter((project) =>
      project.canvas.name.toLocaleLowerCase().includes(normalizedPrivateProjectSearch),
    )
    : projects;
  // The Web server already returns only the canvases this user may see.
  const visibleProjects = showPrivateProjects || import.meta.env.MODE === "web"
    ? projects
    : projects.filter((project) => !project.canvas.isPrivate);

  const workflowModuleDeletionUsage = selectedWorkflowModule
    ? workflowModuleUsageCount(selectedWorkflowModule.id)
    : 0;
  const workflowModuleDeletionReplacement = selectedWorkflowModule
    ? workflowModules.find((module) => (
      !module.deletedAt
      && module.id === workflowModuleReplacementId
      && workflowModuleFamilyKey(module) === workflowModuleFamilyKey(selectedWorkflowModule)
    ))
    : undefined;
  const workflowModuleDeletionDescription = selectedWorkflowModule && workflowModuleDeletionMode === "trash"
    ? workflowModuleDeletionUsage
      ? workflowModuleDeletionReplacement
        ? `仍有 ${workflowModuleDeletionUsage} 个节点或生成快照引用该方案。继续后会先替换为“${workflowModuleDeletionReplacement.name}”，再移入回收站。`
        : `仍有 ${workflowModuleDeletionUsage} 个节点或生成快照引用该方案。继续后这些节点会显示方案缺失。`
      : `“${selectedWorkflowModule.name}”将移入方案回收站，之后仍可恢复。`
    : selectedWorkflowModule
      ? `“${selectedWorkflowModule.name}”及其全部恢复点将被永久删除，此操作无法撤销。`
      : "";

  const globalNoticeToast = noticeToastVisible && createPortal(
    <div className="global-notice-toast" role="status" aria-live="polite">
      <span>{noticeToastMessage}</span>
    </div>,
    document.body,
  );

  const privateProjectVisibilityUnlockDialog = privateProjectVisibilityUnlockOpen && createPortal(
    <div
      className="project-dialog-backdrop"
      onMouseDown={() => {
        if (privateProjectVisibilityUnlockBusy) return;
        setPrivateProjectVisibilityUnlockOpen(false);
        setPrivateProjectVisibilityPassword("");
        setPrivateProjectVisibilityUnlockError("");
      }}
    >
      <form
        className="project-dialog private-project-visibility-unlock-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="private-project-visibility-unlock-title"
        aria-describedby="private-project-visibility-unlock-description"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void confirmPrivateProjectVisibility();
        }}
      >
        <div className="project-dialog-icon"><LockKeyhole size={22} /></div>
        <div>
          <h2 id="private-project-visibility-unlock-title">验证登录密码</h2>
          <p id="private-project-visibility-unlock-description">输入登录密码后，才会恢复显示私密项目。</p>
        </div>
        <label>
          登录密码
          <input
            type="password"
            value={privateProjectVisibilityPassword}
            onChange={(event) => setPrivateProjectVisibilityPassword(event.currentTarget.value)}
            autoComplete="current-password"
            autoFocus
            disabled={privateProjectVisibilityUnlockBusy}
          />
        </label>
        {privateProjectVisibilityUnlockError && (
          <p className="private-project-visibility-unlock-error" role="alert">
            {privateProjectVisibilityUnlockError}
          </p>
        )}
        <div className="project-dialog-actions">
          <button
            type="button"
            className="dialog-cancel"
            disabled={privateProjectVisibilityUnlockBusy}
            onClick={() => {
              setPrivateProjectVisibilityUnlockOpen(false);
              setPrivateProjectVisibilityPassword("");
              setPrivateProjectVisibilityUnlockError("");
            }}
          >
            取消
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={privateProjectVisibilityUnlockBusy || !privateProjectVisibilityPassword}
          >
            <LockKeyhole size={14} />
            {privateProjectVisibilityUnlockBusy ? "验证中…" : "验证并显示"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );

  const videoRegenerationWorkflowModule = videoRegenerationDraft
    ? workflowModules.find((module) => (
      !module.deletedAt && module.id === videoRegenerationDraft.originalSnapshot.workflowModuleId
    ))
    : undefined;
  const videoRegenerationUsesSharedPrimarySteps = Boolean(videoRegenerationDraft?.colabProfile)
    || workflowUsesSharedPrimarySteps(videoRegenerationWorkflowModule);

  const appSettingsDialog = settingsOpen && createPortal(
    <>
      <div className="project-dialog-backdrop" onMouseDown={() => {
        if (!workflowModuleDeletionMode && !workflowModuleRestoreRequest) setSettingsOpen(false);
      }}>
        <form
          className="project-dialog app-settings-dialog"
          onSubmit={(event) => {
            event.preventDefault();
            if (activeSettingsSection === "general" && globalAdmin) void saveComfySettings();
            if (activeSettingsSection === "video-defaults") saveVideoGenerationDefaults();
            if (activeSettingsSection === "video-model") void saveH3ModelParameters();
            if (activeSettingsSection === "image-model") void saveKrea2ModelParameters();
          }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="app-settings-header">
            <div className="project-dialog-icon"><Settings2 size={21} /></div>
            <div>
              <h2>应用设置</h2>
              <p>管理 SuCanvas 的连接、工作流、完整备份和本机安全。</p>
            </div>
            <button
              type="button"
              className="app-settings-close"
              onClick={() => setSettingsOpen(false)}
              title="关闭设置"
              aria-label="关闭应用设置"
            >
              <X size={18} />
            </button>
          </div>
          <div className="app-settings-body">
            <nav className="app-settings-nav" aria-label="设置类目">
              <button
                type="button"
                className={activeSettingsSection === "general" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("general")}
              >
                <Settings2 size={16} />
                <span><strong>基础设置</strong><small>ComfyUI 映射目录</small></span>
              </button>
              {/* Workflow modules, model defaults and backups are server-wide: admins only on the Web. */}
              {globalAdmin && <button
                type="button"
                className={activeSettingsSection === "workflows" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("workflows")}
              >
                <Clapperboard size={16} />
                <span><strong>工作流方案</strong><small>多功能与多套方案</small></span>
              </button>}
              <button
                type="button"
                className={activeSettingsSection === "video-defaults" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("video-defaults")}
              >
                <SlidersHorizontal size={16} />
                <span><strong>视频默认参数</strong><small>新节点的生成参数</small></span>
              </button>
              {globalAdmin && <button
                type="button"
                className={activeSettingsSection === "video-model" ? "is-active" : ""}
                onClick={() => {
                  const module = workflowModules.find((candidate) => (
                    !candidate.deletedAt
                    && candidate.id === workflowModuleDefaults["video-generation:reference-to-video"]
                  ));
                  if (module) {
                    setSelectedWorkflowModuleId(module.id);
                    setH3DiffusionModelName(module.defaults.diffusionModelName);
                    setH3ModelParametersDraft({
                      primaryVideoSteps: module.defaults.primaryVideoSteps,
                      primaryAudioSteps: workflowUsesSharedPrimarySteps(module)
                        ? module.defaults.primaryVideoSteps
                        : module.defaults.primaryAudioSteps,
                      secondarySchedulerSteps: module.defaults.secondarySchedulerSteps,
                      primaryUpscaleFactor: module.defaults.primaryUpscaleFactor,
                      primaryBrightness: module.defaults.primaryBrightness,
                      primaryContrast: module.defaults.primaryContrast,
                      primarySaturation: module.defaults.primarySaturation,
                      secondaryBrightness: module.defaults.secondaryBrightness,
                      secondaryContrast: module.defaults.secondaryContrast,
                      secondarySaturation: module.defaults.secondarySaturation,
                    });
                  }
                  setActiveSettingsSection("video-model");
                }}
              >
                <SlidersHorizontal size={16} />
                <span><strong>默认模型设置</strong><small>模型、音频与画面</small></span>
              </button>}
              {globalAdmin && <button
                type="button"
                className={activeSettingsSection === "image-model" ? "is-active" : ""}
                onClick={() => {
                  const module = workflowModules.find((candidate) => (
                    !candidate.deletedAt
                    && candidate.id === workflowModuleDefaults["image-generation"]
                  )) ?? workflowModules.find((candidate) => (
                    !candidate.deletedAt && candidate.capability === "image-generation"
                  ));
                  if (module) {
                    setSelectedImageWorkflowModuleId(module.id);
                    setKrea2DiffusionModelName(
                      isImageModelNameForModule(module.defaults.diffusionModelName, module)
                        ? module.defaults.diffusionModelName
                        : "",
                    );
                  }
                  setActiveSettingsSection("image-model");
                }}
              >
                <ImageIcon size={16} />
                <span><strong>图片模型参数</strong><small>按图片方案选择基础模型</small></span>
              </button>}
              {globalAdmin && <button
                type="button"
                className={activeSettingsSection === "backup" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("backup")}
              >
                <DatabaseBackup size={16} />
                <span><strong>数据备份</strong><small>整机迁移与恢复</small></span>
              </button>}
              {/* Web accounts own their canvases on the server; private-project hiding is desktop-only. */}
              {import.meta.env.MODE !== "web" && <button
                type="button"
                className={activeSettingsSection === "privacy" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("privacy")}
              >
                <FolderKanban size={16} />
                <span><strong>私密项目</strong><small>隐藏与显示</small></span>
              </button>}
              {/* Web accounts change passwords from the user menu; the app lock is desktop-only. */}
              {import.meta.env.MODE !== "web" && <button
                type="button"
                className={activeSettingsSection === "security" ? "is-active" : ""}
                onClick={() => setActiveSettingsSection("security")}
              >
                <LockKeyhole size={16} />
                <span><strong>应用锁</strong><small>密码与验证</small></span>
              </button>}
            </nav>
            <div className="app-settings-content">
              {activeSettingsSection === "general" && (
                <GeneralSettingsPanel
                  comfySettingsBusy={comfySettingsBusy}
                  comfySettingsError={comfySettingsError}
                  uiFontSize={uiFontSize}
                  setUiFontSize={setUiFontSize}
                  comfyUiServerUrlDraft={comfyUiServerUrlDraft}
                  setComfyUiServerUrlDraft={setComfyUiServerUrlDraft}
                  setSettingsOpen={setSettingsOpen}
                  comfyInputRootDraft={comfyInputRootDraft}
                  setComfyInputRootDraft={setComfyInputRootDraft}
                  comfyOutputRootDraft={comfyOutputRootDraft}
                  setComfyOutputRootDraft={setComfyOutputRootDraft}
                  colab={colab}
                  externalProviders={externalProviders}
                  showComfySettings={globalAdmin}
                />
              )}
              {activeSettingsSection === "workflows" && globalAdmin && (
                <WorkflowSettingsPanel
                  showDeletedWorkflowModules={showDeletedWorkflowModules}
                  setShowDeletedWorkflowModules={setShowDeletedWorkflowModules}
                  workflowModuleSearch={workflowModuleSearch}
                  setWorkflowModuleSearch={setWorkflowModuleSearch}
                  setWorkflowModuleSortDirection={setWorkflowModuleSortDirection}
                  workflowModuleSortDirection={workflowModuleSortDirection}
                  workflowModules={workflowModules}
                  selectedWorkflowModuleId={selectedWorkflowModuleId}
                  setSelectedWorkflowModuleId={setSelectedWorkflowModuleId}
                  workflowModuleVisibleIds={workflowModuleVisibleIds}
                  setWorkflowModuleNameDraft={setWorkflowModuleNameDraft}
                  setWorkflowModuleRevisionDraft={setWorkflowModuleRevisionDraft}
                  setWorkflowModuleCapabilityDraft={setWorkflowModuleCapabilityDraft}
                  setWorkflowModuleVariantDraft={setWorkflowModuleVariantDraft}
                  setWorkflowModulePathDraft={setWorkflowModulePathDraft}
                  h3WorkflowPathDraft={h3WorkflowPathDraft}
                  setWorkflowModuleValidation={setWorkflowModuleValidation}
                  setWorkflowModuleBindingsDraft={setWorkflowModuleBindingsDraft}
                  importWorkflowModuleBundle={importWorkflowModuleBundle}
                  workflowModulesBusy={workflowModulesBusy}
                  selectedWorkflowModule={selectedWorkflowModule}
                  setWorkflowModuleFrontendVisibility={setWorkflowModuleFrontendVisibility}
                  setWorkflowModuleDeletionMode={setWorkflowModuleDeletionMode}
                  workflowModuleNameDraft={workflowModuleNameDraft}
                  workflowModuleRevisionDraft={workflowModuleRevisionDraft}
                  workflowModuleCapabilityDraft={workflowModuleCapabilityDraft}
                  workflowModuleVariantDraft={workflowModuleVariantDraft}
                  workflowModulePathDraft={workflowModulePathDraft}
                  workflowModuleBindingsDraft={workflowModuleBindingsDraft}
                  workflowModuleValidation={workflowModuleValidation}
                  workflowModuleUsageCount={workflowModuleUsageCount}
                  workflowModuleReplacementId={workflowModuleReplacementId}
                  setWorkflowModuleReplacementId={setWorkflowModuleReplacementId}
                  validateWorkflowModuleDraft={validateWorkflowModuleDraft}
                  saveWorkflowModuleDraft={saveWorkflowModuleDraft}
                  exportSelectedWorkflowModule={exportSelectedWorkflowModule}
                  requestWorkflowModuleRestore={requestWorkflowModuleRestore}
                  restoreSelectedWorkflowModuleBackup={restoreSelectedWorkflowModuleBackup}
                  restoreSelectedWorkflowModule={restoreSelectedWorkflowModule}
                  workflowModulesReady={workflowModulesReady}
                  comfyUiServerUrl={comfyUiServerUrl}
                  workflowModuleSamplerDraft={workflowModuleSamplerDraft}
              setWorkflowModuleSamplerDraft={setWorkflowModuleSamplerDraft}
                />
              )}
              {activeSettingsSection === "video-defaults" && (
                <VideoDefaultsSettingsPanel
                  videoGenerationDefaultsDraft={videoGenerationDefaultsDraft}
                  workflowModules={workflowModules}
                  videoGenerationDefaultsByWorkflow={videoGenerationDefaultsByWorkflow}
                  h3LoraOptions={h3LoraOptions}
                  setVideoGenerationDefaultsDraft={setVideoGenerationDefaultsDraft}
                />
              )}
              {activeSettingsSection === "video-model" && globalAdmin && (
                <VideoModelSettingsPanel
                  selectedWorkflowModule={selectedWorkflowModule}
                  workflowModules={workflowModules}
                  setSelectedWorkflowModuleId={setSelectedWorkflowModuleId}
                  setH3DiffusionModelName={setH3DiffusionModelName}
                  setH3ModelParametersDraft={setH3ModelParametersDraft}
                  workflowUsesSharedPrimarySteps={workflowUsesSharedPrimarySteps}
                  setH3LoraPreference={setH3LoraPreference}
                  h3DiffusionModelName={h3DiffusionModelName}
                  h3DiffusionModelCatalogLoaded={h3DiffusionModelCatalogLoaded}
                  h3DiffusionModelOptions={h3DiffusionModelOptions}
                  h3ModelParametersDraft={h3ModelParametersDraft}
                />
              )}
              {activeSettingsSection === "image-model" && globalAdmin && (
                <ImageModelSettingsPanel
                  selectedImageWorkflowModule={selectedImageWorkflowModule}
                  workflowModules={workflowModules}
                  setSelectedImageWorkflowModuleId={setSelectedImageWorkflowModuleId}
                  setKrea2DiffusionModelName={setKrea2DiffusionModelName}
                  isImageModelNameForModule={isImageModelNameForModule}
                  imageModelDirectoryLabel={imageModelDirectoryLabel}
                  krea2DiffusionModelName={krea2DiffusionModelName}
                  krea2DiffusionModelCatalogLoaded={krea2DiffusionModelCatalogLoaded}
                  krea2DiffusionModelOptions={krea2DiffusionModelOptions}
                />
              )}
              {activeSettingsSection === "backup" && globalAdmin && (
                <BackupSettingsPanel
                  exportFullAppBackup={exportFullAppBackup}
                  appBackupBusy={appBackupBusy}
                  chooseFullAppBackupToRestore={chooseFullAppBackupToRestore}
                  runtime={runtime}
                  appBackupMessage={appBackupMessage}
                  appBackupMessageKind={appBackupMessageKind}
                />
              )}
              {activeSettingsSection === "privacy" && import.meta.env.MODE !== "web" && (
                <PrivacySettingsPanel
                  showPrivateProjects={showPrivateProjects}
                  togglePrivateProjectVisibility={togglePrivateProjectVisibility}
                  privateProjectSearch={privateProjectSearch}
                  setPrivateProjectSearch={setPrivateProjectSearch}
                  filteredPrivateProjects={filteredPrivateProjects}
                  projects={projects}
                  privateProjectBusyId={privateProjectBusyId}
                  changeProjectPrivacy={changeProjectPrivacy}
                />
              )}
              {activeSettingsSection === "security" && import.meta.env.MODE !== "web" && (
                <SecuritySettingsPanel
                  appLockEnabled={appLockEnabled}
                  appLockStatusReady={appLockStatusReady}
                  appLockPasswordVisible={appLockPasswordVisible}
                  appLockCurrentPassword={appLockCurrentPassword}
                  setAppLockCurrentPassword={setAppLockCurrentPassword}
                  saveAppLockPassword={saveAppLockPassword}
                  appLockBusy={appLockBusy}
                  setAppLockPasswordVisible={setAppLockPasswordVisible}
                  appLockNewPassword={appLockNewPassword}
                  setAppLockNewPassword={setAppLockNewPassword}
                  appLockConfirmPassword={appLockConfirmPassword}
                  setAppLockConfirmPassword={setAppLockConfirmPassword}
                  appLockMessage={appLockMessage}
                  appLockMessageKind={appLockMessageKind}
                  turnOffAppLock={turnOffAppLock}
                />
              )}
            </div>
          </div>
          {((activeSettingsSection === "general" && globalAdmin)
            || activeSettingsSection === "video-defaults"
            || activeSettingsSection === "video-model"
            || activeSettingsSection === "image-model") && (
              <div className="project-dialog-actions">
                {activeSettingsSection === "general" && (
                  <button type="submit" className="primary-button" disabled={comfySettingsBusy}>
                    {comfySettingsBusy ? "正在处理…" : "保存基础设置"}
                  </button>
                )}
                {activeSettingsSection === "video-defaults" && (
                  <button type="submit" className="primary-button">
                    保存为默认值
                  </button>
                )}
                {activeSettingsSection === "video-model" && (
                  <button type="submit" className="primary-button">
                    保存默认参数
                  </button>
                )}
                {activeSettingsSection === "image-model" && (
                  <button type="submit" className="primary-button">
                    保存图片模型参数
                  </button>
                )}
              </div>
            )}
        </form>
      </div>
      {workflowModuleDeletionMode && selectedWorkflowModule && (
        <div
          className="project-dialog-backdrop workflow-delete-dialog-backdrop"
          onMouseDown={() => {
            if (!workflowModulesBusy) setWorkflowModuleDeletionMode(null);
          }}
        >
          <div
            className="project-dialog project-delete-dialog workflow-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="workflow-delete-title"
            aria-describedby="workflow-delete-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><Trash2 size={22} /></div>
            <div>
              <h2 id="workflow-delete-title">
                {workflowModuleDeletionMode === "trash" ? "将方案移入回收站？" : "彻底删除工作流方案？"}
              </h2>
              <p id="workflow-delete-description">{workflowModuleDeletionDescription}</p>
              {workflowModuleDeletionMode === "purge" && (
                <p className="workflow-delete-warning">方案文件和恢复点删除后无法找回。</p>
              )}
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                disabled={workflowModulesBusy}
                onClick={() => setWorkflowModuleDeletionMode(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="dialog-danger"
                disabled={workflowModulesBusy}
                onClick={() => {
                  const mode = workflowModuleDeletionMode;
                  setWorkflowModuleDeletionMode(null);
                  if (mode === "trash") void trashSelectedWorkflowModule();
                  else void purgeSelectedWorkflowModule();
                }}
              >
                <Trash2 size={14} />
                {workflowModuleDeletionMode === "trash" ? "移入回收站" : "永久删除"}
              </button>
            </div>
          </div>
        </div>
      )}
      {appBackupRestorePath && (
        <div
          className="project-dialog-backdrop app-backup-restore-backdrop"
          onMouseDown={() => {
            if (!appBackupBusy) setAppBackupRestorePath(null);
          }}
        >
          <div
            className="project-dialog project-delete-dialog app-backup-restore-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="app-backup-restore-title"
            aria-describedby="app-backup-restore-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><RotateCcw size={22} /></div>
            <div>
              <h2 id="app-backup-restore-title">恢复整个软件数据？</h2>
              <p id="app-backup-restore-description">
                当前项目、素材、工作流和软件设置将在下次启动时被备份中的内容替换。恢复前的 data 目录会自动保留。
              </p>
              <p className="app-backup-restore-file" title={appBackupRestorePath}>{appBackupRestorePath}</p>
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                disabled={appBackupBusy}
                onClick={() => setAppBackupRestorePath(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={appBackupBusy}
                onClick={() => void restoreFullAppBackup()}
              >
                {appBackupBusy ? "校验中…" : "确认恢复"}
              </button>
            </div>
          </div>
        </div>
      )}
      {workflowModuleRestoreRequest && (
        <div
          className="project-dialog-backdrop workflow-delete-dialog-backdrop"
          onMouseDown={() => {
            if (!workflowModulesBusy) setWorkflowModuleRestoreRequest(null);
          }}
        >
          <div
            className="project-dialog project-delete-dialog workflow-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="workflow-restore-title"
            aria-describedby="workflow-restore-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><RotateCcw size={22} /></div>
            <div>
              <h2 id="workflow-restore-title">从备份恢复当前方案？</h2>
              <p id="workflow-restore-description">
                将使用“{workflowModuleRestoreRequest.bundlePath.split(/[\\/]/).pop()}”完整替换当前方案“{workflowModuleRestoreRequest.moduleName}”。
              </p>
              <p className="workflow-delete-warning">当前内容会先自动保存为恢复点，需要时仍可撤回。</p>
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                disabled={workflowModulesBusy}
                onClick={() => setWorkflowModuleRestoreRequest(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={workflowModulesBusy}
                onClick={() => void restoreWorkflowModuleFromBundle()}
              >
                <RotateCcw size={14} />
                {workflowModulesBusy ? "正在恢复…" : "确认恢复"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body,
  );

  const activeCanvasRecord = canvasPath[canvasPath.length - 1] ?? null;
  activeCanvasRecordRef.current = activeCanvasRecord;
  const presentOthers = othersPresent(presentUsers, accessUser?.id);
  // Experience layer only: the server refuses these writes anyway.
  const canvasReadOnly = import.meta.env.MODE === "web" && readOnlyCanvas(activeCanvasRecord, accessUser, editModeActive);
  canvasReadOnlyRef.current = canvasReadOnly;
  // Admin editing another user's private canvas (edit mode on).
  const editingOthersCanvas = import.meta.env.MODE === "web" && editModeActive
    && readOnlyCanvas(activeCanvasRecord, accessUser, false);

  if (!activeProjectId) {
    return (
      <ProjectHome
        access={import.meta.env.MODE === "web" && accessUser ? {
          user: accessUser,
          newProjectShared,
          setNewProjectShared,
          saveCanvasSettings,
          sharingBusyId,
          copyProject,
          copyingProjectId,
        } : undefined}
        comfyQueueIndicator={comfyQueueIndicator}
        projectColumns={projectColumns}
        setProjectColumns={setProjectColumns}
        openAppSettings={openAppSettings}
        toggleTheme={toggleTheme}
        theme={theme}
        visibleProjects={visibleProjects}
        showPrivateProjects={showPrivateProjects}
        privateProjectCount={privateProjectCount}
        setCreateProjectOpen={setCreateProjectOpen}
        projectHomeReady={projectHomeReady}
        openProject={openProject}
        setProjectToDelete={setProjectToDelete}
        createProjectOpen={createProjectOpen}
        createProject={createProject}
        newProjectName={newProjectName}
        setNewProjectName={setNewProjectName}
        projectToDelete={projectToDelete}
        deletingProjectId={deletingProjectId}
        deleteProject={deleteProject}
        appSettingsDialog={appSettingsDialog}
        privateProjectVisibilityUnlockDialog={privateProjectVisibilityUnlockDialog}
        globalNoticeToast={globalNoticeToast}
        onNotify={showGlobalNotice}
      />
    );
  }

  const contextMenuSelectedRecords = (canvasContextMenu?.nodeIds ?? [])
    .map((nodeId) => nodesSnapshot.current.find((node) => node.id === nodeId)?.data.record)
    .filter((record): record is NodeRecord => Boolean(record));
  const contextMenuClickedRecord = canvasContextMenu?.clickedNodeId
    ? nodesSnapshot.current.find((node) => node.id === canvasContextMenu.clickedNodeId)?.data.record
    : undefined;
  const contextMenuImageAssetPath = contextMenuClickedRecord?.kind === "image"
    && typeof contextMenuClickedRecord.content.assetPath === "string"
    && contextMenuClickedRecord.content.assetPath.trim()
    ? contextMenuClickedRecord.content.assetPath
    : null;
  const contextMenuUploadedMedia = contextMenuClickedRecord
    && ["image", "audio", "video"].includes(contextMenuClickedRecord.kind)
    && typeof contextMenuClickedRecord.content.assetPath === "string"
    && contextMenuClickedRecord.content.assetPath.trim()
    ? contextMenuClickedRecord
    : null;
  const contextMenuGeneratedVideo = contextMenuClickedRecord?.kind === "generated-video"
    && contextMenuClickedRecord.content.generationPlaceholder !== true
    && typeof contextMenuClickedRecord.content.videoUrl === "string"
    && contextMenuClickedRecord.content.videoUrl.trim()
    ? contextMenuClickedRecord
    : null;
  const contextMenuGeneratedImage = contextMenuClickedRecord?.kind === "generated-image"
    && typeof contextMenuClickedRecord.content.imageUrl === "string"
    && contextMenuClickedRecord.content.imageUrl.trim()
    ? contextMenuClickedRecord
    : null;
  const contextMenuImageIsProjectPreview = Boolean(
    contextMenuImageAssetPath
    && canvasPath[0]?.previewImagePath === contextMenuImageAssetPath,
  );
  const canMergeSelectedFolders = contextMenuSelectedRecords.length >= 2
    && contextMenuSelectedRecords.length === (canvasContextMenu?.nodeIds?.length ?? 0)
    && contextMenuSelectedRecords.every((record) => record.kind === "folder");
  const isSingleFolderContextMenu = contextMenuSelectedRecords.length === 1
    && contextMenuSelectedRecords[0].kind === "folder";
  const contextMenuDeletableNodeIds = contextMenuSelectedRecords
    .filter((record) => record.kind !== "folder")
    .map((record) => record.id);

  return (
    <main
      className={`app-shell${ctrlNodeSelectionActive ? " is-ctrl-node-selection" : ""}${multiNodeSelectionActive ? " has-multi-node-selection" : ""}`}
      style={canvasBackground ? { background: canvasBackground } : undefined}
      onPointerDownCapture={(event) => {
        if (event.button === 1) setMiddlePanActive(true);
      }}
    >
      <CanvasReadOnlyContext.Provider value={canvasReadOnly}>
      <ReactFlow<CanvasFlowNode, Edge>
        key={activeProjectId}
        className={[
          spacePanActive ? "is-space-pan-active" : "",
          middlePanActive ? "is-middle-pan-active" : "",
          canvasReadOnly ? "is-canvas-read-only" : "",
        ].filter(Boolean).join(" ") || undefined}
        nodes={visibleNodes}
        edges={interactiveEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={!spacePanActive && !canvasReadOnly}
        nodesConnectable={!canvasReadOnly}
        onNodesChange={onNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={connectNodes}
        onConnectEnd={(_, state) => {
          if (state.isValid || !state.fromNode || !state.toNode) return;
          const fromSource = state.fromHandle?.type === "source";
          const source = fromSource ? state.fromNode.id : state.toNode.id;
          const target = fromSource ? state.toNode.id : state.fromNode.id;
          // A refused multi-selection explains the batch, not the single dragged node.
          const error = referenceBatchError(source, target, contentNodes, edges)
            ?? connectionValidationError({ source, target, sourceHandle: null, targetHandle: null });
          if (error) (isConnectionLimitNotice(error) ? showGlobalNotice : setNotice)(error);
        }}
        onNodeClick={(_, node) => {
          handleNodeRelationClick(node);
          restoreMultiSelectionOutline();
        }}
        onPaneClick={() => {
          setCanvasContextMenu(null);
          setRelationAnchorId(null);
        }}
        onPaneContextMenu={openCanvasContextMenu}
        onNodeContextMenu={openNodeContextMenu}
        isValidConnection={isValidConnection}
        onNodeDragStart={beginAlignedNodeDrag}
        onNodeDrag={(_, node, draggedNodes) => updateAlignedNodeDrag(node, draggedNodes)}
        onNodeDragStop={(_, node, draggedNodes) => finishAlignedNodeDrag(node, draggedNodes)}
        minZoom={0.12}
        maxZoom={2.2}
        onlyRenderVisibleElements
        defaultViewport={initialViewport}
        onMoveEnd={(_, viewport) => {
          if (activeProjectId) saveCanvasViewport(window.localStorage, activeProjectId, viewport);
        }}
        defaultEdgeOptions={{ type: "canvasEdge", animated: false }}
        connectionLineStyle={{
          stroke: "#646d82",
          strokeWidth: 2.5,
          vectorEffect: "non-scaling-stroke",
        }}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode="Control"
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panActivationKeyCode="Space"
        panOnDrag={[1]}
        panOnScroll
        proOptions={{ hideAttribution: true }}
      >
        <NodeHandleScaleSync />
        <VideoPosterViewportCache />
        <Background
          variant={BackgroundVariant.Dots}
          gap={CANVAS_GRID_SIZE}
          size={1.2}
          color={canvasGridColor(canvasBackground, theme)}
        />
        <ViewportPortal>
          {alignmentGuides.map((guide) => (
            <div
              key={`${guide.orientation}-${guide.position}`}
              className={`alignment-guide is-${guide.orientation}`}
              style={guide.orientation === "vertical"
                ? {
                  left: guide.position,
                  top: guide.start,
                  height: Math.max(1, guide.end - guide.start),
                }
                : {
                  left: guide.start,
                  top: guide.position,
                  width: Math.max(1, guide.end - guide.start),
                }}
            />
          ))}
          {spacingGuides.map((guide, index) => (
            <div
              key={`${guide.orientation}-${guide.position}-${guide.start}-${index}`}
              className={`spacing-guide is-${guide.orientation}`}
              style={guide.orientation === "horizontal"
                ? {
                  left: guide.start,
                  top: guide.position,
                  width: Math.max(1, guide.end - guide.start),
                }
                : {
                  left: guide.position,
                  top: guide.start,
                  height: Math.max(1, guide.end - guide.start),
                }}
            />
          ))}
        </ViewportPortal>
        <Controls position="bottom-left" showInteractive={false}>
          <ControlButton
            className="canvas-edge-visibility-toggle"
            aria-label="隐藏连线"
            aria-pressed={hideUnselectedEdges}
            onClick={() => setHideUnselectedEdges((hidden) => !hidden)}
            title={hideUnselectedEdges
              ? "隐藏连线已开启：单选时显示相关连线，生成结果同时显示生成节点的输入连线；点击显示全部连线"
              : "隐藏连线：单选时显示相关连线，生成结果同时显示生成节点的输入连线"}
          >
            {hideUnselectedEdges ? <Unlink2 size={14} /> : <Link2 size={14} />}
          </ControlButton>
          <ControlButton
            className="canvas-status-bar-toggle"
            aria-label={showStatusBar ? "隐藏底部信息栏" : "显示底部信息栏"}
            aria-pressed={showStatusBar}
            aria-expanded={showStatusBar}
            onClick={() => setShowStatusBar((visible) => !visible)}
            title={showStatusBar ? "隐藏底部信息栏" : "显示底部信息栏（状态提示与节点统计）"}
          >
            <Info size={14} />
          </ControlButton>
          {SHOW_NODE_SEARCH && (
            <ControlButton
              className="canvas-node-search-toggle"
              aria-label="按 Node ID 搜索节点"
              aria-pressed={nodeSearchOpen}
              aria-expanded={nodeSearchOpen}
              onClick={() => {
                setNodeSearchOpen((open) => {
                  const next = !open;
                  if (!next) {
                    setNodeSearchFeedback((prev) => (prev && prev.kind !== "located" ? null : prev));
                  }
                  return next;
                });
              }}
              title={nodeSearchOpen ? "收起 Node ID 搜索框" : "按 Node ID 搜索定位节点 (Ctrl+F)"}
            >
              <Search size={14} />
            </ControlButton>
          )}
        </Controls>
        {SHOW_NODE_SEARCH && nodeSearchOpen && (
          <Panel position="bottom-left" className="toolbar-panel node-id-search-panel nodrag nopan">
            <form
              className="node-id-search-form"
              onSubmit={(event) => {
                event.preventDefault();
                void searchAndLocateNodeById();
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <label className={`search-field node-id-search-field${nodeSearchFeedback?.kind === "not-found" || nodeSearchFeedback?.kind === "empty" ? " is-error" : ""}`}>
                <Search size={14} aria-hidden="true" />
                <input
                  ref={nodeSearchInputRef}
                  type="text"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.currentTarget.value);
                    setNodeSearchFeedback((prev) => (prev && prev.kind !== "located" ? null : prev));
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      if (search || nodeSearchFeedback) {
                        resetNodeSearchState(false);
                      } else {
                        setNodeSearchOpen(false);
                      }
                    }
                  }}
                  placeholder="输入 Node ID 定位节点"
                  aria-label="输入 Node ID 搜索节点"
                  spellCheck={false}
                  autoComplete="off"
                />
                {search && (
                  <button
                    type="button"
                    className="node-id-search-clear"
                    onClick={() => {
                      resetNodeSearchState(false);
                      nodeSearchInputRef.current?.focus();
                    }}
                    title="清空搜索"
                    aria-label="清空搜索"
                  >
                    <X size={13} />
                  </button>
                )}
              </label>
              <button
                type="submit"
                className="node-id-search-submit"
                disabled={nodeSearchBusy}
                title="按 Node ID 定位节点"
              >
                {nodeSearchBusy ? "定位中…" : "搜索"}
              </button>
              {nodeSearchFeedback?.text && (
                <span
                  className={`node-id-search-status is-${nodeSearchFeedback.kind}`}
                  role="status"
                >
                  {nodeSearchFeedback.text}
                </span>
              )}
              <button
                type="button"
                className="node-id-search-close"
                onClick={() => setNodeSearchOpen(false)}
                title="收起搜索框"
                aria-label="收起搜索框"
              >
                <X size={14} />
              </button>
            </form>
          </Panel>
        )}
        <Panel position="bottom-right" className="canvas-minimap-panel">
        {!minimapHidden && <MiniMap
          position="bottom-right"
          pannable
          zoomable
          nodeClassName={(node) => (
            node.id === searchLocatedNodeId || isHighlightedMinimapVideo((node.data as CanvasNodeData | undefined)?.record)
              ? "minimap-video-pulse"
              : ""
          )}
          nodeColor={(node) => {
            if (node.id === searchLocatedNodeId) return theme === "light" ? "#6d5bd0" : "#ffffff";
            const record = (node.data as CanvasNodeData | undefined)?.record;
            if (isHighlightedMinimapVideo(record)) return "#ffffff";
            return (
            (node.data as CanvasNodeData | undefined)?.record.kind === "image"
              ? "#4eb9c8"
              : (node.data as CanvasNodeData | undefined)?.record.kind === "audio"
                ? "#c77dd6"
                : (node.data as CanvasNodeData | undefined)?.record.kind === "note"
                  ? "#c8a957"
                  : (node.data as CanvasNodeData | undefined)?.record.kind === "video"
                    ? "#d8ad55"
                    : (node.data as CanvasNodeData | undefined)?.record.kind === "video-generation"
                      ? "#e48a65"
                      : (node.data as CanvasNodeData | undefined)?.record.kind === "generated-video"
                        ? "#6fb5df"
                        : "#8b7cf6"
            );
          }}
          maskColor={theme === "light" ? "rgba(238, 240, 245, 0.72)" : "rgba(9, 11, 17, 0.75)"}
          maskStrokeColor={theme === "light" ? "#6d5bd0" : "#b6a7ff"}
          maskStrokeWidth={2}
        />}
          <button
            type="button"
            className={`nodrag nopan canvas-minimap-toggle${minimapHidden ? " is-collapsed" : ""}`}
            title={minimapHidden ? "显示全局图" : "隐藏全局图"}
            aria-label={minimapHidden ? "显示全局图" : "隐藏全局图"}
            aria-expanded={!minimapHidden}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setMinimapHidden((hidden) => !hidden);
            }}
          >
            {minimapHidden ? <MapIcon size={17} /> : <Minimize2 size={14} />}
          </button>
        </Panel>

        <Panel
          position="top-left"
          className={`brand-panel${canvasPath.length > 1 ? " is-subcanvas" : ""}`}
        >
          <button
            className="project-back-button"
            onClick={() => {
              if (canvasPath.length > 1) navigateToCanvasPath(canvasPath.length - 2);
              else void returnToProjects();
            }}
            title={canvasPath.length > 1 ? "返回上一级画布" : "返回项目首页"}
          >
            <ArrowLeft size={16} />
          </button>
          <div className="active-project-identity">
            {editingProjectName ? (
              <input
                ref={projectNameInputRef}
                className="project-name-editor"
                value={projectNameDraft}
                onChange={(event) => setProjectNameDraft(event.currentTarget.value)}
                onBlur={() => void saveProjectName()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setProjectNameDraft(canvasName);
                    setEditingProjectName(false);
                  }
                }}
                maxLength={120}
                aria-label="项目名称"
              />
            ) : (
              <div className="project-name-row">
                <button className="project-name-button" onClick={beginProjectNameEdit} title="修改项目名称">
                  <strong className="active-project-title">{canvasName}</strong>
                  <Pencil size={12} />
                </button>
                {activeProjectId && (
                  <CanvasIdBadge
                    canvasId={activeProjectId}
                    variant="header"
                    onCopied={(id) => showGlobalNotice(`已复制画布 ID：${id}`)}
                  />
                )}
              </div>
            )}
            {canvasPath.length > 1 ? (
              <nav className="canvas-breadcrumbs" aria-label="画布路径">
                {canvasPath.map((canvas, index) => (
                  <span className="canvas-breadcrumb-item" key={canvas.id}>
                    {index > 0 && <i className="canvas-breadcrumb-separator" aria-hidden="true">/</i>}
                    {index === canvasPath.length - 1 ? (
                      <strong className="canvas-breadcrumb-current" title={canvas.name}>{canvas.name}</strong>
                    ) : (
                      <button type="button" onClick={() => navigateToCanvasPath(index)} title={canvas.name}>{canvas.name}</button>
                    )}
                  </span>
                ))}
              </nav>
            ) : <span className="active-project-subtitle">SuCanvas · Project</span>}
          </div>
        </Panel>

        <Panel position="top-right" className="api-panel">
          {(canvasReadOnly || editingOthersCanvas) && activeCanvasRecord && (
            <CanvasAccessChip
              editing={editingOthersCanvas}
              ownerName={ownerLabel(activeCanvasRecord) || "其他用户"}
              onToggleEdit={() => void requestEditMode(!editingOthersCanvas).catch(reportError)}
            />
          )}
          <CanvasPresenceAvatars others={presentOthers} />
          {comfyQueueIndicator}
          <span className="live-indicator"><Radio size={14} /> 本地 API</span>
          <label className="canvas-color-picker" title="选择当前项目的画布背景颜色">
            <Palette size={14} />
            <input
              type="color"
              value={canvasBackground ?? (theme === "light" ? "#eef0f5" : "#090b11")}
              onChange={(event) => changeCanvasBackground(event.currentTarget.value)}
              aria-label="画布背景颜色"
            />
          </label>
          {canvasBackground && (
            <button
              className="canvas-background-reset"
              onClick={resetCanvasBackground}
              title="恢复默认画布背景颜色"
              aria-label="恢复默认画布背景颜色"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <button
            className="canvas-theme-toggle"
            onClick={toggleTheme}
            title={theme === "dark" ? "切换到白色模式" : "切换到黑暗模式"}
            aria-label={theme === "dark" ? "切换到白色模式" : "切换到黑暗模式"}
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button onClick={copyApiAddress} disabled={!runtime} title="复制 API 地址">
            {copiedApi ? <Check size={14} /> : <Copy size={14} />}
            {runtime?.baseUrl.replace("http://", "") ?? "正在启动"}
          </button>
        </Panel>

        {showStatusBar && (
          <Panel position="bottom-center" className="status-panel">
            <Link2 size={13} />
            <span>{notice}</span>
            <span className="status-separator">·</span>
            <span>{nodes.length} 个节点</span>
            <span className="status-separator">·</span>
            <span>{edges.length} 条连接</span>
          </Panel>
        )}

        {dropActive && (
          <div className="drop-overlay" aria-hidden="true">
            <div className="drop-message">
              <Upload size={28} />
              <strong>释放图片、音频或视频，添加到画布</strong>
              <span>保持媒体原始比例，不拉伸、不裁切</span>
            </div>
          </div>
        )}
      </ReactFlow>
      </CanvasReadOnlyContext.Provider>
      {privateProjectVisibilityUnlockDialog}
      {videoDeletionRequest && createPortal(
        <div
          className="project-dialog-backdrop"
          onMouseDown={() => finishVideoDeletionChoice("cancel")}
        >
          <div
            className="project-dialog project-delete-dialog video-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-video-title"
            aria-describedby="delete-video-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><Trash2 size={22} /></div>
            <div>
              <h2 id="delete-video-title">删除视频节点？</h2>
              <p id="delete-video-description">
                即将删除 {videoDeletionRequest.videoCount} 个视频节点。
                {videoDeletionRequest.filePaths.length
                  ? ` 检测到 ${videoDeletionRequest.filePaths.length} 个本地视频文件，可选择一并永久删除。`
                  : import.meta.env.MODE === "web"
                    ? " 请先在设置中填写服务器可访问的 ComfyUI 输出映射目录，再同时删除文件。"
                    : " 当前没有可定位的本地视频文件，只能删除节点。"}
              </p>
              {(videoDeletionRequest.filePaths.length > 0 || import.meta.env.MODE === "web") && (
                <p className="video-delete-warning">
                  同时删除文件后无法撤销，Ctrl+Z 也不能恢复真实视频文件。
                </p>
              )}
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                onClick={() => finishVideoDeletionChoice("cancel")}
              >
                取消
              </button>
              <button
                type="button"
                className="dialog-cancel video-delete-node-only"
                onClick={() => finishVideoDeletionChoice("node-only")}
              >
                仅删除节点
              </button>
              {(videoDeletionRequest.filePaths.length > 0 || import.meta.env.MODE === "web") && (
                <button
                  type="button"
                  className="dialog-danger"
                  onClick={() => finishVideoDeletionChoice("node-and-file")}
                >
                  <Trash2 size={14} />
                  同时删除文件
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
      {nodeOnlyDeletionRequest && createPortal(
        <div
          className="project-dialog-backdrop"
          onMouseDown={() => { nodeOnlyDeletionRequest.resolve("cancel"); setNodeOnlyDeletionRequest(null); }}
        >
          <div
            className="project-dialog project-delete-dialog node-only-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-node-only-title"
            aria-describedby="delete-node-only-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><Trash2 size={22} /></div>
            <div>
              <h2 id="delete-node-only-title">
                {nodeOnlyDeletionRequest.count > 1 ? `确定删除这 ${nodeOnlyDeletionRequest.count} 个节点？` : "确定删除这个节点？"}
              </h2>
              <p id="delete-node-only-description">
                只删除画布上的{nodeOnlyDeletionRequest.media}节点，{nodeOnlyDeletionRequest.media}文件不会被删除。删除后可以用 Ctrl+Z 撤销。
              </p>
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                onClick={() => { nodeOnlyDeletionRequest.resolve("cancel"); setNodeOnlyDeletionRequest(null); }}
              >
                取消
              </button>
              <button
                type="button"
                className="dialog-danger"
                onClick={() => { nodeOnlyDeletionRequest.resolve("node-only"); setNodeOnlyDeletionRequest(null); }}
              >
                <Trash2 size={14} />
                删除节点
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {imageDeletionRequest && createPortal(
        <div
          className="project-dialog-backdrop"
          onMouseDown={() => finishImageDeletionChoice("cancel")}
        >
          <div
            className="project-dialog project-delete-dialog video-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-image-title"
            aria-describedby="delete-image-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="project-dialog-icon"><Trash2 size={22} /></div>
            <div>
              <h2 id="delete-image-title">删除图片节点？</h2>
              <p id="delete-image-description">
                即将删除 {imageDeletionRequest.imageCount} 个图片节点。
                {imageDeletionRequest.filePaths.length
                  ? ` 检测到 ${imageDeletionRequest.filePaths.length} 个本地图片文件，可选择一并永久删除。`
                  : " 当前没有可定位的本地图片文件，只能删除节点。"}
              </p>
              {imageDeletionRequest.filePaths.length > 0 && (
                <p className="video-delete-warning">
                  同时删除文件后无法撤销，Ctrl+Z 也不能恢复真实图片文件。
                </p>
              )}
            </div>
            <div className="project-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                autoFocus
                onClick={() => finishImageDeletionChoice("cancel")}
              >
                取消
              </button>
              <button
                type="button"
                className="dialog-cancel video-delete-node-only"
                onClick={() => finishImageDeletionChoice("node-only")}
              >
                仅删除节点
              </button>
              {imageDeletionRequest.filePaths.length > 0 && (
                <button
                  type="button"
                  className="dialog-danger"
                  onClick={() => finishImageDeletionChoice("node-and-file")}
                >
                  <Trash2 size={14} />
                  同时删除文件
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
      <VideoRegenerationDialogs
        videoRegenerationDraft={videoRegenerationDraft}
        setVideoRegenerationDraft={setVideoRegenerationDraft}
        videoRegenerationDialogRef={videoRegenerationDialogRef}
        submitConfiguredVideoRegeneration={submitConfiguredVideoRegeneration}
        videoRegenerationInformationOpen={videoRegenerationInformationOpen}
        setVideoRegenerationInformationOpen={setVideoRegenerationInformationOpen}
        videoRegenerationWorkflowModule={videoRegenerationWorkflowModule}
        videoRegenerationUsesSharedPrimarySteps={videoRegenerationUsesSharedPrimarySteps}
        h3DiffusionModelOptions={videoRegenerationDraft?.colabProfile
          ? [COLAB_PROFILE_MODELS[videoRegenerationDraft.colabProfile]]
          : h3DiffusionModelOptions}
        h3LoraOptions={videoRegenerationDraft?.colabProfile
          ? activeColabAllowedLoras
          : h3LoraOptions}
        h3SamplerOptions={h3SamplerOptions}
        h3SchedulerOptions={h3SchedulerOptions}
        colab={colab.nodeContext}
        saveVideoRegenerationSettings={saveVideoRegenerationSettings}
        presetCollection={activeVideoRegenerationPresets}
        selectedPresetId={selectedVideoRegenerationPresetId}
        selectedPresetModified={selectedVideoRegenerationPresetModified}
        presetName={videoRegenerationPresetName}
        setPresetName={setVideoRegenerationPresetName}
        selectChannel={selectVideoRegenerationChannel}
        selectPreset={selectVideoRegenerationPreset}
        setDefaultPreset={setDefaultVideoRegenerationPreset}
        deletePreset={deleteVideoRegenerationPreset}
        movePreset={moveVideoRegenerationPreset}
        selectedVideoRegenerationPrompt={selectedVideoRegenerationPrompt}
      />
      <VideoUpscaleDialog draft={videoUpscale.draft} setDraft={videoUpscale.setDraft}
        modules={workflowModules.filter((module) => workflowModuleVisibleIds.includes(module.id))} submit={videoUpscale.submit} />
      <SecondarySampleDialog
        secondarySampleDraft={secondarySampleDraft}
        setSecondarySampleDraft={setSecondarySampleDraft}
        secondarySampleDialogRef={secondarySampleDialogRef}
        submitConfiguredSecondarySample={submitConfiguredSecondarySample}
      />
      {canvasContextMenu && createPortal(
        <div
          className={`canvas-context-menu ${canvasContextMenu.nodeIds ? "is-node-menu" : ""}`}
          style={{ left: canvasContextMenu.screenX, top: canvasContextMenu.screenY }}
          role="menu"
          aria-label={canvasContextMenu.nodeIds ? "整理节点" : "新建节点"}
          onContextMenu={(event) => event.preventDefault()}
        >
          {canvasContextMenu.nodeIds ? (
            <>
              <span className="canvas-context-menu-title">整理节点</span>
              {contextMenuGeneratedVideo && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void downloadGeneratedVideo(contextMenuGeneratedVideo.id)}
                >
                  <Download size={15} />
                  <span><strong>下载视频</strong><small>保存当前生成的视频文件</small></span>
                </button>
              )}
              {contextMenuGeneratedImage && (
                <button type="button" role="menuitem" onClick={() => void downloadGeneratedImage(contextMenuGeneratedImage.id)}>
                  <Download size={15} />
                  <span><strong>下载图片</strong><small>保存当前生成的图片文件</small></span>
                </button>
              )}
              {contextMenuUploadedMedia && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void downloadUploadedMedia(contextMenuUploadedMedia.id)}
                >
                  <Download size={15} />
                  <span>
                    <strong>下载原文件</strong>
                    <small>{typeof contextMenuUploadedMedia.content.originalName === "string"
                      ? contextMenuUploadedMedia.content.originalName
                      : contextMenuUploadedMedia.title}</small>
                  </span>
                </button>
              )}
              {contextMenuImageAssetPath && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={contextMenuImageIsProjectPreview}
                  onClick={() => void setImageAsProjectPreview(canvasContextMenu.clickedNodeId ?? "")}
                >
                  {contextMenuImageIsProjectPreview ? <Check size={15} /> : <ImageIcon size={15} />}
                  <span>
                    <strong>{contextMenuImageIsProjectPreview ? "当前项目预览图" : "设为项目预览图"}</strong>
                    <small>显示在项目选择界面的项目卡片上</small>
                  </span>
                </button>
              )}
              {canMergeSelectedFolders ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={folderGroupingBusy}
                  onClick={() => void mergeFolders(canvasContextMenu.nodeIds ?? [])}
                >
                  <FolderKanban size={15} />
                  <span>
                    <strong>合并到新目录</strong>
                    <small>{canvasContextMenu.nodeIds.length} 个目录 · 保留节点与连线</small>
                  </span>
                </button>
              ) : isSingleFolderContextMenu ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={folderGroupingBusy}
                    onClick={() => void cancelFolder(canvasContextMenu.clickedNodeId ?? "")}
                  >
                    <ArrowLeft size={15} />
                    <span>
                      <strong>取消目录</strong>
                      <small>将目录内容移到上一层画布</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    disabled={folderGroupingBusy}
                    onClick={() => void deleteFolderWithContents(canvasContextMenu.clickedNodeId ?? "")}
                  >
                    <Trash2 size={15} />
                    <span>
                      <strong>删除目录</strong>
                      <small>同时删除目录中的全部内容</small>
                    </span>
                  </button>
                </>
              ) : nodesSnapshot.current.find((node) => node.id === canvasContextMenu.clickedNodeId)?.data.record.kind === "video-generation" ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={folderGroupingBusy}
                  onClick={() => void groupRelatedNodesIntoFolder(
                    canvasContextMenu.clickedNodeId ?? "",
                  )}
                >
                  <Clapperboard size={15} />
                  <span><strong>将相关联的所有节点归入目录</strong><small>包含输入素材与下游节点 · 共享输入会复制</small></span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  disabled={folderGroupingBusy}
                  onClick={() => void groupNodesIntoFolder(canvasContextMenu.nodeIds ?? [])}
                >
                  <FolderOpen size={15} />
                  <span>
                    <strong>将选中节点归入目录</strong>
                    <small>{canvasContextMenu.nodeIds.length} 个节点 · 自动命名</small>
                  </span>
                </button>
              )}
              {contextMenuDeletableNodeIds.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="is-danger"
                  onClick={() => {
                    const deleteIds = new Set(contextMenuDeletableNodeIds);
                    const nodesToDelete = nodesSnapshot.current.filter((node) => deleteIds.has(node.id));
                    setCanvasContextMenu(null);
                    void deleteCanvasNodes(nodesToDelete);
                  }}
                >
                  <Trash2 size={15} />
                  <span>
                    <strong>{contextMenuDeletableNodeIds.length === 1 ? "删除节点" : "删除选中节点"}</strong>
                    <small>{contextMenuDeletableNodeIds.length === 1
                      ? "删除此节点，可按 Ctrl+Z 撤销"
                      : `删除 ${contextMenuDeletableNodeIds.length} 个节点，可按 Ctrl+Z 撤销`}</small>
                  </span>
                </button>
              )}
            </>
          ) : (
            <>
              <span className="canvas-context-menu-title">新建</span>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("video-generation")}>
                <Clapperboard size={15} />
                <span><strong>视频生成节点</strong><small>连接素材并提交生成</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("image-generation")}>
                <ImageIcon size={15} />
                <span><strong>图片生成节点</strong><small>文生图，可独立启用放大</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("storyboard-video-generation")}>
                <Sparkles size={15} />
                <span><strong>智能视频生成</strong><small>按分镜内部选择自动筛选提交素材</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("prompt-version")}>
                <History size={15} />
                <span><strong>内容迭代节点</strong><small>存储剧情、剧本、分镜或生成提示词</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("text")}>
                <FileText size={15} />
                <span><strong>文本节点</strong><small>输入提示词或普通文本</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("note")}>
                <StickyNote size={15} />
                <span><strong>备注节点</strong><small>记录说明和想法</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => createNodeFromContextMenu("folder")}>
                <FolderPlus size={15} />
                <span><strong>新建文件夹</strong><small>创建一个空白目录</small></span>
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
      {globalNoticeToast}
    </main>
  );
}



export default function App() {
  const [accessState, setAccessState] = useState<"checking" | "locked" | "unlocked" | "error">("checking");
  const [statusError, setStatusError] = useState("");

  const checkAppLock = useCallback(async () => {
    setAccessState("checking");
    setStatusError("");
    try {
      const status = await invoke<AppLockStatus>("get_app_lock_status");
      // WebRoot has already established the server session through AppLockScreen.
      setAccessState(import.meta.env.MODE === "web" || !status.enabled ? "unlocked" : "locked");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusError(message);
      setAccessState("error");
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme =
      window.localStorage.getItem("infinite-canvas:theme") === "light" ? "light" : "dark";
    document.documentElement.dataset.fontSize =
      window.localStorage.getItem(UI_FONT_SIZE_STORAGE_KEY) === "medium" ? "medium" : "small";
    void checkAppLock();
  }, [checkAppLock]);

  if (accessState === "checking") {
    return (
      <main className="app-lock-screen is-loading" aria-label="正在检查应用锁">
        <div className="app-lock-loading-mark">
          <img src={suCanvasLogo} alt="" />
        </div>
      </main>
    );
  }

  if (accessState === "error") {
    return (
      <main className="app-lock-screen">
        <div className="app-lock-card app-lock-error-card">
          <div className="app-lock-mark">
            <img src={suCanvasLogo} alt="" />
          </div>
          <h1>无法读取应用锁</h1>
          <p>{statusError}</p>
          <button className="app-lock-unlock" type="button" onClick={() => void checkAppLock()}>
            重试
          </button>
        </div>
      </main>
    );
  }

  if (accessState === "locked") {
    return <AppLockScreen onUnlock={() => setAccessState("unlocked")} />;
  }

  return (
    <ReactFlowProvider>
      <CanvasWorkspace />
    </ReactFlowProvider>
  );
}
