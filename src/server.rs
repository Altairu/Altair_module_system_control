use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;
use tower_http::services::ServeDir;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
use crate::behavior_runner::CREATE_NO_WINDOW;

// ビルド時にexeへ埋め込むUIファイル
const INDEX_HTML: &str = include_str!("../index.html");
const STYLES_CSS: &str = include_str!("../css/styles.css");
const APP_JS: &str = include_str!("../js/app.js");
const GAMEPAD_JS: &str = include_str!("../js/gamepad.js");
const BLOCKLY_JS: &str = include_str!("../js/vendor/blockly.min.js");
const BLOCKLY_PYTHON_JS: &str = include_str!("../js/vendor/python_compressed.js");
const BLOCKLY_JA_JS: &str = include_str!("../js/vendor/ja.js");
const FONTAWESOME_CSS: &str = include_str!("../css/vendor/fontawesome-all.min.css");
const FA_SOLID_WOFF2: &[u8] = include_bytes!("../css/webfonts/fa-solid-900.woff2");
const FA_REGULAR_WOFF2: &[u8] = include_bytes!("../css/webfonts/fa-regular-400.woff2");
const FA_BRANDS_WOFF2: &[u8] = include_bytes!("../css/webfonts/fa-brands-400.woff2");
const MEDIA_SPRITES_SVG: &[u8] = include_bytes!("../js/vendor/media/sprites.svg");
const MEDIA_1X1_GIF: &[u8] = include_bytes!("../js/vendor/media/1x1.gif");
const MEDIA_HANDOPEN_CUR: &[u8] = include_bytes!("../js/vendor/media/handopen.cur");
const MEDIA_HANDCLOSED_CUR: &[u8] = include_bytes!("../js/vendor/media/handclosed.cur");
const MEDIA_HANDDELETE_CUR: &[u8] = include_bytes!("../js/vendor/media/handdelete.cur");

// self_update で .exe のみ差し替わった場合でも Python 実行基盤が古いまま残らないよう埋め込む
const PY_ALTAIR_CORE_INIT: &str = include_str!("../altair_core/__init__.py");
const PY_ALTAIR_BASE_BEHAVIOR: &str = include_str!("../altair_core/base_behavior.py");
const PY_RCLPY_INIT: &str = include_str!("../rclpy/__init__.py");

/// 配布環境で実行基盤の Python ファイルが未配置または古い場合に最新へ同期する
fn sync_embedded_python_runtime(project_root: &std::path::Path) {
    // リポジトリ直下で開発中の場合はローカル編集を上書きしない
    if project_root.join("Cargo.toml").exists() {
        return;
    }
    let files = [
        ("altair_core/__init__.py", PY_ALTAIR_CORE_INIT),
        ("altair_core/base_behavior.py", PY_ALTAIR_BASE_BEHAVIOR),
        ("rclpy/__init__.py", PY_RCLPY_INIT),
    ];
    for (rel_path, content) in files {
        let dest = project_root.join(rel_path);
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let needs_write = match fs::read_to_string(&dest) {
            Ok(existing) => existing != content,
            Err(_) => true,
        };
        if needs_write {
            if let Err(e) = fs::write(&dest, content) {
                eprintln!("[WARN] Pythonランタイム同期に失敗 ({}): {}", rel_path, e);
            }
        }
    }
}

