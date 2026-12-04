use std::collections::HashSet;

use serde_json::{json, Value};

use crate::{
    commands::collect_image_files,
    models::{
        normalize_h3_sampler, normalize_h3_scheduler, ComfySubmitInput, H3StyleLora,
        H3_DEFAULT_SAMPLER, H3_DEFAULT_SCHEDULER, H3_FALLBACK_SAMPLERS, H3_FALLBACK_SCHEDULERS,
    },
    workflow_modules::{
        WorkflowAdapter, WorkflowBindings, WorkflowInputContract, H3_MULTI_REFERENCE_ADAPTER,
        WORKFLOW_ENGINE_API_VERSION, WORKFLOW_PACKAGE_SCHEMA_VERSION,
    },
};

pub const COLAB_WORKFLOW_LABEL: &str = "Colab 专用 · Fla全能参考 V3.1 (1采 SS)";
pub const COLAB_DASIWA_PROFILE: &str = "dasiwa";
pub const COLAB_COBIJADA_PROFILE: &str = "cobijada";
pub const COLAB_TRIPRISM_PROFILE: &str = "triprism_turbofusion";
pub const COLAB_DASIWA_MODEL: &str =
    "MinimaxH3/dasiwa_minimax_h3_ref2va_v5xs_pruned_graviton_int8_row-wise_convrot_runtime_mixed.safetensors";
pub const COLAB_COBIJADA_MODEL: &str =
    "MinimaxH3/Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors";
pub const COLAB_TRIPRISM_MODEL: &str =
    "MinimaxH3/Sulphur3_10ErosMax_SingularityV2_TriPRISM_TurboFusion_realism_int8_convrot.safetensors";
pub const COLAB_ALLOWED_LORAS: [&str; 3] = [
    "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
    "MinimaxH3/MysticXXX_MMH3-V1.safetensors",
    "MinimaxH3/H3_VBVR_Pro-V2.safetensors",
];
pub const COLAB_DEFAULT_SAMPLER: &str = H3_DEFAULT_SAMPLER;
pub const COLAB_FALLBACK_SAMPLERS: &[&str] = H3_FALLBACK_SAMPLERS;
pub const COLAB_DEFAULT_SCHEDULER: &str = H3_DEFAULT_SCHEDULER;
pub const COLAB_FALLBACK_SCHEDULERS: &[&str] = H3_FALLBACK_SCHEDULERS;
pub const COLAB_FLA_V3_WORKFLOW_JSON: &str =
    include_str!("../../../workflows/MiniMax+H3+Fla全能参考V3.json");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColabProfileSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub diffusion_model_name: &'static str,
}

/// Resolves one of the three locked Colab notebook profiles (`dasiwa` / `cobijada` / `triprism_turbofusion`).
pub fn colab_profile_spec(id: &str) -> Option<ColabProfileSpec> {
    match id.trim().to_ascii_lowercase().as_str() {
        COLAB_DASIWA_PROFILE => Some(ColabProfileSpec {
            id: COLAB_DASIWA_PROFILE,
            label: "DaSiWa V5xs",
            diffusion_model_name: COLAB_DASIWA_MODEL,
        }),
        COLAB_COBIJADA_PROFILE => Some(ColabProfileSpec {
            id: COLAB_COBIJADA_PROFILE,
            label: "Cobijada",
            diffusion_model_name: COLAB_COBIJADA_MODEL,
        }),
        COLAB_TRIPRISM_PROFILE => Some(ColabProfileSpec {
            id: COLAB_TRIPRISM_PROFILE,
            label: "TriPRISM-TurboFusion",
            diffusion_model_name: COLAB_TRIPRISM_MODEL,
        }),
        _ => None,
    }
}

/// Infers a Colab profile from a locked base UNet model name.
pub fn colab_profile_for_model(model_name: &str) -> Option<ColabProfileSpec> {
    let normalized = model_name.trim().replace('\\', "/");
    [
        COLAB_DASIWA_PROFILE,
        COLAB_COBIJADA_PROFILE,
        COLAB_TRIPRISM_PROFILE,
    ]
    .into_iter()
    .filter_map(colab_profile_spec)
    .find(|spec| normalized.eq_ignore_ascii_case(spec.diffusion_model_name))
}

/// Normalizes and deduplicates a list of startup-pulled Colab LoRA relative paths.
pub fn normalize_colab_lora_list(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut normalized_list = Vec::new();
    for entry in raw {
        let candidate = entry.trim().replace('\\', "/");
        if candidate.is_empty()
            || candidate.starts_with('/')
            || candidate.chars().any(char::is_control)
            || candidate.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..")
        {
            continue;
        }
        let key = candidate.to_ascii_lowercase();
        if seen.insert(key) {
            normalized_list.push(candidate);
        }
    }
    normalized_list
}

