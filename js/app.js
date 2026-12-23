/* ==========================================================================
   Altair_module_system_control - フロントエンド メイン JavaScript
   機能: ビュー切り替え, REST API通信, WebSocket双方向通信, 動的カード描画, プロファイル管理
   ========================================================================== */

document.addEventListener("DOMContentLoaded", () => {
  // アプリケーションの状態管理
  const state = {
    ws: null,
    wsUrl: `ws://${window.location.host || (window.location.hostname + ":8000")}/ws`,
    config: { modules: [] },
    ports: [],
    profiles: [],
    canConnected: false,
    behaviorStatus: "IDLE",
    controlMode: "SETUP", // SETUP (送信待ち), SENDING (送信・応答待機中), CONTROL (制御中)
    isSendingParams: false,
    mddStatuses: {}, // 各MDDモジュールのマイコン側システム状態 (0=待機中, 1=制御実行中)
    moduleSendToggles: {}, // 各モジュールへのUI指令値の送信ON/OFFトグル状態
    moduleSendIntervals: {}, // UI操作送信ON時の定周期(20Hz)継続送信タイマー
    gamepadMappings: [], // コントローラーのマッピングデータ
  };

  // --- 1. DOM要素の取得 ---
  const el = {
    menuItems: document.querySelectorAll(".menu-item"),
    views: document.querySelectorAll(".content-view"),
    pageTitle: document.getElementById("page-title"),

    // 接続関連
    canStatusIndicator: document.getElementById("can-status-indicator"),
    groupConnectionSlcan: document.getElementById("group-connection-slcan"),
    slcanConnectionStatus: document.getElementById("slcan-connection-status"),
    tabModeEth: document.getElementById("tab-mode-eth"),
    tabModeUsb: document.getElementById("tab-mode-usb"),
    panelConnEth: document.getElementById("panel-conn-eth"),
    panelConnUsb: document.getElementById("panel-conn-usb"),
    txtEthIp: document.getElementById("txt-eth-ip"),
    txtEthPort: document.getElementById("txt-eth-port"),
    selEthCanChannel: document.getElementById("sel-eth-can-channel"),
    btnConnectEth: document.getElementById("btn-connect-eth"),
    btnDisconnectEth: document.getElementById("btn-disconnect-eth"),
    chkAutoConnect: document.getElementById("chk-auto-connect"),
    selCanPort: document.getElementById("sel-can-port"),
    btnRefreshPorts: document.getElementById("btn-refresh-ports"),
    btnConnectCan: document.getElementById("btn-connect-can"),
    btnDisconnectCan: document.getElementById("btn-disconnect-can"),
    btnEmergencyStop: document.getElementById("btn-emergency-stop"),
    selCanRate: document.getElementById("sel-can-rate"),
    hintCanRateUsb: document.getElementById("hint-can-rate-usb"),

    // パラメータ・モジュール管理
    chkAutoSendParams: document.getElementById("chk-auto-send-params"),
    btnSendParams: document.getElementById("btn-send-params"),
    lblControlModeStatus: document.getElementById("control-mode-status"),
    modulesContainer: document.getElementById("modules-container"),
    btnAddModuleModal: document.getElementById("btn-add-module-modal"),

    // プロファイル管理
    profileListUl: document.getElementById("profile-list-ul"),
    txtNewProfileName: document.getElementById("txt-new-profile-name"),
    btnSaveProfile: document.getElementById("btn-save-profile"),
    fileImportProfile: document.getElementById("file-import-profile"),
    btnExportProfile: document.getElementById("btn-export-profile"),

    // 動作プログラム(Behavior)関連
    selBehaviorScript: document.getElementById("sel-behavior-script"),
    btnStartBehavior: document.getElementById("btn-start-behavior"),
    btnStopBehavior: document.getElementById("btn-stop-behavior"),
    lblBehaviorStatus: document.getElementById("lbl-behavior-status"),
    behaviorTerminal: document.getElementById("behavior-terminal"),
    btnClearConsole: document.getElementById("btn-clear-console"),

    // システムログ関連
    canLogsTerminal: document.getElementById("can-logs-terminal"),
    canLogsTxTerminal: document.getElementById("can-logs-tx-terminal"),
    canLogsRxTerminal: document.getElementById("can-logs-rx-terminal"),
    canStreamContainer: document.getElementById("can-stream-container"),
    canStreamPanelTx: document.getElementById("can-stream-panel-tx"),
    canStreamPanelRx: document.getElementById("can-stream-panel-rx"),
    canStreamPanelAll: document.getElementById("can-stream-panel-all"),
    canSummaryTbody: document.getElementById("can-summary-tbody"),
    canStatTxCount: document.getElementById("can-stat-tx-count"),
    canStatRxCount: document.getElementById("can-stat-rx-count"),
    canStatIdCount: document.getElementById("can-stat-id-count"),
    canFilterDirGroup: document.getElementById("can-filter-dir-group"),
    canFilterIdSelect: document.getElementById("can-filter-id-select"),
    canFilterSearch: document.getElementById("can-filter-search"),
    canViewModeGroup: document.getElementById("can-view-mode-group"),
    btnPauseCanLogs: document.getElementById("btn-pause-can-logs"),
    btnClearCanLogs: document.getElementById("btn-clear-can-logs"),
    btnResetIdFilter: document.getElementById("btn-reset-id-filter"),

    // モジュール追加モーダル
    modal: document.getElementById("add-module-modal"),
    btnCloseModal: document.getElementById("btn-close-modal"),
    btnCancelModal: document.getElementById("btn-cancel-modal"),
    btnSaveModule: document.getElementById("btn-save-module"),
    modalModuleType: document.getElementById("modal-module-type"),
    modalRobomasGroup: document.getElementById("modal-robomas-group"),
    modalRobomasModel: document.getElementById("modal-robomas-model"),
    modalRobomasMode: document.getElementById("modal-robomas-mode"),
    modalRobostrideGroup: document.getElementById("modal-robostride-group"),
    modalRobostrideModel: document.getElementById("modal-robostride-model"),
    modalRobostrideMode: document.getElementById("modal-robostride-mode"),
    modalVescGroup: document.getElementById("modal-vesc-group"),
    modalVescModel: document.getElementById("modal-vesc-model"),
    modalVescMode: document.getElementById("modal-vesc-mode"),
    modalIdLabel: document.getElementById("modal-id-label"),
    modalModuleName: document.getElementById("modal-module-name"),
    modalModuleId: document.getElementById("modal-module-id"),
    modalModuleChannel: document.getElementById("modal-module-channel"),
    modalModuleDesc: document.getElementById("modal-module-desc"),
  };

  // モバイル版案内画面の「GitHub Releases を開く」ボタン
  const btnOpenMobileReleases = document.getElementById("btn-open-mobile-releases");
  if (btnOpenMobileReleases) {
    btnOpenMobileReleases.addEventListener("click", async () => {
      try {
        await fetch("/api/open_external_url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: "https://github.com/Altairu/Altair_module_system_control/releases",
          }),
        });
      } catch (e) {
        console.error("外部ブラウザ起動エラー:", e);
      }
    });
  }

  // Blocklyワークスペース参照（タブ表示時の再レイアウトに使用）
  let blocklyWorkspace = null;

  // --- 2. ビュー（画面）切り替えロジック ---
  function activateView(targetId) {
    if (!targetId) return;

    let activeMenuItem = null;
    el.menuItems.forEach(i => {
      if (i.getAttribute("data-target") === targetId) {
        i.classList.add("active");
        activeMenuItem = i;
      } else {
        i.classList.remove("active");
      }
    });

    el.views.forEach(view => {
      if (view.id === targetId) {
        view.classList.add("active");
        if (activeMenuItem && el.pageTitle) {
          el.pageTitle.textContent = activeMenuItem.textContent.trim();
        }
      } else {
        view.classList.remove("active");
      }
    });

    // Automationタブが初めて開かれたときにBlocklyを遅延初期化してアプリ起動を高速化
    if (targetId === "view-automation") {
      if (typeof initBlocklyIfNeeded === "function") {
        initBlocklyIfNeeded();
      }
      if (blocklyWorkspace && typeof Blockly !== "undefined") {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            Blockly.svgResize(blocklyWorkspace);
          });
        });
      }
    }

    // CANログ画面を開いた際に最新の履歴・集計を即座に描画する
    if (targetId === "view-logs") {
      canLogState.pendingStreamEntries = [];
      if (el.canStatTxCount) el.canStatTxCount.textContent = canLogState.txTotal;
      if (el.canStatRxCount) el.canStatRxCount.textContent = canLogState.rxTotal;
      if (el.canStatIdCount) el.canStatIdCount.textContent = canLogState.knownIds.size;
      renderCanSummaryTable();
      renderCanWatchTable();
      rebuildCanStreamTerminals();
    }

    // テレメトリ画面を開いた際にモジュール選択肢を更新
    if (targetId === "view-telemetry") {
      updateScopeModuleSelect();
    }

    // Sken技術資料タブを開いた際に初回のみiframeを読み込む
    if (targetId === "view-sken-docs" && typeof initSkenDocsIfNeeded === "function") {
      initSkenDocsIfNeeded();
    }
  }

  el.menuItems.forEach(item => {
    item.addEventListener("click", (e) => {
      const targetId = item.getAttribute("data-target");
      if (!targetId) return; // 外部リンクなどの場合は画面切り替えを行わない
      e.preventDefault();
      activateView(targetId);
    });
  });

  // --- 3. WebSocket 接続管理 ＆ メッセージング ---
  function connectWebSocket() {
    console.log("WebSocket接続を開始します: ", state.wsUrl);
    state.ws = new WebSocket(state.wsUrl);

    state.ws.onopen = () => {
      console.log("WebSocket接続が確立されました。");
      window.appWs = state.ws; // コントローラー（gamepad.js）との連携用にグローバルに共有
    };

    state.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        handleWsMessage(msg);
      } catch (err) {
        console.error("受信データのパースに失敗しました:", err);
      }
    };

    state.ws.onclose = () => {
      console.warn("WebSocket接続が切断されました。2秒後に再接続を試みます...");
      setTimeout(connectWebSocket, 2000);
    };

    state.ws.onerror = (err) => {
      console.error("WebSocketエラーが発生しました:", err);
    };
  }

  // 受信メッセージのディスパッチ
  function handleWsMessage(msg) {
    const type = msg.type;
    const data = msg.data;

    switch (type) {
      case "can_status":
        updateCanStatusUI(data);
        break;

      case "behavior_status":
        updateBehaviorStatusUI(data);
        break;

      case "behavior_log":
        appendTerminalLog(el.behaviorTerminal, data);
        break;

      case "mdd_feedback":
        updateMddCardFeedback(msg.name, data);
        break;

      case "robomas_feedback":
        updateRobomasCardFeedback(msg.name, data);
        break;
      case "robostride_feedback":
        updateRobostrideCardFeedback(msg.name, data);
        break;
      case "vesc_feedback":
        updateVescCardFeedback(msg.name, data);
        break;

      case "gamepad_input":
        // サーバーはブラウザ自身が送った入力も全クライアントへ転送するため、
        // source を見ずに時刻を更新すると自分のエコーを"バックエンド取得中"と誤認して送信を止め、
        // Python 側の入力が約1秒ごとにしか更新されなくなっていた。ネイティブ入力のときだけ更新する
        if (msg.source !== "native") break;
        window.backendGamepadLastReceived = Date.now();
        if (typeof window.updateGamepadMonitorFromBackend === "function") {
          window.updateGamepadMonitorFromBackend(msg.axes, msg.buttons);
        }
        break;

      case "raw_can_frame": // システム全体のCANログ用
        appendCanLog(data);
        break;
    }
  }

  // --- 4. 接続状態UIの更新 ---
  function updateCanStatusUI(data) {
    state.canConnected = data.is_connected;
    const dot = el.canStatusIndicator.querySelector(".status-dot");
    const text = el.canStatusIndicator.querySelector(".status-text");

    if (data.is_connected) {
      dot.className = data.error_message ? "status-dot warning" : "status-dot connected";
      text.textContent = `CAN: Connected (${data.active_port})`;
      if (el.btnConnectCan) el.btnConnectCan.disabled = true;
      if (el.btnDisconnectCan) el.btnDisconnectCan.disabled = false;
      if (el.btnConnectEth) el.btnConnectEth.disabled = true;
      if (el.btnDisconnectEth) el.btnDisconnectEth.disabled = false;

      // slcan接続グループのUI更新
      if (el.slcanConnectionStatus) {
        if (data.error_message) {
          el.slcanConnectionStatus.innerHTML = `状態: <span class="badge badge-warning" style="padding: 4px 8px; font-size: 11px;">${data.error_message}</span>`;
        } else {
          el.slcanConnectionStatus.innerHTML = `状態: <span class="badge badge-success" style="padding: 4px 8px; font-size: 11px;">接続完了 (${data.active_port})</span>`;
        }
      }
      if (el.groupConnectionSlcan) {
        el.groupConnectionSlcan.style.borderColor = data.error_message ? "var(--color-warning)" : "var(--success-color)";
        el.groupConnectionSlcan.style.boxShadow = "0 0 10px rgba(19, 115, 51, 0.1)";
      }
      if (data.error_message && data.error_message !== state.lastCanError) {
        state.lastCanError = data.error_message;
        appendTerminalLog(el.behaviorTerminal, `[CAN WARNING] ${data.error_message}`, "error-msg");
      } else if (!data.error_message) {
        state.lastCanError = "";
      }
    } else {
      dot.className = "status-dot disconnected";
      text.textContent = "CAN: Disconnected";
      if (el.btnConnectCan) el.btnConnectCan.disabled = false;
      if (el.btnDisconnectCan) el.btnDisconnectCan.disabled = true;
      if (el.btnConnectEth) el.btnConnectEth.disabled = false;
      if (el.btnDisconnectEth) el.btnDisconnectEth.disabled = true;

      // slcan接続グループのUI更新
      if (el.slcanConnectionStatus) {
        el.slcanConnectionStatus.innerHTML = `状態: <span class="badge badge-danger" style="padding: 4px 8px; font-size: 11px;">未接続</span>`;
      }
      if (el.groupConnectionSlcan) {
        el.groupConnectionSlcan.style.borderColor = "var(--border-light)";
        el.groupConnectionSlcan.style.boxShadow = "none";
      }

      if (data.error_message && data.error_message !== state.lastCanError) {
        state.lastCanError = data.error_message;
        appendTerminalLog(el.behaviorTerminal, `[CAN ERROR] ${data.error_message}`, "error-msg");
      } else if (!data.error_message) {
        state.lastCanError = "";
      }
    }
  }

  // --- 5. 動作プログラム状態UIの更新 ---
  function updateBehaviorStatusUI(status) {
    state.behaviorStatus = status;
    el.lblBehaviorStatus.textContent = status;

    // バッジ色の変更
    if (status.includes("RUNNING")) {
      el.lblBehaviorStatus.className = "badge badge-success";
      el.btnStartBehavior.disabled = true;
      el.btnStopBehavior.disabled = false;
    } else if (status === "IDLE") {
      el.lblBehaviorStatus.className = "badge badge-secondary";
      el.btnStartBehavior.disabled = false;
      el.btnStopBehavior.disabled = true;
    } else {
      el.lblBehaviorStatus.className = "badge badge-warning";
      el.btnStartBehavior.disabled = false;
      el.btnStopBehavior.disabled = true;
    }
  }

  // --- 6. コンソール ＆ CANアナライザ ロギングヘルパー ---
  const canLogState = {
    paused: false,
    filterDir: "ALL",     // ALL | TX | RX
    filterId: "ALL",      // ALL | 0x200 等 | モジュール名
    searchQuery: "",
    viewMode: "split",    // split | combined | table-only
    txTotal: 0,
    rxTotal: 0,
    summaryMap: new Map(), // key: `${dir}_${idHex}`
    knownIds: new Set(),
    knownIdsDirty: false,
    history: [],           // 直近フレーム履歴 (最大400件)
    pendingStreamEntries: [], // 次回描画フレームで追加する行キュー
    rafScheduled: false,
  };

  function formatTimeWithMs(now) {
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    const ms = String(now.getMilliseconds()).padStart(3, "0");
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  function readInt16LE(bytes, offset) {
    if (bytes.length < offset + 2) return 0;
    const val = (bytes[offset] & 0xFF) | ((bytes[offset + 1] & 0xFF) << 8);
    return val >= 0x8000 ? val - 0x10000 : val;
  }

  function readFloat32LE(bytes, offset) {
    if (bytes.length < offset + 4) return 0;
    const buf = new ArrayBuffer(4);
    const view = new DataView(buf);
    for (let i = 0; i < 4; i++) {
      view.setUint8(i, bytes[offset + i] & 0xFF);
    }
    return view.getFloat32(0, true);
  }

  function parseMddNodeId(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s) return null;
    let val = s.toLowerCase().startsWith("0x") ? parseInt(s, 16) : parseInt(s, 10);
    if (isNaN(val)) return null;
    if (((val >>> 24) & 0x1F) === 0x1E) {
      val = (val >>> 16) & 0xFF;
    }
    if (val >= 1 && val <= 254) return val;
    return null;
  }

  function readInt16BE(bytes, offset) {
    if (bytes.length < offset + 2) return 0;
    const val = ((bytes[offset] & 0xFF) << 8) | (bytes[offset + 1] & 0xFF);
    return val >= 0x8000 ? val - 0x10000 : val;
  }

  function escapeHtmlSimple(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function parseStandardCanIdInput(raw) {
    const s = String(raw ?? "").trim();
    if (!s) return null;
    let num = NaN;
    if (/^0x[0-9a-f]+$/i.test(s)) {
      num = parseInt(s, 16);
    } else if (/^\d+$/.test(s)) {
      num = parseInt(s, 10);
    }
    if (!Number.isInteger(num) || num < 1 || num > 0x7FF) return null;
    return num;
  }

  function decodeCanBytesBySpec(bytes, offset, dtype, scale = 1.0) {
    const off = parseInt(offset, 10);
    if (isNaN(off) || off < 0 || off > 7) return null;
    const dt = String(dtype || "uint8").toLowerCase();
    if (dt.startsWith("bit")) {
      const bitIdx = parseInt(dt.slice(3), 10);
      if (isNaN(bitIdx) || bitIdx < 0 || bitIdx > 7 || bytes.length <= off) return null;
      return ((bytes[off] >> bitIdx) & 1) !== 0 ? "ON (1)" : "OFF (0)";
    }

    const sizeMap = {
      uint8: 1, int8: 1,
      uint16_le: 2, int16_le: 2, uint16_be: 2, int16_be: 2,
      uint32_le: 4, int32_le: 4, uint32_be: 4, int32_be: 4,
      float32_le: 4, float32_be: 4,
    };
    const size = sizeMap[dt];
    if (!size || bytes.length < off + size) return null;

    const buf = new ArrayBuffer(size);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < size; i++) {
      u8[i] = (bytes[off + i] || 0) & 0xFF;
    }
    const dv = new DataView(buf);
    let rawVal = 0;
    switch (dt) {
      case "uint8": rawVal = dv.getUint8(0); break;
      case "int8": rawVal = dv.getInt8(0); break;
      case "uint16_le": rawVal = dv.getUint16(0, true); break;
      case "int16_le": rawVal = dv.getInt16(0, true); break;
      case "uint16_be": rawVal = dv.getUint16(0, false); break;
      case "int16_be": rawVal = dv.getInt16(0, false); break;
      case "uint32_le": rawVal = dv.getUint32(0, true); break;
      case "int32_le": rawVal = dv.getInt32(0, true); break;
      case "uint32_be": rawVal = dv.getUint32(0, false); break;
      case "int32_be": rawVal = dv.getInt32(0, false); break;
      case "float32_le": rawVal = dv.getFloat32(0, true); break;
      case "float32_be": rawVal = dv.getFloat32(0, false); break;
      default: return null;
    }
    if (!Number.isFinite(rawVal)) return null;
    const sc = Number(scale);
    const scaled = rawVal * (Number.isFinite(sc) ? sc : 1.0);
    if (Number.isInteger(scaled)) return String(scaled);
    return scaled.toFixed(3).replace(/\.?0+$/, "");
  }

  const CAN_WATCH_STORAGE_KEY = "altair_custom_can_watch_rules_v1";
  const canWatchState = {
    rules: [],
    latestRx: new Map(), // idNum -> bytes[]
  };
  try {
    const savedWatch = localStorage.getItem(CAN_WATCH_STORAGE_KEY);
    if (savedWatch) {
      const parsed = JSON.parse(savedWatch);
      if (Array.isArray(parsed)) {
        canWatchState.rules = parsed
          .filter(r => r && Number.isInteger(r.idNum) && r.idNum >= 1 && r.idNum <= 0x7FF)
          .map(r => {
            const off = parseInt(r.offset, 10);
            const sc = Number(r.scale);
            return {
              name: String(r.name || `CAN_0x${r.idNum.toString(16).toUpperCase()}`),
              idNum: r.idNum,
              offset: (!isNaN(off) && off >= 0 && off <= 7) ? off : 0,
              dtype: String(r.dtype || "uint8"),
              scale: Number.isFinite(sc) ? sc : 1.0,
              unit: String(r.unit || ""),
            };
          });
      }
    }
  } catch (_) {}

  function saveCanWatchRules() {
    try {
      localStorage.setItem(CAN_WATCH_STORAGE_KEY, JSON.stringify(canWatchState.rules));
    } catch (_) {}
  }

  function renderCanWatchTable() {
    const tbody = document.getElementById("can-watch-tbody");
    if (!tbody) return;
    if (canWatchState.rules.length === 0) {
      if (canWatchState.lastRenderedKey !== "__empty__") {
        canWatchState.lastRenderedKey = "__empty__";
        tbody.innerHTML = `<tr class="can-empty-row"><td colspan="5">監視ルールを追加すると、受信フレームを数値変換して表示します。</td></tr>`;
      }
      return;
    }
    const rulesKey = JSON.stringify(canWatchState.rules);
    if (canWatchState.lastRenderedKey !== rulesKey) {
      canWatchState.lastRenderedKey = rulesKey;
      tbody.innerHTML = canWatchState.rules.map((r, idx) => {
        const idHex = `0x${r.idNum.toString(16).toUpperCase().padStart(3, "0")}`;
        const bytes = canWatchState.latestRx.get(r.idNum);
        const valStr = bytes ? decodeCanBytesBySpec(bytes, r.offset, r.dtype, r.scale) : null;
        const disp = valStr !== null ? `${valStr}${r.unit ? " " + escapeHtmlSimple(r.unit) : ""}` : "未受信";
        return `
          <tr>
            <td style="font-weight:600;">${escapeHtmlSimple(r.name)}</td>
            <td><span class="can-id-badge">${idHex}</span></td>
            <td style="font-size:11px; color:var(--text-muted);">byte[${r.offset}] ${escapeHtmlSimple(r.dtype)} ×${r.scale}</td>
            <td class="can-watch-val" data-idx="${idx}" style="text-align:right; font-family:'Consolas', monospace; font-weight:600;">${disp}</td>
            <td style="text-align:center;">
              <button type="button" class="btn btn-secondary btn-xs btn-del-can-watch" data-idx="${idx}" title="削除" style="padding:2px 6px;">&times;</button>
            </td>
          </tr>`;
      }).join("");
      return;
    }

    // ルール構成が変わっていない場合は値セルの textContent のみを更新し、削除ボタンの DOM を保持する
    const valCells = tbody.querySelectorAll(".can-watch-val");
    valCells.forEach((cell) => {
      const idx = parseInt(cell.getAttribute("data-idx"), 10);
      const r = canWatchState.rules[idx];
      if (!r) return;
      const bytes = canWatchState.latestRx.get(r.idNum);
      const valStr = bytes ? decodeCanBytesBySpec(bytes, r.offset, r.dtype, r.scale) : null;
      cell.textContent = valStr !== null ? `${valStr}${r.unit ? " " + r.unit : ""}` : "未受信";
    });
  }

  function parseRobomasCanIds(mod) {
    const model = mod.robomas?.motor_model || "m3508";
    const raw = String(mod.base_id || "").trim();
    if (!raw) return null;
    let mid = NaN;
    if (raw.toLowerCase().startsWith("0x")) {
      const hexVal = parseInt(raw, 16);
      if (model === "gm6020") {
        if (hexVal >= 0x205 && hexVal <= 0x20B) mid = hexVal - 0x204;
        else if (hexVal >= 1 && hexVal <= 7) mid = hexVal;
      } else {
        if (hexVal >= 0x201 && hexVal <= 0x208) mid = hexVal - 0x200;
        else if (hexVal >= 1 && hexVal <= 8) mid = hexVal;
      }
    } else {
      mid = parseInt(raw, 10);
    }
    const maxId = model === "gm6020" ? 7 : 8;
    if (isNaN(mid) || mid < 1 || mid > maxId) return null;
    if (model === "gm6020") {
      return {
        mid,
        model,
        txId: mid <= 4 ? 0x1FF : 0x2FF,
        slot: (mid - 1) % 4,
        rxId: 0x204 + mid,
      };
    }
    return {
      mid,
      model,
      txId: mid <= 4 ? 0x200 : 0x1FF,
      slot: (mid - 1) % 4,
      rxId: 0x200 + mid,
    };
  }

  function resolveCanFrameInfo(idNum, bytes, dir = "") {
    const modules = state.config?.modules || [];

    // RoboMaster の RX フィードバックフレーム (0x201〜0x20B) を優先判定
    if (dir !== "TX") {
      for (const m of modules) {
        if (m.type !== "robomas") continue;
        const rm = parseRobomasCanIds(m);
        if (!rm || idNum !== rm.rxId) continue;
        let decoded = "";
        if (bytes.length >= 6) {
          const rawAngle = ((bytes[0] & 0xFF) << 8) | (bytes[1] & 0xFF);
          const deg = ((rawAngle * 360.0) / 8192.0).toFixed(1);
          const speedRpm = readInt16BE(bytes, 2);
          const currentRaw = readInt16BE(bytes, 4);
          const temp = bytes.length > 6 ? bytes[6] : 0;
          decoded = `角度:${deg}° 速度:${speedRpm}rpm 電流:${currentRaw} 温度:${temp}℃`;
        }
        return {
          moduleName: m.name,
          label: `${m.name} / RMフィードバック(ID:${rm.mid})`,
          decoded,
        };
      }
    }

    // RoboMaster の TX 集約指令フレーム (0x200 / 0x1FF / 0x2FF) を判定
    if (dir !== "RX" && (idNum === 0x200 || idNum === 0x1FF || idNum === 0x2FF)) {
      const matchedRm = [];
      for (const m of modules) {
        if (m.type !== "robomas") continue;
        const rm = parseRobomasCanIds(m);
        if (rm && rm.txId === idNum) {
          matchedRm.push({ mod: m, rm });
        }
      }
      if (matchedRm.length > 0) {
        const names = matchedRm.map(x => x.mod.name).join(",");
        let decoded = "";
        if (bytes.length >= 8) {
          decoded = matchedRm
            .map(x => `${x.mod.name}:${readInt16BE(bytes, x.rm.slot * 2)}`)
            .join(" ");
        }
        return {
          moduleName: names,
          label: `${names} / RM指令(0x${idNum.toString(16).toUpperCase()})`,
          decoded,
        };
      }
    }

    // MDD v2 拡張ID (0x1E << 24 | node_id << 16 | msg_type << 8 | sub_id) のデコード
    if (((idNum >>> 24) & 0x1F) === 0x1E) {
      const nodeId = (idNum >>> 16) & 0xFF;
      const msgType = (idNum >>> 8) & 0xFF;
      const subId = idNum & 0xFF;
      const matchedMdd = nodeId === 0xFF
        ? { name: "MDD(ALL)" }
        : modules.find(m => m.type === "mdd" && parseMddNodeId(m.base_id) === nodeId);
      const mName = matchedMdd ? matchedMdd.name : `MDD#${nodeId}`;

      if (msgType === 0x01 && subId < 4) {
        const decoded = bytes.length >= 8
          ? `P:${readFloat32LE(bytes, 0).toFixed(3)} I:${readFloat32LE(bytes, 4).toFixed(3)}`
          : "";
        return { moduleName: mName, label: `${mName} / PID P/I設定(M${subId + 1})`, decoded };
      }
      if (msgType === 0x02 && subId < 4) {
        let decoded = "";
        if (bytes.length >= 6) {
          const d = readFloat32LE(bytes, 0).toFixed(3);
          const dir = bytes[4] > 127 ? "Rev(-)" : "Fwd(+)";
          const maxPwm = bytes[5];
          decoded = `D:${d} ${dir} MaxPWM:${maxPwm}%`;
        }
        return { moduleName: mName, label: `${mName} / PID D/出力設定(M${subId + 1})`, decoded };
      }
      if (msgType === 0x03 && subId === 0) {
        const modeNames = ["PWM", "Speed", "Angle"];
        const modes = bytes.slice(0, 4).map((b, idx) => `M${idx + 1}:${modeNames[b] || b}`).join(" ");
        const en = bytes.length >= 5 ? (bytes[4] === 1 ? " En:1" : " En:0") : "";
        return { moduleName: mName, label: `${mName} / モード・起動`, decoded: `${modes}${en}` };
      }
      if (msgType === 0x04 && subId === 0) {
        const cmdNames = { 1: "EncRst", 2: "PidRst", 3: "AllRst", 4: "EStop" };
        let decoded = "";
        if (bytes.length >= 6) {
          const cmd = cmdNames[bytes[0]] || `0x${bytes[0].toString(16).toUpperCase()}`;
          const mask = `0x${bytes[1].toString(16).padStart(2, "0").toUpperCase()}`;
          const preset = readFloat32LE(bytes, 2).toFixed(1);
          decoded = `${cmd} mask:${mask} preset:${preset}°`;
        }
        return { moduleName: mName, label: `${mName} / 制御コマンド`, decoded };
      }
      if (msgType === 0x10 && subId <= 1) {
        const ch0 = subId * 2 + 1;
        const decoded = bytes.length >= 8
          ? `M${ch0}:${readFloat32LE(bytes, 0).toFixed(2)} M${ch0 + 1}:${readFloat32LE(bytes, 4).toFixed(2)}`
          : "";
        return { moduleName: mName, label: `${mName} / 目標値指令(M${ch0}-M${ch0 + 1})`, decoded };
      }
      if (msgType === 0x20 && subId === 0) {
        let decoded = "";
        if (bytes.length >= 6) {
          const st = bytes[5] === 1 ? "制御中(1)" : "待機中(0)";
          const err = `0x${bytes[4].toString(16).padStart(2, "0").toUpperCase()}`;
          const sw = `${bytes[0] ? 1 : 0}${bytes[1] ? 1 : 0}${bytes[2] ? 1 : 0}${bytes[3] ? 1 : 0}`;
          let modeStr = "";
          if (bytes.length >= 7) {
            const p = bytes[6];
            modeStr = ` Mode:${p & 3}/${(p >> 2) & 3}/${(p >> 4) & 3}/${(p >> 6) & 3}`;
          }
          decoded = `状態:${st} Err:${err} SW:${sw}${modeStr}`;
        }
        return { moduleName: mName, label: `${mName} / ステータス返信`, decoded };
      }
      if (msgType === 0x21 && subId <= 1) {
        const ch0 = subId * 2 + 1;
        const decoded = bytes.length >= 8
          ? `M${ch0}:${readFloat32LE(bytes, 0).toFixed(1)}° M${ch0 + 1}:${readFloat32LE(bytes, 4).toFixed(1)}°`
          : "";
        return { moduleName: mName, label: `${mName} / 現在角度FB(M${ch0}-M${ch0 + 1})`, decoded };
      }
      if (msgType === 0x22 && subId <= 1) {
        const ch0 = subId * 2 + 1;
        const decoded = bytes.length >= 8
          ? `M${ch0}:${readFloat32LE(bytes, 0).toFixed(2)} M${ch0 + 1}:${readFloat32LE(bytes, 4).toFixed(2)} rps`
          : "";
        return { moduleName: mName, label: `${mName} / 現在速度FB(M${ch0}-M${ch0 + 1})`, decoded };
      }
      return { moduleName: mName, label: `${mName} / v2(0x${msgType.toString(16).toUpperCase()}:${subId})`, decoded: "" };
    }

    for (const m of modules) {
      if (m.type === "robomas" || m.type === "mdd") continue;
      const baseId = parseInt(m.base_id, 16);
      if (isNaN(baseId)) continue;

      if (m.type === "servo" && idNum === baseId) {
        const angs = bytes.slice(0, 6).map((b, idx) => `S${idx + 1}:${b}°`).join(" ");
        return { moduleName: m.name, label: `${m.name} / サーボ指令`, decoded: angs };
      } else if (m.type === "solenoid" && idNum === baseId) {
        const bits = (bytes[0] || 0) | ((bytes[1] || 0) << 8);
        const onList = [];
        for (let i = 0; i < 12; i++) {
          if (bits & (1 << i)) onList.push(`V${i + 1}`);
        }
        return {
          moduleName: m.name,
          label: `${m.name} / 電磁弁指令`,
          decoded: onList.length > 0 ? `ON: ${onList.join(",")}` : "すべてOFF",
        };
      }
    }

    const matchedWatches = canWatchState.rules.filter(r => r.idNum === idNum);
    if (matchedWatches.length > 0) {
      const names = matchedWatches.map(r => r.name).join(",");
      const decodedList = matchedWatches.map(r => {
        const v = decodeCanBytesBySpec(bytes, r.offset, r.dtype, r.scale);
        return v !== null ? `${r.name}:${v}${r.unit || ""}` : `${r.name}:-`;
      });
      return {
        moduleName: names,
        label: `${names} / 汎用CAN`,
        decoded: decodedList.join(" "),
      };
    }

    return { moduleName: "", label: "未登録ID", decoded: "" };
  }

  function parseRawCanLogLine(text) {
    const m = text.match(/^\[(TX|RX)\]\s*\(([^)]+)\)\s*ID:\s*(0x[0-9A-Fa-f]+)\s*\[(\d+)\]\s*(.*)$/);
    if (!m) return null;
    const dir = m[1];
    const channel = m[2];
    const idNum = parseInt(m[3], 16);
    const idHex = `0x${idNum.toString(16).toUpperCase().padStart(3, "0")}`;
    const dlc = parseInt(m[4], 10);
    const hexTokens = m[5].trim() ? m[5].trim().split(/\s+/) : [];
    const bytes = hexTokens.map(h => parseInt(h, 16) || 0);
    const timeStr = formatTimeWithMs(new Date());
    const info = resolveCanFrameInfo(idNum, bytes, dir);

    return {
      dir,
      channel,
      idHex,
      idNum,
      dlc,
      hexTokens,
      bytes,
      timeStr,
      moduleName: info.moduleName,
      label: info.label,
      decoded: info.decoded,
    };
  }

  function matchesCanFilter(entry) {
    if (canLogState.filterDir !== "ALL" && entry.dir !== canLogState.filterDir) {
      return false;
    }
    if (canLogState.filterId !== "ALL") {
      if (canLogState.filterId.startsWith("MOD:")) {
        const targetMod = canLogState.filterId.slice(4);
        const modNames = entry.moduleName ? entry.moduleName.split(",") : [];
        if (!modNames.includes(targetMod)) return false;
      } else if (entry.idHex !== canLogState.filterId) {
        return false;
      }
    }
    if (canLogState.searchQuery) {
      const q = canLogState.searchQuery.toLowerCase();
      const hay = `${entry.idHex} ${entry.label} ${entry.decoded} ${entry.hexTokens.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function updateCanFilterSelectOptions() {
    if (!el.canFilterIdSelect) return;
    const currentVal = el.canFilterIdSelect.value;
    const modules = state.config?.modules || [];

    let html = '<option value="ALL">すべてのID / モジュール</option>';
    if (modules.length > 0) {
      html += '<optgroup label="モジュール別">';
      modules.forEach(m => {
        const safeName = escapeHtmlSimple(m.name);
        const safeBase = escapeHtmlSimple(m.base_id);
        html += `<option value="MOD:${safeName}">${safeName} (${safeBase})</option>`;
      });
      html += "</optgroup>";
    }

    const sortedIds = Array.from(canLogState.knownIds).sort((a, b) => parseInt(a, 16) - parseInt(b, 16));
    if (sortedIds.length > 0) {
      html += '<optgroup label="CAN ID別">';
      sortedIds.forEach(idHex => {
        const info = resolveCanFrameInfo(parseInt(idHex, 16), []);
        const suffix = info.label && info.label !== "未登録ID" ? ` - ${escapeHtmlSimple(info.label)}` : "";
        const safeId = escapeHtmlSimple(idHex);
        html += `<option value="${safeId}">${safeId}${suffix}</option>`;
      });
      html += "</optgroup>";
    }

    el.canFilterIdSelect.innerHTML = html;
    if ([...el.canFilterIdSelect.options].some(o => o.value === currentVal)) {
      el.canFilterIdSelect.value = currentVal;
    } else {
      el.canFilterIdSelect.value = "ALL";
    }
  }

  function renderCanStreamRow(entry) {
    const div = document.createElement("div");
    div.className = "can-log-row";
    const dirClass = entry.dir === "TX" ? "can-log-dir-tx" : "can-log-dir-rx";
    const hexStr = escapeHtmlSimple(entry.hexTokens.join(" "));
    const decStr = entry.decoded ? ` | ${escapeHtmlSimple(entry.decoded)}` : "";
    const safeLabel = escapeHtmlSimple(entry.label);
    div.innerHTML = `
      <span class="can-log-time">[${escapeHtmlSimple(entry.timeStr)}]</span>
      <span class="${dirClass}">${escapeHtmlSimple(entry.dir)}</span>
      <span class="can-log-id">${escapeHtmlSimple(entry.idHex)}</span>
      <span class="can-log-label" title="${safeLabel}">${safeLabel}</span>
      <span class="can-log-data">[${entry.dlc}] ${hexStr}${decStr}</span>
    `;
    return div;
  }

  function appendStreamBatchToTerminal(terminal, entries) {
    if (!terminal || entries.length === 0) return;
    const frag = document.createDocumentFragment();
    const slice = entries.length > 200 ? entries.slice(-200) : entries;
    for (const entry of slice) {
      frag.appendChild(renderCanStreamRow(entry));
    }
    terminal.appendChild(frag);
    while (terminal.childElementCount > 200) {
      terminal.removeChild(terminal.firstChild);
    }
    terminal.scrollTop = terminal.scrollHeight;
  }

  function rebuildCanStreamTerminals() {
    if (el.canLogsTerminal) el.canLogsTerminal.innerHTML = "";
    if (el.canLogsTxTerminal) el.canLogsTxTerminal.innerHTML = "";
    if (el.canLogsRxTerminal) el.canLogsRxTerminal.innerHTML = "";

    const filtered = canLogState.history.filter(matchesCanFilter);
    if (canLogState.viewMode === "combined") {
      appendStreamBatchToTerminal(el.canLogsTerminal, filtered);
    } else if (canLogState.viewMode === "split") {
      appendStreamBatchToTerminal(el.canLogsTxTerminal, filtered.filter(e => e.dir === "TX"));
      appendStreamBatchToTerminal(el.canLogsRxTerminal, filtered.filter(e => e.dir === "RX"));
    }
  }

  function renderCanSummaryTable() {
    if (!el.canSummaryTbody) return;
    const items = Array.from(canLogState.summaryMap.values())
      .filter(matchesCanFilter)
      .sort((a, b) => {
        if (a.idNum !== b.idNum) return a.idNum - b.idNum;
        return a.dir.localeCompare(b.dir);
      });

    if (items.length === 0) {
      el.canSummaryTbody.innerHTML = `
        <tr class="can-empty-row">
          <td colspan="7">条件に一致するCANフレームはまだありません。</td>
        </tr>`;
      return;
    }

    el.canSummaryTbody.innerHTML = items.map(item => {
      const dirBadge = item.dir === "TX"
        ? '<span class="can-dir-badge can-dir-tx">TX</span>'
        : '<span class="can-dir-badge can-dir-rx">RX</span>';
      const isSelected = canLogState.filterId === item.idHex ? "selected-id-row" : "";
      const bytesHtml = item.hexTokens.map((hx, idx) => {
        const changed = item.prevHexTokens && item.prevHexTokens[idx] !== undefined && item.prevHexTokens[idx] !== hx;
        return `<span class="can-hex-byte ${changed ? "changed" : ""}">${hx}</span>`;
      }).join("");

      return `
        <tr class="${isSelected}" data-can-id="${escapeHtmlSimple(item.idHex)}" title="クリックでこのCAN ID (${escapeHtmlSimple(item.idHex)}) を絞り込み">
          <td>${dirBadge}</td>
          <td><span class="can-id-badge">${escapeHtmlSimple(item.idHex)}</span></td>
          <td style="font-weight: 500;">${escapeHtmlSimple(item.label)}</td>
          <td style="text-align: center; font-family: 'Consolas', monospace;">${item.dlc}</td>
          <td><div class="can-hex-bytes">${bytesHtml}</div></td>
          <td><span class="can-decoded-text">${item.decoded ? escapeHtmlSimple(item.decoded) : "-"}</span></td>
          <td style="text-align: right; font-family: 'Consolas', monospace; font-size: 11px; color: var(--text-muted);">
            <strong>${item.count}</strong>回<br>${escapeHtmlSimple(item.timeStr)}
          </td>
        </tr>`;
    }).join("");
  }

  function updateCanViewLayout() {
    if (!el.canStreamContainer) return;
    if (canLogState.viewMode === "table-only") {
      el.canStreamContainer.style.display = "none";
    } else if (canLogState.viewMode === "combined") {
      el.canStreamContainer.style.display = "block";
      el.canStreamContainer.className = "can-stream-combined mt-3";
      if (el.canStreamPanelTx) el.canStreamPanelTx.style.display = "none";
      if (el.canStreamPanelRx) el.canStreamPanelRx.style.display = "none";
      if (el.canStreamPanelAll) el.canStreamPanelAll.style.display = "block";
    } else {
      el.canStreamContainer.style.display = "grid";
      el.canStreamContainer.className = "can-stream-split mt-3";
      if (el.canStreamPanelTx) el.canStreamPanelTx.style.display = canLogState.filterDir === "RX" ? "none" : "block";
      if (el.canStreamPanelRx) el.canStreamPanelRx.style.display = canLogState.filterDir === "TX" ? "none" : "block";
      if (el.canStreamPanelAll) el.canStreamPanelAll.style.display = "none";
    }
  }

  function flushCanLogUI() {
    canLogState.rafScheduled = false;

    if (canLogState.knownIdsDirty) {
      canLogState.knownIdsDirty = false;
      updateCanFilterSelectOptions();
    }

    const viewLogsEl = document.getElementById("view-logs");
    const isLogsActive = viewLogsEl && viewLogsEl.classList.contains("active");

    if (!isLogsActive) {
      canLogState.pendingStreamEntries = [];
      return;
    }

    if (el.canStatTxCount) el.canStatTxCount.textContent = canLogState.txTotal;
    if (el.canStatRxCount) el.canStatRxCount.textContent = canLogState.rxTotal;
    if (el.canStatIdCount) el.canStatIdCount.textContent = canLogState.knownIds.size;

    renderCanSummaryTable();
    renderCanWatchTable();

    if (canLogState.pendingStreamEntries.length > 0) {
      const batch = canLogState.pendingStreamEntries;
      canLogState.pendingStreamEntries = [];

      if (canLogState.viewMode === "combined") {
        appendStreamBatchToTerminal(el.canLogsTerminal, batch);
      } else if (canLogState.viewMode === "split") {
        const txBatch = [];
        const rxBatch = [];
        for (const entry of batch) {
          if (entry.dir === "TX") txBatch.push(entry);
          else rxBatch.push(entry);
        }
        if (txBatch.length > 0 && canLogState.filterDir !== "RX") {
          appendStreamBatchToTerminal(el.canLogsTxTerminal, txBatch);
        }
        if (rxBatch.length > 0 && canLogState.filterDir !== "TX") {
          appendStreamBatchToTerminal(el.canLogsRxTerminal, rxBatch);
        }
      }
    }
  }

  function appendCanLog(text) {
    if (canLogState.paused) return;

    const entry = parseRawCanLogLine(text);
    if (!entry) {
      if (el.canLogsTerminal) appendTerminalLog(el.canLogsTerminal, text);
      return;
    }

    if (entry.dir === "TX") {
      canLogState.txTotal++;
    } else {
      canLogState.rxTotal++;
      canWatchState.latestRx.set(entry.idNum, entry.bytes);
    }

    if (!canLogState.knownIds.has(entry.idHex)) {
      canLogState.knownIds.add(entry.idHex);
      canLogState.knownIdsDirty = true;
    }

    const key = `${entry.dir}_${entry.idHex}`;
    const prev = canLogState.summaryMap.get(key);
    canLogState.summaryMap.set(key, {
      ...entry,
      prevHexTokens: prev ? prev.hexTokens : null,
      count: prev ? prev.count + 1 : 1,
    });

    canLogState.history.push(entry);
    if (canLogState.history.length > 400) {
      canLogState.history.shift();
    }

    if (matchesCanFilter(entry)) {
      canLogState.pendingStreamEntries.push(entry);
      if (canLogState.pendingStreamEntries.length > 200) {
        canLogState.pendingStreamEntries.shift();
      }
    }

    if (!canLogState.rafScheduled) {
      canLogState.rafScheduled = true;
      requestAnimationFrame(flushCanLogUI);
    }
  }

  // 送受信フィルタ切替イベント
  if (el.canFilterDirGroup) {
    el.canFilterDirGroup.addEventListener("click", (e) => {
      const btn = e.target.closest(".can-seg-btn");
      if (!btn) return;
      el.canFilterDirGroup.querySelectorAll(".can-seg-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      canLogState.filterDir = btn.getAttribute("data-dir") || "ALL";
      canLogState.pendingStreamEntries = [];
      updateCanViewLayout();
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  // 表示モード切替イベント (送受信2分割 / 統合ストリーム / ID表のみ)
  if (el.canViewModeGroup) {
    el.canViewModeGroup.addEventListener("click", (e) => {
      const btn = e.target.closest(".can-seg-btn");
      if (!btn) return;
      el.canViewModeGroup.querySelectorAll(".can-seg-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      canLogState.viewMode = btn.getAttribute("data-mode") || "split";
      canLogState.pendingStreamEntries = [];
      updateCanViewLayout();
      rebuildCanStreamTerminals();
    });
  }

  // IDセレクト絞り込みイベント
  if (el.canFilterIdSelect) {
    el.canFilterIdSelect.addEventListener("change", () => {
      canLogState.filterId = el.canFilterIdSelect.value;
      if (el.btnResetIdFilter) {
        el.btnResetIdFilter.style.display = canLogState.filterId === "ALL" ? "none" : "inline";
      }
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  // テキスト検索絞り込みイベント
  if (el.canFilterSearch) {
    el.canFilterSearch.addEventListener("input", () => {
      canLogState.searchQuery = el.canFilterSearch.value.trim();
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  // ID別モニター表の行クリックで特定CAN IDの絞り込みトグル
  if (el.canSummaryTbody) {
    el.canSummaryTbody.addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-can-id]");
      if (!tr) return;
      const clickedId = tr.getAttribute("data-can-id");
      canLogState.filterId = canLogState.filterId === clickedId ? "ALL" : clickedId;
      if (el.canFilterIdSelect) el.canFilterIdSelect.value = canLogState.filterId;
      if (el.btnResetIdFilter) {
        el.btnResetIdFilter.style.display = canLogState.filterId === "ALL" ? "none" : "inline";
      }
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  if (el.btnResetIdFilter) {
    el.btnResetIdFilter.addEventListener("click", () => {
      canLogState.filterId = "ALL";
      if (el.canFilterIdSelect) el.canFilterIdSelect.value = "ALL";
      el.btnResetIdFilter.style.display = "none";
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  // 汎用 CAN ウォッチ追加・削除 & テスト送信
  const btnAddCanWatch = document.getElementById("btn-add-can-watch");
  const canWatchTbody = document.getElementById("can-watch-tbody");
  const btnSendTestCan = document.getElementById("btn-send-test-can");

  if (btnAddCanWatch) {
    btnAddCanWatch.addEventListener("click", () => {
      const nameEl = document.getElementById("can-watch-name");
      const idEl = document.getElementById("can-watch-id");
      const offEl = document.getElementById("can-watch-offset");
      const dtypeEl = document.getElementById("can-watch-dtype");
      const scaleEl = document.getElementById("can-watch-scale");
      const unitEl = document.getElementById("can-watch-unit");

      const idNum = parseStandardCanIdInput(idEl?.value);
      if (idNum === null) {
        alert("CAN ID は 0x001〜0x7FF (または 1〜2047) の範囲で入力してください。");
        return;
      }
      const name = (nameEl?.value || "").trim() || `CAN_0x${idNum.toString(16).toUpperCase()}`;
      const offset = parseInt(offEl?.value || "0", 10) || 0;
      const dtype = dtypeEl?.value || "int16_le";
      const scaleVal = parseFloat(scaleEl?.value || "1");
      const scale = Number.isFinite(scaleVal) ? scaleVal : 1.0;
      const unit = (unitEl?.value || "").trim();

      canWatchState.rules.push({ name, idNum, offset, dtype, scale, unit });
      saveCanWatchRules();
      renderCanWatchTable();
      renderCanSummaryTable();
    });
  }

  if (canWatchTbody) {
    canWatchTbody.addEventListener("click", (e) => {
      const btn = e.target.closest(".btn-del-can-watch");
      if (!btn) return;
      const idx = parseInt(btn.getAttribute("data-idx"), 10);
      if (!isNaN(idx) && idx >= 0 && idx < canWatchState.rules.length) {
        canWatchState.rules.splice(idx, 1);
        saveCanWatchRules();
        renderCanWatchTable();
        renderCanSummaryTable();
      }
    });
  }

  if (btnSendTestCan) {
    btnSendTestCan.addEventListener("click", () => {
      const idEl = document.getElementById("can-test-id");
      const chEl = document.getElementById("can-test-channel");
      const bytesEl = document.getElementById("can-test-bytes");
      const statusEl = document.getElementById("can-test-status");

      const idNum = parseStandardCanIdInput(idEl?.value);
      if (idNum === null) {
        if (statusEl) statusEl.textContent = "エラー: CAN ID は 0x001〜0x7FF の範囲で指定してください。";
        return;
      }
      const rawTokens = (bytesEl?.value || "").trim().split(/[\s,]+/).filter(Boolean);
      const data = [];
      for (const tok of rawTokens.slice(0, 8)) {
        const b = /^[0-9a-f]{1,2}$/i.test(tok) ? parseInt(tok, 16) : parseInt(tok, 0);
        if (isNaN(b) || b < 0 || b > 255) {
          if (statusEl) statusEl.textContent = `エラー: 無効なバイト値 '${tok}' (00〜FF で指定してください)`;
          return;
        }
        data.push(b);
      }
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        if (statusEl) statusEl.textContent = "エラー: バックエンド WebSocket が未接続です。";
        return;
      }
      const channel = chEl?.value || "default";
      state.ws.send(JSON.stringify({
        type: "raw_can_tx",
        id: idNum,
        data,
        channel,
      }));
      const hexDisp = data.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
      if (statusEl) {
        statusEl.textContent = `送信完了: ID=0x${idNum.toString(16).toUpperCase().padStart(3, "0")} [${data.length}] ${hexDisp}`;
      }
    });
  }

  renderCanWatchTable();

  // 一時停止 / 再開ボタン
  if (el.btnPauseCanLogs) {
    el.btnPauseCanLogs.addEventListener("click", () => {
      canLogState.paused = !canLogState.paused;
      if (canLogState.paused) {
        el.btnPauseCanLogs.innerHTML = '<i class="fa-solid fa-play"></i> 再開';
        el.btnPauseCanLogs.classList.add("btn-primary");
        el.btnPauseCanLogs.classList.remove("btn-secondary");
      } else {
        el.btnPauseCanLogs.innerHTML = '<i class="fa-solid fa-pause"></i> 一時停止';
        el.btnPauseCanLogs.classList.remove("btn-primary");
        el.btnPauseCanLogs.classList.add("btn-secondary");
      }
    });
  }

  // クリアボタン
  if (el.btnClearCanLogs) {
    el.btnClearCanLogs.addEventListener("click", () => {
      canLogState.txTotal = 0;
      canLogState.rxTotal = 0;
      canLogState.summaryMap.clear();
      canLogState.knownIds.clear();
      canLogState.knownIdsDirty = false;
      canLogState.history = [];
      canLogState.pendingStreamEntries = [];
      if (el.canStatTxCount) el.canStatTxCount.textContent = "0";
      if (el.canStatRxCount) el.canStatRxCount.textContent = "0";
      if (el.canStatIdCount) el.canStatIdCount.textContent = "0";
      updateCanFilterSelectOptions();
      renderCanSummaryTable();
      rebuildCanStreamTerminals();
    });
  }

  function appendTerminalLog(terminal, text, className = "") {
    const previousLine = terminal.lastElementChild;
    if (
      terminal === el.behaviorTerminal &&
      previousLine?.dataset.logText === text &&
      previousLine.dataset.logClass === className
    ) {
      const repeatCount = Number(previousLine.dataset.repeatCount || 1) + 1;
      previousLine.dataset.repeatCount = repeatCount;
      let repeatBadge = previousLine.querySelector(".terminal-repeat-count");
      if (!repeatBadge) {
        repeatBadge = document.createElement("span");
        repeatBadge.className = "terminal-repeat-count";
        previousLine.appendChild(repeatBadge);
      }
      repeatBadge.textContent = ` (×${repeatCount})`;
      terminal.scrollTop = terminal.scrollHeight;
      return;
    }

    const line = document.createElement("div");
    line.className = `terminal-line ${className}`;
    if (terminal === el.behaviorTerminal) {
      line.dataset.logText = text;
      line.dataset.logClass = className;
    }

    const timestamp = `[${new Date().toLocaleTimeString()}] `;

    // Python スタックトレースのパターン検出:
    // 例: File "C:\path\to\script.py", line 481, in <module>
    const traceRegex = /File\s+"([^"]+)",\s+line\s+(\d+)/;

    if (traceRegex.test(text)) {
      const escapeHtml = (str) =>
        str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

      const rawEscaped = escapeHtml(text);
      const replaced = rawEscaped.replace(
        /File\s+&quot;([^&]+)&quot;,\s+line\s+(\d+)(?:,\s+in\s+([^<\r\n]+|&lt;[^&]+&gt;))?/g,
        (match, filePath, lineNum, funcName) => {
          const fileName = filePath.replace(/\\/g, "/").split("/").pop();
          const fnPart = funcName ? `, in ${funcName}` : "";
          return `<span class="traceback-link" data-file="${fileName}" data-line="${lineNum}" title="クリックして ${fileName} の ${lineNum} 行目をエディタで確認"><i class="fa-solid fa-code"></i> File "${fileName}", line ${lineNum}${fnPart}</span>`;
        }
      );
      line.innerHTML = `<span style="opacity: 0.6;">${timestamp}</span>${replaced}`;
    } else {
      line.textContent = `${timestamp}${text}`;
    }

    terminal.appendChild(line);

    // 最大300行に制限
    while (terminal.childElementCount > 300) {
      terminal.removeChild(terminal.firstChild);
    }

    // スクロール追従
    terminal.scrollTop = terminal.scrollHeight;
  }

  // --- 7. モジュール構成 (config) のロードとレンダリング ---
  async function loadConfigAndRender() {
    try {
      const res = await fetch("/api/config");
      state.config = await res.json();

      if (el.chkAutoSendParams) {
        el.chkAutoSendParams.checked = Boolean(state.config.auto_send_params);
      }

      renderModuleCards();
      updateCanFilterSelectOptions();
      updateScopeModuleSelect();

      if (state.config && state.config.control_rate_hz && el.selCanRate) {
        el.selCanRate.value = String(state.config.control_rate_hz);
      }
      updateRateUsbHint();
    } catch (err) {
      console.error("モジュール設定のロードに失敗しました:", err);
    }
  }

  function renderModuleCards() {
    el.modulesContainer.innerHTML = ""; // クリア

    if (state.config.modules.length === 0) {
      el.modulesContainer.innerHTML = `
        <div class="glass-card page-card" style="grid-column: 1/-1; text-align: center; padding: 40px;">
          <i class="fa-solid fa-folder-open" style="font-size: 48px; color: var(--text-muted); margin-bottom: 15px;"></i>
          <p>登録されている制御モジュールはありません。右上の「Add Module」から追加してください。</p>
        </div>`;
      return;
    }

    state.config.modules.forEach(mod => {
      const card = document.createElement("div");
      card.className = `glass-card module-card module-card-${mod.type}`;
      card.id = `module-card-${mod.name}`;

      // 各モジュールタイプに応じた内部HTMLの生成
      let contentHtml = "";

      if (mod.type === "mdd") {
        contentHtml = renderMddCardHtml(mod);
      } else if (mod.type === "servo") {
        contentHtml = renderServoCardHtml(mod);
      } else if (mod.type === "solenoid") {
        contentHtml = renderSolenoidCardHtml(mod);
      } else if (mod.type === "robomas") {
        contentHtml = renderRobomasCardHtml(mod);
      } else if (mod.type === "robostride") {
        contentHtml = renderRobostrideCardHtml(mod);
      } else if (mod.type === "vesc") {
        contentHtml = renderVescCardHtml(mod);
      }

      const chVal = (mod.can_channel || "").toLowerCase();
      const chBadge = chVal === "can1"
        ? '<span style="background: rgba(26,115,232,0.12); color: #1a73e8; padding: 1px 6px; border-radius: 4px; font-weight: 600;">CAN1</span>'
        : chVal === "can2"
          ? '<span style="background: rgba(227,116,0,0.14); color: #b06000; padding: 1px 6px; border-radius: 4px; font-weight: 600;">CAN2</span>'
          : chVal === "both"
            ? '<span style="background: rgba(19,115,51,0.12); color: #137333; padding: 1px 6px; border-radius: 4px; font-weight: 600;">CAN1+2</span>'
            : '<span>CH: 全体設定</span>';

      card.innerHTML = `
        <div class="card-header-row">
          <div class="module-title">
            <h2>${mod.name}</h2>
            <div class="module-meta-info" style="margin-bottom: 2px;">
              <span>ID: ${mod.base_id}</span>
              <span>Type: ${mod.type.toUpperCase()}</span>
              ${chBadge}
            </div>
            <!-- UI操作送信トグルスイッチ -->
            <div class="send-toggle-row" style="display: flex; align-items: center; gap: 6px; margin-top: 6px;">
              <label class="toggle-checkbox" style="display: flex; align-items: center; gap: 6px; cursor: pointer; margin-bottom: 0;">
                <input type="checkbox" class="toggle-send-cmd" data-module="${mod.name}" id="toggle-send-${mod.name}" ${state.moduleSendToggles[mod.name] ? "checked" : ""}>
                <span class="toggle-switch toggle-switch-sm"></span>
              </label>
              <span style="font-size: 11px; font-weight: 600; color: var(--text-muted); user-select: none;">UI操作送信</span>
            </div>
          </div>
          <div class="card-actions">
            <button class="btn btn-secondary btn-icon btn-xs" onclick="editModule('${mod.name}')" title="設定編集">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            <button class="btn btn-danger btn-icon btn-xs" onclick="deleteModule('${mod.name}')" title="削除">
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
        </div>
        <div class="card-body">
          ${contentHtml}
        </div>
      `;

      el.modulesContainer.appendChild(card);

      // イベントリスナーの動的設定
      bindCardEvents(mod);
    });
  }

  // --- MDDカードレンダリング ---
  function renderMddCardHtml(mod) {
    let slidersHtml = "";
    for (let i = 1; i <= 4; i++) {
      const motorParam = mod.parameters?.[`m${i}`] ?? { mode: 0, p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1 };
      const mode = motorParam.mode ?? 0;

      let min = -99;
      let max = 99;
      let step = 1;
      let unit = "%";

      if (mode === 1) {
        min = -20;
        max = 20;
        step = 0.1;
        unit = "rps";
      } else if (mode === 2) {
        min = -3600;
        max = 3600;
        step = 1;
        unit = "deg";
      }

      slidersHtml += `
        <div class="control-slider-group mt-2">
          <div class="slider-label-row" style="display: flex; justify-content: space-between; align-items: center;">
            <span class="slider-name">Motor ${i} Goal</span>
            <div style="display: flex; align-items: center; gap: 4px;">
              <button class="btn btn-secondary btn-xs btn-target-adjust" data-module="${mod.name}" data-motor="${i}" data-action="minus" style="padding: 0; width: 16px; height: 16px; font-size: 10px; line-height: 1; font-weight: bold;">-</button>
              <span class="slider-val" id="val-${mod.name}-m${i}" style="min-width: 60px; text-align: center; font-weight: 500;">0.0 ${unit}</span>
              <button class="btn btn-secondary btn-xs btn-target-adjust" data-module="${mod.name}" data-motor="${i}" data-action="plus" style="padding: 0; width: 16px; height: 16px; font-size: 10px; line-height: 1; font-weight: bold;">+</button>
            </div>
          </div>
          <input type="range" class="custom-range range-mdd" data-module="${mod.name}" data-motor="${i}" 
                 min="${min}" max="${max}" step="${step}" value="0" id="range-${mod.name}-m${i}">
        </div>`;
    }

    // M1〜M4のパラメータ（モード, P, I, D, diameter, direction）設定リスト
    let paramsCardsHtml = "";
    for (let i = 1; i <= 4; i++) {
      const motorParam = mod.parameters?.[`m${i}`] ?? { mode: 0, p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1 };
      paramsCardsHtml += `
        <div class="mdd-motor-card">
          <!-- 上段: チャンネル, モード, 車輪径, 回転方向 -->
          <div class="mdd-motor-header">
            <span class="mdd-ch-badge">M${i}</span>
            <div class="mdd-header-field mdd-mode-field">
              <select class="form-input form-input-sm select-mdd-mode" data-module="${mod.name}" data-motor="${i}" title="制御モード">
                <option value="0" ${motorParam.mode === 0 ? "selected" : ""}>PWM</option>
                <option value="1" ${motorParam.mode === 1 ? "selected" : ""}>Speed</option>
                <option value="2" ${motorParam.mode === 2 ? "selected" : ""}>Angle</option>
              </select>
            </div>
            <div class="mdd-header-field mdd-wheel-field">
              <span class="mdd-field-label">径</span>
              <input type="number" class="form-input form-input-sm input-mdd-wheel" data-module="${mod.name}" data-motor="${i}" step="1" value="${motorParam.diameter ?? 100.0}" title="車輪直径(mm)">
              <span class="mdd-field-unit">mm</span>
            </div>
            <div class="mdd-header-field mdd-dir-field">
              <span class="mdd-field-label">Dir</span>
              <select class="form-input form-input-sm select-mdd-dir" data-module="${mod.name}" data-motor="${i}" title="回転方向">
                <option value="1" ${(motorParam.direction ?? 1) >= 0 ? "selected" : ""}>+</option>
                <option value="-1" ${(motorParam.direction ?? 1) < 0 ? "selected" : ""}>-</option>
              </select>
            </div>
          </div>

          <!-- 下段: PID設定ステッパー (P, I, D) -->
          <div class="mdd-motor-pid-row">
            <div class="mdd-pid-group">
              <span class="mdd-pid-tag">P</span>
              <div class="mdd-stepper">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="p" data-action="minus" title="P減少">-</button>
                <input type="number" class="stepper-input input-mdd-p" data-module="${mod.name}" data-motor="${i}" step="0.1" value="${motorParam.p}" title="Pゲイン">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="p" data-action="plus" title="P増加">+</button>
              </div>
            </div>
            <div class="mdd-pid-group">
              <span class="mdd-pid-tag">I</span>
              <div class="mdd-stepper">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="i" data-action="minus" title="I減少">-</button>
                <input type="number" class="stepper-input input-mdd-i" data-module="${mod.name}" data-motor="${i}" step="0.01" value="${motorParam.i}" title="Iゲイン">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="i" data-action="plus" title="I増加">+</button>
              </div>
            </div>
            <div class="mdd-pid-group">
              <span class="mdd-pid-tag">D</span>
              <div class="mdd-stepper">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="d" data-action="minus" title="D減少">-</button>
                <input type="number" class="stepper-input input-mdd-d" data-module="${mod.name}" data-motor="${i}" step="0.01" value="${motorParam.d}" title="Dゲイン">
                <button type="button" class="btn-stepper btn-pid-adjust" data-module="${mod.name}" data-motor="${i}" data-param="d" data-action="plus" title="D増加">+</button>
              </div>
            </div>
          </div>
          <!-- チャンネル別 v2 クイック操作 & 最大PWM -->
          <div style="display:flex; align-items:center; justify-content:space-between; gap:4px; margin-top:6px; flex-wrap:wrap;">
            <label style="font-size:10px; color:var(--text-muted); display:flex; align-items:center; gap:3px;">
              PWM上限
              <input type="number" class="form-input form-input-sm input-mdd-maxpwm" data-module="${mod.name}" data-motor="${i}" min="0" max="99" step="1" value="${motorParam.max_pwm ?? 99}" style="width:46px; padding:1px 4px; font-size:11px;">%
            </label>
            <div style="display:flex; gap:4px;">
              <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="1" data-mask="${1 << (i - 1)}" title="M${i}エンコーダをプリセット角度にリセット" style="padding:2px 6px; font-size:10px;">Enc 0</button>
              <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="2" data-mask="${1 << (i - 1)}" title="M${i} PID内部状態をリセット" style="padding:2px 6px; font-size:10px;">PID Rst</button>
              <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="3" data-mask="${1 << (i - 1)}" title="M${i}エンコーダとPIDを同時リセット" style="padding:2px 6px; font-size:10px;">両方Rst</button>
            </div>
          </div>
        </div>`;
    }

    const paramTableHtml = `
      <div class="mdd-params-table-wrapper mt-3">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <h4 style="font-size: 12px; margin: 0; font-weight: 600;"><i class="fa-solid fa-gears"></i> PID & Mode Settings</h4>
          <button type="button" class="btn btn-primary btn-xs btn-mdd-apply-live" data-module="${mod.name}" title="現在のPID・方向・最大PWM・モードを運転中マイコンへ即時反映" style="padding:2px 8px; font-size:11px;">
            <i class="fa-solid fa-bolt"></i> 運転中反映
          </button>
        </div>
        <div class="mdd-motors-list">
          ${paramsCardsHtml}
        </div>
      </div>

      <!-- MDD v2 クイック操作パネル -->
      <div class="mdd-quick-actions mt-3" style="padding:8px; border:1px solid var(--border-color, #e2e8f0); border-radius:8px; background:var(--surface-alt, #f8fafc);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:6px; flex-wrap:wrap;">
          <h4 style="font-size:12px; margin:0; font-weight:600;"><i class="fa-solid fa-rotate-left"></i> MDD v2 クイック操作</h4>
          <label style="font-size:11px; color:var(--text-muted); display:flex; align-items:center; gap:4px;">
            プリセット
            <input type="number" class="form-input form-input-sm input-mdd-preset" data-module="${mod.name}" value="0" step="1" style="width:62px; padding:1px 4px; font-size:11px;">
            <span>deg</span>
          </label>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="1" data-mask="15" style="font-size:11px;">全Encリセット</button>
          <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="2" data-mask="15" style="font-size:11px;">全PIDリセット</button>
          <button type="button" class="btn btn-secondary btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="3" data-mask="15" style="font-size:11px;">全同時リセット</button>
          <button type="button" class="btn btn-danger btn-xs btn-mdd-cmd" data-module="${mod.name}" data-cmd="4" data-mask="15" style="font-size:11px;">待機停止 (E-Stop)</button>
        </div>
      </div>`;

    return `
      <!-- モータ目標値スライダー -->
      <div class="mdd-sliders">
        ${slidersHtml}
      </div>
      
      <!-- PIDおよびモードの編集テーブル -->
      ${paramTableHtml}

      <!-- Limitスイッチインジケータ -->
      <div class="switches-section mt-3">
        <h4 style="font-size: 12px; margin-bottom: 6px; font-weight: 600;">Limit Switches</h4>
        <div class="switches-row">
          <div class="sw-indicator" id="sw-${mod.name}-1">SW 1</div>
          <div class="sw-indicator" id="sw-${mod.name}-2">SW 2</div>
          <div class="sw-indicator" id="sw-${mod.name}-3">SW 3</div>
          <div class="sw-indicator" id="sw-${mod.name}-4">SW 4</div>
        </div>
      </div>

      <!-- エンコーダ実測データ表示 -->
      <div class="mdd-params-grid mt-3">
        <div class="mdd-param-item">M1 FB: <span id="lbl-${mod.name}-m1-fb">0.0° / 0.0</span></div>
        <div class="mdd-param-item">M2 FB: <span id="lbl-${mod.name}-m2-fb">0.0° / 0.0</span></div>
        <div class="mdd-param-item">M3 FB: <span id="lbl-${mod.name}-m3-fb">0.0° / 0.0</span></div>
        <div class="mdd-param-item">M4 FB: <span id="lbl-${mod.name}-m4-fb">0.0° / 0.0</span></div>
      </div>
    `;
  }

  // --- Servoカードレンダリング ---
  function renderServoCardHtml(mod) {
    let slidersHtml = "";
    for (let i = 1; i <= 6; i++) {
      slidersHtml += `
        <div class="control-slider-group mt-2">
          <div class="slider-label-row">
            <span class="slider-name">Servo ${i}</span>
            <span class="slider-val" id="val-${mod.name}-s${i}">90°</span>
          </div>
          <input type="range" class="custom-range range-servo" data-module="${mod.name}" data-servo="${i}" 
                 min="0" max="180" value="90" id="range-${mod.name}-s${i}">
        </div>`;
    }
    return slidersHtml;
  }

  // --- Solenoidカードレンダリング ---
  function renderSolenoidCardHtml(mod) {
    let buttonsHtml = "";
    for (let i = 1; i <= 12; i++) {
      buttonsHtml += `<button class="valve-btn btn-solenoid" data-module="${mod.name}" data-channel="${i}" id="btn-${mod.name}-v${i}">V${i}</button>`;
    }
    return `
      <div class="valves-grid">
        ${buttonsHtml}
      </div>
    `;
  }

  // --- RobStrideカードレンダリングヘルパー ---
  function getRobostrideModeMeta(mode) {
    if (mode === "position") {
      return { label: "位置制御 (CSP)", unit: "deg", min: -720, max: 720, step: 1 };
    }
    if (mode === "current") {
      return { label: "電流制御", unit: "A", min: -20, max: 20, step: 0.1 };
    }
    if (mode === "mit") {
      return { label: "MIT 運動制御", unit: "deg", min: -720, max: 720, step: 1 };
    }
    return { label: "速度制御", unit: "rpm", min: -300, max: 300, step: 1 };
  }

  function renderRobostrideCardHtml(mod) {
    const rs = mod.robostride || {};
    const model = String(rs.motor_model || "rs01").toUpperCase();
    const mode = rs.control_mode || "speed";
    const meta = getRobostrideModeMeta(mode);
    return `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:12px; color:#94a3b8;">
        <span>型番: <strong style="color:#e2e8f0;">${model}</strong> / ID: ${mod.base_id || "1"}</span>
        <select class="form-input rs-mode-select" data-module="${mod.name}" id="rs-mode-${mod.name}" style="width:auto; padding:2px 6px; font-size:12px;">
          <option value="speed" ${mode === "speed" ? "selected" : ""}>速度 (rpm)</option>
          <option value="position" ${mode === "position" ? "selected" : ""}>位置 (deg)</option>
          <option value="current" ${mode === "current" ? "selected" : ""}>電流 (A)</option>
          <option value="mit" ${mode === "mit" ? "selected" : ""}>MIT (deg)</option>
        </select>
      </div>
      <div style="display:flex; align-items:center; gap:8px; margin-bottom:8px;">
        <input type="range" class="range-robostride" data-module="${mod.name}" id="range-${mod.name}-rs" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="0" style="flex:1;">
        <input type="number" class="form-input num-robostride" data-module="${mod.name}" id="num-${mod.name}-rs" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="0" style="width:84px; text-align:right;">
        <span style="font-size:12px; color:#94a3b8; min-width:30px;">${meta.unit}</span>
      </div>
      <div style="display:flex; gap:6px; margin-bottom:8px;">
        <button class="btn btn-secondary btn-sm btn-rs-zero" data-module="${mod.name}" style="flex:1;">ゼロ点設定</button>
        <button class="btn btn-danger btn-sm btn-rs-stop" data-module="${mod.name}" style="flex:1;">停止</button>
      </div>
      <div style="display:grid; grid-template-columns:repeat(4,1fr); gap:4px; font-size:11px; color:#cbd5e1; background:rgba(15,23,42,0.5); padding:6px; border-radius:6px;">
        <div>角度: <span id="rs-fb-angle-${mod.name}">0.0°</span></div>
        <div>速度: <span id="rs-fb-vel-${mod.name}">0.0 rad/s</span></div>
        <div>トルク: <span id="rs-fb-torque-${mod.name}">0.00 Nm</span></div>
        <div>温度: <span id="rs-fb-temp-${mod.name}">0.0°C</span></div>
      </div>
    `;
  }

  // --- RoboMasterカードレンダリングヘルパー ---
  function getRobomasModeMeta(mode, model) {
    if (mode === "voltage") {
      return { label: "電圧出力", unit: "cmd", min: -30000, max: 30000, step: 100 };
    }
    if (mode === "speed_pid") {
      const maxRpm = model === "gm6020" ? 320 : 550;
      return { label: "速度PID", unit: "rpm", min: -maxRpm, max: maxRpm, step: 1 };
    }
    if (mode === "position_pid") {
      return { label: "位置PID", unit: "deg", min: -720, max: 720, step: 1 };
    }
    return { label: "電流出力", unit: "cmd", min: -16384, max: 16384, step: 100 };
  }

  function getRobomasCanSummary(baseIdStr, model) {
    const raw = String(baseIdStr || "1").trim();
    let mid = parseInt(raw, 10);
    if (raw.toLowerCase().startsWith("0x")) {
      const hexVal = parseInt(raw, 16);
      mid = model === "gm6020" ? hexVal - 0x204 : hexVal - 0x200;
    }
    if (isNaN(mid) || mid < 1 || mid > (model === "gm6020" ? 7 : 8)) {
      return "ID不正";
    }
    let txId = 0x200;
    let rxId = 0x200 + mid;
    if (model === "gm6020") {
      txId = mid <= 4 ? 0x1FF : 0x2FF;
      rxId = 0x204 + mid;
    } else {
      txId = mid <= 4 ? 0x200 : 0x1FF;
    }
    return `ID:${mid} / TX:0x${txId.toString(16).toUpperCase()} / RX:0x${rxId.toString(16).toUpperCase()}`;
  }

  function renderRobomasCardHtml(mod) {
    const rm = mod.robomas || {};
    const model = rm.motor_model || "m3508";
    const mode = rm.control_mode || (model === "gm6020" ? "voltage" : "current");
    const meta = getRobomasModeMeta(mode, model);
    const velKp = rm.vel_kp ?? 20.0;
    const velKi = rm.vel_ki ?? 0.0;
    const velKd = rm.vel_kd ?? 0.0;
    const posKp = rm.pos_kp ?? 3.0;
    const posKi = rm.pos_ki ?? 0.0;
    const posKd = rm.pos_kd ?? 0.0;
    const maxSpd = rm.max_speed_rpm ?? 300.0;
    const maxOut = rm.max_output ?? (model === "gm6020" && mode !== "current" ? 25000 : 10000);
    const dir = rm.direction ?? 1;
    const canInfo = getRobomasCanSummary(mod.base_id, model);

    return `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:12px;">
        <span class="badge" style="background:rgba(16,185,129,0.14); color:#047857;">${model.toUpperCase()} (${canInfo})</span>
        <select class="form-input rm-mode-select" data-module="${mod.name}" id="rm-mode-${mod.name}" style="width:auto; padding:3px 8px; font-size:12px;">
          <option value="current" ${mode === "current" ? "selected" : ""}>電流出力 (-16384〜16384)</option>
          <option value="voltage" ${mode === "voltage" ? "selected" : ""}>電圧出力 (-30000〜30000)</option>
          <option value="speed_pid" ${mode === "speed_pid" ? "selected" : ""}>速度PID (rpm)</option>
          <option value="position_pid" ${mode === "position_pid" ? "selected" : ""}>位置PID (deg)</option>
        </select>
      </div>

      <div class="motor-control-row" style="margin-bottom:8px;">
        <div class="motor-header-row" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
          <span class="motor-label">目標値 (${meta.label})</span>
          <div style="display:flex; align-items:center; gap:4px;">
            <input type="number" class="form-input rm-target-num" data-module="${mod.name}" id="num-${mod.name}-rm" value="0" step="${meta.step}" style="width:90px; padding:2px 6px; font-size:12px; text-align:right;">
            <span class="motor-val" id="val-${mod.name}-rm" style="min-width:54px;">0 ${meta.unit}</span>
          </div>
        </div>
        <div class="slider-wrapper" style="display:flex; align-items:center; gap:6px;">
          <input type="range" class="range-robomas" data-module="${mod.name}" id="range-${mod.name}-rm" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="0" style="flex:1;">
          <button class="btn btn-secondary btn-xs btn-rm-zero" data-module="${mod.name}" title="目標値を0にリセット">0</button>
        </div>
      </div>

      <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:6px; padding:8px; border-radius:8px; background:rgba(0,0,0,0.04); font-size:11px; margin-bottom:8px;">
        <div><span style="color:var(--text-muted);">角度</span><br><strong id="rm-fb-angle-${mod.name}">0.0°</strong></div>
        <div><span style="color:var(--text-muted);">速度</span><br><strong id="rm-fb-speed-${mod.name}">0 rpm</strong></div>
        <div><span style="color:var(--text-muted);">電流</span><br><strong id="rm-fb-curr-${mod.name}">0.00 A</strong></div>
        <div><span style="color:var(--text-muted);">温度 / 出力</span><br><strong id="rm-fb-temp-${mod.name}">0°C / 0</strong></div>
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
        <button class="btn btn-secondary btn-xs btn-rm-reset-origin" data-module="${mod.name}">角度原点リセット (0°)</button>
        <button class="btn btn-secondary btn-xs btn-toggle-rm-params" data-module="${mod.name}">PID・詳細設定</button>
      </div>

      <div class="mdd-params-panel" id="rm-params-panel-${mod.name}" style="display:none; margin-top:8px; padding:8px; border-radius:8px; background:rgba(0,0,0,0.03); font-size:12px;">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
          <label>型番:
            <select class="form-input rm-param-model" data-module="${mod.name}" style="padding:2px 6px; font-size:12px;">
              <option value="m3508" ${model === "m3508" ? "selected" : ""}>M3508 P19</option>
              <option value="m2006" ${model === "m2006" ? "selected" : ""}>M2006 P36</option>
              <option value="gm6020" ${model === "gm6020" ? "selected" : ""}>GM6020</option>
            </select>
          </label>
          <label>回転方向:
            <select class="form-input rm-param-dir" data-module="${mod.name}" style="padding:2px 6px; font-size:12px;">
              <option value="1" ${dir >= 0 ? "selected" : ""}>正転 (+1)</option>
              <option value="-1" ${dir < 0 ? "selected" : ""}>反転 (-1)</option>
            </select>
          </label>
        </div>
        <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; margin-bottom:6px;">
          <label>速度Kp <input type="number" step="0.1" class="form-input rm-param-vkp" data-module="${mod.name}" value="${velKp}" style="padding:2px 6px; font-size:12px;"></label>
          <label>速度Ki <input type="number" step="0.05" class="form-input rm-param-vki" data-module="${mod.name}" value="${velKi}" style="padding:2px 6px; font-size:12px;"></label>
          <label>速度Kd <input type="number" step="0.05" class="form-input rm-param-vkd" data-module="${mod.name}" value="${velKd}" style="padding:2px 6px; font-size:12px;"></label>
        </div>
        <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; margin-bottom:6px;">
          <label>位置Kp <input type="number" step="0.1" class="form-input rm-param-pkp" data-module="${mod.name}" value="${posKp}" style="padding:2px 6px; font-size:12px;"></label>
          <label>位置Ki <input type="number" step="0.01" class="form-input rm-param-pki" data-module="${mod.name}" value="${posKi}" style="padding:2px 6px; font-size:12px;"></label>
          <label>位置Kd <input type="number" step="0.05" class="form-input rm-param-pkd" data-module="${mod.name}" value="${posKd}" style="padding:2px 6px; font-size:12px;"></label>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:8px;">
          <label>位置PID最大速度 (rpm) <input type="number" step="10" class="form-input rm-param-maxspd" data-module="${mod.name}" value="${maxSpd}" style="padding:2px 6px; font-size:12px;"></label>
          <label>最大出力制限 (cmd) <input type="number" step="500" class="form-input rm-param-maxout" data-module="${mod.name}" value="${maxOut}" style="padding:2px 6px; font-size:12px;"></label>
        </div>
        <button class="btn btn-primary btn-xs btn-save-rm-params" data-module="${mod.name}" style="width:100%;">設定を保存・反映</button>
      </div>
    `;
  }

  // --- UI操作送信の継続送信タイマー管理 ---
  function startModuleSendInterval(mod) {
    stopModuleSendInterval(mod.name);
    // 即時送信
    if (mod.type === "mdd") {
      sendMddTargetCommand(mod.name);
    } else if (mod.type === "servo") {
      sendServoAngleCommand(mod.name);
    } else if (mod.type === "solenoid") {
      sendSolenoidCommand(mod.name);
    } else if (mod.type === "robomas") {
      sendRobomasCommand(mod.name);
    } else if (mod.type === "robostride") {
      sendRobostrideCommand(mod.name, true);
    } else if (mod.type === "vesc") {
      sendVescCommand(mod.name);
    }

    // 50ms (20Hz) 周期で最新のUI目標値を継続送信（手を離しても速度・目標値が維持される）
    state.moduleSendIntervals[mod.name] = setInterval(() => {
      if (!state.moduleSendToggles[mod.name]) {
        stopModuleSendInterval(mod.name);
        return;
      }
      if (mod.type === "mdd") {
        sendMddTargetCommand(mod.name);
      } else if (mod.type === "servo") {
        sendServoAngleCommand(mod.name);
      } else if (mod.type === "solenoid") {
        sendSolenoidCommand(mod.name);
      } else if (mod.type === "robomas") {
        sendRobomasCommand(mod.name);
      } else if (mod.type === "robostride") {
        sendRobostrideCommand(mod.name, true);
      } else if (mod.type === "vesc") {
        sendVescCommand(mod.name);
      }
    }, 50);
  }

  function stopModuleSendInterval(name) {
    if (state.moduleSendIntervals && state.moduleSendIntervals[name]) {
      clearInterval(state.moduleSendIntervals[name]);
      delete state.moduleSendIntervals[name];
    }
  }

  function stopAllModuleSendIntervals() {
    if (!state.moduleSendIntervals) return;
    Object.keys(state.moduleSendIntervals).forEach(name => {
      stopModuleSendInterval(name);
    });
  }

  // --- モジュール操作イベントのバインディング ---
  function bindCardEvents(mod) {
    // UI操作送信トグルの状態変更イベント
    const toggleSend = document.getElementById(`toggle-send-${mod.name}`);
    if (toggleSend) {
      if (state.moduleSendToggles[mod.name] === undefined) {
        state.moduleSendToggles[mod.name] = false;
      }
      toggleSend.checked = state.moduleSendToggles[mod.name];

      // もし既にON状態であれば継続送信タイマーを開始
      if (state.moduleSendToggles[mod.name]) {
        startModuleSendInterval(mod);
      }

      toggleSend.addEventListener("change", (e) => {
        const isChecked = e.target.checked;
        state.moduleSendToggles[mod.name] = isChecked;

        if (isChecked) {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${mod.name} へのリアルタイムUI操作送信を有効にしました（20Hzで継続送信します）。`, "system-msg");
          startModuleSendInterval(mod);
        } else {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${mod.name} へのリアルタイムUI操作送信を無効にしました（目標値をゼロに安全停止します）。`, "system-msg");
          stopModuleSendInterval(mod.name);

          // トグルOFF時は安全のために目標値を0に戻す
          if (mod.type === "mdd") {
            for (let i = 1; i <= 4; i++) {
              const slider = document.getElementById(`range-${mod.name}-m${i}`);
              const valEl = document.getElementById(`val-${mod.name}-m${i}`);
              if (slider) slider.value = 0;
              if (valEl) {
                const mode = mod.parameters?.[`m${i}`]?.mode ?? 0;
                const unit = mode === 0 ? "%" : mode === 1 ? "rps" : "deg";
                valEl.textContent = `0.0 ${unit}`;
              }
            }
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
              state.ws.send(JSON.stringify({
                type: "mdd_cmd",
                name: mod.name,
                targets: [0, 0, 0, 0]
              }));
            }
          } else if (mod.type === "servo") {
            // サーボは中央（90度）にリセット
            for (let i = 1; i <= 6; i++) {
              const slider = document.getElementById(`range-${mod.name}-s${i}`);
              const valEl = document.getElementById(`val-${mod.name}-s${i}`);
              if (slider) slider.value = 90;
              if (valEl) valEl.textContent = `90°`;
            }
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
              state.ws.send(JSON.stringify({
                type: "servo_cmd",
                name: mod.name,
                angles: [90, 90, 90, 90, 90, 90]
              }));
            }
          } else if (mod.type === "robomas") {
            const slider = document.getElementById(`range-${mod.name}-rm`);
            const numInput = document.getElementById(`num-${mod.name}-rm`);
            const valEl = document.getElementById(`val-${mod.name}-rm`);
            const mode = mod.robomas?.control_mode || "current";
            const meta = getRobomasModeMeta(mode, mod.robomas?.motor_model || "m3508");
            if (slider) slider.value = 0;
            if (numInput) numInput.value = 0;
            if (valEl) valEl.textContent = `0 ${meta.unit}`;
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
              state.ws.send(JSON.stringify({
                type: "robomas_cmd",
                name: mod.name,
                target: 0,
                mode: "current"
              }));
            }
          }
        }
      });
    }

    if (mod.type === "mdd") {
      // MDDスライダーのドラッグイベント
      const sliders = document.querySelectorAll(`.range-mdd[data-module="${mod.name}"]`);
      sliders.forEach(slider => {
        slider.addEventListener("input", (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const valEl = document.getElementById(`val-${mod.name}-m${motorIdx}`);

          // モード表示の読み込み
          const mode = mod.parameters?.[`m${motorIdx}`]?.mode ?? 0;
          const unit = mode === 0 ? "%" : mode === 1 ? "rps" : "deg";
          valEl.textContent = `${parseFloat(e.target.value).toFixed(1)} ${unit}`;

          // WebSocket経由で指令送信 (送信トグルがONのときのみ)
          if (state.moduleSendToggles[mod.name]) {
            sendMddTargetCommand(mod.name);
          }
        });
      });

      // モード変更イベントリスナーの追加
      // MDD v2 リセット・緊急停止コマンドボタン
      const cmdButtons = document.querySelectorAll(`.btn-mdd-cmd[data-module="${mod.name}"]`);
      cmdButtons.forEach(btn => {
        btn.addEventListener("click", () => {
          const cmdType = parseInt(btn.getAttribute("data-cmd"), 10);
          const chMask = parseInt(btn.getAttribute("data-mask"), 10);
          const presetInput = document.querySelector(`.input-mdd-preset[data-module="${mod.name}"]`);
          const presetDeg = presetInput ? (parseFloat(presetInput.value) || 0.0) : 0.0;
          if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify({
              type: "mdd_control_cmd",
              name: mod.name,
              cmd_type: cmdType,
              ch_mask: chMask,
              preset_deg: presetDeg
            }));
          }
          const cmdNames = { 1: "Encリセット", 2: "PIDリセット", 3: "同時リセット", 4: "待機停止(E-Stop)" };
          appendSystemLog(`[MDD] ${mod.name}: ${cmdNames[cmdType] || cmdType} 送信 (mask=0x${chMask.toString(16).toUpperCase()}, preset=${presetDeg}deg)`);
        });
      });

      // MDD v2 運転中パラメータ即時反映ボタン
      const applyLiveBtn = document.querySelector(`.btn-mdd-apply-live[data-module="${mod.name}"]`);
      if (applyLiveBtn) {
        applyLiveBtn.addEventListener("click", () => {
          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (!moduleObj || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
          const params = moduleObj.parameters || {};
          const modes = [];
          for (let ch = 1; ch <= 4; ch++) {
            const mp = params[`m${ch}`] || { p: 10.0, i: 0.0, d: 0.0, direction: 1, mode: 0, max_pwm: 99 };
            modes.push(parseInt(mp.mode ?? 0, 10));
            state.ws.send(JSON.stringify({
              type: "mdd_set_pid",
              name: mod.name,
              channel: ch,
              p: parseFloat(mp.p ?? 0.0),
              i: parseFloat(mp.i ?? 0.0),
              d: parseFloat(mp.d ?? 0.0),
              direction: parseInt(mp.direction ?? 1, 10),
              max_pwm: parseInt(mp.max_pwm ?? 99, 10)
            }));
          }
          state.ws.send(JSON.stringify({
            type: "mdd_set_mode",
            name: mod.name,
            modes,
            enable: true
          }));
          appendSystemLog(`[MDD] ${mod.name}: 現在のPID/方向/最大PWM/モードを運転中反映しました`);
        });
      }

      // MDD v2 最大PWM入力
      const maxPwmInputs = document.querySelectorAll(`.input-mdd-maxpwm[data-module="${mod.name}"]`);
      maxPwmInputs.forEach(inp => {
        inp.addEventListener("change", async (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const val = Math.max(0, Math.min(99, parseInt(e.target.value, 10) || 0));
          e.target.value = val;
          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 };
            }
            moduleObj.parameters[`m${motorIdx}`].max_pwm = val;
            await saveConfigToServer();
          }
        });
      });

      const modeSelects = document.querySelectorAll(`.select-mdd-mode[data-module="${mod.name}"]`);
      modeSelects.forEach(sel => {
        sel.addEventListener("change", async (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const modeVal = parseInt(e.target.value);

          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            moduleObj.parameters[`m${motorIdx}`].mode = modeVal;

            // スライダーおよび単位の動的更新
            const valEl = document.getElementById(`val-${mod.name}-m${motorIdx}`);
            const slider = document.getElementById(`range-${mod.name}-m${motorIdx}`);

            let min = -99;
            let max = 99;
            let step = 1;
            let unit = "%";

            if (modeVal === 1) {
              min = -20;
              max = 20;
              step = 0.1;
              unit = "rps";
            } else if (modeVal === 2) {
              min = -3600;
              max = 3600;
              step = 1;
              unit = "deg";
            }

            if (slider) {
              slider.min = min;
              slider.max = max;
              slider.step = step;
              slider.value = 0; // モード切替時にリセット
            }
            if (valEl) valEl.textContent = `0.0 ${unit}`;

            // 設定ファイルを自動保存
            await saveConfigToServer();
          }
        });
      });

      // 目標値（スライダー値）の微調整ボタンイベントリスナー
      const adjustBtns = document.querySelectorAll(`.btn-target-adjust[data-module="${mod.name}"]`);
      adjustBtns.forEach(btn => {
        btn.addEventListener("click", (e) => {
          const motorIdx = btn.getAttribute("data-motor");
          const action = btn.getAttribute("data-action");

          const slider = document.getElementById(`range-${mod.name}-m${motorIdx}`);
          const valEl = document.getElementById(`val-${mod.name}-m${motorIdx}`);
          if (!slider) return;

          let curVal = parseFloat(slider.value) || 0.0;
          let step = parseFloat(slider.step) || 0.1;

          if (action === "plus") {
            curVal = Math.min(parseFloat(slider.max), curVal + step);
          } else {
            curVal = Math.max(parseFloat(slider.min), curVal - step);
          }

          slider.value = curVal;

          // モード表示の読み込み
          const mode = mod.parameters?.[`m${motorIdx}`]?.mode ?? 0;
          const unit = mode === 0 ? "%" : mode === 1 ? "rps" : "deg";
          if (valEl) {
            valEl.textContent = `${curVal.toFixed(mode === 0 ? 1 : 0)} ${unit}`;
          }

          // WebSocket経由で指令送信 (送信トグルがONのときのみ)
          if (state.moduleSendToggles[mod.name]) {
            sendMddTargetCommand(mod.name);
          }
        });
      });

      // PIDの向き (direction) 変更イベントリスナーの追加
      const dirSelects = document.querySelectorAll(`.select-mdd-dir[data-module="${mod.name}"]`);
      dirSelects.forEach(sel => {
        sel.addEventListener("change", async (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const dirVal = parseInt(e.target.value) || 1;

          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            moduleObj.parameters[`m${motorIdx}`].direction = dirVal;

            // 設定ファイルを自動保存
            await saveConfigToServer();
          }
        });
      });

      // 車輪直径 (diameter) 変更イベントリスナーの追加
      const wheelInputs = document.querySelectorAll(`.input-mdd-wheel[data-module="${mod.name}"]`);
      wheelInputs.forEach(input => {
        input.addEventListener("input", (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const wheelVal = parseFloat(e.target.value);
          if (!Number.isFinite(wheelVal)) return;
          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            moduleObj.parameters[`m${motorIdx}`].diameter = wheelVal;
            scheduleSaveConfigToServer();
          }
        });
        input.addEventListener("change", async (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const wheelVal = parseFloat(e.target.value) || 100.0;

          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            moduleObj.parameters[`m${motorIdx}`].diameter = wheelVal;

            // 設定ファイルを自動保存
            if (configSaveTimer) {
              clearTimeout(configSaveTimer);
              configSaveTimer = null;
            }
            await saveConfigToServer();
          }
        });
      });

      // PID値変更イベントリスナーの追加
      const pidInputs = document.querySelectorAll(`.input-mdd-p[data-module="${mod.name}"], .input-mdd-i[data-module="${mod.name}"], .input-mdd-d[data-module="${mod.name}"]`);
      pidInputs.forEach(input => {
        input.addEventListener("input", (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const val = parseFloat(e.target.value);
          if (!Number.isFinite(val)) return;
          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            if (e.target.classList.contains("input-mdd-p")) {
              moduleObj.parameters[`m${motorIdx}`].p = val;
            } else if (e.target.classList.contains("input-mdd-i")) {
              moduleObj.parameters[`m${motorIdx}`].i = val;
            } else if (e.target.classList.contains("input-mdd-d")) {
              moduleObj.parameters[`m${motorIdx}`].d = val;
            }
            scheduleSaveConfigToServer();
          }
        });
        input.addEventListener("change", async (e) => {
          const motorIdx = e.target.getAttribute("data-motor");
          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }

            const val = parseFloat(e.target.value) || 0.0;
            if (e.target.classList.contains("input-mdd-p")) {
              moduleObj.parameters[`m${motorIdx}`].p = val;
            } else if (e.target.classList.contains("input-mdd-i")) {
              moduleObj.parameters[`m${motorIdx}`].i = val;
            } else if (e.target.classList.contains("input-mdd-d")) {
              moduleObj.parameters[`m${motorIdx}`].d = val;
            }

            // 設定ファイルを自動保存
            if (configSaveTimer) {
              clearTimeout(configSaveTimer);
              configSaveTimer = null;
            }
            await saveConfigToServer();
          }
        });
      });

      // PIDゲインの微調整ボタン (+ / -) イベントリスナーの追加
      const pidAdjustBtns = document.querySelectorAll(`.btn-pid-adjust[data-module="${mod.name}"]`);
      pidAdjustBtns.forEach(btn => {
        btn.addEventListener("click", async () => {
          const motorIdx = btn.getAttribute("data-motor");
          const param = btn.getAttribute("data-param");
          const action = btn.getAttribute("data-action");
          const inputEl = document.querySelector(`.input-mdd-${param}[data-module="${mod.name}"][data-motor="${motorIdx}"]`);
          if (!inputEl) return;

          const step = parseFloat(inputEl.step) || (param === "p" ? 0.1 : 0.01);
          const curVal = parseFloat(inputEl.value) || 0.0;
          const nextVal = Math.max(0, parseFloat((curVal + (action === "plus" ? step : -step)).toFixed(3)));
          inputEl.value = nextVal;

          const moduleObj = state.config.modules.find(m => m.name === mod.name);
          if (moduleObj) {
            if (!moduleObj.parameters) moduleObj.parameters = {};
            if (!moduleObj.parameters[`m${motorIdx}`]) {
              moduleObj.parameters[`m${motorIdx}`] = { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0 };
            }
            moduleObj.parameters[`m${motorIdx}`][param] = nextVal;
            await saveConfigToServer();
          }
        });
      });

    } else if (mod.type === "servo") {
      // サーボスライダーのドラッグイベント
      const sliders = document.querySelectorAll(`.range-servo[data-module="${mod.name}"]`);
      sliders.forEach(slider => {
        slider.addEventListener("input", (e) => {
          const servoIdx = e.target.getAttribute("data-servo");
          const valEl = document.getElementById(`val-${mod.name}-s${servoIdx}`);
          valEl.textContent = `${e.target.value}°`;

          // 即時送信 (送信トグルがONのときのみ)
          if (state.moduleSendToggles[mod.name]) {
            sendServoAngleCommand(mod.name);
          }
        });
      });

    } else if (mod.type === "solenoid") {
      // ソレノイドバルブのON/OFFトグルイベント
      const btns = document.querySelectorAll(`.btn-solenoid[data-module="${mod.name}"]`);
      btns.forEach(btn => {
        btn.addEventListener("click", (e) => {
          btn.classList.toggle("active");

          // 即時送信 (送信トグルがONのときのみ)
          if (state.moduleSendToggles[mod.name]) {
            sendSolenoidCommand(mod.name);
          } else {
            // トグルOFFの場合はクリックされてもスタイルをもとに戻す
            btn.classList.toggle("active");
            appendTerminalLog(el.behaviorTerminal, `[WARNING] ${mod.name} の「UI操作送信」がOFFのためバルブ制御は送信されません。`, "error-msg");
          }
        });
      });

    } else if (mod.type === "robomas") {
      const slider = document.getElementById(`range-${mod.name}-rm`);
      const numInput = document.getElementById(`num-${mod.name}-rm`);
      const valEl = document.getElementById(`val-${mod.name}-rm`);
      const modeSel = document.getElementById(`rm-mode-${mod.name}`);

      const syncTargetUi = (val) => {
        const mode = modeSel ? modeSel.value : (mod.robomas?.control_mode || "current");
        const meta = getRobomasModeMeta(mode, mod.robomas?.motor_model || "m3508");
        const numVal = parseFloat(val) || 0;
        if (slider) slider.value = Math.max(meta.min, Math.min(meta.max, numVal));
        if (numInput) numInput.value = numVal;
        if (valEl) valEl.textContent = `${numVal} ${meta.unit}`;
        if (state.moduleSendToggles[mod.name]) {
          sendRobomasCommand(mod.name);
        }
      };

      if (slider) {
        slider.addEventListener("input", (e) => syncTargetUi(e.target.value));
      }
      if (numInput) {
        numInput.addEventListener("change", (e) => syncTargetUi(e.target.value));
      }

      const btnZero = document.querySelector(`.btn-rm-zero[data-module="${mod.name}"]`);
      if (btnZero) {
        btnZero.addEventListener("click", () => syncTargetUi(0));
      }

      const btnResetOrigin = document.querySelector(`.btn-rm-reset-origin[data-module="${mod.name}"]`);
      if (btnResetOrigin) {
        btnResetOrigin.addEventListener("click", () => {
          if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify({ type: "robomas_reset_zero", name: mod.name }));
          }
        });
      }

      if (modeSel) {
        modeSel.addEventListener("change", async (e) => {
          const newMode = e.target.value;
          if (!mod.robomas) mod.robomas = {};
          mod.robomas.control_mode = newMode;
          const meta = getRobomasModeMeta(newMode, mod.robomas.motor_model || "m3508");
          if (slider) {
            slider.min = meta.min;
            slider.max = meta.max;
            slider.step = meta.step;
            slider.value = 0;
          }
          if (numInput) {
            numInput.step = meta.step;
            numInput.value = 0;
          }
          if (valEl) valEl.textContent = `0 ${meta.unit}`;
          await fetch("/api/config/update", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(state.config)
          }).catch(() => {});
          if (state.moduleSendToggles[mod.name]) {
            sendRobomasCommand(mod.name);
          }
        });
      }

      const btnToggle = document.querySelector(`.btn-toggle-rm-params[data-module="${mod.name}"]`);
      const panel = document.getElementById(`rm-params-panel-${mod.name}`);
      if (btnToggle && panel) {
        btnToggle.addEventListener("click", () => {
          panel.style.display = panel.style.display === "none" ? "block" : "none";
        });
      }

      const btnSave = document.querySelector(`.btn-save-rm-params[data-module="${mod.name}"]`);
      if (btnSave) {
        btnSave.addEventListener("click", async () => {
          if (!mod.robomas) mod.robomas = {};
          mod.robomas.motor_model = document.querySelector(`.rm-param-model[data-module="${mod.name}"]`).value;
          mod.robomas.direction = parseInt(document.querySelector(`.rm-param-dir[data-module="${mod.name}"]`).value, 10) || 1;
          mod.robomas.control_mode = modeSel ? modeSel.value : (mod.robomas.control_mode || "current");
          mod.robomas.vel_kp = parseFloat(document.querySelector(`.rm-param-vkp[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.vel_ki = parseFloat(document.querySelector(`.rm-param-vki[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.vel_kd = parseFloat(document.querySelector(`.rm-param-vkd[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.pos_kp = parseFloat(document.querySelector(`.rm-param-pkp[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.pos_ki = parseFloat(document.querySelector(`.rm-param-pki[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.pos_kd = parseFloat(document.querySelector(`.rm-param-pkd[data-module="${mod.name}"]`).value) || 0;
          mod.robomas.max_speed_rpm = parseFloat(document.querySelector(`.rm-param-maxspd[data-module="${mod.name}"]`).value) || 300;
          mod.robomas.max_output = parseFloat(document.querySelector(`.rm-param-maxout[data-module="${mod.name}"]`).value) || 10000;

          try {
            const res = await fetch("/api/config/update", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(state.config)
            });
            const data = await res.json();
            appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${mod.name} のRoboMaster設定を保存しました: ${data.message}`);
            await loadConfigAndRender();
          } catch (err) {
            appendTerminalLog(el.behaviorTerminal, `[ERROR] 設定保存失敗: ${err}`, "error-msg");
          }
        });
      }
    } else if (mod.type === "vesc") {
        const rangeEl = document.getElementById(`range-${mod.name}-vesc`);
        const numInput = document.getElementById(`vesc-input-${mod.name}`);
        const zeroBtn = document.querySelector(`.vesc-zero-btn[data-module="${mod.name}"]`);
        const resetZeroBtn = document.querySelector(`.vesc-reset-zero-btn[data-module="${mod.name}"]`);
        const modeSel = document.getElementById(`vesc-mode-${mod.name}`);
        const modelSel = document.querySelector(`.vesc-param-model[data-module="${mod.name}"]`);
        const saveBtn = document.querySelector(`.vesc-save-params-btn[data-module="${mod.name}"]`);

        if (rangeEl && numInput) {
          rangeEl.addEventListener("input", () => {
            numInput.value = rangeEl.value;
            if (state.moduleSendToggles[mod.name]) {
              sendVescCommand(mod.name);
            }
          });
          numInput.addEventListener("change", () => {
            const v = parseFloat(numInput.value) || 0;
            rangeEl.value = Math.max(parseFloat(rangeEl.min), Math.min(parseFloat(rangeEl.max), v));
            if (state.moduleSendToggles[mod.name]) {
              sendVescCommand(mod.name);
            }
          });
        }
        if (zeroBtn && rangeEl && numInput) {
          zeroBtn.addEventListener("click", () => {
            rangeEl.value = 0;
            numInput.value = 0;
            if (state.moduleSendToggles[mod.name]) {
              sendVescCommand(mod.name);
            }
          });
        }
        if (resetZeroBtn) {
          resetZeroBtn.addEventListener("click", () => {
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
              state.ws.send(JSON.stringify({ type: "vesc_reset_zero", name: mod.name }));
            }
          });
        }
        if (modeSel && rangeEl && numInput) {
          modeSel.addEventListener("change", () => {
            const newMode = modeSel.value;
            if (!mod.vesc) mod.vesc = {};
            mod.vesc.control_mode = newMode;
            const meta = getVescModeMeta(newMode, mod.vesc.max_duty ?? 0.5, mod.vesc.max_current ?? 10.0);
            rangeEl.min = meta.min;
            rangeEl.max = meta.max;
            rangeEl.step = meta.step;
            rangeEl.value = 0;
            numInput.step = meta.step;
            numInput.value = 0;
            const unitEl = document.getElementById(`vesc-unit-${mod.name}`);
            if (unitEl) unitEl.textContent = meta.unit;
            if (state.moduleSendToggles[mod.name]) {
              sendVescCommand(mod.name);
            }
          });
        }
        if (modelSel) {
          modelSel.addEventListener("change", () => {
            const ppInput = document.querySelector(`.vesc-param-pp[data-module="${mod.name}"]`);
            const grInput = document.querySelector(`.vesc-param-gr[data-module="${mod.name}"]`);
            if (modelSel.value === "m2006") {
              if (ppInput) ppInput.value = 7;
              if (grInput) grInput.value = 36.0;
            } else if (modelSel.value === "m3508") {
              if (ppInput) ppInput.value = 7;
              if (grInput) grInput.value = 19.203;
            } else if (modelSel.value === "direct") {
              if (ppInput) ppInput.value = 7;
              if (grInput) grInput.value = 1.0;
            }
          });
        }
        if (saveBtn) {
          saveBtn.addEventListener("click", async () => {
            if (!mod.vesc) mod.vesc = {};
            mod.vesc.motor_model = modelSel ? modelSel.value : (mod.vesc.motor_model || "m2006");
            mod.vesc.direction = parseInt(document.querySelector(`.vesc-param-dir[data-module="${mod.name}"]`).value, 10) || 1;
            mod.vesc.control_mode = modeSel ? modeSel.value : (mod.vesc.control_mode || "duty");
            mod.vesc.pole_pairs = parseInt(document.querySelector(`.vesc-param-pp[data-module="${mod.name}"]`).value, 10) || 7;
            mod.vesc.gear_ratio = parseFloat(document.querySelector(`.vesc-param-gr[data-module="${mod.name}"]`).value) || 36.0;
            mod.vesc.vel_kp = parseFloat(document.querySelector(`.vesc-param-vkp[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.vel_ki = parseFloat(document.querySelector(`.vesc-param-vki[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.vel_kd = parseFloat(document.querySelector(`.vesc-param-vkd[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.pos_kp = parseFloat(document.querySelector(`.vesc-param-pkp[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.pos_ki = parseFloat(document.querySelector(`.vesc-param-pki[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.pos_kd = parseFloat(document.querySelector(`.vesc-param-pkd[data-module="${mod.name}"]`).value) || 0;
            mod.vesc.max_speed_rpm = parseFloat(document.querySelector(`.vesc-param-maxspd[data-module="${mod.name}"]`).value) || 100;
            mod.vesc.max_duty = parseFloat(document.querySelector(`.vesc-param-maxduty[data-module="${mod.name}"]`).value) || 0.5;
            mod.vesc.max_current = parseFloat(document.querySelector(`.vesc-param-maxcurr[data-module="${mod.name}"]`).value) || 10.0;
            try {
              const res = await fetch("/api/config/update", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(state.config)
              });
              const data = await res.json();
              appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${mod.name} のVESC設定を保存しました: ${data.message}`);
              await loadConfigAndRender();
            } catch (err) {
              appendTerminalLog(el.behaviorTerminal, `[ERROR] 設定保存失敗: ${err}`, "error-msg");
            }
          });
        }
    }
  }

  // --- WebSocket 指令送信ロジック ---
  function sendMddTargetCommand(moduleName) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

    // 4つのスライダー値を取得
    const targets = [];
    for (let i = 1; i <= 4; i++) {
      const slider = document.getElementById(`range-${moduleName}-m${i}`);
      targets.push(parseFloat(slider.value));
    }

    const payload = {
      type: "mdd_cmd",
      name: moduleName,
      targets: targets
    };
    state.ws.send(JSON.stringify(payload));
  }

  function sendServoAngleCommand(moduleName) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

    const angles = [];
    for (let i = 1; i <= 6; i++) {
      const slider = document.getElementById(`range-${moduleName}-s${i}`);
      angles.push(parseInt(slider.value));
    }

    const payload = {
      type: "servo_cmd",
      name: moduleName,
      angles: angles
    };
    state.ws.send(JSON.stringify(payload));
  }

  function sendSolenoidCommand(moduleName) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

    const valves = [];
    for (let i = 1; i <= 12; i++) {
      const btn = document.getElementById(`btn-${moduleName}-v${i}`);
      valves.push(btn.classList.contains("active"));
    }

    const payload = {
      type: "solenoid_cmd",
      name: moduleName,
      valves: valves
    };
    state.ws.send(JSON.stringify(payload));
  }

  function sendRobostrideCommand(moduleName, enable = true) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    const numInput = document.getElementById(`num-${moduleName}-rs`);
    const slider = document.getElementById(`range-${moduleName}-rs`);
    const modeSel = document.getElementById(`rs-mode-${moduleName}`);
    const target = numInput ? parseFloat(numInput.value) || 0 : (slider ? parseFloat(slider.value) || 0 : 0);
    const payload = {
      type: "robostride_cmd",
      name: moduleName,
      target: target,
      enable: enable
    };
    if (modeSel && modeSel.value) {
      payload.mode = modeSel.value;
    }
    state.ws.send(JSON.stringify(payload));
  }

  function updateRobostrideCardFeedback(name, data) {
    const angleEl = document.getElementById(`rs-fb-angle-${name}`);
    const velEl = document.getElementById(`rs-fb-vel-${name}`);
    const torqueEl = document.getElementById(`rs-fb-torque-${name}`);
    const tempEl = document.getElementById(`rs-fb-temp-${name}`);
    if (angleEl) angleEl.textContent = `${Number(data.position_deg || 0).toFixed(1)}°`;
    if (velEl) velEl.textContent = `${Number(data.velocity_rad_s || 0).toFixed(2)} rad/s`;
    if (torqueEl) torqueEl.textContent = `${Number(data.torque_nm || 0).toFixed(2)} Nm`;
    if (tempEl) tempEl.textContent = `${Number(data.temperature || 0).toFixed(1)}°C`;
  }

  function sendRobomasCommand(moduleName) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    const numInput = document.getElementById(`num-${moduleName}-rm`);
    const slider = document.getElementById(`range-${moduleName}-rm`);
    const modeSel = document.getElementById(`rm-mode-${moduleName}`);
    const target = numInput ? parseFloat(numInput.value) || 0 : (slider ? parseFloat(slider.value) || 0 : 0);
    const payload = {
      type: "robomas_cmd",
      name: moduleName,
      target: target
    };
    if (modeSel && modeSel.value) {
      payload.mode = modeSel.value;
    }
    state.ws.send(JSON.stringify(payload));
  }

  function updateRobomasCardFeedback(name, data) {
    const angleEl = document.getElementById(`rm-fb-angle-${name}`);
    const speedEl = document.getElementById(`rm-fb-speed-${name}`);
    const currEl = document.getElementById(`rm-fb-curr-${name}`);
    const tempEl = document.getElementById(`rm-fb-temp-${name}`);
    if (angleEl) angleEl.textContent = `${Number(data.angle_deg || 0).toFixed(1)}°`;
    if (speedEl) speedEl.textContent = `${data.speed_rpm ?? 0} rpm`;
    if (currEl) currEl.textContent = `${Number(data.current_a || 0).toFixed(2)} A`;
    if (tempEl) tempEl.textContent = `${data.temperature ?? 0}°C / ${data.output_cmd ?? 0}`;
  }

  // --- VESCカードレンダリングヘルパー ---
  function getVescModeMeta(mode, maxDuty = 0.5, maxCurr = 10.0) {
    switch (mode) {
      case "duty":
        return { unit: "Duty", min: -maxDuty, max: maxDuty, step: 0.01 };
      case "current":
        return { unit: "A", min: -maxCurr, max: maxCurr, step: 0.1 };
      case "brake":
        return { unit: "A", min: 0, max: maxCurr, step: 0.1 };
      case "rpm":
      case "speed_pid":
        return { unit: "rpm", min: -300, max: 300, step: 1 };
      case "position_pid":
        return { unit: "deg", min: -3600, max: 3600, step: 1 };
      default:
        return { unit: "Duty", min: -0.5, max: 0.5, step: 0.01 };
    }
  }

  function renderVescCardHtml(mod) {
    const v = mod.vesc || {};
    const model = v.motor_model || "m2006";
    const mode = v.control_mode || "duty";
    const meta = getVescModeMeta(mode, v.max_duty ?? 0.5, v.max_current ?? 10.0);

    return `
      <div class="mdd-card-meta">
        <span>VESC ID: ${mod.base_id} / ${model.toUpperCase()} (極対:${v.pole_pairs ?? 7}, 減速:${v.gear_ratio ?? 36.0})</span>
      </div>
      <div style="display:flex; gap:8px; align-items:center; margin:8px 0;">
        <label style="font-size:0.8rem; color:var(--text-secondary);">モード:</label>
        <select class="form-input vesc-mode-select" data-module="${mod.name}" id="vesc-mode-${mod.name}" style="flex:1; padding:4px 8px; font-size:0.85rem;">
          <option value="duty" ${mode === "duty" ? "selected" : ""}>Duty</option>
          <option value="current" ${mode === "current" ? "selected" : ""}>電流 [A]</option>
          <option value="rpm" ${mode === "rpm" ? "selected" : ""}>VESC RPM [rpm]</option>
          <option value="speed_pid" ${mode === "speed_pid" ? "selected" : ""}>速度PID [rpm]</option>
          <option value="position_pid" ${mode === "position_pid" ? "selected" : ""}>位置PID [deg]</option>
          <option value="brake" ${mode === "brake" ? "selected" : ""}>ブレーキ [A]</option>
        </select>
        <button class="btn btn-outline vesc-reset-zero-btn" data-module="${mod.name}" style="padding:4px 8px; font-size:0.78rem;">0°リセット</button>
      </div>
      <div class="motor-row" style="margin-bottom:8px;">
        <div class="motor-header">
          <span class="motor-label">目標値 (<span id="vesc-unit-${mod.name}">${meta.unit}</span>)</span>
          <div style="display:flex; align-items:center; gap:6px;">
            <input type="number" class="form-input vesc-target-input" data-module="${mod.name}" id="vesc-input-${mod.name}" value="0" step="${meta.step}" style="width:92px; padding:3px 6px; font-size:0.85rem;">
            <button class="btn btn-outline vesc-zero-btn" data-module="${mod.name}" style="padding:3px 8px; font-size:0.78rem;">0</button>
          </div>
        </div>
        <div class="motor-controls" style="margin-top:6px;">
          <input type="range" class="range-vesc" data-module="${mod.name}" id="range-${mod.name}-vesc" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="0" style="flex:1;">
        </div>
      </div>
      <div class="mdd-feedback-grid" style="display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; font-size:0.8rem; background:rgba(0,0,0,0.2); padding:8px; border-radius:6px; margin-bottom:8px;">
        <div>出力軸速度: <strong id="vesc-fb-spd-${mod.name}">0.0</strong> rpm</div>
        <div>出力軸角度: <strong id="vesc-fb-ang-${mod.name}">0.0</strong>°</div>
        <div>電流: <strong id="vesc-fb-cur-${mod.name}">0.0</strong> A</div>
        <div>Duty: <strong id="vesc-fb-duty-${mod.name}">0.0</strong> %</div>
        <div>FET/Mot: <strong id="vesc-fb-temp-${mod.name}">0/0</strong> ℃</div>
        <div>電圧: <strong id="vesc-fb-vin-${mod.name}">0.0</strong> V</div>
      </div>
      <details style="font-size:0.82rem; color:var(--text-secondary);">
        <summary style="cursor:pointer; user-select:none;">詳細設定 (プリセット・極対数・減速比・PIDゲイン・リミット)</summary>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px;">
          <label>型番 <select class="form-input vesc-param-model" data-module="${mod.name}" style="padding:3px 6px;">
            <option value="m2006" ${model === "m2006" ? "selected" : ""}>M2006 (36:1)</option>
            <option value="m3508" ${model === "m3508" ? "selected" : ""}>M3508 (19.203:1)</option>
            <option value="direct" ${model === "direct" ? "selected" : ""}>直結 (1:1)</option>
            <option value="custom" ${model === "custom" ? "selected" : ""}>カスタム</option>
          </select></label>
          <label>方向 <select class="form-input vesc-param-dir" data-module="${mod.name}" style="padding:3px 6px;">
            <option value="1" ${(v.direction ?? 1) >= 0 ? "selected" : ""}>正転 (+1)</option>
            <option value="-1" ${(v.direction ?? 1) < 0 ? "selected" : ""}>逆転 (-1)</option>
          </select></label>
          <label>極対数 <input type="number" class="form-input vesc-param-pp" data-module="${mod.name}" value="${v.pole_pairs ?? 7}" step="1" min="1" style="padding:3px 6px;"></label>
          <label>減速比 <input type="number" class="form-input vesc-param-gr" data-module="${mod.name}" value="${v.gear_ratio ?? 36.0}" step="0.001" style="padding:3px 6px;"></label>
          <label>速度Kp <input type="number" class="form-input vesc-param-vkp" data-module="${mod.name}" value="${v.vel_kp ?? 0.002}" step="0.0005" style="padding:3px 6px;"></label>
          <label>速度Ki <input type="number" class="form-input vesc-param-vki" data-module="${mod.name}" value="${v.vel_ki ?? 0}" step="0.0001" style="padding:3px 6px;"></label>
          <label>速度Kd <input type="number" class="form-input vesc-param-vkd" data-module="${mod.name}" value="${v.vel_kd ?? 0}" step="0.0001" style="padding:3px 6px;"></label>
          <label>位置Kp <input type="number" class="form-input vesc-param-pkp" data-module="${mod.name}" value="${v.pos_kp ?? 2.0}" step="0.1" style="padding:3px 6px;"></label>
          <label>位置Ki <input type="number" class="form-input vesc-param-pki" data-module="${mod.name}" value="${v.pos_ki ?? 0}" step="0.01" style="padding:3px 6px;"></label>
          <label>位置Kd <input type="number" class="form-input vesc-param-pkd" data-module="${mod.name}" value="${v.pos_kd ?? 0}" step="0.01" style="padding:3px 6px;"></label>
          <label>最大速度[rpm] <input type="number" class="form-input vesc-param-maxspd" data-module="${mod.name}" value="${v.max_speed_rpm ?? 100}" step="10" style="padding:3px 6px;"></label>
          <label>最大Duty <input type="number" class="form-input vesc-param-maxduty" data-module="${mod.name}" value="${v.max_duty ?? 0.5}" step="0.05" min="0" max="0.95" style="padding:3px 6px;"></label>
          <label>最大電流[A] <input type="number" class="form-input vesc-param-maxcurr" data-module="${mod.name}" value="${v.max_current ?? 10.0}" step="1" min="0" style="padding:3px 6px;"></label>
        </div>
        <button class="btn btn-primary vesc-save-params-btn" data-module="${mod.name}" style="width:100%; margin-top:8px; padding:5px;">設定を保存</button>
      </details>
    `;
  }

  function sendVescCommand(moduleName) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    const input = document.getElementById(`vesc-input-${moduleName}`);
    const modeSel = document.getElementById(`vesc-mode-${moduleName}`);
    const target = input ? (parseFloat(input.value) || 0) : 0;
    const mode = modeSel ? modeSel.value : "";
    state.ws.send(JSON.stringify({
      type: "vesc_cmd",
      name: moduleName,
      target,
      mode
    }));
  }

  function updateVescCardFeedback(name, data) {
    const spdEl = document.getElementById(`vesc-fb-spd-${name}`);
    if (spdEl) spdEl.textContent = Number(data.output_rpm ?? 0).toFixed(1);
    const angEl = document.getElementById(`vesc-fb-ang-${name}`);
    if (angEl) angEl.textContent = Number(data.angle_deg ?? 0).toFixed(1);
    const curEl = document.getElementById(`vesc-fb-cur-${name}`);
    if (curEl) curEl.textContent = Number(data.current_a ?? 0).toFixed(1);
    const dutyEl = document.getElementById(`vesc-fb-duty-${name}`);
    if (dutyEl) dutyEl.textContent = Number(data.duty_percent ?? 0).toFixed(1);
    const tempEl = document.getElementById(`vesc-fb-temp-${name}`);
    if (tempEl) tempEl.textContent = `${Number(data.temp_fet ?? 0).toFixed(0)}/${Number(data.temp_motor ?? 0).toFixed(0)}`;
    const vinEl = document.getElementById(`vesc-fb-vin-${name}`);
    if (vinEl) vinEl.textContent = Number(data.vin ?? 0).toFixed(1);
  }

  // --- 8. WebSocket テレメトリ（フィードバック）のカード反映 ---
  const pendingMddFeedback = new Map();
  let mddFeedbackRafScheduled = false;

  function flushMddCardFeedbackDOM() {
    mddFeedbackRafScheduled = false;
    for (const [name, data] of pendingMddFeedback.entries()) {
      // Limitスイッチ
      for (let i = 0; i < 4; i++) {
        const swEl = document.getElementById(`sw-${name}-${i + 1}`);
        if (swEl) {
          if (data.limit_switches[i]) {
            swEl.classList.add("active");
          } else {
            swEl.classList.remove("active");
          }
        }
      }

      // エンコーダフィードバック (角度 ＆ 速度)
      for (let i = 0; i < 4; i++) {
        const fbEl = document.getElementById(`lbl-${name}-m${i + 1}-fb`);
        if (fbEl) {
          const ang = data.angles[i].toFixed(1);
          const spd = data.speeds[i].toFixed(2);
          fbEl.textContent = `${ang}° / ${spd} rps`;
        }
      }

      // エラー状態のチェック
      const card = document.getElementById(`module-card-${name}`);
      if (card) {
        card.style.borderColor = data.error_code > 0 ? "var(--color-danger)" : "var(--border-light)";
      }
    }
    pendingMddFeedback.clear();
  }

  function updateMddCardFeedback(name, data) {
    pendingMddFeedback.set(name, data);
    if (!mddFeedbackRafScheduled) {
      mddFeedbackRafScheduled = true;
      requestAnimationFrame(flushMddCardFeedbackDOM);
    }

    // オシロスコープ波形バッファへデータを転送
    updateScopeData(name, data);

    // マイコン側のモード判定による自動リセット検知（全MDDの状態を個別に管理しピンポン発振を防止）
    if (typeof data.system_status !== 'undefined') {
      const prevStatus = state.mddStatuses[name];
      state.mddStatuses[name] = data.system_status;

      if (!state.mddZeroCounts) state.mddZeroCounts = {};
      if (data.system_status === 0) {
        state.mddZeroCounts[name] = (state.mddZeroCounts[name] || 0) + 1;
      } else {
        state.mddZeroCounts[name] = 0;
      }

      if (!state.isSendingParams) {
        const mddModules = (state.config?.modules || []).filter(m => m.type === "mdd");
        const allRunning = mddModules.length > 0 && mddModules.every(m => state.mddStatuses[m.name] === 1);

        if (allRunning && state.controlMode !== "CONTROL") {
          state.controlMode = "CONTROL";
          if (el.lblControlModeStatus) {
            el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-success">制御実行中 (Control Mode)</span>';
          }
        } else if (data.system_status === 0 && (state.mddZeroCounts[name] >= 10) && (state.controlMode === "CONTROL" || prevStatus === 1)) {
          if (state.config?.auto_send_params) {
            state.controlMode = "SENDING";
            if (el.lblControlModeStatus) {
              el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-warning">自動再送信中 (Auto Send)...</span>';
            }
            if (prevStatus === 1) {
              appendTerminalLog(el.behaviorTerminal, `[SYSTEM] マイコン '${name}' の待機状態へのリセットを検知しました。自動送信モードにより最新パラメータを再送信します。`, "system-msg");
            }
          } else {
            state.controlMode = "SETUP";
            if (el.lblControlModeStatus) {
              el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-warning">パラメータ未送信 (待機中)</span>';
            }
            appendTerminalLog(el.behaviorTerminal, `[SYSTEM] マイコン '${name}' の待機状態（パラメータ設定モード）へのリセットを検知しました。パラメータを再送信してください。`, "system-msg");
          }
        }
      }
    }
  }

  // --- 9. ポート一覧 ＆ CAN接続制御 ---
  async function refreshPorts() {
    try {
      const res = await fetch("/api/ports");
      const data = await res.json();
      state.ports = data.ports;

      el.selCanPort.innerHTML = "";
      if (state.ports.length === 0) {
        el.selCanPort.innerHTML = '<option value="">ポート未検出</option>';
        return;
      }

      state.ports.forEach(port => {
        const opt = document.createElement("option");
        opt.value = port;
        opt.textContent = port;
        el.selCanPort.appendChild(opt);
      });
    } catch (err) {
      console.error("ポート取得失敗:", err);
    }
  }

  el.btnRefreshPorts.addEventListener("click", refreshPorts);

  function updateRateUsbHint() {
    if (!el.hintCanRateUsb || !el.selCanRate) return;
    const isUsb = el.panelConnUsb && el.panelConnUsb.style.display !== "none";
    const rate = parseInt(el.selCanRate.value, 10) || 100;
    if (isUsb && rate > 100) {
      el.hintCanRateUsb.style.display = "block";
    } else {
      el.hintCanRateUsb.style.display = "none";
    }
  }

  // Ethernet / USB 接続モードタブ切り替え
  if (el.tabModeEth && el.tabModeUsb) {
    el.tabModeEth.addEventListener("click", () => {
      el.tabModeEth.className = "btn btn-sm btn-primary";
      el.tabModeUsb.className = "btn btn-sm btn-secondary";
      el.panelConnEth.style.display = "block";
      el.panelConnUsb.style.display = "none";
      updateRateUsbHint();
    });

    el.tabModeUsb.addEventListener("click", () => {
      el.tabModeUsb.className = "btn btn-sm btn-primary";
      el.tabModeEth.className = "btn btn-sm btn-secondary";
      el.panelConnUsb.style.display = "block";
      el.panelConnEth.style.display = "none";
      updateRateUsbHint();
    });
  }

  // CAN 通信周期変更イベント
  if (el.selCanRate) {
    el.selCanRate.addEventListener("change", async () => {
      const rate = parseInt(el.selCanRate.value, 10) || 100;
      if (!state.config) state.config = { modules: [] };
      state.config.control_rate_hz = rate;
      updateRateUsbHint();
      await saveConfigToServer();
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] CAN通信周期を ${rate}Hz に変更しました`, "system-msg");
    });
  }

  // Ethernet-CAN 設定の初期ロード
  async function loadEthCanConfig() {
    try {
      const res = await fetch("/api/eth_can/config");
      const cfg = await res.json();
      if (cfg.target_ip && el.txtEthIp) el.txtEthIp.value = cfg.target_ip;
      if (cfg.target_port && el.txtEthPort) el.txtEthPort.value = cfg.target_port;
      if (cfg.can_channel && el.selEthCanChannel) el.selEthCanChannel.value = cfg.can_channel;
    } catch (e) {
      // 読み込み失敗時は初期値を維持
    }
  }
  loadEthCanConfig();

  // Ethernet-CAN チャンネル切り替え (接続中も即座に反映)
  if (el.selEthCanChannel) {
    el.selEthCanChannel.addEventListener("change", async () => {
      const ch = el.selEthCanChannel.value;
      try {
        const res = await fetch("/api/eth_can/channel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ can_channel: ch })
        });
        const data = await res.json();
        if (data.success) {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] チャンネル切替に失敗しました: ${err}`, "error-msg");
      }
    });
  }

  // Ethernet-CAN 接続ボタン
  if (el.btnConnectEth) {
    el.btnConnectEth.addEventListener("click", async () => {
      const ip = el.txtEthIp.value.trim();
      const port = parseInt(el.txtEthPort.value.trim(), 10) || 5000;
      const canChannel = el.selEthCanChannel ? el.selEthCanChannel.value : "can1";

      appendTerminalLog(el.behaviorTerminal, `Ethernet-CAN (${ip}:${port} / ${canChannel.toUpperCase()}) への接続要求を送信中...`);

      try {
        const res = await fetch("/api/eth_can/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_ip: ip, target_port: port, can_channel: canChannel })
        });
        const data = await res.json();
        if (data.success) {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信に失敗しました: ${err}`, "error-msg");
      }
    });
  }

  // Ethernet-CAN 切断ボタン
  if (el.btnDisconnectEth) {
    el.btnDisconnectEth.addEventListener("click", async () => {
      appendTerminalLog(el.behaviorTerminal, "Ethernet-CAN 切断要求を送信中...");
      try {
        const res = await fetch("/api/eth_can/disconnect", { method: "POST" });
        const data = await res.json();
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信失敗: ${err}`, "error-msg");
      }
    });
  }

  // 自動探索チェックボックスの挙動
  if (el.chkAutoConnect) {
    const syncAutoConnectUI = () => {
      const isAuto = el.chkAutoConnect.checked;
      if (el.selCanPort) el.selCanPort.disabled = isAuto;
      if (el.btnRefreshPorts) el.btnRefreshPorts.disabled = isAuto;
    };
    el.chkAutoConnect.addEventListener("change", syncAutoConnectUI);
    syncAutoConnectUI();
  }

  // 接続ボタン
  el.btnConnectCan.addEventListener("click", async () => {
    const auto = el.chkAutoConnect.checked;
    const port = el.selCanPort.value;

    appendTerminalLog(el.behaviorTerminal, "USB-to-CAN 接続要求を送信中...");

    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port: port, auto_connect: auto })
      });
      const data = await res.json();

      if (data.success) {
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } else {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
      }
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信に失敗しました: ${err}`, "error-msg");
    }
  });

  // 切断ボタン
  el.btnDisconnectCan.addEventListener("click", async () => {
    appendTerminalLog(el.behaviorTerminal, "USB-to-CAN 切断要求を送信中...");
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port: "", auto_connect: false }) // 空で送ると切断
      });
      const data = await res.json();
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信失敗: ${err}`, "error-msg");
    }
  });

  // 自動送信モードトグル
  if (el.chkAutoSendParams) {
    el.chkAutoSendParams.addEventListener("change", async () => {
      state.config.auto_send_params = Boolean(el.chkAutoSendParams.checked);
      await saveConfigToServer();
      const statusText = state.config.auto_send_params ? "ON" : "OFF";
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] パラメータ自動送信モードを ${statusText} に切り替えました。`, "system-msg");
    });
  }

  // パラメータ一括送信（Send Params）
  el.btnSendParams.addEventListener("click", async () => {
    await flushPendingConfigSave();
    state.isSendingParams = true;
    state.controlMode = "SENDING";
    if (el.lblControlModeStatus) {
      el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-warning">パラメータ送信・応答待機中...</span>';
    }
    appendTerminalLog(el.behaviorTerminal, "制御パラメータを一括送信中 (マイコンの設定完了応答を待機)...");
    try {
      const res = await fetch("/api/start_control", { method: "POST" });
      const data = await res.json();
      state.isSendingParams = false;

      if (data.success) {
        (state.config?.modules || []).forEach(m => {
          if (m.type === "mdd") state.mddStatuses[m.name] = 1;
        });
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
        if (el.lblControlModeStatus) {
          el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-success">パラメータ設定完了 (Ready)</span>';
        }
        state.controlMode = "CONTROL";
      } else {
        state.controlMode = "SETUP";
        if (el.lblControlModeStatus) {
          el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-warning">パラメータ未送信 (Setup Mode)</span>';
        }
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 送信失敗: ${data.message}`, "error-msg");
      }
    } catch (err) {
      state.isSendingParams = false;
      state.controlMode = "SETUP";
      if (el.lblControlModeStatus) {
        el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-warning">パラメータ未送信 (Setup Mode)</span>';
      }
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信失敗: ${err}`, "error-msg");
    }
  });

  // --- 10. プロファイル管理処理 ---
  async function refreshProfiles() {
    try {
      const res = await fetch("/api/profiles");
      const data = await res.json();
      state.profiles = data.profiles;

      el.profileListUl.innerHTML = "";
      if (state.profiles.length === 0) {
        el.profileListUl.innerHTML = '<li class="profile-item">プロファイルはありません。</li>';
        return;
      }

      state.profiles.forEach(pname => {
        const li = document.createElement("li");
        li.className = "profile-item";
        li.innerHTML = `
          <div class="profile-name-sec">
            <i class="fa-solid fa-file-invoice"></i>
            <span>${pname}</span>
          </div>
          <div class="profile-actions">
            <button class="btn btn-primary btn-xs" onclick="loadProfile('${pname}')">適用</button>
            <button class="btn btn-danger btn-xs" onclick="deleteProfileFile('${pname}')">削除</button>
          </div>
        `;
        el.profileListUl.appendChild(li);
      });
    } catch (err) {
      console.error("プロファイル取得失敗:", err);
    }
  }

  // --- 動作プログラムファイル一覧の動的取得とフォルダー連携 ---
  const btnRefreshBehaviorList = document.getElementById("btn-refresh-behavior-list");
  const btnDeleteBehavior = document.getElementById("btn-delete-behavior");
  const txtNewBehaviorName = document.getElementById("txt-new-behavior-name");
  const btnCreateBehavior = document.getElementById("btn-create-behavior");
  const btnOpenBehaviorFolder = document.getElementById("btn-open-behavior-folder");

  if (btnOpenBehaviorFolder) {
    btnOpenBehaviorFolder.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/behavior/open_folder", { method: "POST" });
        const data = await res.json();
        if (data.success) {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] フォルダーを開けませんでした: ${err}`, "error-msg");
      }
    });
  }

  async function refreshBehaviors(preferredSelect = "") {
    try {
      const prevSelect = preferredSelect || el.selBehaviorScript.value;
      const res = await fetch("/api/behavior/list");
      const data = await res.json();

      if (!data.success || !data.behaviors) {
        console.error("プログラムファイル取得失敗:", data.error || "不明なエラー");
        el.selBehaviorScript.innerHTML = '<option value="">ファイルが見つかりません</option>';
        return;
      }

      // ドロップダウンをクリア
      el.selBehaviorScript.innerHTML = '';

      // 取得したファイル一覧をオプションとして追加
      if (data.behaviors.length === 0) {
        el.selBehaviorScript.innerHTML = '<option value="">プログラムファイルがありません</option>';
      } else {
        data.behaviors.forEach(filename => {
          const option = document.createElement("option");
          option.value = filename;
          option.textContent = filename;
          el.selBehaviorScript.appendChild(option);
        });
        if (prevSelect && data.behaviors.includes(prevSelect)) {
          el.selBehaviorScript.value = prevSelect;
        }
      }
    } catch (err) {
      console.error("プログラムファイル取得失敗:", err);
      el.selBehaviorScript.innerHTML = '<option value="">通信エラー</option>';
    }
  }

  if (btnRefreshBehaviorList) {
    btnRefreshBehaviorList.addEventListener("click", () => refreshBehaviors());
  }

  if (btnCreateBehavior && txtNewBehaviorName) {
    btnCreateBehavior.addEventListener("click", async () => {
      const name = txtNewBehaviorName.value.trim();
      if (!name) {
        alert("新しいスクリプトのファイル名を入力してください (例: my_robot.py)");
        return;
      }
      try {
        const res = await fetch("/api/behavior/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name })
        });
        const data = await res.json();
        if (data.success) {
          txtNewBehaviorName.value = "";
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
          await refreshBehaviors(data.name);
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
          alert(data.message);
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 作成エラー: ${err}`, "error-msg");
      }
    });
  }

  if (btnDeleteBehavior) {
    btnDeleteBehavior.addEventListener("click", async () => {
      const target = el.selBehaviorScript.value;
      if (!target) return;
      if (!confirm(`スクリプト '${target}' を本当に削除しますか？`)) return;
      try {
        const res = await fetch("/api/behavior/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: target })
        });
        const data = await res.json();
        if (data.success) {
          appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
          await refreshBehaviors();
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
          alert(data.message);
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 削除エラー: ${err}`, "error-msg");
      }
    });
  }

  // --- スクリプトコードエディタ ＆ スタックトレース該当行ジャンプ機能 ---
  let currentEditorFile = "";
  let currentEditorLine = 0;

  const btnViewBehaviorCode = document.getElementById("btn-view-behavior-code");
  const codeEditorModal = document.getElementById("code-editor-modal");
  const codeEditorFilename = document.getElementById("code-editor-filename");
  const codeEditorLineBadge = document.getElementById("code-editor-line-badge");
  const codeEditorTextarea = document.getElementById("code-editor-textarea");
  const codeEditorLinenums = document.getElementById("code-editor-linenums");
  const codeEditorHighlight = document.getElementById("code-editor-highlight");
  const codeEditorStatusText = document.getElementById("code-editor-status-text");
  const btnCloseCodeEditor = document.getElementById("btn-close-code-editor");
  const btnCancelCodeEditor = document.getElementById("btn-cancel-code-editor");
  const btnEditorSave = document.getElementById("btn-editor-save");
  const btnEditorOpenVscode = document.getElementById("btn-editor-open-vscode");

  async function openCodeEditorModal(fileName, lineNum = 0) {
    if (!fileName) {
      fileName = el.selBehaviorScript ? el.selBehaviorScript.value : "";
    }
    if (!fileName) {
      alert("表示するスクリプトファイルを選択してください。");
      return;
    }

    const baseName = fileName.replace(/\\/g, "/").split("/").pop();
    currentEditorFile = baseName;
    currentEditorLine = parseInt(lineNum, 10) || 0;

    if (codeEditorFilename) codeEditorFilename.textContent = baseName;
    if (codeEditorLineBadge) {
      if (currentEditorLine > 0) {
        codeEditorLineBadge.textContent = `line ${currentEditorLine}`;
        codeEditorLineBadge.style.display = "inline-block";
      } else {
        codeEditorLineBadge.style.display = "none";
      }
    }
    if (codeEditorTextarea) codeEditorTextarea.value = "# コードを読み込み中...";
    if (codeEditorModal) codeEditorModal.style.display = "flex";

    try {
      const res = await fetch(`/api/behavior/code?name=${encodeURIComponent(baseName)}`);
      const data = await res.json();
      if (!data.success) {
        if (codeEditorTextarea) codeEditorTextarea.value = `# エラー: ${data.message}`;
        return;
      }

      if (codeEditorTextarea) {
        codeEditorTextarea.value = data.code;
        updateLineNumbers(data.code, currentEditorLine);
        setTimeout(() => {
          scrollToEditorLine(currentEditorLine);
        }, 50);
      }
      if (codeEditorStatusText) {
        if (currentEditorLine > 0) {
          codeEditorStatusText.textContent = `スクリプト: ${baseName} | エラー該当行: ${currentEditorLine} 行目 | Ctrl+S で保存`;
        } else {
          codeEditorStatusText.textContent = `スクリプト: ${baseName} | Ctrl+S で保存`;
        }
      }
    } catch (err) {
      if (codeEditorTextarea) codeEditorTextarea.value = `# 読み込み失敗: ${err.message}`;
    }
  }

  function updateLineNumbers(codeText, errorLine = 0) {
    if (!codeEditorLinenums) return;
    const lines = codeText.split("\n");
    const count = Math.max(1, lines.length);
    let html = "";
    for (let i = 1; i <= count; i++) {
      const isErr = (i === errorLine);
      html += `<div class="linenum-item ${isErr ? 'error-line' : ''}">${i}</div>`;
    }
    codeEditorLinenums.innerHTML = html;
  }

  function scrollToEditorLine(lineNum) {
    if (!codeEditorTextarea || lineNum <= 0) {
      if (codeEditorHighlight) codeEditorHighlight.style.display = "none";
      return;
    }
    const lineHeight = 20;
    const targetScroll = Math.max(0, (lineNum - 1) * lineHeight - 100);
    codeEditorTextarea.scrollTop = targetScroll;

    if (codeEditorHighlight) {
      codeEditorHighlight.style.display = "block";
      const topPos = 12 + (lineNum - 1) * lineHeight - codeEditorTextarea.scrollTop;
      codeEditorHighlight.style.top = `${topPos}px`;
    }
  }

  function updateHighlightPosition() {
    if (!codeEditorTextarea || !codeEditorHighlight || currentEditorLine <= 0) return;
    const lineHeight = 20;
    const topPos = 12 + (currentEditorLine - 1) * lineHeight - codeEditorTextarea.scrollTop;
    codeEditorHighlight.style.top = `${topPos}px`;
  }

  async function saveEditorCode() {
    if (!currentEditorFile || !codeEditorTextarea) return;
    if (codeEditorStatusText) codeEditorStatusText.textContent = "保存処理中...";
    try {
      const res = await fetch("/api/behavior/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: currentEditorFile, code: codeEditorTextarea.value })
      });
      const data = await res.json();
      if (data.success) {
        if (codeEditorStatusText) {
          codeEditorStatusText.textContent = `保存完了 (${new Date().toLocaleTimeString()})`;
        }
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } else {
        if (codeEditorStatusText) codeEditorStatusText.textContent = `保存失敗: ${data.message}`;
      }
    } catch (err) {
      if (codeEditorStatusText) codeEditorStatusText.textContent = `通信エラー: ${err.message}`;
    }
  }

  async function openEditorInVscode() {
    if (!currentEditorFile) return;
    try {
      const res = await fetch("/api/behavior/open_vscode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: currentEditorFile, line: currentEditorLine || 1 })
      });
      const data = await res.json();
      if (data.success) {
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } else {
        appendTerminalLog(el.behaviorTerminal, `[WARN] ${data.message}`, "error-msg");
      }
    } catch (err) {
      console.error("VSCode起動リクエストエラー:", err);
    }
  }

  function closeCodeEditorModal() {
    if (codeEditorModal) codeEditorModal.style.display = "none";
  }

  if (btnViewBehaviorCode) {
    btnViewBehaviorCode.addEventListener("click", () => {
      openCodeEditorModal(el.selBehaviorScript ? el.selBehaviorScript.value : "", 0);
    });
  }

  if (btnCloseCodeEditor) btnCloseCodeEditor.addEventListener("click", closeCodeEditorModal);
  if (btnCancelCodeEditor) btnCancelCodeEditor.addEventListener("click", closeCodeEditorModal);
  if (btnEditorSave) btnEditorSave.addEventListener("click", saveEditorCode);
  if (btnEditorOpenVscode) btnEditorOpenVscode.addEventListener("click", openEditorInVscode);

  if (codeEditorTextarea) {
    codeEditorTextarea.addEventListener("scroll", () => {
      if (codeEditorLinenums) {
        codeEditorLinenums.scrollTop = codeEditorTextarea.scrollTop;
      }
      updateHighlightPosition();
    });
    codeEditorTextarea.addEventListener("input", () => {
      updateLineNumbers(codeEditorTextarea.value, currentEditorLine);
    });
    codeEditorTextarea.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        saveEditorCode();
      }
    });
  }

  // ターミナル内のスタックトレースリンククリックの委譲処理
  if (el.behaviorTerminal) {
    el.behaviorTerminal.addEventListener("click", (e) => {
      const link = e.target.closest(".traceback-link");
      if (link) {
        e.preventDefault();
        const fName = link.getAttribute("data-file");
        const lNum = parseInt(link.getAttribute("data-line"), 10) || 0;
        openCodeEditorModal(fName, lNum);
      }
    });
  }

  // プロファイルのロード（グローバル関数化）
  window.loadProfile = async (name) => {
    appendTerminalLog(el.behaviorTerminal, `プロファイル '${name}' をロード中...`);
    try {
      const res = await fetch(`/api/profiles/load?name=${encodeURIComponent(name)}`, { method: "POST" });
      const data = await res.json();
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");

      // 設定ファイルを再読み込みしてDashboardを更新
      await loadConfigAndRender();
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] ロード失敗: ${err}`, "error-msg");
    }
  };

  // プロファイルの削除（グローバル関数化）
  window.deleteProfileFile = async (name) => {
    if (!confirm(`プロファイル '${name}' を本当に削除しますか？`)) {
      return;
    }
    appendTerminalLog(el.behaviorTerminal, `プロファイル '${name}' を削除中...`);
    try {
      const res = await fetch(`/api/profiles/delete?name=${encodeURIComponent(name)}`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
        refreshProfiles();
      } else {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 削除失敗: ${data.detail || data.message}`, "error-msg");
      }
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 削除失敗: ${err}`, "error-msg");
    }
  };

  // プロファイル新規保存
  el.btnSaveProfile.addEventListener("click", async () => {
    const name = el.txtNewProfileName.value.trim();
    if (!name) return;

    appendTerminalLog(el.behaviorTerminal, `現在の構成をプロファイル '${name}' として保存中...`);
    try {
      const res = await fetch(`/api/profiles/save?name=${encodeURIComponent(name)}`, { method: "POST" });
      const data = await res.json();
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");

      el.txtNewProfileName.value = "";
      refreshProfiles();
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 保存失敗: ${err}`, "error-msg");
    }
  });

  // プロファイルエクスポート
  el.btnExportProfile.addEventListener("click", async () => {
    try {
      const res = await fetch("/api/config");
      const configData = await res.json();

      const blob = new Blob([JSON.stringify(configData, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);

      const a = document.createElement("a");
      a.href = url;
      a.download = "modules_config.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("エクスポート失敗:", err);
    }
  });

  // プロファイルインポート
  el.fileImportProfile.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const configData = JSON.parse(event.target.result);

        // サーバーの設定を上書き更新
        const res = await fetch("/api/config/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(configData)
        });
        const data = await res.json();

        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] 設定ファイルをインポートしました: ${data.message}`, "system-msg");
        await loadConfigAndRender();
      } catch (err) {
        alert("インポートに失敗しました。JSONファイルの構造が正しいか確認してください。");
      }
    };
    reader.readAsText(file);
  });

  // --- 11. 動作プログラム(Behavior)の起動 ＆ 停止制御 ---
  el.btnStartBehavior.addEventListener("click", async () => {
    const script = el.selBehaviorScript.value;
    if (!script) {
      alert("実行するスクリプトを選択してください。");
      return;
    }
    appendTerminalLog(el.behaviorTerminal, `プログラム '${script}' の起動要求を送信...`);
    try {
      const res = await fetch("/api/behavior/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ behavior_name: script })
      });
      const data = await res.json();
      if (data.success) {
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } else {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
        // 構文エラーなどの行番号が含まれている場合は自動でエディタを開いて該当行をハイライト
        const lineMatch = data.message.match(/line\s+(\d+)/);
        if (lineMatch) {
          const errLine = parseInt(lineMatch[1], 10) || 0;
          setTimeout(() => {
            openCodeEditorModal(script, errLine);
          }, 200);
        }
      }
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信エラー: ${err}`, "error-msg");
    }
  });

  el.btnStopBehavior.addEventListener("click", async () => {
    appendTerminalLog(el.behaviorTerminal, "プログラム停止要求を送信...");
    try {
      const res = await fetch("/api/behavior/stop", { method: "POST" });
      const data = await res.json();
      if (data.success) {
        appendTerminalLog(el.behaviorTerminal, `[SYSTEM] ${data.message}`, "system-msg");
      } else {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
      }
    } catch (err) {
      appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信エラー: ${err}`, "error-msg");
    }
  });

  el.btnClearConsole.addEventListener("click", () => {
    el.behaviorTerminal.innerHTML = '<div class="terminal-line system-msg">[SYSTEM] ターミナルをクリアしました。</div>';
  });

  // --- 12. モジュール動的削除 ＆ 編集用（グローバル定義） ---
  window.deleteModule = async (name) => {
    if (!confirm(`本当にモジュール '${name}' を削除しますか？`)) return;

    // 設定ファイルから除外して更新
    state.config.modules = state.config.modules.filter(m => m.name !== name);

    try {
      const res = await fetch("/api/config/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.config)
      });
      const data = await res.json();
      appendTerminalLog(el.behaviorTerminal, `モジュールを削除しました: ${data.message}`);
      await loadConfigAndRender();
    } catch (err) {
      console.error("モジュール削除失敗:", err);
    }
  };

  let editingModuleOriginalName = null;

  // モジュール種類ごとの初期値定義
  const MODULE_TYPE_DEFAULTS = {
    mdd: { name: "MDD1", base_id: "1" },
    servo: { name: "Servo1", base_id: "0x100" },
    solenoid: { name: "SV1", base_id: "0x300" },
    robomas: { name: "RM1", base_id: "1" },
    robostride: { name: "RS1", base_id: "1" },
    vesc: { name: "VESC1", base_id: "0x64" }
  };
  const DEFAULT_MODULE_NAMES = new Set(Object.values(MODULE_TYPE_DEFAULTS).map(d => d.name));
  const DEFAULT_MODULE_IDS = new Set(Object.values(MODULE_TYPE_DEFAULTS).map(d => d.base_id));

  function updateModalTypeUi(type) {
    const isRobomas = type === "robomas";
    const isRobostride = type === "robostride";
    const isVesc = type === "vesc";
    if (el.modalRobomasGroup) {
      el.modalRobomasGroup.style.display = isRobomas ? "block" : "none";
    }
    if (el.modalRobostrideGroup) {
      el.modalRobostrideGroup.style.display = isRobostride ? "block" : "none";
    }
    if (el.modalVescGroup) {
      el.modalVescGroup.style.display = isVesc ? "block" : "none";
    }
    const isMdd = type === "mdd";
    if (el.modalIdLabel) {
      el.modalIdLabel.textContent = isMdd
        ? "MDD Node ID (1〜254)"
        : isRobomas
          ? "Motor ID (1〜8, GM6020は1〜7)"
          : isRobostride
            ? "Motor ID (1〜127)"
            : isVesc
              ? "VESC ID (0x64, 0x65, ...)"
              : "Base CAN ID (Hex形式)";
    }
    if (el.modalModuleId) {
      el.modalModuleId.placeholder = (isMdd || isRobomas || isRobostride) ? "例: 1" : isVesc ? "例: 0x64" : "例: 0x200";
    }
  }

  // 新規追加時に種類に応じた初期値を適用する（手入力済みの項目は上書きしない）
  function applyDefaultModuleInputs(type, force = false) {
    const defaults = MODULE_TYPE_DEFAULTS[type];
    if (!defaults) return;
    const currentName = el.modalModuleName.value.trim();
    const currentId = el.modalModuleId.value.trim();
    if (force || !currentName || DEFAULT_MODULE_NAMES.has(currentName)) {
      el.modalModuleName.value = defaults.name;
    }
    if (force || !currentId || DEFAULT_MODULE_IDS.has(currentId)) {
      el.modalModuleId.value = defaults.base_id;
    }
  }

  window.editModule = (name) => {
    const mod = state.config.modules.find(m => m.name === name);
    if (!mod) return;
    editingModuleOriginalName = mod.name;
    el.modalModuleType.value = mod.type;
    el.modalModuleName.value = mod.name;
    el.modalModuleId.value = mod.base_id;
    if (el.modalModuleChannel) {
      el.modalModuleChannel.value = (mod.can_channel && ["can1", "can2", "both"].includes(mod.can_channel))
        ? mod.can_channel
        : "default";
    }
    if (el.modalRobomasModel && el.modalRobomasMode) {
      const rm = mod.robomas || {};
      el.modalRobomasModel.value = rm.motor_model || "m3508";
      el.modalRobomasMode.value = rm.control_mode || "current";
    }
    if (el.modalRobostrideModel && el.modalRobostrideMode) {
      const rs = mod.robostride || {};
      el.modalRobostrideModel.value = rs.motor_model || "rs01";
      el.modalRobostrideMode.value = rs.control_mode || "speed";
    }
    updateModalTypeUi(mod.type);
    el.modalModuleDesc.value = mod.description || "";
    el.modal.classList.add("active");
  };

  // モーダル制御
  el.btnAddModuleModal.addEventListener("click", () => {
    editingModuleOriginalName = null;
    el.modalModuleType.value = "mdd";
    updateModalTypeUi("mdd");
    applyDefaultModuleInputs("mdd", true);
    if (el.modalRobomasModel) el.modalRobomasModel.value = "m3508";
    if (el.modalRobomasMode) el.modalRobomasMode.value = "current";
    if (el.modalRobostrideModel) el.modalRobostrideModel.value = "rs01";
    if (el.modalRobostrideMode) el.modalRobostrideMode.value = "speed";
    if (el.modalModuleChannel) el.modalModuleChannel.value = "default";
    el.modalModuleDesc.value = "";
    el.modal.classList.add("active");
  });

  el.modalModuleType.addEventListener("change", () => {
    updateModalTypeUi(el.modalModuleType.value);
    if (editingModuleOriginalName) return;
    applyDefaultModuleInputs(el.modalModuleType.value, false);
  });

  if (el.modalRobomasModel) {
    el.modalRobomasModel.addEventListener("change", () => {
      if (editingModuleOriginalName || !el.modalRobomasMode) return;
      el.modalRobomasMode.value = el.modalRobomasModel.value === "gm6020" ? "voltage" : "current";
    });
  }

  el.btnCloseModal.addEventListener("click", closeModal);
  el.btnCancelModal.addEventListener("click", closeModal);

  function closeModal() {
    el.modal.classList.remove("active");
    editingModuleOriginalName = null;
    // フォームクリア
    el.modalModuleName.value = "";
    el.modalModuleId.value = "";
    if (el.modalModuleChannel) el.modalModuleChannel.value = "default";
    el.modalModuleDesc.value = "";
  }

  el.btnSaveModule.addEventListener("click", async () => {
    const type = el.modalModuleType.value;
    const name = el.modalModuleName.value.trim();
    const id = el.modalModuleId.value.trim();
    const ch = el.modalModuleChannel ? el.modalModuleChannel.value : "default";
    const desc = el.modalModuleDesc.value.trim();

    if (!name || !id) {
      alert("名前とBase CAN IDは必須です。");
      return;
    }

    if (editingModuleOriginalName) {
      if (name !== editingModuleOriginalName && state.config.modules.some(m => m.name === name)) {
        alert("すでに同じ名前のモジュールが存在します。");
        return;
      }
      const mod = state.config.modules.find(m => m.name === editingModuleOriginalName);
      if (mod) {
        mod.name = name;
        mod.type = type;
        mod.base_id = id;
        mod.description = desc;
        if (ch === "can1" || ch === "can2" || ch === "both") {
          mod.can_channel = ch;
        } else {
          delete mod.can_channel;
        }
        if (type === "mdd" && !mod.parameters) {
          mod.parameters = {
            m1: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
            m2: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
            m3: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
            m4: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 }
          };
        }
        if (type === "robomas") {
          const rmModel = el.modalRobomasModel ? el.modalRobomasModel.value : "m3508";
          const rmMode = el.modalRobomasMode ? el.modalRobomasMode.value : "current";
          if (!mod.robomas) {
            mod.robomas = {
              motor_model: rmModel,
              control_mode: rmMode,
              vel_kp: 20.0, vel_ki: 0.0, vel_kd: 0.0,
              pos_kp: 3.0, pos_ki: 0.0, pos_kd: 0.0,
              max_speed_rpm: 300.0,
              max_output: rmModel === "gm6020" && rmMode !== "current" ? 25000.0 : 10000.0,
              direction: 1
            };
          } else {
            mod.robomas.motor_model = rmModel;
            mod.robomas.control_mode = rmMode;
          }
        } else if (type === "robostride") {
          const rsModel = el.modalRobostrideModel ? el.modalRobostrideModel.value : "rs01";
          const rsMode = el.modalRobostrideMode ? el.modalRobostrideMode.value : "speed";
          mod.robostride = {
            motor_model: rsModel,
            control_mode: rsMode
          };
        }
      }
    } else {
      // 重複チェック
      if (state.config.modules.some(m => m.name === name)) {
        alert("すでに同じ名前のモジュールが存在します。");
        return;
      }

      // 新規モジュールオブジェクト
      const newMod = {
        name: name,
        type: type,
        base_id: id,
        description: desc
      };
      if (ch === "can1" || ch === "can2" || ch === "both") {
        newMod.can_channel = ch;
      }
      if (type === "robomas") {
        const rmModel = el.modalRobomasModel ? el.modalRobomasModel.value : "m3508";
        const rmMode = el.modalRobomasMode ? el.modalRobomasMode.value : "current";
        newMod.robomas = {
          motor_model: rmModel,
          control_mode: rmMode,
          vel_kp: 20.0, vel_ki: 0.0, vel_kd: 0.0,
          pos_kp: 3.0, pos_ki: 0.0, pos_kd: 0.0,
          max_speed_rpm: 300.0,
          max_output: rmModel === "gm6020" && rmMode !== "current" ? 25000.0 : 10000.0,
          direction: 1
        };
      } else if (type === "robostride") {
        const rsModel = el.modalRobostrideModel ? el.modalRobostrideModel.value : "rs01";
        const rsMode = el.modalRobostrideMode ? el.modalRobostrideMode.value : "speed";
        newMod.robostride = {
          motor_model: rsModel,
          control_mode: rsMode
        };
      } else if (type === "vesc") {
        const vModel = el.modalVescModel ? el.modalVescModel.value : "m2006";
        const vMode = el.modalVescMode ? el.modalVescMode.value : "duty";
        const gearRatio = vModel === "m3508" ? 19.203 : (vModel === "direct" ? 1.0 : 36.0);
        newMod.vesc = {
          motor_model: vModel,
          pole_pairs: 7,
          gear_ratio: gearRatio,
          control_mode: vMode,
          vel_kp: 0.002, vel_ki: 0.0, vel_kd: 0.0,
          pos_kp: 2.0, pos_ki: 0.0, pos_kd: 0.0,
          max_speed_rpm: 100.0,
          max_duty: 0.5,
          max_current: 10.0,
          direction: 1
        };
      }

      // MDD特有の初期パラメータ構造を追加
      if (type === "mdd") {
        newMod.parameters = {
          m1: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
          m2: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
          m3: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 },
          m4: { p: 10.0, i: 0.0, d: 0.0, diameter: 100.0, direction: 1, mode: 0, max_pwm: 99 }
        };
      }

      state.config.modules.push(newMod);
    }

    try {
      const res = await fetch("/api/config/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.config)
      });
      const data = await res.json();
      appendTerminalLog(el.behaviorTerminal, `モジュールを追加しました: ${data.message}`);

      closeModal();
      await loadConfigAndRender();
    } catch (err) {
      console.error("モジュール追加失敗:", err);
    }
  });

  // 非常停止
  el.btnEmergencyStop.addEventListener("click", async () => {
    appendTerminalLog(el.behaviorTerminal, "🚨 [EMERGENCY STOP] 非常停止コマンドを発行しました！", "error-msg");
    // 全モジュールのUI継続送信タイマーを停止
    stopAllModuleSendIntervals();
    Object.keys(state.moduleSendToggles).forEach(name => {
      state.moduleSendToggles[name] = false;
      const toggle = document.getElementById(`toggle-send-${name}`);
      if (toggle) toggle.checked = false;
    });

    // 全指令を停止するために WebSocket に停止要求を一括送信
    state.config.modules.forEach(mod => {
      if (mod.type === "mdd") {
        for (let i = 1; i <= 4; i++) {
          const slider = document.getElementById(`range-${mod.name}-m${i}`);
          const valEl = document.getElementById(`val-${mod.name}-m${i}`);
          if (slider) slider.value = 0;
          if (valEl) {
            const mode = mod.parameters?.[`m${i}`]?.mode ?? 0;
            const unit = mode === 0 ? "%" : mode === 1 ? "rps" : "deg";
            valEl.textContent = `0.0 ${unit}`;
          }
        }
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: "mdd_cmd", name: mod.name, targets: [0, 0, 0, 0] }));
        }
      } else if (mod.type === "solenoid") {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: "solenoid_cmd", name: mod.name, valves: new Array(12).fill(false) }));
        }
      } else if (mod.type === "robomas") {
        const slider = document.getElementById(`range-${mod.name}-rm`);
        const numInput = document.getElementById(`num-${mod.name}-rm`);
        if (slider) slider.value = 0;
        if (numInput) numInput.value = 0;
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          const stopMode = mod.robomas?.motor_model === "gm6020" ? "voltage" : "current";
          state.ws.send(JSON.stringify({ type: "robomas_cmd", name: mod.name, target: 0, mode: stopMode }));
        }
      } else if (mod.type === "robostride") {
        const slider = document.getElementById(`range-${mod.name}-rs`);
        const numInput = document.getElementById(`num-${mod.name}-rs`);
        if (slider) slider.value = 0;
        if (numInput) numInput.value = 0;
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: "robostride_cmd", name: mod.name, target: 0, mode: "current", enable: false }));
        }
      } else if (mod.type === "vesc") {
        const slider = document.getElementById(`range-${mod.name}-vesc`);
        const numInput = document.getElementById(`vesc-input-${mod.name}`);
        if (slider) slider.value = 0;
        if (numInput) numInput.value = 0;
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: "vesc_cmd", name: mod.name, target: 0, mode: "current" }));
        }
      }
    });

    // 非常停止 API の呼び出し (全モータ即時停止 + パラメータ設定モードへリセット)
    try {
      await fetch("/api/system/emergency_stop", { method: "POST" });
    } catch (err) {
      console.error("非常停止API呼び出しエラー:", err);
    }
    state.controlMode = "SETUP";
    if (el.lblControlModeStatus) {
      el.lblControlModeStatus.innerHTML = 'ステータス: <span class="badge badge-danger">非常停止 (待機中)</span>';
    }
  });

  // 設定保存用APIの呼び出し (デバウンス対応)
  let configSaveTimer = null;
  function scheduleSaveConfigToServer() {
    if (configSaveTimer) {
      clearTimeout(configSaveTimer);
    }
    configSaveTimer = setTimeout(() => {
      configSaveTimer = null;
      saveConfigToServer();
    }, 200);
  }

  async function flushPendingConfigSave() {
    if (configSaveTimer) {
      clearTimeout(configSaveTimer);
      configSaveTimer = null;
      await saveConfigToServer();
    }
  }

  async function saveConfigToServer() {
    try {
      await fetch("/api/config/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.config)
      });
    } catch (err) {
      console.error("設定の自動保存に失敗しました:", err);
    }
  }

  // --- 13. 初期化処理の実行 (並列フェッチで初期画面描画を高速化) ---
  connectWebSocket();
  Promise.allSettled([
    loadConfigAndRender(),
    refreshPorts(),
    refreshProfiles(),
    refreshBehaviors()
  ]).catch(err => console.error("初期化データ取得エラー:", err));

  // GitHub Releases アップデート確認・適用 ＆ デスクトップメニューバー制御
  const lblAppVersion = document.getElementById("lbl-app-version");
  const lblSidebarVersion = document.getElementById("lbl-sidebar-version");
  const lblAboutVer = document.getElementById("lbl-about-ver");
  const btnCheckUpdate = document.getElementById("btn-check-update");
  const btnApplyUpdate = document.getElementById("btn-apply-update");
  const btnReportIssue = document.getElementById("btn-report-issue");
  const btnHelpInfo = document.getElementById("btn-help-info");

  // アップデート確認モーダル要素
  const updateModal = document.getElementById("update-check-modal");
  const btnCloseUpdateModal = document.getElementById("btn-close-update-modal");
  const btnCancelUpdateModal = document.getElementById("btn-cancel-update-modal");
  const btnExecUpdateModal = document.getElementById("btn-exec-update-modal");
  const btnRestartNow = document.getElementById("btn-restart-now");
  const lblModalCurVer = document.getElementById("lbl-modal-cur-ver");
  const lblModalLatestVer = document.getElementById("lbl-modal-latest-ver");
  const lblUpdateModalMsg = document.getElementById("lbl-update-modal-msg");
  const boxUpdateReleaseNotes = document.getElementById("box-update-release-notes");
  const progressContainer = document.getElementById("update-progress-container");
  const progressSpinner = document.getElementById("update-progress-spinner");
  const progressStep = document.getElementById("update-progress-step");
  const progressTimer = document.getElementById("update-progress-timer");
  const progressBarFill = document.getElementById("update-progress-bar-fill");
  const progressDetail = document.getElementById("update-progress-detail");

  // ヘルプ / 権利情報モーダル要素
  const helpAboutModal = document.getElementById("help-about-modal");
  const btnCloseHelpModal = document.getElementById("btn-close-help-modal");
  const btnOkHelpModal = document.getElementById("btn-ok-help-modal");
  const btnOpenHelp = document.getElementById("btn-open-help");
  const btnAppUninstall = document.getElementById("btn-app-uninstall");

  if (btnOpenHelp && helpAboutModal) {
    btnOpenHelp.addEventListener("click", () => helpAboutModal.classList.add("active"));
  }

  if (btnAppUninstall) {
    btnAppUninstall.addEventListener("click", async () => {
      if (!confirm("Altair_module_system_control をアンインストールしますか？\nWindowsのアンインストーラーを起動します。")) {
        return;
      }
      try {
        const res = await fetch("/api/system/uninstall", { method: "POST" });
        const data = await res.json();
        alert(data.message);
        if (data.success && helpAboutModal) {
          helpAboutModal.classList.remove("active");
        }
      } catch (err) {
        alert("アンインストーラーの起動要求に失敗しました: " + err);
      }
    });
  }

  async function openExternalUrl(url) {
    try {
      await fetch("/api/open_url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url })
      });
    } catch (_) {
      window.open(url, "_blank");
    }
  }

  // Sken 技術資料の埋め込みビュー制御・外部リンククリックイベント
  const SKEN_DOCS_URL = "https://altairu.github.io/sken_training_materials/";
  const skenDocsIframe = document.getElementById("sken-docs-iframe");
  const skenDocsStatus = document.getElementById("sken-docs-status");
  const skenDocsStatusText = document.getElementById("sken-docs-status-text");
  const btnSkenHome = document.getElementById("btn-sken-home");
  const btnSkenReload = document.getElementById("btn-sken-reload");

  function loadSkenDocsUrl(url) {
    if (!skenDocsIframe) return;
    if (skenDocsStatus && skenDocsStatusText) {
      if (navigator.onLine === false) {
        skenDocsStatusText.textContent = "オフラインのため技術資料を読み込めません。インターネット接続を確認してください。";
      } else {
        skenDocsStatusText.textContent = "Sken 技術資料を読み込み中です...";
      }
      skenDocsStatus.classList.add("visible");
    }
    skenDocsIframe.dataset.loaded = "true";
    skenDocsIframe.src = url;
  }

  function initSkenDocsIfNeeded() {
    if (!skenDocsIframe) return;
    if (skenDocsIframe.dataset.loaded !== "true") {
      loadSkenDocsUrl(SKEN_DOCS_URL);
    }
  }

  if (skenDocsIframe) {
    skenDocsIframe.addEventListener("load", () => {
      if (skenDocsStatus) {
        skenDocsStatus.classList.remove("visible");
      }
    });
  }

  if (btnSkenHome) {
    btnSkenHome.addEventListener("click", () => {
      loadSkenDocsUrl(SKEN_DOCS_URL);
    });
  }

  if (btnSkenReload) {
    btnSkenReload.addEventListener("click", () => {
      if (!skenDocsIframe) return;
      try {
        skenDocsIframe.contentWindow.location.reload();
      } catch (_) {
        loadSkenDocsUrl(skenDocsIframe.src || SKEN_DOCS_URL);
      }
    });
  }

  document.querySelectorAll(".link-view-sken-docs").forEach(elBtn => {
    elBtn.addEventListener("click", (e) => {
      e.preventDefault();
      activateView("view-sken-docs");
    });
  });

  document.querySelectorAll(".link-open-sken-docs, #btn-modal-open-sken").forEach(elBtn => {
    elBtn.addEventListener("click", (e) => {
      e.preventDefault();
      openExternalUrl(SKEN_DOCS_URL);
    });
  });

  let updateTimerInterval = null;

  async function triggerAppRestart() {
    if (progressStep) progressStep.textContent = "アプリを再起動中...";
    if (progressDetail) progressDetail.textContent = "新しいプロセスを起動しています。まもなく画面が再読み込みされます...";
    if (btnRestartNow) {
      btnRestartNow.disabled = true;
      btnRestartNow.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> 再起動中...`;
    }

    try {
      await fetch("/api/system/restart", { method: "POST" });
    } catch (_) {
      // サーバープロセスが終了するとfetchがエラーになる場合があるが正常
    }

    // サーバーが新プロセスで立ち上がるまでポーリングし、応答があれば画面をリロード
    let pollCount = 0;
    const pollInterval = setInterval(async () => {
      pollCount++;
      try {
        const res = await fetch("/api/update/check", { cache: "no-store" });
        if (res.ok) {
          clearInterval(pollInterval);
          window.location.reload();
        }
      } catch (_) {
        // まだ起動準備中
      }
      if (pollCount > 30) {
        clearInterval(pollInterval);
        if (progressDetail) {
          progressDetail.textContent = "再起動に時間がかかっています。手動でアプリを起動してください。";
        }
      }
    }, 1000);
  }

  async function executeSelfUpdate() {
    // モーダルが閉じていれば開く
    if (updateModal && !updateModal.classList.contains("active")) {
      updateModal.classList.add("active");
    }

    if (!confirm("GitHub Releases から最新バージョンをダウンロードして更新しますか？\n更新完了後、アプリは自動で再起動されます。")) {
      return;
    }

    // UI状態を更新中へ切り替え
    if (btnApplyUpdate) btnApplyUpdate.disabled = true;
    if (btnExecUpdateModal) btnExecUpdateModal.style.display = "none";
    if (btnCancelUpdateModal) {
      btnCancelUpdateModal.disabled = true;
      btnCancelUpdateModal.textContent = "更新処理中...";
    }
    if (btnCloseUpdateModal) btnCloseUpdateModal.disabled = true;
    if (btnRestartNow) btnRestartNow.style.display = "none";

    // プログレスインジケーター表示
    if (progressContainer) {
      progressContainer.style.display = "block";
    }
    if (progressSpinner) {
      progressSpinner.className = "fa-solid fa-circle-notch fa-spin";
      progressSpinner.style.color = "var(--color-primary, #3b82f6)";
    }
    if (progressStep) progressStep.textContent = "最新バイナリをダウンロード中 (1/3)";
    if (progressBarFill) {
      progressBarFill.className = "update-progress-bar-fill indeterminate";
      progressBarFill.style.width = "100%";
    }
    if (progressTimer) progressTimer.textContent = "0s";
    if (progressDetail) {
      progressDetail.textContent = "GitHub Releases から最新バイナリを受信しています...";
    }
    if (lblUpdateModalMsg) {
      lblUpdateModalMsg.textContent = "ダウンロードと適用を実行しています。しばらくお待ちください...";
    }

    appendTerminalLog(el.behaviorTerminal, "[UPDATE] 最新バイナリをダウンロードして適用中...", "system-msg");

    // 経過秒数タイマー開始（フリーズしていないことの明示）
    let elapsedSeconds = 0;
    if (updateTimerInterval) clearInterval(updateTimerInterval);
    updateTimerInterval = setInterval(() => {
      elapsedSeconds++;
      if (progressTimer) progressTimer.textContent = `${elapsedSeconds}s`;

      if (elapsedSeconds >= 4 && elapsedSeconds < 10) {
        if (progressStep) progressStep.textContent = "バイナリを受信中... (1/3)";
        if (progressDetail) progressDetail.textContent = "GitHub からデータをダウンロードしています。ネットワーク状況により数十秒かかる場合があります...";
      } else if (elapsedSeconds >= 10 && elapsedSeconds < 25) {
        if (progressStep) progressStep.textContent = "データ受信・検証中... (2/3)";
        if (progressDetail) progressDetail.textContent = "大きなアセットをダウンロード中です。処理は正常に進行しています...";
      } else if (elapsedSeconds >= 25) {
        if (progressStep) progressStep.textContent = "ファイルを展開・置換中... (2/3)";
        if (progressDetail) progressDetail.textContent = "アーカイブの展開と実行ファイルの安全な置換を行っています...";
      }
    }, 1000);

    try {
      const res = await fetch("/api/update/apply", { method: "POST" });
      const data = await res.json();
      clearInterval(updateTimerInterval);

      if (data.success && data.updated) {
        // アップデート成功
        appendTerminalLog(el.behaviorTerminal, `[UPDATE] ${data.message}`, "system-msg");
        if (lblUpdateModalMsg) lblUpdateModalMsg.textContent = data.message;
        if (progressSpinner) {
          progressSpinner.className = "fa-solid fa-circle-check";
          progressSpinner.style.color = "#10b981";
        }
        if (progressStep) progressStep.textContent = "アップデート完了 (3/3)";
        if (progressBarFill) {
          progressBarFill.className = "update-progress-bar-fill success";
          progressBarFill.style.width = "100%";
        }

        if (btnRestartNow) {
          btnRestartNow.style.display = "inline-flex";
          btnRestartNow.disabled = false;
          btnRestartNow.innerHTML = `<i class="fa-solid fa-rotate-right"></i> 今すぐ再起動`;
          btnRestartNow.onclick = () => {
            clearInterval(countdownInterval);
            triggerAppRestart();
          };
        }

        // 2秒カウントダウン後に自動再起動
        let count = 2;
        if (progressDetail) {
          progressDetail.textContent = `${count}秒後にアプリを自動再起動します...`;
        }
        const countdownInterval = setInterval(() => {
          count--;
          if (count > 0) {
            if (progressDetail) {
              progressDetail.textContent = `${count}秒後にアプリを自動再起動します...`;
            }
          } else {
            clearInterval(countdownInterval);
            triggerAppRestart();
          }
        }, 1000);

      } else if (data.success && !data.updated) {
        // すでに最新
        appendTerminalLog(el.behaviorTerminal, `[UPDATE] ${data.message}`, "system-msg");
        if (lblUpdateModalMsg) lblUpdateModalMsg.textContent = data.message;
        if (progressSpinner) {
          progressSpinner.className = "fa-solid fa-circle-info";
          progressSpinner.style.color = "#3b82f6";
        }
        if (progressStep) progressStep.textContent = "すでに最新バージョンです";
        if (progressBarFill) {
          progressBarFill.className = "update-progress-bar-fill success";
        }
        if (progressDetail) progressDetail.textContent = data.message;
        if (btnCancelUpdateModal) {
          btnCancelUpdateModal.disabled = false;
          btnCancelUpdateModal.textContent = "閉じる";
        }
        if (btnCloseUpdateModal) btnCloseUpdateModal.disabled = false;

      } else {
        // エラー
        appendTerminalLog(el.behaviorTerminal, `[ERROR] ${data.message}`, "error-msg");
        if (lblUpdateModalMsg) lblUpdateModalMsg.textContent = `エラー: ${data.message}`;
        if (progressSpinner) {
          progressSpinner.className = "fa-solid fa-circle-xmark";
          progressSpinner.style.color = "#ef4444";
        }
        if (progressStep) progressStep.textContent = "アップデート失敗";
        if (progressBarFill) {
          progressBarFill.className = "update-progress-bar-fill error";
        }
        if (progressDetail) progressDetail.textContent = data.message;
        if (btnApplyUpdate) btnApplyUpdate.disabled = false;
        if (btnExecUpdateModal) {
          btnExecUpdateModal.style.display = "inline-flex";
          btnExecUpdateModal.disabled = false;
        }
        if (btnCancelUpdateModal) {
          btnCancelUpdateModal.disabled = false;
          btnCancelUpdateModal.textContent = "閉じる";
        }
        if (btnCloseUpdateModal) btnCloseUpdateModal.disabled = false;
      }
    } catch (err) {
      clearInterval(updateTimerInterval);
      appendTerminalLog(el.behaviorTerminal, `[ERROR] アップデート適用エラー: ${err}`, "error-msg");
      if (lblUpdateModalMsg) lblUpdateModalMsg.textContent = `通信エラー: ${err}`;
      if (progressSpinner) {
        progressSpinner.className = "fa-solid fa-circle-xmark";
        progressSpinner.style.color = "#ef4444";
      }
      if (progressStep) progressStep.textContent = "アップデート失敗";
      if (progressBarFill) {
        progressBarFill.className = "update-progress-bar-fill error";
      }
      if (progressDetail) progressDetail.textContent = String(err);
      if (btnApplyUpdate) btnApplyUpdate.disabled = false;
      if (btnExecUpdateModal) {
        btnExecUpdateModal.style.display = "inline-flex";
        btnExecUpdateModal.disabled = false;
      }
      if (btnCancelUpdateModal) {
        btnCancelUpdateModal.disabled = false;
        btnCancelUpdateModal.textContent = "閉じる";
      }
      if (btnCloseUpdateModal) btnCloseUpdateModal.disabled = false;
    }
  }

  async function checkAppUpdate(manual = false) {
    if (manual && updateModal) {
      if (lblModalLatestVer) lblModalLatestVer.textContent = "確認中...";
      if (lblUpdateModalMsg) lblUpdateModalMsg.textContent = "GitHub Releases に問い合わせています...";
      if (boxUpdateReleaseNotes) boxUpdateReleaseNotes.style.display = "none";
      if (btnExecUpdateModal) btnExecUpdateModal.style.display = "none";
      if (btnRestartNow) btnRestartNow.style.display = "none";
      if (progressContainer) progressContainer.style.display = "none";
      if (btnCancelUpdateModal) {
        btnCancelUpdateModal.disabled = false;
        btnCancelUpdateModal.textContent = "閉じる";
      }
      if (btnCloseUpdateModal) btnCloseUpdateModal.disabled = false;
      updateModal.classList.add("active");
    }

    try {
      const res = await fetch("/api/update/check");
      const data = await res.json();
      if (data.current_version) {
        const vText = `v${data.current_version}`;
        if (lblAppVersion && lblAppVersion.textContent !== vText) lblAppVersion.textContent = vText;
        if (lblSidebarVersion && lblSidebarVersion.textContent !== vText) lblSidebarVersion.textContent = vText;
        if (lblAboutVer && lblAboutVer.textContent !== vText) lblAboutVer.textContent = vText;
        if (lblModalCurVer && lblModalCurVer.textContent !== vText) lblModalCurVer.textContent = vText;
      }
      if (lblModalLatestVer && data.latest_version) {
        lblModalLatestVer.textContent = `v${data.latest_version}`;
      }
      if (lblUpdateModalMsg && data.message) {
        lblUpdateModalMsg.textContent = data.message;
      }
      if (boxUpdateReleaseNotes) {
        if (data.release_notes && data.release_notes.trim().length > 0) {
          boxUpdateReleaseNotes.textContent = data.release_notes;
          boxUpdateReleaseNotes.style.display = "block";
        } else {
          boxUpdateReleaseNotes.style.display = "none";
        }
      }

      if (data.update_available) {
        if (btnApplyUpdate) {
          btnApplyUpdate.style.display = "inline-flex";
          btnApplyUpdate.innerHTML = `<i class="fa-solid fa-cloud-arrow-down"></i> v${data.latest_version} へ更新`;
        }
        if (btnExecUpdateModal) {
          btnExecUpdateModal.style.display = "inline-flex";
        }
        appendTerminalLog(el.behaviorTerminal, `[UPDATE] ${data.message}`, "system-msg");
      } else if (manual) {
        appendTerminalLog(el.behaviorTerminal, `[UPDATE] ${data.message}`, "system-msg");
      }
    } catch (err) {
      if (lblUpdateModalMsg) {
        lblUpdateModalMsg.textContent = `アップデート確認に失敗しました: ${err}`;
      }
      if (manual) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] アップデート確認エラー: ${err}`, "error-msg");
      }
    }
  }

  if (btnCheckUpdate) {
    btnCheckUpdate.addEventListener("click", () => checkAppUpdate(true));
  }
  if (btnApplyUpdate) {
    btnApplyUpdate.addEventListener("click", executeSelfUpdate);
  }
  if (btnExecUpdateModal) {
    btnExecUpdateModal.addEventListener("click", executeSelfUpdate);
  }
  if (btnCloseUpdateModal && updateModal) {
    btnCloseUpdateModal.addEventListener("click", () => {
      if (btnCloseUpdateModal.disabled) return;
      updateModal.classList.remove("active");
    });
  }
  if (btnCancelUpdateModal && updateModal) {
    btnCancelUpdateModal.addEventListener("click", () => {
      if (btnCancelUpdateModal.disabled) return;
      updateModal.classList.remove("active");
    });
  }

  if (btnReportIssue) {
    btnReportIssue.addEventListener("click", () => {
      openExternalUrl("https://github.com/Altairu/Altair_module_system_control/issues/new");
    });
  }

  if (btnHelpInfo && helpAboutModal) {
    btnHelpInfo.addEventListener("click", () => helpAboutModal.classList.add("active"));
  }
  if (btnCloseHelpModal && helpAboutModal) {
    btnCloseHelpModal.addEventListener("click", () => helpAboutModal.classList.remove("active"));
  }
  if (btnOkHelpModal && helpAboutModal) {
    btnOkHelpModal.addEventListener("click", () => helpAboutModal.classList.remove("active"));
  }

  // 上部メニューバー (ファイル / ヘルプ) ドロップダウン開閉とアクション
  const menuDropdowns = document.querySelectorAll(".win-menu-dropdown");
  menuDropdowns.forEach(dd => {
    const trigger = dd.querySelector(".win-menu-trigger");
    if (trigger) {
      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = dd.classList.contains("open");
        menuDropdowns.forEach(d => d.classList.remove("open"));
        if (!isOpen) dd.classList.add("open");
      });
    }
  });
  document.addEventListener("click", () => {
    menuDropdowns.forEach(d => d.classList.remove("open"));
  });

  const menuImport = document.getElementById("menu-item-import-profile");
  const menuExport = document.getElementById("menu-item-export-profile");
  const menuReload = document.getElementById("menu-item-reload");
  const menuCheckUpdate = document.getElementById("menu-item-check-update");
  const menuReportIssue = document.getElementById("menu-item-report-issue");
  const menuAbout = document.getElementById("menu-item-about");

  if (menuImport && el.fileImportProfile) {
    menuImport.addEventListener("click", () => el.fileImportProfile.click());
  }
  if (menuExport && el.btnExportProfile) {
    menuExport.addEventListener("click", () => el.btnExportProfile.click());
  }
  if (menuReload) {
    menuReload.addEventListener("click", () => window.location.reload());
  }
  if (menuCheckUpdate) {
    menuCheckUpdate.addEventListener("click", () => checkAppUpdate(true));
  }
  if (menuReportIssue) {
    menuReportIssue.addEventListener("click", () => {
      openExternalUrl("https://github.com/Altairu/Altair_module_system_control/issues/new");
    });
  }
  if (menuAbout && helpAboutModal) {
    menuAbout.addEventListener("click", () => helpAboutModal.classList.add("active"));
  }

  // 起動時の自動更新確認は、画面描画と初期操作を一切妨げないよう2秒後にバックグラウンドで遅延実行
  setTimeout(() => {
    checkAppUpdate(false);
  }, 2000);

  // 全画面表示の切り替え
  const btnFullscreen = document.getElementById("btn-fullscreen-toggle");
  if (btnFullscreen) {
    btnFullscreen.addEventListener("click", () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(err => {
          console.error(`全画面表示への切り替えに失敗しました: ${err.message}`);
        });
        btnFullscreen.innerHTML = '<i class="fa-solid fa-compress"></i> 画面縮小';
      } else {
        document.exitFullscreen();
        btnFullscreen.innerHTML = '<i class="fa-solid fa-expand"></i> 全画面表示';
      }
    });
  }

  // ==========================================================================
  // --- 14. Blockly ビジュアルマクロ統合 ＆ Pythonコードリアルタイム生成 ---
  // ==========================================================================

  // 登録済みモジュールの一覧を動的に取得するドロップダウン生成ヘルパー
  const getModuleOptionsDropdown = function (type) {
    return function () {
      if (!state.config || !state.config.modules) {
        return [["未選択", "none"]];
      }
      const mods = state.config.modules.filter(m => m.type === type);
      let options = mods.map(m => [m.name, m.name]);
      if (options.length === 0) {
        options.push(["登録なし", "none"]);
      }
      return options;
    };
  };

  // Blockly カスタムブロック定義
  Blockly.Blocks['mdd_move'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD モータ制御")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME");
      this.appendValueInput("M1")
        .setCheck("Number")
        .appendField("M1");
      this.appendValueInput("M2")
        .setCheck("Number")
        .appendField("M2");
      this.appendValueInput("M3")
        .setCheck("Number")
        .appendField("M3");
      this.appendValueInput("M4")
        .setCheck("Number")
        .appendField("M4");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("MDDモータの目標値 (0=PWM / 1=速度rps / 2=角度deg) を一括指示します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_reset_encoder'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD エンコーダリセット")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("対象")
        .appendField(new Blockly.FieldDropdown([
          ["全軸", "15"], ["M1", "1"], ["M2", "2"], ["M3", "4"], ["M4", "8"]
        ]), "MASK");
      this.appendValueInput("PRESET")
        .setCheck("Number")
        .appendField("プリセット角度(deg)");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("指定チャンネルのエンコーダ角度をプリセット値にリセットします。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_reset_pid'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD PIDリセット")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("対象")
        .appendField(new Blockly.FieldDropdown([
          ["全軸", "15"], ["M1", "1"], ["M2", "2"], ["M3", "4"], ["M4", "8"]
        ]), "MASK");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("指定チャンネルのPID内部状態(積分項・前回偏差)をリセットします。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_reset_all'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD エンコーダ+PIDリセット")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("対象")
        .appendField(new Blockly.FieldDropdown([
          ["全軸", "15"], ["M1", "1"], ["M2", "2"], ["M3", "4"], ["M4", "8"]
        ]), "MASK");
      this.appendValueInput("PRESET")
        .setCheck("Number")
        .appendField("プリセット角度(deg)");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("指定チャンネルのエンコーダとPIDを同時にリセットします。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_set_mode'] = {
    init: function () {
      const modeOpts = [["PWM", "0"], ["速度(rps)", "1"], ["角度(deg)", "2"]];
      this.appendDummyInput()
        .appendField("MDD 制御モード変更")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("M1").appendField(new Blockly.FieldDropdown(modeOpts), "MODE1")
        .appendField("M2").appendField(new Blockly.FieldDropdown(modeOpts), "MODE2")
        .appendField("M3").appendField(new Blockly.FieldDropdown(modeOpts), "MODE3")
        .appendField("M4").appendField(new Blockly.FieldDropdown(modeOpts), "MODE4");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("運転中にMDDの制御モード(0=PWM, 1=速度, 2=角度)を変更します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_set_pid'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD PID変更")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("CH")
        .appendField(new Blockly.FieldDropdown([
          ["M1", "1"], ["M2", "2"], ["M3", "3"], ["M4", "4"]
        ]), "CH")
        .appendField("方向")
        .appendField(new Blockly.FieldDropdown([["+", "1"], ["-", "-1"]]), "DIR")
        .appendField("最大PWM")
        .appendField(new Blockly.FieldNumber(99, 0, 99, 1), "MAX_PWM");
      this.appendValueInput("KP").setCheck("Number").appendField("P");
      this.appendValueInput("KI").setCheck("Number").appendField("I");
      this.appendValueInput("KD").setCheck("Number").appendField("D");
      this.setInputsInline(true);
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(230);
      this.setTooltip("運転中にMDDのPIDゲイン・出力方向・最大PWMを変更します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['servo_move'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("Servo 角度制御")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('servo')), "NAME");
      this.appendValueInput("S1")
        .setCheck("Number")
        .appendField("S1 (0-180°)");
      this.appendValueInput("S2")
        .setCheck("Number")
        .appendField("S2 (0-180°)");
      this.appendValueInput("S3")
        .setCheck("Number")
        .appendField("S3 (0-180°)");
      this.appendValueInput("S4")
        .setCheck("Number")
        .appendField("S4 (0-180°)");
      this.appendValueInput("S5")
        .setCheck("Number")
        .appendField("S5 (0-180°)");
      this.appendValueInput("S6")
        .setCheck("Number")
        .appendField("S6 (0-180°)");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(60);
      this.setTooltip("サーボの目標角度を6ch一括指示します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['valve_control'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("Solenoid 電磁弁制御")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('solenoid')), "NAME")
        .appendField("Ch")
        .appendField(new Blockly.FieldNumber(1, 1, 12, 1), "CHANNEL")
        .appendField("状態")
        .appendField(new Blockly.FieldDropdown([["ON", "True"], ["OFF", "False"]]), "STATE");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(0);
      this.setTooltip("特定の電磁弁をON/OFF制御します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_sw_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD SW:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("の リミットSW")
        .appendField(new Blockly.FieldDropdown([["SW1", "0"], ["SW2", "1"], ["SW3", "2"], ["SW4", "3"]]), "SW_IDX")
        .appendField("状態 (ON/OFF)");
      this.setOutput(true, "Boolean");
      this.setColour(80);
      this.setTooltip("対象MDDのリミットスイッチ状態(True=ON / 押されている, False=OFF)を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_enc_deg_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD エンコーダー:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("の モータ")
        .appendField(new Blockly.FieldDropdown([["M1", "0"], ["M2", "1"], ["M3", "2"], ["M4", "3"]]), "MOTOR_IDX")
        .appendField("の現在角度 (度)");
      this.setOutput(true, "Number");
      this.setColour(80);
      this.setTooltip("対象MDDのモータの現在角度(度)を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['mdd_enc_rps_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD エンコーダー:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField("の モータ")
        .appendField(new Blockly.FieldDropdown([["M1", "0"], ["M2", "1"], ["M3", "2"], ["M4", "3"]]), "MOTOR_IDX")
        .appendField("の現在速度 (rps)");
      this.setOutput(true, "Number");
      this.setColour(80);
      this.setTooltip("対象MDDのモータの現在回転速度(rps)を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robomas_move'] = {
    init: function () {
      this.appendValueInput("TARGET")
        .setCheck("Number")
        .appendField("RoboMaster:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robomas')), "NAME")
        .appendField("モード")
        .appendField(new Blockly.FieldDropdown([
          ["設定値に従う", "default"],
          ["電流出力 (cmd)", "current"],
          ["電圧出力 (cmd)", "voltage"],
          ["速度PID (rpm)", "speed_pid"],
          ["位置PID (deg)", "position_pid"]
        ]), "MODE")
        .appendField("目標値");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(160);
      this.setTooltip("RoboMasterモーターに目標値(電流/電圧/速度rpm/位置deg)を送信します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robomas_reset_zero'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("RoboMaster:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robomas')), "NAME")
        .appendField("の角度原点を0°にリセット");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(160);
      this.setTooltip("RoboMasterモーターの累積角度を0°にリセットします。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robomas_feedback_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("RoboMaster:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robomas')), "NAME")
        .appendField("の")
        .appendField(new Blockly.FieldDropdown([
          ["累積角度 (deg)", "angle_deg"],
          ["回転速度 (rpm)", "speed_rpm"],
          ["トルク電流 (A)", "current_a"],
          ["温度 (℃)", "temperature"]
        ]), "FIELD");
      this.setOutput(true, "Number");
      this.setColour(160);
      this.setTooltip("RoboMasterモーターのフィードバック値を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robostride_move'] = {
    init: function () {
      this.appendValueInput("TARGET")
        .setCheck("Number")
        .appendField("RobStride:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robostride')), "NAME")
        .appendField("モード")
        .appendField(new Blockly.FieldDropdown([
          ["設定値に従う", "default"],
          ["速度制御 (rpm)", "speed"],
          ["位置制御 CSP (deg)", "position"],
          ["電流制御 (A)", "current"],
          ["MIT制御 (deg)", "mit"]
        ]), "MODE")
        .appendField("目標値");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(180);
      this.setTooltip("RobStrideモーターに目標値(速度rpm/位置deg/電流A/MIT)を送信します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robostride_reset_zero'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("RobStride:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robostride')), "NAME")
        .appendField("の現在位置を0°(ゼロ点)に設定");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(180);
      this.setTooltip("RobStrideモーターの現在位置をゼロ点に設定します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robostride_feedback_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("RobStride:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('robostride')), "NAME")
        .appendField("の")
        .appendField(new Blockly.FieldDropdown([
          ["角度 (deg)", "position_deg"],
          ["速度 (rad/s)", "velocity_rad_s"],
          ["トルク (Nm)", "torque_nm"],
          ["温度 (℃)", "temperature"]
        ]), "FIELD");
      this.setOutput(true, "Number");
      this.setColour(180);
      this.setTooltip("RobStrideモーターのフィードバック値を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['vesc_move'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("VESC:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('vesc')), "NAME")
        .appendField("を")
        .appendField(new Blockly.FieldDropdown([
          ["Duty (-0.95〜0.95)", "duty"],
          ["電流 (A)", "current"],
          ["VESC RPM (出力軸rpm)", "rpm"],
          ["速度PID (出力軸rpm)", "speed_pid"],
          ["位置PID (出力軸deg)", "position_pid"],
          ["ブレーキ電流 (A)", "brake"]
        ]), "MODE");
      this.appendValueInput("TARGET")
        .setCheck("Number")
        .appendField("目標値");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(200);
      this.setTooltip("VESCモーターに目標値(Duty/電流/RPM/速度PID/位置PID/ブレーキ)を送信します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['vesc_reset_zero'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("VESC:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('vesc')), "NAME")
        .appendField("の現在角度を 0° にリセット");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(200);
      this.setTooltip("VESCモーターの累積角度を0°にリセットします。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['vesc_feedback_val'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("VESC:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('vesc')), "NAME")
        .appendField("の")
        .appendField(new Blockly.FieldDropdown([
          ["出力軸角度 (deg)", "angle_deg"],
          ["出力軸速度 (rpm)", "output_rpm"],
          ["モーター速度 (rpm)", "motor_rpm"],
          ["電流 (A)", "current_a"],
          ["Duty (%)", "duty_percent"],
          ["FET温度 (℃)", "temp_fet"],
          ["モーター温度 (℃)", "temp_motor"],
          ["電源電圧 (V)", "vin"]
        ]), "FIELD");
      this.setOutput(true, "Number");
      this.setColour(200);
      this.setTooltip("VESCモーターのフィードバック値を取得します。");
      this.setHelpUrl("");
    }
  };

  const CAN_DTYPE_DROPDOWN = [
    ["uint8 (符号なし1B)", "uint8"],
    ["int8 (符号あり1B)", "int8"],
    ["uint16 LE (符号なし2B)", "uint16_le"],
    ["int16 LE (符号あり2B)", "int16_le"],
    ["uint16 BE (BigEndian)", "uint16_be"],
    ["int16 BE (BigEndian)", "int16_be"],
    ["uint32 LE (符号なし4B)", "uint32_le"],
    ["int32 LE (符号あり4B)", "int32_le"],
    ["uint32 BE (BigEndian)", "uint32_be"],
    ["int32 BE (BigEndian)", "int32_be"],
    ["float32 LE (単精度浮動小数)", "float32_le"],
    ["float32 BE (BigEndian)", "float32_be"],
  ];

  const CAN_BYTE_OFFSET_DROPDOWN = [
    ["byte[0]", "0"], ["byte[1]", "1"], ["byte[2]", "2"], ["byte[3]", "3"],
    ["byte[4]", "4"], ["byte[5]", "5"], ["byte[6]", "6"], ["byte[7]", "7"],
  ];

  const CAN_BIT_INDEX_DROPDOWN = [
    ["bit[0]", "0"], ["bit[1]", "1"], ["bit[2]", "2"], ["bit[3]", "3"],
    ["bit[4]", "4"], ["bit[5]", "5"], ["bit[6]", "6"], ["bit[7]", "7"],
  ];

  const CAN_CHANNEL_DROPDOWN = [
    ["全体設定", "default"],
    ["CAN1", "can1"],
    ["CAN2", "can2"],
    ["両方", "both"],
  ];

  Blockly.Blocks['can_read_value'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("CAN受信 ID")
        .appendField(new Blockly.FieldTextInput("0x410"), "CAN_ID")
        .appendField("の")
        .appendField(new Blockly.FieldDropdown(CAN_BYTE_OFFSET_DROPDOWN), "OFFSET")
        .appendField("から")
        .appendField(new Blockly.FieldDropdown(CAN_DTYPE_DROPDOWN), "DTYPE")
        .appendField("× 倍率")
        .appendField(new Blockly.FieldNumber(1, -100000, 100000, 0.01), "SCALE");
      this.setOutput(true, "Number");
      this.setColour(195);
      this.setTooltip("指定した CAN ID の受信フレームから指定バイト位置の数値を取り出します (未受信時は 0.0)。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['can_read_bit'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("CAN受信 ID")
        .appendField(new Blockly.FieldTextInput("0x410"), "CAN_ID")
        .appendField("の")
        .appendField(new Blockly.FieldDropdown(CAN_BYTE_OFFSET_DROPDOWN), "OFFSET")
        .appendField(new Blockly.FieldDropdown(CAN_BIT_INDEX_DROPDOWN), "BIT")
        .appendField("が ON (1)");
      this.setOutput(true, "Boolean");
      this.setColour(195);
      this.setTooltip("指定した CAN ID の受信フレームから特定ビットの状態 (True/False) を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['can_send_bytes'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("CAN送信 ID")
        .appendField(new Blockly.FieldTextInput("0x400"), "CAN_ID")
        .appendField("ch")
        .appendField(new Blockly.FieldDropdown(CAN_CHANNEL_DROPDOWN), "CHANNEL")
        .appendField("DLC")
        .appendField(new Blockly.FieldDropdown([
          ["1B", "1"], ["2B", "2"], ["3B", "3"], ["4B", "4"],
          ["5B", "5"], ["6B", "6"], ["7B", "7"], ["8B", "8"]
        ]), "DLC");
      this.getField("DLC").setValue("8");
      for (let i = 0; i < 8; i++) {
        this.appendValueInput(`B${i}`)
          .setCheck("Number")
          .setAlign(Blockly.ALIGN_RIGHT)
          .appendField(`B${i}`);
      }
      this.setInputsInline(true);
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(195);
      this.setTooltip("指定した CAN ID へ B0〜B7 のバイト列 (0〜255) を送信します。(Ethernet-CAN 接続時はハードウェア仕様により8バイト固定・不足分0埋めで送信されます)");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['can_send_value'] = {
    init: function () {
      this.appendValueInput("VAL")
        .setCheck("Number")
        .appendField("CAN数値送信 ID")
        .appendField(new Blockly.FieldTextInput("0x400"), "CAN_ID")
        .appendField("ch")
        .appendField(new Blockly.FieldDropdown(CAN_CHANNEL_DROPDOWN), "CHANNEL")
        .appendField(new Blockly.FieldDropdown(CAN_BYTE_OFFSET_DROPDOWN), "OFFSET")
        .appendField(new Blockly.FieldDropdown(CAN_DTYPE_DROPDOWN), "DTYPE")
        .appendField("値");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(195);
      this.setTooltip("数値を指定のデータ型に変換して CAN ID の指定バイト位置へ詰めて送信します (8バイトフレーム)。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['event_macro'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("🏁 マクロ実行時 (エントリポイント)");
      this.appendStatementInput("DO")
        .setCheck(null);
      this.setColour('#f59e0b');
      this.setTooltip("「マクロを実行」ボタンを押した時に、この中に接続されたブロックが上から順に実行されます。");
    }
  };

  Blockly.Blocks['delay_wait'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("遅延ウェイト")
        .appendField(new Blockly.FieldNumber(500, 0, 60000, 10), "MS")
        .appendField("ミリ秒 (ms)");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(120);
      this.setTooltip("指定されたミリ秒数処理を一時停止します。1000ミリ秒＝1秒です。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['print_log'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ログ出力");
      this.appendValueInput("TEXT")
        .setCheck(null);
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(180);
      this.setTooltip("ROS2ログ出力画面に変数の値や文字列を出力します。");
      this.setHelpUrl("");
    }
  };

  const gamepadButtonOptions = () => [
    ["Button A / ×", "0"],
    ["Button B / ○", "1"],
    ["Button X / □", "2"],
    ["Button Y / △", "3"],
    ["L1", "4"],
    ["R1", "5"],
    ["L2 (デジタル)", "6"],
    ["R2 (デジタル)", "7"],
    ["Share / Select", "8"],
    ["Options / Start", "9"],
    ["L-Stick クリック", "10"],
    ["R-Stick クリック", "11"],
    ["D-Pad Up", "12"],
    ["D-Pad Down", "13"],
    ["D-Pad Left", "14"],
    ["D-Pad Right", "15"]
  ];

  // コントローラー用カスタムブロック
  Blockly.Blocks['gamepad_button'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("コントローラー ボタン")
        .appendField(new Blockly.FieldDropdown(gamepadButtonOptions), "BUTTON");
      this.setOutput(true, "Boolean");
      this.setColour(290);
      this.setTooltip("ゲームコントローラーの特定のボタンが押されているか(True/False)を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['gamepad_button_pressed'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("コントローラー ボタン押下時")
        .appendField(new Blockly.FieldDropdown(gamepadButtonOptions), "BUTTON");
      this.setOutput(true, "Boolean");
      this.setColour(290);
      this.setTooltip("ボタンが離された状態から押された瞬間だけTrueになります。各ブロックが独立して押下を検出します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['gamepad_axis'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("コントローラー ")
        .appendField(new Blockly.FieldDropdown([
          ["L-Stick 左右 (X)", "0"],
          ["L-Stick 上下 (Y)", "1"],
          ["R-Stick 左右 (X)", "2"],
          ["R-Stick 上下 (Y)", "3"]
        ]), "AXIS")
        .appendField("傾き");
      this.setOutput(true, "Number");
      this.setColour(290);
      this.setTooltip("ゲームコントローラーの指定されたスティックの傾き値(-1.0〜1.0)を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['gamepad_axis_scaled'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("コントローラー ")
        .appendField(new Blockly.FieldDropdown([
          ["L-Stick 左右 (X)", "0"],
          ["L-Stick 上下 (Y)", "1"],
          ["R-Stick 左右 (X)", "2"],
          ["R-Stick 上下 (Y)", "3"]
        ]), "AXIS")
        .appendField("の傾き × 係数")
        .appendField(new Blockly.FieldNumber(1000, -10000, 10000, 1), "SCALE");
      this.setOutput(true, "Number");
      this.setColour(290);
      this.setTooltip("コントローラーの指定されたスティックの傾き値(-1.0〜1.0)に指定した係数を掛けた値を取得します。");
      this.setHelpUrl("");
    }
  };

  Blockly.Blocks['robot_kinematics'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("🤖 ロボット運動学制御")
        .appendField(new Blockly.FieldDropdown([
          ["3輪オムニ", "3_OMNI"],
          ["4輪オムニ", "4_OMNI"],
          ["4輪メカナム", "4_MECANUM"],
          ["差動2輪", "2_DIFF"]
        ]), "TYPE");
      this.appendDummyInput()
        .appendField("モータドライバ:")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "MDD")
        .appendField("  旋回直径:")
        .appendField(new Blockly.FieldNumber(300, 10, 2000, 1), "L")
        .appendField("mm");
      this.appendDummyInput()
        .appendField("モータ割当: LF/左前/左輪:")
        .appendField(new Blockly.FieldDropdown([["M1", "m1"], ["M2", "m2"], ["M3", "m3"], ["M4", "m4"], ["なし", "none"]]), "M_LF")
        .appendField(" 反転:")
        .appendField(new Blockly.FieldCheckbox("FALSE"), "INV_LF");
      this.appendDummyInput()
        .appendField("            RF/右前/右輪:")
        .appendField(new Blockly.FieldDropdown([["M1", "m1"], ["M2", "m2"], ["M3", "m3"], ["M4", "m4"], ["なし", "none"]]), "M_RF")
        .appendField(" 反転:")
        .appendField(new Blockly.FieldCheckbox("FALSE"), "INV_RF");
      this.appendDummyInput()
        .appendField("            LR/左後/左輪:")
        .appendField(new Blockly.FieldDropdown([["M1", "m1"], ["M2", "m2"], ["M3", "m3"], ["M4", "m4"], ["なし", "none"]]), "M_LR")
        .appendField(" 反転:")
        .appendField(new Blockly.FieldCheckbox("FALSE"), "INV_LR");
      this.appendDummyInput()
        .appendField("            RR/右後/右輪:")
        .appendField(new Blockly.FieldDropdown([["M1", "m1"], ["M2", "m2"], ["M3", "m3"], ["M4", "m4"], ["なし", "none"]]), "M_RR")
        .appendField(" 反転:")
        .appendField(new Blockly.FieldCheckbox("FALSE"), "INV_RR");
      this.appendDummyInput()
        .appendField("台形制御モード:")
        .appendField(new Blockly.FieldDropdown([
          ["無効 (即時追従)", "NONE"],
          ["加減速両方", "BOTH"],
          ["加速のみ (減速は即時)", "ACCEL_ONLY"],
          ["減速のみ (加速は即時)", "DECEL_ONLY"]
        ]), "RAMP_MODE");
      this.appendDummyInput()
        .appendField("  加速傾き (加速度): 並進:")
        .appendField(new Blockly.FieldNumber(2000, 10, 100000, 100), "ACCEL_TRANS")
        .appendField("mm/s²  旋回:")
        .appendField(new Blockly.FieldNumber(5.0, 0.1, 100.0, 0.5), "ACCEL_ROT")
        .appendField("rad/s²");
      this.appendDummyInput()
        .appendField("  減速傾き (減速度): 並進:")
        .appendField(new Blockly.FieldNumber(2000, 10, 100000, 100), "DECEL_TRANS")
        .appendField("mm/s²  旋回:")
        .appendField(new Blockly.FieldNumber(5.0, 0.1, 100.0, 0.5), "DECEL_ROT")
        .appendField("rad/s²");
      this.appendValueInput("VX")
        .setCheck("Number")
        .appendField("入力 Vx (左右速度 mm/s)");
      this.appendValueInput("VY")
        .setCheck("Number")
        .appendField("入力 Vy (前後速度 mm/s)");
      this.appendValueInput("OMEGA")
        .setCheck("Number")
        .appendField("入力 ω (旋回角速度 rad/s)");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(260);
      this.setTooltip("Vx, Vy, ω から足回りの逆運動学を計算し、指定したMDDモータの目標値へ指示します。台形制御モードを有効にすることで、加減速時の滑らかな速度変化（スルーレート制限・台形の傾き）を設定できます。各タイヤ直径はパラメータ設定の値が自動使用されます。");
      this.setHelpUrl("");
    }
  };

  // Blockly.Python ジェネレーターの定義と互換性ポリフィル
  let pyGen = null;
  if (typeof python !== 'undefined' && python.pythonGenerator) {
    pyGen = python.pythonGenerator;
    // 古いコードへの互換マッピングを安全に行う
    if (typeof Blockly !== 'undefined') {
      Blockly.Python = pyGen;
    }
  } else if (typeof Blockly !== 'undefined' && Blockly.Python) {
    pyGen = Blockly.Python;
  }
  if (pyGen) {
    pyGen.INDENT = "    "; // Pythonの標準インデント幅を4スペースに統一
  }
  if (typeof Blockly !== 'undefined' && Blockly.Python) {
    Blockly.Python.INDENT = "    ";
  }

  // ジェネレーター登録ヘルパー（最新・旧バージョン両対応）
  const registerGenerator = function (blockName, generatorFunc) {
    if (typeof python !== 'undefined' && python.pythonGenerator) {
      if (python.pythonGenerator.forBlock) {
        python.pythonGenerator.forBlock[blockName] = generatorFunc;
      }
      python.pythonGenerator[blockName] = generatorFunc;
    }
    if (typeof Blockly !== 'undefined' && Blockly.Python) {
      if (Blockly.Python.forBlock) {
        Blockly.Python.forBlock[blockName] = generatorFunc;
      }
      Blockly.Python[blockName] = generatorFunc;
    }
    if (pyGen) {
      if (pyGen.forBlock) {
        pyGen.forBlock[blockName] = generatorFunc;
      }
      pyGen[blockName] = generatorFunc;
    }
  };

  // アトミックオーダー取得ヘルパー
  const getAtomicOrder = function () {
    if (pyGen && pyGen.Order) return pyGen.Order.ATOMIC;
    if (Blockly.Python && typeof Blockly.Python.ORDER_ATOMIC !== 'undefined') return Blockly.Python.ORDER_ATOMIC;
    return 99; // fallback
  };

  registerGenerator('event_macro', function (block, generator) {
    const gen = generator || pyGen;
    const branch = gen.statementToCode(block, 'DO');
    // statementToCode が自動付与する先頭のインデントを1レベル分削除する
    const indent = gen.INDENT || '    ';
    const cleanedBranch = branch.split('\n').map(line => {
      if (line.startsWith(indent)) {
        return line.substring(indent.length);
      }
      return line;
    }).join('\n');
    return cleanedBranch;
  });

  registerGenerator('mdd_move', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const gen = generator || pyGen;
    const order = getAtomicOrder();
    const m1 = gen.valueToCode(block, 'M1', order) || '0.0';
    const m2 = gen.valueToCode(block, 'M2', order) || '0.0';
    const m3 = gen.valueToCode(block, 'M3', order) || '0.0';
    const m4 = gen.valueToCode(block, 'M4', order) || '0.0';
    return `self.get_module("${name}").set_targets([${m1}, ${m2}, ${m3}, ${m4}])\n`;
  });

  registerGenerator('mdd_reset_encoder', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mask = block.getFieldValue('MASK');
    const gen = generator || pyGen;
    const preset = gen.valueToCode(block, 'PRESET', getAtomicOrder()) || '0.0';
    return `self.get_module("${name}").reset_encoder(${mask}, ${preset})\n`;
  });

  registerGenerator('mdd_reset_pid', function (block) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mask = block.getFieldValue('MASK');
    return `self.get_module("${name}").reset_pid(${mask})\n`;
  });

  registerGenerator('mdd_reset_all', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mask = block.getFieldValue('MASK');
    const gen = generator || pyGen;
    const preset = gen.valueToCode(block, 'PRESET', getAtomicOrder()) || '0.0';
    return `self.get_module("${name}").reset_all(${mask}, ${preset})\n`;
  });

  registerGenerator('mdd_set_mode', function (block) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const m1 = block.getFieldValue('MODE1');
    const m2 = block.getFieldValue('MODE2');
    const m3 = block.getFieldValue('MODE3');
    const m4 = block.getFieldValue('MODE4');
    return `self.get_module("${name}").set_modes([${m1}, ${m2}, ${m3}, ${m4}])\n`;
  });

  registerGenerator('mdd_set_pid', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const ch = block.getFieldValue('CH');
    const dir = block.getFieldValue('DIR');
    const maxPwm = block.getFieldValue('MAX_PWM');
    const gen = generator || pyGen;
    const order = getAtomicOrder();
    const kp = gen.valueToCode(block, 'KP', order) || '10.0';
    const ki = gen.valueToCode(block, 'KI', order) || '0.0';
    const kd = gen.valueToCode(block, 'KD', order) || '0.0';
    return `self.get_module("${name}").set_pid(${ch}, ${kp}, ${ki}, ${kd}, ${dir}, ${maxPwm})\n`;
  });

  registerGenerator('servo_move', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const gen = generator || pyGen;
    const order = getAtomicOrder();
    const s1 = gen.valueToCode(block, 'S1', order) || '90';
    const s2 = gen.valueToCode(block, 'S2', order) || '90';
    const s3 = gen.valueToCode(block, 'S3', order) || '90';
    const s4 = gen.valueToCode(block, 'S4', order) || '90';
    const s5 = gen.valueToCode(block, 'S5', order) || '90';
    const s6 = gen.valueToCode(block, 'S6', order) || '90';
    return `self.get_module("${name}").set_angles([${s1}, ${s2}, ${s3}, ${s4}, ${s5}, ${s6}])\n`;
  });

  registerGenerator('valve_control', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const channel = block.getFieldValue('CHANNEL');
    const state = block.getFieldValue('STATE');
    return `self.get_module("${name}").set_valve(${channel}, ${state})\n`;
  });

  registerGenerator('delay_wait', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const ms = block.getFieldValue('MS');
    return `time.sleep(${ms} / 1000.0)\n`;
  });

  registerGenerator('print_log', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const gen = generator || pyGen;
    const val = gen.valueToCode(block, 'TEXT', getAtomicOrder()) || '"マクロを実行中..."';
    return `self.get_logger().info(f"[BLOCKLY] {${val}}")\n`;
  });

  registerGenerator('gamepad_button', function (block, generator) {
    const buttonIdx = block.getFieldValue('BUTTON');
    const code = `self.gamepad.get_button(${buttonIdx})`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('gamepad_button_pressed', function (block, generator) {
    const buttonIdx = block.getFieldValue('BUTTON');
    const readerId = JSON.stringify(block.id);
    const code = `self.gamepad.was_pressed(${buttonIdx}, ${readerId})`;
    return [code, getAtomicOrder()];
  });

  // --- 追加: コントローラー拡張・MDD補助・クランプ・シーケンス/タイマー ---
  const _extBtnOpts = [
    ["× / A (0)", "0"], ["◯ / B (1)", "1"], ["□ / X (2)", "2"], ["△ / Y (3)", "3"],
    ["L1 (4)", "4"], ["R1 (5)", "5"], ["L2 (6)", "6"], ["R2 (7)", "7"],
    ["Share (8)", "8"], ["Options (9)", "9"], ["L3 (10)", "10"], ["R3 (11)", "11"],
    ["↑ (12)", "12"], ["↓ (13)", "13"], ["← (14)", "14"], ["→ (15)", "15"]
  ];
  const _extAxisOpts = [["左X (0)", "0"], ["左Y (1)", "1"], ["右X (2)", "2"], ["右Y (3)", "3"]];

  Blockly.Blocks['gamepad_button_count'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ボタン押下回数")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BUTTON")
        .appendField("循環上限(0=無制限)")
        .appendField(new Blockly.FieldNumber(0, 0, 100, 1), "MOD");
      this.setOutput(true, "Number");
      this.setColour(290);
      this.setTooltip("指定ボタンが押された回数を返します。循環上限>0で剰余(0..上限-1)を返します。");
    }
  };
  Blockly.Blocks['gamepad_button_count_reset'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ボタン押下回数リセット")
        .appendField(new Blockly.FieldDropdown([["全ボタン", "-1"], ..._extBtnOpts]), "BUTTON");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(290);
      this.setTooltip("指定ボタンまたは全ボタンの押下回数を0にリセットします。");
    }
  };
  Blockly.Blocks['gamepad_button_toggle'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ボタントグル状態(ON/OFF)")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BUTTON");
      this.setOutput(true, "Boolean");
      this.setColour(290);
      this.setTooltip("指定ボタンを押すたびにTrue/Falseが切り替わります。");
    }
  };
  Blockly.Blocks['gamepad_button_released'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ボタンを離した瞬間")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BUTTON");
      this.setOutput(true, "Boolean");
      this.setColour(290);
    }
  };
  Blockly.Blocks['gamepad_button_held'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("ボタン長押し")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BUTTON")
        .appendField(new Blockly.FieldNumber(1.0, 0.1, 60.0, 0.1), "SEC")
        .appendField("秒以上");
      this.setOutput(true, "Boolean");
      this.setColour(290);
    }
  };
  Blockly.Blocks['gamepad_button_combo'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("同時押し")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BTN_A")
        .appendField("+")
        .appendField(new Blockly.FieldDropdown(_extBtnOpts), "BTN_B");
      this.setOutput(true, "Boolean");
      this.setColour(290);
    }
  };
  Blockly.Blocks['gamepad_axis_curved'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("スティック補正")
        .appendField(new Blockly.FieldDropdown(_extAxisOpts), "AXIS")
        .appendField("不感帯")
        .appendField(new Blockly.FieldNumber(0.1, 0.0, 0.9, 0.05), "DEADBAND")
        .appendField("指数")
        .appendField(new Blockly.FieldNumber(2.0, 0.5, 4.0, 0.1), "EXP")
        .appendField("倍率")
        .appendField(new Blockly.FieldNumber(1.0, -10000, 10000, 0.1), "SCALE");
      this.setOutput(true, "Number");
      this.setColour(290);
    }
  };
  Blockly.Blocks['mdd_sw_pressed'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD SW押された瞬間")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField(new Blockly.FieldDropdown([["SW1", "0"], ["SW2", "1"], ["SW3", "2"], ["SW4", "3"]]), "SW");
      this.setOutput(true, "Boolean");
      this.setColour(80);
    }
  };
  Blockly.Blocks['mdd_angle_reached'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("MDD 角度到達")
        .appendField(new Blockly.FieldDropdown(getModuleOptionsDropdown('mdd')), "NAME")
        .appendField(new Blockly.FieldDropdown([["M1", "0"], ["M2", "1"], ["M3", "2"], ["M4", "3"]]), "CH")
        .appendField("許容誤差±")
        .appendField(new Blockly.FieldNumber(5.0, 0.1, 360.0, 0.5), "TOL")
        .appendField("deg");
      this.appendValueInput("TARGET").setCheck("Number").appendField("目標角");
      this.setInputsInline(true);
      this.setOutput(true, "Boolean");
      this.setColour(80);
    }
  };
  Blockly.Blocks['math_clamp'] = {
    init: function () {
      this.appendValueInput("VAL").setCheck("Number").appendField("範囲制限 値");
      this.appendValueInput("MIN").setCheck("Number").appendField("最小");
      this.appendValueInput("MAX").setCheck("Number").appendField("最大");
      this.setInputsInline(true);
      this.setOutput(true, "Number");
      this.setColour(230);
    }
  };
  Blockly.Blocks['state_get'] = {
    init: function () {
      this.appendDummyInput().appendField("現在の状態 (state)");
      this.setOutput(true, "String");
      this.setColour(260);
    }
  };
  Blockly.Blocks['state_set'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("状態を変更 ->")
        .appendField(new Blockly.FieldTextInput("RUN"), "STATE");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(260);
    }
  };
  Blockly.Blocks['state_elapsed'] = {
    init: function () {
      this.appendDummyInput().appendField("今の状態での経過秒数");
      this.setOutput(true, "Number");
      this.setColour(260);
    }
  };
  Blockly.Blocks['timer_start'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("タイマー開始/リセット")
        .appendField(new Blockly.FieldTextInput("t1"), "NAME");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
      this.setColour(260);
    }
  };
  Blockly.Blocks['timer_elapsed'] = {
    init: function () {
      this.appendDummyInput()
        .appendField("タイマー")
        .appendField(new Blockly.FieldTextInput("t1"), "NAME")
        .appendField("が")
        .appendField(new Blockly.FieldNumber(1.0, 0.0, 3600.0, 0.1), "SEC")
        .appendField("秒以上経過");
      this.setOutput(true, "Boolean");
      this.setColour(260);
    }
  };

  registerGenerator('gamepad_button_count', (b) => [`self.gamepad.get_press_count(${b.getFieldValue('BUTTON')}, ${b.getFieldValue('MOD')})`, getAtomicOrder()]);
  registerGenerator('gamepad_button_count_reset', (b) => `self.gamepad.reset_press_count(${b.getFieldValue('BUTTON')})\n`);
  registerGenerator('gamepad_button_toggle', (b) => [`self.gamepad.get_toggle(${b.getFieldValue('BUTTON')})`, getAtomicOrder()]);
  registerGenerator('gamepad_button_released', (b) => [`self.gamepad.was_released(${b.getFieldValue('BUTTON')}, ${JSON.stringify(b.id)})`, getAtomicOrder()]);
  registerGenerator('gamepad_button_held', (b) => [`self.gamepad.is_held(${b.getFieldValue('BUTTON')}, ${b.getFieldValue('SEC')})`, getAtomicOrder()]);
  registerGenerator('gamepad_button_combo', (b) => [`self.gamepad.is_combo(${b.getFieldValue('BTN_A')}, ${b.getFieldValue('BTN_B')})`, getAtomicOrder()]);
  registerGenerator('gamepad_axis_curved', (b) => [`self.gamepad.get_axis_curved(${b.getFieldValue('AXIS')}, ${b.getFieldValue('DEADBAND')}, ${b.getFieldValue('EXP')}, ${b.getFieldValue('SCALE')})`, getAtomicOrder()]);
  registerGenerator('mdd_sw_pressed', (b) => [`self.mdd_sw_was_pressed("${b.getFieldValue('NAME')}", ${b.getFieldValue('SW')}, ${JSON.stringify(b.id)})`, getAtomicOrder()]);
  registerGenerator('mdd_angle_reached', (b, g) => {
    const gen = g || pyGen;
    const t = gen.valueToCode(b, 'TARGET', getAtomicOrder()) || '0.0';
    return [`self.mdd_angle_reached("${b.getFieldValue('NAME')}", ${b.getFieldValue('CH')}, ${t}, ${b.getFieldValue('TOL')})`, getAtomicOrder()];
  });
  registerGenerator('math_clamp', (b, g) => {
    const gen = g || pyGen;
    const ord = getAtomicOrder();
    const v = gen.valueToCode(b, 'VAL', ord) || '0';
    const mn = gen.valueToCode(b, 'MIN', ord) || '-99';
    const mx = gen.valueToCode(b, 'MAX', ord) || '99';
    return [`max(${mn}, min(${mx}, ${v}))`, ord];
  });
  registerGenerator('state_get', () => ['self.state', getAtomicOrder()]);
  registerGenerator('state_set', (b) => `self.set_state(${JSON.stringify(b.getFieldValue('STATE'))})\n`);
  registerGenerator('state_elapsed', () => ['self.elapsed_in_state()', getAtomicOrder()]);
  registerGenerator('timer_start', (b) => `self.start_timer(${JSON.stringify(b.getFieldValue('NAME'))})\n`);
  registerGenerator('timer_elapsed', (b) => [`self.timer_elapsed(${JSON.stringify(b.getFieldValue('NAME'))}, ${b.getFieldValue('SEC')})`, getAtomicOrder()]);

  registerGenerator('gamepad_axis', function (block, generator) {
    const axisIdx = block.getFieldValue('AXIS');
    const code = `self.gamepad.get_axis(${axisIdx})`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('mdd_sw_val', function (block, generator) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['False', getAtomicOrder()];
    const swIdx = block.getFieldValue('SW_IDX');
    const code = `self.get_module("${name}").get_feedback().limit_switches[${swIdx}]`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('mdd_enc_deg_val', function (block, generator) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['0.0', getAtomicOrder()];
    const motorIdx = block.getFieldValue('MOTOR_IDX');
    const code = `self.get_module("${name}").get_feedback().angles[${motorIdx}]`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('mdd_enc_rps_val', function (block, generator) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['0.0', getAtomicOrder()];
    const motorIdx = block.getFieldValue('MOTOR_IDX');
    const code = `self.get_module("${name}").get_feedback().speeds[${motorIdx}]`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('robomas_move', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mode = block.getFieldValue('MODE');
    const gen = generator || pyGen;
    const target = gen.valueToCode(block, 'TARGET', getAtomicOrder()) || '0.0';
    if (mode && mode !== 'default') {
      return `self.get_module("${name}").set_target(${target}, mode="${mode}")\n`;
    }
    return `self.get_module("${name}").set_target(${target})\n`;
  });

  registerGenerator('robomas_reset_zero', function (block) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    return `self.get_module("${name}").reset_zero()\n`;
  });

  registerGenerator('robomas_feedback_val', function (block) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['0.0', getAtomicOrder()];
    const field = block.getFieldValue('FIELD') || 'angle_deg';
    return [`self.get_module("${name}").get_feedback().${field}`, getAtomicOrder()];
  });

  registerGenerator('robostride_move', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mode = block.getFieldValue('MODE');
    const gen = generator || pyGen;
    const target = gen.valueToCode(block, 'TARGET', getAtomicOrder()) || '0.0';
    if (mode && mode !== 'default') {
      return `self.get_module("${name}").set_target(${target}, mode="${mode}")\n`;
    }
    return `self.get_module("${name}").set_target(${target})\n`;
  });

  registerGenerator('robostride_reset_zero', function (block) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    return `self.get_module("${name}").reset_zero()\n`;
  });

  registerGenerator('robostride_feedback_val', function (block) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['0.0', getAtomicOrder()];
    const field = block.getFieldValue('FIELD') || 'position_deg';
    return [`self.get_module("${name}").get_feedback().${field}`, getAtomicOrder()];
  });

  registerGenerator('vesc_move', function (block, generator) {
    const gen = generator || pyGen;
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    const mode = block.getFieldValue('MODE') || 'duty';
    const target = gen.valueToCode(block, 'TARGET', getAtomicOrder()) || '0';
    return `self.get_module("${name}").set_target(${target}, mode="${mode}")\n`;
  });

  registerGenerator('vesc_reset_zero', function (block) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return '';
    return `self.get_module("${name}").reset_zero()\n`;
  });

  registerGenerator('vesc_feedback_val', function (block) {
    const name = block.getFieldValue('NAME');
    if (name === 'none') return ['0.0', getAtomicOrder()];
    const field = block.getFieldValue('FIELD') || 'angle_deg';
    return [`self.get_module("${name}").get_feedback().${field}`, getAtomicOrder()];
  });

  function sanitizeCanIdLiteral(raw) {
    const cleaned = String(raw || "0x400").trim().replace(/[^0-9a-fA-FxX]/g, "");
    return JSON.stringify(cleaned || "0x400");
  }

  registerGenerator('can_read_value', function (block) {
    const idLit = sanitizeCanIdLiteral(block.getFieldValue('CAN_ID'));
    const offset = parseInt(block.getFieldValue('OFFSET') || '0', 10) || 0;
    const dtype = JSON.stringify(block.getFieldValue('DTYPE') || 'uint8');
    const scaleRaw = Number(block.getFieldValue('SCALE'));
    const scale = Number.isFinite(scaleRaw) ? scaleRaw : 1.0;
    return [`self.can.read_value(${idLit}, offset=${offset}, dtype=${dtype}, scale=${scale})`, getAtomicOrder()];
  });

  registerGenerator('can_read_bit', function (block) {
    const idLit = sanitizeCanIdLiteral(block.getFieldValue('CAN_ID'));
    const offset = parseInt(block.getFieldValue('OFFSET') || '0', 10) || 0;
    const bitIdx = parseInt(block.getFieldValue('BIT') || '0', 10) || 0;
    return [`self.can.read_bit(${idLit}, offset=${offset}, bit_idx=${bitIdx})`, getAtomicOrder()];
  });

  registerGenerator('can_send_bytes', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const gen = generator || pyGen;
    const order = getAtomicOrder();
    const idLit = sanitizeCanIdLiteral(block.getFieldValue('CAN_ID'));
    const channel = JSON.stringify(block.getFieldValue('CHANNEL') || 'default');
    const dlc = Math.max(1, Math.min(8, parseInt(block.getFieldValue('DLC') || '8', 10) || 8));
    const vals = [];
    for (let i = 0; i < dlc; i++) {
      vals.push(gen.valueToCode(block, `B${i}`, order) || '0');
    }
    return `self.can.send_bytes(${idLit}, [${vals.join(', ')}], channel=${channel})\n`;
  });

  registerGenerator('can_send_value', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const gen = generator || pyGen;
    const order = getAtomicOrder();
    const idLit = sanitizeCanIdLiteral(block.getFieldValue('CAN_ID'));
    const channel = JSON.stringify(block.getFieldValue('CHANNEL') || 'default');
    const offset = parseInt(block.getFieldValue('OFFSET') || '0', 10) || 0;
    const dtype = JSON.stringify(block.getFieldValue('DTYPE') || 'int16_le');
    const val = gen.valueToCode(block, 'VAL', order) || '0';
    return `self.can.send_value(${idLit}, ${val}, offset=${offset}, dtype=${dtype}, dlc=8, channel=${channel})\n`;
  });

  registerGenerator('gamepad_axis_scaled', function (block, generator) {
    const axisIdx = block.getFieldValue('AXIS');
    const scale = block.getFieldValue('SCALE') || '1.0';
    const code = `(self.gamepad.get_axis(${axisIdx}) * ${scale})`;
    return [code, getAtomicOrder()];
  });

  registerGenerator('controls_whileUntil', function (block, generator) {
    const gen = generator || pyGen || (typeof Blockly !== 'undefined' ? Blockly.Python : null);
    const until = block.getFieldValue('MODE') === 'UNTIL';
    let argument0 = (gen && gen.valueToCode) ? gen.valueToCode(block, 'BOOL', getAtomicOrder()) : '';
    if (!argument0) argument0 = 'False';
    let branch = (gen && gen.statementToCode) ? gen.statementToCode(block, 'DO') : '';
    if (until) {
      argument0 = 'not ' + argument0;
    }
    const indent = (gen && gen.INDENT) ? gen.INDENT : '    ';
    let body = branch;
    if (!body || body.trim() === '') {
      body = `${indent}pass\n`;
    }
    // 200Hz (5ms) 周期でゲームパッド入力とモータ出力を追従させ、GILロックを防ぐスリープ
    return `while ${argument0}:\n${body}${indent}time.sleep(0.005)\n`;
  });

  registerGenerator('controls_repeat_ext', function (block, generator) {
    const gen = generator || pyGen || (typeof Blockly !== 'undefined' ? Blockly.Python : null);
    const repeats = (gen && gen.valueToCode) ? gen.valueToCode(block, 'TIMES', getAtomicOrder()) : '0';
    let branch = (gen && gen.statementToCode) ? gen.statementToCode(block, 'DO') : '';
    const indent = (gen && gen.INDENT) ? gen.INDENT : '    ';
    let body = branch;
    if (!body || body.trim() === '') {
      body = `${indent}pass\n`;
    }
    return `for _count in range(int(${repeats || '0'})):\n${body}${indent}time.sleep(0.005)\n`;
  });

  registerGenerator('robot_kinematics', function (block, generator) {
    const root = block.getRootBlock();
    if (!root || root.type !== 'event_macro') return '';
    const gen = generator || pyGen;
    const order = getAtomicOrder();

    const type = block.getFieldValue('TYPE');
    const mddName = block.getFieldValue('MDD');
    const tread = block.getFieldValue('L') || '300.0';

    const mLf = block.getFieldValue('M_LF');
    const mRf = block.getFieldValue('M_RF');
    const mLr = block.getFieldValue('M_LR');
    const mRr = block.getFieldValue('M_RR');

    const invLf = block.getFieldValue('INV_LF') === 'TRUE' ? '-1.0' : '1.0';
    const invRf = block.getFieldValue('INV_RF') === 'TRUE' ? '-1.0' : '1.0';
    const invLr = block.getFieldValue('INV_LR') === 'TRUE' ? '-1.0' : '1.0';
    const invRr = block.getFieldValue('INV_RR') === 'TRUE' ? '-1.0' : '1.0';

    const vx = gen.valueToCode(block, 'VX', order) || '0.0';
    const vy = gen.valueToCode(block, 'VY', order) || '0.0';
    const omega = gen.valueToCode(block, 'OMEGA', order) || '0.0';

    const rampMode = block.getFieldValue('RAMP_MODE') || 'NONE';
    const accelTrans = block.getFieldValue('ACCEL_TRANS') || '2000';
    const accelRot = block.getFieldValue('ACCEL_ROT') || '5.0';
    const decelTrans = block.getFieldValue('DECEL_TRANS') || '2000';
    const decelRot = block.getFieldValue('DECEL_ROT') || '5.0';

    let rampCode = '';
    if (rampMode === 'NONE') {
      rampCode = `_vx_val = float(${vx}) / 1000.0
_vy_val = float(${vy}) / 1000.0
_omega_val = float(${omega})
_r_t = ${tread} / 2000.0`;
    } else {
      rampCode = `_raw_vx = float(${vx}) / 1000.0
_raw_vy = float(${vy}) / 1000.0
_raw_omega = float(${omega})
_r_t = ${tread} / 2000.0

_now_t = time.monotonic()
if not hasattr(self, '_kinematics_ramp_${mddName}'):
    self._kinematics_ramp_${mddName} = {
        'vx': 0.0,
        'vy': 0.0,
        'omega': 0.0,
        't': _now_t
    }
_ramp_state = self._kinematics_ramp_${mddName}
_dt = _now_t - _ramp_state['t']
_ramp_state['t'] = _now_t
if _dt <= 0.0:
    _dt = 0.005
elif _dt > 0.2:
    _dt = 0.05

_c_vx, _c_vy = _ramp_state['vx'], _ramp_state['vy']
_c_omega = _ramp_state['omega']

# 並進の台形加減速計算 (m/s)
_a_tr = ${accelTrans} / 1000.0
_d_tr = ${decelTrans} / 1000.0
_c_speed = math.hypot(_c_vx, _c_vy)
_t_speed = math.hypot(_raw_vx, _raw_vy)
_dot = _c_vx * _raw_vx + _c_vy * _raw_vy

if _c_speed > 1e-4 and _dot < 0:
    _step = _d_tr * _dt if "${rampMode}" in ("BOTH", "DECEL_ONLY") else float('inf')
    if _c_speed <= _step:
        _c_vx, _c_vy = 0.0, 0.0
        _c_speed = 0.0
    else:
        _ratio = (_c_speed - _step) / _c_speed
        _c_vx *= _ratio
        _c_vy *= _ratio
        _c_speed -= _step

if _c_speed > 1e-4 and _dot < 0:
    _vx_val, _vy_val = _c_vx, _c_vy
else:
    _d_vx = _raw_vx - _c_vx
    _d_vy = _raw_vy - _c_vy
    _d_dist = math.hypot(_d_vx, _d_vy)
    if _d_dist < 1e-6:
        _vx_val, _vy_val = _raw_vx, _raw_vy
    else:
        _is_accel = (_t_speed >= _c_speed)
        if _is_accel:
            _max_s = _a_tr * _dt if "${rampMode}" in ("BOTH", "ACCEL_ONLY") else float('inf')
        else:
            _max_s = _d_tr * _dt if "${rampMode}" in ("BOTH", "DECEL_ONLY") else float('inf')
        if _d_dist <= _max_s:
            _vx_val, _vy_val = _raw_vx, _raw_vy
        else:
            _vx_val = _c_vx + _d_vx * (_max_s / _d_dist)
            _vy_val = _c_vy + _d_vy * (_max_s / _d_dist)

# 旋回の台形加減速計算 (rad/s)
_a_rt = ${accelRot}
_d_rt = ${decelRot}
_rot_rev = False
if _c_omega != 0.0 and (_c_omega * _raw_omega < 0):
    _step_w = _d_rt * _dt if "${rampMode}" in ("BOTH", "DECEL_ONLY") else float('inf')
    if abs(_c_omega) <= _step_w:
        _c_omega = 0.0
    else:
        _c_omega -= math.copysign(_step_w, _c_omega)
        _rot_rev = True

if _rot_rev:
    _omega_val = _c_omega
else:
    _d_w = _raw_omega - _c_omega
    if abs(_d_w) < 1e-6:
        _omega_val = _raw_omega
    else:
        _is_accel_w = (abs(_raw_omega) >= abs(_c_omega))
        if _is_accel_w:
            _max_sw = _a_rt * _dt if "${rampMode}" in ("BOTH", "ACCEL_ONLY") else float('inf')
        else:
            _max_sw = _d_rt * _dt if "${rampMode}" in ("BOTH", "DECEL_ONLY") else float('inf')
        if abs(_d_w) <= _max_sw:
            _omega_val = _raw_omega
        else:
            _omega_val = _c_omega + math.copysign(_max_sw, _d_w)

_ramp_state['vx'] = _vx_val
_ramp_state['vy'] = _vy_val
_ramp_state['omega'] = _omega_val`;
    }

    return `
# ロボット運動学計算と目標速度送信 (キャッシュにより超低遅延で実行)
if not hasattr(self, '_kinematics_cache_${mddName}'):
    def _calc_k(slot):
        if slot == 'none': return 1000.0 / (3.141592653589793 * 100.0)
        dia = 100.0
        for _m in self.config.get('modules', []):
            if _m.get('name') == "${mddName}":
                dia = _m.get('parameters', {}).get(slot, {}).get('diameter', 100.0)
                break
        return 1000.0 / (3.141592653589793 * dia)
    self._kinematics_cache_${mddName} = (
        _calc_k("${mLf}"),
        _calc_k("${mRf}"),
        _calc_k("${mLr}"),
        _calc_k("${mRr}"),
        self.get_module("${mddName}")
    )
_k_lf, _k_rf, _k_lr, _k_rr, _mdd_mod = self._kinematics_cache_${mddName}

${rampCode}

_target_speeds = [0.0, 0.0, 0.0, 0.0]
if "${type}" == "3_OMNI":
    _v1 = (_vy_val + _r_t * _omega_val) * ${invLf}
    _v2 = (-0.866025 * _vx_val - 0.5 * _vy_val + _r_t * _omega_val) * ${invRf}
    _v3 = (0.866025 * _vx_val - 0.5 * _vy_val + _r_t * _omega_val) * ${invLr}
    for _slot, _val in [("${mLf}", _v1 * _k_lf), ("${mRf}", _v2 * _k_rf), ("${mLr}", _v3 * _k_lr)]:
        if _slot != 'none':
            _target_speeds[int(_slot[1]) - 1] = _val
elif "${type}" == "4_OMNI":
    _v_lf = (-0.707107 * _vx_val + 0.707107 * _vy_val - _r_t * _omega_val) * ${invLf}
    _v_rf = (0.707107 * _vx_val + 0.707107 * _vy_val + _r_t * _omega_val) * ${invRf}
    _v_lr = (-0.707107 * _vx_val - 0.707107 * _vy_val + _r_t * _omega_val) * ${invLr}
    _v_rr = (0.707107 * _vx_val - 0.707107 * _vy_val - _r_t * _omega_val) * ${invRr}
    for _slot, _val in [("${mLf}", _v_lf * _k_lf), ("${mRf}", _v_rf * _k_rf), ("${mLr}", _v_lr * _k_lr), ("${mRr}", _v_rr * _k_rr)]:
        if _slot != 'none':
            _target_speeds[int(_slot[1]) - 1] = _val
elif "${type}" == "4_MECANUM":
    _v_lf = (_vy_val - _vx_val - _r_t * _omega_val) * ${invLf}
    _v_rf = (_vy_val + _vx_val + _r_t * _omega_val) * ${invRf}
    _v_lr = (_vy_val + _vx_val - _r_t * _omega_val) * ${invLr}
    _v_rr = (_vy_val - _vx_val + _r_t * _omega_val) * ${invRr}
    for _slot, _val in [("${mLf}", _v_lf * _k_lf), ("${mRf}", _v_rf * _k_rf), ("${mLr}", _v_lr * _k_lr), ("${mRr}", _v_rr * _k_rr)]:
        if _slot != 'none':
            _target_speeds[int(_slot[1]) - 1] = _val
elif "${type}" == "2_DIFF":
    _v_l = _vy_val - _r_t * _omega_val
    _v_r = _vy_val + _r_t * _omega_val
    for _slot, _val in [("${mLf}", _v_l * _k_lf * ${invLf}), ("${mLr}", _v_l * _k_lr * ${invLr})]:
        if _slot != 'none':
            _target_speeds[int(_slot[1]) - 1] = _val
    for _slot, _val in [("${mRf}", _v_r * _k_rf * ${invRf}), ("${mRr}", _v_r * _k_rr * ${invRr})]:
        if _slot != 'none':
            _target_speeds[int(_slot[1]) - 1] = _val

_mdd_mod.set_targets(_target_speeds)
`;
  });

  // Blockly生成コードの制御周期 (Hz) を取得するヘルパー
  function getBlocklyRateHz() {
    const sel = document.getElementById("sel-blockly-rate");
    const raw = sel ? sel.value : localStorage.getItem("altair_blockly_rate_hz");
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return 200;
  }

  // フルPythonコードに組み立てるヘルパー
  function generatePythonCode(blocklyCode) {
    // すべての行に対して一律で 12スペース（tryブロックのインデント）を動的に付与する
    const indentedCode = blocklyCode
      .split('\n')
      .map(line => {
        if (line.trim() === '') return '';
        return '            ' + line;
      })
      .join('\n');

    return `#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
Altair Module System - Blockly 自動生成プログラム
"""

import sys
import rclpy
import os
import time
import math

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from altair_core.base_behavior import AltairBehavior

class BlocklyBehavior(AltairBehavior):
    def on_init(self):
        self.get_logger().info("BlocklyマクロBehaviorが初期化されました。")
        self.executed = False

    def loop(self):
        if self.executed:
            return
        self.executed = True
        
        try:
            print("--- Blocklyマクロの実行を開始します ---")
${indentedCode}
            print("--- Blocklyマクロの実行が完了しました ---")
        except Exception as e:
            self.get_logger().error(f"マクロ実行中にエラーが発生しました: {str(e)}")
        finally:
            sys.exit(0)

def main(args=None):
    rclpy.init(args=args)
    behavior = BlocklyBehavior("blockly_behavior_node")
    behavior.run(rate_hz=${getBlocklyRateHz().toFixed(1)})

if __name__ == '__main__':
    main()
`;
  }

  // ツールボックスの定義 XML (Logic, Math, Loops, Gamepad, 変数, テキスト, アクチュエータ, センサーの統合)
  const toolboxXml = `
    <xml id="toolbox" style="display: none">
      <category name="イベント" colour="#f59e0b">
        <block type="event_macro"></block>
      </category>
      <category name="基本動作" colour="120">
        <block type="delay_wait">
          <value name="MS"><block type="math_number"><field name="NUM">500</field></block></value>
        </block>
        <block type="print_log">
          <value name="TEXT"><block type="text"><field name="TEXT">マクロを実行中...</field></block></value>
        </block>
      </category>
      <category name="条件分岐 (Logic)" colour="210">
        <block type="controls_if"></block>
        <block type="logic_compare"></block>
        <block type="logic_operation"></block>
        <block type="logic_negate"></block>
        <block type="logic_boolean"></block>
      </category>
      <category name="繰り返し (Loops)" colour="120">
        <block type="controls_repeat_ext">
          <value name="TIMES">
            <shadow type="math_number">
              <field name="NUM">10</field>
            </shadow>
          </value>
        </block>
        <block type="controls_whileUntil"></block>
      </category>
      <category name="計算・数値 (Math)" colour="230">
        <block type="math_number"></block>
        <block type="math_arithmetic"></block>
        <block type="math_clamp">
          <value name="MIN"><block type="math_number"><field name="NUM">-99</field></block></value>
          <value name="MAX"><block type="math_number"><field name="NUM">99</field></block></value>
        </block>
      </category>
      <category name="テキスト" colour="160">
        <block type="text"></block>
      </category>
      <category name="変数" custom="VARIABLE" colour="330"></category>
      <category name="シーケンス / タイマー" colour="260">
        <block type="state_get"></block>
        <block type="state_set"></block>
        <block type="state_elapsed"></block>
        <block type="timer_start"></block>
        <block type="timer_elapsed"></block>
      </category>
      <category name="コントローラー" colour="290">
        <block type="gamepad_button"></block>
        <block type="gamepad_button_pressed"></block>
        <block type="gamepad_button_released"></block>
        <block type="gamepad_button_held"></block>
        <block type="gamepad_button_combo"></block>
        <block type="gamepad_button_count"></block>
        <block type="gamepad_button_count_reset"></block>
        <block type="gamepad_button_toggle"></block>
        <block type="gamepad_axis"></block>
        <block type="gamepad_axis_scaled">
          <field name="SCALE">1000</field>
        </block>
        <block type="gamepad_axis_curved"></block>
      </category>
      <category name="MDDモータ" colour="230">
        <block type="mdd_move">
          <value name="M1"><block type="math_number"><field name="NUM">0</field></block></value>
          <value name="M2"><block type="math_number"><field name="NUM">0</field></block></value>
          <value name="M3"><block type="math_number"><field name="NUM">0</field></block></value>
          <value name="M4"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="mdd_set_mode"></block>
        <block type="mdd_set_pid">
          <value name="KP"><block type="math_number"><field name="NUM">10</field></block></value>
          <value name="KI"><block type="math_number"><field name="NUM">0</field></block></value>
          <value name="KD"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="mdd_reset_encoder">
          <value name="PRESET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="mdd_reset_pid"></block>
        <block type="mdd_reset_all">
          <value name="PRESET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="robot_kinematics">
          <field name="TYPE">4_MECANUM</field>
          <field name="L">300</field>
          <field name="M_LF">m1</field>
          <field name="M_RF">m2</field>
          <field name="M_LR">m3</field>
          <field name="M_RR">m4</field>
          <field name="RAMP_MODE">NONE</field>
          <field name="ACCEL_TRANS">2000</field>
          <field name="ACCEL_ROT">5.0</field>
          <field name="DECEL_TRANS">2000</field>
          <field name="DECEL_ROT">5.0</field>
          <value name="VX">
            <block type="gamepad_axis_scaled">
              <field name="AXIS">0</field>
              <field name="SCALE">1000</field>
            </block>
          </value>
          <value name="VY">
            <block type="gamepad_axis_scaled">
              <field name="AXIS">1</field>
              <field name="SCALE">1000</field>
            </block>
          </value>
          <value name="OMEGA">
            <block type="gamepad_axis_scaled">
              <field name="AXIS">2</field>
              <field name="SCALE">2.0</field>
            </block>
          </value>
        </block>
      </category>
      <category name="MDDセンサー値" colour="80">
        <block type="mdd_sw_val"></block>
        <block type="mdd_sw_pressed"></block>
        <block type="mdd_enc_deg_val"></block>
        <block type="mdd_enc_rps_val"></block>
        <block type="mdd_angle_reached">
          <value name="TARGET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
      </category>
      <category name="サーボ" colour="60">
        <block type="servo_move">
          <value name="S1"><block type="math_number"><field name="NUM">90</field></block></value>
          <value name="S2"><block type="math_number"><field name="NUM">90</field></block></value>
          <value name="S3"><block type="math_number"><field name="NUM">90</field></block></value>
          <value name="S4"><block type="math_number"><field name="NUM">90</field></block></value>
          <value name="S5"><block type="math_number"><field name="NUM">90</field></block></value>
          <value name="S6"><block type="math_number"><field name="NUM">90</field></block></value>
        </block>
      </category>
      <category name="電磁弁" colour="0">
        <block type="valve_control"></block>
      </category>
      <category name="RoboMaster" colour="160">
        <block type="robomas_move">
          <value name="TARGET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="robomas_reset_zero"></block>
        <block type="robomas_feedback_val"></block>
      </category>
      <category name="RobStride" colour="180">
        <block type="robostride_move">
          <value name="TARGET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="robostride_reset_zero"></block>
        <block type="robostride_feedback_val"></block>
      </category>
      <category name="VESC" colour="200">
        <block type="vesc_move">
          <value name="TARGET"><block type="math_number"><field name="NUM">0</field></block></value>
        </block>
        <block type="vesc_reset_zero"></block>
        <block type="vesc_feedback_val"></block>
      </category>
      <category name="汎用 CAN" colour="195">
        <block type="can_read_value"></block>
        <block type="can_read_bit"></block>
        <block type="can_send_bytes">
          <value name="B0"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B1"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B2"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B3"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B4"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B5"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B6"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
          <value name="B7"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
        </block>
        <block type="can_send_value">
          <value name="VAL"><shadow type="math_number"><field name="NUM">0</field></shadow></value>
        </block>
      </category>
    </xml>
  `;

  let blocklyInitialized = false;

  function renderBlocklyCodePreview(code) {
    const codeTerminal = document.getElementById("blockly-code-terminal");
    const codeArea = document.getElementById("blockly-code-area");
    if (!codeArea) return;

    codeArea.textContent = code;
    if (codeTerminal) {
      requestAnimationFrame(() => {
        codeTerminal.scrollTop = codeTerminal.scrollHeight;
      });
    }
  }

  function loadDefaultEntryBlock(ws) {
    try {
      ws.clear();
      const defaultXml = '<xml xmlns="https://developers.google.com/blockly/xml"><block type="event_macro" id="initial_entry" x="30" y="30"></block></xml>';
      const dom = Blockly.utils.xml.textToDom(defaultXml);
      Blockly.Xml.domToWorkspace(dom, ws);
    } catch (e) {
      console.error("Defaultブロック配置失敗:", e);
    }
  }

  // Automationタブが選択された時に初めてBlocklyを初期化する (起動速度を最大化)
  function initBlocklyIfNeeded() {
    if (blocklyInitialized) return blocklyWorkspace;
    const blocklyDiv = document.getElementById('blocklyDiv');
    if (!blocklyDiv || typeof Blockly === 'undefined') return null;

    blocklyInitialized = true;
    try {
      const toolboxDom = Blockly.utils.xml.textToDom(toolboxXml);
      blocklyWorkspace = Blockly.inject('blocklyDiv', {
        toolbox: toolboxDom,
        media: '/js/vendor/media/',
        sounds: false,
        scrollbars: true,
        trashcan: true,
        grid: { spacing: 20, length: 3, colour: '#ccc', snap: true },
        zoom: { controls: true, wheel: true }
      });

      // サーバーから保存済みBlocklyワークスペースをロードして復元
      fetch("/api/behavior/get_blockly_workspace")
        .then(res => res.json())
        .then(data => {
          if (data.success && data.xml) {
            try {
              blocklyWorkspace.clear();
              const dom = Blockly.utils.xml.textToDom(data.xml);
              Blockly.Xml.domToWorkspace(dom, blocklyWorkspace);
              console.log("Blocklyワークスペースを正常に復元しました。");
            } catch (restoreErr) {
              console.error("Blocklyワークスペースの復元に失敗しました。デフォルトをロードします:", restoreErr);
              loadDefaultEntryBlock(blocklyWorkspace);
            }
          } else {
            loadDefaultEntryBlock(blocklyWorkspace);
          }
        })
        .catch(err => {
          console.error("Blocklyワークスペースのロードエラー:", err);
          loadDefaultEntryBlock(blocklyWorkspace);
        });

      // リアルタイムにコードを生成＆プレビュー
      blocklyWorkspace.addChangeListener(updateBlocklyCodePreview);
    } catch (e) {
      console.error("Blockly初期化失敗:", e);
    }

    return blocklyWorkspace;
  }

  // Blocklyコードプレビュー更新ヘルパー
  function updateBlocklyCodePreview() {
    if (!blocklyWorkspace) return;
    try {
      const rawCode = Blockly.Python.workspaceToCode(blocklyWorkspace);
      const fullPython = generatePythonCode(rawCode);
      renderBlocklyCodePreview(fullPython);
    } catch (err) {
      renderBlocklyCodePreview("# コード自動生成エラー: " + err.message);
    }
  }

  // Blockly制御周期セレクターの初期化と変更イベント
  const selBlocklyRate = document.getElementById("sel-blockly-rate");
  if (selBlocklyRate) {
    const savedRate = localStorage.getItem("altair_blockly_rate_hz");
    if (savedRate === "100" || savedRate === "200" || savedRate === "500" || savedRate === "1000") {
      selBlocklyRate.value = savedRate;
    } else {
      selBlocklyRate.value = "200";
    }
    selBlocklyRate.addEventListener("change", () => {
      const rate = getBlocklyRateHz();
      localStorage.setItem("altair_blockly_rate_hz", String(rate));
      updateBlocklyCodePreview();
      appendTerminalLog(el.behaviorTerminal, `[SYSTEM] Blocklyコードの制御周期を ${rate}Hz に変更しました`, "system-msg");
    });
  }

  // 単体「ブロックを保存」ボタンのイベント
  const btnSaveBlocklyXml = document.getElementById("btn-save-blockly-xml");
  if (btnSaveBlocklyXml) {
    btnSaveBlocklyXml.addEventListener("click", async () => {
      const workspace = blocklyWorkspace || initBlocklyIfNeeded();
      if (!workspace) {
        appendTerminalLog(el.behaviorTerminal, "[ERROR] Blocklyワークスペースが初期化されていません。", "error-msg");
        return;
      }

      const rawCode = Blockly.Python.workspaceToCode(workspace);
      const fullPython = generatePythonCode(rawCode);

      let xmlText = "";
      try {
        const dom = Blockly.Xml.workspaceToDom(workspace);
        xmlText = Blockly.Xml.domToText(dom);
      } catch (xmlErr) {
        console.error("XML変換エラー:", xmlErr);
        appendTerminalLog(el.behaviorTerminal, `[ERROR] ブロックXML変換に失敗しました: ${xmlErr.message}`, "error-msg");
        return;
      }

      appendTerminalLog(el.behaviorTerminal, "ブロックとコードをサーバーに保存中...");

      try {
        const saveRes = await fetch("/api/behavior/save_blockly", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: fullPython, xml: xmlText })
        });
        const saveData = await saveRes.json();

        if (saveData.success) {
          appendTerminalLog(el.behaviorTerminal, "[SUCCESS] ブロックの配置状態と自動生成コードを保存しました！", "system-msg");
          refreshBehaviors();
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] 保存失敗: ${saveData.message}`, "error-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 保存API通信エラー: ${err.message}`, "error-msg");
      }
    });
  }

  // マクロ実行ボタンのイベント
  const btnRunBlockly = document.getElementById("btn-run-blockly");
  if (btnRunBlockly) {
    btnRunBlockly.addEventListener("click", async () => {
      const workspace = blocklyWorkspace || initBlocklyIfNeeded();
      if (!workspace) {
        appendTerminalLog(el.behaviorTerminal, "[ERROR] Blocklyワークスペースの初期化に失敗しています。ページを再読み込みしてください。", "error-msg");
        return;
      }
      const rawCode = Blockly.Python.workspaceToCode(workspace);
      const fullPython = generatePythonCode(rawCode);

      let xmlText = "";
      try {
        const dom = Blockly.Xml.workspaceToDom(workspace);
        xmlText = Blockly.Xml.domToText(dom);
      } catch (xmlErr) {
        console.error("XML変換エラー:", xmlErr);
      }

      appendTerminalLog(el.behaviorTerminal, "Blocklyコードを blockly_behavior.py として保存中...");

      try {
        const saveRes = await fetch("/api/behavior/save_blockly", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: fullPython, xml: xmlText })
        });
        const saveData = await saveRes.json();

        if (!saveData.success) {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] コード保存失敗: ${saveData.message}`, "error-msg");
          return;
        }

        appendTerminalLog(el.behaviorTerminal, "Blocklyビジュアルマクロを起動中...");

        const runRes = await fetch("/api/behavior/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ behavior_name: "blockly_behavior.py" })
        });
        const runData = await runRes.json();

        if (runData.success) {
          appendTerminalLog(el.behaviorTerminal, "[SYSTEM] Blocklyマクロが正常に起動しました。", "system-msg");
          // 実行画面（Behaviorビュー）へ自動的に切り替える
          const targetItem = document.querySelector('.menu-item[data-target="view-behavior"]');
          if (targetItem) targetItem.click();
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] 起動失敗: ${runData.message}`, "error-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信エラー: ${err}`, "error-msg");
      }
    });
  }

  // マクロ停止ボタンのイベント
  const btnStopBlockly = document.getElementById("btn-stop-blockly");
  if (btnStopBlockly) {
    btnStopBlockly.addEventListener("click", async () => {
      appendTerminalLog(el.behaviorTerminal, "マクロ停止要求を送信...");
      try {
        const res = await fetch("/api/behavior/stop", { method: "POST" });
        const data = await res.json();
        if (data.success) {
          appendTerminalLog(el.behaviorTerminal, "[SYSTEM] マクロを停止しました。", "system-msg");
        } else {
          appendTerminalLog(el.behaviorTerminal, `[ERROR] 停止失敗: ${data.message}`, "error-msg");
        }
      } catch (err) {
        appendTerminalLog(el.behaviorTerminal, `[ERROR] 通信エラー: ${err}`, "error-msg");
      }
    });
  }

  // 保存ボタンのイベント
  const btnExportBlocklyCode = document.getElementById("btn-export-blockly-code");
  if (btnExportBlocklyCode) {
    btnExportBlocklyCode.addEventListener("click", () => {
      const workspace = blocklyWorkspace || initBlocklyIfNeeded();
      if (!workspace) {
        appendTerminalLog(el.behaviorTerminal, "[ERROR] Blocklyワークスペースが未初期化のため保存できません。", "error-msg");
        return;
      }
      const rawCode = Blockly.Python.workspaceToCode(workspace);
      const fullPython = generatePythonCode(rawCode);
      const blob = new Blob([fullPython], { type: "text/x-python" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "blockly_behavior.py";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
  }

  // コードプレビュードロワーの開閉制御
  const btnToggleCode = document.getElementById("btn-toggle-code");
  const btnCloseDrawer = document.getElementById("btn-close-drawer");
  const codeDrawer = document.getElementById("blockly-code-drawer");

  if (btnToggleCode && codeDrawer) {
    btnToggleCode.addEventListener("click", () => {
      codeDrawer.classList.toggle("open");
    });
  }

  if (btnCloseDrawer && codeDrawer) {
    btnCloseDrawer.addEventListener("click", () => {
      codeDrawer.classList.remove("open");
    });
  }

  // =========================================================================
  // --- 16. テレメトリ・オシロスコープ (Telemetry Scope) ---
  // =========================================================================
  const scopeState = {
    buffers: new Map(), // key: `${modName}_${motorIdx}`, value: Array of samples
    isPaused: false,
    selectedModule: "",
    selectedMotor: "0", // "0", "1", "2", "3", or "all"
    selectedMetric: "angle", // "angle" or "speed"
    chartType: "line", // "line" or "bar"
    rangeSeconds: 5,
    showTarget: true,
    showActual: true,
    showError: true,
    showSw: true,
    prevSwStates: new Map(), // key: modName, value: [false, false, false, false]
    knownModules: new Set(),
  };

  const selScopeModule = document.getElementById("scope-module-select");
  const selScopeMotor = document.getElementById("scope-motor-select");
  const selScopeChartType = document.getElementById("scope-chart-type-select");
  const selScopeMetric = document.getElementById("scope-metric-select");
  const selScopeRange = document.getElementById("scope-range-select");
  const groupScopeRange = document.getElementById("group-scope-range");
  const btnScopePause = document.getElementById("btn-scope-pause");
  const btnScopeExportCsv = document.getElementById("btn-scope-export-csv");
  const chkScopeShowTarget = document.getElementById("chk-scope-show-target");
  const chkScopeShowActual = document.getElementById("chk-scope-show-actual");
  const chkScopeShowError = document.getElementById("chk-scope-show-error");
  const chkScopeShowSw = document.getElementById("chk-scope-show-sw");
  const scopeLegendBox = document.getElementById("scope-legend-box");

  function updateScopeModuleSelect() {
    if (!selScopeModule) return;
    const currentVal = selScopeModule.value;

    // 設定ファイルに登録済みの MDD モジュールを取り込む
    if (state.config && state.config.modules) {
      state.config.modules
        .filter(m => m.type === "mdd")
        .forEach(m => scopeState.knownModules.add(m.name));
    }

    const mods = Array.from(scopeState.knownModules);
    if (mods.length === 0) {
      selScopeModule.innerHTML = '<option value="">MDD未設定</option>';
      return;
    }

    selScopeModule.innerHTML = "";
    mods.forEach(name => {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      if (name === scopeState.selectedModule || (!scopeState.selectedModule && name === currentVal)) {
        opt.selected = true;
      }
      selScopeModule.appendChild(opt);
    });

    if (!scopeState.selectedModule && mods.length > 0) {
      scopeState.selectedModule = currentVal && mods.includes(currentVal) ? currentVal : mods[0];
      selScopeModule.value = scopeState.selectedModule;
    }
  }

  function updateScopeData(name, data) {
    if (!name || !data) return;

    if (!scopeState.knownModules.has(name)) {
      scopeState.knownModules.add(name);
      updateScopeModuleSelect();
    }
    if (!scopeState.selectedModule) {
      scopeState.selectedModule = name;
      updateScopeModuleSelect();
    }

    const now = performance.now() / 1000.0;
    const angles = data.angles || [0, 0, 0, 0];
    const speeds = data.speeds || [0, 0, 0, 0];
    const targets = data.targets || [0, 0, 0, 0];
    const limitSw = data.limit_switches || [false, false, false, false];

    // エッジ検出（OFF ➔ ON への立ち上がり変化）
    const prevSw = scopeState.prevSwStates.get(name) || [false, false, false, false];
    const swTriggers = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      if (limitSw[i] && !prevSw[i]) {
        swTriggers[i] = true;
      }
    }
    scopeState.prevSwStates.set(name, [...limitSw]);

    for (let m = 0; m < 4; m++) {
      const key = `${name}_${m}`;
      let buf = scopeState.buffers.get(key);
      if (!buf) {
        buf = [];
        scopeState.buffers.set(key, buf);
      }

      const targetVal = targets[m] || 0.0;
      const angleVal = angles[m] || 0.0;
      const speedVal = speeds[m] || 0.0;

      if (!scopeState.isPaused) {
        buf.push({
          time: now,
          targetAngle: targetVal,
          targetSpeed: targetVal,
          angle: angleVal,
          speed: speedVal,
          errorAngle: targetVal - angleVal,
          errorSpeed: targetVal - speedVal,
          limitSw: [...limitSw],
          swTriggers: [...swTriggers],
        });

        // 100Hz で保持する最大サンプル数
        const limitCount = Math.max(150, scopeState.rangeSeconds * 120);
        while (buf.length > limitCount) {
          buf.shift();
        }
      }
    }

    if (name === scopeState.selectedModule) {
      updateScopeIndicators(data);
    }
  }

  function updateScopeStatCardsVisibility() {
    const cardTarget = document.querySelector(".scope-stat-card.stat-target");
    const cardActual = document.querySelector(".scope-stat-card.stat-actual");
    const cardError = document.querySelector(".scope-stat-card.stat-error");
    const cardSw = document.querySelector(".scope-stat-card.stat-sw");
    if (cardTarget) cardTarget.style.display = scopeState.showTarget ? "flex" : "none";
    if (cardActual) cardActual.style.display = scopeState.showActual ? "flex" : "none";
    if (cardError) cardError.style.display = scopeState.showError ? "flex" : "none";
    if (cardSw) cardSw.style.display = scopeState.showSw ? "flex" : "none";
  }

  function updateScopeLegend() {
    if (!scopeLegendBox) return;
    const isAll = scopeState.selectedMotor === "all";
    const isLine = scopeState.chartType === "line";

    if (isAll && isLine) {
      scopeLegendBox.innerHTML = `
        <span style="color: #4dc9f6; display: flex; align-items: center; gap: 4px;">
          <span style="display: inline-block; width: 14px; height: 3px; background: #4dc9f6;"></span> M1 (実線:実測 / 点線:目標)
        </span>
        <span style="color: #fdd663; display: flex; align-items: center; gap: 4px;">
          <span style="display: inline-block; width: 14px; height: 3px; background: #fdd663;"></span> M2
        </span>
        <span style="color: #81c995; display: flex; align-items: center; gap: 4px;">
          <span style="display: inline-block; width: 14px; height: 3px; background: #81c995;"></span> M3
        </span>
        <span style="color: #c58af9; display: flex; align-items: center; gap: 4px;">
          <span style="display: inline-block; width: 14px; height: 3px; background: #c58af9;"></span> M4
        </span>
      `;
    } else {
      let html = "";
      if (scopeState.showTarget) {
        html += `<span style="color: #4dc9f6; display: flex; align-items: center; gap: 4px; cursor: pointer;" id="legend-item-target">
          <span style="display: inline-block; width: 14px; height: 3px; background: #4dc9f6;"></span> 目標値 (Target)
        </span>`;
      }
      if (scopeState.showActual) {
        html += `<span style="color: #fdd663; display: flex; align-items: center; gap: 4px; cursor: pointer;" id="legend-item-actual">
          <span style="display: inline-block; width: 14px; height: 3px; background: #fdd663;"></span> 実測値 (Actual)
        </span>`;
      }
      if (scopeState.showError) {
        html += `<span style="color: #81c995; display: flex; align-items: center; gap: 4px; cursor: pointer;" id="legend-item-error">
          <span style="display: inline-block; width: 14px; height: 3px; background: #81c995;"></span> 偏差 (Error)
        </span>`;
      }
      if (scopeState.showSw && isLine) {
        html += `<span style="color: #f28b82; display: flex; align-items: center; gap: 4px; cursor: pointer;" id="legend-item-sw">
          <span style="display: inline-block; width: 12px; height: 1px; border-top: 2px dashed #f28b82;"></span> リミットSW ON
        </span>`;
      }
      scopeLegendBox.innerHTML = html;
    }
  }

  function updateScopeIndicators(data) {
    const isAngle = scopeState.selectedMetric === "angle";
    const unit = isAngle ? "°" : " rps";

    const lblTarget = document.getElementById("lbl-scope-target");
    const lblActual = document.getElementById("lbl-scope-actual");
    const lblError = document.getElementById("lbl-scope-error");

    if (scopeState.selectedMotor === "all") {
      const tArr = data.targets || [0, 0, 0, 0];
      const aArr = isAngle ? (data.angles || [0, 0, 0, 0]) : (data.speeds || [0, 0, 0, 0]);
      if (lblTarget) lblTarget.textContent = tArr.map((v, i) => `M${i + 1}:${v.toFixed(1)}`).join(" ");
      if (lblActual) lblActual.textContent = aArr.map((v, i) => `M${i + 1}:${v.toFixed(1)}`).join(" ");
      if (lblError) {
        lblError.textContent = tArr.map((v, i) => {
          const e = v - aArr[i];
          return `M${i + 1}:${e >= 0 ? "+" : ""}${e.toFixed(1)}`;
        }).join(" ");
      }
    } else {
      const m = parseInt(scopeState.selectedMotor, 10) || 0;
      const target = data.targets ? data.targets[m] : 0.0;
      const actual = isAngle ? (data.angles ? data.angles[m] : 0.0) : (data.speeds ? data.speeds[m] : 0.0);
      const err = target - actual;

      if (lblTarget) lblTarget.textContent = `${target.toFixed(1)}${unit}`;
      if (lblActual) lblActual.textContent = `${actual.toFixed(1)}${unit}`;
      if (lblError) lblError.textContent = `${(err > 0 ? "+" : "")}${err.toFixed(1)}${unit}`;
    }

    if (data.limit_switches) {
      for (let i = 0; i < 4; i++) {
        const badge = document.getElementById(`badge-scope-sw-${i}`);
        if (badge) {
          if (data.limit_switches[i]) {
            badge.className = "badge badge-danger";
            badge.style.boxShadow = "0 0 8px rgba(229, 20, 0, 0.6)";
          } else {
            badge.className = "badge badge-secondary";
            badge.style.boxShadow = "none";
          }
        }
      }
    }
  }

  // モータ別カラーパレット (全モータ表示用)
  const MOTOR_COLORS = ["#4dc9f6", "#fdd663", "#81c995", "#c58af9"];

  // --- Canvas オシロスコープ描画ループ ---
  function renderScopeCanvas() {
    const canvas = document.getElementById("scope-canvas");
    if (!canvas) {
      requestAnimationFrame(renderScopeCanvas);
      return;
    }

    const view = document.getElementById("view-telemetry");
    if (!view || !view.classList.contains("active")) {
      requestAnimationFrame(renderScopeCanvas);
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = rect.width;
    const height = rect.height;

    if (width === 0 || height === 0) {
      requestAnimationFrame(renderScopeCanvas);
      return;
    }

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);

    // 背景の塗りつぶし
    ctx.fillStyle = "#121316";
    ctx.fillRect(0, 0, width, height);

    const isAngle = scopeState.selectedMetric === "angle";

    if (scopeState.chartType === "bar") {
      drawBarChart(ctx, width, height, isAngle);
    } else {
      drawLineChart(ctx, width, height, isAngle);
    }

    ctx.restore();
    requestAnimationFrame(renderScopeCanvas);
  }

  // --- 折れ線グラフ (Line Chart) 描画 ---
  function drawLineChart(ctx, width, height, isAngle) {
    const isAll = scopeState.selectedMotor === "all";
    const hasErrorArea = scopeState.showError;
    const mainHeight = hasErrorArea ? height * 0.68 : height;
    const splitGap = 6;
    const errTop = mainHeight + splitGap;
    const errHeight = height - errTop;

    // メイン波形エリア描画
    drawMainLineArea(ctx, 0, 0, width, mainHeight, isAngle, isAll);

    // 追従偏差波形エリア描画 (追従偏差表示がONの場合のみ)
    if (hasErrorArea && errHeight > 25) {
      drawErrorLineArea(ctx, 0, errTop, width, errHeight, isAngle, isAll);
    }
  }

  function drawMainLineArea(ctx, left, top, width, height, isAngle, isAll) {
    const padLeft = 45;
    const padRight = 15;
    const padTop = 15;
    const padBottom = 20;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    if (plotW <= 0 || plotH <= 0) return;

    const motors = isAll ? [0, 1, 2, 3] : [parseInt(scopeState.selectedMotor, 10) || 0];
    const mod = scopeState.selectedModule;

    // Y軸レンジの自動算出
    let minVal = -10.0;
    let maxVal = 10.0;
    let hasData = false;

    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length > 0) {
        hasData = true;
        for (const p of buf) {
          const t = isAngle ? p.targetAngle : p.targetSpeed;
          const a = isAngle ? p.angle : p.speed;
          if (scopeState.showTarget) minVal = Math.min(minVal, t), maxVal = Math.max(maxVal, t);
          if (scopeState.showActual) minVal = Math.min(minVal, a), maxVal = Math.max(maxVal, a);
        }
      }
    });

    const margin = Math.max(5.0, (maxVal - minVal) * 0.15);
    minVal -= margin;
    maxVal += margin;
    const valRange = maxVal - minVal || 1.0;

    // 背景方眼グリッド線
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);

    const gridRows = 5;
    for (let i = 0; i <= gridRows; i++) {
      const y = padTop + (plotH / gridRows) * i;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      const val = maxVal - (valRange / gridRows) * i;
      ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
      ctx.font = "10px Consolas, monospace";
      ctx.textAlign = "right";
      ctx.fillText(val.toFixed(0), padLeft - 6, y + 3);
    }

    if (!hasData) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.3)";
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("テレメトリ待機中...", padLeft + plotW / 2, padTop + plotH / 2);
      return;
    }

    // 基準時刻の取得
    let latestTime = 0;
    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length > 0) latestTime = Math.max(latestTime, buf[buf.length - 1].time);
    });
    if (latestTime === 0) return;

    const startTime = latestTime - scopeState.rangeSeconds;
    const timeToX = (t) => padLeft + Math.max(0, Math.min(plotW, ((t - startTime) / scopeState.rangeSeconds) * plotW));
    const valToY = (v) => padTop + plotH - ((v - minVal) / valRange) * plotH;

    // 各モータの波形描画
    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length < 2) return;

      const mColor = isAll ? MOTOR_COLORS[m] : "#fdd663";
      const targetColor = isAll ? MOTOR_COLORS[m] : "#4dc9f6";

      // 1. 目標値ライン
      if (scopeState.showTarget) {
        ctx.strokeStyle = targetColor;
        ctx.lineWidth = isAll ? 1.5 : 2;
        if (isAll) {
          ctx.setLineDash([4, 4]); // 全モータ時は点線で目標値を区別
        } else {
          ctx.setLineDash([]);
        }
        ctx.beginPath();
        let started = false;
        for (const p of buf) {
          if (p.time < startTime) continue;
          const x = timeToX(p.time);
          const y = valToY(isAngle ? p.targetAngle : p.targetSpeed);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 2. 実測値ライン
      if (scopeState.showActual) {
        ctx.strokeStyle = mColor;
        ctx.lineWidth = isAll ? 2 : 2.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        let started = false;
        for (const p of buf) {
          if (p.time < startTime) continue;
          const x = timeToX(p.time);
          const y = valToY(isAngle ? p.angle : p.speed);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }

      // 3. リミットスイッチ縦線イベントマーカー
      if (scopeState.showSw) {
        for (const p of buf) {
          if (p.time < startTime) continue;
          if (p.swTriggers && p.swTriggers.some(Boolean)) {
            const x = timeToX(p.time);
            ctx.strokeStyle = "#f28b82";
            ctx.lineWidth = 1.2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(x, padTop);
            ctx.lineTo(x, padTop + plotH);
            ctx.stroke();
            ctx.setLineDash([]);

            for (let i = 0; i < 4; i++) {
              if (p.swTriggers[i]) {
                ctx.fillStyle = "#f28b82";
                ctx.font = "bold 9px Consolas, monospace";
                ctx.textAlign = "center";
                ctx.fillText(`SW${i + 1} ON`, x, padTop + 10 + i * 11);
              }
            }
          }
        }
      }
    });
  }

  function drawErrorLineArea(ctx, left, top, width, height, isAngle, isAll) {
    const padLeft = 45;
    const padRight = 15;
    const padTop = 10;
    const padBottom = 15;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    if (plotW <= 0 || plotH <= 0) return;

    const motors = isAll ? [0, 1, 2, 3] : [parseInt(scopeState.selectedMotor, 10) || 0];
    const mod = scopeState.selectedModule;

    // 偏差レンジの算出 (0を中心に上下対称)
    let maxAbsErr = 5.0;
    let hasData = false;

    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length > 0) {
        hasData = true;
        for (const p of buf) {
          const e = Math.abs(isAngle ? p.errorAngle : p.errorSpeed);
          maxAbsErr = Math.max(maxAbsErr, e);
        }
      }
    });
    maxAbsErr = Math.ceil(maxAbsErr * 1.2);

    const valToY = (err) => padTop + plotH / 2 - (err / maxAbsErr) * (plotH / 2);

    // ゼロ基準線 (中央の白い実線)
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    const zeroY = valToY(0);
    ctx.beginPath();
    ctx.moveTo(padLeft, zeroY);
    ctx.lineTo(padLeft + plotW, zeroY);
    ctx.stroke();

    // Y軸目盛りラベル
    ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
    ctx.font = "10px Consolas, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`+${maxAbsErr}`, padLeft - 6, padTop + 8);
    ctx.fillText("0", padLeft - 6, zeroY + 3);
    ctx.fillText(`-${maxAbsErr}`, padLeft - 6, padTop + plotH);

    if (!hasData) return;

    let latestTime = 0;
    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length > 0) latestTime = Math.max(latestTime, buf[buf.length - 1].time);
    });
    if (latestTime === 0) return;

    const startTime = latestTime - scopeState.rangeSeconds;
    const timeToX = (t) => padLeft + Math.max(0, Math.min(plotW, ((t - startTime) / scopeState.rangeSeconds) * plotW));

    // 各モータの偏差ライン描画
    motors.forEach(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      if (buf.length < 2) return;

      const errColor = isAll ? MOTOR_COLORS[m] : "#81c995";
      ctx.strokeStyle = errColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (const p of buf) {
        if (p.time < startTime) continue;
        const x = timeToX(p.time);
        const y = valToY(isAngle ? p.errorAngle : p.errorSpeed);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    });
  }

  // --- 棒グラフ (Bar Chart) リアルタイム描画 ---
  function drawBarChart(ctx, width, height, isAngle) {
    const padLeft = 55;
    const padRight = 25;
    const padTop = 35;
    const padBottom = 45;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    if (plotW <= 0 || plotH <= 0) return;

    const isAll = scopeState.selectedMotor === "all";
    const motors = isAll ? [0, 1, 2, 3] : [parseInt(scopeState.selectedMotor, 10) || 0];
    const mod = scopeState.selectedModule;

    // 表示する系列の判定
    const activeSeries = [];
    if (scopeState.showTarget) activeSeries.push({ key: "target", color: "#4dc9f6", label: "目標" });
    if (scopeState.showActual) activeSeries.push({ key: "actual", color: "#fdd663", label: "実測" });
    if (scopeState.showError) activeSeries.push({ key: "error", color: "#81c995", label: "偏差" });

    // 各モータの最新サンプル値を取得
    const motorData = motors.map(m => {
      const buf = scopeState.buffers.get(`${mod}_${m}`) || [];
      const last = buf.length > 0 ? buf[buf.length - 1] : null;
      const target = last ? (isAngle ? last.targetAngle : last.targetSpeed) : 0.0;
      const actual = last ? (isAngle ? last.angle : last.speed) : 0.0;
      const error = last ? (isAngle ? last.errorAngle : last.errorSpeed) : 0.0;
      const limitSw = last ? last.limitSw : [false, false, false, false];
      return { motor: m, target, actual, error, limitSw };
    });

    // 最大絶対値スケールの算出 (0を中心に上下対称)
    let maxAbsVal = 5.0;
    motorData.forEach(d => {
      if (scopeState.showTarget) maxAbsVal = Math.max(maxAbsVal, Math.abs(d.target));
      if (scopeState.showActual) maxAbsVal = Math.max(maxAbsVal, Math.abs(d.actual));
      if (scopeState.showError) maxAbsVal = Math.max(maxAbsVal, Math.abs(d.error));
    });
    maxAbsVal = Math.max(5.0, Math.ceil(maxAbsVal * 1.2));

    const zeroY = padTop + plotH / 2;
    const valToY = (v) => zeroY - (v / maxAbsVal) * (plotH / 2);

    // 水平グリッド線と目盛り数値
    const gridSteps = [-maxAbsVal, -maxAbsVal / 2, 0, maxAbsVal / 2, maxAbsVal];
    gridSteps.forEach(val => {
      const y = valToY(val);
      ctx.strokeStyle = val === 0 ? "rgba(255, 255, 255, 0.3)" : "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = val === 0 ? 1.5 : 1;
      ctx.setLineDash(val === 0 ? [] : [2, 2]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx.font = "10px Consolas, monospace";
      ctx.textAlign = "right";
      const sign = val > 0 ? "+" : "";
      ctx.fillText(`${sign}${val.toFixed(0)}`, padLeft - 8, y + 3);
    });

    if (activeSeries.length === 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("上部のチェックボックスで表示系列を選択してください", padLeft + plotW / 2, padTop + plotH / 2);
      return;
    }

    // 各モータグループのバー描画
    const groupW = plotW / motors.length;
    const seriesCount = activeSeries.length;
    const barW = Math.min(36, Math.max(12, (groupW * 0.7) / seriesCount));
    const gap = 4;
    const totalBarsW = seriesCount * barW + (seriesCount - 1) * gap;

    motorData.forEach((d, groupIdx) => {
      const groupCenterX = padLeft + groupIdx * groupW + groupW / 2;
      const startX = groupCenterX - totalBarsW / 2;

      // モータ名ラベル印字
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`M${d.motor + 1}`, groupCenterX, padTop + plotH + 20);

      // リミットスイッチ状態表示 (該当モータのスイッチがONの場合)
      if (d.limitSw && d.limitSw[d.motor]) {
        ctx.fillStyle = "#f28b82";
        ctx.font = "bold 10px Consolas, monospace";
        ctx.fillText("● SW ON", groupCenterX, padTop + plotH + 34);
      }

      // 各系列のバーを描画
      activeSeries.forEach((s, sIdx) => {
        const val = d[s.key];
        const barX = startX + sIdx * (barW + gap);
        const barY = valToY(Math.max(0, val));
        const barH = Math.max(2, Math.abs((val / maxAbsVal) * (plotH / 2)));
        const renderY = val >= 0 ? zeroY - barH : zeroY;

        ctx.fillStyle = s.color;
        ctx.fillRect(barX, renderY, barW, barH);

        // バーの輪郭線
        ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
        ctx.lineWidth = 1;
        ctx.strokeRect(barX, renderY, barW, barH);

        // バー先端の数値印字
        ctx.fillStyle = "#ffffff";
        ctx.font = "9px Consolas, monospace";
        ctx.textAlign = "center";
        const textY = val >= 0 ? renderY - 4 : renderY + barH + 11;
        const sign = val > 0 ? "+" : "";
        ctx.fillText(`${sign}${val.toFixed(1)}`, barX + barW / 2, textY);
      });
    });
  }

  // --- スコープのイベントリスナー ---
  if (selScopeModule) {
    selScopeModule.addEventListener("change", (e) => {
      scopeState.selectedModule = e.target.value;
    });
  }

  if (selScopeMotor) {
    selScopeMotor.addEventListener("change", (e) => {
      scopeState.selectedMotor = e.target.value;
      updateScopeLegend();
    });
  }

  if (selScopeChartType) {
    selScopeChartType.addEventListener("change", (e) => {
      scopeState.chartType = e.target.value;
      if (groupScopeRange) {
        groupScopeRange.style.display = scopeState.chartType === "bar" ? "none" : "flex";
      }
      updateScopeLegend();
    });
  }

  if (selScopeMetric) {
    selScopeMetric.addEventListener("change", (e) => {
      scopeState.selectedMetric = e.target.value;
    });
  }

  if (selScopeRange) {
    selScopeRange.addEventListener("change", (e) => {
      scopeState.rangeSeconds = parseInt(e.target.value, 10) || 5;
    });
  }

  if (chkScopeShowTarget) {
    chkScopeShowTarget.addEventListener("change", (e) => {
      scopeState.showTarget = e.target.checked;
      updateScopeStatCardsVisibility();
      updateScopeLegend();
    });
  }

  if (chkScopeShowActual) {
    chkScopeShowActual.addEventListener("change", (e) => {
      scopeState.showActual = e.target.checked;
      updateScopeStatCardsVisibility();
      updateScopeLegend();
    });
  }

  if (chkScopeShowError) {
    chkScopeShowError.addEventListener("change", (e) => {
      scopeState.showError = e.target.checked;
      updateScopeStatCardsVisibility();
      updateScopeLegend();
    });
  }

  if (chkScopeShowSw) {
    chkScopeShowSw.addEventListener("change", (e) => {
      scopeState.showSw = e.target.checked;
      updateScopeStatCardsVisibility();
      updateScopeLegend();
    });
  }

  if (btnScopePause) {
    btnScopePause.addEventListener("click", () => {
      scopeState.isPaused = !scopeState.isPaused;
      if (scopeState.isPaused) {
        btnScopePause.innerHTML = '<i class="fa-solid fa-play"></i> 再開';
        btnScopePause.className = "btn btn-success btn-sm";
      } else {
        btnScopePause.innerHTML = '<i class="fa-solid fa-pause"></i> 一時停止';
        btnScopePause.className = "btn btn-secondary btn-sm";
      }
    });
  }

  if (btnScopeExportCsv) {
    btnScopeExportCsv.addEventListener("click", () => {
      const isAngle = scopeState.selectedMetric === "angle";
      const isAll = scopeState.selectedMotor === "all";
      const mod = scopeState.selectedModule;

      if (isAll) {
        // 全モータまとめてCSV出力
        const b0 = scopeState.buffers.get(`${mod}_0`) || [];
        if (b0.length === 0) {
          alert("エクスポート可能な波形データがありません。");
          return;
        }
        let csv = "time,m1_target,m1_actual,m1_err,m2_target,m2_actual,m2_err,m3_target,m3_actual,m3_err,m4_target,m4_actual,m4_err\n";
        for (let i = 0; i < b0.length; i++) {
          const rowTime = b0[i].time.toFixed(4);
          const vals = [];
          for (let m = 0; m < 4; m++) {
            const b = scopeState.buffers.get(`${mod}_${m}`) || [];
            const p = b[i] || b[b.length - 1] || {};
            const t = isAngle ? (p.targetAngle || 0) : (p.targetSpeed || 0);
            const a = isAngle ? (p.angle || 0) : (p.speed || 0);
            const e = isAngle ? (p.errorAngle || 0) : (p.errorSpeed || 0);
            vals.push(`${t.toFixed(2)},${a.toFixed(2)},${e.toFixed(2)}`);
          }
          csv += `${rowTime},${vals.join(",")}\n`;
        }

        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `telemetry_${mod}_AllMotors_${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } else {
        const m = parseInt(scopeState.selectedMotor, 10) || 0;
        const key = `${mod}_${m}`;
        const buf = scopeState.buffers.get(key) || [];
        if (buf.length === 0) {
          alert("エクスポート可能な波形データがありません。");
          return;
        }

        let csv = "time,target,actual,error,sw1,sw2,sw3,sw4\n";
        for (const p of buf) {
          const t = isAngle ? p.targetAngle : p.targetSpeed;
          const a = isAngle ? p.angle : p.speed;
          const e = isAngle ? p.errorAngle : p.errorSpeed;
          const sw = p.limitSw || [false, false, false, false];
          csv += `${p.time.toFixed(4)},${t.toFixed(2)},${a.toFixed(2)},${e.toFixed(2)},${sw[0] ? 1 : 0},${sw[1] ? 1 : 0},${sw[2] ? 1 : 0},${sw[3] ? 1 : 0}\n`;
        }

        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `telemetry_${mod}_M${m + 1}_${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
    });
  }

  // 初期化
  updateScopeModuleSelect();
  updateScopeLegend();
  updateScopeStatCardsVisibility();

  // 狭幅表示用サイドバードロワー制御
  const btnMobileMenu = document.getElementById("btn-mobile-menu");
  const sidebarEl = document.querySelector(".sidebar");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");
  function closeMobileSidebar() {
    if (sidebarEl) sidebarEl.classList.remove("open");
    if (sidebarBackdrop) sidebarBackdrop.classList.remove("open");
  }
  if (btnMobileMenu && sidebarEl && sidebarBackdrop) {
    btnMobileMenu.addEventListener("click", () => {
      sidebarEl.classList.toggle("open");
      sidebarBackdrop.classList.toggle("open");
    });
    sidebarBackdrop.addEventListener("click", closeMobileSidebar);
    document.querySelectorAll(".sidebar-menu .menu-item").forEach(item => {
      item.addEventListener("click", closeMobileSidebar);
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 992) {
        closeMobileSidebar();
      }
    });
  }

  // 描画ループ起動
  requestAnimationFrame(renderScopeCanvas);
});