/// 埋め込みファイルをキャッシュ無効で返す
fn embedded_response(content_type: &'static str, body: &'static str) -> impl IntoResponse {
    (
        [
            (axum::http::header::CONTENT_TYPE, content_type),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
}

/// 埋め込みバイナリファイルを返す
fn embedded_bytes_response(
    content_type: &'static str,
    body: &'static [u8],
) -> axum::response::Response {
    (
        StatusCode::OK,
        [
            (axum::http::header::CONTENT_TYPE, content_type),
            (axum::http::header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        body,
    )
        .into_response()
}

async fn serve_index_html() -> impl IntoResponse {
    // WebView2が古いjs/cssをキャッシュから使わないよう、中身のハッシュをURLに付けたindex.htmlを返す
    static INDEX_WITH_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let html = INDEX_WITH_VERSION.get_or_init(|| {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        STYLES_CSS.hash(&mut hasher);
        APP_JS.hash(&mut hasher);
        GAMEPAD_JS.hash(&mut hasher);
        let v = format!("{:x}", hasher.finish());
        let cur_ver = format!("v{}", env!("CARGO_PKG_VERSION"));
        INDEX_HTML
            .replace("__APP_VERSION__", &cur_ver)
            .replace("/css/styles.css\"", &format!("/css/styles.css?v={}\"", v))
            .replace("/js/app.js\"", &format!("/js/app.js?v={}\"", v))
            .replace("/js/gamepad.js\"", &format!("/js/gamepad.js?v={}\"", v))
    });
    (
        [
            (axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        html.as_str(),
    )
}

async fn serve_styles_css() -> impl IntoResponse {
    embedded_response("text/css; charset=utf-8", STYLES_CSS)
}

async fn serve_app_js() -> impl IntoResponse {
    embedded_response("application/javascript; charset=utf-8", APP_JS)
}

async fn serve_gamepad_js() -> impl IntoResponse {
    embedded_response("application/javascript; charset=utf-8", GAMEPAD_JS)
}

async fn serve_blockly_js() -> impl IntoResponse {
    embedded_response("application/javascript; charset=utf-8", BLOCKLY_JS)
}

async fn serve_blockly_python_js() -> impl IntoResponse {
    embedded_response("application/javascript; charset=utf-8", BLOCKLY_PYTHON_JS)
}

async fn serve_blockly_ja_js() -> impl IntoResponse {
    embedded_response("application/javascript; charset=utf-8", BLOCKLY_JA_JS)
}

async fn serve_fontawesome_css() -> impl IntoResponse {
    embedded_response("text/css; charset=utf-8", FONTAWESOME_CSS)
}

async fn serve_webfont(Path(file): Path<String>) -> axum::response::Response {
    match file.as_str() {
        "fa-solid-900.woff2" => embedded_bytes_response("font/woff2", FA_SOLID_WOFF2),
        "fa-regular-400.woff2" => embedded_bytes_response("font/woff2", FA_REGULAR_WOFF2),
        "fa-brands-400.woff2" => embedded_bytes_response("font/woff2", FA_BRANDS_WOFF2),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn serve_blockly_media(Path(file): Path<String>) -> axum::response::Response {
    match file.as_str() {
        "sprites.svg" => embedded_bytes_response("image/svg+xml", MEDIA_SPRITES_SVG),
        "1x1.gif" => embedded_bytes_response("image/gif", MEDIA_1X1_GIF),
        "handopen.cur" => embedded_bytes_response("image/x-icon", MEDIA_HANDOPEN_CUR),
        "handclosed.cur" => embedded_bytes_response("image/x-icon", MEDIA_HANDCLOSED_CUR),
        "handdelete.cur" => embedded_bytes_response("image/x-icon", MEDIA_HANDDELETE_CUR),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

use crate::behavior_runner::BehaviorRunner;
use crate::eth_can_bridge::EthCanBridge;
use crate::module_manager::ModuleManager;
use crate::types::{CanFrameEvent, ModulesConfigFile, NetworkConfig, WsEvent};
use crate::updater;
use crate::usb_can_bridge::UsbCanBridge;

#[derive(Clone)]
pub struct AppState {
    pub profiles_dir: PathBuf,
    pub network_config_path: PathBuf,
    pub active_mode: Arc<Mutex<String>>,
    pub eth_bridge: EthCanBridge,
    pub usb_bridge: UsbCanBridge,
    pub module_manager: ModuleManager,
    pub behavior_runner: BehaviorRunner,
    pub ws_tx: broadcast::Sender<WsEvent>,
    pub gamepad_browser_last_input: Arc<Mutex<Option<Instant>>>,
    pub can_log_tx: broadcast::Sender<WsEvent>,
    pub rx_tx: broadcast::Sender<CanFrameEvent>,
    pub latest_can_rx: Arc<Mutex<HashMap<u32, CanFrameEvent>>>,
    pub send_can_fn: Arc<dyn Fn(u16, &[u8], &str, bool) + Send + Sync>,
}

/// 実行ファイルまたはカレントディレクトリからプロジェクトルートを自動検出
pub fn resolve_project_root() -> PathBuf {
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("index.html").exists() {
            return cwd;
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        let mut dir = exe_path.parent().map(|p| p.to_path_buf());
        while let Some(d) = dir {
            if d.join("index.html").exists() {
                return d;
            }
            dir = d.parent().map(|p| p.to_path_buf());
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// HTTP REST API + WebSocket サーバーを起動
pub async fn start_altair_server(bind_ip: std::net::IpAddr, port: u16) -> Result<AppState, String> {
    let project_root = resolve_project_root();
    sync_embedded_python_runtime(&project_root);
    let config_path = project_root.join("config").join("modules_config.json");
    let profiles_dir = project_root.join("profiles");
    let network_config_path = project_root.join("network_config.json");

    let _ = fs::create_dir_all(project_root.join("config"));
    let _ = fs::create_dir_all(&profiles_dir);

    let net_cfg: NetworkConfig = if network_config_path.exists() {
        fs::read_to_string(&network_config_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        NetworkConfig::default()
    };

    let (ws_tx, _) = broadcast::channel::<WsEvent>(2048);
    let (can_log_tx, _) = broadcast::channel::<WsEvent>(2048);
    let (rx_tx, _) = broadcast::channel::<CanFrameEvent>(2048);

    let active_mode = Arc::new(Mutex::new("eth".to_string()));

    let eth_bridge = EthCanBridge::new(
        net_cfg.target_ip,
        net_cfg.target_port,
        net_cfg.can_channel,
        ws_tx.clone(),
        rx_tx.clone(),
    );
    let usb_bridge = UsbCanBridge::new(ws_tx.clone(), rx_tx.clone());

    let eth_for_send = eth_bridge.clone();
    let usb_for_send = usb_bridge.clone();
    let mode_for_send = active_mode.clone();

    let send_can_fn: Arc<dyn Fn(u16, &[u8], &str, bool) + Send + Sync> =
        Arc::new(move |id: u16, data: &[u8], channel: &str, is_config: bool| {
            let mode = mode_for_send.lock().unwrap().clone();
            if mode == "usb" {
                usb_for_send.send_can_frame(id, data);
            } else {
                eth_for_send.send_can_frame(id, data, channel, is_config);
            }
        });

    let module_manager =
        ModuleManager::new(config_path.clone(), send_can_fn.clone(), ws_tx.clone());
    {
        let usb_for_ext = usb_bridge.clone();
        let eth_for_ext = eth_bridge.clone();
        let mode_for_ext = active_mode.clone();
        module_manager.set_ext_can_sender(Arc::new(move |ext_id: u32, data: &[u8]| {
            let mode = mode_for_ext.lock().unwrap().clone();
            if mode == "usb" {
                usb_for_ext.send_extended_frame(ext_id, data);
            } else {
                eth_for_ext.send_extended_frame(ext_id, data, "", false);
            }
        }));
        let usb_for_ext_ex = usb_bridge.clone();
        let eth_for_ext_ex = eth_bridge.clone();
        let mode_for_ext_ex = active_mode.clone();
        module_manager.set_ext_can_ex_sender(Arc::new(
            move |ext_id: u32, data: &[u8], ch: &str, is_config: bool| {
                let mode = mode_for_ext_ex.lock().unwrap().clone();
                if mode == "usb" {
                    usb_for_ext_ex.send_extended_frame(ext_id, data);
                } else {
                    eth_for_ext_ex.send_extended_frame(ext_id, data, ch, is_config);
                }
            },
        ));
    }
    let behavior_runner = BehaviorRunner::new(
        project_root.clone(),
        config_path.clone(),
        port,
        ws_tx.clone(),
    );
    let latest_can_rx: Arc<Mutex<HashMap<u32, CanFrameEvent>>> =
        Arc::new(Mutex::new(HashMap::new()));

    // CAN RX/TX イベント購読タスク (ModuleManager への通知 + 最新RXキャッシュ + WebUI CANログ配信)
    {
        let mut rx_sub = rx_tx.subscribe();
        let mm = module_manager.clone();
        let can_log_tx_clone = can_log_tx.clone();
        let latest_rx_clone = latest_can_rx.clone();
        tokio::spawn(async move {
            while let Ok(frame) = rx_sub.recv().await {
                if frame.direction == "RX" {
                    if let Ok(mut map) = latest_rx_clone.lock() {
                        map.insert(frame.id, frame.clone());
                    }
                    mm.handle_can_rx(&frame);
                }

                // 5ms周期のテレメトリ (角度FB -> 速度FB -> ステータス) を間引かずリアルタイム配信
                let data_hex: Vec<String> = frame
                    .data
                    .iter()
                    .map(|b| format!("{:02X}", b))
                    .collect();
                let log_line = format!(
                    "[{}] ({}) ID: 0x{:03X} [{}] {}",
                    frame.direction,
                    frame.channel,
                    frame.id,
                    frame.dlc,
                    data_hex.join(" ")
                );
                let _ = can_log_tx_clone.send(WsEvent::RawCanFrame { data: log_line });
            }
        });
    }

    // 1Hz ステータス定期配信タスク
    {
        let eth_b = eth_bridge.clone();
        let usb_b = usb_bridge.clone();
        let mode_c = active_mode.clone();
        let br = behavior_runner.clone();
        let ws_tx_clone = ws_tx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            loop {
                interval.tick().await;
                let mode = mode_c.lock().unwrap().clone();
                let can_st = if mode == "usb" {
                    usb_b.get_status()
                } else {
                    eth_b.get_status()
                };
                let _ = ws_tx_clone.send(WsEvent::CanStatus { data: can_st });
                let _ = ws_tx_clone.send(WsEvent::BehaviorStatus {
                    data: br.get_status_string(),
                });
            }
        });
    }

    // 起動時にバックグラウンドで GitHub Releases の新バージョン有無をチェック
    {
        let ws_tx_clone = ws_tx.clone();
        tokio::task::spawn_blocking(move || {
            let res = updater::check_github_update();
            if res.update_available {
                let _ = ws_tx_clone.send(WsEvent::BehaviorLog {
                    data: format!("[UPDATE] {}", res.message),
                });
            }
        });
    }

    let gamepad_browser_last_input = Arc::new(Mutex::new(None));

    // ネイティブゲームパッド監視サービスを起動 (イベント駆動のバックグラウンド取得)
    {
        let gp_service = crate::gamepad_service::GamepadService::new();
        gp_service.start(ws_tx.clone(), gamepad_browser_last_input.clone());
    }

    let state = AppState {
        profiles_dir,
        network_config_path,
        active_mode,
        eth_bridge,
        usb_bridge,
        module_manager,
        behavior_runner,
        ws_tx,
        gamepad_browser_last_input,
        can_log_tx,
        rx_tx,
        latest_can_rx,
        send_can_fn,
    };

    let app = Router::new()
        .route("/api/ports", get(api_ports))
        .route("/api/connect", post(api_connect_usb))
        .route("/api/eth_can/config", get(api_eth_config))
        .route("/api/eth_can/connect", post(api_eth_connect))
        .route("/api/eth_can/channel", post(api_eth_channel))
        .route("/api/eth_can/disconnect", post(api_eth_disconnect))
        .route("/api/start_control", post(api_start_control))
        .route("/api/behavior/start", post(api_behavior_start))
        .route("/api/behavior/stop", post(api_behavior_stop))
        .route("/api/behavior/save_blockly", post(api_save_blockly))
        .route("/api/behavior/list", get(api_behavior_list))
        .route("/api/behavior/open_folder", post(api_behavior_open_folder))
        .route("/api/behavior/create", post(api_behavior_create))
        .route("/api/behavior/delete", post(api_behavior_delete))
        .route(
            "/api/behavior/code",
            get(api_behavior_get_code).post(api_behavior_save_code),
        )
        .route("/api/behavior/open_vscode", post(api_behavior_open_vscode))
        .route(
            "/api/behavior/get_blockly_workspace",
            get(api_get_blockly_workspace),
        )
        .route("/api/profiles", get(api_profiles_list))
        .route("/api/profiles/load", post(api_profiles_load))
        .route("/api/profiles/save", post(api_profiles_save))
        .route("/api/profiles/delete", post(api_profiles_delete))
        .route("/api/config", get(api_get_config))
        .route("/api/config/update", post(api_update_config))
        .route("/api/update/check", get(api_update_check))
        .route("/api/update/apply", post(api_update_apply))
        .route("/api/open_external_url", post(api_open_external_url))
        .route("/api/system/restart", post(api_system_restart))
        .route("/api/system/uninstall", post(api_uninstall))
        .route("/api/system/emergency_stop", post(api_system_emergency_stop))
        .route("/api/open_url", post(api_open_url))
        .route("/ws", get(ws_handler))
        // UIファイルはexeに埋め込んで配信する
        // self_updateはexeしか置き換えないため、ディスク上のファイルを配信すると更新後も古い画面のままになる
        .route("/", get(serve_index_html))
        .route("/index.html", get(serve_index_html))
        .route("/css/styles.css", get(serve_styles_css))
        .route("/js/app.js", get(serve_app_js))
        .route("/js/gamepad.js", get(serve_gamepad_js))
        .route("/js/vendor/blockly.min.js", get(serve_blockly_js))
        .route("/js/vendor/python_compressed.js", get(serve_blockly_python_js))
        .route("/js/vendor/ja.js", get(serve_blockly_ja_js))
        .route("/js/vendor/media/:file", get(serve_blockly_media))
        .route("/css/vendor/fontawesome-all.min.css", get(serve_fontawesome_css))
        .route("/css/webfonts/:file", get(serve_webfont))
        .nest_service("/docs", ServeDir::new(project_root.join("docs")))
        // 全リクエストに Host / Origin 検証を掛けて、DNSリバインディングや
        // 外部サイトからのクロスサイトリクエスト (CSRF / WebSocket ハイジャック) を拒否する
        .layer(axum::middleware::from_fn(guard_host_and_origin))
        .with_state(state.clone());

    let addr = SocketAddr::new(bind_ip, port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("ポート {} のバインドに失敗しました: {}", port, e))?;

    tokio::spawn(async move {
        // axum 0.7 は既定で TCP_NODELAY を設定しないため、ゲームパッド入力のような小さな WS フレームが
        // Nagle アルゴリズムと遅延ACKの組み合わせで溜め込まれて遅延する。明示的に無効化する
        let _ = axum::serve(listener, app).tcp_nodelay(true).await;
    });

    Ok(state)
}

/// Host ヘッダからポート部分を取り除いたホスト名を返す
fn host_without_port(host: &str) -> &str {
    let host = host.trim();
    if let Some(rest) = host.strip_prefix('[') {
        // IPv6 リテラル: [::1]:8000
        return rest.split(']').next().unwrap_or("");
    }
    match host.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') && p.chars().all(|c| c.is_ascii_digit()) => h,
        _ => host,
    }
}

/// 接続を許可するホスト名か判定する
/// localhost と IP アドレス直指定のみ許可し、DNS 名経由のアクセス (DNSリバインディング) を拒否する。
/// mDNS 名などを使う場合は ALTAIR_ALLOWED_HOSTS にカンマ区切りで追加できる
fn is_allowed_host(host_header: &str) -> bool {
    let host = host_without_port(host_header).to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    std::env::var("ALTAIR_ALLOWED_HOSTS")
        .map(|list| {
            list.split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .any(|s| !s.is_empty() && s == host)
        })
        .unwrap_or(false)
}

/// Origin ヘッダが Host ヘッダと同一オリジンか判定する
fn origin_matches_host(origin: &str, host_header: &str) -> bool {
    let rest = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"));
    match rest {
        Some(o) => o.trim_end_matches('/').eq_ignore_ascii_case(host_header.trim()),
        None => false,
    }
}

async fn guard_host_and_origin(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let headers = req.headers();
    let host = headers
        .get(axum::http::header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !is_allowed_host(&host) {
        return (StatusCode::FORBIDDEN, "Forbidden host").into_response();
    }
    // Python Behavior など Origin を送らないクライアントは許可し、
    // ブラウザからの別オリジン (外部サイト / null) のリクエストは拒否する
    if let Some(origin) = headers.get(axum::http::header::ORIGIN) {
        let origin = origin.to_str().unwrap_or("");
        if !origin_matches_host(origin, &host) {
            return (StatusCode::FORBIDDEN, "Cross-origin request rejected").into_response();
        }
    }
    next.run(req).await
}

async fn api_ports() -> impl IntoResponse {
    let ports = tokio::task::spawn_blocking(UsbCanBridge::get_available_ports)
        .await
        .unwrap_or_default();
    Json(json!({ "ports": ports }))
}

#[derive(Deserialize)]
struct ConnectUsbReq {
    #[serde(default)]
    port: String,
    #[serde(default)]
    auto_connect: bool,
}

async fn api_connect_usb(
    State(state): State<AppState>,
    Json(req): Json<ConnectUsbReq>,
) -> impl IntoResponse {
    if req.port.trim().is_empty() && !req.auto_connect {
        state.usb_bridge.disconnect();
        return Json(json!({
            "success": true,
            "message": "USB-CAN を切断しました。"
        }));
    }

    state.eth_bridge.disconnect();
    *state.active_mode.lock().unwrap() = "usb".to_string();

    let port = req.port.clone();
    let auto = req.auto_connect;
    let usb = state.usb_bridge.clone();

    let res = tokio::task::spawn_blocking(move || usb.connect(port, auto))
        .await
        .unwrap_or_else(|e| Err(format!("スレッドエラー: {}", e)));

    match res {
        Ok(msg) => Json(json!({ "success": true, "message": msg })),
        Err(err) => Json(json!({ "success": false, "message": err })),
    }
}

async fn api_eth_config(State(state): State<AppState>) -> impl IntoResponse {
    let (ip, port, ch) = state.eth_bridge.get_config();
    Json(json!({
        "target_ip": ip,
        "target_port": port,
        "can_channel": ch
    }))
}

#[derive(Deserialize)]
struct ConnectEthReq {
    target_ip: Option<String>,
    target_port: Option<u16>,
    can_channel: Option<String>,
}

async fn api_eth_connect(
    State(state): State<AppState>,
    Json(req): Json<ConnectEthReq>,
) -> impl IntoResponse {
    let ip = req
        .target_ip
        .unwrap_or_else(|| "192.168.2.123".to_string())
        .trim()
        .to_string();
    let port = req.target_port.unwrap_or(5000);

    let (_, _, current_ch) = state.eth_bridge.get_config();
    let ch = req
        .can_channel
        .map(|c| state.eth_bridge.set_can_channel(c))
        .unwrap_or(current_ch);

    let net_cfg = NetworkConfig {
        target_ip: ip.clone(),
        target_port: port,
        can_channel: ch.clone(),
    };
    if let Ok(s) = serde_json::to_string_pretty(&net_cfg) {
        let _ = fs::write(&state.network_config_path, s);
    }

    state.usb_bridge.disconnect();
    *state.active_mode.lock().unwrap() = "eth".to_string();

    let eth = state.eth_bridge.clone();
    let res = tokio::task::spawn_blocking(move || eth.connect(ip, port, Some(ch)))
        .await
        .unwrap_or_else(|e| Err(format!("スレッドエラー: {}", e)));

    match res {
        Ok(msg) => Json(json!({ "success": true, "message": msg })),
        Err(err) => Json(json!({ "success": false, "message": err })),
    }
}

#[derive(Deserialize)]
struct SetEthChannelReq {
    can_channel: String,
}

async fn api_eth_channel(
    State(state): State<AppState>,
    Json(req): Json<SetEthChannelReq>,
) -> impl IntoResponse {
    let ch = state.eth_bridge.set_can_channel(req.can_channel);
    let (ip, port, _) = state.eth_bridge.get_config();
    let net_cfg = NetworkConfig {
        target_ip: ip,
        target_port: port,
        can_channel: ch.clone(),
    };
    if let Ok(s) = serde_json::to_string_pretty(&net_cfg) {
        let _ = fs::write(&state.network_config_path, s);
    }
    let ch_label = match ch.as_str() {
        "can2" => "CAN2",
        "both" => "CAN1 + CAN2",
        _ => "CAN1",
    };
    Json(json!({
        "success": true,
        "can_channel": ch,
        "message": format!("Ethernet-CAN の使用チャンネルを {} に設定しました。", ch_label)
    }))
}

async fn api_eth_disconnect(State(state): State<AppState>) -> impl IntoResponse {
    state.eth_bridge.disconnect();
    Json(json!({
        "success": true,
        "message": "Ethernet-CAN の接続を切断しました。"
    }))
}

async fn api_start_control(State(state): State<AppState>) -> impl IntoResponse {
    match state.module_manager.start_control().await {
        Ok(msg) => Json(json!({ "success": true, "message": msg })),
        Err(err) => Json(json!({ "success": false, "message": err })),
    }
}

#[derive(Deserialize)]
struct BehaviorStartReq {
    behavior_name: String,
}

async fn api_behavior_start(
    State(state): State<AppState>,
    Json(req): Json<BehaviorStartReq>,
) -> impl IntoResponse {
    state.module_manager.resume_control_if_ready();
    match state.behavior_runner.start_behavior(&req.behavior_name) {
        Ok(msg) => Json(json!({ "success": true, "message": msg })),
        Err(err) => Json(json!({ "success": false, "message": err })),
    }
}

async fn api_behavior_stop(State(state): State<AppState>) -> impl IntoResponse {
    let msg = state.behavior_runner.stop_behavior();
    state.module_manager.stop_modules_keep_running();
    Json(json!({ "success": true, "message": msg }))
}

#[derive(Deserialize)]
struct SaveBlocklyReq {
    #[serde(default)]
    code: String,
    #[serde(default)]
    xml: String,
}

async fn api_save_blockly(
    State(state): State<AppState>,
    Json(req): Json<SaveBlocklyReq>,
) -> impl IntoResponse {
    match state.behavior_runner.save_blockly(&req.code, &req.xml) {
        Ok(msg) => (
            StatusCode::OK,
            Json(json!({ "success": true, "message": msg })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

async fn api_behavior_list(State(state): State<AppState>) -> impl IntoResponse {
    match state.behavior_runner.list_behaviors() {
        Ok(list) => Json(json!({ "success": true, "behaviors": list })),
        Err(err) => Json(json!({ "success": false, "behaviors": [], "error": err })),
    }
}

async fn api_behavior_open_folder(State(state): State<AppState>) -> impl IntoResponse {
    let dir = state.behavior_runner.get_behaviors_dir();
    let path_str = dir.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(&path_str)
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open")
            .arg(&path_str)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg(&path_str)
            .spawn();
    }

    Json(json!({
        "success": true,
        "message": format!("フォルダーを開きました: {}", path_str)
    }))
}

#[derive(Deserialize)]
struct BehaviorNameReq {
    name: String,
}

async fn api_behavior_create(
    State(state): State<AppState>,
    Json(req): Json<BehaviorNameReq>,
) -> impl IntoResponse {
    match state.behavior_runner.create_behavior_file(&req.name) {
        Ok((fname, code)) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "name": fname,
                "code": code,
                "message": format!("新規スクリプト '{}' を作成しました。", fname)
            })),
        ),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

async fn api_behavior_delete(
    State(state): State<AppState>,
    Json(req): Json<BehaviorNameReq>,
) -> impl IntoResponse {
    match state.behavior_runner.delete_behavior_file(&req.name) {
        Ok(fname) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "name": fname,
                "message": format!("スクリプト '{}' を削除しました。", fname)
            })),
        ),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

#[derive(Deserialize)]
struct GetBehaviorCodeQuery {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct SaveBehaviorCodeReq {
    name: String,
    code: String,
}

#[derive(Deserialize)]
struct OpenVscodeReq {
    name: String,
    #[serde(default)]
    line: Option<usize>,
}

async fn api_behavior_get_code(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<GetBehaviorCodeQuery>,
) -> impl IntoResponse {
    match state.behavior_runner.get_behavior_code(&q.name) {
        Ok(code) => (
            StatusCode::OK,
            Json(json!({ "success": true, "name": q.name, "code": code })),
        ),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

async fn api_behavior_save_code(
    State(state): State<AppState>,
    Json(req): Json<SaveBehaviorCodeReq>,
) -> impl IntoResponse {
    match state.behavior_runner.save_behavior_code(&req.name, &req.code) {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": format!("スクリプト '{}' を保存しました。", req.name)
            })),
        ),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

async fn api_behavior_open_vscode(
    State(state): State<AppState>,
    Json(req): Json<OpenVscodeReq>,
) -> impl IntoResponse {
    // name を検証せずに cmd /c へ渡していたため、"a&calc" のような名前でコマンドインジェクションや
    // user_behaviors 外のパス指定が可能だった。Behavior と同じファイル名検証を通す
    let safe_name = match BehaviorRunner::sanitize_py_filename(&req.name) {
        Ok(n) => n,
        Err(e) => return Json(json!({ "success": false, "message": e })),
    };
    let script_path = state.behavior_runner.get_behaviors_dir().join(&safe_name);
    let target = if let Some(line) = req.line {
        format!("{}:{}", script_path.to_string_lossy(), line)
    } else {
        script_path.to_string_lossy().to_string()
    };

    let mut cmd = Command::new("cmd");
    cmd.args(&["/c", "code", "-g", &target]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.spawn() {
        Ok(_) => Json(json!({
            "success": true,
            "message": format!("VSCodeで開きました: {}", target)
        })),
        Err(e) => Json(json!({
            "success": false,
            "message": format!("VSCodeの起動に失敗しました: {}", e)
        })),
    }
}

async fn api_get_blockly_workspace(State(state): State<AppState>) -> impl IntoResponse {
    let xml = state.behavior_runner.get_blockly_workspace();
    Json(json!({ "success": true, "xml": xml }))
}

async fn api_profiles_list(State(state): State<AppState>) -> impl IntoResponse {
    let mut profiles = Vec::new();
    if let Ok(entries) = fs::read_dir(&state.profiles_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = fname.strip_suffix(".json") {
                profiles.push(stem.to_string());
            }
        }
    }
    profiles.sort();
    Json(json!({ "profiles": profiles }))
}

async fn api_profiles_load(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let name = params.get("name").cloned().unwrap_or_default();
    let safe_name = PathBuf::from(&name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if safe_name.is_empty() || safe_name.contains("..") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "detail": "不正なプロファイル名です。" })),
        );
    }
    let src = state.profiles_dir.join(format!("{}.json", safe_name));
    if !src.exists() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "success": false, "detail": "プロファイルが見つかりません。" })),
        );
    }

    match fs::read_to_string(&src)
        .map_err(|e| e.to_string())
        .and_then(|s| serde_json::from_str::<ModulesConfigFile>(&s).map_err(|e| e.to_string()))
        .and_then(|cfg| state.module_manager.update_config(cfg))
    {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": format!("プロファイル '{}' を正常に適用しました。", safe_name)
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "success": false, "detail": err })),
        ),
    }
}