/// Checks whether a LoRA path is in the provided startup-pulled Colab LoRA allowlist.
pub fn is_allowed_colab_lora_in(name: &str, allowed: &[String]) -> bool {
    let normalized = name.trim().replace('\\', "/");
    !normalized.is_empty()
        && allowed
            .iter()
            .any(|item| normalized.eq_ignore_ascii_case(&item.trim().replace('\\', "/")))
}

/// Checks whether a LoRA path is one of the default pre-warmed Colab NVMe LoRAs.
#[cfg(test)]
pub fn is_allowed_colab_lora(name: &str) -> bool {
    let normalized = name.trim().replace('\\', "/");
    !normalized.is_empty()
        && COLAB_ALLOWED_LORAS
            .iter()
            .any(|allowed| normalized.eq_ignore_ascii_case(allowed))
}

/// Validates and defaults the per-node Colab `KSamplerSelect` choice (`euler` when omitted).
pub fn normalize_colab_sampler(value: Option<&str>) -> Result<String, String> {
    normalize_h3_sampler(value).map_err(|_| "Colab 采样器名称无效".to_owned())
}

/// Validates and defaults the per-node Colab `BasicScheduler` choice (`beta` when omitted).
pub fn normalize_colab_scheduler(value: Option<&str>) -> Result<String, String> {
    normalize_h3_scheduler(value).map_err(|_| "Colab 基本调度器名称无效".to_owned())
}

