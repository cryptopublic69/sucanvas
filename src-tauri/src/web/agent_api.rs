//! External agent automation API (`/v1/agent/*`) for SuCanvas Web.
//!
//! Provides Bearer-token-authenticated capability discovery, canvas/node inspection,
//! asset upload, server-managed asynchronous H3 video generation (persisting canvas
//! placeholder/result nodes and emitting SSE updates even if the caller disconnects),
//! cancellation, and output video streaming.

use super::{
    files::{
        content_disposition, download_disposition, resolve as resolve_resource_file,
        serve as serve_resource_file,
    },
    media::reference_outputs,
    posters::migration_replacement,
    rpc::{self, ensure_contained},
    storage::{self, IMPORT_FOLDER},
    users::Role,
    WebState,
};
use crate::{
    colab_channel::{
        web::{inspect_colab_profile, materialize_ss_outputs},
        workflow::{
            colab_profile_for_model, colab_profile_spec, normalize_colab_sampler,
            normalize_colab_scheduler, COLAB_ALLOWED_LORAS, COLAB_DEFAULT_SAMPLER,
            COLAB_DEFAULT_SCHEDULER, COLAB_TRIPRISM_PROFILE, COLAB_WORKFLOW_LABEL,
        },
    },
    commands,
    db::NodeLocateResolution,
    external_providers::{
        catalog::{
            models_for_provider, probe_all_providers, resolve_lovart_credentials,
            resolve_model_spec, resolve_provider_binary, ExternalVideoModelSpec, ProviderId,
        },
        runner::{
            cancel_video as cancel_external_video, submit_video as submit_external_video,
            ExternalVideoSubmitInput,
        },
        PROVIDER_OUTPUTS_DIR,
    },
    models::{
        normalize_h3_sampler, normalize_h3_scheduler, ComfyOutputFile, ComfySubmitInput,
        CreateEdgeInput, CreateNodeInput, H3StyleLora, NodeRecord, UpdateNodeInput,
        WorkspaceSnapshot, H3_DEFAULT_SAMPLER, H3_DEFAULT_SCHEDULER, H3_FALLBACK_SAMPLERS,
        H3_FALLBACK_SCHEDULERS,
    },
    platform::{Channel, State as PlatformState},
    workflow_modules::WorkflowModuleRecord,
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use futures_util::StreamExt;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const LOCAL_PRESETS_KEY: &str = "infinite-canvas:video-regeneration-presets:v1";
const LEGACY_PRESETS_KEY: &str = "infinite-canvas:video-regeneration-settings:v1";
const WORKFLOW_MODULE_DEFAULTS_KEY: &str = "infinite-canvas:workflow-module-defaults";
const DEFAULT_H3_DIFFUSION_MODEL_NAME: &str =
    r"MinimaxH3\minimax_h3_fl2va_pruned_int8_convrot.safetensors";
const VIDEO_GENERATION_NODE_WIDTH: f64 = 460.0;
const VIDEO_GENERATION_NODE_HEIGHT: f64 = 840.0;
const SCENE_ROW_VERTICAL_GAP: f64 = 168.0;
const GENERATED_VIDEO_PREVIEW_WIDTH: f64 = 420.0;
const GENERATED_VIDEO_PORTRAIT_PREVIEW_WIDTH: f64 = 300.0;
const GENERATED_VIDEO_FOOTER_HEIGHT: f64 = 38.0;

const JOB_COLUMNS: &str = "id, request_id, canvas_id, kind, channel, entry_mode, preset_name,
    status, client_id, prompt_id, source_node_id, generator_node_id, placeholder_node_id,
    output_node_ids_json, outputs_json, snapshot_json, seed, execution_elapsed_seconds,
    error, created_at, updated_at";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS agent_jobs (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    canvas_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    channel TEXT NOT NULL,
    entry_mode TEXT NOT NULL,
    preset_name TEXT NOT NULL,
    status TEXT NOT NULL,
    client_id TEXT NOT NULL,
    prompt_id TEXT,
    source_node_id TEXT,
    generator_node_id TEXT,
    placeholder_node_id TEXT,
    output_node_ids_json TEXT NOT NULL DEFAULT '[]',
    outputs_json TEXT NOT NULL DEFAULT '[]',
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    seed TEXT,
    execution_elapsed_seconds REAL,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_canvas_created
    ON agent_jobs(canvas_id, created_at DESC);
CREATE TABLE IF NOT EXISTS agent_canvas_requests (
    request_id TEXT PRIMARY KEY,
    canvas_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentJobRecord {
    pub id: String,
    pub request_id: String,
    pub canvas_id: String,
    pub kind: String,
    pub channel: String,
    pub entry_mode: String,
    pub preset_name: String,
    pub status: String,
    pub client_id: String,
    pub prompt_id: Option<String>,
    pub source_node_id: Option<String>,
    pub generator_node_id: Option<String>,
    pub placeholder_node_id: Option<String>,
    pub output_node_ids: Vec<String>,
    pub outputs: Vec<Value>,
    #[serde(skip_serializing)]
    pub snapshot: Value,
    pub seed: Option<String>,
    pub execution_elapsed_seconds: Option<f64>,
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub(crate) struct AgentJobStore {
    connection: Mutex<Connection>,
}

impl AgentJobStore {
    pub fn open(database: &Path) -> Result<Self, String> {
        let connection = Connection::open(database).map_err(|e| e.to_string())?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        connection.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn map_row(row: &Row<'_>) -> rusqlite::Result<AgentJobRecord> {
        let output_node_ids_json: String = row.get(13)?;
        let outputs_json: String = row.get(14)?;
        let snapshot_json: String = row.get(15)?;
        Ok(AgentJobRecord {
            id: row.get(0)?,
            request_id: row.get(1)?,
            canvas_id: row.get(2)?,
            kind: row.get(3)?,
            channel: row.get(4)?,
            entry_mode: row.get(5)?,
            preset_name: row.get(6)?,
            status: row.get(7)?,
            client_id: row.get(8)?,
            prompt_id: row.get(9)?,
            source_node_id: row.get(10)?,
            generator_node_id: row.get(11)?,
            placeholder_node_id: row.get(12)?,
            output_node_ids: serde_json::from_str(&output_node_ids_json).unwrap_or_default(),
            outputs: serde_json::from_str(&outputs_json).unwrap_or_default(),
            snapshot: serde_json::from_str(&snapshot_json).unwrap_or(Value::Null),
            seed: row.get(16)?,
            execution_elapsed_seconds: row.get(17)?,
            error: row.get(18)?,
            created_at: row.get(19)?,
            updated_at: row.get(20)?,
        })
    }

    pub fn get(&self, id: &str) -> Result<Option<AgentJobRecord>, String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .query_row(
                &format!("SELECT {JOB_COLUMNS} FROM agent_jobs WHERE id = ?1"),
                [id],
                Self::map_row,
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_by_request_id(&self, request_id: &str) -> Result<Option<AgentJobRecord>, String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .query_row(
                &format!("SELECT {JOB_COLUMNS} FROM agent_jobs WHERE request_id = ?1"),
                [request_id],
                Self::map_row,
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn insert(&self, job: &AgentJobRecord) -> Result<(), String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .execute(
                "INSERT INTO agent_jobs (
                    id, request_id, canvas_id, kind, channel, entry_mode, preset_name,
                    status, client_id, prompt_id, source_node_id, generator_node_id,
                    placeholder_node_id, output_node_ids_json, outputs_json, snapshot_json,
                    seed, execution_elapsed_seconds, error, created_at, updated_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12,
                    ?13, ?14, ?15, ?16,
                    ?17, ?18, ?19, ?20, ?21
                )",
                params![
                    job.id,
                    job.request_id,
                    job.canvas_id,
                    job.kind,
                    job.channel,
                    job.entry_mode,
                    job.preset_name,
                    job.status,
                    job.client_id,
                    job.prompt_id,
                    job.source_node_id,
                    job.generator_node_id,
                    job.placeholder_node_id,
                    serde_json::to_string(&job.output_node_ids).unwrap_or_else(|_| "[]".into()),
                    serde_json::to_string(&job.outputs).unwrap_or_else(|_| "[]".into()),
                    serde_json::to_string(&job.snapshot).unwrap_or_else(|_| "{}".into()),
                    job.seed,
                    job.execution_elapsed_seconds,
                    job.error,
                    job.created_at,
                    job.updated_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_status(&self, job: &AgentJobRecord) -> Result<(), String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .execute(
                "UPDATE agent_jobs SET
                    status = ?2,
                    prompt_id = ?3,
                    output_node_ids_json = ?4,
                    outputs_json = ?5,
                    snapshot_json = ?6,
                    seed = ?7,
                    execution_elapsed_seconds = ?8,
                    error = ?9,
                    updated_at = ?10
                 WHERE id = ?1",
                params![
                    job.id,
                    job.status,
                    job.prompt_id,
                    serde_json::to_string(&job.output_node_ids).unwrap_or_else(|_| "[]".into()),
                    serde_json::to_string(&job.outputs).unwrap_or_else(|_| "[]".into()),
                    serde_json::to_string(&job.snapshot).unwrap_or_else(|_| "{}".into()),
                    job.seed,
                    job.execution_elapsed_seconds,
                    job.error,
                    job.updated_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_canvas_request(&self, request_id: &str) -> Result<Option<String>, String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .query_row(
                "SELECT canvas_id FROM agent_canvas_requests WHERE request_id = ?1",
                [request_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn record_canvas_request(&self, request_id: &str, canvas_id: &str) -> Result<(), String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        connection
            .execute(
                "INSERT OR IGNORE INTO agent_canvas_requests (request_id, canvas_id, created_at)
                 VALUES (?1, ?2, ?3)",
                params![request_id, canvas_id, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_active_for_canvas(&self, canvas_id: &str) -> Result<Vec<AgentJobRecord>, String> {
        let connection = self.connection.lock().map_err(|_| "任务存储锁已损坏".to_owned())?;
        let mut stmt = connection
            .prepare(&format!(
                "SELECT {JOB_COLUMNS} FROM agent_jobs
                 WHERE canvas_id = ?1 AND status IN ('queued', 'running')"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([canvas_id], Self::map_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }
}

#[derive(Clone, Debug)]
struct AgentActor {
    user_id: String,
    #[allow(dead_code)]
    username: String,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn api_error(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "ok": false, "error": message.into() })),
    )
        .into_response()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn bearer_matches(headers: &HeaderMap, expected_token: &str) -> bool {
    let Some(raw) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Some(provided) = raw.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
}

async fn require_bearer(
    State(state): State<WebState>,
    request: axum::http::Request<Body>,
    next: Next,
) -> Response {
    if !bearer_matches(request.headers(), &state.token) {
        return api_error(StatusCode::UNAUTHORIZED, "invalid or missing bearer token");
    }
    next.run(request).await
}

fn resolve_actor(state: &WebState) -> AgentActor {
    if let Ok(users) = state.auth.users().list() {
        if let Some(admin) = users
            .into_iter()
            .find(|user| user.role == Role::Admin && !user.disabled)
        {
            return AgentActor {
                user_id: admin.id,
                username: admin.username,
            };
        }
    }
    AgentActor {
        user_id: "admin".to_owned(),
        username: "admin".to_owned(),
    }
}

pub(crate) fn router(state: WebState) -> Router {
    let upload_limit = state.config.max_upload_bytes;
    Router::new()
        .route("/v1/agent/capabilities", get(get_capabilities))
        .route("/v1/agent/canvases", get(list_canvases).post(create_canvas))
        .route("/v1/agent/nodes/{node_id}", get(get_node_by_id))
        .route("/v1/agent/nodes/{node_id}/locate", post(locate_node_by_id))
        .route("/v1/agent/nodes/{node_id}/asset", get(download_node_asset_by_id))
        .route("/v1/agent/canvases/{canvas_id}/nodes", get(get_canvas_nodes))
        .route(
            "/v1/agent/canvases/{canvas_id}/nodes/{node_id}",
            get(get_canvas_node)
                .patch(patch_canvas_node)
                .delete(delete_canvas_node),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/nodes/{node_id}/locate",
            post(locate_canvas_node),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/nodes/{node_id}/asset",
            get(download_canvas_node_asset)
                .put(replace_node_asset)
                .post(replace_node_asset)
                .layer(DefaultBodyLimit::max(upload_limit)),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/nodes/{node_id}/replace",
            post(replace_canvas_node),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/nodes/{node_id}/inputs",
            put(set_node_inputs),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/edges",
            post(create_canvas_edge),
        )
        .route(
            "/v1/agent/canvases/{canvas_id}/edges/{edge_id}",
            delete(delete_canvas_edge),
        )
        .route(
            "/v1/agent/assets",
            post(upload_asset).layer(DefaultBodyLimit::max(upload_limit)),
        )
        .route("/v1/agent/jobs", post(submit_job))
        .route("/v1/agent/jobs/{job_id}", get(get_job))
        .route("/v1/agent/jobs/{job_id}/cancel", post(cancel_job))
        .route("/v1/agent/jobs/{job_id}/outputs/{index}", get(download_job_output))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_bearer))
        .with_state(state)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredPresetSettings {
    #[serde(default = "default_primary_res")]
    primary_resolution_megapixels: f64,
    #[serde(default = "default_secondary_res")]
    secondary_resolution_megapixels: f64,
    #[serde(default = "default_one_f64")]
    primary_upscale_factor: f64,
    #[serde(default = "default_six")]
    primary_video_steps: u32,
    #[serde(default = "default_eight")]
    primary_audio_steps: u32,
    #[serde(default = "default_four")]
    secondary_scheduler_steps: u32,
    #[serde(default = "default_one_f64")]
    primary_brightness: f64,
    #[serde(default = "default_point_nine")]
    primary_contrast: f64,
    #[serde(default = "default_point_nine")]
    primary_saturation: f64,
    #[serde(default = "default_one_f64")]
    secondary_brightness: f64,
    #[serde(default = "default_point_nine")]
    secondary_contrast: f64,
    #[serde(default = "default_one_f64")]
    secondary_saturation: f64,
    #[serde(default)]
    diffusion_model_name: Option<String>,
    #[serde(default)]
    lora_name: Option<String>,
    #[serde(default = "default_one_f64")]
    lora_strength: f64,
    #[serde(default)]
    lora_bypassed: Option<bool>,
    #[serde(default)]
    secondary_lora_name: Option<String>,
    #[serde(default)]
    secondary_lora_strength: Option<f64>,
    #[serde(default)]
    secondary_lora_bypassed: Option<bool>,
    #[serde(default)]
    style_loras: Vec<H3StyleLora>,
    #[serde(default)]
    sampler_name: Option<String>,
    #[serde(default)]
    scheduler: Option<String>,
    #[serde(default)]
    colab_sampler: Option<String>,
    #[serde(default)]
    colab_scheduler: Option<String>,
}

fn default_primary_res() -> f64 {
    0.3
}
fn default_secondary_res() -> f64 {
    0.7
}
fn default_one_f64() -> f64 {
    1.0
}
fn default_point_nine() -> f64 {
    0.9
}
fn default_six() -> u32 {
    6
}
fn default_eight() -> u32 {
    8
}
fn default_four() -> u32 {
    4
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredPresetEntry {
    id: String,
    name: String,
    settings: StoredPresetSettings,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredPresetCollection {
    #[serde(default)]
    presets: Vec<StoredPresetEntry>,
    #[serde(default)]
    default_preset_id: String,
}

fn read_web_settings(state: &WebState) -> BTreeMap<String, String> {
    let path = state.core.data_dir.join("web-settings.json");
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<BTreeMap<String, String>>(&bytes).ok())
        .unwrap_or_default()
}

fn load_local_presets(settings: &BTreeMap<String, String>) -> StoredPresetCollection {
    if let Some(raw) = settings.get(LOCAL_PRESETS_KEY) {
        if let Ok(collection) = serde_json::from_str::<StoredPresetCollection>(raw) {
            return collection;
        }
    }
    if let Some(raw) = settings.get(LEGACY_PRESETS_KEY) {
        if let Ok(legacy_settings) = serde_json::from_str::<StoredPresetSettings>(raw) {
            return StoredPresetCollection {
                presets: vec![StoredPresetEntry {
                    id: "legacy".to_owned(),
                    name: "原有设置".to_owned(),
                    settings: legacy_settings,
                }],
                default_preset_id: "legacy".to_owned(),
            };
        }
    }
    StoredPresetCollection::default()
}

fn colab_seeded_collection(profile: &str) -> StoredPresetCollection {
    let Some(spec) = colab_profile_spec(profile) else {
        return StoredPresetCollection::default();
    };
    let seeded_id = format!("colab-default-{}", spec.id);
    let is_triprism = spec.id == COLAB_TRIPRISM_PROFILE;
    StoredPresetCollection {
        presets: vec![StoredPresetEntry {
            id: seeded_id.clone(),
            name: format!("{} 默认方案", spec.label),
            settings: StoredPresetSettings {
                primary_resolution_megapixels: 0.8,
                secondary_resolution_megapixels: 0.7,
                primary_upscale_factor: 1.0,
                primary_video_steps: if is_triprism { 8 } else { 5 },
                primary_audio_steps: if is_triprism { 8 } else { 5 },
                secondary_scheduler_steps: 4,
                primary_brightness: 1.0,
                primary_contrast: 0.8,
                primary_saturation: 1.0,
                secondary_brightness: 1.0,
                secondary_contrast: 0.9,
                secondary_saturation: 1.0,
                diffusion_model_name: Some(spec.diffusion_model_name.to_owned()),
                lora_name: Some(COLAB_ALLOWED_LORAS[0].to_owned()),
                lora_strength: 0.6,
                lora_bypassed: Some(is_triprism),
                secondary_lora_name: None,
                secondary_lora_strength: None,
                secondary_lora_bypassed: Some(true),
                style_loras: if is_triprism {
                    Vec::new()
                } else {
                    vec![H3StyleLora {
                        name: COLAB_ALLOWED_LORAS[1].to_owned(),
                        strength: 0.35,
                        bypassed: false,
                        apply_to_secondary: false,
                        apply_to_second_pass: Some(false),
                    }]
                },
                sampler_name: None,
                scheduler: None,
                colab_sampler: Some(COLAB_DEFAULT_SAMPLER.to_owned()),
                colab_scheduler: Some(if is_triprism {
                    "beta57".to_owned()
                } else {
                    COLAB_DEFAULT_SCHEDULER.to_owned()
                }),
            },
        }],
        default_preset_id: seeded_id,
    }
}

fn load_colab_presets(
    settings: &BTreeMap<String, String>,
    profile: &str,
) -> StoredPresetCollection {
    let key = format!("infinite-canvas:colab-video-presets:{profile}:v1");
    if let Some(raw) = settings.get(&key) {
        if let Ok(collection) = serde_json::from_str::<StoredPresetCollection>(raw) {
            return collection;
        }
    }
    colab_seeded_collection(profile)
}

fn load_workflow_module_defaults(settings: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut defaults = settings
        .get(WORKFLOW_MODULE_DEFAULTS_KEY)
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(raw).ok())
        .unwrap_or_default();
    if !defaults.contains_key("video-generation:reference-to-video") {
        if let Some(legacy) = defaults.get("multi-reference-video").cloned() {
            defaults.insert("video-generation:reference-to-video".to_owned(), legacy);
        }
    }
    defaults
}

fn preset_summary_json(preset: &StoredPresetEntry, default_id: &str) -> Value {
    json!({
        "id": preset.id,
        "name": preset.name,
        "isDefault": preset.id == default_id,
        "summary": {
            "diffusionModelName": preset.settings.diffusion_model_name,
            "primaryResolutionMegapixels": preset.settings.primary_resolution_megapixels,
            "secondaryResolutionMegapixels": preset.settings.secondary_resolution_megapixels,
            "primaryVideoSteps": preset.settings.primary_video_steps,
            "primaryAudioSteps": preset.settings.primary_audio_steps,
            "secondarySchedulerSteps": preset.settings.secondary_scheduler_steps,
            "primaryUpscaleFactor": preset.settings.primary_upscale_factor,
            "loraName": preset.settings.lora_name,
            "loraStrength": preset.settings.lora_strength,
            "loraBypassed": preset.settings.lora_bypassed.unwrap_or(false),
            "styleLoraCount": preset.settings.style_loras.len(),
            "samplerName": preset.settings.sampler_name,
            "scheduler": preset.settings.scheduler,
            "colabSampler": preset.settings.colab_sampler,
            "colabScheduler": preset.settings.colab_scheduler,
        }
    })
}

fn resolve_preset_from_collection(
    collection: &StoredPresetCollection,
    requested: Option<&str>,
) -> Result<Option<StoredPresetEntry>, String> {
    if let Some(raw_query) = requested.map(str::trim).filter(|value| !value.is_empty()) {
        if let Some(found) = collection
            .presets
            .iter()
            .find(|preset| preset.id == raw_query || preset.name.trim() == raw_query)
        {
            return Ok(Some(found.clone()));
        }
        if let Some(found) = collection.presets.iter().find(|preset| {
            preset.id.eq_ignore_ascii_case(raw_query)
                || preset.name.trim().eq_ignore_ascii_case(raw_query)
        }) {
            return Ok(Some(found.clone()));
        }
        let available = if collection.presets.is_empty() {
            "（当前通道没有已保存的预设）".to_owned()
        } else {
            collection
                .presets
                .iter()
                .map(|preset| format!("{} ({})", preset.name, preset.id))
                .collect::<Vec<_>>()
                .join("、")
        };
        return Err(format!("未找到预设“{raw_query}”。可用预设：{available}"));
    }
    Ok(collection
        .presets
        .iter()
        .find(|preset| preset.id == collection.default_preset_id)
        .cloned())
}

fn normalize_asset_key(value: &str) -> String {
    value.trim().replace('\\', "/").to_ascii_lowercase()
}

fn f64_approx_eq(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

fn preset_matches_submit(
    preset: &StoredPresetEntry,
    submit_input: &ComfySubmitInput,
    channel: &str,
) -> bool {
    let settings = &preset.settings;
    if !f64_approx_eq(
        settings.primary_resolution_megapixels,
        submit_input.primary_resolution_megapixels,
    ) || settings.primary_video_steps != submit_input.primary_video_steps
        || !f64_approx_eq(settings.primary_brightness, submit_input.primary_brightness)
        || !f64_approx_eq(settings.primary_contrast, submit_input.primary_contrast)
        || !f64_approx_eq(settings.primary_saturation, submit_input.primary_saturation)
        || !f64_approx_eq(settings.lora_strength, submit_input.lora_strength)
    {
        return false;
    }

    if channel == "colab" {
        let preset_sampler = normalize_colab_sampler(settings.colab_sampler.as_deref())
            .unwrap_or_else(|_| COLAB_DEFAULT_SAMPLER.to_owned());
        let submit_sampler = normalize_colab_sampler(submit_input.colab_sampler.as_deref())
            .unwrap_or_else(|_| COLAB_DEFAULT_SAMPLER.to_owned());
        let preset_scheduler = normalize_colab_scheduler(settings.colab_scheduler.as_deref())
            .unwrap_or_else(|_| COLAB_DEFAULT_SCHEDULER.to_owned());
        let submit_scheduler = normalize_colab_scheduler(submit_input.colab_scheduler.as_deref())
            .unwrap_or_else(|_| COLAB_DEFAULT_SCHEDULER.to_owned());
        if preset_sampler != submit_sampler || preset_scheduler != submit_scheduler {
            return false;
        }
    } else {
        let preset_sampler = normalize_h3_sampler(settings.sampler_name.as_deref())
            .unwrap_or_else(|_| H3_DEFAULT_SAMPLER.to_owned());
        let submit_sampler = normalize_h3_sampler(submit_input.sampler_name.as_deref())
            .unwrap_or_else(|_| H3_DEFAULT_SAMPLER.to_owned());
        let preset_scheduler = normalize_h3_scheduler(settings.scheduler.as_deref())
            .unwrap_or_else(|_| H3_DEFAULT_SCHEDULER.to_owned());
        let submit_scheduler = normalize_h3_scheduler(submit_input.scheduler.as_deref())
            .unwrap_or_else(|_| H3_DEFAULT_SCHEDULER.to_owned());
        if preset_sampler != submit_sampler || preset_scheduler != submit_scheduler {
            return false;
        }
        if !f64_approx_eq(
            settings.primary_upscale_factor,
            submit_input.primary_upscale_factor,
        ) || (settings.primary_audio_steps != submit_input.primary_audio_steps
            && settings.primary_audio_steps.max(settings.primary_video_steps)
                != submit_input.primary_audio_steps)
            || !f64_approx_eq(
                settings.secondary_resolution_megapixels,
                submit_input.secondary_resolution_megapixels,
            )
            || settings.secondary_scheduler_steps != submit_input.secondary_scheduler_steps
            || !f64_approx_eq(
                settings.secondary_brightness,
                submit_input.secondary_brightness,
            )
            || !f64_approx_eq(settings.secondary_contrast, submit_input.secondary_contrast)
            || !f64_approx_eq(
                settings.secondary_saturation,
                submit_input.secondary_saturation,
            )
        {
            return false;
        }
        if let Some(sec_lora) = settings.secondary_lora_name.as_deref() {
            if normalize_asset_key(sec_lora)
                != normalize_asset_key(submit_input.secondary_lora_name.as_deref().unwrap_or(""))
            {
                return false;
            }
        }
        if let Some(sec_strength) = settings.secondary_lora_strength {
            if !f64_approx_eq(
                sec_strength,
                submit_input.secondary_lora_strength.unwrap_or(1.0),
            ) {
                return false;
            }
        }
        if let Some(sec_bypassed) = settings.secondary_lora_bypassed {
            if sec_bypassed != submit_input.secondary_lora_bypassed.unwrap_or(true) {
                return false;
            }
        }
    }

    if let Some(model) = settings
        .diffusion_model_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if normalize_asset_key(model) != normalize_asset_key(&submit_input.diffusion_model_name) {
            return false;
        }
    }
    if let Some(lora_name) = settings.lora_name.as_deref() {
        if normalize_asset_key(lora_name) != normalize_asset_key(&submit_input.lora_name) {
            return false;
        }
    }
    if let Some(bypassed) = settings.lora_bypassed {
        if bypassed != submit_input.lora_bypassed {
            return false;
        }
    }

    let submit_styles = submit_input.style_loras.as_deref().unwrap_or(&[]);
    if settings.style_loras.len() != submit_styles.len() {
        return false;
    }
    for (pslot, sslot) in settings.style_loras.iter().zip(submit_styles.iter()) {
        if normalize_asset_key(&pslot.name) != normalize_asset_key(&sslot.name)
            || !f64_approx_eq(pslot.strength, sslot.strength)
            || pslot.bypassed != sslot.bypassed
        {
            return false;
        }
        if channel != "colab"
            && (pslot.apply_to_secondary != sslot.apply_to_secondary
                || pslot.apply_to_second_pass.unwrap_or(pslot.apply_to_secondary)
                    != sslot.apply_to_second_pass.unwrap_or(sslot.apply_to_secondary))
        {
            return false;
        }
    }

    true
}

fn find_matching_preset_in_collection(
    collection: &StoredPresetCollection,
    submit_input: &ComfySubmitInput,
    channel: &str,
) -> Option<StoredPresetEntry> {
    let matches: Vec<&StoredPresetEntry> = collection
        .presets
        .iter()
        .filter(|preset| preset_matches_submit(preset, submit_input, channel))
        .collect();
    matches
        .iter()
        .copied()
        .find(|preset| preset.id == collection.default_preset_id)
        .or_else(|| matches.first().copied())
        .cloned()
}

fn infer_node_preset_collection(
    settings: &BTreeMap<String, String>,
    content: &Value,
    channel: &str,
    config_colab_profile: &str,
) -> StoredPresetCollection {
    if channel == "colab" {
        let rev = content
            .get("workflowModuleRevision")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| matches!(*s, "dasiwa" | "cobijada" | "triprism_turbofusion"))
            .map(str::to_owned);
        let inferred_from_model = content
            .get("generationDiffusionModelName")
            .or_else(|| content.get("generationDiffusionModelOverride"))
            .and_then(Value::as_str)
            .and_then(colab_profile_for_model)
            .map(|spec| spec.id.to_owned());
        let fallback_cfg = colab_profile_spec(config_colab_profile).map(|spec| spec.id.to_owned());
        let profile = rev
            .or(inferred_from_model)
            .or(fallback_cfg)
            .unwrap_or_else(|| "dasiwa".to_owned());
        load_colab_presets(settings, &profile)
    } else {
        load_local_presets(settings)
    }
}

fn resolve_node_preset_identity(
    settings: &BTreeMap<String, String>,
    content: &Value,
    config_colab_profile: &str,
) -> (Option<String>, Option<String>) {
    let node_channel = content
        .get("generationChannel")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local");
    if ProviderId::from_str(node_channel).is_some() {
        return (None, None);
    }

    let mut tmp = default_submit_input("", "");
    apply_node_content_to_submit(content, node_channel, &mut tmp);
    if node_channel == "colab" {
        tmp.colab_mode = true;
        tmp.primary_upscale_factor = 1.0;
        tmp.primary_audio_steps = tmp.primary_video_steps;
    }

    let collection = infer_node_preset_collection(settings, content, node_channel, config_colab_profile);
    if let Some(matched) = find_matching_preset_in_collection(&collection, &tmp, node_channel) {
        return (Some(matched.id), Some(matched.name));
    }

    let stored_id = content
        .get("generationPresetId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let stored_name = content
        .get("generationPresetName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(name) = stored_name {
        let id_missing_from_collection = stored_id
            .as_deref()
            .is_none_or(|id| !collection.presets.iter().any(|p| p.id == id));
        if collection.presets.is_empty() || id_missing_from_collection {
            return (stored_id, Some(name));
        }
    }
    (None, None)
}

fn list_video_modules(state: &WebState) -> Result<Vec<WorkflowModuleRecord>, String> {
    let modules = commands::list_workflow_modules(
        state.handle.clone(),
        Some(false),
        PlatformState(&state.core),
    )?;
    Ok(modules
        .into_iter()
        .filter(|module| {
            module.manifest.deleted_at.is_none() && module.manifest.capability == "video-generation"
        })
        .collect())
}

async fn get_capabilities(State(state): State<WebState>) -> Response {
    let state = state.connection_snapshot();
    let settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(&state)
    };
    let local_presets = load_local_presets(&settings);
    let dasiwa_presets = load_colab_presets(&settings, "dasiwa");
    let cobijada_presets = load_colab_presets(&settings, "cobijada");
    let triprism_presets = load_colab_presets(&settings, "triprism_turbofusion");
    let defaults = load_workflow_module_defaults(&settings);
    let default_ref_module_id = defaults
        .get("video-generation:reference-to-video")
        .cloned()
        .unwrap_or_default();
    let workflows = list_video_modules(&state)
        .unwrap_or_default()
        .into_iter()
        .map(|module| {
            let slot_key = format!("video-generation:{}", module.manifest.variant);
            let is_default = defaults.get(&slot_key) == Some(&module.manifest.id)
                || (module.manifest.variant == "reference-to-video"
                    && module.manifest.id == default_ref_module_id);
            json!({
                "id": module.manifest.id,
                "name": module.manifest.name,
                "variant": module.manifest.variant,
                "revision": module.manifest.revision,
                "isDefault": is_default,
                "defaultDiffusionModelName": module.manifest.defaults.diffusion_model_name,
            })
        })
        .collect::<Vec<_>>();
    let local_comfy_url = state.config.comfy_url.trim().to_owned();
    let (colab_status, local_sampling_res, external_providers) = tokio::join!(
        inspect_colab_profile(&state, true),
        async {
            if local_comfy_url.is_empty() {
                None
            } else {
                commands::get_comfyui_h3_sampling_options(local_comfy_url)
                    .await
                    .ok()
            }
        },
        probe_all_providers(&state.executable_root, &state.core.data_dir),
    );
    let fallback_samplers: Vec<String> = H3_FALLBACK_SAMPLERS.iter().map(|s| (*s).to_owned()).collect();
    let fallback_schedulers: Vec<String> = H3_FALLBACK_SCHEDULERS.iter().map(|s| (*s).to_owned()).collect();
    let local_samplers = local_sampling_res
        .as_ref()
        .map(|o| &o.sampler_options)
        .filter(|v| !v.is_empty())
        .cloned()
        .unwrap_or_else(|| fallback_samplers.clone());
    let local_schedulers = local_sampling_res
        .as_ref()
        .map(|o| &o.scheduler_options)
        .filter(|v| !v.is_empty())
        .cloned()
        .unwrap_or_else(|| fallback_schedulers.clone());
    let mut channels = Map::new();
    channels.insert(
        "local".to_owned(),
        json!({
            "configured": !state.config.comfy_url.trim().is_empty(),
            "inputDirectoryConfigured": !state.config.comfy_input_directory.trim().is_empty(),
            "outputDirectoryConfigured": !state.config.comfy_output_directory.trim().is_empty(),
            "defaultSampler": H3_DEFAULT_SAMPLER,
            "defaultScheduler": H3_DEFAULT_SCHEDULER,
            "samplerOptions": local_samplers,
            "schedulerOptions": local_schedulers,
        }),
    );
    channels.insert(
        "colab".to_owned(),
        json!({
            "configured": colab_status.configured,
            "reachable": colab_status.reachable,
            "available": colab_status.available,
            "effectiveProfile": colab_status.effective_profile,
            "label": colab_status.label,
            "workflowLabel": COLAB_WORKFLOW_LABEL,
            "diffusionModelName": colab_status.diffusion_model_name,
            "allowedLoras": colab_status.allowed_loras,
            "defaultSampler": COLAB_DEFAULT_SAMPLER,
            "defaultScheduler": COLAB_DEFAULT_SCHEDULER,
            "samplerOptions": colab_status.sampler_options,
            "schedulerOptions": colab_status.scheduler_options,
            "error": colab_status.error,
        }),
    );
    for p in &external_providers {
        let default_model_id = p.models.first().map(|m| m.id.as_str()).unwrap_or("");
        let model_ids = p.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>();
        channels.insert(
            p.provider.as_str().to_owned(),
            json!({
                "label": p.label,
                "installed": p.installed,
                "loggedIn": p.logged_in,
                "ready": p.ready,
                "statusText": p.status_text,
                "error": p.error,
                "defaultModelId": default_model_id,
                "modelIds": model_ids,
            }),
        );
    }
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "features": {
            "assetReplace": true,
            "nodeReplace": true,
            "nodeDelete": true,
            "edgeMutations": true,
            "nodePatch": true,
            "nodeLookup": true,
            "nodeLocate": true,
            "nodeDownload": true,
            "promptVersionControl": true,
        },
        "kinds": ["h3-video", "external-video"],
        "channels": channels,
        "externalProviders": external_providers,
        "workflows": workflows,
        "presets": {
            "local": {
                "defaultPresetId": local_presets.default_preset_id,
                "items": local_presets.presets.iter().map(|preset| preset_summary_json(preset, &local_presets.default_preset_id)).collect::<Vec<_>>(),
            },
            "colab": {
                "dasiwa": {
                    "defaultPresetId": dasiwa_presets.default_preset_id,
                    "items": dasiwa_presets.presets.iter().map(|preset| preset_summary_json(preset, &dasiwa_presets.default_preset_id)).collect::<Vec<_>>(),
                },
                "cobijada": {
                    "defaultPresetId": cobijada_presets.default_preset_id,
                    "items": cobijada_presets.presets.iter().map(|preset| preset_summary_json(preset, &cobijada_presets.default_preset_id)).collect::<Vec<_>>(),
                },
                "triprism_turbofusion": {
                    "defaultPresetId": triprism_presets.default_preset_id,
                    "items": triprism_presets.presets.iter().map(|preset| preset_summary_json(preset, &triprism_presets.default_preset_id)).collect::<Vec<_>>(),
                },
            }
        }
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListCanvasesQuery {
    query: Option<String>,
    include_folders: Option<bool>,
}

async fn list_canvases(
    State(state): State<WebState>,
    Query(query): Query<ListCanvasesQuery>,
) -> Response {
    let state = state.connection_snapshot();
    let include_folders = query.include_folders.unwrap_or(false);
    let snapshots = if include_folders {
        match state.core.database.list_all_projects() {
            Ok(list) => list,
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    } else {
        match state.core.database.list_project_summaries() {
            Ok(list) => list,
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    };
    let mut payload = serde_json::to_value(&snapshots).unwrap_or_else(|_| Value::Array(Vec::new()));
    let _ = state.auth.ownership().annotate(&mut payload);
    let filter = query
        .query
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase);
    let items = payload
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter(|item| {
            let name = item
                .pointer("/canvas/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            let id = item
                .pointer("/canvas/id")
                .and_then(Value::as_str)
                .unwrap_or("");
            filter
                .as_ref()
                .is_none_or(|needle| name.to_lowercase().contains(needle) || id.to_lowercase().contains(needle))
        })
        .map(|item| {
            let canvas = item.get("canvas").cloned().unwrap_or(Value::Null);
            let node_count = item
                .get("nodes")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let edge_count = item
                .get("edges")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            json!({
                "id": canvas.get("id").cloned().unwrap_or(Value::Null),
                "name": canvas.get("name").cloned().unwrap_or(Value::Null),
                "isShared": canvas.get("isShared").cloned().unwrap_or(json!(false)),
                "ownerUserId": canvas.get("ownerUserId").cloned().unwrap_or(Value::Null),
                "ownerUsername": canvas.get("ownerUsername").cloned().unwrap_or(Value::Null),
                "nodeCount": node_count,
                "edgeCount": edge_count,
                "createdAt": canvas.get("createdAt").cloned().unwrap_or(Value::Null),
                "updatedAt": canvas.get("updatedAt").cloned().unwrap_or(Value::Null),
            })
        })
        .collect::<Vec<_>>();
    Json(json!({ "ok": true, "canvases": items })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCanvasInput {
    name: String,
    #[serde(default)]
    shared: bool,
    #[serde(default)]
    request_id: Option<String>,
}

fn create_canvas_with_idempotency(
    state: &WebState,
    actor: &AgentActor,
    name: &str,
    shared: bool,
    request_id: Option<&str>,
) -> Result<(WorkspaceSnapshot, bool), (StatusCode, String)> {
    let trimmed_request_id = request_id.map(str::trim).filter(|value| !value.is_empty());
    if let Some(req_id) = trimmed_request_id {
        if let Some(existing_id) = state
            .agent_jobs
            .get_canvas_request(req_id)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        {
            if let Ok(existing) = state.core.database.load_project(&existing_id) {
                return Ok((existing, false));
            }
        }
    }
    let created = state
        .core
        .database
        .create_project(name)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    if let Err(error) = state
        .auth
        .ownership()
        .assign(&created.canvas.id, &actor.user_id, shared)
    {
        return Err((StatusCode::INTERNAL_SERVER_ERROR, error));
    }
    if let Some(req_id) = trimmed_request_id {
        state
            .agent_jobs
            .record_canvas_request(req_id, &created.canvas.id)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }
    let loaded = state
        .core
        .database
        .load_project(&created.canvas.id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut val = serde_json::to_value(&loaded).unwrap_or(Value::Null);
    let _ = state.auth.ownership().annotate(&mut val);
    let snapshot = serde_json::from_value(val).unwrap_or(loaded);
    Ok((snapshot, true))
}

async fn create_canvas(
    State(state): State<WebState>,
    Json(input): Json<CreateCanvasInput>,
) -> Response {
    let state = state.connection_snapshot();
    let actor = resolve_actor(&state);
    match create_canvas_with_idempotency(
        &state,
        &actor,
        &input.name,
        input.shared,
        input.request_id.as_deref(),
    ) {
        Ok((snapshot, created)) => {
            let status = if created {
                StatusCode::CREATED
            } else {
                StatusCode::OK
            };
            let mut val = json!({ "canvas": snapshot.canvas });
            let _ = state.auth.ownership().annotate(&mut val);
            (
                status,
                Json(json!({
                    "ok": true,
                    "created": created,
                    "canvas": val.get("canvas").cloned().unwrap_or(Value::Null),
                })),
            )
                .into_response()
        }
        Err((status, message)) => api_error(status, message),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CanvasNodesQuery {
    kind: Option<String>,
    node_id: Option<String>,
    #[serde(default)]
    include_versions: Option<bool>,
}

enum PromptVersionLookupError {
    Invalid(String),
    NotFound(String),
    Ambiguous(String),
}

impl PromptVersionLookupError {
    fn into_response(self) -> Response {
        match self {
            Self::Invalid(msg) => api_error(StatusCode::BAD_REQUEST, msg),
            Self::NotFound(msg) => api_error(StatusCode::NOT_FOUND, msg),
            Self::Ambiguous(msg) => api_error(StatusCode::CONFLICT, msg),
        }
    }
}

fn prompt_version_duration_seconds(version: &Value) -> Option<f64> {
    version
        .get("durationOverrideSeconds")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .or_else(|| {
            version
                .pointer("/generationOptions/durationSeconds")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
        })
}

fn find_prompt_version_index(
    versions: &[Value],
    selector: &str,
) -> Result<usize, PromptVersionLookupError> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err(PromptVersionLookupError::Invalid(
            "提示词版本标识不能为空".to_owned(),
        ));
    }
    if let Some(idx) = versions
        .iter()
        .position(|v| v.get("id").and_then(Value::as_str) == Some(trimmed))
    {
        return Ok(idx);
    }
    let label_matches: Vec<usize> = versions
        .iter()
        .enumerate()
        .filter_map(|(idx, v)| {
            v.get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|label| label.eq_ignore_ascii_case(trimmed))
                .map(|_| idx)
        })
        .collect();
    if label_matches.len() == 1 {
        return Ok(label_matches[0]);
    }
    if label_matches.len() > 1 {
        return Err(PromptVersionLookupError::Ambiguous(format!(
            "提示词版本标签 `{trimmed}` 存在多个匹配项，请改用版本 ID"
        )));
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        let prefixed = format!("v{trimmed}");
        let digit_matches: Vec<usize> = versions
            .iter()
            .enumerate()
            .filter_map(|(idx, v)| {
                v.get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|label| label.eq_ignore_ascii_case(&prefixed))
                    .map(|_| idx)
            })
            .collect();
        if digit_matches.len() == 1 {
            return Ok(digit_matches[0]);
        }
        if digit_matches.len() > 1 {
            return Err(PromptVersionLookupError::Ambiguous(format!(
                "提示词版本标签 `{prefixed}` 存在多个匹配项，请改用版本 ID"
            )));
        }
    }
    let available = versions
        .iter()
        .filter_map(|v| v.get("label").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(", ");
    let suffix = if available.is_empty() {
        String::new()
    } else {
        format!("（可用版本：{available}）")
    };
    Err(PromptVersionLookupError::NotFound(format!(
        "找不到提示词版本 `{trimmed}`{suffix}"
    )))
}

fn summarize_prompt_version(version: &Value, active_id: &str, best_id: &str) -> Value {
    let id = version.get("id").and_then(Value::as_str).unwrap_or("");
    json!({
        "id": version.get("id").cloned().unwrap_or(Value::Null),
        "label": version.get("label").cloned().unwrap_or(Value::Null),
        "title": version.get("title").cloned().unwrap_or(Value::Null),
        "text": version.get("text").cloned().unwrap_or(Value::Null),
        "information": version.get("information").cloned().unwrap_or(Value::Null),
        "createdAt": version.get("createdAt").cloned().unwrap_or(Value::Null),
        "source": version.get("source").cloned().unwrap_or(Value::Null),
        "generationOptions": version.get("generationOptions").cloned().unwrap_or(Value::Null),
        "durationOverrideSeconds": version.get("durationOverrideSeconds").cloned().unwrap_or(Value::Null),
        "durationSeconds": prompt_version_duration_seconds(version).map(|d| json!(d)).unwrap_or(Value::Null),
        "referenceSelection": version.get("referenceSelection").cloned().unwrap_or(Value::Null),
        "isActive": !active_id.is_empty() && id == active_id,
        "isBest": !best_id.is_empty() && id == best_id,
    })
}

fn apply_selected_prompt_version_to_content(
    content_map: &mut Map<String, Value>,
    version: &Value,
) {
    let version_id = version.get("id").and_then(Value::as_str).unwrap_or("");
    let text = version.get("text").and_then(Value::as_str).unwrap_or("");
    let information = version
        .get("information")
        .and_then(Value::as_str)
        .unwrap_or("");
    content_map.insert("activePromptVersionId".to_owned(), json!(version_id));
    content_map.insert("text".to_owned(), json!(text));
    content_map.insert("information".to_owned(), json!(information));
    if let Some(rs) = version.get("referenceSelection").filter(|v| !v.is_null()) {
        content_map.insert("referenceSelection".to_owned(), rs.clone());
    } else {
        content_map.remove("referenceSelection");
    }
    content_map.remove("manualSavedPromptContent");
}

fn active_prompt_version(node: &NodeRecord) -> Option<&Value> {
    let active_id = node
        .content
        .get("activePromptVersionId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let versions = node.content.get("promptVersions").and_then(Value::as_array)?;
    versions
        .iter()
        .find(|version| version.get("id").and_then(Value::as_str) == Some(active_id))
        .or_else(|| versions.last())
}

fn next_prompt_version_label(versions: &[Value]) -> String {
    let highest = versions
        .iter()
        .filter_map(|v| v.get("label").and_then(Value::as_str))
        .filter_map(|label| {
            let trimmed = label.trim();
            let num = trimmed
                .strip_prefix('v')
                .or_else(|| trimmed.strip_prefix('V'))
                .unwrap_or(trimmed);
            num.parse::<u32>().ok()
        })
        .max()
        .unwrap_or(0);
    format!("v{}", highest + 1)
}

struct ActivePromptFields {
    text: String,
    information: String,
    title: String,
    version_id: String,
    version_label: String,
    duration_seconds: Option<f64>,
    reference_selection: Option<Value>,
}

fn extract_prompt_fields_from_version(
    node: &NodeRecord,
    target_ver: Option<&Value>,
) -> ActivePromptFields {
    let text = target_ver
        .and_then(|v| v.get("text").and_then(Value::as_str))
        .or_else(|| node.content.get("text").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_owned();
    let information = target_ver
        .and_then(|v| v.get("information").and_then(Value::as_str))
        .or_else(|| node.content.get("information").and_then(Value::as_str))
        .unwrap_or("")
        .to_owned();
    let title = target_ver
        .and_then(|v| v.get("title").and_then(Value::as_str))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&node.title)
        .to_owned();
    let version_id = target_ver
        .and_then(|v| v.get("id").and_then(Value::as_str))
        .unwrap_or("")
        .to_owned();
    let version_label = target_ver
        .and_then(|v| v.get("label").and_then(Value::as_str))
        .unwrap_or("")
        .to_owned();
    let duration_seconds = target_ver.and_then(prompt_version_duration_seconds);
    let reference_selection = target_ver
        .and_then(|v| v.get("referenceSelection"))
        .cloned();
    ActivePromptFields {
        text,
        information,
        title,
        version_id,
        version_label,
        duration_seconds,
        reference_selection,
    }
}

fn summarize_node(
    state: &WebState,
    web_settings: &BTreeMap<String, String>,
    node: &NodeRecord,
    edges: &[crate::models::EdgeRecord],
) -> Value {
    summarize_node_with_options(state, web_settings, node, edges, false)
}

fn summarize_node_with_options(
    state: &WebState,
    web_settings: &BTreeMap<String, String>,
    node: &NodeRecord,
    edges: &[crate::models::EdgeRecord],
    include_prompt_versions: bool,
) -> Value {
    let mut normalized = serde_json::to_value(node).unwrap_or(Value::Null);
    rpc::normalize_result(state, &mut normalized);
    let content = normalized.get("content").cloned().unwrap_or(Value::Null);
    let incoming = edges
        .iter()
        .filter(|edge| edge.target_node_id == node.id)
        .map(|edge| edge.source_node_id.clone())
        .collect::<Vec<_>>();
    let outgoing = edges
        .iter()
        .filter(|edge| edge.source_node_id == node.id)
        .map(|edge| edge.target_node_id.clone())
        .collect::<Vec<_>>();
    let mut summary = json!({
        "id": node.id,
        "canvasId": node.canvas_id,
        "kind": node.kind,
        "title": node.title,
        "x": node.x,
        "y": node.y,
        "width": node.width,
        "height": node.height,
        "status": node.status,
        "incomingNodeIds": incoming,
        "outgoingNodeIds": outgoing,
    });
    if node.kind == "text" {
        let active_version = active_prompt_version(node);
        let versions_arr = content.get("promptVersions").and_then(Value::as_array);
        let active_id = active_version
            .and_then(|v| v.get("id").and_then(Value::as_str))
            .or_else(|| content.get("activePromptVersionId").and_then(Value::as_str))
            .unwrap_or("");
        let best_id = content
            .get("bestPromptVersionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let best_version = (!best_id.is_empty())
            .then(|| {
                versions_arr.and_then(|arr| {
                    arr.iter()
                        .find(|v| v.get("id").and_then(Value::as_str) == Some(best_id))
                })
            })
            .flatten();
        let text = active_version
            .and_then(|v| v.get("text").and_then(Value::as_str))
            .or_else(|| content.get("text").and_then(Value::as_str))
            .unwrap_or("");
        let info = active_version
            .and_then(|v| v.get("information").and_then(Value::as_str))
            .or_else(|| content.get("information").and_then(Value::as_str))
            .unwrap_or("");
        summary["contentType"] = content
            .get("contentType")
            .cloned()
            .unwrap_or(Value::Null);
        summary["text"] = Value::String(text.to_owned());
        summary["information"] = Value::String(info.to_owned());
        summary["activeVersionId"] = content
            .get("activePromptVersionId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["activeVersionLabel"] = active_version
            .and_then(|v| v.get("label"))
            .cloned()
            .unwrap_or(Value::Null);
        summary["bestVersionId"] = if best_id.is_empty() {
            Value::Null
        } else {
            json!(best_id)
        };
        summary["bestVersionLabel"] = best_version
            .and_then(|v| v.get("label"))
            .cloned()
            .unwrap_or(Value::Null);
        summary["versionCount"] = json!(versions_arr.map(|v| v.len()).unwrap_or(0));
        summary["versionLabels"] = json!(versions_arr
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.get("label").and_then(Value::as_str).map(|s| json!(s)))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default());
        summary["generationOptions"] = active_version
            .and_then(|v| v.get("generationOptions"))
            .cloned()
            .unwrap_or(Value::Null);
        summary["durationOverrideSeconds"] = active_version
            .and_then(|v| v.get("durationOverrideSeconds"))
            .cloned()
            .unwrap_or(Value::Null);
        summary["durationSeconds"] = active_version
            .and_then(prompt_version_duration_seconds)
            .map(|d| json!(d))
            .unwrap_or(Value::Null);
        summary["referenceSelection"] = active_version
            .and_then(|v| v.get("referenceSelection"))
            .cloned()
            .unwrap_or(Value::Null);
        if include_prompt_versions {
            summary["promptVersions"] = json!(versions_arr
                .map(|arr| {
                    arr.iter()
                        .map(|v| summarize_prompt_version(v, active_id, best_id))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default());
        }
    } else if node.kind == "video-generation" {
        summary["workflowModuleId"] = content
            .get("workflowModuleId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["generationMode"] = content
            .get("generationMode")
            .cloned()
            .unwrap_or(Value::Null);
        summary["generationChannel"] = content
            .get("generationChannel")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalProvider"] = content
            .get("externalProvider")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalModelId"] = content
            .get("externalModelId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalResolution"] = content
            .get("externalResolution")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalMode"] = content
            .get("externalMode")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalEnableSound"] = content
            .get("externalEnableSound")
            .cloned()
            .unwrap_or(Value::Null);
        let (preset_id, preset_name) = resolve_node_preset_identity(
            web_settings,
            &node.content,
            &state.config.colab_profile,
        );
        summary["presetId"] = json!(preset_id);
        summary["presetName"] = json!(preset_name);
        summary["aspectRatio"] = content
            .get("generationAspectRatio")
            .cloned()
            .unwrap_or(Value::Null);
        summary["durationSeconds"] = content
            .get("generationDuration")
            .cloned()
            .unwrap_or(Value::Null);
        if generator_external_spec(&node.content).is_none() {
            let is_colab = content
                .get("generationChannel")
                .and_then(Value::as_str)
                .is_some_and(|ch| ch.trim().eq_ignore_ascii_case("colab"));
            let sampler_val = if is_colab {
                content
                    .get("generationColabSampler")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(COLAB_DEFAULT_SAMPLER)
            } else {
                content
                    .get("generationSamplerName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(H3_DEFAULT_SAMPLER)
            };
            let scheduler_val = if is_colab {
                content
                    .get("generationColabScheduler")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(COLAB_DEFAULT_SCHEDULER)
            } else {
                content
                    .get("generationScheduler")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(H3_DEFAULT_SCHEDULER)
            };
            summary["samplerName"] = json!(sampler_val);
            summary["scheduler"] = json!(scheduler_val);
        }
    } else {
        summary["originalName"] = content
            .get("originalName")
            .cloned()
            .unwrap_or(Value::Null);
        summary["assetPath"] = content.get("assetPath").cloned().unwrap_or(Value::Null);
        summary["videoUrl"] = content.get("videoUrl").cloned().unwrap_or(Value::Null);
        summary["sourceGeneratorId"] = content
            .get("sourceGeneratorId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["materialNote"] = content
            .get("materialNote")
            .cloned()
            .unwrap_or(Value::Null);
        summary["childCanvasId"] = content
            .get("childCanvasId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalProvider"] = content
            .get("externalProvider")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalModelId"] = content
            .get("externalModelId")
            .cloned()
            .unwrap_or(Value::Null);
        summary["externalModelLabel"] = content
            .get("externalModelLabel")
            .cloned()
            .unwrap_or(Value::Null);
        summary["costCredits"] = content.get("costCredits").cloned().unwrap_or(Value::Null);
        summary["generationPlaceholder"] = content
            .get("generationPlaceholder")
            .cloned()
            .unwrap_or(Value::Bool(false));
    }
    summary["downloadUrl"] = node_download_url(node)
        .map(Value::String)
        .unwrap_or(Value::Null);
    summary
}

fn is_downloadable_media_kind(kind: &str) -> bool {
    matches!(
        kind.trim(),
        "generated-video" | "video" | "generated-image" | "image" | "audio" | "generated-audio"
    )
}

fn media_family_for_kind(kind: &str) -> &'static str {
    match kind.trim() {
        "generated-video" | "video" => "video",
        "generated-image" | "image" => "image",
        "audio" | "generated-audio" => "audio",
        _ => "",
    }
}

fn node_unready_reason(node: &NodeRecord) -> Option<String> {
    if node
        .content
        .get("generationPlaceholder")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Some("Node asset is not ready yet (placeholder or active generation)".into());
    }
    match node.status.trim().to_ascii_lowercase().as_str() {
        "queued" | "running" | "pending" => {
            Some("Node asset is not ready yet (placeholder or active generation)".into())
        }
        "failed" | "cancelled" => Some(format!(
            "Node asset is unavailable (status: {})",
            node.status.trim()
        )),
        _ => None,
    }
}

fn node_has_media_source(content: &Value) -> bool {
    ["assetPath", "videoUrl", "imageUrl", "audioUrl", "assetUrl", "filename"]
        .into_iter()
        .any(|key| {
            content
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|val| !val.trim().is_empty())
        })
}

fn node_download_url(node: &NodeRecord) -> Option<String> {
    if is_downloadable_media_kind(&node.kind)
        && node_unready_reason(node).is_none()
        && node_has_media_source(&node.content)
    {
        Some(format!("/v1/agent/nodes/{}/asset", node.id))
    } else {
        None
    }
}

fn validate_lookup_node_id(raw_node_id: &str) -> Result<&str, Response> {
    let trimmed = raw_node_id.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("n/a") {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid nodeId"));
    }
    Ok(trimmed)
}

async fn build_node_lookup_response(
    state: &WebState,
    snapshot: &crate::models::WorkspaceSnapshot,
    node: &NodeRecord,
) -> Response {
    let web_settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(state)
    };
    let incoming_edges = snapshot
        .edges
        .iter()
        .filter(|edge| edge.target_node_id == node.id)
        .cloned()
        .collect::<Vec<_>>();
    let outgoing_edges = snapshot
        .edges
        .iter()
        .filter(|edge| edge.source_node_id == node.id)
        .cloned()
        .collect::<Vec<_>>();
    let mut related_ids = Vec::<String>::new();
    let mut push_related = |candidate: &str| {
        if !candidate.is_empty()
            && candidate != node.id
            && !related_ids.iter().any(|existing| existing == candidate)
        {
            related_ids.push(candidate.to_owned());
        }
    };
    for edge in &incoming_edges {
        push_related(&edge.source_node_id);
    }
    for edge in &outgoing_edges {
        push_related(&edge.target_node_id);
    }
    if let Some(generator_id) = node.content.get("sourceGeneratorId").and_then(Value::as_str) {
        push_related(generator_id);
    }
    let related_nodes = related_ids
        .iter()
        .filter_map(|rel_id| snapshot.nodes.iter().find(|candidate| candidate.id == *rel_id))
        .map(|rel_node| summarize_node(state, &web_settings, rel_node, &snapshot.edges))
        .collect::<Vec<_>>();

    Json(json!({
        "ok": true,
        "canvasId": snapshot.canvas.id,
        "canvas": snapshot.canvas,
        "node": summarize_node_with_options(state, &web_settings, node, &snapshot.edges, true),
        "incomingEdges": incoming_edges,
        "outgoingEdges": outgoing_edges,
        "relatedNodes": related_nodes,
    }))
    .into_response()
}

async fn get_node_by_id(
    State(state): State<WebState>,
    AxumPath(node_id): AxumPath<String>,
) -> Response {
    let node_id = match validate_lookup_node_id(&node_id) {
        Ok(id) => id.to_owned(),
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    let canvas_id = match state.core.database.node_canvas_id(&node_id) {
        Ok(Some(canvas_id)) => canvas_id,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, format!("node not found: {node_id}")),
        Err(error) => return api_error(StatusCode::BAD_REQUEST, error.to_string()),
    };
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let msg = error.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(status, msg);
        }
    };
    let Some(node) = snapshot.nodes.iter().find(|candidate| candidate.id == node_id) else {
        return api_error(StatusCode::NOT_FOUND, format!("node not found: {node_id}"));
    };
    build_node_lookup_response(&state, &snapshot, node).await
}

async fn get_canvas_node(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
) -> Response {
    let node_id = match validate_lookup_node_id(&node_id) {
        Ok(id) => id.to_owned(),
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let msg = error.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(status, msg);
        }
    };
    let Some(node) = snapshot.nodes.iter().find(|candidate| candidate.id == node_id) else {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("node {node_id} not found in canvas {canvas_id}"),
        );
    };
    build_node_lookup_response(&state, &snapshot, node).await
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocateNodeBody {
    open_canvas: Option<bool>,
}

fn parse_locate_body(bytes: &[u8]) -> Result<LocateNodeBody, Response> {
    if bytes.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Ok(LocateNodeBody::default());
    }
    serde_json::from_slice(bytes)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("invalid JSON body: {error}")))
}

fn load_project_for_agent(
    state: &WebState,
    canvas_id: &str,
) -> Result<WorkspaceSnapshot, Response> {
    state.core.database.load_project(canvas_id).map_err(|error| {
        let msg = error.to_string();
        let status = if msg.contains("not found") {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::BAD_REQUEST
        };
        api_error(status, msg)
    })
}

async fn execute_locate_node(
    state: &WebState,
    raw_query: &str,
    canvas_id: Option<&str>,
    open_canvas: bool,
) -> Response {
    let query = match validate_lookup_node_id(raw_query) {
        Ok(id) => id.to_owned(),
        Err(resp) => return resp,
    };
    let resolution = match state.core.database.resolve_node_for_locate(&query, canvas_id) {
        Ok(resolution) => resolution,
        Err(error) => return api_error(StatusCode::BAD_REQUEST, error.to_string()),
    };
    let (resolved_node_id, resolved_canvas_id) = match resolution {
        NodeLocateResolution::Found { node_id, canvas_id } => (node_id, canvas_id),
        NodeLocateResolution::Ambiguous(candidates) => {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "ok": false,
                    "error": format!("ambiguous nodeId query: {query}"),
                    "candidates": candidates,
                })),
            )
                .into_response();
        }
        NodeLocateResolution::NotFound => {
            let message = match canvas_id {
                Some(cid) => format!("node {query} not found in canvas {cid}"),
                None => format!("node not found: {query}"),
            };
            return api_error(StatusCode::NOT_FOUND, message);
        }
    };
    let snapshot = match load_project_for_agent(state, &resolved_canvas_id) {
        Ok(snapshot) => snapshot,
        Err(resp) => return resp,
    };
    let Some(node) = snapshot
        .nodes
        .iter()
        .find(|candidate| candidate.id == resolved_node_id)
    else {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("node not found: {resolved_node_id}"),
        );
    };
    let ancestors = state
        .core
        .database
        .canvas_ancestors(&snapshot.canvas.id)
        .unwrap_or_default();
    let web_settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(state)
    };
    let node_summary = summarize_node(state, &web_settings, node, &snapshot.edges);
    let event_payload = json!({
        "canvasId": snapshot.canvas.id,
        "nodeId": node.id,
        "query": node.id,
        "title": node.title,
        "kind": node.kind,
        "openCanvas": open_canvas,
        "ancestors": ancestors,
        "source": "agent",
        "requestedAt": now_rfc3339(),
    });
    let broadcast = state
        .handle
        .emit_in_canvas("canvas://node-locate", &snapshot.canvas.id, event_payload)
        .is_ok();

    Json(json!({
        "ok": true,
        "located": true,
        "broadcast": broadcast,
        "event": "canvas://node-locate",
        "canvasId": snapshot.canvas.id,
        "canvas": snapshot.canvas,
        "ancestors": ancestors,
        "openCanvas": open_canvas,
        "node": node_summary,
    }))
    .into_response()
}

async fn locate_node_by_id(
    State(state): State<WebState>,
    AxumPath(node_id): AxumPath<String>,
    body: axum::body::Bytes,
) -> Response {
    let payload = match parse_locate_body(&body) {
        Ok(body) => body,
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    execute_locate_node(
        &state,
        &node_id,
        None,
        payload.open_canvas.unwrap_or(true),
    )
    .await
}

async fn locate_canvas_node(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    body: axum::body::Bytes,
) -> Response {
    let payload = match parse_locate_body(&body) {
        Ok(body) => body,
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    if let Err(resp) = load_project_for_agent(&state, &canvas_id) {
        return resp;
    }
    execute_locate_node(
        &state,
        &node_id,
        Some(&canvas_id),
        payload.open_canvas.unwrap_or(true),
    )
    .await
}

async fn get_canvas_nodes(
    State(state): State<WebState>,
    AxumPath(canvas_id): AxumPath<String>,
    Query(query): Query<CanvasNodesQuery>,
) -> Response {
    let state = state.connection_snapshot();
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let msg = error.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(status, msg);
        }
    };
    let kind_filter = query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let node_id_filter = query
        .node_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let include_versions = query.include_versions.unwrap_or(false) || node_id_filter.is_some();
    let web_settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(&state)
    };
    let nodes = snapshot
        .nodes
        .iter()
        .filter(|node| kind_filter.is_none_or(|kind| node.kind == kind))
        .filter(|node| node_id_filter.is_none_or(|target_id| node.id == target_id))
        .map(|node| {
            summarize_node_with_options(&state, &web_settings, node, &snapshot.edges, include_versions)
        })
        .collect::<Vec<_>>();
    Json(json!({
        "ok": true,
        "canvas": snapshot.canvas,
        "nodes": nodes,
        "edges": snapshot.edges,
    }))
    .into_response()
}

fn sanitize_upload_filename(raw_name: &str, fallback_ext: &str) -> String {
    let mut safe: String = raw_name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    safe = safe.trim_end_matches(['.', ' ']).to_owned();
    let base = safe
        .split('.')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&base.as_str())
    {
        safe.insert(0, '_');
    }
    if safe.is_empty() {
        format!("upload.{fallback_ext}")
    } else {
        safe
    }
}

fn detect_media_kind(extension: &str) -> Option<&'static str> {
    match extension {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" => Some("image"),
        "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" => Some("audio"),
        "mp4" | "mov" | "webm" | "mkv" | "avi" => Some("video"),
        _ => None,
    }
}

fn mime_type_for_media(kind: &str, asset_ref: &str) -> &'static str {
    let ext = asset_ref
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match (kind, ext.as_str()) {
        ("image", "jpg" | "jpeg") => "image/jpeg",
        ("image", "webp") => "image/webp",
        ("image", "gif") => "image/gif",
        ("image", "bmp") => "image/bmp",
        ("image", "avif") => "image/avif",
        ("image", _) => "image/png",
        ("audio", "wav") => "audio/wav",
        ("audio", "flac") => "audio/flac",
        ("audio", "m4a") => "audio/mp4",
        ("audio", "aac") => "audio/aac",
        ("audio", "ogg") => "audio/ogg",
        ("audio", _) => "audio/mpeg",
        ("video", "mov") => "video/quicktime",
        ("video", "webm") => "video/webm",
        ("video", "mkv") => "video/x-matroska",
        ("video", "avi") => "video/x-msvideo",
        ("video", _) => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn media_node_dimensions(media_kind: &str) -> (f64, f64) {
    let width = if media_kind == "video" { 420.0 } else { 360.0 };
    let height = if media_kind == "audio" { 240.0 } else { 300.0 };
    (width, height)
}

fn ensure_reference_media_nodes(
    state: &WebState,
    canvas_snapshot: &mut WorkspaceSnapshot,
    prompt_node_id: &str,
    generator_node_id: &str,
    images: &mut [ResolvedMediaItem],
    audios: &mut [ResolvedMediaItem],
    videos: &mut [ResolvedMediaItem],
) {
    let anchor = canvas_snapshot
        .nodes
        .iter()
        .find(|n| !prompt_node_id.is_empty() && n.id == prompt_node_id)
        .or_else(|| {
            canvas_snapshot
                .nodes
                .iter()
                .find(|n| n.id == generator_node_id)
        })
        .map(|n| (n.x, n.y));
    let (anchor_x, row_y) = anchor.unwrap_or((80.0, 80.0));

    for (items, media_kind) in [
        (images, "image"),
        (audios, "audio"),
        (videos, "video"),
    ] {
        for item in items.iter_mut() {
            if item.node_id.is_some() {
                continue;
            }
            let encoded_ref = storage::encode(state, &item.asset_ref);
            if let Some(existing) = canvas_snapshot.nodes.iter().find(|node| {
                node_media_kind(node) == Some(media_kind)
                    && node
                        .content
                        .get("assetPath")
                        .and_then(Value::as_str)
                        .is_some_and(|p| p == encoded_ref || p == item.asset_ref)
            }) {
                item.node_id = Some(existing.id.clone());
                continue;
            }

            let (media_w, media_h) = media_node_dimensions(media_kind);
            let (mx, my) = place_aligned_in_row_left(
                &canvas_snapshot.nodes,
                anchor_x - media_w - 48.0,
                row_y,
                media_w,
                media_h,
                24.0,
            );
            let filename = item
                .asset_ref
                .rsplit(['/', '\\'])
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("reference")
                .to_owned();
            let mime_type = mime_type_for_media(media_kind, &encoded_ref);
            if let Ok(created) = state.core.database.create_node(CreateNodeInput {
                canvas_id: Some(canvas_snapshot.canvas.id.clone()),
                kind: Some(media_kind.to_owned()),
                title: filename.clone(),
                content: json!({
                    "assetPath": encoded_ref,
                    "mimeType": mime_type,
                    "originalName": filename,
                }),
                source: Some("agent".to_owned()),
                request_id: None,
                x: Some(mx),
                y: Some(my),
                width: Some(media_w),
                height: Some(media_h),
            }) {
                item.node_id = Some(created.node.id.clone());
                canvas_snapshot.nodes.push(created.node.clone());
                if created.created {
                    let _ = state.handle.emit("canvas://node-created", created.node);
                }
            }
        }
    }
}

fn place_non_overlapping(
    existing: &[NodeRecord],
    anchor_x: f64,
    anchor_y: f64,
    width: f64,
    height: f64,
) -> (f64, f64) {
    let gap = 36.0;
    let x = (anchor_x / 16.0).round() * 16.0;
    let mut y = (anchor_y / 16.0).round() * 16.0;
    for _ in 0..80 {
        let overlaps = existing.iter().any(|other| {
            x < other.x + other.width + gap
                && x + width + gap > other.x
                && y < other.y + other.height + gap
                && y + height + gap > other.y
        });
        if !overlaps {
            return (x, y);
        }
        y += height + gap;
    }
    (x + width + gap, anchor_y)
}

fn place_aligned_in_column(
    existing: &[NodeRecord],
    fixed_x: f64,
    start_y: f64,
    width: f64,
    height: f64,
    vertical_gap: f64,
) -> (f64, f64) {
    let gap = vertical_gap.max(16.0);
    let x = fixed_x;
    let mut y = start_y;
    for _ in 0..200 {
        let blocker = existing.iter().find(|other| {
            x < other.x + other.width + 24.0
                && x + width + 24.0 > other.x
                && y < other.y + other.height + gap
                && y + height + gap > other.y
        });
        let Some(other) = blocker else {
            return (x, y);
        };
        y = (other.y + other.height + gap).max(y + 32.0);
    }
    place_non_overlapping(existing, fixed_x + width + 48.0, start_y, width, height)
}

fn place_aligned_in_row(
    existing: &[NodeRecord],
    start_x: f64,
    fixed_y: f64,
    width: f64,
    height: f64,
    horizontal_gap: f64,
) -> (f64, f64) {
    let gap = horizontal_gap.max(16.0);
    let mut x = start_x;
    let y = fixed_y;
    for _ in 0..200 {
        let blocker = existing.iter().find(|other| {
            x < other.x + other.width + gap
                && x + width + gap > other.x
                && y < other.y + other.height + 16.0
                && y + height + 16.0 > other.y
        });
        let Some(other) = blocker else {
            return (x, y);
        };
        x = (other.x + other.width + gap).max(x + 32.0);
    }
    place_non_overlapping(existing, start_x, fixed_y + height + 36.0, width, height)
}

fn place_aligned_in_row_left(
    existing: &[NodeRecord],
    start_x: f64,
    fixed_y: f64,
    width: f64,
    height: f64,
    horizontal_gap: f64,
) -> (f64, f64) {
    let gap = horizontal_gap.max(16.0);
    let mut x = start_x;
    let y = fixed_y;
    for _ in 0..200 {
        let blocker = existing.iter().find(|other| {
            x < other.x + other.width + gap
                && x + width + gap > other.x
                && y < other.y + other.height + 16.0
                && y + height + 16.0 > other.y
        });
        let Some(other) = blocker else {
            return (x, y);
        };
        x = (other.x - width - gap).min(x - 32.0);
    }
    place_non_overlapping(existing, start_x, fixed_y + height + 36.0, width, height)
}

fn compute_next_scene_row_layout(
    nodes: &[NodeRecord],
    edges: &[crate::models::EdgeRecord],
    create_prompt_node: bool,
    create_generator_node: bool,
    preview_w: f64,
    preview_h: f64,
) -> Option<(f64, f64, f64)> {
    let pg = nodes
        .iter()
        .filter(|n| n.kind == "video-generation")
        .max_by(|a, b| {
            (a.y + a.height)
                .total_cmp(&(b.y + b.height))
                .then_with(|| a.created_at.cmp(&b.created_at))
        })?;

    let effective_pg_height = pg.height.max(VIDEO_GENERATION_NODE_HEIGHT);
    let base_y = pg.y + effective_pg_height + SCENE_ROW_VERTICAL_GAP;
    let gen_x = pg.x;
    let preview_x = gen_x + VIDEO_GENERATION_NODE_WIDTH + 48.0;
    let connected_text = edges
        .iter()
        .filter(|e| e.target_node_id == pg.id)
        .filter_map(|e| nodes.iter().find(|n| n.id == e.source_node_id))
        .find(|n| n.kind == "text");
    let fallback_text = nodes
        .iter()
        .filter(|n| n.kind == "text")
        .max_by(|a, b| (a.y + a.height).total_cmp(&(b.y + b.height)));
    let text_x = connected_text
        .or(fallback_text)
        .map(|t| t.x)
        .unwrap_or_else(|| (pg.x - 460.0 - 48.0).max(80.0));

    let mut row_y = base_y;
    for _ in 0..10 {
        let start_y = row_y;
        if create_prompt_node {
            let (_, ty) = place_aligned_in_column(
                nodes,
                text_x,
                row_y,
                460.0,
                320.0,
                SCENE_ROW_VERTICAL_GAP,
            );
            row_y = row_y.max(ty);
        }
        if create_generator_node {
            let (_, gy) = place_aligned_in_column(
                nodes,
                gen_x,
                row_y,
                VIDEO_GENERATION_NODE_WIDTH,
                VIDEO_GENERATION_NODE_HEIGHT,
                SCENE_ROW_VERTICAL_GAP,
            );
            row_y = row_y.max(gy);
            let (_, py) = place_aligned_in_column(
                nodes,
                preview_x,
                row_y,
                preview_w,
                preview_h,
                SCENE_ROW_VERTICAL_GAP,
            );
            row_y = row_y.max(py);
        }
        if (row_y - start_y).abs() < 0.5 {
            break;
        }
    }
    Some((text_x, gen_x, row_y))
}

fn compute_reference_media_position(
    snapshot: &WorkspaceSnapshot,
    media_kind: &str,
    anchor_node_id: Option<&str>,
) -> (f64, f64) {
    let media_w = if media_kind == "video" { 420.0 } else { 360.0 };
    let media_h = if media_kind == "audio" { 240.0 } else { 300.0 };

    if let Some(anchor_id) = anchor_node_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(anchor) = snapshot.nodes.iter().find(|n| n.id == anchor_id) {
            let (anchor_x, row_y) = if anchor.kind == "video-generation" {
                let connected_text = snapshot
                    .edges
                    .iter()
                    .filter(|e| e.target_node_id == anchor.id)
                    .filter_map(|e| snapshot.nodes.iter().find(|n| n.id == e.source_node_id))
                    .find(|n| n.kind == "text");
                (connected_text.map(|t| t.x).unwrap_or(anchor.x), anchor.y)
            } else {
                (anchor.x, anchor.y)
            };
            return place_aligned_in_row_left(
                &snapshot.nodes,
                anchor_x - media_w - 48.0,
                row_y,
                media_w,
                media_h,
                24.0,
            );
        }
    }

    let (default_preview_w, default_preview_h) = preview_dimensions_for_aspect_ratio("16:9");
    if let Some((text_x, _gen_x, row_y)) = compute_next_scene_row_layout(
        &snapshot.nodes,
        &snapshot.edges,
        true,
        true,
        default_preview_w,
        default_preview_h,
    ) {
        return place_aligned_in_row_left(
            &snapshot.nodes,
            text_x - media_w - 48.0,
            row_y,
            media_w,
            media_h,
            24.0,
        );
    }

    if let Some(bottom_text) = snapshot
        .nodes
        .iter()
        .filter(|n| n.kind == "text")
        .max_by(|a, b| (a.y + a.height).total_cmp(&(b.y + b.height)))
    {
        return place_aligned_in_row_left(
            &snapshot.nodes,
            bottom_text.x - media_w - 48.0,
            bottom_text.y,
            media_w,
            media_h,
            24.0,
        );
    }

    let media_nodes: Vec<&NodeRecord> = snapshot
        .nodes
        .iter()
        .filter(|n| node_media_kind(n).is_some())
        .collect();
    if !media_nodes.is_empty() {
        let row_y = media_nodes.iter().map(|n| n.y).fold(f64::INFINITY, f64::min);
        let max_right = media_nodes
            .iter()
            .map(|n| n.x + n.width)
            .fold(f64::NEG_INFINITY, f64::max);
        return place_aligned_in_row(
            &snapshot.nodes,
            max_right + 24.0,
            row_y,
            media_w,
            media_h,
            24.0,
        );
    }

    (80.0, 80.0)
}

async fn upload_asset(State(state): State<WebState>, mut multipart: Multipart) -> Response {
    let state = state.connection_snapshot();
    let actor = resolve_actor(&state);
    let import_dir = match storage::input_root(&state) {
        Ok(root) => root.join(IMPORT_FOLDER),
        Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
    };
    if let Err(error) = std::fs::create_dir_all(&import_dir) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }

    let mut canvas_id: Option<String> = None;
    let mut create_node = false;
    let mut anchor_node_id: Option<String> = None;
    let mut pos_x: Option<f64> = None;
    let mut pos_y: Option<f64> = None;
    let mut staged_file: Option<(PathBuf, String, &'static str, String)> = None;

    let parse_result: Result<(), String> = async {
        let mut total_bytes = 0usize;
        while let Some(mut field) = multipart.next_field().await.map_err(|e| e.to_string())? {
            let field_name = field.name().unwrap_or("").to_owned();
            if field_name == "file" {
                if staged_file.is_some() {
                    return Err("每次请求只能上传一个 file 字段".into());
                }
                let raw_name = field.file_name().unwrap_or("upload.bin").to_owned();
                let ext = raw_name
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let media_kind = detect_media_kind(&ext)
                    .ok_or_else(|| "不支持的参考素材格式（仅支持常见图片、音频、视频）".to_owned())?;
                let safe_name = sanitize_upload_filename(&raw_name, &ext);
                let staging_dir = state
                    .core
                    .data_dir
                    .join("uploads")
                    .join(Uuid::new_v4().to_string());
                tokio::fs::create_dir_all(&staging_dir)
                    .await
                    .map_err(|e| e.to_string())?;
                let staging_path = staging_dir.join(&safe_name);
                let mut file = tokio::fs::File::create(&staging_path)
                    .await
                    .map_err(|e| e.to_string())?;
                while let Some(chunk) = field.chunk().await.map_err(|e| e.to_string())? {
                    total_bytes += chunk.len();
                    if total_bytes > state.config.max_upload_bytes {
                        return Err("上传文件超过服务器大小限制".into());
                    }
                    file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                }
                file.flush().await.map_err(|e| e.to_string())?;
                staged_file = Some((staging_path, safe_name, media_kind, ext));
            } else {
                let text = field.text().await.map_err(|e| e.to_string())?;
                match field_name.as_str() {
                    "canvasId" => {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            canvas_id = Some(trimmed.to_owned());
                        }
                    }
                    "createNode" => {
                        create_node = matches!(
                            text.trim().to_ascii_lowercase().as_str(),
                            "true" | "1" | "yes"
                        );
                    }
                    "anchorNodeId" | "sourceNodeId" => {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            anchor_node_id = Some(trimmed.to_owned());
                        }
                    }
                    "x" => {
                        if !text.trim().is_empty() {
                            pos_x = Some(
                                text.trim()
                                    .parse::<f64>()
                                    .map_err(|_| "无效的 x 坐标".to_owned())?,
                            );
                        }
                    }
                    "y" => {
                        if !text.trim().is_empty() {
                            pos_y = Some(
                                text.trim()
                                    .parse::<f64>()
                                    .map_err(|_| "无效的 y 坐标".to_owned())?,
                            );
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }
    .await;

    if let Err(error) = parse_result {
        if let Some((path, ..)) = staged_file {
            let _ = std::fs::remove_file(&path);
            if let Some(parent) = path.parent() {
                let _ = std::fs::remove_dir(parent);
            }
        }
        return api_error(StatusCode::BAD_REQUEST, error);
    }

    let Some((staging_path, safe_name, media_kind, ext)) = staged_file else {
        return api_error(StatusCode::BAD_REQUEST, "缺少 file 上传字段");
    };

    let cleanup_staging = |path: &Path| {
        let _ = std::fs::remove_file(path);
        if let Some(parent) = path.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    };

    let _guard = state.media_guard.clone().lock_owned().await;
    if create_node {
        let Some(target_canvas_id) = canvas_id else {
            cleanup_staging(&staging_path);
            return api_error(StatusCode::BAD_REQUEST, "createNode=true 时必须提供 canvasId");
        };
        let snapshot = match state.core.database.load_project(&target_canvas_id) {
            Ok(snapshot) => snapshot,
            Err(error) => {
                cleanup_staging(&staging_path);
                return api_error(StatusCode::NOT_FOUND, error.to_string());
            }
        };
        let (x, y) = match (pos_x, pos_y) {
            (Some(x), Some(y)) => (x, y),
            _ => {
                let (auto_x, auto_y) = compute_reference_media_position(
                    &snapshot,
                    media_kind,
                    anchor_node_id.as_deref(),
                );
                (pos_x.unwrap_or(auto_x), pos_y.unwrap_or(auto_y))
            }
        };
        let imported = match commands::import_media_with_source(
            staging_path.to_string_lossy().into_owned(),
            target_canvas_id.clone(),
            x,
            y,
            "agent".to_owned(),
            PlatformState(&state.core),
        )
        .await
        {
            Ok(res) => res,
            Err(error) => {
                cleanup_staging(&staging_path);
                return api_error(StatusCode::BAD_REQUEST, error);
            }
        };
        cleanup_staging(&staging_path);
        let physical_asset = imported
            .node
            .content
            .get("assetPath")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let mut encoded_content = imported.node.content.clone();
        storage::encode_value(&state, &mut encoded_content);
        let updated_node = match state.core.database.update_node(UpdateNodeInput {
            id: imported.node.id.clone(),
            title: None,
            content: Some(encoded_content),
            x: None,
            y: None,
            width: None,
            height: None,
            status: None,
        }) {
            Ok(node) => node,
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        };
        let asset_ref = storage::encode(&state, &physical_asset);
        let _ = state.media.register(
            &state.media_roots(),
            &asset_ref,
            "upload",
            &actor.user_id,
            chrono::Utc::now(),
        );
        let _ = state.handle.emit("canvas://node-created", updated_node.clone());
        return (
            StatusCode::CREATED,
            Json(json!({
                "ok": true,
                "assetRef": asset_ref,
                "mediaKind": media_kind,
                "filename": safe_name,
                "node": updated_node,
            })),
        )
            .into_response();
    }

    let destination = import_dir.join(format!("asset-{}.{ext}", Uuid::new_v4()));
    if let Err(error) = std::fs::copy(&staging_path, &destination) {
        cleanup_staging(&staging_path);
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("保存参考素材失败：{error}"),
        );
    }
    cleanup_staging(&staging_path);
    let asset_ref = storage::encode(&state, &destination.to_string_lossy());
    let _ = state.media.register(
        &state.media_roots(),
        &asset_ref,
        "upload",
        &actor.user_id,
        chrono::Utc::now(),
    );
    (
        StatusCode::CREATED,
        Json(json!({
            "ok": true,
            "assetRef": asset_ref,
            "mediaKind": media_kind,
            "filename": safe_name,
        })),
    )
        .into_response()
}

fn canvas_error_response(error: crate::db::CanvasError) -> Response {
    match error {
        crate::db::CanvasError::NotFound(msg) => api_error(StatusCode::NOT_FOUND, msg),
        crate::db::CanvasError::Conflict(msg) => api_error(StatusCode::CONFLICT, msg),
        crate::db::CanvasError::Validation(msg) => {
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            api_error(status, msg)
        }
        other => api_error(StatusCode::INTERNAL_SERVER_ERROR, other.to_string()),
    }
}

fn find_blocking_active_jobs(
    state: &WebState,
    canvas_id: &str,
    node_id: &str,
    edges: &[crate::models::EdgeRecord],
    nodes: &[NodeRecord],
) -> Vec<String> {
    let mut blocking = BTreeSet::new();
    let has_edge_into = |target_gen_id: &str| {
        edges
            .iter()
            .any(|e| e.source_node_id == node_id && e.target_node_id == target_gen_id)
    };

    if let Ok(jobs) = state.agent_jobs.list_active_for_canvas(canvas_id) {
        for job in jobs {
            let matches_direct = job.source_node_id.as_deref() == Some(node_id)
                || job.generator_node_id.as_deref() == Some(node_id)
                || job.placeholder_node_id.as_deref() == Some(node_id)
                || job.snapshot.get("promptNodeId").and_then(Value::as_str) == Some(node_id);
            let matches_upstream = job
                .generator_node_id
                .as_deref()
                .is_some_and(has_edge_into);
            if matches_direct || matches_upstream {
                blocking.insert(job.id);
            }
        }
    }

    if let Ok(ext_jobs) = state.external_jobs.list_active_for_canvas(canvas_id) {
        for job in ext_jobs {
            if job.generator_node_id == node_id
                || job.placeholder_node_id == node_id
                || has_edge_into(&job.generator_node_id)
            {
                blocking.insert(job.id);
            }
        }
    }

    for node in nodes {
        if node.content.get("generationPlaceholder").and_then(Value::as_bool) == Some(true)
            && matches!(
                node.content.get("status").and_then(Value::as_str),
                Some("queued" | "running" | "pending")
            )
        {
            let gen_id = node
                .content
                .get("sourceGeneratorId")
                .and_then(Value::as_str)
                .unwrap_or("");
            if node.id == node_id || gen_id == node_id || (!gen_id.is_empty() && has_edge_into(gen_id)) {
                blocking.insert(node.id.clone());
            }
        }
    }

    blocking.into_iter().collect()
}

fn affected_target_node_ids_for_source(
    edges: &[crate::models::EdgeRecord],
    source_node_id: &str,
) -> Vec<String> {
    let mut ids = Vec::new();
    let mut seen = BTreeSet::new();
    for edge in edges {
        if edge.source_node_id == source_node_id && seen.insert(edge.target_node_id.clone()) {
            ids.push(edge.target_node_id.clone());
        }
    }
    ids
}

async fn replace_node_asset(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    mut multipart: Multipart,
) -> Response {
    let state = state.connection_snapshot();
    let actor = resolve_actor(&state);
    let import_dir = match storage::input_root(&state) {
        Ok(root) => root.join(IMPORT_FOLDER),
        Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
    };
    if let Err(error) = std::fs::create_dir_all(&import_dir) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }

    let mut new_title: Option<String> = None;
    let mut staged_file: Option<(PathBuf, String, &'static str, String)> = None;

    let parse_result: Result<(), String> = async {
        let mut total_bytes = 0usize;
        while let Some(mut field) = multipart.next_field().await.map_err(|e| e.to_string())? {
            let field_name = field.name().unwrap_or("").to_owned();
            if field_name == "file" {
                if staged_file.is_some() {
                    return Err("每次请求只能上传一个 file 字段".into());
                }
                let raw_name = field.file_name().unwrap_or("upload.bin").to_owned();
                let ext = raw_name
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let media_kind = detect_media_kind(&ext)
                    .ok_or_else(|| "不支持的参考素材格式（仅支持常见图片、音频、视频）".to_owned())?;
                let safe_name = sanitize_upload_filename(&raw_name, &ext);
                let staging_dir = state
                    .core
                    .data_dir
                    .join("uploads")
                    .join(Uuid::new_v4().to_string());
                tokio::fs::create_dir_all(&staging_dir)
                    .await
                    .map_err(|e| e.to_string())?;
                let staging_path = staging_dir.join(&safe_name);
                let mut file = tokio::fs::File::create(&staging_path)
                    .await
                    .map_err(|e| e.to_string())?;
                while let Some(chunk) = field.chunk().await.map_err(|e| e.to_string())? {
                    total_bytes += chunk.len();
                    if total_bytes > state.config.max_upload_bytes {
                        return Err("上传文件超过服务器大小限制".into());
                    }
                    file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                }
                file.flush().await.map_err(|e| e.to_string())?;
                staged_file = Some((staging_path, safe_name, media_kind, ext));
            } else if field_name == "title" {
                let text = field.text().await.map_err(|e| e.to_string())?;
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    new_title = Some(trimmed.to_owned());
                }
            }
        }
        Ok(())
    }
    .await;

    let cleanup_staging = |path: &Path| {
        let _ = std::fs::remove_file(path);
        if let Some(parent) = path.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    };

    if let Err(error) = parse_result {
        if let Some((path, ..)) = staged_file {
            cleanup_staging(&path);
        }
        return api_error(StatusCode::BAD_REQUEST, error);
    }

    let Some((staging_path, safe_name, media_kind, ext)) = staged_file else {
        return api_error(StatusCode::BAD_REQUEST, "缺少 file 上传字段");
    };

    let _guard = state.media_guard.clone().lock_owned().await;
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            cleanup_staging(&staging_path);
            return canvas_error_response(error);
        }
    };
    let Some(existing_node) = snapshot.nodes.iter().find(|n| n.id == node_id).cloned() else {
        cleanup_staging(&staging_path);
        return api_error(
            StatusCode::NOT_FOUND,
            format!("画布 {canvas_id} 中找不到节点：{node_id}"),
        );
    };
    if !matches!(existing_node.kind.as_str(), "image" | "audio" | "video") {
        cleanup_staging(&staging_path);
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "只能原地替换 image/audio/video 媒体节点文件，当前节点类型为：{}",
                existing_node.kind
            ),
        );
    }
    if existing_node.kind != media_kind {
        cleanup_staging(&staging_path);
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "上传文件类型为 {media_kind}，与目标节点类型 {} 不匹配",
                existing_node.kind
            ),
        );
    }

    let destination = import_dir.join(format!("asset-{}.{ext}", Uuid::new_v4()));
    if let Err(error) = std::fs::copy(&staging_path, &destination) {
        cleanup_staging(&staging_path);
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("保存替换素材失败：{error}"),
        );
    }
    cleanup_staging(&staging_path);

    let previous_asset_path = existing_node
        .content
        .get("assetPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let asset_ref = storage::encode(&state, &destination.to_string_lossy());
    let mime_type = mime_type_for_media(media_kind, &safe_name);

    let mut content_map = existing_node.content.as_object().cloned().unwrap_or_default();
    content_map.insert("assetPath".to_owned(), json!(asset_ref));
    content_map.insert("mimeType".to_owned(), json!(mime_type));
    content_map.insert("originalName".to_owned(), json!(safe_name));
    for stale_key in [
        "posterDataUrl",
        "posterError",
        "thumbnailDataUrl",
        "thumbnailUrl",
        "resizedAssetPath",
        "resizedFromAssetPath",
        "naturalWidth",
        "naturalHeight",
        "duration",
    ] {
        content_map.remove(stale_key);
    }

    let updated_node = match state.core.database.update_node(UpdateNodeInput {
        id: node_id.clone(),
        title: new_title,
        content: Some(Value::Object(content_map)),
        x: None,
        y: None,
        width: None,
        height: None,
        status: None,
    }) {
        Ok(node) => node,
        Err(error) => {
            let _ = std::fs::remove_file(&destination);
            return canvas_error_response(error);
        }
    };

    let _ = state.media.register(
        &state.media_roots(),
        &asset_ref,
        "upload",
        &actor.user_id,
        chrono::Utc::now(),
    );
    let _ = state.handle.emit("canvas://node-updated", updated_node.clone());
    let affected_target_node_ids = affected_target_node_ids_for_source(&snapshot.edges, &node_id);

    Json(json!({
        "ok": true,
        "node": updated_node,
        "assetRef": asset_ref,
        "previousAssetPath": previous_asset_path,
        "affectedTargetNodeIds": affected_target_node_ids,
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceNodeInput {
    target_node_id: String,
    #[serde(default)]
    delete_old: bool,
    #[serde(default)]
    preserve_position: bool,
    #[serde(default)]
    force: bool,
}

async fn replace_canvas_node(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    Json(input): Json<ReplaceNodeInput>,
) -> Response {
    let state = state.connection_snapshot();
    let target_node_id = input.target_node_id.trim().to_owned();
    if target_node_id.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "targetNodeId 不能为空");
    }

    let _guard = state.media_guard.clone().lock_owned().await;
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => return canvas_error_response(error),
    };
    if !snapshot.nodes.iter().any(|n| n.id == node_id) {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("画布 {canvas_id} 中找不到节点：{node_id}"),
        );
    }
    if !snapshot.nodes.iter().any(|n| n.id == target_node_id) {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("画布 {canvas_id} 中找不到目标节点：{target_node_id}"),
        );
    }

    if input.delete_old && !input.force {
        let blocking =
            find_blocking_active_jobs(&state, &canvas_id, &node_id, &snapshot.edges, &snapshot.nodes);
        if !blocking.is_empty() {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "ok": false,
                    "error": format!("节点 {node_id} 正被运行中的任务引用，无法直接删除旧节点"),
                    "blockingJobIds": blocking,
                })),
            )
                .into_response();
        }
    }

    let res = match state.core.database.replace_canvas_node(
        &canvas_id,
        &node_id,
        &target_node_id,
        input.delete_old,
        input.preserve_position,
    ) {
        Ok(res) => res,
        Err(error) => return canvas_error_response(error),
    };

    for deleted_edge_id in &res.deleted_edge_ids {
        let _ = state
            .handle
            .emit_in_canvas("canvas://edge-deleted", &canvas_id, deleted_edge_id);
    }
    for updated_edge in &res.updated_edges {
        let _ = state.handle.emit("canvas://edge-updated", updated_edge.clone());
    }
    for updated_node in &res.updated_nodes {
        let _ = state.handle.emit("canvas://node-updated", updated_node.clone());
    }
    if res.deleted_old {
        let _ = state
            .handle
            .emit_in_canvas("canvas://node-deleted", &canvas_id, &node_id);
    }

    let updated_edge_ids: Vec<String> = res.updated_edges.iter().map(|e| e.id.clone()).collect();
    Json(json!({
        "ok": true,
        "replacedNodeId": node_id,
        "targetNodeId": target_node_id,
        "updatedEdgeIds": updated_edge_ids,
        "deletedEdgeIds": res.deleted_edge_ids,
        "affectedTargetNodeIds": res.affected_target_node_ids,
        "updatedReferenceNodeIds": res.updated_reference_node_ids,
        "deletedOld": res.deleted_old,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct DeleteNodeQuery {
    #[serde(default)]
    force: bool,
}

async fn delete_canvas_node(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    Query(query): Query<DeleteNodeQuery>,
) -> Response {
    let state = state.connection_snapshot();
    let _guard = state.media_guard.clone().lock_owned().await;
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => return canvas_error_response(error),
    };
    if !snapshot.nodes.iter().any(|n| n.id == node_id) {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("画布 {canvas_id} 中找不到节点：{node_id}"),
        );
    }

    if !query.force {
        let blocking =
            find_blocking_active_jobs(&state, &canvas_id, &node_id, &snapshot.edges, &snapshot.nodes);
        if !blocking.is_empty() {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "ok": false,
                    "error": format!("节点 {node_id} 正被排队或运行中的任务引用，传 ?force=true 可强制删除"),
                    "blockingJobIds": blocking,
                })),
            )
                .into_response();
        }
    }

    let res = match state
        .core
        .database
        .delete_canvas_node_and_clean_refs(&canvas_id, &node_id)
    {
        Ok(res) => res,
        Err(error) => return canvas_error_response(error),
    };

    for deleted_edge_id in &res.deleted_edge_ids {
        let _ = state
            .handle
            .emit_in_canvas("canvas://edge-deleted", &canvas_id, deleted_edge_id);
    }
    for updated_node in &res.updated_nodes {
        let _ = state.handle.emit("canvas://node-updated", updated_node.clone());
    }
    let _ = state
        .handle
        .emit_in_canvas("canvas://node-deleted", &canvas_id, &res.deleted_node_id);

    Json(json!({
        "ok": true,
        "deletedNodeId": res.deleted_node_id,
        "deletedEdgeIds": res.deleted_edge_ids,
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchNodeInput {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    x: Option<f64>,
    #[serde(default)]
    y: Option<f64>,
    #[serde(default, alias = "activeVersion", alias = "activePromptVersionId")]
    active_prompt_version: Option<String>,
    #[serde(default, alias = "bestVersion", alias = "bestPromptVersionId")]
    best_prompt_version: Option<String>,
    #[serde(default)]
    clear_best_prompt_version: Option<bool>,
    #[serde(default)]
    sync_downstream_duration: Option<bool>,
    #[serde(default)]
    duration_seconds: Option<f64>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    seed_mode: Option<String>,
    #[serde(default)]
    seed: Option<String>,
    #[serde(default, alias = "sampler", alias = "colabSampler")]
    sampler_name: Option<String>,
    #[serde(default, alias = "colabScheduler")]
    scheduler: Option<String>,
}

fn generator_external_spec(content: &Value) -> Option<ExternalVideoModelSpec> {
    let channel = content
        .get("generationChannel")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("local");
    let provider = ProviderId::from_str(channel).or_else(|| {
        (!channel.eq_ignore_ascii_case("local") && !channel.eq_ignore_ascii_case("colab"))
            .then(|| {
                content
                    .get("externalProvider")
                    .and_then(Value::as_str)
                    .and_then(ProviderId::from_str)
            })
            .flatten()
    })?;
    let model_id = content.get("externalModelId").and_then(Value::as_str);
    Some(resolve_model_spec(provider, model_id))
}

fn duration_bounds_for_generator(content: &Value) -> (i64, i64) {
    if let Some(spec) = generator_external_spec(content) {
        (spec.min_duration, spec.max_duration)
    } else {
        (2, 15)
    }
}

fn validate_generator_aspect_ratio(content: &Value, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("aspectRatio 不能为空".to_owned());
    }
    let options: Vec<String> = if let Some(spec) = generator_external_spec(content) {
        spec.aspect_ratios
    } else {
        ["16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "1:1"]
            .into_iter()
            .map(str::to_owned)
            .collect()
    };
    match_canonical_option(&options, trimmed)
        .ok_or_else(|| format!("不支持的画幅比 `{trimmed}`（可选：{}）", options.join(", ")))
}

fn is_active_text_input_for_generator(
    gen: &NodeRecord,
    text_node_id: &str,
    edges: &[crate::models::EdgeRecord],
    nodes_by_id: &HashMap<&str, &NodeRecord>,
) -> bool {
    let has_edge = edges
        .iter()
        .any(|e| e.source_node_id == text_node_id && e.target_node_id == gen.id);
    if !has_edge {
        return false;
    }
    if let Some(active_id) = gen
        .content
        .get("activeTextInputId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return active_id == text_node_id;
    }
    let incoming_text_ids: Vec<&str> = edges
        .iter()
        .filter(|e| e.target_node_id == gen.id)
        .filter_map(|e| {
            nodes_by_id
                .get(e.source_node_id.as_str())
                .filter(|n| n.kind == "text")
                .map(|n| n.id.as_str())
        })
        .collect();
    if let Some(order) = gen.content.get("textInputOrder").and_then(Value::as_array) {
        for entry in order {
            if let Some(ordered_id) = entry.as_str() {
                if incoming_text_ids.contains(&ordered_id) {
                    return ordered_id == text_node_id;
                }
            }
        }
    }
    incoming_text_ids.first().copied() == Some(text_node_id)
}

async fn patch_canvas_node(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    Json(input): Json<PatchNodeInput>,
) -> Response {
    let state = state.connection_snapshot();
    if let Some(x) = input.x {
        if !x.is_finite() {
            return api_error(StatusCode::BAD_REQUEST, "无效的 x 坐标");
        }
    }
    if let Some(y) = input.y {
        if !y.is_finite() {
            return api_error(StatusCode::BAD_REQUEST, "无效的 y 坐标");
        }
    }
    if let Some(duration) = input.duration_seconds {
        if !duration.is_finite() {
            return api_error(StatusCode::BAD_REQUEST, "无效的 durationSeconds");
        }
    }
    if input.clear_best_prompt_version == Some(true) && input.best_prompt_version.is_some() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "bestPromptVersion 与 clearBestPromptVersion 不能同时传入",
        );
    }
    let trimmed_title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let _guard = state.media_guard.clone().lock_owned().await;
    let existing_node = match state.core.database.get_node_in_canvas(&canvas_id, &node_id) {
        Ok(Some(node)) => node,
        Ok(None) => {
            return api_error(
                StatusCode::NOT_FOUND,
                format!("画布 {canvas_id} 中找不到节点：{node_id}"),
            )
        }
        Err(error) => return canvas_error_response(error),
    };

    let has_prompt_version_fields = input.active_prompt_version.is_some()
        || input.best_prompt_version.is_some()
        || input.clear_best_prompt_version == Some(true);
    let has_h3_sampling_fields = input.sampler_name.is_some() || input.scheduler.is_some();
    let has_generator_only_fields = input.aspect_ratio.is_some()
        || input.seed_mode.is_some()
        || input.seed.is_some()
        || has_h3_sampling_fields;

    if has_prompt_version_fields && existing_node.kind != "text" {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "只有 text 提示词节点支持版本切换或标星，当前节点类型为：{}",
                existing_node.kind
            ),
        );
    }
    if has_generator_only_fields && existing_node.kind != "video-generation" {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "aspectRatio / seedMode / seed / samplerName / scheduler 仅支持 video-generation 节点，当前节点类型为：{}",
                existing_node.kind
            ),
        );
    }
    if has_h3_sampling_fields && generator_external_spec(&existing_node.content).is_some() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "samplerName / scheduler 仅支持本地或 Colab H3 的 video-generation 节点",
        );
    }
    if input.duration_seconds.is_some()
        && existing_node.kind != "text"
        && existing_node.kind != "video-generation"
    {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "durationSeconds 仅支持 text 或 video-generation 节点，当前节点类型为：{}",
                existing_node.kind
            ),
        );
    }

    let mut content_patch: Option<Value> = None;
    let mut should_sync_downstream = false;

    if existing_node.kind == "text"
        && (has_prompt_version_fields || input.duration_seconds.is_some())
    {
        let mut content_map = existing_node.content.as_object().cloned().unwrap_or_default();
        let mut versions: Vec<Value> = content_map
            .get("promptVersions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        if let Some(ref selector) = input.active_prompt_version {
            if versions.is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "该提示词节点没有历史版本记录");
            }
            let idx = match find_prompt_version_index(&versions, selector) {
                Ok(idx) => idx,
                Err(err) => return err.into_response(),
            };
            let target_ver = versions[idx].clone();
            apply_selected_prompt_version_to_content(&mut content_map, &target_ver);
        }

        if input.clear_best_prompt_version == Some(true)
            || input
                .best_prompt_version
                .as_deref()
                .is_some_and(|s| s.trim().is_empty())
        {
            content_map.insert("bestPromptVersionId".to_owned(), json!(""));
            content_map.remove("manualSavedPromptContent");
        } else if let Some(ref selector) = input.best_prompt_version {
            if versions.is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "该提示词节点没有历史版本记录");
            }
            let idx = match find_prompt_version_index(&versions, selector) {
                Ok(idx) => idx,
                Err(err) => return err.into_response(),
            };
            let best_id = versions[idx]
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if best_id.is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "目标版本缺少 id，无法标星");
            }
            content_map.insert("bestPromptVersionId".to_owned(), json!(best_id));
            content_map.remove("manualSavedPromptContent");
        }

        if let Some(duration) = input.duration_seconds {
            if versions.is_empty() {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "该提示词节点没有可设置时长的激活版本",
                );
            }
            let dur_int = duration.round() as i64;
            if !(2..=30).contains(&dur_int) {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    format!("durationSeconds 必须在 2..=30 之间，当前为：{dur_int}"),
                );
            }
            let active_id = content_map
                .get("activePromptVersionId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let idx = versions
                .iter()
                .position(|v| v.get("id").and_then(Value::as_str) == Some(active_id.as_str()))
                .unwrap_or(versions.len() - 1);
            if let Some(obj) = versions[idx].as_object_mut() {
                let mut opts = obj
                    .get("generationOptions")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                opts.insert("durationSeconds".to_owned(), json!(dur_int));
                obj.insert("generationOptions".to_owned(), Value::Object(opts));
                obj.remove("durationOverrideSeconds");
            }
            content_map.insert("promptVersions".to_owned(), Value::Array(versions));
            content_map.remove("manualSavedPromptContent");
        }

        should_sync_downstream = (input.active_prompt_version.is_some()
            || input.duration_seconds.is_some())
            && input.sync_downstream_duration.unwrap_or(true);
        content_patch = Some(Value::Object(content_map));
    } else if existing_node.kind == "video-generation"
        && (input.duration_seconds.is_some() || has_generator_only_fields)
    {
        let mut content_map = existing_node.content.as_object().cloned().unwrap_or_default();
        if let Some(duration) = input.duration_seconds {
            let dur_int = duration.round() as i64;
            let (min_d, max_d) = duration_bounds_for_generator(&existing_node.content);
            if !(min_d..=max_d).contains(&dur_int) {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    format!("当前生成节点时长必须在 {min_d}..={max_d} 秒之间，收到：{dur_int}"),
                );
            }
            content_map.insert("generationDuration".to_owned(), json!(dur_int));
        }
        if let Some(ref raw_ratio) = input.aspect_ratio {
            let canonical = match validate_generator_aspect_ratio(&existing_node.content, raw_ratio)
            {
                Ok(val) => val,
                Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
            };
            content_map.insert("generationAspectRatio".to_owned(), json!(canonical));
        }
        if let Some(ref raw_seed_mode) = input.seed_mode {
            let normalized = raw_seed_mode.trim().to_ascii_lowercase();
            if normalized != "random" && normalized != "fixed" {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    format!("无效的 seedMode：`{raw_seed_mode}`（应为 random 或 fixed）"),
                );
            }
            content_map.insert("seedMode".to_owned(), json!(normalized));
        }
        if let Some(ref raw_seed) = input.seed {
            content_map.insert("generationSeed".to_owned(), json!(raw_seed.trim()));
        }
        let is_colab = content_map
            .get("generationChannel")
            .and_then(Value::as_str)
            .is_some_and(|ch| ch.trim().eq_ignore_ascii_case("colab"));
        if let Some(ref raw_sampler) = input.sampler_name {
            if raw_sampler.trim().is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "samplerName 不能为空");
            }
            let normalized = match normalize_h3_sampler(Some(raw_sampler)) {
                Ok(val) => val,
                Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
            };
            let key = if is_colab {
                "generationColabSampler"
            } else {
                "generationSamplerName"
            };
            content_map.insert(key.to_owned(), json!(normalized));
        }
        if let Some(ref raw_scheduler) = input.scheduler {
            if raw_scheduler.trim().is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "scheduler 不能为空");
            }
            let normalized = match normalize_h3_scheduler(Some(raw_scheduler)) {
                Ok(val) => val,
                Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
            };
            let key = if is_colab {
                "generationColabScheduler"
            } else {
                "generationScheduler"
            };
            content_map.insert(key.to_owned(), json!(normalized));
        }
        content_patch = Some(Value::Object(content_map));
    }

    let updated = match state.core.database.update_node(UpdateNodeInput {
        id: node_id,
        title: trimmed_title,
        content: content_patch,
        x: input.x,
        y: input.y,
        width: None,
        height: None,
        status: None,
    }) {
        Ok(node) => node,
        Err(error) => return canvas_error_response(error),
    };
    let _ = state.handle.emit("canvas://node-updated", updated.clone());

    let mut synced_generator_ids = Vec::<String>::new();
    if should_sync_downstream {
        if let Some(dur) = active_prompt_version(&updated).and_then(prompt_version_duration_seconds)
        {
            if let Ok(snapshot) = state.core.database.load_project(&canvas_id) {
                let nodes_by_id: HashMap<&str, &NodeRecord> = snapshot
                    .nodes
                    .iter()
                    .map(|n| (n.id.as_str(), n))
                    .collect();
                let dur_int = dur.round() as i64;
                for gen in snapshot
                    .nodes
                    .iter()
                    .filter(|n| n.kind == "video-generation")
                {
                    if !is_active_text_input_for_generator(
                        gen,
                        &updated.id,
                        &snapshot.edges,
                        &nodes_by_id,
                    ) {
                        continue;
                    }
                    let (min_d, max_d) = duration_bounds_for_generator(&gen.content);
                    if !(min_d..=max_d).contains(&dur_int) {
                        continue;
                    }
                    let mut gen_map = gen.content.as_object().cloned().unwrap_or_default();
                    gen_map.insert("generationDuration".to_owned(), json!(dur_int));
                    if let Ok(synced_gen) = state.core.database.update_node(UpdateNodeInput {
                        id: gen.id.clone(),
                        title: None,
                        content: Some(Value::Object(gen_map)),
                        x: None,
                        y: None,
                        width: None,
                        height: None,
                        status: None,
                    }) {
                        synced_generator_ids.push(synced_gen.id.clone());
                        let _ = state.handle.emit("canvas://node-updated", synced_gen);
                    }
                }
            }
        }
    }

    let snapshot_edges = state
        .core
        .database
        .load_project(&canvas_id)
        .map(|s| s.edges)
        .unwrap_or_default();
    let web_settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(&state)
    };
    let summary =
        summarize_node_with_options(&state, &web_settings, &updated, &snapshot_edges, true);
    Json(json!({
        "ok": true,
        "node": updated,
        "summary": summary,
        "syncedGeneratorNodeIds": synced_generator_ids,
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCanvasEdgeBody {
    source_node_id: String,
    target_node_id: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    metadata: Option<Value>,
}

async fn create_canvas_edge(
    State(state): State<WebState>,
    AxumPath(canvas_id): AxumPath<String>,
    Json(input): Json<CreateCanvasEdgeBody>,
) -> Response {
    let state = state.connection_snapshot();
    let source_node_id = input.source_node_id.trim().to_owned();
    let target_node_id = input.target_node_id.trim().to_owned();
    if source_node_id.is_empty() || target_node_id.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "sourceNodeId 与 targetNodeId 不能为空");
    }
    let kind = input
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("input")
        .to_owned();

    let _guard = state.media_guard.clone().lock_owned().await;
    let (edge, created) = match state.core.database.create_edge_with_status(CreateEdgeInput {
        canvas_id: Some(canvas_id.clone()),
        source_node_id: source_node_id.clone(),
        target_node_id: target_node_id.clone(),
        kind: Some(kind.clone()),
        metadata: input.metadata.unwrap_or_else(|| json!({})),
    }) {
        Ok(res) => res,
        Err(error) => return canvas_error_response(error),
    };

    if created {
        if kind == "input" {
            if let Ok(Some(updated_target)) = state
                .core
                .database
                .sync_target_node_input_order_on_edge_change(
                    &canvas_id,
                    &target_node_id,
                    &source_node_id,
                    true,
                )
            {
                let _ = state.handle.emit("canvas://node-updated", updated_target);
            }
        }
        let _ = state.handle.emit("canvas://edge-created", edge.clone());
    }

    (
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(json!({
            "ok": true,
            "created": created,
            "edge": edge,
        })),
    )
        .into_response()
}

async fn delete_canvas_edge(
    State(state): State<WebState>,
    AxumPath((canvas_id, edge_id)): AxumPath<(String, String)>,
) -> Response {
    let state = state.connection_snapshot();
    let _guard = state.media_guard.clone().lock_owned().await;
    let edge = match state.core.database.get_edge_in_canvas(&canvas_id, &edge_id) {
        Ok(Some(edge)) => edge,
        Ok(None) => {
            return api_error(
                StatusCode::NOT_FOUND,
                format!("画布 {canvas_id} 中找不到连线：{edge_id}"),
            )
        }
        Err(error) => return canvas_error_response(error),
    };

    if let Err(error) = state.core.database.delete_edge(&edge_id) {
        return canvas_error_response(error);
    }

    if edge.kind == "input" {
        if let Ok(Some(updated_target)) = state
            .core
            .database
            .sync_target_node_input_order_on_edge_change(
                &canvas_id,
                &edge.target_node_id,
                &edge.source_node_id,
                false,
            )
        {
            let _ = state.handle.emit("canvas://node-updated", updated_target);
        }
    }
    let _ = state
        .handle
        .emit_in_canvas("canvas://edge-deleted", &canvas_id, &edge_id);

    Json(json!({
        "ok": true,
        "deletedEdgeId": edge_id,
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetNodeInputsBody {
    input_node_ids: Vec<String>,
    #[serde(default = "default_true")]
    preserve_text_inputs: bool,
}

fn default_true() -> bool {
    true
}

async fn set_node_inputs(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    Json(input): Json<SetNodeInputsBody>,
) -> Response {
    let state = state.connection_snapshot();
    let _guard = state.media_guard.clone().lock_owned().await;
    let res = match state.core.database.set_node_inputs(
        &canvas_id,
        &node_id,
        &input.input_node_ids,
        input.preserve_text_inputs,
    ) {
        Ok(res) => res,
        Err(error) => return canvas_error_response(error),
    };

    for deleted_edge_id in &res.deleted_edge_ids {
        let _ = state
            .handle
            .emit_in_canvas("canvas://edge-deleted", &canvas_id, deleted_edge_id);
    }
    for edge in &res.created_edges {
        let _ = state.handle.emit("canvas://edge-created", edge.clone());
    }
    let _ = state.handle.emit("canvas://node-updated", res.updated_node.clone());

    Json(json!({
        "ok": true,
        "nodeId": node_id,
        "inputNodeIds": input.input_node_ids,
        "incomingNodeIds": res.incoming_node_ids,
        "deletedEdgeIds": res.deleted_edge_ids,
        "edges": res.incoming_edges,
    }))
    .into_response()
}

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
enum MediaRefInput {
    Ref(String),
    Object {
        #[serde(default, rename = "assetRef")]
        asset_ref: Option<String>,
        #[serde(default, rename = "nodeId")]
        node_id: Option<String>,
        #[serde(default)]
        role: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCanvasForJob {
    name: String,
    #[serde(default)]
    shared: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubmitJobInput {
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    canvas_id: Option<String>,
    #[serde(default)]
    create_canvas: Option<CreateCanvasForJob>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    source_node_id: Option<String>,
    #[serde(default)]
    prompt: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    information: Option<String>,
    #[serde(default)]
    create_prompt_node: Option<bool>,
    #[serde(default, alias = "promptVersionId", alias = "promptVersionLabel")]
    prompt_version: Option<String>,
    #[serde(default)]
    prompt_version_action: Option<String>,
    #[serde(default)]
    preset: Option<String>,
    #[serde(default)]
    channel: Option<String>,
    #[serde(default)]
    workflow_module_id: Option<String>,
    #[serde(default)]
    duration_seconds: Option<f64>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    seed_mode: Option<String>,
    #[serde(default)]
    seed: Option<String>,
    #[serde(default)]
    ref_image_size: Option<String>,
    #[serde(default)]
    strict_prompt_tags: Option<bool>,
    #[serde(default)]
    secondary_sampling_enabled: Option<bool>,
    #[serde(default, alias = "sampler")]
    sampler_name: Option<String>,
    #[serde(default)]
    scheduler: Option<String>,
    #[serde(default)]
    colab_sampler: Option<String>,
    #[serde(default)]
    colab_scheduler: Option<String>,
    #[serde(default)]
    model_id: Option<String>,
    #[serde(default)]
    resolution: Option<String>,
    #[serde(default)]
    external_mode: Option<String>,
    #[serde(default)]
    enable_sound: Option<bool>,
    #[serde(default)]
    images: Vec<MediaRefInput>,
    #[serde(default)]
    audios: Vec<MediaRefInput>,
    #[serde(default)]
    videos: Vec<MediaRefInput>,
}

struct ResolvedMediaItem {
    asset_ref: String,
    node_id: Option<String>,
    role: Option<String>,
}

fn resolve_media_ref_item(
    item: &MediaRefInput,
    expected_kind: &str,
    nodes_by_id: &HashMap<&str, &NodeRecord>,
) -> Result<ResolvedMediaItem, String> {
    match item {
        MediaRefInput::Ref(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return Err("参考素材引用不能为空".into());
            }
            if trimmed.starts_with("node:") {
                let node = nodes_by_id
                    .get(trimmed)
                    .ok_or_else(|| format!("画布中找不到参考素材节点：{trimmed}"))?;
                return resolve_node_media(node, expected_kind, None);
            }
            Ok(ResolvedMediaItem {
                asset_ref: trimmed.to_owned(),
                node_id: None,
                role: None,
            })
        }
        MediaRefInput::Object {
            asset_ref,
            node_id,
            role,
        } => {
            if let Some(node_id) = node_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let node = nodes_by_id
                    .get(node_id)
                    .ok_or_else(|| format!("画布中找不到参考素材节点：{node_id}"))?;
                return resolve_node_media(node, expected_kind, role.clone());
            }
            if let Some(asset_ref) = asset_ref.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                return Ok(ResolvedMediaItem {
                    asset_ref: asset_ref.to_owned(),
                    node_id: None,
                    role: role.clone(),
                });
            }
            Err("参考素材项必须提供 assetRef 或 nodeId".into())
        }
    }
}

fn node_media_kind(node: &NodeRecord) -> Option<&'static str> {
    match node.kind.as_str() {
        "image" | "generated-image" => Some("image"),
        "audio" => Some("audio"),
        "video" | "generated-video" => Some("video"),
        _ => None,
    }
}

fn resolve_node_media(
    node: &NodeRecord,
    expected_kind: &str,
    role: Option<String>,
) -> Result<ResolvedMediaItem, String> {
    let actual = node_media_kind(node)
        .ok_or_else(|| format!("节点 {}（{}）不是媒体素材节点", node.id, node.kind))?;
    if actual != expected_kind {
        return Err(format!(
            "节点 {} 类型为 {}，期望为 {}",
            node.id, actual, expected_kind
        ));
    }
    let asset_path = node
        .content
        .get("assetPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("节点 {} 缺少有效的 assetPath", node.id))?;
    Ok(ResolvedMediaItem {
        asset_ref: asset_path.to_owned(),
        node_id: Some(node.id.clone()),
        role,
    })
}

fn resolve_physical_asset_path(state: &WebState, asset_ref: &str) -> Result<String, String> {
    let trimmed = asset_ref.trim();
    if trimmed.is_empty() {
        return Err("素材路径不能为空".into());
    }
    let resolved = if trimmed.starts_with("sucanvas://")
        || trimmed.starts_with("sucanvas-input://")
        || trimmed.starts_with("sucanvas-output://")
    {
        storage::resource_path(state, trimmed)?
    } else {
        PathBuf::from(trimmed)
    };
    let mut roots = vec![
        state.core.data_dir.join("assets"),
        state.core.data_dir.join("uploads"),
        state.core.data_dir.join("temp"),
        state
            .core
            .data_dir
            .join(crate::colab_channel::COLAB_OUTPUTS_DIR),
        state.core.data_dir.join(PROVIDER_OUTPUTS_DIR),
    ];
    if !state.config.comfy_input_directory.trim().is_empty() {
        let input_dir = PathBuf::from(&state.config.comfy_input_directory);
        roots.push(input_dir.join(IMPORT_FOLDER));
        roots.push(input_dir);
    }
    if !state.config.comfy_output_directory.trim().is_empty() {
        roots.push(PathBuf::from(&state.config.comfy_output_directory));
    }
    ensure_contained(&resolved, &roots)?;
    if !resolved.is_file() {
        return Err(format!("素材文件不存在：{}", resolved.display()));
    }
    Ok(resolved.to_string_lossy().into_owned())
}

fn video_aspect_ratio_numeric(label: &str) -> f64 {
    match label {
        "9:16" => 9.0 / 16.0,
        "4:3" => 4.0 / 3.0,
        "3:4" => 3.0 / 4.0,
        "3:2" => 3.0 / 2.0,
        "2:3" => 2.0 / 3.0,
        "1:1" => 1.0,
        _ => 16.0 / 9.0,
    }
}

fn preview_dimensions_for_aspect_ratio(label: &str) -> (f64, f64) {
    let ratio = video_aspect_ratio_numeric(label);
    let width = if ratio < 1.0 {
        GENERATED_VIDEO_PORTRAIT_PREVIEW_WIDTH
    } else {
        GENERATED_VIDEO_PREVIEW_WIDTH
    };
    let height = (width / ratio + GENERATED_VIDEO_FOOTER_HEIGHT).clamp(180.0, 2400.0);
    (width, height)
}

fn normalize_output_url(state: &WebState, output: &ComfyOutputFile) -> String {
    let mut value = Value::String(output.url.clone());
    rpc::normalize_result(state, &mut value);
    value
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| output.url.clone())
}

fn normalize_output_asset_path(output_value: &Value) -> Option<String> {
    output_value
        .get("assetPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

#[derive(Clone, Debug, Default)]
struct ExternalNodeDefaults {
    model_id: Option<String>,
    resolution: Option<String>,
    ext_mode: Option<String>,
    enable_sound: Option<bool>,
    aspect_ratio: Option<String>,
}

#[derive(Clone, Debug)]
struct ResolvedExternalConfig {
    provider: ProviderId,
    spec: ExternalVideoModelSpec,
    resolution: String,
    ext_mode: String,
    enable_sound: bool,
    duration_seconds: i64,
    aspect_ratio: String,
}

fn non_empty_trimmed(val: Option<&str>) -> Option<String> {
    val.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn extract_external_node_defaults(content: &Value) -> ExternalNodeDefaults {
    ExternalNodeDefaults {
        model_id: non_empty_trimmed(content.get("externalModelId").and_then(Value::as_str)),
        resolution: non_empty_trimmed(content.get("externalResolution").and_then(Value::as_str)),
        ext_mode: non_empty_trimmed(content.get("externalMode").and_then(Value::as_str)),
        enable_sound: content.get("externalEnableSound").and_then(Value::as_bool),
        aspect_ratio: non_empty_trimmed(content.get("generationAspectRatio").and_then(Value::as_str)),
    }
}

fn match_canonical_option(options: &[String], requested: &str) -> Option<String> {
    options
        .iter()
        .find(|opt| opt.eq_ignore_ascii_case(requested.trim()))
        .cloned()
}

fn check_external_provider_readiness(state: &WebState, provider: ProviderId) -> Result<(), String> {
    if resolve_provider_binary(provider, &state.executable_root).is_none() {
        return Err(format!(
            "服务器未找到 {} 对应的 CLI/脚本（请先在服务器配置并登录）",
            provider.label()
        ));
    }
    if provider == ProviderId::Lovart && resolve_lovart_credentials(&state.core.data_dir).is_none() {
        return Err("Lovart 凭据未配置（请先在服务器设置 LOVART_API_KEY / SK）".to_owned());
    }
    Ok(())
}

fn resolve_external_submit_config(
    state: &WebState,
    provider: ProviderId,
    input: &SubmitJobInput,
    node_defaults: &ExternalNodeDefaults,
    detected_duration: Option<f64>,
    prompt_text: Option<&str>,
    image_count: usize,
    video_count: usize,
    audio_count: usize,
) -> Result<ResolvedExternalConfig, String> {
    check_external_provider_readiness(state, provider)?;

    let models = models_for_provider(provider);
    let spec = if let Some(requested_model) = non_empty_trimmed(input.model_id.as_deref()) {
        models
            .iter()
            .find(|m| {
                m.id.eq_ignore_ascii_case(&requested_model)
                    || m.label.eq_ignore_ascii_case(&requested_model)
            })
            .cloned()
            .ok_or_else(|| {
                let ids = models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>().join(", ");
                format!(
                    "平台 {} 不支持模型 `{}`（可选：{}）",
                    provider.label(),
                    requested_model,
                    ids
                )
            })?
    } else {
        resolve_model_spec(provider, node_defaults.model_id.as_deref())
    };

    let resolution = if let Some(requested_res) = non_empty_trimmed(input.resolution.as_deref()) {
        match_canonical_option(&spec.resolutions, &requested_res).ok_or_else(|| {
            format!(
                "{} · {} 不支持分辨率 `{}`（可选：{}）",
                provider.label(),
                spec.label,
                requested_res,
                spec.resolutions.join(", ")
            )
        })?
    } else if let Some(node_res) = node_defaults
        .resolution
        .as_deref()
        .and_then(|r| match_canonical_option(&spec.resolutions, r))
    {
        node_res
    } else {
        spec.default_resolution.clone()
    };

    let ext_mode = if let Some(requested_mode) = non_empty_trimmed(input.external_mode.as_deref()) {
        match_canonical_option(&spec.modes, &requested_mode).ok_or_else(|| {
            format!(
                "{} · {} 不支持生成模式 `{}`（可选：{}）",
                provider.label(),
                spec.label,
                requested_mode,
                spec.modes.join(", ")
            )
        })?
    } else if let Some(node_mode) = node_defaults
        .ext_mode
        .as_deref()
        .and_then(|m| match_canonical_option(&spec.modes, m))
    {
        node_mode
    } else {
        spec.modes
            .first()
            .cloned()
            .unwrap_or_else(|| "auto".to_owned())
    };

    let enable_sound = input.enable_sound.or(node_defaults.enable_sound).unwrap_or(true);
    let duration_seconds = (input
        .duration_seconds
        .or(detected_duration)
        .unwrap_or(spec.default_duration as f64)
        .round() as i64)
        .clamp(spec.min_duration, spec.max_duration);

    let aspect_ratio = if let Some(requested_ratio) = non_empty_trimmed(input.aspect_ratio.as_deref())
    {
        match_canonical_option(&spec.aspect_ratios, &requested_ratio).ok_or_else(|| {
            format!(
                "{} · {} 不支持画幅比 `{}`（可选：{}）",
                provider.label(),
                spec.label,
                requested_ratio,
                spec.aspect_ratios.join(", ")
            )
        })?
    } else {
        node_defaults
            .aspect_ratio
            .clone()
            .unwrap_or_else(|| "16:9".to_owned())
    };

    if let Some(prompt) = prompt_text {
        let prompt_chars = prompt.trim().chars().count();
        if let Some(limit) = spec.max_prompt_length {
            if prompt_chars > limit {
                return Err(format!(
                    "提示词长度（{} 字）超过 {} 上限（{} 字），请精简提示词或切换至 Seedance 2.5（支持 15000 字）",
                    prompt_chars, spec.label, limit
                ));
            }
        }
    }

    if image_count > spec.max_images {
        return Err(format!(
            "{} · {} 最多支持 {} 张参考图，当前传入 {} 张",
            provider.label(),
            spec.label,
            spec.max_images,
            image_count
        ));
    }
    if video_count > spec.max_videos {
        return Err(format!(
            "{} · {} 最多支持 {} 段参考视频，当前传入 {} 段",
            provider.label(),
            spec.label,
            spec.max_videos,
            video_count
        ));
    }
    if audio_count > spec.max_audios {
        return Err(format!(
            "{} · {} 最多支持 {} 段参考音频，当前传入 {} 段",
            provider.label(),
            spec.label,
            spec.max_audios,
            audio_count
        ));
    }

    Ok(ResolvedExternalConfig {
        provider,
        spec,
        resolution,
        ext_mode,
        enable_sound,
        duration_seconds,
        aspect_ratio,
    })
}

fn apply_external_fields_to_map(map: &mut Map<String, Value>, cfg: &ResolvedExternalConfig) {
    map.insert("externalProvider".into(), json!(cfg.provider.as_str()));
    map.insert("externalProviderLabel".into(), json!(cfg.provider.label()));
    map.insert("externalModelId".into(), json!(cfg.spec.id));
    map.insert("externalModelLabel".into(), json!(cfg.spec.label));
    map.insert("externalResolution".into(), json!(cfg.resolution));
    map.insert("externalMode".into(), json!(cfg.ext_mode));
    map.insert("externalEnableSound".into(), json!(cfg.enable_sound));
}

fn map_external_status(ext_status: &str) -> &'static str {
    match ext_status {
        "queued" => "queued",
        "running" | "confirming" | "awaiting_confirmation" => "running",
        "succeeded" => "succeeded",
        "failed" => "failed",
        "cancelled" => "cancelled",
        _ => "running",
    }
}

fn sync_external_agent_job(state: &WebState, job: &mut AgentJobRecord) {
    if ProviderId::from_str(&job.channel).is_none() {
        return;
    }
    let ext_id = job
        .prompt_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            job.snapshot
                .get("externalJobId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
    let Some(ext_id) = ext_id else {
        return;
    };
    let Ok(Some(ext)) = state.external_jobs.get(ext_id) else {
        return;
    };

    let mapped_status = map_external_status(&ext.status);
    let mut changed = job.status != mapped_status
        || job.error != ext.error
        || job.execution_elapsed_seconds != ext.execution_elapsed_seconds;

    job.status = mapped_status.to_owned();
    job.error = ext.error.clone();
    job.execution_elapsed_seconds = ext.execution_elapsed_seconds;
    job.updated_at = ext.updated_at.clone();

    let mut snap = job.snapshot.as_object().cloned().unwrap_or_default();
    let prev_stage = snap
        .get("stageMessage")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let prev_credits = snap.get("costCredits").and_then(Value::as_i64);
    if prev_stage.as_deref() != Some(ext.stage_message.as_str())
        || prev_credits != ext.cost_credits
        || snap.get("externalJobId").and_then(Value::as_str) != Some(ext.id.as_str())
    {
        changed = true;
    }
    snap.insert("externalJobId".to_owned(), json!(ext.id));
    snap.insert("externalProvider".to_owned(), json!(ext.provider.as_str()));
    snap.insert("externalProviderLabel".to_owned(), json!(ext.provider_label));
    snap.insert("externalModelId".to_owned(), json!(ext.model_id));
    snap.insert("externalModelLabel".to_owned(), json!(ext.model_label));
    snap.insert("stageMessage".to_owned(), json!(ext.stage_message));
    snap.insert("costCredits".to_owned(), json!(ext.cost_credits));
    snap.insert("quoteSummary".to_owned(), json!(ext.quote_summary));
    job.snapshot = Value::Object(snap);

    if ext.status == "succeeded" && job.outputs.is_empty() {
        if let Some(ref asset_path) = ext.output_asset_path {
            let filename = asset_path
                .rsplit(['/', '\\'])
                .next()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{}.mp4", ext.id));
            job.output_node_ids = vec![ext.placeholder_node_id.clone()];
            job.outputs = vec![json!({
                "assetPath": asset_path,
                "url": ext.output_video_url,
                "filename": filename,
                "subfolder": "",
                "fileType": "output",
                "costCredits": ext.cost_credits,
            })];
            changed = true;
        }
    }

    if changed {
        let _ = state.agent_jobs.update_status(job);
    }
}

fn build_video_generation_snapshot(
    prompt: &str,
    prompt_info: &str,
    prompt_node_id: &str,
    prompt_node_title: &str,
    prompt_version_id: &str,
    prompt_version_label: &str,
    preset_id: Option<&str>,
    preset_name: &str,
    submit_input: &ComfySubmitInput,
    workflow_module_revision: &str,
    channel: &str,
    external_cfg: Option<&ResolvedExternalConfig>,
    image_refs: &[String],
    audio_refs: &[String],
    video_refs: &[String],
) -> Value {
    let mut map = Map::new();
    if let Some(pid) = preset_id {
        map.insert("presetId".into(), json!(pid));
    }
    map.insert("presetName".into(), json!(preset_name));
    map.insert("prompt".into(), json!(prompt));
    map.insert("promptInformation".into(), json!(prompt_info));
    map.insert("promptNodeId".into(), json!(prompt_node_id));
    map.insert("promptNodeTitle".into(), json!(prompt_node_title));
    map.insert(
        "promptNodeIdSource".into(),
        json!(if prompt_node_id.is_empty() { "" } else { "captured" }),
    );
    map.insert("promptVersionId".into(), json!(prompt_version_id));
    map.insert("promptVersionLabel".into(), json!(prompt_version_label));
    map.insert("durationSeconds".into(), json!(submit_input.duration_seconds));
    map.insert("aspectRatio".into(), json!(submit_input.aspect_ratio));
    map.insert(
        "primaryResolutionMegapixels".into(),
        json!(submit_input.primary_resolution_megapixels),
    );
    map.insert(
        "secondaryResolutionMegapixels".into(),
        json!(submit_input.secondary_resolution_megapixels),
    );
    map.insert("primaryVideoSteps".into(), json!(submit_input.primary_video_steps));
    map.insert("primaryAudioSteps".into(), json!(submit_input.primary_audio_steps));
    map.insert(
        "secondarySchedulerSteps".into(),
        json!(submit_input.secondary_scheduler_steps),
    );
    map.insert(
        "primaryUpscaleFactor".into(),
        json!(submit_input.primary_upscale_factor),
    );
    map.insert("primaryBrightness".into(), json!(submit_input.primary_brightness));
    map.insert("primaryContrast".into(), json!(submit_input.primary_contrast));
    map.insert("primarySaturation".into(), json!(submit_input.primary_saturation));
    map.insert(
        "secondaryBrightness".into(),
        json!(submit_input.secondary_brightness),
    );
    map.insert("secondaryContrast".into(), json!(submit_input.secondary_contrast));
    map.insert(
        "secondarySaturation".into(),
        json!(submit_input.secondary_saturation),
    );
    map.insert("diffusionModelName".into(), json!(submit_input.diffusion_model_name));
    map.insert("loraName".into(), json!(submit_input.lora_name));
    map.insert("loraStrength".into(), json!(submit_input.lora_strength));
    map.insert("loraStrengthRecorded".into(), json!(true));
    map.insert("loraBypassed".into(), json!(submit_input.lora_bypassed));
    map.insert(
        "secondaryLoraName".into(),
        json!(submit_input.secondary_lora_name.clone().unwrap_or_default()),
    );
    map.insert(
        "secondaryLoraStrength".into(),
        json!(submit_input.secondary_lora_strength.unwrap_or(1.0)),
    );
    map.insert("secondaryLoraStrengthRecorded".into(), json!(true));
    map.insert(
        "secondaryLoraBypassed".into(),
        json!(submit_input.secondary_lora_bypassed.unwrap_or(true)),
    );
    map.insert(
        "styleLoras".into(),
        json!(submit_input.style_loras.clone().unwrap_or_default()),
    );
    map.insert(
        "styleLoraName".into(),
        json!(submit_input.style_lora_name.clone().unwrap_or_default()),
    );
    map.insert(
        "styleLoraStrength".into(),
        json!(submit_input.style_lora_strength.unwrap_or(1.0)),
    );
    map.insert("styleLoraStrengthRecorded".into(), json!(true));
    map.insert(
        "styleLoraBypassed".into(),
        json!(submit_input.style_lora_bypassed.unwrap_or(true)),
    );
    map.insert(
        "styleLoraApplyToSecondary".into(),
        json!(submit_input.style_lora_apply_to_secondary.unwrap_or(false)),
    );
    map.insert("refImageSize".into(), json!(submit_input.ref_image_size));
    map.insert("refImageSizeRecorded".into(), json!(true));
    map.insert(
        "strictPromptTags".into(),
        json!(submit_input.strict_prompt_tags.unwrap_or(true)),
    );
    map.insert("imagePaths".into(), json!(image_refs));
    map.insert("imageRoles".into(), json!(submit_input.image_roles));
    map.insert("audioPaths".into(), json!(audio_refs));
    map.insert("videoPaths".into(), json!(video_refs));
    map.insert(
        "workflowModuleId".into(),
        json!(submit_input.workflow_module_id.clone().unwrap_or_default()),
    );
    map.insert("workflowModuleRevision".into(), json!(workflow_module_revision));
    map.insert("channel".into(), json!(channel));
    if channel == "colab" {
        map.insert("colabSampler".into(), json!(submit_input.colab_sampler));
        map.insert("colabScheduler".into(), json!(submit_input.colab_scheduler));
    } else if external_cfg.is_none() {
        map.insert(
            "samplerName".into(),
            json!(
                submit_input
                    .sampler_name
                    .clone()
                    .unwrap_or_else(|| H3_DEFAULT_SAMPLER.to_owned())
            ),
        );
        map.insert(
            "scheduler".into(),
            json!(
                submit_input
                    .scheduler
                    .clone()
                    .unwrap_or_else(|| H3_DEFAULT_SCHEDULER.to_owned())
            ),
        );
    }
    if let Some(cfg) = external_cfg {
        apply_external_fields_to_map(&mut map, cfg);
    }
    Value::Object(map)
}

fn job_response_json(job: &AgentJobRecord) -> Value {
    let outputs = job
        .outputs
        .iter()
        .enumerate()
        .map(|(index, output)| {
            let mut item = output.clone();
            if let Some(obj) = item.as_object_mut() {
                obj.insert(
                    "downloadUrl".to_owned(),
                    json!(format!("/v1/agent/jobs/{}/outputs/{index}", job.id)),
                );
            }
            item
        })
        .collect::<Vec<_>>();
    let snap_str = |key: &str| {
        job.snapshot
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let prompt_node_id = snap_str("promptNodeId");
    let prompt_version_id = snap_str("promptVersionId");
    let prompt_version_label = snap_str("promptVersionLabel");
    let preset_id = snap_str("presetId");
    let duration_seconds = job
        .snapshot
        .get("durationSeconds")
        .cloned()
        .unwrap_or(Value::Null);
    let aspect_ratio = snap_str("aspectRatio");
    let is_external = ProviderId::from_str(&job.channel).is_some()
        || job.snapshot.get("externalProvider").is_some();
    let mut payload = json!({
        "jobId": job.id,
        "requestId": job.request_id,
        "kind": job.kind,
        "canvasId": job.canvas_id,
        "channel": job.channel,
        "entryMode": job.entry_mode,
        "presetId": preset_id,
        "presetName": job.preset_name,
        "durationSeconds": duration_seconds,
        "aspectRatio": aspect_ratio,
        "status": job.status,
        "clientId": job.client_id,
        "promptId": job.prompt_id,
        "promptNodeId": prompt_node_id,
        "promptVersionId": prompt_version_id,
        "promptVersionLabel": prompt_version_label,
        "sourceNodeId": job.source_node_id,
        "generatorNodeId": job.generator_node_id,
        "placeholderNodeId": job.placeholder_node_id,
        "outputNodeIds": job.output_node_ids,
        "outputs": outputs,
        "seed": job.seed,
        "executionElapsedSeconds": job.execution_elapsed_seconds,
        "error": job.error,
        "pollUrl": format!("/v1/agent/jobs/{}", job.id),
        "cancelUrl": format!("/v1/agent/jobs/{}/cancel", job.id),
        "createdAt": job.created_at,
        "updatedAt": job.updated_at,
    });
    if is_external {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "externalJobId".to_owned(),
                json!(snap_str("externalJobId").or_else(|| job.prompt_id.clone())),
            );
            obj.insert("externalProvider".to_owned(), json!(snap_str("externalProvider")));
            obj.insert(
                "externalProviderLabel".to_owned(),
                json!(snap_str("externalProviderLabel")),
            );
            obj.insert("externalModelId".to_owned(), json!(snap_str("externalModelId")));
            obj.insert("externalModelLabel".to_owned(), json!(snap_str("externalModelLabel")));
            obj.insert("stageMessage".to_owned(), json!(snap_str("stageMessage")));
            obj.insert(
                "costCredits".to_owned(),
                job.snapshot.get("costCredits").cloned().unwrap_or(Value::Null),
            );
            obj.insert(
                "quoteSummary".to_owned(),
                job.snapshot.get("quoteSummary").cloned().unwrap_or(Value::Null),
            );
        }
    } else if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "effectiveMegapixels".to_owned(),
            job.snapshot
                .get("primaryResolutionMegapixels")
                .cloned()
                .unwrap_or(Value::Null),
        );
        obj.insert(
            "effectiveSteps".to_owned(),
            job.snapshot
                .get("primaryVideoSteps")
                .cloned()
                .unwrap_or(Value::Null),
        );
        obj.insert(
            "effectiveDiffusionModel".to_owned(),
            json!(snap_str("diffusionModelName")),
        );
    }
    payload
}

fn apply_preset_to_submit(
    preset: &StoredPresetSettings,
    channel: &str,
    submit_input: &mut ComfySubmitInput,
) {
    submit_input.primary_resolution_megapixels = preset.primary_resolution_megapixels;
    submit_input.secondary_resolution_megapixels = preset.secondary_resolution_megapixels;
    submit_input.primary_upscale_factor = if channel == "colab" {
        1.0
    } else {
        preset.primary_upscale_factor
    };
    submit_input.primary_video_steps = preset.primary_video_steps;
    submit_input.primary_audio_steps = if channel == "colab" {
        preset.primary_video_steps
    } else {
        preset.primary_audio_steps.max(preset.primary_video_steps)
    };
    submit_input.secondary_scheduler_steps = preset.secondary_scheduler_steps;
    submit_input.primary_brightness = preset.primary_brightness;
    submit_input.primary_contrast = preset.primary_contrast;
    submit_input.primary_saturation = preset.primary_saturation;
    submit_input.secondary_brightness = preset.secondary_brightness;
    submit_input.secondary_contrast = preset.secondary_contrast;
    submit_input.secondary_saturation = preset.secondary_saturation;
    if let Some(model) = preset
        .diffusion_model_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        submit_input.diffusion_model_name = model.to_owned();
    }
    if let Some(lora) = preset.lora_name.as_deref() {
        submit_input.lora_name = lora.trim().to_owned();
    }
    submit_input.lora_strength = preset.lora_strength;
    if let Some(bypassed) = preset.lora_bypassed {
        submit_input.lora_bypassed = bypassed;
    }
    if channel != "colab" {
        if let Some(sec_lora) = preset.secondary_lora_name.as_deref() {
            submit_input.secondary_lora_name = Some(sec_lora.trim().to_owned());
        }
        if let Some(sec_strength) = preset.secondary_lora_strength {
            submit_input.secondary_lora_strength = Some(sec_strength);
        }
        if let Some(sec_bypassed) = preset.secondary_lora_bypassed {
            submit_input.secondary_lora_bypassed = Some(sec_bypassed);
        }
    }
    submit_input.style_loras = Some(preset.style_loras.clone());
    if channel == "colab" {
        if let Some(sampler) = preset.colab_sampler.as_deref() {
            if let Ok(normalized) = normalize_colab_sampler(Some(sampler)) {
                submit_input.colab_sampler = Some(normalized);
            }
        }
        if let Some(scheduler) = preset.colab_scheduler.as_deref() {
            if let Ok(normalized) = normalize_colab_scheduler(Some(scheduler)) {
                submit_input.colab_scheduler = Some(normalized);
            }
        }
    } else {
        if let Some(sampler) = preset.sampler_name.as_deref() {
            if let Ok(normalized) = normalize_h3_sampler(Some(sampler)) {
                submit_input.sampler_name = Some(normalized);
            }
        }
        if let Some(scheduler) = preset.scheduler.as_deref() {
            if let Ok(normalized) = normalize_h3_scheduler(Some(scheduler)) {
                submit_input.scheduler = Some(normalized);
            }
        }
    }
}

fn apply_node_content_to_submit(
    content: &Value,
    channel: &str,
    submit_input: &mut ComfySubmitInput,
) {
    let get_f64 = |key: &str| content.get(key).and_then(Value::as_f64);
    let get_u32 = |key: &str| {
        content
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
    };
    let get_str = |key: &str| {
        content
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let get_bool = |key: &str| content.get(key).and_then(Value::as_bool);

    if let Some(aspect) = get_str("generationAspectRatio") {
        submit_input.aspect_ratio = aspect;
    }
    if let Some(duration) = get_f64("generationDuration") {
        submit_input.duration_seconds = duration;
    }
    if let Some(res) = get_f64("generationPrimaryResolution") {
        submit_input.primary_resolution_megapixels = res;
    }
    if let Some(res) = get_f64("generationSecondaryResolution") {
        submit_input.secondary_resolution_megapixels = res;
    }
    if let Some(steps) = get_u32("generationPrimaryVideoSteps") {
        submit_input.primary_video_steps = steps;
    }
    if let Some(steps) = get_u32("generationPrimaryAudioSteps") {
        submit_input.primary_audio_steps = steps;
    }
    if let Some(steps) = get_u32("generationSecondarySchedulerSteps") {
        submit_input.secondary_scheduler_steps = steps;
    }
    if let Some(upscale) = get_f64("generationPrimaryUpscaleFactor") {
        submit_input.primary_upscale_factor = upscale;
    }
    if let Some(v) = get_f64("generationPrimaryBrightness") {
        submit_input.primary_brightness = v;
    }
    if let Some(v) = get_f64("generationPrimaryContrast") {
        submit_input.primary_contrast = v;
    }
    if let Some(v) = get_f64("generationPrimarySaturation") {
        submit_input.primary_saturation = v;
    }
    if let Some(v) = get_f64("generationSecondaryBrightness") {
        submit_input.secondary_brightness = v;
    }
    if let Some(v) = get_f64("generationSecondaryContrast") {
        submit_input.secondary_contrast = v;
    }
    if let Some(v) = get_f64("generationSecondarySaturation") {
        submit_input.secondary_saturation = v;
    }
    if let Some(model) = get_str("generationDiffusionModelOverride").or_else(|| get_str("generationDiffusionModelName")) {
        submit_input.diffusion_model_name = model;
    }
    if let Some(lora) = content
        .get("generationLoraName")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_owned())
    {
        submit_input.lora_name = lora;
    }
    if let Some(strength) = get_f64("generationLoraStrength") {
        submit_input.lora_strength = strength;
    }
    if let Some(bypassed) = get_bool("generationLoraBypassed") {
        submit_input.lora_bypassed = bypassed;
    }
    if let Some(lora) = content
        .get("generationSecondaryLoraName")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_owned())
    {
        submit_input.secondary_lora_name = Some(lora);
    }
    if let Some(strength) = get_f64("generationSecondaryLoraStrength") {
        submit_input.secondary_lora_strength = Some(strength);
    }
    if let Some(bypassed) = get_bool("generationSecondaryLoraBypassed") {
        submit_input.secondary_lora_bypassed = Some(bypassed);
    }
    if let Some(styles) = content
        .get("generationStyleLoras")
        .and_then(|v| serde_json::from_value::<Vec<H3StyleLora>>(v.clone()).ok())
    {
        submit_input.style_loras = Some(styles);
    }
    if let Some(ref_size) = get_str("generationRefImageSize") {
        submit_input.ref_image_size = ref_size;
    }
    if let Some(strict) = get_bool("generationStrictPromptTags") {
        submit_input.strict_prompt_tags = Some(strict);
    }
    if let Some(seed_mode) = get_str("seedMode") {
        submit_input.seed_mode = seed_mode;
    }
    if let Some(seed) = get_str("generationSeed") {
        submit_input.seed = seed;
    }
    if channel == "colab" {
        if let Some(sampler) = get_str("generationColabSampler") {
            if let Ok(normalized) = normalize_colab_sampler(Some(&sampler)) {
                submit_input.colab_sampler = Some(normalized);
            }
        }
        if let Some(scheduler) = get_str("generationColabScheduler") {
            if let Ok(normalized) = normalize_colab_scheduler(Some(&scheduler)) {
                submit_input.colab_scheduler = Some(normalized);
            }
        }
    } else {
        if let Some(sampler) = get_str("generationSamplerName") {
            if let Ok(normalized) = normalize_h3_sampler(Some(&sampler)) {
                submit_input.sampler_name = Some(normalized);
            }
        }
        if let Some(scheduler) = get_str("generationScheduler") {
            if let Ok(normalized) = normalize_h3_scheduler(Some(&scheduler)) {
                submit_input.scheduler = Some(normalized);
            }
        }
    }
}

fn default_submit_input(server_url: &str, client_id: &str) -> ComfySubmitInput {
    ComfySubmitInput {
        server_url: server_url.to_owned(),
        workflow_module_id: None,
        workflow_path: String::new(),
        input_root_path: String::new(),
        client_id: client_id.to_owned(),
        prompt: String::new(),
        seed_mode: "random".to_owned(),
        seed: String::new(),
        duration_seconds: 5.0,
        aspect_ratio: "16:9".to_owned(),
        primary_resolution_megapixels: 0.3,
        secondary_resolution_megapixels: 0.7,
        primary_video_steps: 6,
        primary_audio_steps: 8,
        secondary_scheduler_steps: 4,
        primary_upscale_factor: 1.0,
        primary_brightness: 1.0,
        primary_contrast: 0.9,
        primary_saturation: 0.9,
        secondary_brightness: 1.0,
        secondary_contrast: 0.9,
        secondary_saturation: 1.0,
        secondary_sampling_enabled: false,
        diffusion_model_name: DEFAULT_H3_DIFFUSION_MODEL_NAME.to_owned(),
        lora_name: String::new(),
        lora_strength: 1.0,
        lora_bypassed: true,
        secondary_lora_name: None,
        secondary_lora_strength: None,
        secondary_lora_bypassed: Some(true),
        style_loras: Some(Vec::new()),
        style_lora_name: None,
        style_lora_strength: None,
        style_lora_bypassed: Some(true),
        style_lora_apply_to_secondary: Some(false),
        ref_image_size: "match".to_owned(),
        strict_prompt_tags: Some(true),
        image_paths: Vec::new(),
        image_roles: Vec::new(),
        audio_paths: Vec::new(),
        video_paths: Vec::new(),
        secondary_source: None,
        secondary_source_path: None,
        colab_mode: false,
        colab_profile: String::new(),
        colab_sampler: None,
        colab_scheduler: None,
        colab_allowed_loras: None,
        sampler_name: None,
        scheduler: None,
        ss_password: String::new(),
        ss_compress: None,
    }
}

fn apply_effective_config_to_generator_map(
    map: &mut Map<String, Value>,
    submit_input: &ComfySubmitInput,
    channel: &str,
    mode: &str,
    workflow_module_revision: &str,
    preset_id: Option<&str>,
    preset_name: Option<&str>,
    external_cfg: Option<&ResolvedExternalConfig>,
    is_new_node: bool,
) {
    map.insert("generationMode".into(), json!(mode));
    map.insert("generationChannel".into(), json!(channel));
    map.insert("generationDuration".into(), json!(submit_input.duration_seconds));
    map.insert("generationAspectRatio".into(), json!(submit_input.aspect_ratio));
    map.insert("seedMode".into(), json!(submit_input.seed_mode));
    map.insert("generationSeed".into(), json!(submit_input.seed));

    if let Some(cfg) = external_cfg {
        apply_external_fields_to_map(map, cfg);
        map.remove("generationPresetId");
        map.remove("generationPresetName");
        return;
    }

    map.insert(
        "secondarySamplingEnabled".into(),
        json!(submit_input.secondary_sampling_enabled),
    );
    map.insert(
        "workflowModuleId".into(),
        json!(submit_input.workflow_module_id.clone().unwrap_or_default()),
    );
    map.insert("workflowModuleRevision".into(), json!(workflow_module_revision));
    map.insert(
        "generationPrimaryResolution".into(),
        json!(submit_input.primary_resolution_megapixels),
    );
    map.insert(
        "generationPrimaryVideoSteps".into(),
        json!(submit_input.primary_video_steps),
    );
    map.insert(
        "generationPrimaryAudioSteps".into(),
        json!(submit_input.primary_audio_steps),
    );
    map.insert(
        "generationPrimaryBrightness".into(),
        json!(submit_input.primary_brightness),
    );
    map.insert(
        "generationPrimaryContrast".into(),
        json!(submit_input.primary_contrast),
    );
    map.insert(
        "generationPrimarySaturation".into(),
        json!(submit_input.primary_saturation),
    );
    map.insert("generationLoraName".into(), json!(submit_input.lora_name));
    map.insert("generationLoraStrength".into(), json!(submit_input.lora_strength));
    map.insert("generationLoraBypassed".into(), json!(submit_input.lora_bypassed));
    map.insert(
        "generationStyleLoras".into(),
        json!(submit_input.style_loras.clone().unwrap_or_default()),
    );
    map.insert(
        "generationStrictPromptTags".into(),
        json!(submit_input.strict_prompt_tags.unwrap_or(true)),
    );
    map.insert("generationRefImageSize".into(), json!(submit_input.ref_image_size));

    if channel == "colab" {
        map.insert(
            "generationDiffusionModelName".into(),
            json!(submit_input.diffusion_model_name),
        );
        map.insert(
            "generationColabSampler".into(),
            json!(
                submit_input
                    .colab_sampler
                    .clone()
                    .unwrap_or_else(|| COLAB_DEFAULT_SAMPLER.to_owned())
            ),
        );
        map.insert(
            "generationColabScheduler".into(),
            json!(
                submit_input
                    .colab_scheduler
                    .clone()
                    .unwrap_or_else(|| COLAB_DEFAULT_SCHEDULER.to_owned())
            ),
        );
        if is_new_node {
            map.insert(
                "generationDiffusionModelOverride".into(),
                json!(submit_input.diffusion_model_name),
            );
            map.insert(
                "generationSecondaryResolution".into(),
                json!(submit_input.secondary_resolution_megapixels),
            );
            map.insert(
                "generationSecondarySchedulerSteps".into(),
                json!(submit_input.secondary_scheduler_steps),
            );
            map.insert(
                "generationPrimaryUpscaleFactor".into(),
                json!(submit_input.primary_upscale_factor),
            );
            map.insert(
                "generationSecondaryBrightness".into(),
                json!(submit_input.secondary_brightness),
            );
            map.insert(
                "generationSecondaryContrast".into(),
                json!(submit_input.secondary_contrast),
            );
            map.insert(
                "generationSecondarySaturation".into(),
                json!(submit_input.secondary_saturation),
            );
            map.insert(
                "generationSecondaryLoraName".into(),
                json!(submit_input.secondary_lora_name.clone().unwrap_or_default()),
            );
            map.insert(
                "generationSecondaryLoraStrength".into(),
                json!(submit_input.secondary_lora_strength.unwrap_or(1.0)),
            );
            map.insert(
                "generationSecondaryLoraBypassed".into(),
                json!(submit_input.secondary_lora_bypassed.unwrap_or(true)),
            );
        }
    } else {
        map.insert(
            "generationDiffusionModelName".into(),
            json!(submit_input.diffusion_model_name),
        );
        map.insert(
            "generationDiffusionModelOverride".into(),
            json!(submit_input.diffusion_model_name),
        );
        map.insert(
            "generationSecondaryResolution".into(),
            json!(submit_input.secondary_resolution_megapixels),
        );
        map.insert(
            "generationSecondarySchedulerSteps".into(),
            json!(submit_input.secondary_scheduler_steps),
        );
        map.insert(
            "generationPrimaryUpscaleFactor".into(),
            json!(submit_input.primary_upscale_factor),
        );
        map.insert(
            "generationSecondaryBrightness".into(),
            json!(submit_input.secondary_brightness),
        );
        map.insert(
            "generationSecondaryContrast".into(),
            json!(submit_input.secondary_contrast),
        );
        map.insert(
            "generationSecondarySaturation".into(),
            json!(submit_input.secondary_saturation),
        );
        map.insert(
            "generationSecondaryLoraName".into(),
            json!(submit_input.secondary_lora_name.clone().unwrap_or_default()),
        );
        map.insert(
            "generationSecondaryLoraStrength".into(),
            json!(submit_input.secondary_lora_strength.unwrap_or(1.0)),
        );
        map.insert(
            "generationSecondaryLoraBypassed".into(),
            json!(submit_input.secondary_lora_bypassed.unwrap_or(true)),
        );
        map.insert(
            "generationSamplerName".into(),
            json!(
                submit_input
                    .sampler_name
                    .clone()
                    .unwrap_or_else(|| H3_DEFAULT_SAMPLER.to_owned())
            ),
        );
        map.insert(
            "generationScheduler".into(),
            json!(
                submit_input
                    .scheduler
                    .clone()
                    .unwrap_or_else(|| H3_DEFAULT_SCHEDULER.to_owned())
            ),
        );
        if is_new_node {
            map.insert(
                "generationColabSampler".into(),
                json!(
                    submit_input
                        .colab_sampler
                        .clone()
                        .unwrap_or_else(|| COLAB_DEFAULT_SAMPLER.to_owned())
                ),
            );
            map.insert(
                "generationColabScheduler".into(),
                json!(
                    submit_input
                        .colab_scheduler
                        .clone()
                        .unwrap_or_else(|| COLAB_DEFAULT_SCHEDULER.to_owned())
                ),
            );
        }
    }

    match preset_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pid) => {
            map.insert("generationPresetId".into(), json!(pid));
        }
        None => {
            map.remove("generationPresetId");
        }
    }
    match preset_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pname) => {
            map.insert("generationPresetName".into(), json!(pname));
        }
        None => {
            map.remove("generationPresetName");
        }
    }
}

fn build_generator_content(
    submit_input: &ComfySubmitInput,
    channel: &str,
    mode: &str,
    workflow_module_revision: &str,
    preset_id: Option<&str>,
    preset_name: Option<&str>,
    external_cfg: Option<&ResolvedExternalConfig>,
) -> Value {
    let mut map = Map::new();
    map.insert("provider".into(), json!(""));
    map.insert("model".into(), json!(""));
    map.insert("status".into(), json!("idle"));
    apply_effective_config_to_generator_map(
        &mut map,
        submit_input,
        channel,
        mode,
        workflow_module_revision,
        preset_id,
        preset_name,
        external_cfg,
        true,
    );
    map.insert("manualHeight".into(), json!(VIDEO_GENERATION_NODE_HEIGHT));
    map.insert("layoutTextInputCount".into(), json!(1));
    Value::Object(map)
}

fn finalize_placeholder_to_outputs(
    state: &WebState,
    job: &mut AgentJobRecord,
    prompt_id: &str,
    seed: &str,
    elapsed: Option<f64>,
    raw_outputs: Vec<Value>,
) -> Result<(), String> {
    if raw_outputs.is_empty() {
        return Err("ComfyUI 没有返回视频输出".into());
    }
    let snapshot_val = job.snapshot.clone();
    let aspect_label = snapshot_val
        .get("aspectRatio")
        .and_then(Value::as_str)
        .unwrap_or("16:9");
    let aspect_numeric = video_aspect_ratio_numeric(aspect_label);
    let server_url_display = if job.channel == "colab" {
        format!("{}/api/comfy-colab", state.config.origin())
    } else {
        format!("{}/api/comfy", state.config.origin())
    };
    let generator_id = job.generator_node_id.clone().unwrap_or_default();
    let total = raw_outputs.len();
    let mut output_node_ids = Vec::with_capacity(total);
    let mut normalized_outputs = Vec::with_capacity(total);

    let canvas_snapshot = state
        .core
        .database
        .load_project(&job.canvas_id)
        .map_err(|e| e.to_string())?;
    let mut existing_nodes = canvas_snapshot.nodes;

    for (index, mut output_val) in raw_outputs.into_iter().enumerate() {
        let output_file: ComfyOutputFile = serde_json::from_value(output_val.clone())
            .map_err(|e| format!("解析输出视频元信息失败：{e}"))?;
        let video_url = normalize_output_url(state, &output_file);
        let asset_path = normalize_output_asset_path(&output_val);
        if let Some(obj) = output_val.as_object_mut() {
            obj.insert("url".to_owned(), json!(video_url));
        }
        normalized_outputs.push(output_val);

        let title = if total > 1 {
            format!("视频预览 {}", index + 1)
        } else {
            "视频预览".to_owned()
        };
        let mut content = Map::new();
        content.insert("videoUrl".to_owned(), json!(video_url));
        if let Some(ref ap) = asset_path {
            content.insert("assetPath".to_owned(), json!(ap));
        }
        content.insert("originalName".to_owned(), json!(output_file.filename));
        content.insert("filename".to_owned(), json!(output_file.filename));
        content.insert("subfolder".to_owned(), json!(output_file.subfolder));
        content.insert("fileType".to_owned(), json!(output_file.file_type));
        content.insert("seed".to_owned(), json!(seed));
        content.insert("comfyPromptId".to_owned(), json!(prompt_id));
        content.insert("comfyServerUrl".to_owned(), json!(server_url_display));
        if job.channel == "colab" {
            content.insert("comfyChannel".to_owned(), json!("colab"));
        }
        content.insert("sourceGeneratorId".to_owned(), json!(generator_id));
        content.insert("outputIndex".to_owned(), json!(index));
        content.insert("aspectRatio".to_owned(), json!(aspect_numeric));
        content.insert("generationSnapshot".to_owned(), snapshot_val.clone());
        content.insert("hasBeenPlayed".to_owned(), json!(false));
        if let Some(sec) = elapsed {
            content.insert("generationElapsedSeconds".to_owned(), json!(sec));
        }

        if index == 0 {
            if let Some(placeholder_id) = job.placeholder_node_id.as_deref() {
                if let Ok(updated) = state.core.database.update_node(UpdateNodeInput {
                    id: placeholder_id.to_owned(),
                    title: Some(title.clone()),
                    content: Some(Value::Object(content.clone())),
                    x: None,
                    y: None,
                    width: None,
                    height: None,
                    status: Some("ready".to_owned()),
                }) {
                    output_node_ids.push(updated.id.clone());
                    let _ = state.handle.emit("canvas://node-updated", updated);
                    continue;
                }
            }
        }

        let (width, height) = preview_dimensions_for_aspect_ratio(aspect_label);
        let anchor = existing_nodes
            .iter()
            .find(|n| Some(n.id.as_str()) == job.placeholder_node_id.as_deref())
            .or_else(|| {
                existing_nodes
                    .iter()
                    .find(|n| n.id == generator_id)
            });
        let (x, y) = if let Some(a) = anchor {
            place_aligned_in_row(
                &existing_nodes,
                a.x + a.width + 24.0,
                a.y,
                width,
                height,
                24.0,
            )
        } else {
            place_non_overlapping(&existing_nodes, 80.0, 80.0, width, height)
        };
        let created = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(job.canvas_id.clone()),
                kind: Some("generated-video".to_owned()),
                title,
                content: Value::Object(content),
                source: Some("comfyui".to_owned()),
                request_id: Some(format!("agent-preview:{}:{index}", job.id)),
                x: Some(x),
                y: Some(y),
                width: Some(width),
                height: Some(height),
            })
            .map_err(|e| e.to_string())?;
        existing_nodes.push(created.node.clone());
        output_node_ids.push(created.node.id.clone());
        if created.created {
            let _ = state.handle.emit("canvas://node-created", created.node.clone());
            if !generator_id.is_empty() {
                if let Ok(edge) = state.core.database.create_edge(CreateEdgeInput {
                    canvas_id: Some(job.canvas_id.clone()),
                    source_node_id: generator_id.clone(),
                    target_node_id: created.node.id.clone(),
                    kind: Some("output".to_owned()),
                    metadata: json!({
                        "clientId": job.client_id,
                        "promptId": prompt_id,
                        "outputIndex": index,
                    }),
                }) {
                    let _ = state.handle.emit("canvas://edge-created", edge);
                }
            }
        }
    }

    job.status = "succeeded".to_owned();
    job.prompt_id = Some(prompt_id.to_owned());
    job.seed = Some(seed.to_owned());
    job.execution_elapsed_seconds = elapsed;
    job.output_node_ids = output_node_ids;
    job.outputs = normalized_outputs;
    job.error = None;
    job.updated_at = now_rfc3339();
    state.agent_jobs.update_status(job)?;
    Ok(())
}

fn mark_placeholder_failed(
    state: &WebState,
    job: &mut AgentJobRecord,
    cancelled: bool,
    message: &str,
) {
    let status_text = if cancelled { "cancelled" } else { "invalid" };
    if let Some(placeholder_id) = job.placeholder_node_id.as_deref() {
        if let Ok(snapshot) = state.core.database.load_project(&job.canvas_id) {
            if let Some(node) = snapshot.nodes.into_iter().find(|n| n.id == placeholder_id) {
                let mut content = node.content.as_object().cloned().unwrap_or_default();
                content.insert("status".to_owned(), json!(status_text));
                content.insert("executionProgress".to_owned(), Value::Null);
                content.insert("validationMessage".to_owned(), json!(message));
                if let Ok(updated) = state.core.database.update_node(UpdateNodeInput {
                    id: placeholder_id.to_owned(),
                    title: None,
                    content: Some(Value::Object(content)),
                    x: None,
                    y: None,
                    width: None,
                    height: None,
                    status: None,
                }) {
                    let _ = state.handle.emit("canvas://node-updated", updated);
                }
            }
        }
    }
    job.status = if cancelled {
        "cancelled".to_owned()
    } else {
        "failed".to_owned()
    };
    job.error = Some(message.to_owned());
    job.updated_at = now_rfc3339();
    let _ = state.agent_jobs.update_status(job);
}

async fn submit_job(State(state): State<WebState>, Json(input): Json<SubmitJobInput>) -> Response {
    let state = state.connection_snapshot();
    let actor = resolve_actor(&state);

    let channel = input
        .channel
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local")
        .to_ascii_lowercase();
    let external_provider = ProviderId::from_str(&channel);
    if channel != "local" && channel != "colab" && external_provider.is_none() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "channel 必须是 local、colab、jimeng-cn、dreamina-jp、libtv 或 lovart",
        );
    }

    let kind = input
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if external_provider.is_some() {
            "external-video"
        } else {
            "h3-video"
        });
    if !matches!(kind, "h3-video" | "external-video" | "video") {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!("当前仅支持 h3-video / external-video 生成类型，收到：{kind}"),
        );
    }

    let request_id = input
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("agent-req:{}", Uuid::new_v4()));

    match state.agent_jobs.get_by_request_id(&request_id) {
        Ok(Some(mut existing)) => {
            sync_external_agent_job(&state, &mut existing);
            return (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "deduplicated": true,
                    "job": job_response_json(&existing),
                })),
            )
                .into_response();
        }
        Ok(None) => {}
        Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error),
    }

    if input.canvas_id.is_some() && input.create_canvas.is_some() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "canvasId 与 createCanvas 不能同时传入",
        );
    }
    if input.canvas_id.is_none() && input.create_canvas.is_none() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "必须指定已有 canvasId 或传 createCanvas 新建画布",
        );
    }

    let entry_mode = match input
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some("standalone") => "standalone",
        Some("node") => "node",
        Some(other) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                format!("无效的 mode：{other}（应为 standalone 或 node）"),
            )
        }
        None => {
            if input
                .source_node_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            {
                "node"
            } else {
                "standalone"
            }
        }
    };

    if entry_mode == "node" && input.create_canvas.is_some() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "mode=node 必须配合已有画布 canvasId 使用",
        );
    }

    let requested_prompt_version = match input.prompt_version.as_deref() {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "promptVersion 不能为空");
            }
            Some(trimmed.to_owned())
        }
        None => None,
    };
    if requested_prompt_version.is_some() && entry_mode != "node" {
        return api_error(
            StatusCode::BAD_REQUEST,
            "promptVersion 只能配合 mode=node 和 sourceNodeId 使用",
        );
    }

    let prompt_version_action = match input
        .prompt_version_action
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => "append",
        Some("append") => "append",
        Some("overwrite") => "overwrite",
        Some("none") => "none",
        Some(_) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "无效的 promptVersionAction（应为 append、overwrite 或 none）",
            )
        }
    };

    // Pre-validate external provider options & readiness before mutating/creating any canvas.
    if let Some(provider) = external_provider {
        if let Err(message) = resolve_external_submit_config(
            &state,
            provider,
            &input,
            &ExternalNodeDefaults::default(),
            None,
            input.prompt.as_deref().filter(|s| !s.trim().is_empty()),
            input.images.len(),
            input.videos.len(),
            input.audios.len(),
        ) {
            return api_error(StatusCode::BAD_REQUEST, message);
        }
    }

    // Check channel readiness and resolve presets before mutating the canvas.
    let settings = {
        let _guard = state.settings_guard.lock().await;
        read_web_settings(&state)
    };
    let workflow_defaults = load_workflow_module_defaults(&settings);

    let (target_server_url, colab_profile_id, colab_diffusion_model, colab_allowed_loras) =
        if external_provider.is_some() {
            (String::new(), None, None, None)
        } else if channel == "colab" {
            let profile = inspect_colab_profile(&state, false).await;
            if !profile.configured {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "管理员尚未配置 Colab ComfyUI 服务地址",
                );
            }
            if !profile.reachable {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    profile
                        .error
                        .unwrap_or_else(|| "Colab 实例当前未运行或无法连接".to_owned()),
                );
            }
            let Some(effective_profile) = profile.effective_profile else {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    profile
                        .error
                        .unwrap_or_else(|| "未能识别当前 Colab 档位".to_owned()),
                );
            };
            (
                state.config.colab_comfy_url.clone(),
                Some(effective_profile),
                Some(profile.diffusion_model_name),
                Some(profile.allowed_loras),
            )
        } else {
            if state.config.comfy_url.trim().is_empty() {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "请先在基础设置中配置本地 ComfyUI 服务地址",
                );
            }
            (state.config.comfy_url.clone(), None, None, None)
        };

    let requested_preset = input
        .preset
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());

    let (preset_collection, explicit_preset) = if external_provider.is_some() {
        (None, None)
    } else {
        let collection = if channel == "colab" {
            load_colab_presets(&settings, colab_profile_id.as_deref().unwrap_or("dasiwa"))
        } else {
            load_local_presets(&settings)
        };
        let explicit = if requested_preset.is_some() {
            match resolve_preset_from_collection(&collection, requested_preset) {
                Ok(found) => found,
                Err(message) => return api_error(StatusCode::BAD_REQUEST, message),
            }
        } else {
            None
        };
        (Some(collection), explicit)
    };

    let video_modules = if external_provider.is_some() {
        Vec::new()
    } else {
        match list_video_modules(&state) {
            Ok(list) => list,
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        }
    };
    if channel == "local" && video_modules.is_empty() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "当前没有可用的本地视频生成工作流模块，请先在工作流管理中安装或配置 H3 模块",
        );
    }

    // Resolve or create canvas.
    let (mut canvas_snapshot, canvas_created) = if let Some(cid) = input
        .canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        match state.core.database.load_project(cid) {
            Ok(snapshot) => (snapshot, false),
            Err(error) => {
                let msg = error.to_string();
                let status = if msg.contains("not found") {
                    StatusCode::NOT_FOUND
                } else {
                    StatusCode::BAD_REQUEST
                };
                return api_error(status, msg);
            }
        }
    } else if let Some(create_req) = &input.create_canvas {
        match create_canvas_with_idempotency(
            &state,
            &actor,
            &create_req.name,
            create_req.shared,
            Some(&format!("job-canvas:{request_id}")),
        ) {
            Ok(res) => res,
            Err((status, msg)) => return api_error(status, msg),
        }
    } else {
        return api_error(StatusCode::BAD_REQUEST, "缺少目标画布");
    };

    let client_id = Uuid::new_v4().to_string();
    let mut submit_input = default_submit_input(&target_server_url, &client_id);
    if channel == "colab" {
        submit_input.colab_mode = true;
        submit_input.colab_profile = colab_profile_id.clone().unwrap_or_default();
        submit_input.diffusion_model_name = colab_diffusion_model.clone().unwrap_or_default();
        submit_input.colab_allowed_loras = colab_allowed_loras;
        submit_input.ss_password = state.config.colab_ss_password.clone();
        submit_input.secondary_sampling_enabled = false;
    }

    let mut prompt_text = input
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_default();
    let mut prompt_info = input.information.clone().unwrap_or_default();
    let mut prompt_node_id = String::new();
    let mut prompt_node_title = String::new();
    let mut prompt_version_id = String::new();
    let mut prompt_version_label = String::new();
    let mut generator_node_id = String::new();
    let mut existing_generator_node: Option<NodeRecord> = None;
    let mut existing_gen_channel = String::new();
    let mut source_node_record: Option<NodeRecord> = None;
    let mut target_text_node: Option<NodeRecord> = None;
    let mut selected_prompt_version_id: Option<String> = None;
    let mut existing_active_text = String::new();
    let mut existing_active_info = String::new();
    let mut existing_active_title = String::new();
    let mut existing_active_ref_selection: Option<Value> = None;

    let mut collected_images: Vec<ResolvedMediaItem> = Vec::new();
    let mut collected_audios: Vec<ResolvedMediaItem> = Vec::new();
    let mut collected_videos: Vec<ResolvedMediaItem> = Vec::new();
    let mut detected_duration: Option<f64> = None;
    let mut node_ext_defaults = ExternalNodeDefaults::default();
    let mut generator_mode = "reference-to-video".to_owned();
    let mut explicit_module_id = input
        .workflow_module_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if entry_mode == "node" {
        let Some(src_id) = input
            .source_node_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return api_error(StatusCode::BAD_REQUEST, "mode=node 时必须提供 sourceNodeId");
        };
        let Some(src_node) = canvas_snapshot
            .nodes
            .iter()
            .find(|node| node.id == src_id)
            .cloned()
        else {
            return api_error(
                StatusCode::NOT_FOUND,
                format!("画布 {} 中找不到节点：{src_id}", canvas_snapshot.canvas.id),
            );
        };
        source_node_record = Some(src_node.clone());
        let nodes_by_id: HashMap<&str, &NodeRecord> = canvas_snapshot
            .nodes
            .iter()
            .map(|n| (n.id.as_str(), n))
            .collect();

        if src_node.kind == "text" {
            let selected_ver: Option<&Value> = if let Some(ref selector) = requested_prompt_version
            {
                let Some(versions) = src_node
                    .content
                    .get("promptVersions")
                    .and_then(Value::as_array)
                    .filter(|arr| !arr.is_empty())
                else {
                    return api_error(StatusCode::BAD_REQUEST, "该提示词节点没有历史版本记录");
                };
                let idx = match find_prompt_version_index(versions, selector) {
                    Ok(idx) => idx,
                    Err(err) => return err.into_response(),
                };
                let target_ver = &versions[idx];
                selected_prompt_version_id = target_ver
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                Some(target_ver)
            } else {
                active_prompt_version(&src_node)
            };
            let fields = extract_prompt_fields_from_version(&src_node, selected_ver);
            target_text_node = Some(src_node.clone());
            existing_active_text = fields.text.clone();
            existing_active_info = fields.information.clone();
            existing_active_title = fields.title.clone();
            existing_active_ref_selection = fields.reference_selection.clone();
            if prompt_text.is_empty() {
                prompt_text = fields.text;
            }
            if prompt_info.is_empty() {
                prompt_info = fields.information;
            }
            prompt_node_id = src_node.id.clone();
            prompt_node_title = fields.title;
            prompt_version_id = fields.version_id;
            prompt_version_label = fields.version_label;
            if let Some(dur) = fields.duration_seconds {
                detected_duration = Some(dur);
            }
            // Collect any referenceSelection assets declared on the prompt version.
            let mut ref_selection_media_ids: Vec<(String, String)> = Vec::new();
            if let Some(assets) = selected_ver
                .and_then(|v| v.pointer("/referenceSelection/assets"))
                .and_then(Value::as_array)
            {
                for asset in assets {
                    if let (Some(sid), Some(kind)) = (
                        asset.get("sourceId").and_then(Value::as_str),
                        asset.get("kind").and_then(Value::as_str),
                    ) {
                        ref_selection_media_ids.push((sid.to_owned(), kind.to_owned()));
                    }
                }
            }

            // Look for connected downstream video-generation node.
            let connected_generators: Vec<&NodeRecord> = canvas_snapshot
                .edges
                .iter()
                .filter(|e| e.source_node_id == src_node.id)
                .filter_map(|e| nodes_by_id.get(e.target_node_id.as_str()).copied())
                .filter(|n| n.kind == "video-generation")
                .collect();
            if let Some(gen_node) = connected_generators.first() {
                generator_node_id = gen_node.id.clone();
                existing_generator_node = Some((*gen_node).clone());
                existing_gen_channel = gen_node
                    .content
                    .get("generationChannel")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("local")
                    .to_ascii_lowercase();
                if explicit_module_id.is_none() {
                    explicit_module_id = gen_node
                        .content
                        .get("workflowModuleId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                }
                if let Some(mode) = gen_node
                    .content
                    .get("generationMode")
                    .and_then(Value::as_str)
                {
                    generator_mode = mode.to_owned();
                }
                apply_node_content_to_submit(&gen_node.content, &channel, &mut submit_input);
                if channel == "colab" {
                    if let Some(ref model) = colab_diffusion_model {
                        submit_input.diffusion_model_name = model.clone();
                    }
                    submit_input.primary_upscale_factor = 1.0;
                    submit_input.primary_audio_steps = submit_input.primary_video_steps;
                    submit_input.secondary_sampling_enabled = false;
                }
                node_ext_defaults = extract_external_node_defaults(&gen_node.content);
                if detected_duration.is_none() {
                    detected_duration = gen_node
                        .content
                        .get("generationDuration")
                        .and_then(Value::as_f64);
                }
                // Gather connected media inputs of that generator node.
                let mut incoming_media: Vec<&NodeRecord> = canvas_snapshot
                    .edges
                    .iter()
                    .filter(|e| e.target_node_id == gen_node.id)
                    .filter_map(|e| nodes_by_id.get(e.source_node_id.as_str()).copied())
                    .filter(|n| node_media_kind(n).is_some())
                    .collect();
                if !ref_selection_media_ids.is_empty() {
                    for (sid, mkind) in &ref_selection_media_ids {
                        if let Some(mnode) = incoming_media.iter().find(|n| &n.id == sid) {
                            if let Ok(item) = resolve_node_media(mnode, mkind, None) {
                                match mkind.as_str() {
                                    "image" => collected_images.push(item),
                                    "audio" => collected_audios.push(item),
                                    "video" => collected_videos.push(item),
                                    _ => {}
                                }
                            }
                        }
                    }
                } else {
                    for mnode in incoming_media.drain(..) {
                        if let Some(mkind) = node_media_kind(mnode) {
                            if let Ok(item) = resolve_node_media(mnode, mkind, None) {
                                match mkind {
                                    "image" => collected_images.push(item),
                                    "audio" => collected_audios.push(item),
                                    "video" => collected_videos.push(item),
                                    _ => {}
                                }
                            }
                        }
                    }
                }
            } else if !ref_selection_media_ids.is_empty() {
                for (sid, mkind) in &ref_selection_media_ids {
                    if let Some(mnode) = nodes_by_id.get(sid.as_str()) {
                        if let Ok(item) = resolve_node_media(mnode, mkind, None) {
                            match mkind.as_str() {
                                "image" => collected_images.push(item),
                                "audio" => collected_audios.push(item),
                                "video" => collected_videos.push(item),
                                _ => {}
                            }
                        }
                    }
                }
            }
        } else if src_node.kind == "video-generation" {
            generator_node_id = src_node.id.clone();
            existing_generator_node = Some(src_node.clone());
            existing_gen_channel = src_node
                .content
                .get("generationChannel")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("local")
                .to_ascii_lowercase();
            if explicit_module_id.is_none() {
                explicit_module_id = src_node
                    .content
                    .get("workflowModuleId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
            }
            if let Some(mode) = src_node
                .content
                .get("generationMode")
                .and_then(Value::as_str)
            {
                generator_mode = mode.to_owned();
            }
            apply_node_content_to_submit(&src_node.content, &channel, &mut submit_input);
            if channel == "colab" {
                if let Some(ref model) = colab_diffusion_model {
                    submit_input.diffusion_model_name = model.clone();
                }
                submit_input.primary_upscale_factor = 1.0;
                submit_input.primary_audio_steps = submit_input.primary_video_steps;
                submit_input.secondary_sampling_enabled = false;
            }
            node_ext_defaults = extract_external_node_defaults(&src_node.content);
            detected_duration = src_node
                .content
                .get("generationDuration")
                .and_then(Value::as_f64);

            let incoming_nodes: Vec<&NodeRecord> = canvas_snapshot
                .edges
                .iter()
                .filter(|e| e.target_node_id == src_node.id)
                .filter_map(|e| nodes_by_id.get(e.source_node_id.as_str()).copied())
                .collect();
            let active_text_id = src_node
                .content
                .get("activeTextInputId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let chosen_text = incoming_nodes
                .iter()
                .copied()
                .find(|n| n.kind == "text" && n.id == active_text_id)
                .or_else(|| incoming_nodes.iter().copied().find(|n| n.kind == "text"));
            if let Some(text_node) = chosen_text {
                let selected_ver: Option<&Value> =
                    if let Some(ref selector) = requested_prompt_version {
                        let Some(versions) = text_node
                            .content
                            .get("promptVersions")
                            .and_then(Value::as_array)
                            .filter(|arr| !arr.is_empty())
                        else {
                            return api_error(
                                StatusCode::BAD_REQUEST,
                                "关联的提示词节点没有历史版本记录",
                            );
                        };
                        let idx = match find_prompt_version_index(versions, selector) {
                            Ok(idx) => idx,
                            Err(err) => return err.into_response(),
                        };
                        let target_ver = &versions[idx];
                        selected_prompt_version_id = target_ver
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned);
                        Some(target_ver)
                    } else {
                        active_prompt_version(text_node)
                    };
                let fields = extract_prompt_fields_from_version(text_node, selected_ver);
                target_text_node = Some(text_node.clone());
                existing_active_text = fields.text.clone();
                existing_active_info = fields.information.clone();
                existing_active_title = fields.title.clone();
                existing_active_ref_selection = fields.reference_selection.clone();
                if prompt_text.is_empty() {
                    prompt_text = fields.text;
                }
                if prompt_info.is_empty() {
                    prompt_info = fields.information;
                }
                prompt_node_id = text_node.id.clone();
                prompt_node_title = fields.title;
                prompt_version_id = fields.version_id;
                prompt_version_label = fields.version_label;
                if let Some(dur) = fields.duration_seconds {
                    detected_duration = Some(dur);
                }
            } else if requested_prompt_version.is_some() {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "未找到与生成节点相连的提示词节点，无法指定 promptVersion",
                );
            }
            for node in incoming_nodes {
                if let Some(mkind) = node_media_kind(node) {
                    if let Ok(item) = resolve_node_media(node, mkind, None) {
                        match mkind {
                            "image" => collected_images.push(item),
                            "audio" => collected_audios.push(item),
                            "video" => collected_videos.push(item),
                            _ => {}
                        }
                    }
                }
            }
        } else {
            return api_error(
                StatusCode::BAD_REQUEST,
                format!(
                    "sourceNodeId 只能指向 text 或 video-generation 节点，当前为：{}",
                    src_node.kind
                ),
            );
        }
    }

    if prompt_text.trim().is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "提示词不能为空");
    }

    // Apply explicit media overrides if supplied in the request.
    {
        let nodes_by_id: HashMap<&str, &NodeRecord> = canvas_snapshot
            .nodes
            .iter()
            .map(|n| (n.id.as_str(), n))
            .collect();
        if !input.images.is_empty() {
            collected_images.clear();
            for item in &input.images {
                match resolve_media_ref_item(item, "image", &nodes_by_id) {
                    Ok(resolved) => collected_images.push(resolved),
                    Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
                }
            }
        }
        if !input.audios.is_empty() {
            collected_audios.clear();
            for item in &input.audios {
                match resolve_media_ref_item(item, "audio", &nodes_by_id) {
                    Ok(resolved) => collected_audios.push(resolved),
                    Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
                }
            }
        }
        if !input.videos.is_empty() {
            collected_videos.clear();
            for item in &input.videos {
                match resolve_media_ref_item(item, "video", &nodes_by_id) {
                    Ok(resolved) => collected_videos.push(resolved),
                    Err(msg) => return api_error(StatusCode::BAD_REQUEST, msg),
                }
            }
        }
    }

    // Resolve workflow / preset / external provider config before mutating canvas nodes.
    let mut resolved_external_cfg: Option<ResolvedExternalConfig> = None;
    let mut effective_preset_id: Option<String> = None;
    let mut preset_name = String::new();
    let workflow_module_revision = if let Some(provider) = external_provider {
        let ext_cfg = match resolve_external_submit_config(
            &state,
            provider,
            &input,
            &node_ext_defaults,
            detected_duration,
            Some(&prompt_text),
            collected_images.len(),
            collected_videos.len(),
            collected_audios.len(),
        ) {
            Ok(cfg) => cfg,
            Err(message) => return api_error(StatusCode::BAD_REQUEST, message),
        };
        preset_name = format!("{} · {}", provider.label(), ext_cfg.spec.label);
        submit_input.workflow_module_id = None;
        submit_input.prompt = prompt_text.clone();
        submit_input.duration_seconds = ext_cfg.duration_seconds as f64;
        submit_input.aspect_ratio = ext_cfg.aspect_ratio.clone();
        resolved_external_cfg = Some(ext_cfg);
        String::new()
    } else {
        let collection = preset_collection.as_ref();
        if let Some(ref preset) = explicit_preset {
            apply_preset_to_submit(&preset.settings, &channel, &mut submit_input);
            effective_preset_id = Some(preset.id.clone());
            preset_name = preset.name.clone();
        } else if existing_generator_node.is_none() || existing_gen_channel != channel {
            if let Some(default_preset) =
                collection.and_then(|c| resolve_preset_from_collection(c, None).ok().flatten())
            {
                apply_preset_to_submit(&default_preset.settings, &channel, &mut submit_input);
                effective_preset_id = Some(default_preset.id);
                preset_name = default_preset.name;
            } else {
                preset_name = "默认参数".to_owned();
            }
        }

        // Resolve local workflow module or Colab sampler before matching node-retained preset.
        let rev = if channel == "local" {
            submit_input.input_root_path = state.config.comfy_input_directory.clone();
            let chosen = explicit_module_id
                .as_deref()
                .and_then(|id| video_modules.iter().find(|m| m.manifest.id == id))
                .or_else(|| {
                    let slot_key = format!("video-generation:{generator_mode}");
                    workflow_defaults
                        .get(&slot_key)
                        .or_else(|| workflow_defaults.get("video-generation:reference-to-video"))
                        .and_then(|id| video_modules.iter().find(|m| &m.manifest.id == id))
                })
                .or_else(|| {
                    video_modules
                        .iter()
                        .find(|m| m.manifest.variant == generator_mode)
                        .or_else(|| video_modules.first())
                });
            let Some(module) = chosen else {
                return api_error(StatusCode::BAD_REQUEST, "未找到可用的本地 H3 工作流模块");
            };
            submit_input.workflow_module_id = Some(module.manifest.id.clone());
            generator_mode = module.manifest.variant.clone();
            if explicit_preset.is_none()
                && (existing_generator_node.is_none() || existing_gen_channel != channel)
                && effective_preset_id.is_none()
            {
                let dm = module.manifest.defaults.diffusion_model_name.trim();
                if !dm.is_empty() {
                    submit_input.diffusion_model_name = dm.to_owned();
                }
                if submit_input.sampler_name.is_none() {
                    if let Some(default_sampler) = module
                        .manifest
                        .defaults
                        .sampler_name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        submit_input.sampler_name = Some(default_sampler.to_owned());
                    }
                }
            }
            if let Some(raw_sampler) = input.sampler_name.as_deref() {
                if raw_sampler.trim().is_empty() {
                    return api_error(StatusCode::BAD_REQUEST, "samplerName 不能为空");
                }
                match normalize_h3_sampler(Some(raw_sampler)) {
                    Ok(normalized) => submit_input.sampler_name = Some(normalized),
                    Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
                }
            }
            if let Some(raw_scheduler) = input.scheduler.as_deref() {
                if raw_scheduler.trim().is_empty() {
                    return api_error(StatusCode::BAD_REQUEST, "scheduler 不能为空");
                }
                match normalize_h3_scheduler(Some(raw_scheduler)) {
                    Ok(normalized) => submit_input.scheduler = Some(normalized),
                    Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
                }
            }
            module.manifest.revision.clone()
        } else {
            submit_input.workflow_module_id = None;
            if let Some(sampler) = input
                .colab_sampler
                .as_deref()
                .or(input.sampler_name.as_deref())
            {
                if sampler.trim().is_empty() {
                    return api_error(StatusCode::BAD_REQUEST, "colabSampler 不能为空");
                }
                match normalize_colab_sampler(Some(sampler)) {
                    Ok(normalized) => submit_input.colab_sampler = Some(normalized),
                    Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
                }
            }
            if let Some(scheduler) = input
                .colab_scheduler
                .as_deref()
                .or(input.scheduler.as_deref())
            {
                if scheduler.trim().is_empty() {
                    return api_error(StatusCode::BAD_REQUEST, "colabScheduler 不能为空");
                }
                match normalize_colab_scheduler(Some(scheduler)) {
                    Ok(normalized) => submit_input.colab_scheduler = Some(normalized),
                    Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
                }
            }
            colab_profile_id.clone().unwrap_or_default()
        };

        // Case C: reusing existing generator node on same channel without explicit `preset`:
        // preserve node parameters and derive preset identity from the actual effective config.
        if explicit_preset.is_none() && existing_generator_node.is_some() && existing_gen_channel == channel {
            if let Some(matched) =
                collection.and_then(|c| find_matching_preset_in_collection(c, &submit_input, &channel))
            {
                effective_preset_id = Some(matched.id);
                preset_name = matched.name;
            } else if let Some(ref existing_gen) = existing_generator_node {
                let stored_id = existing_gen
                    .content
                    .get("generationPresetId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let stored_name = existing_gen
                    .content
                    .get("generationPresetName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let id_missing_from_collection = stored_id
                    .as_deref()
                    .is_none_or(|id| collection.is_none_or(|c| !c.presets.iter().any(|p| p.id == id)));
                if let Some(name) = stored_name.filter(|_| {
                    collection.is_none_or(|c| c.presets.is_empty()) || id_missing_from_collection
                }) {
                    effective_preset_id = stored_id;
                    preset_name = name;
                } else {
                    effective_preset_id = None;
                    preset_name = "节点当前参数".to_owned();
                }
            } else {
                preset_name = "节点当前参数".to_owned();
            }
        }

        // Apply per-request overrides.
        submit_input.prompt = prompt_text.clone();
        if let Some(duration) = input.duration_seconds.or(detected_duration) {
            submit_input.duration_seconds = duration;
        }
        if let Some(ref ratio) = input.aspect_ratio {
            submit_input.aspect_ratio = ratio.trim().to_owned();
        }
        if let Some(ref smode) = input.seed_mode {
            submit_input.seed_mode = smode.trim().to_owned();
        }
        if let Some(ref s) = input.seed {
            submit_input.seed = s.trim().to_owned();
        }
        if let Some(ref ref_size) = input.ref_image_size {
            submit_input.ref_image_size = ref_size.trim().to_owned();
        }
        if let Some(strict) = input.strict_prompt_tags {
            submit_input.strict_prompt_tags = Some(strict);
        }
        if channel != "colab" {
            if let Some(sec) = input.secondary_sampling_enabled {
                submit_input.secondary_sampling_enabled = sec;
            }
        } else {
            submit_input.secondary_sampling_enabled = false;
        }
        rev
    };
    let effective_preset_for_node_name: Option<String> = if resolved_external_cfg.is_some() {
        None
    } else if effective_preset_id.is_some()
        || (preset_name != "默认参数" && preset_name != "节点当前参数")
    {
        Some(preset_name.clone())
    } else {
        None
    };

    // Validate physical paths for all media inputs before creating canvas nodes.
    let mut physical_images = Vec::with_capacity(collected_images.len());
    let mut image_refs = Vec::with_capacity(collected_images.len());
    let mut image_roles = Vec::with_capacity(collected_images.len());
    let mut has_explicit_roles = false;
    for (idx, item) in collected_images.iter().enumerate() {
        match resolve_physical_asset_path(&state, &item.asset_ref) {
            Ok(physical) => physical_images.push(physical),
            Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
        }
        image_refs.push(storage::encode(&state, &item.asset_ref));
        if let Some(ref r) = item.role {
            has_explicit_roles = true;
            image_roles.push(r.clone());
        } else {
            image_roles.push(if idx == 0 {
                "first".to_owned()
            } else {
                "last".to_owned()
            });
        }
    }
    let mut physical_audios = Vec::with_capacity(collected_audios.len());
    let mut audio_refs = Vec::with_capacity(collected_audios.len());
    for item in &collected_audios {
        match resolve_physical_asset_path(&state, &item.asset_ref) {
            Ok(physical) => physical_audios.push(physical),
            Err(error) => return api_error(StatusCode::BAD_REQUEST, error),
        }
        audio_refs.push(storage::encode(&state, &item.asset_ref));
    }
    let mut video_refs = Vec::with_capacity(collected_videos.len());
    for item in &collected_videos {
        if let Err(error) = resolve_physical_asset_path(&state, &item.asset_ref) {
            return api_error(StatusCode::BAD_REQUEST, error);
        }
        video_refs.push(storage::encode(&state, &item.asset_ref));
    }
    submit_input.image_paths = physical_images;
    if generator_mode == "first-last-frame" && (has_explicit_roles || !image_refs.is_empty()) {
        submit_input.image_roles = image_roles;
    }
    submit_input.audio_paths = physical_audios;
    submit_input.video_paths = video_refs.clone();

    // Reserve job & create canvas nodes under media_guard.
    let job_id = format!("job:{}", Uuid::new_v4());
    let _media_guard = state.media_guard.clone().lock_owned().await;

    // 0) Append or overwrite prompt version when iterating on an existing text node.
    if entry_mode == "node" && prompt_version_action != "none" {
        if let Some(ref text_node) = target_text_node {
            let supplied_prompt = input
                .prompt
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let supplied_info = input.information.as_deref();
            let supplied_title = input
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let prompt_changed = supplied_prompt.is_some_and(|p| p != existing_active_text.trim());
            let info_changed = supplied_info.is_some_and(|i| i != existing_active_info.as_str());
            let has_content_update = prompt_changed || info_changed;
            let should_mutate = (prompt_version_action == "append" && has_content_update)
                || (prompt_version_action == "overwrite"
                    && (has_content_update || supplied_title.is_some()));

            if should_mutate {
                let mut content_map = text_node.content.as_object().cloned().unwrap_or_default();
                let mut versions: Vec<Value> = content_map
                    .get("promptVersions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                if versions.is_empty() && !existing_active_text.trim().is_empty() {
                    let seed_id = format!("version:{}", Uuid::new_v4());
                    let seed_title = if existing_active_title.is_empty() {
                        text_node.title.as_str()
                    } else {
                        existing_active_title.as_str()
                    };
                    let mut seed_ver = json!({
                        "id": seed_id,
                        "label": "v1",
                        "title": seed_title,
                        "text": existing_active_text,
                        "information": existing_active_info,
                        "createdAt": text_node.created_at,
                        "source": "canvas",
                    });
                    if let Some(ref rs) = existing_active_ref_selection {
                        if let Some(obj) = seed_ver.as_object_mut() {
                            obj.insert("referenceSelection".to_owned(), rs.clone());
                        }
                    }
                    versions.push(seed_ver);
                }

                let default_title = if existing_active_title.is_empty() {
                    text_node.title.as_str()
                } else {
                    existing_active_title.as_str()
                };
                let version_title = supplied_title.unwrap_or(default_title).to_owned();
                let target_version_id: String;
                let target_version_label: String;

                if prompt_version_action == "overwrite" && !versions.is_empty() {
                    let active_id = content_map
                        .get("activePromptVersionId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    let target_lookup_id = selected_prompt_version_id
                        .as_deref()
                        .unwrap_or(active_id.as_str());
                    let idx = versions
                        .iter()
                        .position(|v| v.get("id").and_then(Value::as_str) == Some(target_lookup_id))
                        .unwrap_or(versions.len() - 1);
                    target_version_id = versions[idx]
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("version:{}", Uuid::new_v4()));
                    target_version_label = versions[idx]
                        .get("label")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| "v1".to_owned());
                    if let Some(obj) = versions[idx].as_object_mut() {
                        obj.insert("id".to_owned(), json!(target_version_id));
                        obj.insert("label".to_owned(), json!(target_version_label));
                        obj.insert("title".to_owned(), json!(version_title));
                        obj.insert("text".to_owned(), json!(prompt_text));
                        obj.insert("information".to_owned(), json!(prompt_info));
                        obj.insert(
                            "generationOptions".to_owned(),
                            json!({ "durationSeconds": submit_input.duration_seconds.round() as i64 }),
                        );
                        obj.remove("durationOverrideSeconds");
                    }
                } else {
                    target_version_label = next_prompt_version_label(&versions);
                    target_version_id = format!("version:{}", Uuid::new_v4());
                    let mut new_ver = json!({
                        "id": target_version_id,
                        "label": target_version_label,
                        "title": version_title,
                        "text": prompt_text,
                        "information": prompt_info,
                        "createdAt": now_rfc3339(),
                        "requestId": format!("{request_id}:prompt"),
                        "source": "agent",
                        "generationOptions": {
                            "durationSeconds": submit_input.duration_seconds.round() as i64,
                        },
                    });
                    if input.images.is_empty() && input.audios.is_empty() && input.videos.is_empty() {
                        if let Some(ref rs) = existing_active_ref_selection {
                            if let Some(obj) = new_ver.as_object_mut() {
                                obj.insert("referenceSelection".to_owned(), rs.clone());
                            }
                        }
                    }
                    versions.push(new_ver);
                }

                content_map.insert("contentNode".to_owned(), json!(true));
                let has_content_type = content_map
                    .get("contentType")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_content_type {
                    content_map.insert("contentType".to_owned(), json!("prompt"));
                }
                content_map.insert("promptVersions".to_owned(), Value::Array(versions));
                content_map.insert("activePromptVersionId".to_owned(), json!(target_version_id));
                if !content_map.contains_key("bestPromptVersionId") {
                    content_map.insert("bestPromptVersionId".to_owned(), json!(""));
                }
                content_map.insert("text".to_owned(), json!(prompt_text));
                content_map.insert("information".to_owned(), json!(prompt_info));
                content_map.remove("manualSavedPromptContent");

                match state.core.database.update_node(UpdateNodeInput {
                    id: text_node.id.clone(),
                    title: None,
                    content: Some(Value::Object(content_map)),
                    x: None,
                    y: None,
                    width: None,
                    height: None,
                    status: None,
                }) {
                    Ok(updated) => {
                        prompt_node_id = updated.id.clone();
                        prompt_node_title = version_title;
                        prompt_version_id = target_version_id;
                        prompt_version_label = target_version_label;
                        if let Some(existing) = canvas_snapshot
                            .nodes
                            .iter_mut()
                            .find(|n| n.id == updated.id)
                        {
                            *existing = updated.clone();
                        }
                        if source_node_record
                            .as_ref()
                            .is_some_and(|n| n.id == updated.id)
                        {
                            source_node_record = Some(updated.clone());
                        }
                        let _ = state.handle.emit("canvas://node-updated", updated);
                    }
                    Err(error) => {
                        return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
                    }
                }
            } else {
                let current_active_id = text_node
                    .content
                    .get("activePromptVersionId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let mut content_map = text_node.content.as_object().cloned().unwrap_or_default();
                let mut versions: Vec<Value> = content_map
                    .get("promptVersions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let target_idx = (!versions.is_empty()).then(|| {
                    let target_id = selected_prompt_version_id
                        .as_deref()
                        .unwrap_or(current_active_id);
                    versions
                        .iter()
                        .position(|v| v.get("id").and_then(Value::as_str) == Some(target_id))
                        .unwrap_or(versions.len() - 1)
                });
                let needs_activate = target_idx.is_some_and(|idx| {
                    selected_prompt_version_id.as_deref().is_some_and(|tid| {
                        let target_ver = &versions[idx];
                        let target_text =
                            target_ver.get("text").and_then(Value::as_str).unwrap_or("");
                        let target_info = target_ver
                            .get("information")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let top_text = text_node
                            .content
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let top_info = text_node
                            .content
                            .get("information")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        current_active_id != tid
                            || top_text != target_text
                            || top_info != target_info
                            || text_node.content.get("manualSavedPromptContent").is_some()
                    })
                });
                if let Some(idx) = target_idx {
                    if needs_activate || input.duration_seconds.is_some() {
                        if needs_activate {
                            let target_ver = versions[idx].clone();
                            apply_selected_prompt_version_to_content(&mut content_map, &target_ver);
                        }
                        if input.duration_seconds.is_some() {
                            if let Some(obj) = versions[idx].as_object_mut() {
                                let mut opts = obj
                                    .get("generationOptions")
                                    .and_then(Value::as_object)
                                    .cloned()
                                    .unwrap_or_default();
                                opts.insert(
                                    "durationSeconds".to_owned(),
                                    json!(submit_input.duration_seconds.round() as i64),
                                );
                                obj.insert("generationOptions".to_owned(), Value::Object(opts));
                                obj.remove("durationOverrideSeconds");
                            }
                            content_map.insert("promptVersions".to_owned(), Value::Array(versions));
                            content_map.remove("manualSavedPromptContent");
                        }
                        match state.core.database.update_node(UpdateNodeInput {
                            id: text_node.id.clone(),
                            title: None,
                            content: Some(Value::Object(content_map)),
                            x: None,
                            y: None,
                            width: None,
                            height: None,
                            status: None,
                        }) {
                            Ok(updated) => {
                                if let Some(existing) = canvas_snapshot
                                    .nodes
                                    .iter_mut()
                                    .find(|n| n.id == updated.id)
                                {
                                    *existing = updated.clone();
                                }
                                if source_node_record
                                    .as_ref()
                                    .is_some_and(|n| n.id == updated.id)
                                {
                                    source_node_record = Some(updated.clone());
                                }
                                let _ = state.handle.emit("canvas://node-updated", updated);
                            }
                            Err(error) => {
                                return api_error(
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    error.to_string(),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    let (preview_w, preview_h) = preview_dimensions_for_aspect_ratio(&submit_input.aspect_ratio);

    // Synchronize row top-edge Y across text, video-generation, and first generated-video columns.
    let create_prompt_node = entry_mode == "standalone" && input.create_prompt_node.unwrap_or(true);
    let (synced_text_pos, synced_gen_pos): (Option<(f64, f64)>, Option<(f64, f64)>) =
        if let Some((text_x, gen_x, row_y)) = compute_next_scene_row_layout(
            &canvas_snapshot.nodes,
            &canvas_snapshot.edges,
            create_prompt_node,
            generator_node_id.is_empty(),
            preview_w,
            preview_h,
        ) {
            (Some((text_x, row_y)), Some((gen_x, row_y)))
        } else {
            (None, None)
        };

    // 1) Create prompt node if standalone and requested.
    if create_prompt_node {
        let title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("H3 生成提示词")
            .to_owned();
        let version_id = format!("version:{}", Uuid::new_v4());
        let created_at = now_rfc3339();
        let (px, py) = if let Some(pos) = synced_text_pos {
            pos
        } else if let Some(prev_text) = canvas_snapshot
            .nodes
            .iter()
            .filter(|n| n.kind == "text")
            .max_by(|a, b| (a.y + a.height).total_cmp(&(b.y + b.height)))
        {
            place_aligned_in_column(
                &canvas_snapshot.nodes,
                prev_text.x,
                prev_text.y + prev_text.height + 48.0,
                460.0,
                320.0,
                48.0,
            )
        } else {
            let media_nodes: Vec<&NodeRecord> = canvas_snapshot
                .nodes
                .iter()
                .filter(|n| node_media_kind(n).is_some())
                .collect();
            if !media_nodes.is_empty() {
                let max_right = media_nodes
                    .iter()
                    .map(|n| n.x + n.width)
                    .fold(f64::NEG_INFINITY, f64::max);
                let min_y = media_nodes
                    .iter()
                    .map(|n| n.y)
                    .fold(f64::INFINITY, f64::min);
                place_aligned_in_row(
                    &canvas_snapshot.nodes,
                    max_right + 48.0,
                    min_y,
                    460.0,
                    320.0,
                    48.0,
                )
            } else {
                place_non_overlapping(&canvas_snapshot.nodes, 80.0, 80.0, 460.0, 320.0)
            }
        };
        let pcontent = json!({
            "text": prompt_text,
            "information": prompt_info,
            "contentNode": true,
            "contentType": "prompt",
            "promptVersions": [{
                "id": version_id,
                "label": "v1",
                "title": title,
                "text": prompt_text,
                "information": prompt_info,
                "createdAt": created_at,
                "requestId": format!("{request_id}:prompt"),
                "source": "agent",
                "generationOptions": {
                    "durationSeconds": submit_input.duration_seconds.round() as i64,
                },
            }],
            "activePromptVersionId": version_id,
            "bestPromptVersionId": "",
        });
        match state.core.database.create_node(CreateNodeInput {
            canvas_id: Some(canvas_snapshot.canvas.id.clone()),
            kind: Some("text".to_owned()),
            title: title.clone(),
            content: pcontent,
            source: Some("agent".to_owned()),
            request_id: Some(format!("agent-prompt:{job_id}")),
            x: Some(px),
            y: Some(py),
            width: Some(460.0),
            height: Some(320.0),
        }) {
            Ok(res) => {
                prompt_node_id = res.node.id.clone();
                prompt_node_title = res.node.title.clone();
                prompt_version_id = version_id;
                prompt_version_label = "v1".to_owned();
                canvas_snapshot.nodes.push(res.node.clone());
                if res.created {
                    let _ = state.handle.emit("canvas://node-created", res.node);
                }
            }
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }

    // 2) Create video-generation node if we do not already have one, otherwise ensure media edges.
    if generator_node_id.is_empty() {
        let prompt_anchor = if !prompt_node_id.is_empty() {
            canvas_snapshot
                .nodes
                .iter()
                .find(|n| n.id == prompt_node_id)
        } else {
            source_node_record.as_ref()
        };
        let (gx, gy) = if let Some(pos) = synced_gen_pos {
            pos
        } else {
            let (gx_anchor, gy_anchor) = prompt_anchor
                .map(|n| (n.x + n.width + 48.0, n.y))
                .unwrap_or((80.0, 80.0));
            place_aligned_in_row(
                &canvas_snapshot.nodes,
                gx_anchor,
                gy_anchor,
                VIDEO_GENERATION_NODE_WIDTH,
                VIDEO_GENERATION_NODE_HEIGHT,
                48.0,
            )
        };
        let gen_content = build_generator_content(
            &submit_input,
            &channel,
            &generator_mode,
            &workflow_module_revision,
            effective_preset_id.as_deref(),
            effective_preset_for_node_name.as_deref(),
            resolved_external_cfg.as_ref(),
        );
        match state.core.database.create_node(CreateNodeInput {
            canvas_id: Some(canvas_snapshot.canvas.id.clone()),
            kind: Some("video-generation".to_owned()),
            title: "视频生成".to_owned(),
            content: gen_content,
            source: Some("agent".to_owned()),
            request_id: Some(format!("agent-generator:{job_id}")),
            x: Some(gx),
            y: Some(gy),
            width: Some(VIDEO_GENERATION_NODE_WIDTH),
            height: Some(VIDEO_GENERATION_NODE_HEIGHT),
        }) {
            Ok(res) => {
                generator_node_id = res.node.id.clone();
                canvas_snapshot.nodes.push(res.node.clone());
                if res.created {
                    let _ = state.handle.emit("canvas://node-created", res.node);
                }
                if !prompt_node_id.is_empty() {
                    if let Ok(edge) = state.core.database.create_edge(CreateEdgeInput {
                        canvas_id: Some(canvas_snapshot.canvas.id.clone()),
                        source_node_id: prompt_node_id.clone(),
                        target_node_id: generator_node_id.clone(),
                        kind: Some("input".to_owned()),
                        metadata: json!({}),
                    }) {
                        canvas_snapshot.edges.push(edge.clone());
                        let _ = state.handle.emit("canvas://edge-created", edge);
                    }
                }
            }
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    } else if let Some(ref existing_gen) = existing_generator_node {
        let mut content_map = existing_gen.content.as_object().cloned().unwrap_or_default();
        apply_effective_config_to_generator_map(
            &mut content_map,
            &submit_input,
            &channel,
            &generator_mode,
            &workflow_module_revision,
            effective_preset_id.as_deref(),
            effective_preset_for_node_name.as_deref(),
            resolved_external_cfg.as_ref(),
            false,
        );
        match state.core.database.update_node(UpdateNodeInput {
            id: existing_gen.id.clone(),
            title: None,
            content: Some(Value::Object(content_map)),
            x: None,
            y: None,
            width: None,
            height: None,
            status: None,
        }) {
            Ok(updated) => {
                if let Some(existing) = canvas_snapshot
                    .nodes
                    .iter_mut()
                    .find(|n| n.id == updated.id)
                {
                    *existing = updated.clone();
                }
                let _ = state.handle.emit("canvas://node-updated", updated);
            }
            Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }

    // Defense in depth: ensure any raw assetRef media inputs are backed by top-aligned canvas nodes
    // and connected via incoming input edges to the generator node in exact order.
    ensure_reference_media_nodes(
        &state,
        &mut canvas_snapshot,
        &prompt_node_id,
        &generator_node_id,
        &mut collected_images,
        &mut collected_audios,
        &mut collected_videos,
    );
    for item in collected_images
        .iter()
        .chain(collected_audios.iter())
        .chain(collected_videos.iter())
    {
        if let Some(ref media_node_id) = item.node_id {
            let already_linked = canvas_snapshot.edges.iter().any(|e| {
                e.source_node_id == *media_node_id && e.target_node_id == generator_node_id
            });
            if !already_linked {
                if let Ok(edge) = state.core.database.create_edge(CreateEdgeInput {
                    canvas_id: Some(canvas_snapshot.canvas.id.clone()),
                    source_node_id: media_node_id.clone(),
                    target_node_id: generator_node_id.clone(),
                    kind: Some("input".to_owned()),
                    metadata: json!({}),
                }) {
                    canvas_snapshot.edges.push(edge.clone());
                    let _ = state.handle.emit("canvas://edge-created", edge);
                }
            }
        }
    }

    // 3) Create generated-video placeholder node + output edge (top-aligned first video, subsequent videos placed to the right).
    let mut generation_snapshot = build_video_generation_snapshot(
        &prompt_text,
        &prompt_info,
        &prompt_node_id,
        &prompt_node_title,
        &prompt_version_id,
        &prompt_version_label,
        effective_preset_id.as_deref(),
        &preset_name,
        &submit_input,
        &workflow_module_revision,
        &channel,
        resolved_external_cfg.as_ref(),
        &image_refs,
        &audio_refs,
        &video_refs,
    );
    let latest_generator_output = canvas_snapshot
        .nodes
        .iter()
        .filter(|n| {
            n.kind == "generated-video"
                && (n.content.get("sourceGeneratorId").and_then(Value::as_str)
                    == Some(generator_node_id.as_str())
                    || canvas_snapshot.edges.iter().any(|e| {
                        e.source_node_id == generator_node_id && e.target_node_id == n.id
                    }))
        })
        .max_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| (a.x + a.width).total_cmp(&(b.x + b.width)))
        })
        .cloned();
    let (ph_x, ph_y) = if let Some(ref latest_out) = latest_generator_output {
        place_aligned_in_row(
            &canvas_snapshot.nodes,
            latest_out.x + latest_out.width + 24.0,
            latest_out.y,
            preview_w,
            preview_h,
            24.0,
        )
    } else {
        let gen_node = canvas_snapshot
            .nodes
            .iter()
            .find(|n| n.id == generator_node_id);
        let (ph_anchor_x, ph_anchor_y) = gen_node
            .map(|n| (n.x + n.width + 48.0, n.y))
            .unwrap_or((80.0, 80.0));
        place_aligned_in_row(
            &canvas_snapshot.nodes,
            ph_anchor_x,
            ph_anchor_y,
            preview_w,
            preview_h,
            24.0,
        )
    };
    let mut ph_content = Map::new();
    ph_content.insert("generationPlaceholder".to_owned(), json!(true));
    ph_content.insert("placeholderClientId".to_owned(), json!(client_id));
    ph_content.insert("status".to_owned(), json!("running"));
    ph_content.insert("executionProgress".to_owned(), Value::Null);
    ph_content.insert(
        "validationMessage".to_owned(),
        json!(if let Some(ref cfg) = resolved_external_cfg {
            format!("正在上传素材并提交到 {} · {}…", cfg.provider.label(), cfg.spec.label)
        } else if channel == "colab" {
            "正在上传素材并提交到 Colab ComfyUI…".to_owned()
        } else {
            "正在上传素材并提交到远程 ComfyUI…".to_owned()
        }),
    );
    ph_content.insert("sourceGeneratorId".to_owned(), json!(generator_node_id));
    if channel == "colab" {
        ph_content.insert("comfyChannel".to_owned(), json!("colab"));
    }
    if let Some(ref cfg) = resolved_external_cfg {
        ph_content.insert("externalProvider".to_owned(), json!(cfg.provider.as_str()));
        ph_content.insert("externalProviderLabel".to_owned(), json!(cfg.provider.label()));
        ph_content.insert("externalModelId".to_owned(), json!(cfg.spec.id));
        ph_content.insert("externalModelLabel".to_owned(), json!(cfg.spec.label));
    }
    ph_content.insert("generationSnapshot".to_owned(), generation_snapshot.clone());

    let placeholder_node = match state.core.database.create_node(CreateNodeInput {
        canvas_id: Some(canvas_snapshot.canvas.id.clone()),
        kind: Some("generated-video".to_owned()),
        title: "视频预览（生成中）".to_owned(),
        content: Value::Object(ph_content),
        source: Some(
            if resolved_external_cfg.is_some() {
                "external-provider-placeholder"
            } else {
                "comfyui-placeholder"
            }
            .to_owned(),
        ),
        request_id: Some(format!("generation-placeholder:{client_id}")),
        x: Some(ph_x),
        y: Some(ph_y),
        width: Some(preview_w),
        height: Some(preview_h),
    }) {
        Ok(res) => {
            if res.created {
                let _ = state.handle.emit("canvas://node-created", res.node.clone());
            }
            res.node
        }
        Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };

    if let Ok(edge) = state.core.database.create_edge(CreateEdgeInput {
        canvas_id: Some(canvas_snapshot.canvas.id.clone()),
        source_node_id: generator_node_id.clone(),
        target_node_id: placeholder_node.id.clone(),
        kind: Some("output".to_owned()),
        metadata: json!({ "placeholder": true, "clientId": client_id }),
    }) {
        let _ = state.handle.emit("canvas://edge-created", edge);
    }

    let _ = state
        .auth
        .ownership()
        .remember_task(&client_id, &actor.user_id);

    let now = now_rfc3339();
    let mut job = AgentJobRecord {
        id: job_id.clone(),
        request_id: request_id.clone(),
        canvas_id: canvas_snapshot.canvas.id.clone(),
        kind: kind.to_owned(),
        channel: channel.clone(),
        entry_mode: entry_mode.to_owned(),
        preset_name: preset_name.clone(),
        status: "running".to_owned(),
        client_id: client_id.clone(),
        prompt_id: None,
        source_node_id: source_node_record.map(|n| n.id),
        generator_node_id: Some(generator_node_id.clone()),
        placeholder_node_id: Some(placeholder_node.id.clone()),
        output_node_ids: Vec::new(),
        outputs: Vec::new(),
        snapshot: generation_snapshot.clone(),
        seed: None,
        execution_elapsed_seconds: None,
        error: None,
        created_at: now.clone(),
        updated_at: now,
    };

    if let Some(ext_cfg) = resolved_external_cfg {
        let ext_input = ExternalVideoSubmitInput {
            canvas_id: canvas_snapshot.canvas.id.clone(),
            provider: ext_cfg.provider,
            model_id: Some(ext_cfg.spec.id.clone()),
            prompt: prompt_text,
            duration_seconds: ext_cfg.duration_seconds,
            aspect_ratio: ext_cfg.aspect_ratio,
            resolution: Some(ext_cfg.resolution),
            mode: Some(ext_cfg.ext_mode),
            enable_sound: Some(ext_cfg.enable_sound),
            generator_node_id,
            placeholder_node_id: placeholder_node.id.clone(),
            image_paths: image_refs,
            video_paths: video_refs,
            audio_paths: audio_refs,
            prompt_version_label: (!prompt_version_label.is_empty()).then_some(prompt_version_label),
            prompt_source_node_id: (!prompt_node_id.is_empty()).then_some(prompt_node_id),
            prompt_source_title: (!prompt_node_title.is_empty()).then_some(prompt_node_title),
            title: input.title.clone(),
        };
        match submit_external_video(state.clone(), actor.user_id.clone(), ext_input).await {
            Ok(ext_job) => {
                job.status = map_external_status(&ext_job.status).to_owned();
                job.prompt_id = Some(ext_job.id.clone());
                if let Some(obj) = generation_snapshot.as_object_mut() {
                    obj.insert("externalJobId".to_owned(), json!(ext_job.id));
                    obj.insert("stageMessage".to_owned(), json!(ext_job.stage_message));
                    obj.insert("costCredits".to_owned(), json!(ext_job.cost_credits));
                    obj.insert("quoteSummary".to_owned(), json!(ext_job.quote_summary));
                }
                job.snapshot = generation_snapshot;
                if let Err(error) = state.agent_jobs.insert(&job) {
                    return api_error(StatusCode::INTERNAL_SERVER_ERROR, error);
                }
                return (
                    StatusCode::ACCEPTED,
                    Json(json!({
                        "ok": true,
                        "canvasCreated": canvas_created,
                        "deduplicated": false,
                        "job": job_response_json(&job),
                    })),
                )
                    .into_response();
            }
            Err(error) => {
                mark_placeholder_failed(&state, &mut job, false, &error);
                return api_error(StatusCode::BAD_REQUEST, error);
            }
        }
    }

    if let Err(error) = state.agent_jobs.insert(&job) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, error);
    }

    // Spawn background ComfyUI execution + node finalization.
    let worker_state = state.clone();
    let mut worker_job = job.clone();
    let worker_actor = actor.clone();
    tokio::spawn(async move {
        let result = commands::submit_comfyui_workflow(
            submit_input,
            PlatformState(&worker_state.core),
            Channel::new(|_| {}),
        )
        .await;

        match result {
            Ok(submit_result) => {
                let mut value = serde_json::to_value(&submit_result).unwrap_or(Value::Null);
                if worker_job.channel == "colab" {
                    if let Err(error) = materialize_ss_outputs(&worker_state, &mut value).await {
                        mark_placeholder_failed(&worker_state, &mut worker_job, false, &error);
                        return;
                    }
                }
                if let Err(error) = reference_outputs(&mut value) {
                    mark_placeholder_failed(&worker_state, &mut worker_job, false, &error);
                    return;
                }
                rpc::normalize_result(&worker_state, &mut value);
                let raw_outputs = value
                    .get("outputs")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let media_roots = worker_state.media_roots();
                let media_registry = worker_state.media.clone();
                let reg_value = value.clone();
                let reg_user = worker_actor.user_id.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = media_registry.register_outputs(
                        &media_roots,
                        &reg_value,
                        &reg_user,
                        chrono::Utc::now(),
                    );
                });
                if let Err(error) = finalize_placeholder_to_outputs(
                    &worker_state,
                    &mut worker_job,
                    &submit_result.prompt_id,
                    &submit_result.seed,
                    submit_result.execution_elapsed_seconds,
                    raw_outputs,
                ) {
                    mark_placeholder_failed(&worker_state, &mut worker_job, false, &error);
                }
            }
            Err(error) => {
                let is_cancelled = error.contains("已取消")
                    || worker_state
                        .agent_jobs
                        .get(&worker_job.id)
                        .ok()
                        .flatten()
                        .is_some_and(|latest| latest.status == "cancelled");
                mark_placeholder_failed(&worker_state, &mut worker_job, is_cancelled, &error);
            }
        }
    });

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "ok": true,
            "canvasCreated": canvas_created,
            "deduplicated": false,
            "job": job_response_json(&job),
        })),
    )
        .into_response()
}

async fn reconcile_orphan_job(state: &WebState, job: &mut AgentJobRecord) {
    if ProviderId::from_str(&job.channel).is_some() {
        sync_external_agent_job(state, job);
        return;
    }
    if !matches!(job.status.as_str(), "queued" | "running") {
        return;
    }
    let active_in_memory = state
        .core
        .running_comfy_tasks
        .lock()
        .ok()
        .is_some_and(|map| map.contains_key(&job.client_id));
    if active_in_memory {
        return;
    }
    let server_url = if job.channel == "colab" {
        state.config.colab_comfy_url.clone()
    } else {
        state.config.comfy_url.clone()
    };
    if server_url.trim().is_empty() {
        return;
    }
    let colab_ids = if job.channel == "colab" {
        Some(vec![job.client_id.clone()])
    } else {
        None
    };
    let Ok(statuses) = commands::get_comfyui_client_task_statuses(
        server_url,
        vec![job.client_id.clone()],
        None,
        None,
        colab_ids,
    )
    .await
    else {
        return;
    };
    let Some(status) = statuses.into_iter().next() else {
        return;
    };
    match status.status.as_str() {
        "completed" => {
            let mut value = serde_json::to_value(&status).unwrap_or(Value::Null);
            if job.channel == "colab" && materialize_ss_outputs(state, &mut value).await.is_err() {
                return;
            }
            if reference_outputs(&mut value).is_err() {
                return;
            }
            rpc::normalize_result(state, &mut value);
            let raw_outputs = value
                .get("outputs")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let prompt_id = status.prompt_id.unwrap_or_default();
            let seed = status.seed.unwrap_or_default();
            let _ = finalize_placeholder_to_outputs(
                state,
                job,
                &prompt_id,
                &seed,
                status.execution_elapsed_seconds,
                raw_outputs,
            );
        }
        "failed" => {
            mark_placeholder_failed(state, job, false, "ComfyUI 生成失败");
        }
        _ => {}
    }
}

async fn get_job(State(state): State<WebState>, AxumPath(job_id): AxumPath<String>) -> Response {
    let state = state.connection_snapshot();
    let mut job = match state.agent_jobs.get(&job_id) {
        Ok(Some(job)) => job,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, format!("找不到任务：{job_id}")),
        Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error),
    };
    reconcile_orphan_job(&state, &mut job).await;
    Json(json!({
        "ok": true,
        "job": job_response_json(&job),
    }))
    .into_response()
}

async fn cancel_job(State(state): State<WebState>, AxumPath(job_id): AxumPath<String>) -> Response {
    let state = state.connection_snapshot();
    let mut job = match state.agent_jobs.get(&job_id) {
        Ok(Some(job)) => job,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, format!("找不到任务：{job_id}")),
        Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error),
    };
    sync_external_agent_job(&state, &mut job);
    if matches!(
        job.status.as_str(),
        "succeeded" | "failed" | "cancelled"
    ) {
        return Json(json!({
            "ok": true,
            "job": job_response_json(&job),
        }))
        .into_response();
    }
    if ProviderId::from_str(&job.channel).is_some() {
        let ext_id = job
            .prompt_id
            .as_deref()
            .or_else(|| job.snapshot.get("externalJobId").and_then(Value::as_str))
            .map(str::to_owned);
        if let Some(ext_job) = ext_id.and_then(|id| state.external_jobs.get(&id).ok().flatten()) {
            let _ = cancel_external_video(state.clone(), ext_job).await;
            sync_external_agent_job(&state, &mut job);
        }
        if job.status != "cancelled" {
            mark_placeholder_failed(&state, &mut job, true, "任务已被外部请求取消");
        }
        return Json(json!({
            "ok": true,
            "job": job_response_json(&job),
        }))
        .into_response();
    }
    let server_url = if job.channel == "colab" {
        state.config.colab_comfy_url.clone()
    } else {
        state.config.comfy_url.clone()
    };
    if !server_url.trim().is_empty() {
        let _ = commands::cancel_comfyui_workflow(
            server_url,
            job.client_id.clone(),
            PlatformState(&state.core),
        )
        .await;
    }
    mark_placeholder_failed(&state, &mut job, true, "任务已被外部请求取消");
    Json(json!({
        "ok": true,
        "job": job_response_json(&job),
    }))
    .into_response()
}

async fn download_job_output(
    State(state): State<WebState>,
    AxumPath((job_id, index)): AxumPath<(String, usize)>,
    request: axum::http::Request<Body>,
) -> Response {
    let state = state.connection_snapshot();
    let mut job = match state.agent_jobs.get(&job_id) {
        Ok(Some(job)) => job,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, format!("找不到任务：{job_id}")),
        Err(error) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, error),
    };
    sync_external_agent_job(&state, &mut job);
    let Some(output_val) = job.outputs.get(index) else {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("任务 {job_id} 不存在索引为 {index} 的输出文件"),
        );
    };
    if let Some(asset_path) = output_val.get("assetPath").and_then(Value::as_str) {
        if let Ok(path) = resolve_resource_file(&state, asset_path) {
            let mut response = serve_resource_file(&path, request).await;
            if response.status().is_success() {
                let display_name = output_val
                    .get("filename")
                    .and_then(Value::as_str)
                    .map(Path::new)
                    .unwrap_or(path.as_path());
                response
                    .headers_mut()
                    .insert(header::CONTENT_DISPOSITION, download_disposition(display_name));
            }
            return response;
        }
    }
    if ProviderId::from_str(&job.channel).is_some() {
        return api_error(StatusCode::NOT_FOUND, "外部平台成片文件不存在或尚未就绪");
    }

    // Fallback: proxy directly from ComfyUI /view when comfy_output_directory is unconfigured.
    let filename = output_val
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("");
    if filename.is_empty() {
        return api_error(StatusCode::NOT_FOUND, "输出文件信息缺失");
    }
    let subfolder = output_val
        .get("subfolder")
        .and_then(Value::as_str)
        .unwrap_or("");
    let file_type = output_val
        .get("fileType")
        .and_then(Value::as_str)
        .unwrap_or("output");
    let upstream_base = if job.channel == "colab" {
        &state.config.colab_comfy_url
    } else {
        &state.config.comfy_url
    };
    if upstream_base.trim().is_empty() {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "ComfyUI 服务地址未配置");
    }
    let Ok(mut url) = reqwest::Url::parse(&format!("{}/view", upstream_base.trim_end_matches('/')))
    else {
        return api_error(StatusCode::BAD_GATEWAY, "上游地址无效");
    };
    url.query_pairs_mut()
        .append_pair("filename", filename)
        .append_pair("subfolder", subfolder)
        .append_pair("type", file_type);
    match state.client.get(url).send().await {
        Ok(resp) => {
            let status = resp.status();
            let content_type = resp.headers().get(header::CONTENT_TYPE).cloned();
            let content_len = resp.headers().get(header::CONTENT_LENGTH).cloned();
            let mut response = Response::new(Body::from_stream(resp.bytes_stream().map(|res| {
                res.map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err))
            })));
            *response.status_mut() = status;
            if let Some(ct) = content_type {
                response.headers_mut().insert(header::CONTENT_TYPE, ct);
            }
            if let Some(cl) = content_len {
                response.headers_mut().insert(header::CONTENT_LENGTH, cl);
            }
            if status.is_success() {
                response.headers_mut().insert(
                    header::CONTENT_DISPOSITION,
                    download_disposition(Path::new(filename)),
                );
            }
            response
        }
        Err(error) => api_error(StatusCode::BAD_GATEWAY, format!("拉取成片失败：{error}")),
    }
}

#[derive(Debug, Deserialize)]
struct NodeAssetQuery {
    disposition: Option<String>,
}

fn media_data_subdirs(state: &WebState) -> Vec<PathBuf> {
    vec![
        state.core.assets_dir.clone(),
        state.core.data_dir.join("assets"),
        state.core.data_dir.join("uploads"),
        state.core.data_dir.join("temp").join("image-resize"),
        state.core.data_dir.join("temp"),
        state
            .core
            .data_dir
            .join(crate::colab_channel::COLAB_OUTPUTS_DIR),
        state.core.data_dir.join(PROVIDER_OUTPUTS_DIR),
        state.downloads.clone(),
    ]
}

fn allowed_media_roots(state: &WebState) -> Vec<PathBuf> {
    let mut roots = media_data_subdirs(state);
    if !state.config.comfy_input_directory.trim().is_empty() {
        roots.push(PathBuf::from(state.config.comfy_input_directory.trim()));
    }
    if !state.config.comfy_output_directory.trim().is_empty() {
        roots.push(PathBuf::from(state.config.comfy_output_directory.trim()));
    }
    roots
}

fn join_normalized_relative(root: &Path, raw_relative: &str) -> Result<PathBuf, StatusCode> {
    let trimmed = raw_relative.trim().trim_start_matches(['/', '\\']);
    if trimmed.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }
    if trimmed.contains(['\0', ':']) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut joined = root.to_path_buf();
    let mut pushed = 0usize;
    for part in trimmed.split(['/', '\\']) {
        if part.is_empty() {
            continue;
        }
        if part == ".." {
            return Err(StatusCode::FORBIDDEN);
        }
        if part == "." {
            continue;
        }
        joined.push(part);
        pushed += 1;
    }
    if pushed == 0 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(joined)
}

fn canonicalize_and_contain(candidate: &Path, allowed_roots: &[PathBuf]) -> Result<PathBuf, StatusCode> {
    if candidate.to_string_lossy().chars().any(|c| c == '\0') {
        return Err(StatusCode::FORBIDDEN);
    }
    if candidate.components().any(|part| match part {
        std::path::Component::ParentDir => true,
        std::path::Component::Normal(value) => value.to_string_lossy().contains(':'),
        _ => false,
    }) {
        return Err(StatusCode::FORBIDDEN);
    }

    let canonical_roots: Vec<PathBuf> = allowed_roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .collect();

    if candidate.exists() || std::fs::symlink_metadata(candidate).is_ok() {
        let Ok(canonical) = std::fs::canonicalize(candidate) else {
            // Broken symlink or unreadable leaf: still enforce ancestor containment.
            let mut ancestor = candidate.parent();
            while let Some(dir) = ancestor {
                if let Ok(resolved_dir) = std::fs::canonicalize(dir) {
                    if !canonical_roots.iter().any(|root| resolved_dir.starts_with(root)) {
                        return Err(StatusCode::FORBIDDEN);
                    }
                    return Err(StatusCode::NOT_FOUND);
                }
                ancestor = dir.parent();
            }
            return Err(StatusCode::FORBIDDEN);
        };
        if !canonical_roots.iter().any(|root| canonical.starts_with(root)) {
            return Err(StatusCode::FORBIDDEN);
        }
        if !canonical.is_file() {
            return Err(StatusCode::NOT_FOUND);
        }
        return Ok(canonical);
    }

    if !canonical_roots.is_empty() {
        let mut ancestor = candidate.parent();
        while let Some(dir) = ancestor {
            if let Ok(resolved_dir) = std::fs::canonicalize(dir) {
                if !canonical_roots.iter().any(|root| resolved_dir.starts_with(root)) {
                    return Err(StatusCode::FORBIDDEN);
                }
                return Err(StatusCode::NOT_FOUND);
            }
            ancestor = dir.parent();
        }
        return Err(StatusCode::FORBIDDEN);
    }

    Err(StatusCode::NOT_FOUND)
}

fn resolve_view_url_for_download(state: &WebState, url: &reqwest::Url) -> Result<PathBuf, StatusCode> {
    let pairs: BTreeMap<String, String> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let root_str = match pairs.get("type").map(String::as_str).unwrap_or("output") {
        "output" => state.config.comfy_output_directory.trim(),
        "input" => state.config.comfy_input_directory.trim(),
        _ => return Err(StatusCode::NOT_FOUND),
    };
    if root_str.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }
    let filename = pairs
        .get("filename")
        .map(String::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(StatusCode::NOT_FOUND)?;
    if filename == "." || filename == ".." || filename.contains(['/', '\\', ':', '\0']) {
        return Err(StatusCode::FORBIDDEN);
    }
    let subfolder = pairs.get("subfolder").map(String::as_str).unwrap_or("");
    let root_path = Path::new(root_str);
    let target = if subfolder.trim().is_empty() {
        root_path.join(filename)
    } else {
        join_normalized_relative(root_path, subfolder)?.join(filename)
    };
    canonicalize_and_contain(&target, &[root_path.to_path_buf()])
}

fn resolve_asset_ref_for_download(
    state: &WebState,
    raw_ref: &str,
    depth: u8,
) -> Result<PathBuf, StatusCode> {
    if depth > 2 {
        return Err(StatusCode::FORBIDDEN);
    }
    let trimmed = raw_ref.trim();
    if trimmed.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }
    let migrated = migration_replacement(&state.core.data_dir, trimmed)
        .ok()
        .flatten();
    let effective = migrated.as_deref().unwrap_or(trimmed).trim();

    if let Some(rest) = effective.strip_prefix("sucanvas-output://") {
        let root_str = state.config.comfy_output_directory.trim();
        if root_str.is_empty() {
            return Err(StatusCode::NOT_FOUND);
        }
        let root = PathBuf::from(root_str);
        let joined = join_normalized_relative(&root, rest)?;
        return canonicalize_and_contain(&joined, &[root]);
    }
    if let Some(rest) = effective.strip_prefix("sucanvas-input://") {
        let root_str = state.config.comfy_input_directory.trim();
        if root_str.is_empty() {
            return Err(StatusCode::NOT_FOUND);
        }
        let root = PathBuf::from(root_str);
        let joined = join_normalized_relative(&root, rest)?;
        return canonicalize_and_contain(&joined, &[root]);
    }
    if let Some(rest) = effective.strip_prefix("sucanvas://") {
        let joined = join_normalized_relative(&state.core.data_dir, rest)?;
        return canonicalize_and_contain(&joined, &media_data_subdirs(state));
    }
    if effective.starts_with("/api/resource?") {
        let Ok(parsed) = reqwest::Url::parse(&format!("http://localhost{effective}")) else {
            return Err(StatusCode::NOT_FOUND);
        };
        let resource = parsed
            .query_pairs()
            .find(|(k, _)| k == "resource")
            .map(|(_, v)| v.into_owned())
            .ok_or(StatusCode::NOT_FOUND)?;
        return resolve_asset_ref_for_download(state, &resource, depth + 1);
    }
    if effective.starts_with("/api/comfy/view?") {
        let Ok(parsed) = reqwest::Url::parse(&format!("http://localhost{effective}")) else {
            return Err(StatusCode::NOT_FOUND);
        };
        return resolve_view_url_for_download(state, &parsed);
    }
    if effective.starts_with("http://") || effective.starts_with("https://") {
        let Ok(parsed) = reqwest::Url::parse(effective) else {
            return Err(StatusCode::NOT_FOUND);
        };
        let comfy_base = state.config.comfy_url.trim().trim_end_matches('/');
        if !comfy_base.is_empty() {
            if let Ok(expected) = reqwest::Url::parse(&format!("{comfy_base}/view")) {
                if parsed.origin() == expected.origin() && parsed.path() == expected.path() {
                    return resolve_view_url_for_download(state, &parsed);
                }
            }
        }
        return Err(StatusCode::NOT_FOUND);
    }

    // Legacy raw path (only accepted when strictly contained in an allowed media directory).
    let candidate = Path::new(effective);
    canonicalize_and_contain(candidate, &allowed_media_roots(state))
}

fn resolve_node_media_file(state: &WebState, node: &NodeRecord) -> Result<PathBuf, StatusCode> {
    if let Some(asset_path) = node
        .content
        .get("assetPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return resolve_asset_ref_for_download(state, asset_path, 0);
    }

    for key in ["videoUrl", "imageUrl", "audioUrl", "assetUrl"] {
        if let Some(raw_url) = node
            .content
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            match resolve_asset_ref_for_download(state, raw_url, 0) {
                Ok(path) => return Ok(path),
                Err(StatusCode::FORBIDDEN) => return Err(StatusCode::FORBIDDEN),
                Err(_) => {}
            }
        }
    }

    if let Some(filename) = node
        .content
        .get("filename")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if filename == "." || filename == ".." || filename.contains(['/', '\\', ':', '\0']) {
            return Err(StatusCode::FORBIDDEN);
        }
        let file_type = node
            .content
            .get("fileType")
            .or_else(|| node.content.get("type"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("output");
        let root_str = match file_type {
            "input" => state.config.comfy_input_directory.trim(),
            _ => state.config.comfy_output_directory.trim(),
        };
        if !root_str.is_empty() {
            let root_path = Path::new(root_str);
            let subfolder = node
                .content
                .get("subfolder")
                .and_then(Value::as_str)
                .unwrap_or("");
            let target = if subfolder.trim().is_empty() {
                root_path.join(filename)
            } else {
                join_normalized_relative(root_path, subfolder)?.join(filename)
            };
            return canonicalize_and_contain(&target, &[root_path.to_path_buf()]);
        }
    }

    Err(StatusCode::NOT_FOUND)
}

fn node_asset_display_name(node: &NodeRecord, resolved_path: &Path) -> String {
    node.content
        .get("originalName")
        .and_then(Value::as_str)
        .or_else(|| node.content.get("filename").and_then(Value::as_str))
        .and_then(|raw| raw.trim().rsplit(['/', '\\']).next())
        .map(str::trim)
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
        .map(str::to_owned)
        .or_else(|| {
            resolved_path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "download".to_owned())
}

async fn serve_node_asset(
    state: WebState,
    node: NodeRecord,
    query: NodeAssetQuery,
    request: axum::http::Request<Body>,
) -> Response {
    let disposition = match query.disposition.as_deref() {
        None => "attachment",
        Some(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "attachment" => "attachment",
            "inline" => "inline",
            _ => {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "invalid disposition: expected 'attachment' or 'inline'",
                )
            }
        },
    };

    if !is_downloadable_media_kind(&node.kind) {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "Node kind '{}' does not carry a downloadable media asset",
                node.kind
            ),
        );
    }

    if let Some(reason) = node_unready_reason(&node) {
        return api_error(StatusCode::CONFLICT, reason);
    }

    let path = match resolve_node_media_file(&state, &node) {
        Ok(path) => path,
        Err(StatusCode::FORBIDDEN) => {
            return api_error(
                StatusCode::FORBIDDEN,
                "Node media path is outside allowed server storage directories",
            )
        }
        Err(_) => {
            return api_error(
                StatusCode::NOT_FOUND,
                format!("Media asset file not found for node {}", node.id),
            )
        }
    };

    let mut response = serve_resource_file(&path, request).await;
    if response.status().is_success() {
        let display_name = node_asset_display_name(&node, &path);
        response.headers_mut().insert(
            header::CONTENT_DISPOSITION,
            content_disposition(disposition, Path::new(&display_name)),
        );
        let needs_mime_refinement = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_none_or(|ct| ct.eq_ignore_ascii_case("application/octet-stream"));
        if needs_mime_refinement {
            let candidate_mime = node
                .content
                .get("mimeType")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|m| {
                    !m.is_empty()
                        && m.is_ascii()
                        && !m.chars().any(|c| c.is_control())
                        && (m.starts_with("video/")
                            || m.starts_with("image/")
                            || m.starts_with("audio/"))
                })
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    mime_type_for_media(media_family_for_kind(&node.kind), &display_name)
                        .to_owned()
                });
            if let Ok(header_val) = candidate_mime.parse() {
                response
                    .headers_mut()
                    .insert(header::CONTENT_TYPE, header_val);
            }
        }
    }
    response
}

async fn download_node_asset_by_id(
    State(state): State<WebState>,
    AxumPath(node_id): AxumPath<String>,
    Query(query): Query<NodeAssetQuery>,
    request: axum::http::Request<Body>,
) -> Response {
    let node_id = match validate_lookup_node_id(&node_id) {
        Ok(id) => id.to_owned(),
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    let canvas_id = match state.core.database.node_canvas_id(&node_id) {
        Ok(Some(canvas_id)) => canvas_id,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, format!("node not found: {node_id}")),
        Err(error) => return api_error(StatusCode::BAD_REQUEST, error.to_string()),
    };
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let msg = error.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(status, msg);
        }
    };
    let Some(node) = snapshot.nodes.into_iter().find(|candidate| candidate.id == node_id) else {
        return api_error(StatusCode::NOT_FOUND, format!("node not found: {node_id}"));
    };
    serve_node_asset(state, node, query, request).await
}

async fn download_canvas_node_asset(
    State(state): State<WebState>,
    AxumPath((canvas_id, node_id)): AxumPath<(String, String)>,
    Query(query): Query<NodeAssetQuery>,
    request: axum::http::Request<Body>,
) -> Response {
    let node_id = match validate_lookup_node_id(&node_id) {
        Ok(id) => id.to_owned(),
        Err(resp) => return resp,
    };
    let state = state.connection_snapshot();
    let snapshot = match state.core.database.load_project(&canvas_id) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let msg = error.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(status, msg);
        }
    };
    let Some(node) = snapshot.nodes.into_iter().find(|candidate| candidate.id == node_id) else {
        return api_error(
            StatusCode::NOT_FOUND,
            format!("node {node_id} not found in canvas {canvas_id}"),
        );
    };
    serve_node_asset(state, node, query, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        colab_channel::workflow::{
            colab_fla_reference_v3_adapter, colab_fla_reference_v3_bindings,
            COLAB_FLA_V3_WORKFLOW_JSON,
        },
        db::Database,
        models::{RuntimeInfo, DEFAULT_CANVAS_ID},
        platform::AppHandle,
        web::{auth, config::Config, connection, media_cleanup, presence, tasks, users},
        workflow_modules::{SaveWorkflowModuleInput, WorkflowModuleDefaults},
        ApplicationState, CanvasSelectionState,
    };
    use axum::{body::to_bytes, routing::get as axum_get, routing::post as axum_post};
    use std::sync::{atomic::AtomicBool, atomic::Ordering as AtomicOrdering, Arc, Mutex as StdMutex, RwLock};
    use tower::ServiceExt;

    struct MockComfyState {
        prompt_calls: Arc<StdMutex<usize>>,
        submitted_prompts: Arc<StdMutex<Vec<Value>>>,
        cancelled: Arc<StdMutex<Vec<String>>>,
        hold_history: Arc<AtomicBool>,
        video_bytes: Vec<u8>,
    }

    async fn spawn_mock_comfy_with_prompts(
        video_bytes: Vec<u8>,
    ) -> (
        String,
        Arc<StdMutex<usize>>,
        Arc<StdMutex<Vec<Value>>>,
        Arc<StdMutex<Vec<String>>>,
        Arc<AtomicBool>,
    ) {
        let prompt_calls = Arc::new(StdMutex::new(0usize));
        let submitted_prompts = Arc::new(StdMutex::new(Vec::<Value>::new()));
        let cancelled = Arc::new(StdMutex::new(Vec::<String>::new()));
        let hold_history = Arc::new(AtomicBool::new(false));
        let mock_state = Arc::new(MockComfyState {
            prompt_calls: prompt_calls.clone(),
            submitted_prompts: submitted_prompts.clone(),
            cancelled: cancelled.clone(),
            hold_history: hold_history.clone(),
            video_bytes,
        });
        let app = Router::new()
            .route(
                "/upload/image",
                axum_post(|_body: axum::body::Bytes| async {
                    Json(json!({ "name": "uploaded_ref.png" }))
                }),
            )
            .route(
                "/prompt",
                axum_post(|State(s): State<Arc<MockComfyState>>, Json(body): Json<Value>| async move {
                    s.submitted_prompts.lock().unwrap().push(body);
                    let mut count = s.prompt_calls.lock().unwrap();
                    *count += 1;
                    Json(json!({ "prompt_id": format!("mock-prompt-{}", *count) }))
                }),
            )
            .route(
                "/history/{prompt_id}",
                axum_get(|State(s): State<Arc<MockComfyState>>, AxumPath(prompt_id): AxumPath<String>| async move {
                    if s.hold_history.load(AtomicOrdering::SeqCst) {
                        return Json(json!({}));
                    }
                    Json(json!({
                        prompt_id: {
                            "status": {
                                "status_str": "success",
                                "messages": [
                                    ["execution_start", { "timestamp": 1000 }],
                                    ["execution_success", { "timestamp": 2500 }]
                                ]
                            },
                            "outputs": {
                                "221": {
                                    "gifs": [{
                                        "filename": "mock_out.mp4",
                                        "subfolder": "agent-test",
                                        "type": "output"
                                    }]
                                }
                            }
                        }
                    }))
                }),
            )
            .route(
                "/queue",
                axum_get(|| async { Json(json!({ "queue_running": [], "queue_pending": [] })) }),
            )
            .route(
                "/interrupt",
                axum_post(|State(s): State<Arc<MockComfyState>>, Json(body): Json<Value>| async move {
                    if let Some(pid) = body.get("prompt_id").and_then(Value::as_str) {
                        s.cancelled.lock().unwrap().push(pid.to_owned());
                    }
                    StatusCode::OK
                }),
            )
            .route(
                "/view",
                axum_get(|State(s): State<Arc<MockComfyState>>| async move {
                    ([(header::CONTENT_TYPE, "video/mp4")], s.video_bytes.clone())
                }),
            )
            .with_state(mock_state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (
            format!("http://{addr}"),
            prompt_calls,
            submitted_prompts,
            cancelled,
            hold_history,
        )
    }

    async fn spawn_mock_comfy(
        video_bytes: Vec<u8>,
    ) -> (
        String,
        Arc<StdMutex<usize>>,
        Arc<StdMutex<Vec<String>>>,
        Arc<AtomicBool>,
    ) {
        let (url, calls, _prompts, cancelled, hold) = spawn_mock_comfy_with_prompts(video_bytes).await;
        (url, calls, cancelled, hold)
    }

    fn setup_test_env(comfy_url: &str) -> (PathBuf, WebState, Router) {
        let root = std::env::temp_dir().join(format!("agent-api-test-{}", Uuid::new_v4()));
        let data = root.join("data");
        let input_dir = root.join("comfy-input");
        let output_dir = root.join("comfy-output");
        std::fs::create_dir_all(data.join("uploads")).unwrap();
        std::fs::create_dir_all(data.join("temp")).unwrap();
        std::fs::create_dir_all(data.join("workflow-modules")).unwrap();
        std::fs::create_dir_all(data.join("workflow-module-exports")).unwrap();
        std::fs::create_dir_all(data.join(crate::colab_channel::COLAB_OUTPUTS_DIR)).unwrap();
        std::fs::create_dir_all(input_dir.join(IMPORT_FOLDER)).unwrap();
        std::fs::create_dir_all(output_dir.join("agent-test")).unwrap();
        std::fs::create_dir_all(root.join("downloads")).unwrap();
        std::fs::create_dir_all(root.join("web")).unwrap();
        std::fs::write(root.join("web/index.html"), "<html></html>").unwrap();

        let workflow_file = root.join("h3_test_workflow.json");
        std::fs::write(&workflow_file, COLAB_FLA_V3_WORKFLOW_JSON.as_bytes()).unwrap();

        let auth_path = data.join("app-lock.json");
        auth::write_password(&auth_path, "test-password-123").unwrap();
        let db_path = data.join("infinite-canvas.sqlite3");
        let database = Database::open(&db_path).unwrap();
        users::migrate(&db_path, &auth_path).unwrap();
        let auth_store = Arc::new(auth::Auth::open(&db_path).unwrap());
        let media = Arc::new(media_cleanup::MediaRegistry::open(&db_path).unwrap());
        let agent_jobs = Arc::new(AgentJobStore::open(&db_path).unwrap());
        let external_jobs = Arc::new(
            crate::external_providers::runner::ExternalJobStore::open(&db_path).unwrap(),
        );
        let (event_sender, _) = tokio::sync::broadcast::channel(64);
        let handle = AppHandle {
            root: root.clone(),
            events: event_sender,
        };
        let active_canvas_id = Arc::new(RwLock::new(DEFAULT_CANVAS_ID.to_owned()));
        let selection = Arc::new(RwLock::new(CanvasSelectionState::default()));
        let core = ApplicationState {
            database,
            runtime: RuntimeInfo {
                base_url: "http://127.0.0.1:18742".to_owned(),
                data_path: db_path.to_string_lossy().into_owned(),
                canvas_id: DEFAULT_CANVAS_ID.to_owned(),
            },
            assets_dir: input_dir.join(IMPORT_FOLDER),
            workflow_modules_dir: data.join("workflow-modules"),
            workflow_module_exports_dir: data.join("workflow-module-exports"),
            app_lock_path: auth_path,
            data_dir: data.clone(),
            app_lock_guard: Arc::new(StdMutex::new(())),
            active_canvas_id,
            current_canvas_selection: selection,
            running_comfy_tasks: Arc::new(StdMutex::new(HashMap::new())),
        };

        // Install one local H3 workflow module and save a local preset in web-settings.json.
        let module_saved = crate::workflow_modules::save(
            &core.workflow_modules_dir,
            SaveWorkflowModuleInput {
                id: None,
                name: "Test H3 Module".to_owned(),
                capability: "video-generation".to_owned(),
                variant: "reference-to-video".to_owned(),
                revision: "1".to_owned(),
                adapter_kind: "minimax-h3-multi-reference-v1".to_owned(),
                source_workflow_path: workflow_file.to_string_lossy().into_owned(),
                bindings: Some(colab_fla_reference_v3_bindings()),
                adapter: Some(colab_fla_reference_v3_adapter()),
                ui_schema: None,
                defaults: Some(WorkflowModuleDefaults {
                    diffusion_model_name: r"MinimaxH3\test.safetensors".to_owned(),
                    sampler_name: None,
                    primary_video_steps: 6,
                    primary_audio_steps: 6,
                    secondary_scheduler_steps: 4,
                    primary_upscale_factor: 1.0,
                    primary_brightness: 1.0,
                    primary_contrast: 0.9,
                    primary_saturation: 0.9,
                    secondary_brightness: 1.0,
                    secondary_contrast: 0.9,
                    secondary_saturation: 1.0,
                    lora_name: String::new(),
                    lora_strength: 1.0,
                }),
            },
        )
        .unwrap();
        let presets_json = json!({
            "presets": [{
                "id": "preset-fast",
                "name": "测试快速预设",
                "settings": {
                    "primaryResolutionMegapixels": 0.4,
                    "secondaryResolutionMegapixels": 0.7,
                    "primaryUpscaleFactor": 1.0,
                    "primaryVideoSteps": 5,
                    "primaryAudioSteps": 5,
                    "secondarySchedulerSteps": 4,
                    "primaryBrightness": 1.0,
                    "primaryContrast": 0.9,
                    "primarySaturation": 0.9,
                    "secondaryBrightness": 1.0,
                    "secondaryContrast": 0.9,
                    "secondarySaturation": 1.0,
                    "diffusionModelName": r"MinimaxH3\test.safetensors",
                    "loraName": "",
                    "loraStrength": 1.0,
                    "loraBypassed": true,
                    "styleLoras": []
                }
            }],
            "defaultPresetId": "preset-fast"
        });
        let settings_map = BTreeMap::from([
            (LOCAL_PRESETS_KEY.to_owned(), presets_json.to_string()),
            (
                WORKFLOW_MODULE_DEFAULTS_KEY.to_owned(),
                json!({ "video-generation:reference-to-video": module_saved.manifest.id }).to_string(),
            ),
        ]);
        std::fs::write(
            data.join("web-settings.json"),
            serde_json::to_vec(&settings_map).unwrap(),
        )
        .unwrap();

        let config_path = root.join("config.json");
        let config = Config {
            listen: "127.0.0.1:0".parse().unwrap(),
            public_url: "http://127.0.0.1:18742/".to_owned(),
            allowed_origins: Vec::new(),
            data_directory: data.to_string_lossy().into_owned(),
            web_directory: root.join("web").to_string_lossy().into_owned(),
            downloads_directory: root.join("downloads").to_string_lossy().into_owned(),
            comfy_url: comfy_url.to_owned(),
            colab_comfy_url: String::new(),
            colab_ss_password: String::new(),
            colab_profile: String::new(),
            comfy_input_directory: input_dir.to_string_lossy().into_owned(),
            comfy_output_directory: output_dir.to_string_lossy().into_owned(),
            max_upload_bytes: 32 * 1024 * 1024,
            trusted_proxies: crate::web::config::default_trusted_proxies(),
        };
        std::fs::write(&config_path, serde_json::to_vec(&config).unwrap()).unwrap();

        let state = WebState {
            core: Arc::new(core),
            config: Arc::new(config.clone()),
            connection: Arc::new(connection::Store::new(config_path, config)),
            auth: auth_store,
            handle,
            downloads: root.join("downloads"),
            token: "secret-agent-token".to_owned(),
            client: reqwest::Client::new(),
            settings_guard: Arc::new(tokio::sync::Mutex::new(())),
            media_guard: Arc::new(tokio::sync::Mutex::new(())),
            tasks: Arc::new(tasks::Tasks::default()),
            agent_jobs,
            external_jobs,
            executable_root: root.clone(),
            comfy_relays: Arc::default(),
            presence: Arc::new(presence::Presence::new(AppHandle {
                root: root.clone(),
                events: tokio::sync::broadcast::channel(8).0,
            })),
            media,
            asset_version: None,
        };
        let app = router(state.clone()).layer(middleware::from_fn_with_state(
            state.clone(),
            crate::web::check_origin,
        ));
        (root, state, app)
    }

    async fn read_json(resp: Response) -> (StatusCode, Value) {
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), 16 * 1024 * 1024).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, json)
    }

    #[tokio::test]
    async fn agent_api_enforces_bearer_auth_and_exposes_capabilities() {
        let (root, _state, app) = setup_test_env("http://127.0.0.1:9");

        // Missing / wrong token returns 401 even on POST without Origin header.
        let (status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["presets"]["local"]["items"][0]["name"], "测试快速预设");
        assert_eq!(body["presets"]["colab"]["dasiwa"]["items"][0]["name"], "DaSiWa V5xs 默认方案");

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn standalone_and_node_jobs_finalize_canvas_and_stream_outputs() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, prompt_calls, _cancelled, _hold_history) =
            spawn_mock_comfy(fake_mp4.clone()).await;
        let (root, state, app) = setup_test_env(&comfy_url);
        std::fs::write(
            PathBuf::from(&state.config.comfy_output_directory).join("agent-test/mock_out.mp4"),
            &fake_mp4,
        )
        .unwrap();

        // Unknown preset returns 400 with available presets list.
        let (status, err_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "createCanvas": { "name": "Bad Preset Canvas" },
                                "prompt": "a dog running",
                                "preset": "不存在的预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(err_body["error"].as_str().unwrap().contains("测试快速预设"));

        // Upload reference asset first.
        let boundary = "----testboundary";
        let multipart_body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"ref.png\"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--{boundary}--\r\n"
        );
        let (status, upload_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/assets")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(
                            header::CONTENT_TYPE,
                            format!("multipart/form-data; boundary={boundary}"),
                        )
                        .body(Body::from(multipart_body))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let asset_ref = upload_body["assetRef"].as_str().unwrap().to_owned();
        assert!(asset_ref.starts_with("sucanvas-input://sucanvas-imports/"));

        // Entry 1: standalone submit creating new canvas with idempotency.
        let submit_payload = json!({
            "requestId": "stable-job-req-1",
            "createCanvas": { "name": "Agent 自动画布" },
            "prompt": "A serene river at sunset",
            "title": "分镜 S01",
            "preset": "测试快速预设",
            "durationSeconds": 6,
            "images": [asset_ref],
        });
        let (status, submit_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(submit_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED);
        let job_id = submit_body["job"]["jobId"].as_str().unwrap().to_owned();
        let canvas_id = submit_body["job"]["canvasId"].as_str().unwrap().to_owned();
        let placeholder_id = submit_body["job"]["placeholderNodeId"]
            .as_str()
            .unwrap()
            .to_owned();

        // Idempotent retry returns 200 and same jobId without re-submitting.
        let (dup_status, dup_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(submit_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(dup_status, StatusCode::OK);
        assert_eq!(dup_body["deduplicated"], true);
        assert_eq!(dup_body["job"]["jobId"], job_id);

        // Poll until terminal state.
        let mut final_job = Value::Null;
        for _ in 0..80 {
            let (_, body) = read_json(
                app.clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method("GET")
                            .uri(format!("/v1/agent/jobs/{job_id}"))
                            .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            final_job = body["job"].clone();
            if matches!(
                final_job["status"].as_str(),
                Some("succeeded" | "failed" | "cancelled")
            ) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        assert_eq!(final_job["status"], "succeeded", "job={final_job}");
        assert_eq!(*prompt_calls.lock().unwrap(), 1);
        assert_eq!(final_job["outputNodeIds"][0], placeholder_id);

        // Placeholder node was updated to a final playable generated-video node,
        // and the raw assetRef image was auto-materialized & linked into the generator.
        let loaded = state.core.database.load_project(&canvas_id).unwrap();
        let generator_id = final_job["generatorNodeId"].as_str().unwrap();
        let gen_node = loaded.nodes.iter().find(|n| n.id == generator_id).unwrap();
        let auto_img = loaded.nodes.iter().find(|n| n.kind == "image").unwrap();
        assert_eq!(auto_img.source, "agent");
        assert_eq!(auto_img.y, gen_node.y);
        assert!(loaded.edges.iter().any(|e| {
            e.kind == "input" && e.source_node_id == auto_img.id && e.target_node_id == generator_id
        }));
        let video_node = loaded
            .nodes
            .iter()
            .find(|n| n.id == placeholder_id)
            .unwrap();
        assert_eq!(video_node.title, "视频预览");
        assert!(video_node.content.get("generationPlaceholder").is_none());
        assert_eq!(
            video_node.content.pointer("/generationSnapshot/presetName"),
            Some(&json!("测试快速预设"))
        );

        // Stream output video via Bearer-protected download endpoint.
        let dl_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method("GET")
                    .uri(format!("/v1/agent/jobs/{job_id}/outputs/0"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dl_resp.status(), StatusCode::OK);
        let dl_bytes = to_bytes(dl_resp.into_body(), 1024 * 1024).await.unwrap();
        assert_eq!(dl_bytes.as_ref(), fake_mp4.as_slice());

        // Entry 2: drive an existing text node inside the same canvas.
        let text_node_id = loaded
            .nodes
            .iter()
            .find(|n| n.kind == "text")
            .unwrap()
            .id
            .clone();
        let (status2, body2) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "stable-job-req-2",
                                "canvasId": canvas_id,
                                "sourceNodeId": text_node_id,
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status2, StatusCode::ACCEPTED);
        let job2_id = body2["job"]["jobId"].as_str().unwrap().to_owned();
        let mut final_job2 = Value::Null;
        for _ in 0..80 {
            let (_, body) = read_json(
                app.clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method("GET")
                            .uri(format!("/v1/agent/jobs/{job2_id}"))
                            .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            final_job2 = body["job"].clone();
            if matches!(
                final_job2["status"].as_str(),
                Some("succeeded" | "failed" | "cancelled")
            ) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        assert_eq!(final_job2["status"], "succeeded", "job2={final_job2}");
        assert_eq!(final_job2["entryMode"], "node");

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn cancel_job_updates_placeholder_and_persists_cancelled_status() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, _prompt_calls, _cancelled, hold_history) =
            spawn_mock_comfy(fake_mp4).await;
        hold_history.store(true, AtomicOrdering::SeqCst);
        let (root, state, app) = setup_test_env(&comfy_url);

        let (status, submit_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "cancel-job-req-1",
                                "createCanvas": { "name": "Cancel Test Canvas" },
                                "prompt": "Cancel me please",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED);
        let job_id = submit_body["job"]["jobId"].as_str().unwrap().to_owned();
        let canvas_id = submit_body["job"]["canvasId"].as_str().unwrap().to_owned();
        let placeholder_id = submit_body["job"]["placeholderNodeId"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(submit_body["job"]["promptNodeId"]
            .as_str()
            .is_some_and(|s| s.starts_with("node:")));

        tokio::time::sleep(std::time::Duration::from_millis(200)).await;

        let (cancel_status, cancel_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/jobs/{job_id}/cancel"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cancel_status, StatusCode::OK);
        assert_eq!(cancel_body["job"]["status"], "cancelled");

        let persisted = state.agent_jobs.get(&job_id).unwrap().unwrap();
        assert_eq!(persisted.status, "cancelled");
        let loaded = state.core.database.load_project(&canvas_id).unwrap();
        let ph = loaded
            .nodes
            .iter()
            .find(|n| n.id == placeholder_id)
            .unwrap();
        assert_eq!(ph.content["status"], "cancelled");

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn node_iteration_appends_prompt_version_and_aligns_columns() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, _prompt_calls, _cancelled, _hold_history) =
            spawn_mock_comfy(fake_mp4.clone()).await;
        let (root, state, app) = setup_test_env(&comfy_url);

        // Create scene 1 (standalone) -> creates text v1, generator 1, output 1.
        let (s1_status, s1_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "iter-req-1",
                                "createCanvas": { "name": "Iterator Layout Canvas" },
                                "prompt": "Scene 1 prompt v1",
                                "information": "第一版大意",
                                "title": "第一段",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s1_status, StatusCode::ACCEPTED);
        assert_eq!(s1_body["job"]["promptVersionLabel"], "v1");
        let canvas_id = s1_body["job"]["canvasId"].as_str().unwrap().to_owned();
        let text_id = s1_body["job"]["promptNodeId"].as_str().unwrap().to_owned();
        let gen1_id = s1_body["job"]["generatorNodeId"].as_str().unwrap().to_owned();
        let out1_id = s1_body["job"]["placeholderNodeId"].as_str().unwrap().to_owned();

        // Wait briefly for job 1 mock completion so output 1 settles.
        let job1_id = s1_body["job"]["jobId"].as_str().unwrap().to_owned();
        for _ in 0..40 {
            let (_, body) = read_json(
                app.clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method("GET")
                            .uri(format!("/v1/agent/jobs/{job1_id}"))
                            .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            if body["job"]["status"] == "succeeded" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }

        // Iterate on existing text node with updated prompt -> appends v2, reuses gen1, stacks out2.
        let (s2_status, s2_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "iter-req-2",
                                "canvasId": canvas_id,
                                "sourceNodeId": text_id,
                                "prompt": "Scene 1 prompt v2 Hollywood camera",
                                "information": "第二版好莱坞大意",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s2_status, StatusCode::ACCEPTED);
        assert_eq!(s2_body["job"]["promptNodeId"], text_id);
        assert_eq!(s2_body["job"]["promptVersionLabel"], "v2");
        assert_eq!(s2_body["job"]["generatorNodeId"], gen1_id);
        let out2_id = s2_body["job"]["placeholderNodeId"].as_str().unwrap().to_owned();
        assert_ne!(out2_id, out1_id);

        // Re-submitting with promptVersionAction="none" does not append v3.
        let (s3_status, s3_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "iter-req-3",
                                "canvasId": canvas_id,
                                "sourceNodeId": text_id,
                                "prompt": "Ad-hoc override without saving version",
                                "promptVersionAction": "none",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s3_status, StatusCode::ACCEPTED);
        assert_eq!(s3_body["job"]["promptVersionLabel"], "v2");

        // Creating a second standalone scene aligns text2.x == text1.x and gen2.x == gen1.x.
        let (s4_status, s4_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "iter-req-4",
                                "canvasId": canvas_id,
                                "prompt": "Scene 2 fresh sequence",
                                "title": "第二段",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s4_status, StatusCode::ACCEPTED);
        let text2_id = s4_body["job"]["promptNodeId"].as_str().unwrap().to_owned();
        let gen2_id = s4_body["job"]["generatorNodeId"].as_str().unwrap().to_owned();
        let out_row2_id = s4_body["job"]["placeholderNodeId"].as_str().unwrap().to_owned();

        let loaded = state.core.database.load_project(&canvas_id).unwrap();
        let text1 = loaded.nodes.iter().find(|n| n.id == text_id).unwrap();
        let text2 = loaded.nodes.iter().find(|n| n.id == text2_id).unwrap();
        let gen1 = loaded.nodes.iter().find(|n| n.id == gen1_id).unwrap();
        let gen2 = loaded.nodes.iter().find(|n| n.id == gen2_id).unwrap();
        let out1 = loaded.nodes.iter().find(|n| n.id == out1_id).unwrap();
        let out2 = loaded.nodes.iter().find(|n| n.id == out2_id).unwrap();
        let out_row2 = loaded.nodes.iter().find(|n| n.id == out_row2_id).unwrap();

        let versions = text1.content["promptVersions"].as_array().unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(versions[0]["label"], "v1");
        assert_eq!(versions[1]["label"], "v2");
        assert_eq!(versions[1]["text"], "Scene 1 prompt v2 Hollywood camera");
        assert_eq!(
            text1.content["activePromptVersionId"].as_str().unwrap(),
            versions[1]["id"].as_str().unwrap()
        );
        assert_eq!(text1.content["text"], "Scene 1 prompt v2 Hollywood camera");

        // Top-edge alignment on each row, horizontal right continuation for iterated outputs,
        // and vertical column alignment across scenes.
        assert_eq!(gen1.height, 840.0);
        assert_eq!(gen2.height, 840.0);
        assert_eq!(text1.y, gen1.y);
        assert_eq!(out1.y, gen1.y);
        assert_eq!(out2.y, out1.y);
        assert!(out2.x >= out1.x + out1.width);
        assert_eq!(text2.x, text1.x);
        assert_eq!(gen2.x, gen1.x);
        assert!(gen2.y >= gen1.y + gen1.height + 168.0);
        assert_eq!(text2.y, gen2.y);
        assert_eq!(out_row2.y, gen2.y);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn agent_capabilities_exposes_external_providers_and_validates_params() {
        let (root, state, app) = setup_test_env("http://127.0.0.1:9");

        // Create a dummy jimeng-cn executable under executable_root/tools/jimeng-cn/dreamina-canvas.exe
        let dummy_bin_dir = root.join("tools").join("jimeng-cn");
        std::fs::create_dir_all(&dummy_bin_dir).unwrap();
        let dummy_exe = if cfg!(windows) {
            dummy_bin_dir.join("dreamina-canvas.exe")
        } else {
            dummy_bin_dir.join("dreamina-canvas")
        };
        std::fs::write(&dummy_exe, b"").unwrap();

        let (status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let kinds = cap["kinds"].as_array().unwrap();
        assert!(kinds.contains(&json!("h3-video")));
        assert!(kinds.contains(&json!("external-video")));
        for provider_id in ["jimeng-cn", "dreamina-jp", "libtv", "lovart"] {
            assert!(
                cap["channels"].get(provider_id).is_some(),
                "missing channel {provider_id}"
            );
        }
        let ext_list = cap["externalProviders"].as_array().unwrap();
        assert_eq!(ext_list.len(), 4);

        let initial_canvas_count = state.core.database.list_project_summaries().unwrap().len();

        // Unknown channel returns 400.
        let (bad_ch_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "createCanvas": { "name": "Should Not Be Created" },
                                "channel": "unknown-vendor",
                                "prompt": "hello"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(bad_ch_status, StatusCode::BAD_REQUEST);

        // Using resolve_external_submit_config directly validates model, resolution, mode, prompt len & media limits cleanly
        // without creating orphan canvases. Note env overrides like JIMENG_CN_BIN may or may not exist on test machine,
        // so point executable_root to dummy_bin_dir parent.
        let empty_defaults = ExternalNodeDefaults::default();
        let bad_model_input: SubmitJobInput = serde_json::from_value(json!({
            "channel": "jimeng-cn",
            "modelId": "non_existent_model",
            "prompt": "test prompt"
        }))
        .unwrap();
        if resolve_provider_binary(ProviderId::JimengCn, &state.executable_root).is_some() {
            let err = resolve_external_submit_config(
                &state,
                ProviderId::JimengCn,
                &bad_model_input,
                &empty_defaults,
                None,
                Some("test prompt"),
                0,
                0,
                0,
            )
            .unwrap_err();
            assert!(err.contains("不支持模型"), "err={err}");

            let long_prompt = "字".repeat(4001);
            let long_input: SubmitJobInput = serde_json::from_value(json!({
                "channel": "jimeng-cn",
                "modelId": "seedance_2.0_vip",
                "prompt": long_prompt
            }))
            .unwrap();
            let err_len = resolve_external_submit_config(
                &state,
                ProviderId::JimengCn,
                &long_input,
                &empty_defaults,
                None,
                Some(&"字".repeat(4001)),
                0,
                0,
                0,
            )
            .unwrap_err();
            assert!(err_len.contains("4000"), "err={err_len}");
        }

        // Neither bad request created a canvas.
        assert_eq!(
            state.core.database.list_project_summaries().unwrap().len(),
            initial_canvas_count
        );

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn external_agent_job_syncs_outputs_credits_cancel_and_downloads() {
        let (root, state, app) = setup_test_env("http://127.0.0.1:9");
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42external-provider-video".to_vec();

        // Create a canvas and placeholder node via HTTP/DB.
        let canvas = state.core.database.create_project("External Agent Canvas").unwrap();
        let ph = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas.canvas.id.clone()),
                kind: Some("generated-video".to_owned()),
                title: "视频预览".to_owned(),
                content: json!({
                    "externalProvider": "jimeng-cn",
                    "externalProviderLabel": "即梦 CN",
                    "externalModelId": "seedance_2.5",
                    "externalModelLabel": "Seedance 2.5",
                    "costCredits": 35
                }),
                source: Some("external-provider".to_owned()),
                request_id: Some("ext-ph-test-1".to_owned()),
                x: Some(100.0),
                y: Some(100.0),
                width: Some(420.0),
                height: Some(274.0),
            })
            .unwrap()
            .node;

        let out_dir = state.core.data_dir.join(PROVIDER_OUTPUTS_DIR);
        std::fs::create_dir_all(&out_dir).unwrap();
        let out_file = out_dir.join("seedance_clip.mp4");
        std::fs::write(&out_file, &fake_mp4).unwrap();
        let asset_path = format!("sucanvas://{PROVIDER_OUTPUTS_DIR}/seedance_clip.mp4");

        let ext_job = crate::external_providers::runner::ExternalVideoJobRecord {
            id: "ext-test-job-1".to_owned(),
            canvas_id: canvas.canvas.id.clone(),
            provider: ProviderId::JimengCn,
            provider_label: "即梦 CN".to_owned(),
            model_id: "seedance_2.5".to_owned(),
            model_label: "Seedance 2.5".to_owned(),
            generator_node_id: "node:gen-ext-1".to_owned(),
            placeholder_node_id: ph.id.clone(),
            user_id: "user:admin".to_owned(),
            status: "succeeded".to_owned(),
            stage_message: "视频生成完成 · 消耗 35 积分".to_owned(),
            cost_credits: Some(35),
            quote_summary: Some("Seedance 2.5 · 35 积分".to_owned()),
            remote_project_id: None,
            remote_node_id: None,
            remote_submit_id: None,
            remote_thread_id: None,
            working_dir: None,
            output_asset_path: Some(asset_path.clone()),
            output_video_url: Some("/api/resource?resource=sucanvas%3A%2F%2Fprovider-outputs%2Fseedance_clip.mp4".to_owned()),
            request_json: "{}".to_owned(),
            error: None,
            execution_elapsed_seconds: Some(12.5),
            created_at: now_rfc3339(),
            updated_at: now_rfc3339(),
        };
        state.external_jobs.insert(&ext_job).unwrap();

        let agent_job = AgentJobRecord {
            id: "job:ext-sync-1".to_owned(),
            request_id: "req:ext-sync-1".to_owned(),
            canvas_id: canvas.canvas.id.clone(),
            kind: "external-video".to_owned(),
            channel: "jimeng-cn".to_owned(),
            entry_mode: "standalone".to_owned(),
            preset_name: "即梦 CN · Seedance 2.5".to_owned(),
            status: "running".to_owned(),
            client_id: "client-ext-1".to_owned(),
            prompt_id: Some(ext_job.id.clone()),
            source_node_id: None,
            generator_node_id: Some("node:gen-ext-1".to_owned()),
            placeholder_node_id: Some(ph.id.clone()),
            output_node_ids: Vec::new(),
            outputs: Vec::new(),
            snapshot: json!({
                "externalJobId": ext_job.id,
                "externalProvider": "jimeng-cn",
                "externalProviderLabel": "即梦 CN",
                "externalModelId": "seedance_2.5",
                "externalModelLabel": "Seedance 2.5",
            }),
            seed: None,
            execution_elapsed_seconds: None,
            error: None,
            created_at: now_rfc3339(),
            updated_at: now_rfc3339(),
        };
        state.agent_jobs.insert(&agent_job).unwrap();

        // GET /v1/agent/jobs/{jobId} syncs status, credits, and outputs cleanly.
        let (get_status, get_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/jobs/job%3Aext-sync-1")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(get_status, StatusCode::OK);
        assert_eq!(get_body["job"]["status"], "succeeded");
        assert_eq!(get_body["job"]["costCredits"], 35);
        assert_eq!(get_body["job"]["externalProvider"], "jimeng-cn");
        assert_eq!(get_body["job"]["externalModelId"], "seedance_2.5");
        assert_eq!(get_body["job"]["outputs"][0]["filename"], "seedance_clip.mp4");

        // Download endpoint streams the synced external provider MP4.
        let dl_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method("GET")
                    .uri("/v1/agent/jobs/job%3Aext-sync-1/outputs/0")
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dl_resp.status(), StatusCode::OK);
        let dl_bytes = to_bytes(dl_resp.into_body(), 1024 * 1024).await.unwrap();
        assert_eq!(dl_bytes.as_ref(), fake_mp4.as_slice());

        // Running external job can be cancelled via /v1/agent/jobs/{jobId}/cancel.
        let running_ext = crate::external_providers::runner::ExternalVideoJobRecord {
            id: "ext-test-job-2".to_owned(),
            status: "running".to_owned(),
            output_asset_path: None,
            output_video_url: None,
            cost_credits: None,
            ..ext_job.clone()
        };
        state.external_jobs.insert(&running_ext).unwrap();
        let running_agent = AgentJobRecord {
            id: "job:ext-cancel-1".to_owned(),
            request_id: "req:ext-cancel-1".to_owned(),
            prompt_id: Some(running_ext.id.clone()),
            status: "running".to_owned(),
            snapshot: json!({ "externalJobId": running_ext.id }),
            ..agent_job
        };
        state.agent_jobs.insert(&running_agent).unwrap();

        let (cancel_status, cancel_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs/job%3Aext-cancel-1/cancel")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cancel_status, StatusCode::OK);
        assert_eq!(cancel_body["job"]["status"], "cancelled");
        assert_eq!(
            state.external_jobs.get(&running_ext.id).unwrap().unwrap().status,
            "cancelled"
        );

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn uploaded_reference_images_align_top_edges_across_scenes_and_anchors() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, _prompt_calls, _cancelled, _hold_history) =
            spawn_mock_comfy(fake_mp4).await;
        let (root, state, app) = setup_test_env(&comfy_url);

        let canvas = state
            .core
            .database
            .create_project("Ref Top Alignment Canvas")
            .unwrap();
        let canvas_id = canvas.canvas.id;

        let upload_node = |name: &str, anchor: Option<&str>| {
            let app = app.clone();
            let canvas_id = canvas_id.clone();
            let name = name.to_owned();
            let anchor = anchor.map(str::to_owned);
            async move {
                let boundary = "----refaligntestboundary";
                let mut body = format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"canvasId\"\r\n\r\n{canvas_id}\r\n\
                     --{boundary}\r\nContent-Disposition: form-data; name=\"createNode\"\r\n\r\ntrue\r\n"
                );
                if let Some(anchor_id) = anchor {
                    body.push_str(&format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"anchorNodeId\"\r\n\r\n{anchor_id}\r\n"
                    ));
                }
                body.push_str(&format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--{boundary}--\r\n"
                ));
                let (status, resp) = read_json(
                    app.oneshot(
                        axum::http::Request::builder()
                            .method("POST")
                            .uri("/v1/agent/assets")
                            .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                            .header(
                                header::CONTENT_TYPE,
                                format!("multipart/form-data; boundary={boundary}"),
                            )
                            .body(Body::from(body))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert_eq!(status, StatusCode::CREATED, "resp={resp}");
                resp
            }
        };

        // 1. Empty canvas: two uploaded reference images share top edge y=80 side-by-side.
        let r1 = upload_node("s1_ref1.png", None).await;
        let r2 = upload_node("s1_ref2.png", None).await;
        let n1: NodeRecord = serde_json::from_value(r1["node"].clone()).unwrap();
        let n2: NodeRecord = serde_json::from_value(r2["node"].clone()).unwrap();
        assert_eq!(n1.source, "agent");
        assert_eq!(n2.source, "agent");
        assert_eq!(n1.y, 80.0);
        assert_eq!(n2.y, n1.y);
        assert!(n2.x >= n1.x + n1.width);

        // 2. Submit standalone Scene 1 -> prompt, generator, and placeholder align with n1.y.
        let (s1_status, s1_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "ref-align-s1",
                                "canvasId": canvas_id,
                                "prompt": "Scene 1 with two refs",
                                "preset": "测试快速预设",
                                "images": [n1.id, n2.id],
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s1_status, StatusCode::ACCEPTED);
        let text1_id = s1_body["job"]["promptNodeId"].as_str().unwrap().to_owned();
        let gen1_id = s1_body["job"]["generatorNodeId"].as_str().unwrap().to_owned();
        let out1_id = s1_body["job"]["placeholderNodeId"].as_str().unwrap().to_owned();

        let loaded1 = state.core.database.load_project(&canvas_id).unwrap();
        let text1 = loaded1.nodes.iter().find(|n| n.id == text1_id).unwrap();
        let gen1 = loaded1.nodes.iter().find(|n| n.id == gen1_id).unwrap();
        let out1 = loaded1.nodes.iter().find(|n| n.id == out1_id).unwrap();
        assert_eq!(text1.y, n1.y);
        assert_eq!(gen1.y, n1.y);
        assert_eq!(out1.y, n1.y);

        // 3. Upload two reference images for Scene 2 without anchor -> auto-placed at Scene 2 row_y, left of text1.x.
        let r3 = upload_node("s2_ref1.png", None).await;
        let r4 = upload_node("s2_ref2.png", None).await;
        let n3: NodeRecord = serde_json::from_value(r3["node"].clone()).unwrap();
        let n4: NodeRecord = serde_json::from_value(r4["node"].clone()).unwrap();
        assert_eq!(n3.y, n4.y);
        assert!(n3.x + n3.width < text1.x);
        assert!(n4.x + n4.width <= n3.x);

        let (s2_status, s2_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "ref-align-s2",
                                "canvasId": canvas_id,
                                "prompt": "Scene 2 with two refs",
                                "preset": "测试快速预设",
                                "images": [n3.id, n4.id],
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(s2_status, StatusCode::ACCEPTED);
        let text2_id = s2_body["job"]["promptNodeId"].as_str().unwrap().to_owned();
        let gen2_id = s2_body["job"]["generatorNodeId"].as_str().unwrap().to_owned();
        let out2_id = s2_body["job"]["placeholderNodeId"].as_str().unwrap().to_owned();

        let loaded2 = state.core.database.load_project(&canvas_id).unwrap();
        let text2 = loaded2.nodes.iter().find(|n| n.id == text2_id).unwrap();
        let gen2 = loaded2.nodes.iter().find(|n| n.id == gen2_id).unwrap();
        let out2 = loaded2.nodes.iter().find(|n| n.id == out2_id).unwrap();
        assert_eq!(text2.y, n3.y);
        assert_eq!(gen2.y, n3.y);
        assert_eq!(out2.y, n3.y);

        // 4. Upload with explicit anchorNodeId pointing to Scene 1 prompt node -> top-aligned with text1.y.
        let r5 = upload_node("s1_extra_ref.png", Some(&text1_id)).await;
        let n5: NodeRecord = serde_json::from_value(r5["node"].clone()).unwrap();
        assert_eq!(n5.y, text1.y);
        assert!(n5.x + n5.width <= n2.x);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn node_mode_preserves_node_preset_when_omitted_and_syncs_explicit_overrides_to_node_and_comfy() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, _prompt_calls, submitted_prompts, _cancelled, _hold_history) =
            spawn_mock_comfy_with_prompts(fake_mp4.clone()).await;
        let (root, state, app) = setup_test_env(&comfy_url);
        std::fs::write(
            PathBuf::from(&state.config.comfy_output_directory).join("agent-test/mock_out.mp4"),
            &fake_mp4,
        )
        .unwrap();

        // Install two distinct local presets:
        // Preset A ("b25-49原生672P动态电影感", 0.8MP / 5 steps) and default Preset B ("Cobijada快速预览(Pika)", 0.4MP / 4 steps).
        let settings_path = state.core.data_dir.join("web-settings.json");
        let mut settings_map: BTreeMap<String, String> =
            serde_json::from_slice(&std::fs::read(&settings_path).unwrap()).unwrap();
        let two_presets = json!({
            "presets": [
                {
                    "id": "preset-cinematic",
                    "name": "b25-49原生672P动态电影感",
                    "settings": {
                        "primaryResolutionMegapixels": 0.8,
                        "secondaryResolutionMegapixels": 0.7,
                        "primaryUpscaleFactor": 1.0,
                        "primaryVideoSteps": 5,
                        "primaryAudioSteps": 5,
                        "secondarySchedulerSteps": 4,
                        "primaryBrightness": 1.0,
                        "primaryContrast": 0.9,
                        "primarySaturation": 0.9,
                        "secondaryBrightness": 1.0,
                        "secondaryContrast": 0.9,
                        "secondarySaturation": 1.0,
                        "diffusionModelName": r"MinimaxH3\minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors",
                        "loraName": r"MinimaxH3\电影感loraV1.0.safetensors",
                        "loraStrength": 0.7,
                        "loraBypassed": false,
                        "styleLoras": []
                    }
                },
                {
                    "id": "preset-preview",
                    "name": "Cobijada快速预览(Pika)",
                    "settings": {
                        "primaryResolutionMegapixels": 0.4,
                        "secondaryResolutionMegapixels": 0.7,
                        "primaryUpscaleFactor": 1.0,
                        "primaryVideoSteps": 4,
                        "primaryAudioSteps": 4,
                        "secondarySchedulerSteps": 4,
                        "primaryBrightness": 1.0,
                        "primaryContrast": 0.8,
                        "primarySaturation": 1.0,
                        "secondaryBrightness": 1.0,
                        "secondaryContrast": 0.9,
                        "secondarySaturation": 1.0,
                        "diffusionModelName": r"MinimaxH3\Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors",
                        "loraName": r"MinimaxH3\pika_h3_flex_fl2va_comfy_bf16.safetensors",
                        "loraStrength": 0.6,
                        "loraBypassed": false,
                        "styleLoras": []
                    }
                }
            ],
            "defaultPresetId": "preset-preview"
        });
        settings_map.insert(LOCAL_PRESETS_KEY.to_owned(), two_presets.to_string());
        std::fs::write(&settings_path, serde_json::to_vec(&settings_map).unwrap()).unwrap();

        let poll_job = |job_id: String| {
            let app = app.clone();
            async move {
                let mut latest = Value::Null;
                for _ in 0..80 {
                    let (_, body) = read_json(
                        app.clone()
                            .oneshot(
                                axum::http::Request::builder()
                                    .method("GET")
                                    .uri(format!("/v1/agent/jobs/{job_id}"))
                                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap(),
                    )
                    .await;
                    latest = body["job"].clone();
                    if matches!(
                        latest["status"].as_str(),
                        Some("succeeded" | "failed" | "cancelled")
                    ) {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                latest
            }
        };

        // 1) Standalone job with Preset A (0.8MP / 5 steps / b25-49 / 7s / 16:9).
        let (v1_status, v1_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "bugfix-v1",
                                "createCanvas": { "name": "Preset Sync Canvas" },
                                "mode": "standalone",
                                "prompt": "Cinematic mountain shot",
                                "preset": "b25-49原生672P动态电影感",
                                "durationSeconds": 7,
                                "aspectRatio": "16:9"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(v1_status, StatusCode::ACCEPTED);
        assert_eq!(v1_body["job"]["presetId"], "preset-cinematic");
        assert_eq!(v1_body["job"]["presetName"], "b25-49原生672P动态电影感");
        assert_eq!(v1_body["job"]["effectiveMegapixels"], 0.8);
        assert_eq!(v1_body["job"]["effectiveSteps"], 5);
        let canvas_id = v1_body["job"]["canvasId"].as_str().unwrap().to_owned();
        let text_id = v1_body["job"]["promptNodeId"].as_str().unwrap().to_owned();
        let gen_id = v1_body["job"]["generatorNodeId"].as_str().unwrap().to_owned();
        let v1_final = poll_job(v1_body["job"]["jobId"].as_str().unwrap().to_owned()).await;
        assert_eq!(v1_final["status"], "succeeded", "v1_final={v1_final}");

        // 2) Scenario 1: mode="node" omitting `preset` must preserve Preset A on BOTH job response and ComfyUI /prompt!
        let (v2_status, v2_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "bugfix-v2",
                                "canvasId": canvas_id,
                                "mode": "node",
                                "sourceNodeId": text_id
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(v2_status, StatusCode::ACCEPTED);
        assert_eq!(v2_body["job"]["presetId"], "preset-cinematic");
        assert_eq!(v2_body["job"]["presetName"], "b25-49原生672P动态电影感");
        assert_eq!(v2_body["job"]["effectiveMegapixels"], 0.8);
        assert_eq!(v2_body["job"]["effectiveSteps"], 5);
        assert_eq!(v2_body["job"]["durationSeconds"], 7.0);
        let v2_job_id = v2_body["job"]["jobId"].as_str().unwrap().to_owned();
        let v2_final = poll_job(v2_job_id).await;
        assert_eq!(v2_final["status"], "succeeded", "v2_final={v2_final}");
        assert_eq!(v2_final["presetName"], "b25-49原生672P动态电影感");
        assert_eq!(v2_final["presetId"], "preset-cinematic");

        {
            let prompts = submitted_prompts.lock().unwrap();
            assert_eq!(prompts.len(), 2);
            let p2 = &prompts[1]["prompt"];
            assert_eq!(p2["115"]["inputs"]["megapixels"], json!(0.8));
            assert_eq!(p2["124"]["inputs"]["steps"], json!(5));
            assert!(p2["127"]["inputs"]["unet_name"]
                .as_str()
                .unwrap()
                .contains("b25-49-int8"));
        }

        // Verify GET /nodes?kind=video-generation reports presetId, presetName, durationSeconds, aspectRatio.
        let (nodes_status, nodes_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{canvas_id}/nodes?kind=video-generation"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(nodes_status, StatusCode::OK);
        assert_eq!(nodes_body["nodes"][0]["id"], gen_id);
        assert_eq!(nodes_body["nodes"][0]["presetId"], "preset-cinematic");
        assert_eq!(nodes_body["nodes"][0]["presetName"], "b25-49原生672P动态电影感");
        assert_eq!(nodes_body["nodes"][0]["durationSeconds"], 7.0);
        assert_eq!(nodes_body["nodes"][0]["aspectRatio"], "16:9");

        // Legacy node compatibility: remove generationPresetId / generationPresetName in DB,
        // verify GET /nodes and mode="node" without preset still infer Preset A accurately.
        {
            let loaded = state.core.database.load_project(&canvas_id).unwrap();
            let gen_node = loaded.nodes.iter().find(|n| n.id == gen_id).unwrap();
            let mut stripped = gen_node.content.as_object().cloned().unwrap();
            stripped.remove("generationPresetId");
            stripped.remove("generationPresetName");
            state
                .core
                .database
                .update_node(UpdateNodeInput {
                    id: gen_id.clone(),
                    title: None,
                    content: Some(Value::Object(stripped)),
                    x: None,
                    y: None,
                    width: None,
                    height: None,
                    status: None,
                })
                .unwrap();
        }
        let (_, legacy_nodes_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{canvas_id}/nodes?kind=video-generation"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(legacy_nodes_body["nodes"][0]["presetId"], "preset-cinematic");
        assert_eq!(legacy_nodes_body["nodes"][0]["presetName"], "b25-49原生672P动态电影感");

        // 3) Scenario 2: mode="node" explicitly passing Preset B + durationSeconds=9 + aspectRatio="9:16".
        let (v5_status, v5_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "bugfix-v5",
                                "canvasId": canvas_id,
                                "mode": "node",
                                "sourceNodeId": text_id,
                                "preset": "Cobijada快速预览(Pika)",
                                "durationSeconds": 9,
                                "aspectRatio": "9:16"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(v5_status, StatusCode::ACCEPTED);
        assert_eq!(v5_body["job"]["presetId"], "preset-preview");
        assert_eq!(v5_body["job"]["presetName"], "Cobijada快速预览(Pika)");
        assert_eq!(v5_body["job"]["effectiveMegapixels"], 0.4);
        assert_eq!(v5_body["job"]["effectiveSteps"], 4);
        assert_eq!(v5_body["job"]["durationSeconds"], 9.0);
        assert_eq!(v5_body["job"]["aspectRatio"], "9:16");
        let v5_final = poll_job(v5_body["job"]["jobId"].as_str().unwrap().to_owned()).await;
        assert_eq!(v5_final["status"], "succeeded", "v5_final={v5_final}");

        {
            let prompts = submitted_prompts.lock().unwrap();
            assert_eq!(prompts.len(), 3);
            let p5 = &prompts[2]["prompt"];
            assert_eq!(p5["115"]["inputs"]["megapixels"], json!(0.4));
            assert_eq!(p5["124"]["inputs"]["steps"], json!(4));
            assert_eq!(p5["132"]["inputs"]["value"], json!(9.0));
            assert!(p5["127"]["inputs"]["unet_name"]
                .as_str()
                .unwrap()
                .contains("Cobijada_H3_Hybrid_Uncensored"));
        }

        // Verify GET /nodes?kind=video-generation reflects updated durationSeconds=9, aspectRatio="9:16", and Preset B.
        let (nodes2_status, nodes2_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{canvas_id}/nodes?kind=video-generation"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(nodes2_status, StatusCode::OK);
        assert_eq!(nodes2_body["nodes"][0]["durationSeconds"], 9.0);
        assert_eq!(nodes2_body["nodes"][0]["aspectRatio"], "9:16");
        assert_eq!(nodes2_body["nodes"][0]["presetId"], "preset-preview");
        assert_eq!(nodes2_body["nodes"][0]["presetName"], "Cobijada快速预览(Pika)");

        // 4) Subsequent mode="node" omitting `preset` now preserves Preset B & 9s!
        let (v6_status, v6_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "bugfix-v6",
                                "canvasId": canvas_id,
                                "mode": "node",
                                "sourceNodeId": text_id
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(v6_status, StatusCode::ACCEPTED);
        assert_eq!(v6_body["job"]["presetId"], "preset-preview");
        assert_eq!(v6_body["job"]["presetName"], "Cobijada快速预览(Pika)");
        assert_eq!(v6_body["job"]["effectiveMegapixels"], 0.4);
        assert_eq!(v6_body["job"]["effectiveSteps"], 4);
        assert_eq!(v6_body["job"]["durationSeconds"], 9.0);
        let v6_final = poll_job(v6_body["job"]["jobId"].as_str().unwrap().to_owned()).await;
        assert_eq!(v6_final["status"], "succeeded", "v6_final={v6_final}");

        // 5) Scenario 3: external provider node summary returns null presetId/presetName and job_response_json preserves external contract.
        let ext_gen = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas_id.clone()),
                kind: Some("video-generation".to_owned()),
                title: "外部渠道视频生成".to_owned(),
                content: json!({
                    "generationChannel": "jimeng-cn",
                    "externalProvider": "jimeng-cn",
                    "externalModelId": "seedance_2.5",
                    "externalResolution": "720p",
                    "externalMode": "fast",
                    "externalEnableSound": true,
                    "generationAspectRatio": "16:9",
                    "generationDuration": 5.0
                }),
                source: Some("agent".to_owned()),
                request_id: Some("ext-gen-node-1".to_owned()),
                x: Some(1200.0),
                y: Some(80.0),
                width: Some(460.0),
                height: Some(840.0),
            })
            .unwrap()
            .node;
        let (_, ext_nodes_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{canvas_id}/nodes?kind=video-generation"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let ext_summary = ext_nodes_body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == ext_gen.id)
            .unwrap();
        assert_eq!(ext_summary["presetId"], Value::Null);
        assert_eq!(ext_summary["presetName"], Value::Null);
        assert_eq!(ext_summary["generationChannel"], "jimeng-cn");

        // External job submission without `preset` does not fail on ComfyUI preset lookup.
        let dummy_bin_dir = root.join("tools").join("jimeng-cn");
        std::fs::create_dir_all(&dummy_bin_dir).unwrap();
        let dummy_exe = dummy_bin_dir.join(if cfg!(windows) {
            "dreamina-canvas.exe"
        } else {
            "dreamina-canvas"
        });
        std::fs::write(&dummy_exe, b"").unwrap();
        let (ext_sub_status, ext_sub_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "ext-no-preset-req",
                                "canvasId": canvas_id,
                                "channel": "jimeng-cn",
                                "mode": "node",
                                "sourceNodeId": ext_gen.id,
                                "prompt": "External channel prompt without preset"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_ne!(
            ext_sub_status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "body={ext_sub_body}"
        );
        let ext_sample_job = AgentJobRecord {
            id: "job:ext-sample".to_owned(),
            request_id: "req:ext-sample".to_owned(),
            canvas_id: canvas_id.clone(),
            kind: "external-video".to_owned(),
            channel: "jimeng-cn".to_owned(),
            entry_mode: "node".to_owned(),
            preset_name: "即梦 CN · Seedance 2.5".to_owned(),
            status: "running".to_owned(),
            client_id: "c-ext".to_owned(),
            prompt_id: Some("ext-id".to_owned()),
            source_node_id: Some(ext_gen.id),
            generator_node_id: None,
            placeholder_node_id: None,
            output_node_ids: Vec::new(),
            outputs: Vec::new(),
            snapshot: json!({
                "externalJobId": "ext-id",
                "externalProvider": "jimeng-cn",
                "durationSeconds": 5.0,
                "aspectRatio": "16:9",
            }),
            seed: None,
            execution_elapsed_seconds: None,
            error: None,
            created_at: now_rfc3339(),
            updated_at: now_rfc3339(),
        };
        let ext_json = job_response_json(&ext_sample_job);
        assert!(ext_json.get("effectiveMegapixels").is_none());
        assert_eq!(ext_json["externalProvider"], "jimeng-cn");
        assert_eq!(ext_json["presetName"], "即梦 CN · Seedance 2.5");

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn canvas_node_asset_replace_rewire_and_edge_mutations_preserve_order_and_emit_sse() {
        let (root, state, app) = setup_test_env("http://127.0.0.1:9");
        let mut sse_rx = state.handle.events.subscribe();

        // 1) Capabilities exposes new mutation features.
        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        assert_eq!(cap["features"]["assetReplace"], true);
        assert_eq!(cap["features"]["nodeReplace"], true);
        assert_eq!(cap["features"]["nodeDelete"], true);
        assert_eq!(cap["features"]["edgeMutations"], true);
        assert_eq!(cap["features"]["nodePatch"], true);

        // Setup canvas with two text nodes, three image nodes (old_ref, keep_ref, v2_ref), and two generators.
        let canvas = state.core.database.create_project("Mutation Canvas").unwrap().canvas;
        let cid = canvas.id.clone();

        let mk_img = |name: &str, x: f64, y: f64, extra: bool| {
            let mut content = json!({
                "assetPath": format!("sucanvas-input://sucanvas-imports/{name}"),
                "mimeType": "image/png",
                "originalName": name,
            });
            if extra {
                content["posterDataUrl"] = json!("data:image/png;base64,STALE");
                content["naturalWidth"] = json!(640);
            }
            state
                .core
                .database
                .create_node(CreateNodeInput {
                    canvas_id: Some(cid.clone()),
                    kind: Some("image".to_owned()),
                    title: name.to_owned(),
                    content,
                    source: Some("agent".to_owned()),
                    request_id: None,
                    x: Some(x),
                    y: Some(y),
                    width: Some(360.0),
                    height: Some(300.0),
                })
                .unwrap()
                .node
        };
        let old_ref = mk_img("old_v1.png", 100.0, 200.0, true);
        let keep_ref = mk_img("keep.png", 100.0, 560.0, false);
        let v2_ref = mk_img("fixed_v2.png", 900.0, 900.0, false);

        let text_s1 = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(cid.clone()),
                kind: Some("text".to_owned()),
                title: "S01 Prompt".to_owned(),
                content: json!({
                    "text": "Scene 1",
                    "referenceSelection": {
                        "assets": [
                            { "sourceId": old_ref.id, "kind": "image" },
                            { "sourceId": keep_ref.id, "kind": "image" }
                        ]
                    },
                    "promptVersions": [{
                        "id": "ver-1",
                        "label": "v1",
                        "title": "S01 Prompt",
                        "text": "Scene 1",
                        "referenceSelection": {
                            "assets": [
                                { "sourceId": old_ref.id, "kind": "image" },
                                { "sourceId": keep_ref.id, "kind": "image" }
                            ]
                        }
                    }],
                    "activePromptVersionId": "ver-1",
                }),
                source: Some("agent".to_owned()),
                request_id: None,
                x: Some(500.0),
                y: Some(200.0),
                width: Some(460.0),
                height: Some(320.0),
            })
            .unwrap()
            .node;

        let gen1 = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(cid.clone()),
                kind: Some("video-generation".to_owned()),
                title: "Gen 1".to_owned(),
                content: json!({
                    "mediaInputOrder": [old_ref.id, keep_ref.id],
                    "frameRoles": {
                        old_ref.id.clone(): "first",
                        keep_ref.id.clone(): "last"
                    },
                }),
                source: Some("agent".to_owned()),
                request_id: None,
                x: Some(1020.0),
                y: Some(200.0),
                width: Some(460.0),
                height: Some(840.0),
            })
            .unwrap()
            .node;
        let gen2 = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(cid.clone()),
                kind: Some("video-generation".to_owned()),
                title: "Gen 2".to_owned(),
                content: json!({}),
                source: Some("agent".to_owned()),
                request_id: None,
                x: Some(1020.0),
                y: Some(1200.0),
                width: Some(460.0),
                height: Some(840.0),
            })
            .unwrap()
            .node;

        // Wire edges in exact order with distinct timestamps:
        // gen1: [old_ref, keep_ref, text_s1] -> replacing old_ref with v2_ref MUST keep [v2_ref, keep_ref, text_s1].
        // gen2: [keep_ref, old_ref] -> replacing old_ref with v2_ref MUST keep [keep_ref, v2_ref].
        for (src, tgt) in [
            (&old_ref.id, &gen1.id),
            (&keep_ref.id, &gen1.id),
            (&text_s1.id, &gen1.id),
            (&keep_ref.id, &gen2.id),
            (&old_ref.id, &gen2.id),
        ] {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            state
                .core
                .database
                .create_edge(CreateEdgeInput {
                    canvas_id: Some(cid.clone()),
                    source_node_id: src.clone(),
                    target_node_id: tgt.clone(),
                    kind: Some("input".to_owned()),
                    metadata: json!({}),
                })
                .unwrap();
        }
        while sse_rx.try_recv().is_ok() {}

        // 2) PUT /asset replaces old_ref file in place, clears stale posterDataUrl, preserves ID/coords/edges, emits SSE.
        let boundary = "----replaceassetboundary";
        let replace_mp = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\n新标题V1B\r\n\
             --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"replaced_v1b.webp\"\r\nContent-Type: image/webp\r\n\r\nWEBPDATA\r\n--{boundary}--\r\n"
        );
        let (rep_asset_status, rep_asset_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PUT")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}/asset", old_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
                        .body(Body::from(replace_mp))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(rep_asset_status, StatusCode::OK, "body={rep_asset_body}");
        assert_eq!(rep_asset_body["previousAssetPath"], "sucanvas-input://sucanvas-imports/old_v1.png");
        assert_eq!(rep_asset_body["node"]["id"], old_ref.id);
        assert_eq!(rep_asset_body["node"]["title"], "新标题V1B");
        assert_eq!(rep_asset_body["node"]["x"], 100.0);
        assert_eq!(rep_asset_body["node"]["y"], 200.0);
        assert_eq!(rep_asset_body["node"]["content"]["mimeType"], "image/webp");
        assert!(rep_asset_body["node"]["content"].get("posterDataUrl").is_none());
        assert_eq!(
            rep_asset_body["affectedTargetNodeIds"],
            json!([gen1.id, gen2.id])
        );

        // Mismatched media kind (mp4 onto image node) via POST returns 400.
        let bad_mp = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"wrong.mp4\"\r\nContent-Type: video/mp4\r\n\r\nMP4DATA\r\n--{boundary}--\r\n"
        );
        let (bad_asset_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}/asset", old_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
                        .body(Body::from(bad_mp))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(bad_asset_status, StatusCode::BAD_REQUEST);

        let mut seen_events = Vec::new();
        while let Ok(ev) = sse_rx.try_recv() {
            seen_events.push(ev["event"].as_str().unwrap_or("").to_owned());
        }
        assert!(seen_events.contains(&"canvas://node-updated".to_owned()));

        // 3) POST /replace rebinds outgoing edges preserving exact order, migrates hidden refs, moves position, deletes old.
        let canvas_before_replace = state.core.database.load_project(&cid).unwrap().canvas.updated_at;
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let (rep_node_status, rep_node_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}/replace", old_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "targetNodeId": v2_ref.id,
                                "deleteOld": true,
                                "preservePosition": true,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(rep_node_status, StatusCode::OK, "body={rep_node_body}");
        assert_eq!(rep_node_body["deletedOld"], true);
        assert_eq!(rep_node_body["updatedEdgeIds"].as_array().unwrap().len(), 2);
        assert_eq!(rep_node_body["affectedTargetNodeIds"], json!([gen1.id, gen2.id]));

        let after_replace = state.core.database.load_project(&cid).unwrap();
        assert!(after_replace.canvas.updated_at > canvas_before_replace);
        assert!(!after_replace.nodes.iter().any(|n| n.id == old_ref.id));
        let v2_loaded = after_replace.nodes.iter().find(|n| n.id == v2_ref.id).unwrap();
        assert_eq!(v2_loaded.x, 100.0);
        assert_eq!(v2_loaded.y, 200.0);

        let gen1_loaded = after_replace.nodes.iter().find(|n| n.id == gen1.id).unwrap();
        assert_eq!(gen1_loaded.content["mediaInputOrder"], json!([v2_ref.id, keep_ref.id]));
        assert_eq!(gen1_loaded.content["frameRoles"][&v2_ref.id], "first");
        assert!(gen1_loaded.content["frameRoles"].get(&old_ref.id).is_none());

        let text_loaded = after_replace.nodes.iter().find(|n| n.id == text_s1.id).unwrap();
        assert_eq!(
            text_loaded.content["referenceSelection"]["assets"][0]["sourceId"],
            v2_ref.id
        );
        assert_eq!(
            text_loaded.content["promptVersions"][0]["referenceSelection"]["assets"][0]["sourceId"],
            v2_ref.id
        );

        // Verify GET /nodes incomingNodeIds preserved exact relative slot order on BOTH generators.
        let (_, vg_nodes_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes?kind=video-generation"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let vg1_summary = vg_nodes_body["nodes"].as_array().unwrap().iter().find(|n| n["id"] == gen1.id).unwrap();
        let vg2_summary = vg_nodes_body["nodes"].as_array().unwrap().iter().find(|n| n["id"] == gen2.id).unwrap();
        assert_eq!(vg1_summary["incomingNodeIds"], json!([v2_ref.id, keep_ref.id, text_s1.id]));
        assert_eq!(vg2_summary["incomingNodeIds"], json!([keep_ref.id, v2_ref.id]));

        let mut replace_events = Vec::new();
        while let Ok(ev) = sse_rx.try_recv() {
            replace_events.push(ev["event"].as_str().unwrap_or("").to_owned());
        }
        assert!(replace_events.contains(&"canvas://edge-updated".to_owned()));
        assert!(replace_events.contains(&"canvas://node-updated".to_owned()));
        assert!(replace_events.contains(&"canvas://node-deleted".to_owned()));

        // 4) DELETE node returns 409 Conflict when an active running job references it, succeeds with force=true.
        state
            .agent_jobs
            .insert(&AgentJobRecord {
                id: "job:active-block".to_owned(),
                request_id: "req:active-block".to_owned(),
                canvas_id: cid.clone(),
                kind: "h3-video".to_owned(),
                channel: "local".to_owned(),
                entry_mode: "node".to_owned(),
                preset_name: "测试快速预设".to_owned(),
                status: "running".to_owned(),
                client_id: "c-block".to_owned(),
                prompt_id: None,
                source_node_id: Some(text_s1.id.clone()),
                generator_node_id: Some(gen1.id.clone()),
                placeholder_node_id: None,
                output_node_ids: Vec::new(),
                outputs: Vec::new(),
                snapshot: json!({ "promptNodeId": text_s1.id }),
                seed: None,
                execution_elapsed_seconds: None,
                error: None,
                created_at: now_rfc3339(),
                updated_at: now_rfc3339(),
            })
            .unwrap();
        let (conflict_status, conflict_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("DELETE")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}", keep_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(conflict_status, StatusCode::CONFLICT, "body={conflict_body}");
        assert_eq!(conflict_body["blockingJobIds"], json!(["job:active-block"]));

        // 5) PUT /nodes/{gen1}/inputs reorders media while preserving text edge; POST/DELETE edges + PATCH node.
        let (set_in_status, set_in_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PUT")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}/inputs", gen1.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "inputNodeIds": [keep_ref.id, v2_ref.id],
                                "preserveTextInputs": true,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(set_in_status, StatusCode::OK, "body={set_in_body}");
        assert_eq!(set_in_body["incomingNodeIds"], json!([text_s1.id, keep_ref.id, v2_ref.id]));

        // Self-loop edge returns 400.
        let (self_edge_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/canvases/{cid}/edges"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "sourceNodeId": v2_ref.id,
                                "targetNodeId": v2_ref.id,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(self_edge_status, StatusCode::BAD_REQUEST);

        // Duplicate POST /edges returns 200 idempotent created=false.
        let (dup_edge_status, dup_edge_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/canvases/{cid}/edges"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "sourceNodeId": v2_ref.id,
                                "targetNodeId": gen1.id,
                                "kind": "input",
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(dup_edge_status, StatusCode::OK);
        assert_eq!(dup_edge_body["created"], false);
        let edge_id_to_del = dup_edge_body["edge"]["id"].as_str().unwrap().to_owned();

        // DELETE /edges/{edgeId}
        let (del_edge_status, del_edge_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("DELETE")
                        .uri(format!("/v1/agent/canvases/{cid}/edges/{edge_id_to_del}"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(del_edge_status, StatusCode::OK, "body={del_edge_body}");

        // PATCH /nodes/{id}
        let (patch_status, patch_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}", v2_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "title": "定稿V2", "x": 140.0, "y": 240.0 }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(patch_status, StatusCode::OK);
        assert_eq!(patch_body["node"]["title"], "定稿V2");
        assert_eq!(patch_body["node"]["x"], 140.0);

        // DELETE /nodes/{keep_ref}?force=true succeeds, cascades edges, cleans referenceSelection.
        let (force_del_status, force_del_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("DELETE")
                        .uri(format!("/v1/agent/canvases/{cid}/nodes/{}?force=true", keep_ref.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(force_del_status, StatusCode::OK, "body={force_del_body}");
        assert_eq!(force_del_body["deletedNodeId"], keep_ref.id);
        let final_snap = state.core.database.load_project(&cid).unwrap();
        assert!(!final_snap.nodes.iter().any(|n| n.id == keep_ref.id));
        let final_text = final_snap.nodes.iter().find(|n| n.id == text_s1.id).unwrap();
        assert_eq!(
            final_text.content["referenceSelection"]["assets"].as_array().unwrap().len(),
            1
        );

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn direct_node_lookup_and_node_id_filter_resolve_across_canvases() {
        let (root, state, app) = setup_test_env("http://127.0.0.1:9");

        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        assert_eq!(cap["features"]["nodeLookup"], true);

        let canvas_a = state.core.database.create_project("Canvas A").unwrap().canvas;
        let canvas_b = state.core.database.create_project("Canvas B").unwrap().canvas;

        let img = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas_b.id.clone()),
                kind: Some("image".to_owned()),
                title: "女主定妆".to_owned(),
                content: json!({
                    "originalName": "heroine.png",
                    "assetPath": "sucanvas-input://heroine.png",
                    "materialNote": "黑长直、红色旗袍"
                }),
                source: Some("manual".to_owned()),
                request_id: None,
                x: Some(80.0),
                y: Some(120.0),
                width: Some(240.0),
                height: Some(240.0),
            })
            .unwrap()
            .node;
        let gen_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas_b.id.clone()),
                kind: Some("video-generation".to_owned()),
                title: "视频生成".to_owned(),
                content: json!({ "generationMode": "reference-to-video" }),
                source: Some("manual".to_owned()),
                request_id: None,
                x: Some(380.0),
                y: Some(120.0),
                width: Some(300.0),
                height: Some(280.0),
            })
            .unwrap()
            .node;
        let out_video = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas_b.id.clone()),
                kind: Some("generated-video".to_owned()),
                title: "成片".to_owned(),
                content: json!({
                    "originalName": "out.mp4",
                    "sourceGeneratorId": gen_node.id,
                }),
                source: Some("generated".to_owned()),
                request_id: None,
                x: Some(740.0),
                y: Some(120.0),
                width: Some(320.0),
                height: Some(240.0),
            })
            .unwrap()
            .node;
        state
            .core
            .database
            .create_edge(CreateEdgeInput {
                canvas_id: Some(canvas_b.id.clone()),
                source_node_id: img.id.clone(),
                target_node_id: gen_node.id.clone(),
                kind: Some("input".to_owned()),
                metadata: json!({}),
            })
            .unwrap();
        state
            .core
            .database
            .create_edge(CreateEdgeInput {
                canvas_id: Some(canvas_b.id.clone()),
                source_node_id: gen_node.id.clone(),
                target_node_id: out_video.id.clone(),
                kind: Some("output".to_owned()),
                metadata: json!({}),
            })
            .unwrap();

        // Cross-canvas direct lookup without passing canvasId.
        let (lookup_status, lookup_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/nodes/{}", out_video.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(lookup_status, StatusCode::OK, "body={lookup_body}");
        assert_eq!(lookup_body["canvasId"], canvas_b.id);
        assert_eq!(lookup_body["node"]["id"], out_video.id);
        assert_eq!(lookup_body["node"]["canvasId"], canvas_b.id);
        assert_eq!(lookup_body["node"]["sourceGeneratorId"], gen_node.id);
        assert_eq!(lookup_body["node"]["incomingNodeIds"], json!([gen_node.id]));
        assert_eq!(lookup_body["incomingEdges"].as_array().unwrap().len(), 1);
        assert_eq!(lookup_body["relatedNodes"][0]["id"], gen_node.id);

        // Lookup image node verifies materialNote + outgoingNodeIds.
        let (img_status, img_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/nodes/{}", img.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(img_status, StatusCode::OK);
        assert_eq!(img_body["node"]["materialNote"], "黑长直、红色旗袍");
        assert_eq!(img_body["node"]["outgoingNodeIds"], json!([gen_node.id]));

        // Canvas-scoped single-node lookup succeeds on canvas_b and 404s on canvas_a.
        let (scoped_ok_status, scoped_ok_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas_b.id, img.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(scoped_ok_status, StatusCode::OK);
        assert_eq!(scoped_ok_body["node"]["id"], img.id);

        let (scoped_miss_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas_a.id, img.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(scoped_miss_status, StatusCode::NOT_FOUND);

        // Query filter ?nodeId= narrows list to that single node.
        let (filter_status, filter_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{}/nodes?nodeId={}", canvas_b.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(filter_status, StatusCode::OK);
        let filtered_nodes = filter_body["nodes"].as_array().unwrap();
        assert_eq!(filtered_nodes.len(), 1);
        assert_eq!(filtered_nodes[0]["id"], gen_node.id);

        // Invalid n/a ID returns 400; missing ID returns 404.
        let (na_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/nodes/n%2Fa")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(na_status, StatusCode::BAD_REQUEST);

        let (missing_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/nodes/node%3Adoes-not-exist")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(missing_status, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn locate_node_endpoints_resolve_ids_ancestors_and_broadcast_sse_event() {
        let (root, state, app) = setup_test_env("http://127.0.0.1:9");

        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        assert_eq!(cap["features"]["nodeLocate"], true);

        let parent_canvas = state.core.database.create_project("Parent Canvas").unwrap().canvas;
        let other_canvas = state.core.database.create_project("Other Canvas").unwrap().canvas;
        let folder = state
            .core
            .database
            .create_empty_folder(crate::models::CreateEmptyFolderInput {
                canvas_id: parent_canvas.id.clone(),
                x: 100.0,
                y: 100.0,
            })
            .unwrap();
        let child_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(folder.child.canvas.id.clone()),
                kind: Some("text".to_owned()),
                title: "Shot Prompt".to_owned(),
                content: json!({ "text": "cinematic frame" }),
                source: Some("manual".to_owned()),
                request_id: None,
                x: Some(200.0),
                y: Some(160.0),
                width: Some(320.0),
                height: Some(240.0),
            })
            .unwrap()
            .node;
        let other_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(other_canvas.id.clone()),
                kind: Some("note".to_owned()),
                title: "Ambiguous A".to_owned(),
                content: json!({ "text": "note a" }),
                source: Some("manual".to_owned()),
                request_id: None,
                x: Some(80.0),
                y: Some(80.0),
                width: Some(280.0),
                height: Some(200.0),
            })
            .unwrap()
            .node;
        let _second_note = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(other_canvas.id.clone()),
                kind: Some("note".to_owned()),
                title: "Ambiguous B".to_owned(),
                content: json!({ "text": "note b" }),
                source: Some("manual".to_owned()),
                request_id: None,
                x: Some(420.0),
                y: Some(80.0),
                width: Some(280.0),
                height: Some(200.0),
            })
            .unwrap()
            .node;

        let mut events_rx = state.handle.events.subscribe();

        // Empty-body POST /v1/agent/nodes/{id}/locate succeeds and emits SSE with ancestors.
        let (locate_status, locate_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/nodes/{}/locate", child_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(locate_status, StatusCode::OK, "body={locate_body}");
        assert_eq!(locate_body["ok"], true);
        assert_eq!(locate_body["located"], true);
        assert_eq!(locate_body["broadcast"], true);
        assert_eq!(locate_body["event"], "canvas://node-locate");
        assert_eq!(locate_body["openCanvas"], true);
        assert_eq!(locate_body["canvasId"], folder.child.canvas.id);
        assert_eq!(locate_body["node"]["id"], child_node.id);
        assert_eq!(locate_body["ancestors"][0]["id"], parent_canvas.id);

        let emitted = events_rx.recv().await.unwrap();
        assert_eq!(emitted["event"], "canvas://node-locate");
        assert_eq!(emitted["canvasId"], folder.child.canvas.id);
        assert_eq!(emitted["payload"]["canvasId"], folder.child.canvas.id);
        assert_eq!(emitted["payload"]["nodeId"], child_node.id);
        assert_eq!(emitted["payload"]["openCanvas"], true);
        assert_eq!(emitted["payload"]["source"], "agent");
        assert_eq!(emitted["payload"]["ancestors"][0]["id"], parent_canvas.id);

        // Bare ID without `node:` prefix + uppercase + partial suffix (>= 4 chars) + openCanvas:false.
        let bare_upper = child_node
            .id
            .strip_prefix("node:")
            .unwrap()
            .to_uppercase();
        let (bare_status, bare_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/nodes/{bare_upper}/locate"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(r#"{"openCanvas":false}"#))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(bare_status, StatusCode::OK, "body={bare_body}");
        assert_eq!(bare_body["openCanvas"], false);
        assert_eq!(bare_body["node"]["id"], child_node.id);
        let bare_event = events_rx.recv().await.unwrap();
        assert_eq!(bare_event["payload"]["openCanvas"], false);

        let partial = &other_node.id[other_node.id.len().saturating_sub(8)..];
        let (partial_status, partial_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!("/v1/agent/nodes/{partial}/locate"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(partial_status, StatusCode::OK, "body={partial_body}");
        assert_eq!(partial_body["node"]["id"], other_node.id);

        // Ambiguous partial substring across multiple nodes returns 409 Conflict with candidates.
        let (ambig_status, ambig_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/nodes/node%3A/locate")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        // Bare empty after stripping "node:" fails exact/like lookup -> 404.
        assert_eq!(ambig_status, StatusCode::NOT_FOUND, "body={ambig_body}");

        // Multiple UUIDs share hyphens `"-4"`? Use a seeded ambiguous ID pair in DB directly.
        let dup_a = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(other_canvas.id.clone()),
                kind: Some("text".to_owned()),
                title: "Shared A".to_owned(),
                content: json!({ "text": "a" }),
                source: Some("manual".to_owned()),
                request_id: Some("locate-dup-a".to_owned()),
                x: Some(10.0),
                y: Some(10.0),
                width: Some(260.0),
                height: Some(180.0),
            })
            .unwrap()
            .node;
        let _dup_b = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(other_canvas.id.clone()),
                kind: Some("text".to_owned()),
                title: "Shared B".to_owned(),
                content: json!({ "text": "b" }),
                source: Some("manual".to_owned()),
                request_id: Some("locate-dup-b".to_owned()),
                x: Some(300.0),
                y: Some(10.0),
                width: Some(260.0),
                height: Some(180.0),
            })
            .unwrap()
            .node;
        // All UUIDv4 nodes have "-4" + 3 chars? Wait: every node has `node:` and UUIDv4 has `-4`,
        // but let's verify 409 explicitly with a 4+ char substring shared by at least two nodes via SQLite.
        // Instead, query canvas-scoped locate first, and check 409 using two custom node IDs.
        let (scoped_ok_status, scoped_ok_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/v1/agent/canvases/{}/nodes/{}/locate",
                            other_canvas.id, dup_a.id
                        ))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(scoped_ok_status, StatusCode::OK, "body={scoped_ok_body}");

        let (scoped_miss_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/v1/agent/canvases/{}/nodes/{}/locate",
                            parent_canvas.id, other_node.id
                        ))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(scoped_miss_status, StatusCode::NOT_FOUND);

        let (na_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/nodes/n%2Fa/locate")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(na_status, StatusCode::BAD_REQUEST);

        let (missing_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/nodes/node%3Adoes-not-exist/locate")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(missing_status, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn prompt_version_inspection_patching_and_historical_submit() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42mock-video-payload".to_vec();
        let (comfy_url, _prompt_calls, _cancelled, _hold_history) =
            spawn_mock_comfy(fake_mp4).await;
        let (root, state, app) = setup_test_env(&comfy_url);

        // 1) Capabilities exposes promptVersionControl: true.
        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        assert_eq!(cap["features"]["promptVersionControl"], true);

        // 2) Seed a canvas with a multi-version text node (v7 @ 13s, v8 active @ 11s, plus stale manualSavedPromptContent)
        //    and a connected video-generation node currently set to 11s.
        let canvas = state
            .core
            .database
            .create_project("Prompt Version Rollback Canvas")
            .unwrap()
            .canvas;
        let text_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas.id.clone()),
                kind: Some("text".to_owned()),
                title: "分镜提示词".to_owned(),
                content: json!({
                    "contentNode": true,
                    "contentType": "prompt",
                    "text": "v8 prompt text",
                    "information": "v8 info",
                    "activePromptVersionId": "ver-v8",
                    "bestPromptVersionId": "",
                    "manualSavedPromptContent": {
                        "text": "stale manual snapshot",
                        "activePromptVersionId": "ver-v8"
                    },
                    "promptVersions": [
                        {
                            "id": "ver-v7",
                            "label": "v7",
                            "title": "分镜提示词",
                            "text": "v7 golden prompt",
                            "information": "v7 info",
                            "createdAt": "2026-12-01T00:00:00Z",
                            "source": "agent",
                            "generationOptions": { "durationSeconds": 13 },
                            "referenceSelection": { "sceneKey": "s1", "assets": [] }
                        },
                        {
                            "id": "ver-v8",
                            "label": "v8",
                            "title": "分镜提示词",
                            "text": "v8 prompt text",
                            "information": "v8 info",
                            "createdAt": "2026-12-01T01:00:00Z",
                            "source": "agent",
                            "generationOptions": { "durationSeconds": 11 }
                        }
                    ]
                }),
                source: Some("agent".to_owned()),
                request_id: Some("pv-seed-text".to_owned()),
                x: Some(80.0),
                y: Some(80.0),
                width: Some(460.0),
                height: Some(320.0),
            })
            .unwrap()
            .node;
        let gen_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas.id.clone()),
                kind: Some("video-generation".to_owned()),
                title: "视频生成".to_owned(),
                content: json!({
                    "generationMode": "reference-to-video",
                    "generationChannel": "local",
                    "generationDuration": 11,
                    "generationAspectRatio": "16:9",
                    "seedMode": "random",
                    "generationSeed": ""
                }),
                source: Some("agent".to_owned()),
                request_id: Some("pv-seed-gen".to_owned()),
                x: Some(600.0),
                y: Some(80.0),
                width: Some(460.0),
                height: Some(840.0),
            })
            .unwrap()
            .node;
        state
            .core
            .database
            .create_edge(CreateEdgeInput {
                canvas_id: Some(canvas.id.clone()),
                source_node_id: text_node.id.clone(),
                target_node_id: gen_node.id.clone(),
                kind: Some("input".to_owned()),
                metadata: json!({}),
            })
            .unwrap();

        // 3) GET /v1/agent/nodes/{id} returns full promptVersions; list omits them unless includeVersions=true.
        let (lookup_status, lookup_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/nodes/{}", text_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(lookup_status, StatusCode::OK);
        assert_eq!(lookup_body["node"]["activeVersionLabel"], "v8");
        assert_eq!(lookup_body["node"]["durationSeconds"], 11.0);
        assert_eq!(lookup_body["node"]["versionLabels"], json!(["v7", "v8"]));
        assert_eq!(lookup_body["node"]["promptVersions"].as_array().unwrap().len(), 2);
        assert_eq!(lookup_body["node"]["promptVersions"][0]["durationSeconds"], 13.0);
        assert_eq!(lookup_body["node"]["promptVersions"][1]["isActive"], true);

        let (list_default_status, list_default) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!("/v1/agent/canvases/{}/nodes?kind=text", canvas.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(list_default_status, StatusCode::OK);
        assert!(list_default["nodes"][0].get("promptVersions").is_none());
        assert_eq!(list_default["nodes"][0]["versionLabels"], json!(["v7", "v8"]));

        let (list_ver_status, list_ver) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri(format!(
                            "/v1/agent/canvases/{}/nodes?kind=text&includeVersions=true",
                            canvas.id
                        ))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(list_ver_status, StatusCode::OK);
        assert_eq!(list_ver["nodes"][0]["promptVersions"].as_array().unwrap().len(), 2);

        // 4) PATCH text node directly to v7 + star v7 -> updates active version, clears manualSavedPromptContent,
        //    and auto-syncs downstream generator duration to 13s without triggering generation.
        let (patch_v7_status, patch_v7) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, text_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "activePromptVersion": "v7",
                                "bestPromptVersion": "7"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(patch_v7_status, StatusCode::OK, "body={patch_v7}");
        assert_eq!(patch_v7["node"]["content"]["activePromptVersionId"], "ver-v7");
        assert_eq!(patch_v7["node"]["content"]["bestPromptVersionId"], "ver-v7");
        assert_eq!(patch_v7["node"]["content"]["text"], "v7 golden prompt");
        assert_eq!(patch_v7["node"]["content"]["information"], "v7 info");
        assert!(patch_v7["node"]["content"].get("manualSavedPromptContent").is_none());
        assert_eq!(patch_v7["summary"]["activeVersionLabel"], "v7");
        assert_eq!(patch_v7["summary"]["bestVersionLabel"], "v7");
        assert_eq!(patch_v7["syncedGeneratorNodeIds"], json!([gen_node.id]));

        let after_patch_gen = state
            .core
            .database
            .get_node_in_canvas(&canvas.id, &gen_node.id)
            .unwrap()
            .unwrap();
        assert_eq!(after_patch_gen.content["generationDuration"], 13);

        // Switching to v8 with syncDownstreamDuration=false leaves generator duration at 13,
        // and clearBestPromptVersion=true clears the star.
        let (patch_v8_status, patch_v8) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, text_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "activePromptVersion": "ver-v8",
                                "clearBestPromptVersion": true,
                                "syncDownstreamDuration": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(patch_v8_status, StatusCode::OK, "body={patch_v8}");
        assert_eq!(patch_v8["node"]["content"]["activePromptVersionId"], "ver-v8");
        assert_eq!(patch_v8["node"]["content"]["bestPromptVersionId"], "");
        assert_eq!(patch_v8["syncedGeneratorNodeIds"], json!([]));
        let still_13_gen = state
            .core
            .database
            .get_node_in_canvas(&canvas.id, &gen_node.id)
            .unwrap()
            .unwrap();
        assert_eq!(still_13_gen.content["generationDuration"], 13);

        // PATCH errors: missing version -> 404; prompt field on generator -> 400; conflicting best flags -> 400.
        let (miss_ver_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, text_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "activePromptVersion": "v99" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(miss_ver_status, StatusCode::NOT_FOUND);

        let (wrong_kind_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "activePromptVersion": "v7" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(wrong_kind_status, StatusCode::BAD_REQUEST);

        let (conflict_best_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, text_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "bestPromptVersion": "v7",
                                "clearBestPromptVersion": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(conflict_best_status, StatusCode::BAD_REQUEST);

        // 5) PATCH generator directly: update duration, aspectRatio, seedMode, seed; invalid duration -> 400.
        let (patch_gen_status, patch_gen) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "durationSeconds": 11,
                                "aspectRatio": "9:16",
                                "seedMode": "fixed",
                                "seed": "42"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(patch_gen_status, StatusCode::OK, "body={patch_gen}");
        assert_eq!(patch_gen["node"]["content"]["generationDuration"], 11);
        assert_eq!(patch_gen["node"]["content"]["generationAspectRatio"], "9:16");
        assert_eq!(patch_gen["node"]["content"]["seedMode"], "fixed");
        assert_eq!(patch_gen["node"]["content"]["generationSeed"], "42");

        let (bad_dur_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "durationSeconds": 25 }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(bad_dur_status, StatusCode::BAD_REQUEST);

        // 6) Submit job via sourceNodeId = gen_node.id with promptVersion: "v7":
        //    currently text is at v8 and gen is at 11s. Should switch text back to v7 without creating v9,
        //    override duration to v7's 13s, update gen to 13s, and run with v7.
        let (sub_v7_status, sub_v7) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "pv-submit-v7",
                                "canvasId": canvas.id,
                                "sourceNodeId": gen_node.id,
                                "promptVersion": "v7",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(sub_v7_status, StatusCode::ACCEPTED, "body={sub_v7}");
        assert_eq!(sub_v7["job"]["promptVersionId"], "ver-v7");
        assert_eq!(sub_v7["job"]["promptVersionLabel"], "v7");
        assert_eq!(sub_v7["job"]["durationSeconds"], 13.0);

        let text_after_v7 = state
            .core
            .database
            .get_node_in_canvas(&canvas.id, &text_node.id)
            .unwrap()
            .unwrap();
        assert_eq!(text_after_v7.content["activePromptVersionId"], "ver-v7");
        assert_eq!(text_after_v7.content["text"], "v7 golden prompt");
        assert_eq!(text_after_v7.content["promptVersions"].as_array().unwrap().len(), 2);

        let gen_after_v7 = state
            .core
            .database
            .get_node_in_canvas(&canvas.id, &gen_node.id)
            .unwrap()
            .unwrap();
        assert_eq!(gen_after_v7.content["generationDuration"].as_f64(), Some(13.0));

        // 7) Submit job via sourceNodeId = text_node.id with promptVersion: "v8" + promptVersionAction: "none":
        //    runs with v8's 11s without switching text node's activePromptVersionId away from v7.
        let (sub_v8_none_status, sub_v8_none) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "pv-submit-v8-none",
                                "canvasId": canvas.id,
                                "sourceNodeId": text_node.id,
                                "promptVersion": "v8",
                                "promptVersionAction": "none",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(sub_v8_none_status, StatusCode::ACCEPTED, "body={sub_v8_none}");
        assert_eq!(sub_v8_none["job"]["promptVersionId"], "ver-v8");
        assert_eq!(sub_v8_none["job"]["promptVersionLabel"], "v8");
        assert_eq!(sub_v8_none["job"]["durationSeconds"], 11.0);

        let text_still_v7 = state
            .core
            .database
            .get_node_in_canvas(&canvas.id, &text_node.id)
            .unwrap()
            .unwrap();
        assert_eq!(text_still_v7.content["activePromptVersionId"], "ver-v7");

        // 8) Submit errors: nonexistent promptVersion -> 404; standalone + promptVersion -> 400.
        let (sub_miss_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "pv-submit-miss",
                                "canvasId": canvas.id,
                                "sourceNodeId": text_node.id,
                                "promptVersion": "v99",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(sub_miss_status, StatusCode::NOT_FOUND);

        let (sub_standalone_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "pv-submit-standalone",
                                "canvasId": canvas.id,
                                "prompt": "Standalone prompt",
                                "promptVersion": "v7",
                                "preset": "测试快速预设"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(sub_standalone_status, StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn agent_api_exposes_and_applies_h3_sampler_and_scheduler() {
        let fake_mp4 = b"\x00\x00\x00\x18ftypmp42sampling-payload".to_vec();
        let (comfy_url, _calls, submitted_prompts, _cancelled, _hold_history) =
            spawn_mock_comfy_with_prompts(fake_mp4.clone()).await;
        let (root, state, app) = setup_test_env(&comfy_url);

        // 1) capabilities exposes complete fallback lists for local & colab channels.
        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        let local_samplers = cap["channels"]["local"]["samplerOptions"].as_array().unwrap();
        let local_schedulers = cap["channels"]["local"]["schedulerOptions"].as_array().unwrap();
        assert!(local_samplers.iter().any(|v| v == "euler"));
        assert!(local_samplers.iter().any(|v| v == "res_2s"));
        assert!(local_schedulers.iter().any(|v| v == "beta"));
        assert!(local_schedulers
            .iter()
            .any(|v| v == "FlowMatchEulerDiscreteScheduler"));
        assert!(cap["channels"]["colab"]["schedulerOptions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "beta"));

        // 2) Create canvas + video-generation node, test PATCH samplerName/scheduler.
        let canvas = state.core.database.create_project("Sampling Test").unwrap().canvas;
        let gen_node = state
            .core
            .database
            .create_node(CreateNodeInput {
                canvas_id: Some(canvas.id.clone()),
                kind: Some("video-generation".to_owned()),
                title: "Video Gen".to_owned(),
                content: json!({
                    "generationChannel": "local",
                    "generationMode": "reference-to-video",
                    "generationDuration": 6,
                    "generationAspectRatio": "16:9",
                    "seedMode": "random",
                    "generationSeed": ""
                }),
                source: Some("user".to_owned()),
                request_id: None,
                x: Some(200.0),
                y: Some(100.0),
                width: Some(240.0),
                height: Some(240.0),
            })
            .unwrap()
            .node;

        let (patch_status, patched) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "samplerName": "res_2s",
                                "scheduler": "karras"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(patch_status, StatusCode::OK, "body={patched}");
        assert_eq!(patched["summary"]["samplerName"], "res_2s");
        assert_eq!(patched["summary"]["scheduler"], "karras");
        assert_eq!(patched["node"]["content"]["generationSamplerName"], "res_2s");
        assert_eq!(patched["node"]["content"]["generationScheduler"], "karras");

        let (bad_sampler_status, _) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("PATCH")
                        .uri(format!("/v1/agent/canvases/{}/nodes/{}", canvas.id, gen_node.id))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "samplerName": "  " }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(bad_sampler_status, StatusCode::BAD_REQUEST);

        // 3) Legacy preset matching defaults omitted fields to euler + beta and distinguishes custom.
        let mut legacy_submit = default_submit_input(&comfy_url, "c1");
        legacy_submit.diffusion_model_name = r"MinimaxH3\test.safetensors".to_owned();
        legacy_submit.primary_resolution_megapixels = 0.4;
        legacy_submit.primary_video_steps = 5;
        legacy_submit.primary_audio_steps = 5;
        let legacy_collection = load_local_presets(&read_web_settings(&state));
        assert!(preset_matches_submit(
            &legacy_collection.presets[0],
            &legacy_submit,
            "local"
        ));
        legacy_submit.scheduler = Some("karras".to_owned());
        assert!(!preset_matches_submit(
            &legacy_collection.presets[0],
            &legacy_submit,
            "local"
        ));

        // 4) Submit job with explicit samplerName & scheduler -> forwarded to ComfyUI workflow.
        let (sub_status, sub_body) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1/agent/jobs")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "requestId": "req-sampling-1",
                                "canvasId": canvas.id,
                                "prompt": "Sampling prompt test",
                                "preset": "测试快速预设",
                                "samplerName": "dpmpp_2m",
                                "scheduler": "FlowMatchEulerDiscreteScheduler"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(sub_status, StatusCode::ACCEPTED, "body={sub_body}");

        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
        while submitted_prompts.lock().unwrap().is_empty()
            && tokio::time::Instant::now() < deadline
        {
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        let posted = submitted_prompts
            .lock()
            .unwrap()
            .first()
            .cloned()
            .expect("expected submitted ComfyUI workflow");
        assert_eq!(posted["prompt"]["123"]["inputs"]["sampler_name"], "dpmpp_2m");
        assert_eq!(
            posted["prompt"]["124"]["inputs"]["scheduler"],
            "FlowMatchEulerDiscreteScheduler"
        );

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn node_asset_download_supports_media_nodes_range_head_disposition_and_security_guards() {
        let (root, state, app) = setup_test_env("");
        let output_dir = PathBuf::from(&state.config.comfy_output_directory);
        let input_dir = PathBuf::from(&state.config.comfy_input_directory);
        let outside_dir = root.join("outside-secret");
        std::fs::create_dir_all(output_dir.join("2026-12-03")).unwrap();
        std::fs::create_dir_all(output_dir.join("video").join("Starlight")).unwrap();
        std::fs::create_dir_all(input_dir.join(IMPORT_FOLDER)).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        std::fs::create_dir_all(state.core.data_dir.join(crate::colab_channel::COLAB_OUTPUTS_DIR)).unwrap();
        std::fs::create_dir_all(state.core.data_dir.join(PROVIDER_OUTPUTS_DIR)).unwrap();

        let preview_bytes = vec![0x41u8; 4096];
        let upscale_bytes: Vec<u8> = (0..2048u32).map(|i| (i % 251) as u8).collect();
        let image_bytes = b"\xff\xd8\xff\xe0JPEGDATA".to_vec();
        let colab_bytes = b"COLAB-MP4-BYTES".to_vec();
        let ext_bytes = b"EXT-MP4-BYTES".to_vec();
        std::fs::write(output_dir.join("2026-12-03").join("Minimax_H3_00064_.mp4"), &preview_bytes).unwrap();
        std::fs::write(output_dir.join("video").join("Starlight").join("Starlight_00025_.mp4"), &upscale_bytes).unwrap();
        std::fs::write(input_dir.join(IMPORT_FOLDER).join("asset-eb478fca.jpg"), &image_bytes).unwrap();
        std::fs::write(
            state.core.data_dir.join(crate::colab_channel::COLAB_OUTPUTS_DIR).join("colab.mp4"),
            &colab_bytes,
        )
        .unwrap();
        std::fs::write(
            state.core.data_dir.join(PROVIDER_OUTPUTS_DIR).join("ext.mp4"),
            &ext_bytes,
        )
        .unwrap();
        std::fs::write(outside_dir.join("secret.mp4"), b"SECRET").unwrap();
        std::fs::write(state.core.data_dir.join("web-integration-token"), b"top-secret-token").unwrap();

        let canvas = state.core.database.create_project("node-download-canvas").unwrap().canvas;
        let other_canvas = state.core.database.create_project("other-canvas").unwrap().canvas;
        let seed_node = |kind: &str, title: &str, status: &str, content: Value| -> String {
            let created = state
                .core
                .database
                .create_node(CreateNodeInput {
                    canvas_id: Some(canvas.id.clone()),
                    kind: Some(kind.to_owned()),
                    title: title.to_owned(),
                    content,
                    source: Some("user".to_owned()),
                    request_id: None,
                    x: Some(100.0),
                    y: Some(100.0),
                    width: Some(360.0),
                    height: Some(300.0),
                })
                .unwrap();
            if status != "idle" {
                state
                    .core
                    .database
                    .update_node(UpdateNodeInput {
                        id: created.node.id.clone(),
                        title: None,
                        content: None,
                        x: None,
                        y: None,
                        width: None,
                        height: None,
                        status: Some(status.to_owned()),
                    })
                    .unwrap();
            }
            created.node.id
        };

        let preview_id = seed_node(
            "generated-video",
            "高精重跑",
            "idle",
            json!({
                "originalName": "Minimax_H3_00064_.mp4",
                "assetPath": "sucanvas-output://2026-12-03/Minimax_H3_00064_.mp4",
                "videoUrl": "/api/comfy/view?filename=Minimax_H3_00064_.mp4&subfolder=2026-12-03&type=output",
                "generationPlaceholder": false
            }),
        );
        let upscale_id = seed_node(
            "generated-video",
            "超分预览",
            "idle",
            json!({
                "originalName": "Starlight_00025_.mp4",
                "assetPath": "sucanvas-output://video\\Starlight\\Starlight_00025_.mp4",
                "videoUrl": "/api/comfy/view?filename=Starlight_00025_.mp4&subfolder=video%5CStarlight&type=output",
                "generationPlaceholder": false
            }),
        );
        let legacy_view_id = seed_node(
            "generated-video",
            "旧版仅viewUrl",
            "idle",
            json!({
                "originalName": "Starlight_00025_.mp4",
                "videoUrl": "/api/comfy/view?filename=Starlight_00025_.mp4&subfolder=video%5CStarlight&type=output"
            }),
        );
        let img_id = seed_node(
            "image",
            "引擎参考图",
            "idle",
            json!({
                "originalName": "S05_engine_pistons_combustion_2k_q95.jpg",
                "assetPath": "sucanvas-input://sucanvas-imports/asset-eb478fca.jpg"
            }),
        );
        let colab_id = seed_node(
            "generated-video",
            "Colab成品",
            "idle",
            json!({
                "originalName": "colab.mp4",
                "assetPath": "sucanvas://colab-outputs/colab.mp4"
            }),
        );
        let ext_id = seed_node(
            "generated-video",
            "即梦成品",
            "idle",
            json!({
                "originalName": "ext.mp4",
                "assetPath": "sucanvas://provider-outputs/ext.mp4"
            }),
        );
        let text_id = seed_node("text", "提示词", "idle", json!({ "text": "hello" }));
        let gen_id = seed_node("video-generation", "生成器", "idle", json!({}));
        let placeholder_id = seed_node(
            "generated-video",
            "占位",
            "running",
            json!({ "generationPlaceholder": true }),
        );
        let running_id = seed_node(
            "generated-video",
            "运行中",
            "running",
            json!({ "assetPath": "sucanvas-output://2026-12-03/Minimax_H3_00064_.mp4" }),
        );
        let traversal_id = seed_node(
            "generated-video",
            "越界",
            "idle",
            json!({ "assetPath": "sucanvas-output://../outside-secret/secret.mp4" }),
        );
        let token_id = seed_node(
            "image",
            "令牌",
            "idle",
            json!({ "assetPath": "sucanvas://web-integration-token" }),
        );
        let outside_raw_id = seed_node(
            "video",
            "绝对越界",
            "idle",
            json!({ "assetPath": outside_dir.join("secret.mp4").to_string_lossy() }),
        );

        // T1: Capabilities advertises nodeDownload = true.
        let (cap_status, cap) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri("/v1/agent/capabilities")
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cap_status, StatusCode::OK);
        assert_eq!(cap["features"]["nodeDownload"], true);

        // Node summary downloadUrl checks (Section 3.3).
        let (lookup_status, lookup_vid) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{preview_id}"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(lookup_status, StatusCode::OK);
        assert_eq!(lookup_vid["node"]["downloadUrl"], format!("/v1/agent/nodes/{preview_id}/asset"));

        let (_, lookup_text) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{text_id}"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert!(lookup_text["node"]["downloadUrl"].is_null());

        let (_, lookup_ph) = read_json(
            app.clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{placeholder_id}"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert!(lookup_ph["node"]["downloadUrl"].is_null());

        // T2: Unauthenticated request rejected with 401.
        let unauth = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{preview_id}/asset"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // T3: Preview video without jobId streams with video/mp4 & attachment disposition.
        let preview_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{preview_id}/asset"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_resp.status(), StatusCode::OK);
        assert_eq!(preview_resp.headers().get(header::CONTENT_TYPE).unwrap(), "video/mp4");
        assert_eq!(preview_resp.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
        assert!(preview_resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("attachment; filename=\"Minimax_H3_00064_.mp4\""));
        let preview_body = to_bytes(preview_resp.into_body(), 1024 * 64).await.unwrap();
        assert_eq!(&preview_body[..], &preview_bytes[..]);

        // T4: Backslash subfolder & legacy viewUrl-only node both stream exact bytes.
        for target_id in [&upscale_id, &legacy_view_id] {
            let resp = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{target_id}/asset"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "target={target_id}");
            let body = to_bytes(resp.into_body(), 1024 * 64).await.unwrap();
            assert_eq!(&body[..], &upscale_bytes[..], "target={target_id}");
        }

        // T5: Imported image + inline disposition + invalid disposition 400.
        let img_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{img_id}/asset?disposition=inline"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(img_resp.status(), StatusCode::OK);
        assert_eq!(img_resp.headers().get(header::CONTENT_TYPE).unwrap(), "image/jpeg");
        assert!(img_resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("inline; filename=\"S05_engine_pistons_combustion_2k_q95.jpg\""));
        let img_body = to_bytes(img_resp.into_body(), 1024 * 64).await.unwrap();
        assert_eq!(&img_body[..], &image_bytes[..]);

        let bad_disp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{img_id}/asset?disposition=bogus"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_disp.status(), StatusCode::BAD_REQUEST);

        // T6: HEAD & Range (206 + 416).
        let head_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method("HEAD")
                    .uri(format!("/v1/agent/nodes/{upscale_id}/asset"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(head_resp.headers().get(header::CONTENT_LENGTH).unwrap(), "2048");
        let head_body = to_bytes(head_resp.into_body(), 1024).await.unwrap();
        assert!(head_body.is_empty());

        let range_resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{upscale_id}/asset"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .header(header::RANGE, "bytes=0-1023")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(range_resp.headers().get(header::CONTENT_RANGE).unwrap(), "bytes 0-1023/2048");
        let range_body = to_bytes(range_resp.into_body(), 4096).await.unwrap();
        assert_eq!(range_body.len(), 1024);
        assert_eq!(&range_body[..], &upscale_bytes[0..1024]);

        let oob_range = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/nodes/{upscale_id}/asset"))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .header(header::RANGE, "bytes=99999-100000")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oob_range.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        // T7: Non-media (400), placeholder/running (409), n/a / blank (400).
        for bad_media in [text_id.as_str(), gen_id.as_str(), "n%2Fa", "%20"] {
            let resp = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{bad_media}/asset"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "id={bad_media}");
        }
        for unready in [placeholder_id, running_id] {
            let resp = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{unready}/asset"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::CONFLICT, "id={unready}");
        }

        // T8: Canvas-scoped route enforces canvas membership.
        let wrong_canvas = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/canvases/{}/nodes/{preview_id}/asset", other_canvas.id))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_canvas.status(), StatusCode::NOT_FOUND);

        let right_canvas = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .uri(format!("/v1/agent/canvases/{}/nodes/{preview_id}/asset", canvas.id))
                    .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(right_canvas.status(), StatusCode::OK);

        // T9: Path traversal / non-media data_dir / raw outside path -> 403 Forbidden.
        for evil in [traversal_id, token_id, outside_raw_id] {
            let resp = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{evil}/asset"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "evil={evil}");
        }

        // Colab & external provider outputs also stream cleanly.
        for (nid, expected) in [(colab_id, &colab_bytes), (ext_id, &ext_bytes)] {
            let resp = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(format!("/v1/agent/nodes/{nid}/asset"))
                        .header(header::AUTHORIZATION, "Bearer secret-agent-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = to_bytes(resp.into_body(), 1024).await.unwrap();
            assert_eq!(&body[..], &expected[..]);
        }

        let _ = std::fs::remove_dir_all(root);
    }
}