async fn api_profiles_save(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let name = params.get("name").cloned().unwrap_or_default();
    let safe_name = PathBuf::from(&name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if safe_name.is_empty() || safe_name.contains("..") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "detail": "不正なプロファイル名です。" })),
        );
    }

    let dst = state.profiles_dir.join(format!("{}.json", safe_name));
    let cfg = state.module_manager.get_config();
    match serde_json::to_string_pretty(&cfg)
        .map_err(|e| e.to_string())
        .and_then(|s| fs::write(&dst, s).map_err(|e| e.to_string()))
    {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": format!("プロファイル '{}' を保存しました。", safe_name)
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "success": false, "detail": err })),
        ),
    }
}

async fn api_profiles_delete(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let name = params.get("name").cloned().unwrap_or_default();
    let safe_name = PathBuf::from(&name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if safe_name.is_empty() || safe_name.contains("..") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "success": false, "detail": "不正なプロファイル名です。" })),
        );
    }
    let target = state.profiles_dir.join(format!("{}.json", safe_name));
    if !target.exists() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "success": false, "detail": "削除対象のプロファイルが見つかりません。" })),
        );
    }
    match fs::remove_file(&target) {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": format!("プロファイル '{}' を削除しました。", safe_name)
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "success": false, "detail": err.to_string() })),
        ),
    }
}