/// Locked bindings for the bundled Colab `MiniMax+H3+Fla全能参考V3.json` workflow.
pub fn colab_fla_reference_v3_bindings() -> WorkflowBindings {
    WorkflowBindings {
        prompt_node_id: "138".to_owned(),
        seed_node_id: "129".to_owned(),
        duration_node_id: "132".to_owned(),
        primary_resolution_node_id: "115".to_owned(),
        secondary_resolution_node_id: "398".to_owned(),
        primary_lora_node_id: "147".to_owned(),
        secondary_lora_node_id: "401".to_owned(),
        primary_style_lora_node_id: "9200".to_owned(),
        secondary_style_lora_node_id: "9201".to_owned(),
        primary_style_lora_node_ids: ["9200", "9500", "9502", "9504", "9506", "9508"]
            .map(str::to_owned)
            .to_vec(),
        secondary_style_lora_node_ids: ["9201", "9501", "9503", "9505", "9507", "9509"]
            .map(str::to_owned)
            .to_vec(),
        primary_sol_attn_node_id: String::new(),
        secondary_sol_attn_node_id: "9202".to_owned(),
        primary_sampler_node_id: "125".to_owned(),
        primary_model_target_node_id: "142".to_owned(),
        primary_steps_node_id: "124".to_owned(),
        primary_video_steps_input_name: "steps".to_owned(),
        primary_audio_steps_input_name: String::new(),
        primary_upscale_node_id: "210".to_owned(),
        live_preview_node_id: "141".to_owned(),
        secondary_scheduler_node_id: "391".to_owned(),
        secondary_guider_node_id: "393".to_owned(),
        primary_output_node_id: "221".to_owned(),
        secondary_output_node_id: "397".to_owned(),
        primary_color_node_id: "259".to_owned(),
        secondary_color_node_id: "403".to_owned(),
        clean_video_node_id: "9000".to_owned(),
        clean_save_node_id: "9001".to_owned(),
        secondary_video_input_node_id: "9002".to_owned(),
        conditioning_node_id: "136".to_owned(),
        audio_node_ids: ["268", "270", "9607"].map(str::to_owned).to_vec(),
        image_node_ids: [
            "139", "258", "263", "264", "266", "262", "261", "265", "267",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
        primary_audio_output_node_id: "218".to_owned(),
        primary_audio_output_index: 0,
        secondary_audio_output_node_id: "218".to_owned(),
        secondary_audio_output_index: 0,
        secondary_resize_node_id: "383".to_owned(),
        secondary_audio_encode_node_id: "388".to_owned(),
        diffusion_model_node_id: "127".to_owned(),
        diffusion_model_class_type: "UNETLoader".to_owned(),
        diffusion_model_directory: "MinimaxH3".to_owned(),
        secondary_diffusion_model_node_id: "358".to_owned(),
        lora_class_type: "LoraLoaderModelOnly".to_owned(),
        lora_directory: "MinimaxH3".to_owned(),
        secondary_prompt_node_id: String::new(),
        secondary_conditioning_node_id: String::new(),
        single_image_input_node_id: String::new(),
        secondary_image_input_node_id: String::new(),
        sampler_select_node_ids: vec!["123".to_owned()],
    }
}

/// Adapter locked for the Google Colab channel using bundled `MiniMax+H3+Fla全能参考V3.json`.
pub fn colab_fla_reference_v3_adapter() -> WorkflowAdapter {
    WorkflowAdapter {
        schema_version: WORKFLOW_PACKAGE_SCHEMA_VERSION,
        engine_api_version: WORKFLOW_ENGINE_API_VERSION.to_owned(),
        adapter_id: H3_MULTI_REFERENCE_ADAPTER.to_owned(),
        capability: "video-generation".to_owned(),
        variant: "reference-to-video".to_owned(),
        input_contract: WorkflowInputContract {
            prompt_required: true,
            image_min: 0,
            image_max: 9,
            audio_min: 0,
            audio_max: 3,
            video_min: 0,
            video_max: 0,
        },
        bindings: colab_fla_reference_v3_bindings(),
        video_processing: None,
    }
}

fn format_colab_lora_hint(allowed: &[String]) -> String {
    allowed
        .iter()
        .map(|item| {
            let normalized = item.trim().replace('\\', "/");
            normalized
                .rsplit('/')
                .next()
                .unwrap_or(normalized.as_str())
                .to_owned()
        })
        .collect::<Vec<_>>()
        .join(" / ")
}

fn validate_colab_lora_allowlist(
    lora_name: &str,
    lora_bypassed: bool,
    style_loras: Option<&[H3StyleLora]>,
    style_lora_name: &str,
    style_lora_bypassed: bool,
    allowed_loras: Option<&[String]>,
) -> Result<(), String> {
    let fallback_allowed: Vec<String>;
    let active_allowed: &[String] = match allowed_loras {
        Some(list) => list,
        None => {
            fallback_allowed = COLAB_ALLOWED_LORAS
                .iter()
                .map(|item| (*item).to_owned())
                .collect();
            &fallback_allowed
        }
    };
    let is_allowed = |name: &str| is_allowed_colab_lora_in(name, active_allowed);
    let empty_msg = |label: &str| {
        format!("当前 Colab 实例启动时未拉取任何可用 LoRA，{label}请开启 Bypass")
    };
    let allowed_hint = format_colab_lora_hint(active_allowed);
    if !lora_bypassed && !is_allowed(lora_name) {
        if active_allowed.is_empty() {
            return Err(empty_msg("1采 LoRA "));
        }
        return Err(format!(
            "Colab 渠道 1采 LoRA 仅允许选择本实例启动拉取的 LoRA（{allowed_hint}）"
        ));
    }
    if let Some(styles) = style_loras {
        for (index, slot) in styles.iter().enumerate() {
            if !slot.bypassed && !is_allowed(slot.name.trim()) {
                if active_allowed.is_empty() {
                    return Err(empty_msg(&format!("风格 LoRA {} ", index + 1)));
                }
                return Err(format!(
                    "Colab 渠道风格 LoRA {} 仅允许选择本实例启动拉取的 LoRA（{allowed_hint}）或开启 Bypass",
                    index + 1
                ));
            }
        }
    }
    if !style_lora_bypassed && !is_allowed(style_lora_name) {
        if active_allowed.is_empty() {
            return Err(empty_msg("风格化 LoRA "));
        }
        return Err(format!(
            "Colab 渠道风格化 LoRA 仅允许选择本实例启动拉取的 LoRA（{allowed_hint}）或开启 Bypass"
        ));
    }
    Ok(())
}

/// Validates and locks a Colab submission's workflow, base model, LoRA allowlist, sampler, scheduler, and 1采-only constraints.
pub(crate) fn prepare_colab_submission_input(
    input: &mut ComfySubmitInput,
) -> Result<(WorkflowAdapter, Value, Option<String>, Option<String>), String> {
    if input.secondary_sampling_enabled
        || input.secondary_source.is_some()
        || input
            .secondary_source_path
            .as_deref()
            .is_some_and(|path| !path.trim().is_empty())
    {
        return Err("Colab 渠道仅锁定 1采专用工作流，不支持 2采".to_owned());
    }
    let spec = colab_profile_spec(&input.colab_profile).ok_or_else(|| {
        "未识别有效的 Colab 档位（请检查自动识别或手动选择 DaSiWa V5xs / Cobijada / TriPRISM-TurboFusion）"
            .to_owned()
    })?;
    let sampler_name = normalize_colab_sampler(input.colab_sampler.as_deref())?;
    let scheduler_name = normalize_colab_scheduler(input.colab_scheduler.as_deref())?;
    input.colab_sampler = Some(sampler_name.clone());
    input.colab_scheduler = Some(scheduler_name.clone());
    let lora_name = input.lora_name.trim().to_owned();
    let lora_bypassed = lora_name.is_empty() || input.lora_bypassed;
    let style_lora_name = input.style_lora_name.as_deref().unwrap_or("").trim().to_owned();
    let style_lora_bypassed =
        style_lora_name.is_empty() || input.style_lora_bypassed.unwrap_or(false);
    validate_colab_lora_allowlist(
        &lora_name,
        lora_bypassed,
        input.style_loras.as_deref(),
        &style_lora_name,
        style_lora_bypassed,
        input.colab_allowed_loras.as_deref(),
    )?;
    input.diffusion_model_name = spec.diffusion_model_name.to_owned();
    input.secondary_lora_name = Some(String::new());
    input.secondary_lora_bypassed = Some(true);
    let workflow: Value = serde_json::from_str(COLAB_FLA_V3_WORKFLOW_JSON)
        .map_err(|error| format!("解析内置 Colab 工作流失败：{error}"))?;
    Ok((
        colab_fla_reference_v3_adapter(),
        workflow,
        Some(sampler_name),
        Some(scheduler_name),
    ))
}

fn bypass_workflow_node(
    workflow_object: &mut serde_json::Map<String, Value>,
    target_id: &str,
    passthrough_input_key: &str,
) {
    let Some(upstream) = workflow_object
        .get(target_id)
        .and_then(|node| node.get("inputs"))
        .and_then(|inputs| inputs.get(passthrough_input_key))
        .cloned()
    else {
        return;
    };
    for (node_id, node) in workflow_object.iter_mut() {
        if node_id == target_id {
            continue;
        }
        let Some(inputs) = node.get_mut("inputs").and_then(Value::as_object_mut) else {
            continue;
        };
        for value in inputs.values_mut() {
            if let Some(link) = value.as_array() {
                if link.first().and_then(Value::as_str) == Some(target_id) {
                    *value = upstream.clone();
                }
            }
        }
    }
    workflow_object.remove(target_id);
}

fn workflow_references_node(workflow_object: &serde_json::Map<String, Value>, target_id: &str) -> bool {
    workflow_object.iter().any(|(node_id, node)| {
        node_id != target_id
            && node
                .get("inputs")
                .and_then(Value::as_object)
                .is_some_and(|inputs| {
                    inputs.values().any(|value| {
                        value
                            .as_array()
                            .is_some_and(|link| link.first().and_then(Value::as_str) == Some(target_id))
                    })
                })
    })
}

fn prune_unreachable_nodes(
    workflow_object: &mut serde_json::Map<String, Value>,
    output_node_ids: &[String],
) {
    if output_node_ids.is_empty() {
        return;
    }
    let mut visited: HashSet<String> = HashSet::new();
    let mut stack: Vec<String> = Vec::with_capacity(output_node_ids.len());
    for root in output_node_ids {
        if workflow_object.contains_key(root) && visited.insert(root.clone()) {
            stack.push(root.clone());
        }
    }
    while let Some(node_id) = stack.pop() {
        let Some(inputs) = workflow_object
            .get(&node_id)
            .and_then(|node| node.get("inputs"))
            .and_then(Value::as_object)
        else {
            continue;
        };
        for value in inputs.values() {
            if let Some(src_id) = value.as_array().and_then(|link| link.first()).and_then(Value::as_str) {
                if workflow_object.contains_key(src_id) && visited.insert(src_id.to_owned()) {
                    stack.push(src_id.to_owned());
                }
            }
        }
    }
    workflow_object.retain(|id, _| visited.contains(id));
}

pub(crate) fn adapt_workflow_for_colab_ss(
    workflow: &mut Value,
    ss_password: &str,
    ss_compress: u8,
) -> Result<Vec<String>, String> {
    let workflow_object = workflow
        .as_object_mut()
        .ok_or_else(|| "API 工作流顶层必须是 JSON 对象".to_owned())?;

    // Linux ComfyUI rejects Windows backslashes in model/LoRA paths.
    for node in workflow_object.values_mut() {
        let Some(inputs) = node.get_mut("inputs").and_then(Value::as_object_mut) else {
            continue;
        };
        for (key, value) in inputs.iter_mut() {
            if matches!(
                key.as_str(),
                "unet_name" | "lora_name" | "clip_name" | "vae_name" | "model_name"
            ) {
                if let Some(text) = value.as_str() {
                    if text.contains('\\') {
                        *value = Value::String(text.replace('\\', "/"));
                    }
                }
            } else if let Some(entry) = value.as_object_mut() {
                let normalized = entry
                    .get("lora")
                    .and_then(Value::as_str)
                    .filter(|s| s.contains('\\'))
                    .map(|s| s.replace('\\', "/"));
                if let Some(normalized) = normalized {
                    entry.insert("lora".to_owned(), Value::String(normalized));
                }
            }
        }
    }

    let sage_patch_ids: Vec<String> = workflow_object
        .iter()
        .filter(|(_, node)| {
            node.get("class_type").and_then(Value::as_str)
                == Some("MiniMaxH3MemoryEfficientSageAttentionPatch")
        })
        .map(|(id, _)| id.clone())
        .collect();
    for id in sage_patch_ids {
        bypass_workflow_node(workflow_object, &id, "model");
    }

    let upscaler_3d_ids: Vec<String> = workflow_object
        .iter()
        .filter(|(_, node)| {
            matches!(
                node.get("class_type").and_then(Value::as_str),
                Some("MinimaxH3LatentUpscalerNode3D" | "MinimaxH3LatentUpscaler3D")
            )
        })
        .map(|(id, _)| id.clone())
        .collect();
    for id in upscaler_3d_ids {
        bypass_workflow_node(workflow_object, &id, "latent");
    }

    let existing_duck_ids: Vec<String> = workflow_object
        .iter()
        .filter(|(_, node)| node.get("class_type").and_then(Value::as_str) == Some("DuckHideNode"))
        .map(|(id, _)| id.clone())
        .collect();
    if !existing_duck_ids.is_empty() {
        for duck_id in &existing_duck_ids {
            if let Some(inputs) = workflow_object
                .get_mut(duck_id)
                .and_then(|node| node.get_mut("inputs"))
                .and_then(Value::as_object_mut)
            {
                inputs.insert("password".to_owned(), Value::String(ss_password.to_owned()));
            }
        }
        let duck_set: HashSet<&str> = existing_duck_ids.iter().map(String::as_str).collect();
        let linked_save_ids: Vec<String> = workflow_object
            .iter()
            .filter(|(_, node)| {
                node.get("class_type").and_then(Value::as_str) == Some("SaveImage")
                    && node
                        .pointer("/inputs/images/0")
                        .and_then(Value::as_str)
                        .is_some_and(|src| duck_set.contains(src))
            })
            .map(|(id, _)| id.clone())
            .collect();
        if !linked_save_ids.is_empty() {
            prune_unreachable_nodes(workflow_object, &linked_save_ids);
            return Ok(linked_save_ids);
        }
        let any_save_ids: Vec<String> = workflow_object
            .iter()
            .filter(|(_, node)| node.get("class_type").and_then(Value::as_str) == Some("SaveImage"))
            .map(|(id, _)| id.clone())
            .collect();
        prune_unreachable_nodes(workflow_object, &any_save_ids);
        return Ok(any_save_ids);
    }

    let save_video_ids: Vec<String> = workflow_object
        .iter()
        .filter(|(_, node)| node.get("class_type").and_then(Value::as_str) == Some("SaveVideo"))
        .map(|(id, _)| id.clone())
        .collect();
    if save_video_ids.is_empty() {
        return Err("Colab SS_tools 工作流缺少 SaveVideo 或 DuckHideNode 节点".to_owned());
    }

    let compress: u64 = match ss_compress {
        6 => 6,
        8 => 8,
        _ => 2,
    };
    let mut ss_save_node_ids = Vec::with_capacity(save_video_ids.len());
    let mut create_video_candidates = Vec::new();
    for save_id in save_video_ids {
        let Some(save_node) = workflow_object.get(&save_id).cloned() else {
            continue;
        };
        let filename_prefix = save_node
            .pointer("/inputs/filename_prefix")
            .and_then(Value::as_str)
            .unwrap_or("%date:yyyy-MM-dd%/Minimax_H3")
            .to_owned();
        let create_id = save_node
            .pointer("/inputs/video/0")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("SaveVideo 节点 {save_id} 缺少 CreateVideo 输入"))?
            .to_owned();
        let create_node = workflow_object
            .get(&create_id)
            .ok_or_else(|| format!("工作流缺少 CreateVideo 节点 {create_id}"))?
            .clone();
        let images = create_node
            .pointer("/inputs/images")
            .cloned()
            .ok_or_else(|| format!("CreateVideo 节点 {create_id} 缺少 images 输入"))?;
        let audio = create_node.pointer("/inputs/audio").cloned();
        let fps = create_node
            .pointer("/inputs/fps")
            .and_then(|value| {
                value
                    .as_u64()
                    .or_else(|| value.as_f64().map(|n| n.round().clamp(1.0, 60.0) as u64))
            })
            .unwrap_or(24);

        let duck_id = format!("sucanvas_ss_encode_{save_id}");
        let mut duck_inputs = serde_json::Map::new();
        duck_inputs.insert("images".to_owned(), images);
        if let Some(audio_val) = audio.filter(|val| !val.is_null()) {
            duck_inputs.insert("audio".to_owned(), audio_val);
        }
        duck_inputs.insert("password".to_owned(), Value::String(ss_password.to_owned()));
        duck_inputs.insert("title".to_owned(), Value::String(String::new()));
        duck_inputs.insert("fps".to_owned(), json!(fps));
        duck_inputs.insert("compress".to_owned(), json!(compress));
        duck_inputs.insert("combine_video".to_owned(), json!(true));

        workflow_object.insert(
            duck_id.clone(),
            json!({
                "inputs": Value::Object(duck_inputs),
                "class_type": "DuckHideNode",
                "_meta": { "title": "SS_tools Encode" }
            }),
        );
        workflow_object.insert(
            save_id.clone(),
            json!({
                "inputs": {
                    "images": [duck_id, 0],
                    "filename_prefix": format!("{filename_prefix}_SS"),
                },
                "class_type": "SaveImage",
                "_meta": { "title": "Save Image (SS)" }
            }),
        );
        create_video_candidates.push(create_id);
        ss_save_node_ids.push(save_id);
    }

    for create_id in create_video_candidates {
        if !workflow_references_node(workflow_object, &create_id) {
            workflow_object.remove(&create_id);
        }
    }
    prune_unreachable_nodes(workflow_object, &ss_save_node_ids);

    Ok(ss_save_node_ids)
}