async fn api_get_config(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.module_manager.get_config())
}

async fn api_update_config(
    State(state): State<AppState>,
    Json(cfg): Json<ModulesConfigFile>,
) -> impl IntoResponse {
    match state.module_manager.update_config(cfg) {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({ "success": true, "message": "設定を更新しました。" })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "success": false, "message": err })),
        ),
    }
}

async fn api_update_check() -> impl IntoResponse {
    let res = tokio::task::spawn_blocking(updater::check_github_update)
        .await
        .unwrap_or_else(|e| updater::UpdateCheckResult {
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            latest_version: env!("CARGO_PKG_VERSION").to_string(),
            update_available: false,
            release_notes: String::new(),
            message: format!("チェック失敗: {}", e),
        });
    Json(res)
}

async fn api_update_apply(State(state): State<AppState>) -> impl IntoResponse {
    let _ = state.ws_tx.send(WsEvent::BehaviorLog {
        data: "[UPDATE] 最新リリースのダウンロードおよび適用を開始しました...".to_string(),
    });

    let res = tokio::task::spawn_blocking(updater::apply_github_update)
        .await
        .unwrap_or_else(|e| Err(format!("スレッドエラー: {}", e)));

    match res {
        Ok(info) => {
            let _ = state.ws_tx.send(WsEvent::BehaviorLog {
                data: format!("[UPDATE] {}", info.message),
            });
            Json(json!({
                "success": true,
                "updated": info.updated,
                "version": info.version,
                "message": info.message
            }))
        }
        Err(err) => {
            let _ = state.ws_tx.send(WsEvent::BehaviorLog {
                data: format!("[ERROR] アップデート失敗: {}", err),
            });
            Json(json!({
                "success": false,
                "updated": false,
                "version": "",
                "message": err
            }))
        }
    }
}

/// 実行中のアプリケーションプロセスを再起動する
fn restart_current_process() -> Result<(), String> {
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("実行中プロセスのパス取得に失敗しました: {}", e))?;
    let args: Vec<String> = std::env::args().skip(1).collect();

    #[cfg(target_os = "windows")]
    {
        let exe_path = current_exe.to_string_lossy().to_string();
        let arg_str = if args.is_empty() {
            String::new()
        } else {
            let escaped_args: Vec<String> = args
                .iter()
                .map(|a| format!("'{}'", a.replace('\'', "''")))
                .collect();
            format!(" -ArgumentList {}", escaped_args.join(","))
        };
        // PowerShellのシングルクォートでパスを囲み、cmd.exe由来のバックスラッシュ誤認識やstartコマンドのエラーを完全に防ぐ
        let ps_script = format!(
            "Start-Sleep -Milliseconds 800; Start-Process -FilePath '{}'{}",
            exe_path.replace('\'', "''"),
            arg_str
        );

        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &ps_script,
        ]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map_err(|e| format!("再起動プロセスの起動に失敗しました: {}", e))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = Command::new(&current_exe);
        cmd.args(&args);
        cmd.spawn()
            .map_err(|e| format!("再起動プロセスの起動に失敗しました: {}", e))?;
    }

    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        std::process::exit(0);
    });

    Ok(())
}