pub(crate) fn collect_colab_ss_carrier_files(
    outputs: &Value,
    preferred_node_ids: &[String],
) -> Vec<(String, String, String)> {
    let mut files = Vec::new();
    if !preferred_node_ids.is_empty() {
        for node_id in preferred_node_ids {
            if let Some(node_output) = outputs.get(node_id) {
                collect_image_files(node_output, &mut files);
            }
        }
    }
    if files.is_empty() {
        collect_image_files(outputs, &mut files);
    }
    let has_saved = files
        .iter()
        .any(|(filename, _, _)| filename != "duck_payload.png");
    if has_saved {
        files.retain(|(filename, _, _)| filename != "duck_payload.png");
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adapt_workflow_for_colab_ss_normalizes_paths_bypasses_patches_and_wraps_save_video() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../workflows/MiniMax+H3+Fla全能参考V3.json");
        let mut workflow: Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let save_ids = adapt_workflow_for_colab_ss(&mut workflow, "5555", 2).unwrap();
        assert_eq!(save_ids, vec!["221".to_owned()]);

        let obj = workflow.as_object().unwrap();
        assert!(!obj.contains_key("142"));
        assert!(!obj.contains_key("210"));
        assert!(!obj.contains_key("220"));
        assert_eq!(workflow["149"]["inputs"]["model"], json!(["147", 0]));
        assert_eq!(workflow["212"]["inputs"]["video_latent"], json!(["211", 0]));
        assert_eq!(
            workflow["127"]["inputs"]["unet_name"],
            json!("MinimaxH3/minimax_h3_fl2va_int8_convrot.safetensors")
        );
        assert_eq!(
            workflow["147"]["inputs"]["lora_name"],
            json!("MinimaxH3/minimax_h3_turbo_4STEPS_comfyui.safetensors")
        );
        let duck = &workflow["sucanvas_ss_encode_221"];
        assert_eq!(duck["class_type"], "DuckHideNode");
        assert_eq!(duck["inputs"]["images"], json!(["259", 0]));
        assert_eq!(duck["inputs"]["audio"], json!(["218", 0]));
        assert_eq!(duck["inputs"]["password"], "5555");
        assert_eq!(duck["inputs"]["fps"], 24);
        assert_eq!(duck["inputs"]["compress"], 2);
        assert_eq!(duck["inputs"]["combine_video"], true);

        let save = &workflow["221"];
        assert_eq!(save["class_type"], "SaveImage");
        assert_eq!(save["inputs"]["images"], json!(["sucanvas_ss_encode_221", 0]));
        assert_eq!(save["inputs"]["filename_prefix"], "%date:yyyy-MM-dd%/Minimax_H3_SS");
    }

    #[test]
    fn colab_locked_profile_and_allowlist_enforce_nvme_models_and_preserve_preview_node() {
        let dasiwa = colab_profile_spec("DaSiWa").unwrap();
        assert_eq!(dasiwa.id, "dasiwa");
        assert!(dasiwa.diffusion_model_name.contains("dasiwa_minimax_h3"));
        let cobijada = colab_profile_spec("cobijada").unwrap();
        assert_eq!(cobijada.id, "cobijada");
        assert!(cobijada.diffusion_model_name.contains("Cobijada"));
        let triprism = colab_profile_spec("TriPRISM_TurboFusion").unwrap();
        assert_eq!(triprism.id, "triprism_turbofusion");
        assert_eq!(triprism.diffusion_model_name, COLAB_TRIPRISM_MODEL);
        assert_eq!(
            colab_profile_for_model(COLAB_TRIPRISM_MODEL).map(|s| s.id),
            Some("triprism_turbofusion")
        );
        assert!(colab_profile_spec("unknown").is_none());

        assert!(is_allowed_colab_lora(
            r"MinimaxH3\pika_h3_flex_fl2va_comfy_bf16.safetensors"
        ));
        assert!(is_allowed_colab_lora(
            "MinimaxH3/MysticXXX_MMH3-V1.safetensors"
        ));
        assert!(is_allowed_colab_lora(
            "MinimaxH3/H3_VBVR_Pro-V2.safetensors"
        ));
        assert!(!is_allowed_colab_lora(
            "MinimaxH3/some_drive_only_lora.safetensors"
        ));

        let styles = vec![H3StyleLora {
            name: r"MinimaxH3\MysticXXX_MMH3-V1.safetensors".to_owned(),
            strength: 0.35,
            bypassed: false,
            apply_to_secondary: false,
            apply_to_second_pass: None,
        }];
        assert!(validate_colab_lora_allowlist(
            "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
            false,
            Some(&styles),
            "",
            true,
            None,
        )
        .is_ok());

        let foreign = vec![H3StyleLora {
            name: "MinimaxH3/drive_only.safetensors".to_owned(),
            strength: 0.5,
            bypassed: false,
            apply_to_secondary: false,
            apply_to_second_pass: None,
        }];
        assert!(validate_colab_lora_allowlist(
            "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
            false,
            Some(&foreign),
            "",
            true,
            None,
        )
        .is_err());

        let startup_only = vec!["MinimaxH3/CustomStartupLora.safetensors".to_owned()];
        assert!(validate_colab_lora_allowlist(
            "MinimaxH3/CustomStartupLora.safetensors",
            false,
            None,
            "",
            true,
            Some(&startup_only),
        )
        .is_ok());
        assert!(validate_colab_lora_allowlist(
            "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
            false,
            None,
            "",
            true,
            Some(&startup_only),
        )
        .is_err());
        assert!(validate_colab_lora_allowlist(
            "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
            false,
            None,
            "",
            true,
            Some(&[]),
        )
        .is_err());
        assert!(validate_colab_lora_allowlist(
            "",
            true,
            None,
            "",
            true,
            Some(&[]),
        )
        .is_ok());

        let bindings = colab_fla_reference_v3_bindings();
        let mut workflow: Value = serde_json::from_str(COLAB_FLA_V3_WORKFLOW_JSON).unwrap();
        crate::commands::configure_h3_diffusion_model(
            &mut workflow,
            dasiwa.diffusion_model_name,
            &bindings,
        )
        .unwrap();
        crate::commands::configure_h3_generation(
            &mut workflow,
            "test prompt",
            42,
            10.0,
            "16:9 (Widescreen)",
            0.8,
            0.5,
            5,
            5,
            4,
            1.0,
            1.0,
            0.8,
            1.0,
            1.0,
            0.9,
            1.0,
            false,
            "MinimaxH3/pika_h3_flex_fl2va_comfy_bf16.safetensors",
            0.6,
            false,
            "",
            1.0,
            true,
            "",
            1.0,
            true,
            false,
            &bindings,
            Some(&styles),
        )
        .unwrap();
        crate::commands::configure_h3_uploaded_media(
            &mut workflow,
            "reference-to-video",
            &["ref0.png".to_owned(), "ref1.png".to_owned()],
            &[],
            &["aud0.mp3".to_owned(), "aud1.mp3".to_owned(), "aud2.mp3".to_owned()],
            &bindings,
        )
        .unwrap();
        let save_ids = adapt_workflow_for_colab_ss(&mut workflow, "5555", 2).unwrap();
        assert_eq!(save_ids, vec!["9001".to_owned()]);
        assert_eq!(
            workflow["127"]["inputs"]["unet_name"],
            json!(dasiwa.diffusion_model_name)
        );
        assert_eq!(workflow["141"]["class_type"], "ModelPreviewOverrideKJ");
        assert_eq!(workflow["124"]["inputs"]["model"], json!(["141", 0]));
        assert_eq!(workflow["9200"]["inputs"]["model"], json!(["141", 0]));
        assert_eq!(
            workflow["9200"]["inputs"]["lora_name"],
            json!("MinimaxH3/MysticXXX_MMH3-V1.safetensors")
        );
        assert_eq!(workflow["139"]["inputs"]["image"], json!("ref0.png"));
        assert_eq!(workflow["258"]["inputs"]["image"], json!("ref1.png"));
        assert_eq!(workflow["9607"]["inputs"]["audio"], json!("aud2.mp3"));
        assert!(workflow.get("sucanvas_ss_encode_9001").is_some());
        assert_eq!(workflow["9001"]["class_type"], "SaveImage");

        for dead_id in ["345", "358", "387", "397", "401", "403"] {
            assert!(
                workflow.get(dead_id).is_none(),
                "expected dead secondary-pass node {dead_id} to be pruned"
            );
        }
        for live_id in [
            "123",
            "125",
            "127",
            "141",
            "147",
            "209",
            "9200",
            "9606",
            "sucanvas_ss_encode_9001",
            "9001",
        ] {
            assert!(
                workflow.get(live_id).is_some(),
                "expected live primary node {live_id} to be kept"
            );
        }
    }

    #[test]
    fn colab_sampler_and_scheduler_default_validate_and_patch_nodes_123_and_124() {
        let make_input = |sampler: Value, scheduler: Value| -> ComfySubmitInput {
            serde_json::from_value(json!({
                "serverUrl": "https://canvas.example/api/comfy-colab",
                "workflowPath": "",
                "clientId": "test-client",
                "prompt": "test prompt",
                "seedMode": "fixed",
                "seed": "42",
                "durationSeconds": 10.0,
                "primaryResolutionMegapixels": 0.8,
                "secondaryResolutionMegapixels": 0.5,
                "secondarySamplingEnabled": false,
                "loraName": COLAB_ALLOWED_LORAS[0],
                "colabMode": true,
                "colabProfile": "dasiwa",
                "colabSampler": sampler,
                "colabScheduler": scheduler,
            }))
            .unwrap()
        };

        let mut default_input = make_input(Value::Null, Value::Null);
        let (adapter, mut default_wf, default_sampler, default_scheduler) =
            prepare_colab_submission_input(&mut default_input).unwrap();
        assert_eq!(default_sampler.as_deref(), Some("euler"));
        assert_eq!(default_scheduler.as_deref(), Some("beta"));
        assert_eq!(adapter.bindings.sampler_select_node_ids, vec!["123".to_owned()]);
        crate::commands::configure_h3_sampler(
            &mut default_wf,
            default_sampler.as_deref(),
            &adapter.bindings,
        )
        .unwrap();
        crate::commands::configure_h3_scheduler(
            &mut default_wf,
            default_scheduler.as_deref(),
            &adapter.bindings,
        )
        .unwrap();
        assert_eq!(default_wf["123"]["inputs"]["sampler_name"], json!("euler"));
        assert_eq!(default_wf["124"]["inputs"]["scheduler"], json!("beta"));

        let mut custom_input = make_input(json!("lcm"), json!("FlowMatchEulerDiscreteScheduler"));
        let (custom_adapter, mut custom_wf, custom_sampler, custom_scheduler) =
            prepare_colab_submission_input(&mut custom_input).unwrap();
        assert_eq!(custom_sampler.as_deref(), Some("lcm"));
        assert_eq!(
            custom_scheduler.as_deref(),
            Some("FlowMatchEulerDiscreteScheduler")
        );
        crate::commands::configure_h3_sampler(
            &mut custom_wf,
            custom_sampler.as_deref(),
            &custom_adapter.bindings,
        )
        .unwrap();
        crate::commands::configure_h3_scheduler(
            &mut custom_wf,
            custom_scheduler.as_deref(),
            &custom_adapter.bindings,
        )
        .unwrap();
        assert_eq!(custom_wf["123"]["inputs"]["sampler_name"], json!("lcm"));
        assert_eq!(
            custom_wf["124"]["inputs"]["scheduler"],
            json!("FlowMatchEulerDiscreteScheduler")
        );

        let mut invalid_space = make_input(json!("euler bad"), Value::Null);
        assert!(prepare_colab_submission_input(&mut invalid_space).is_err());

        let mut invalid_sched_space = make_input(Value::Null, json!("beta bad"));
        assert!(prepare_colab_submission_input(&mut invalid_sched_space).is_err());

        let mut invalid_long = make_input(json!("a".repeat(129)), Value::Null);
        assert!(prepare_colab_submission_input(&mut invalid_long).is_err());

        let mut custom_startup_input: ComfySubmitInput = serde_json::from_value(json!({
            "serverUrl": "https://canvas.example/api/comfy-colab",
            "workflowPath": "",
            "clientId": "test-client",
            "prompt": "test prompt",
            "seedMode": "fixed",
            "seed": "42",
            "durationSeconds": 10.0,
            "primaryResolutionMegapixels": 0.8,
            "secondaryResolutionMegapixels": 0.5,
            "secondarySamplingEnabled": false,
            "loraName": "MinimaxH3/H3_VBVR_Pro-V2.safetensors",
            "colabMode": true,
            "colabProfile": "triprism_turbofusion",
            "colabAllowedLoras": ["MinimaxH3/H3_VBVR_Pro-V2.safetensors"]
        }))
        .unwrap();
        assert!(prepare_colab_submission_input(&mut custom_startup_input).is_ok());
        assert_eq!(custom_startup_input.diffusion_model_name, COLAB_TRIPRISM_MODEL);

        let mut non_startup_rejected: ComfySubmitInput = serde_json::from_value(json!({
            "serverUrl": "https://canvas.example/api/comfy-colab",
            "workflowPath": "",
            "clientId": "test-client",
            "prompt": "test prompt",
            "seedMode": "fixed",
            "seed": "42",
            "durationSeconds": 10.0,
            "primaryResolutionMegapixels": 0.8,
            "secondaryResolutionMegapixels": 0.5,
            "secondarySamplingEnabled": false,
            "loraName": COLAB_ALLOWED_LORAS[0],
            "colabMode": true,
            "colabProfile": "triprism_turbofusion",
            "colabAllowedLoras": ["MinimaxH3/H3_VBVR_Pro-V2.safetensors"]
        }))
        .unwrap();
        assert!(prepare_colab_submission_input(&mut non_startup_rejected).is_err());
    }
}