async fn api_system_restart() -> impl IntoResponse {
    match restart_current_process() {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": "再起動を開始しました。"
            })),
        ),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "success": false,
                "message": e
            })),
        ),
    }
}

async fn api_system_emergency_stop(State(state): State<AppState>) -> impl IntoResponse {
    let _ = state.behavior_runner.stop_behavior();
    state.module_manager.emergency_stop_all();
    Json(json!({
        "success": true,
        "message": "全モータおよびプログラムを非常停止しました。"
    }))
}

async fn api_uninstall() -> impl IntoResponse {
    let root = resolve_project_root();
    let uninstaller = root.join("unins000.exe");
    if uninstaller.exists() {
        let spawn_res = std::process::Command::new(&uninstaller).spawn();
        match spawn_res {
            Ok(_) => (
                StatusCode::OK,
                Json(json!({
                    "success": true,
                    "message": "アンインストーラーを起動しました。画面の指示に従って操作してください。"
                })),
            ),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "success": false,
                    "message": format!("アンインストーラーの起動に失敗しました: {}", e)
                })),
            ),
        }
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(json!({
                "success": false,
                "message": "インストーラー形式でインストールされた環境 (unins000.exe) が見つかりませんでした。Windowsの「設定」>「インストールされているアプリ」を確認してください。"
            })),
        )
    }
}

#[derive(Deserialize)]
struct OpenUrlReq {
    url: String,
}

async fn api_open_url(Json(req): Json<OpenUrlReq>) -> impl IntoResponse {
    let url = req.url.trim().to_string();
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Json(json!({ "success": false, "message": "無効なURLです。" }));
    }
    // 以前は cmd /C start に渡していたため "http://x&calc" のような URL で任意コマンドが実行できた。
    // シェルの特殊文字や空白/制御文字を含む URL は拒否し、シェルを経由せずに開く
    if url
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || "\"'<>^&|%!`(){};,".contains(c))
    {
        return Json(json!({ "success": false, "message": "URLに使用できない文字が含まれています。" }));
    }

    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("rundll32.exe")
            .arg("url.dll,FileProtocolHandler")
            .arg(&url)
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&url).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&url).spawn();
    }

    Json(json!({ "success": true }))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<HashMap<String, String>>,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let filter = params.get("filter").cloned().unwrap_or_default();
    ws.on_upgrade(move |socket| handle_ws_client(socket, state, filter))
}

fn parse_standard_can_id(v: Option<&Value>) -> Option<u16> {
    let val = v?;
    let raw = if let Some(n) = val.as_u64() {
        n
    } else if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if let Some(hex) = trimmed
            .strip_prefix("0x")
            .or_else(|| trimmed.strip_prefix("0X"))
        {
            u64::from_str_radix(hex, 16).ok()?
        } else {
            trimmed.parse::<u64>().ok()?
        }
    } else {
        return None;
    };
    if (1..=0x7FF).contains(&raw) {
        Some(raw as u16)
    } else {
        None
    }
}

async fn handle_ws_client(socket: WebSocket, state: AppState, filter: String) {
    let is_behavior_client = filter == "behavior";
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.ws_tx.subscribe();
    let subscribed_can_ids: Arc<Mutex<HashSet<u16>>> = Arc::new(Mutex::new(HashSet::new()));
    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::channel::<WsEvent>(256);

    // 初回接続時に現在のCANステータスとBehaviorステータスを送信
    {
        let mode = state.active_mode.lock().unwrap().clone();
        let can_st = if mode == "usb" {
            state.usb_bridge.get_status()
        } else {
            state.eth_bridge.get_status()
        };
        if let Ok(txt) = serde_json::to_string(&WsEvent::CanStatus { data: can_st }) {
            let _ = sender.send(Message::Text(txt)).await;
        }
        if let Ok(txt) = serde_json::to_string(&WsEvent::BehaviorStatus {
            data: state.behavior_runner.get_status_string(),
        }) {
            let _ = sender.send(Message::Text(txt)).await;
        }
    }

    let mm = state.module_manager.clone();
    let ws_tx = state.ws_tx.clone();
    let send_can_fn = state.send_can_fn.clone();
    let eth_bridge = state.eth_bridge.clone();
    let latest_can_rx = state.latest_can_rx.clone();
    let subscribed_for_send = subscribed_can_ids.clone();

    let send_task = tokio::spawn(async move {
        let is_behavior = filter == "behavior";
        let mut last_mdd_feedback_sent = tokio::time::Instant::now();
        let mut last_robomas_feedback_sent: std::collections::HashMap<String, tokio::time::Instant> =
            std::collections::HashMap::new();
        let mut last_robostride_feedback_sent: std::collections::HashMap<String, tokio::time::Instant> =
            std::collections::HashMap::new();
        let mut last_vesc_feedback_sent: std::collections::HashMap<String, tokio::time::Instant> =
            std::collections::HashMap::new();
        let mut last_can_rx_sent: std::collections::HashMap<u32, tokio::time::Instant> =
            std::collections::HashMap::new();

        if is_behavior {
            // Python Behavior クライアント: 制御/ゲームパッド/フィードバック + 購読要求されたCAN RXのみ配信
            let mut can_rx_sub = state.rx_tx.subscribe();
            loop {
                let ev = tokio::select! {
                    res = rx.recv() => {
                        match res {
                            Ok(ev) => ev,
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                    maybe_direct = direct_rx.recv() => {
                        match maybe_direct {
                            Some(ev) => ev,
                            None => break,
                        }
                    }
                    res = can_rx_sub.recv() => {
                        let frame = match res {
                            Ok(f) => f,
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        };
                        if frame.direction != "RX" {
                            continue;
                        }
                        let is_subscribed = subscribed_for_send
                            .lock()
                            .map(|s| s.contains(&(frame.id as u16)))
                            .unwrap_or(false);
                        if !is_subscribed {
                            continue;
                        }
                        let now = tokio::time::Instant::now();
                        if let Some(prev) = last_can_rx_sent.get(&frame.id) {
                            if now.duration_since(*prev) < Duration::from_millis(2) {
                                continue;
                            }
                        }
                        last_can_rx_sent.insert(frame.id, now);
                        WsEvent::CanRxFrame {
                            id: frame.id,
                            is_extended: frame.is_extended,
                            data: frame.data,
                            channel: frame.channel,
                        }
                    }
                };
                match &ev {
                    WsEvent::RawCanFrame { .. } => continue,
                    WsEvent::MddFeedback { .. } => {
                        // Python Behavior への MddFeedback 送信を最大 20Hz (50ms) にスロットリング
                        if last_mdd_feedback_sent.elapsed() < Duration::from_millis(50) {
                            continue;
                        }
                        last_mdd_feedback_sent = tokio::time::Instant::now();
                    }
                    WsEvent::RobomasFeedback { name, .. } => {
                        // モーター単位で最大 50Hz (20ms) にスロットリング
                        let now = tokio::time::Instant::now();
                        if let Some(prev) = last_robomas_feedback_sent.get(name) {
                            if now.duration_since(*prev) < Duration::from_millis(20) {
                                continue;
                            }
                        }
                        last_robomas_feedback_sent.insert(name.clone(), now);
                    }
                    WsEvent::RobStrideFeedback { name, .. } => {
                        let now = tokio::time::Instant::now();
                        if let Some(prev) = last_robostride_feedback_sent.get(name) {
                            if now.duration_since(*prev) < Duration::from_millis(20) {
                                continue;
                            }
                        }
                        last_robostride_feedback_sent.insert(name.clone(), now);
                    }
                    WsEvent::VescFeedback { name, .. } => {
                        let now = tokio::time::Instant::now();
                        if let Some(prev) = last_vesc_feedback_sent.get(name) {
                            if now.duration_since(*prev) < Duration::from_millis(20) {
                                continue;
                            }
                        }
                        last_vesc_feedback_sent.insert(name.clone(), now);
                    }
                    _ => {}
                }
                if let Ok(txt) = serde_json::to_string(&ev) {
                    if sender.send(Message::Text(txt)).await.is_err() {
                        break;
                    }
                }
            }
        } else {
            // WebUI クライアント: 制御イベントと生CANログの両方を配信
            let mut can_rx = state.can_log_tx.subscribe();
            loop {
                tokio::select! {
                    res = rx.recv() => {
                        let ev = match res {
                            Ok(ev) => ev,
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        };
                        if let Ok(txt) = serde_json::to_string(&ev) {
                            if sender.send(Message::Text(txt)).await.is_err() {
                                break;
                            }
                        }
                    }
                    res = can_rx.recv() => {
                        let ev = match res {
                            Ok(ev) => ev,
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        };
                        if let Ok(txt) = serde_json::to_string(&ev) {
                            if sender.send(Message::Text(txt)).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if let Message::Text(text) = msg {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match msg_type {
                    "raw_can_tx" => {
                        if let Some(can_id) = parse_standard_can_id(val.get("id")) {
                            if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                                let bytes: Vec<u8> = arr
                                    .iter()
                                    .take(8)
                                    .map(|x| x.as_u64().unwrap_or(0).min(255) as u8)
                                    .collect();
                                let req_ch = val
                                    .get("channel")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("default")
                                    .trim()
                                    .to_ascii_lowercase();
                                let eff_ch = match req_ch.as_str() {
                                    "can1" | "can2" | "both" => req_ch,
                                    _ => eth_bridge.get_config().2,
                                };
                                (send_can_fn)(can_id, &bytes, &eff_ch, false);
                            }
                        }
                    }
                    "subscribe_can_id" => {
                        if let Some(can_id) = parse_standard_can_id(val.get("id")) {
                            if let Ok(mut set) = subscribed_can_ids.lock() {
                                set.insert(can_id);
                            }
                            if let Ok(map) = latest_can_rx.lock() {
                                if let Some(frame) = map.get(&(can_id as u32)) {
                                    let _ = direct_tx.try_send(WsEvent::CanRxFrame {
                                        id: frame.id,
                                        is_extended: frame.is_extended,
                                        data: frame.data.clone(),
                                        channel: frame.channel.clone(),
                                    });
                                }
                            }
                        }
                    }
                    "mdd_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if let Some(arr) = val.get("targets").and_then(|v| v.as_array()) {
                            let targets: Vec<f64> =
                                arr.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
                            mm.set_mdd_command(name, &targets);
                        }
                    }
                    "mdd_control_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let cmd_type = val.get("cmd_type").and_then(|v| v.as_u64()).unwrap_or(0) as u8;
                        let ch_mask = val.get("ch_mask").and_then(|v| v.as_u64()).unwrap_or(0x0F) as u8;
                        let preset_deg = val.get("preset_deg").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let _ = mm.send_mdd_command(name, cmd_type, ch_mask, preset_deg);
                    }
                    "mdd_set_mode" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let enable = val.get("enable").and_then(|v| v.as_bool()).unwrap_or(true);
                        if let Some(arr) = val.get("modes").and_then(|v| v.as_array()) {
                            let mut modes = [0u8; 4];
                            for i in 0..4 {
                                modes[i] = arr.get(i).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
                            }
                            let _ = mm.send_mdd_mode_single(name, modes, enable);
                        }
                    }
                    "mdd_set_pid" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let ch = val.get("channel").and_then(|v| v.as_u64()).unwrap_or(1) as u8;
                        let p = val.get("p").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let i = val.get("i").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let d = val.get("d").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let dir = val.get("direction").and_then(|v| v.as_i64()).unwrap_or(1) as i32;
                        let max_pwm = val.get("max_pwm").and_then(|v| v.as_u64()).unwrap_or(99) as u8;
                        let _ = mm.send_mdd_pid_single(name, ch, p, i, d, dir, max_pwm);
                    }
                    "mdd_apply_params" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let _ = mm.send_mdd_params_live(name);
                    }
                    "servo_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if let Some(arr) = val.get("angles").and_then(|v| v.as_array()) {
                            let angles: Vec<f64> =
                                arr.iter().map(|x| x.as_f64().unwrap_or(90.0)).collect();
                            mm.set_servo_command(name, &angles);
                        }
                    }
                    "solenoid_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if let Some(arr) = val.get("valves").and_then(|v| v.as_array()) {
                            let valves: Vec<bool> =
                                arr.iter().map(|x| x.as_bool().unwrap_or(false)).collect();
                            mm.set_solenoid_command(name, &valves);
                        }
                    }
                    "robomas_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let target = val.get("target").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let mode = val.get("mode").and_then(|v| v.as_str());
                        mm.set_robomas_command(name, target, mode);
                    }
                    "robomas_reset_zero" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        mm.reset_robomas_zero(name);
                    }
                    "robostride_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let target = val.get("target").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let mode = val.get("mode").and_then(|v| v.as_str());
                        let kp = val.get("kp").and_then(|v| v.as_f64()).unwrap_or(20.0);
                        let kd = val.get("kd").and_then(|v| v.as_f64()).unwrap_or(1.0);
                        let torque_ff = val.get("torque_ff").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let enable = val.get("enable").and_then(|v| v.as_bool()).unwrap_or(true);
                        mm.set_robostride_command(name, target, mode, kp, kd, torque_ff, enable);
                    }
                    "robostride_reset_zero" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        mm.reset_robostride_zero(name);
                    }
                    "vesc_cmd" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let target = val.get("target").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let mode = val.get("mode").and_then(|v| v.as_str());
                        mm.set_vesc_command(name, target, mode);
                    }
                    "vesc_reset_zero" => {
                        let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        mm.reset_vesc_zero(name);
                    }
                    "gamepad_input" | "gamepad_state" => {
                        if !is_behavior_client {
                            match state.gamepad_browser_last_input.lock() {
                                Ok(mut last_input) => *last_input = Some(Instant::now()),
                                Err(error) => eprintln!(
                                    "[WARN] ブラウザーゲームパッド状態の更新に失敗しました: {}",
                                    error
                                ),
                            }
                        }

                        let buttons: Vec<bool> = val
                            .get("buttons")
                            .and_then(|v| v.as_array())
                            .map(|a| a.iter().map(|x| x.as_bool().unwrap_or(false)).collect())
                            .unwrap_or_default();
                        let axes: Vec<f64> = val
                            .get("axes")
                            .and_then(|v| v.as_array())
                            .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect())
                            .unwrap_or_default();

                        // Python Behavior などの他クライアントへゲームパッド入力を転送
                        // source を "browser" にして、WebUI がネイティブ入力と誤認しないようにする
                        let _ = ws_tx.send(WsEvent::GamepadInput {
                            buttons,
                            axes,
                            source: Some("browser".to_string()),
                        });
                    }
                    _ => {}
                }
            }
        }
    }

    send_task.abort();

    // Python Behavior の WS が切断された (異常終了 / ハングによる強制終了など) 場合、
    // 最後に送られた目標値が制御ループで送り続けられてロボットが暴走しないよう目標値をゼロにする
    if is_behavior_client {
        mm.stop_modules_keep_running();
    }
}

#[derive(serde::Deserialize)]
struct OpenExternalUrlReq {
    url: String,
}

/// 外部ブラウザで https URL を開く
async fn api_open_external_url(Json(req): Json<OpenExternalUrlReq>) -> impl IntoResponse {
    if !req.url.starts_with("https://") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "ok": false, "message": "https:// で始まるURLのみ指定できます" })),
        );
    }
    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("cmd")
        .args(["/C", "start", "", &req.url])
        .spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg(&req.url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = std::process::Command::new("xdg-open").arg(&req.url).spawn();

    match res {
        Ok(_) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "ok": false, "message": format!("ブラウザ起動エラー: {}", e) })),
        ),
    }
}

