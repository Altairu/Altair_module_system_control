package com.altair.modulecontrol.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.altair.modulecontrol.model.MddFeedbackState
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.RobomasFeedbackState
import com.altair.modulecontrol.model.RobomasParams
import com.altair.modulecontrol.model.RobStrideFeedbackState
import com.altair.modulecontrol.model.RobStrideParams
import kotlin.math.roundToInt

/**
 * MDD / Servo / Solenoid / RoboMaster の簡易テスト操作と状態表示を行う画面
 */
@Composable
fun ModuleTestScreen(
    modules: List<ModuleEntry>,
    mddFeedbackMap: Map<String, MddFeedbackState>,
    robomasFeedbackMap: Map<String, RobomasFeedbackState>,
    robostrideFeedbackMap: Map<String, RobStrideFeedbackState>,
    onSendMddConfig: (ModuleEntry, MddParameters) -> Unit,
    onSendMddTargets: (ModuleEntry, List<Double>) -> Unit,
    onSendServoAngles: (ModuleEntry, List<Int>) -> Unit,
    onSendSolenoidStates: (ModuleEntry, List<Boolean>) -> Unit,
    onSetRobomasTarget: (String, Double) -> Unit,
    onUpdateRobomasParams: (ModuleEntry, RobomasParams) -> Unit,
    onResetRobomasZero: (String) -> Unit,
    onSetRobostrideCommand: (ModuleEntry, Double, String?, Boolean) -> Unit,
    onUpdateRobostrideParams: (ModuleEntry, RobStrideParams) -> Unit,
    onResetRobostrideZero: (ModuleEntry) -> Unit,
    onEmergencyStop: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        // 常時表示の非常停止ボタン
        Button(
            onClick = onEmergencyStop,
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp)
        ) {
            Text("非常停止 (全 MDD 目標値 = 0)", fontWeight = FontWeight.Bold, color = Color.White)
        }

        if (modules.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text("モジュールが登録されていません。設定画面から追加してください。")
            }
            return
        }

        var selectedTab by remember(modules) { mutableIntStateOf(0) }
        val safeIdx = selectedTab.coerceIn(0, modules.lastIndex)

        ScrollableTabRow(selectedTabIndex = safeIdx, edgePadding = 12.dp) {
            modules.forEachIndexed { idx, mod ->
                Tab(
                    selected = safeIdx == idx,
                    onClick = { selectedTab = idx },
                    text = { Text("${mod.name} (${mod.type.uppercase()})") }
                )
            }
        }

        val currentModule = modules[safeIdx]
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            when (currentModule.type.lowercase()) {
                "mdd" -> MddTestPanel(
                    module = currentModule,
                    feedback = mddFeedbackMap[currentModule.name] ?: MddFeedbackState(),
                    onSendConfig = { onSendMddConfig(currentModule, it) },
                    onSendTargets = { onSendMddTargets(currentModule, it) }
                )
                "servo" -> ServoTestPanel(
                    module = currentModule,
                    onSendAngles = { onSendServoAngles(currentModule, it) }
                )
                "solenoid" -> SolenoidTestPanel(
                    module = currentModule,
                    onSendStates = { onSendSolenoidStates(currentModule, it) }
                )
                "robomas" -> RobomasTestPanel(
                    module = currentModule,
                    feedback = robomasFeedbackMap[currentModule.name] ?: RobomasFeedbackState(),
                    onSetTarget = { onSetRobomasTarget(currentModule.name, it) },
                    onUpdateParams = { onUpdateRobomasParams(currentModule, it) },
                    onResetZero = { onResetRobomasZero(currentModule.name) }
                )
                "robostride" -> RobostrideTestPanel(
                    module = currentModule,
                    feedback = robostrideFeedbackMap[currentModule.name] ?: RobStrideFeedbackState(),
                    onSendCommand = { target, mode, enable ->
                        onSetRobostrideCommand(currentModule, target, mode, enable)
                    },
                    onUpdateParams = { onUpdateRobostrideParams(currentModule, it) },
                    onResetZero = { onResetRobostrideZero(currentModule) }
                )
                else -> Text("未対応のモジュール種別: ${currentModule.type}")
            }
        }
    }
}

@Composable
private fun MddTestPanel(
    module: ModuleEntry,
    feedback: MddFeedbackState,
    onSendConfig: (MddParameters) -> Unit,
    onSendTargets: (List<Double>) -> Unit
) {
    var params by remember(module) { mutableStateOf(module.parameters ?: MddParameters()) }
    val targets = remember(module) { mutableStateListOf(0.0, 0.0, 0.0, 0.0) }

    // フィードバックカード
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("MDD フィードバック (${module.baseId})", fontWeight = FontWeight.Bold)
            Text(
                "状態: ${if (feedback.operationMode == 1) "制御実行中" else "パラメータ設定中"}  |  エラー: ${feedback.errorLabel()}",
                style = MaterialTheme.typography.bodySmall,
                color = if (feedback.errorCode == 0) Color(0xFF4ADE80) else MaterialTheme.colorScheme.error
            )
            Text(
                "Limit SW: " + feedback.limitSwitches.mapIndexed { i, on -> "SW${i + 1}:${if (on) "ON" else "OFF"}" }.joinToString(" "),
                style = MaterialTheme.typography.bodySmall
            )
        }
    }

    Button(
        onClick = { onSendConfig(params) },
        modifier = Modifier.fillMaxWidth()
    ) {
        Text("PID / 制御モード設定を送信")
    }

    for (ch in 0 until 4) {
        val m = params.getMotor(ch)
        var showPidEditor by remember(module, ch) { mutableStateOf(false) }
        var pText by remember(module, ch) { mutableStateOf(m.p.toString()) }
        var iText by remember(module, ch) { mutableStateOf(m.i.toString()) }
        var dText by remember(module, ch) { mutableStateOf(m.d.toString()) }
        var diaText by remember(module, ch) { mutableStateOf(m.diameter.toString()) }

        val modeLabel = when (m.mode) {
            1 -> "角度 (deg)"
            2 -> "位置 (mm)"
            else -> "速度 (rps)"
        }
        val range = when (m.mode) {
            1 -> -360f..360f
            2 -> -1000f..1000f
            else -> -20f..20f
        }

        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(12.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Motor ${ch + 1}", fontWeight = FontWeight.Bold)
                    Text(
                        "角度: ${"%.1f".format(feedback.anglesDeg[ch])}° / 速度: ${"%.2f".format(feedback.speedsRps[ch])} rps",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf(0 to "速度", 1 to "角度", 2 to "位置").forEach { (modeId, label) ->
                            FilterChip(
                                selected = m.mode == modeId,
                                onClick = {
                                    params = params.withMotor(ch, params.getMotor(ch).copy(mode = modeId))
                                    targets[ch] = 0.0
                                },
                                label = { Text(label) }
                            )
                        }
                    }
                    TextButton(onClick = { showPidEditor = !showPidEditor }) {
                        Text(if (showPidEditor) "PID設定 ▲" else "PID設定 ▼")
                    }
                }

                if (showPidEditor) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(vertical = 6.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                            OutlinedTextField(
                                value = pText,
                                onValueChange = { v ->
                                    pText = v
                                    v.toDoubleOrNull()?.let { params = params.withMotor(ch, params.getMotor(ch).copy(p = it)) }
                                },
                                label = { Text("P") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = iText,
                                onValueChange = { v ->
                                    iText = v
                                    v.toDoubleOrNull()?.let { params = params.withMotor(ch, params.getMotor(ch).copy(i = it)) }
                                },
                                label = { Text("I") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = dText,
                                onValueChange = { v ->
                                    dText = v
                                    v.toDoubleOrNull()?.let { params = params.withMotor(ch, params.getMotor(ch).copy(d = it)) }
                                },
                                label = { Text("D") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            OutlinedTextField(
                                value = diaText,
                                onValueChange = { v ->
                                    diaText = v
                                    v.toDoubleOrNull()?.let { params = params.withMotor(ch, params.getMotor(ch).copy(diameter = it)) }
                                },
                                label = { Text("車輪径 [mm]") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            FilterChip(
                                selected = m.direction >= 0,
                                onClick = { params = params.withMotor(ch, params.getMotor(ch).copy(direction = 1)) },
                                label = { Text("通常 (+1)") }
                            )
                            FilterChip(
                                selected = m.direction < 0,
                                onClick = { params = params.withMotor(ch, params.getMotor(ch).copy(direction = -1)) },
                                label = { Text("反転 (-1)") }
                            )
                        }
                    }
                }

                Text("目標値 [$modeLabel]: ${"%.1f".format(targets[ch])}")
                Slider(
                    value = targets[ch].toFloat().coerceIn(range.start, range.endInclusive),
                    onValueChange = {
                        targets[ch] = (it * 10f).roundToInt() / 10.0
                        onSendTargets(targets.toList())
                    },
                    valueRange = range
                )
                OutlinedButton(
                    onClick = {
                        targets[ch] = 0.0
                        onSendTargets(targets.toList())
                    },
                    modifier = Modifier.align(Alignment.End)
                ) {
                    Text("0 に戻す")
                }
            }
        }
    }
}

@Composable
private fun ServoTestPanel(
    module: ModuleEntry,
    onSendAngles: (List<Int>) -> Unit
) {
    val angles = remember(module) { mutableStateListOf(90, 90, 90, 90, 90, 90) }

    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        listOf(0, 90, 180).forEach { preset ->
            OutlinedButton(
                onClick = {
                    for (i in 0 until 6) angles[i] = preset
                    onSendAngles(angles.toList())
                },
                modifier = Modifier.weight(1f)
            ) {
                Text("全 ${preset}°")
            }
        }
    }

    for (ch in 0 until 6) {
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(12.dp)) {
                Text("Servo ${ch + 1}: ${angles[ch]}°", fontWeight = FontWeight.Bold)
                Slider(
                    value = angles[ch].toFloat(),
                    onValueChange = {
                        angles[ch] = it.roundToInt().coerceIn(0, 180)
                        onSendAngles(angles.toList())
                    },
                    valueRange = 0f..180f
                )
            }
        }
    }
}

@Composable
private fun SolenoidTestPanel(
    module: ModuleEntry,
    onSendStates: (List<Boolean>) -> Unit
) {
    val states = remember(module) { mutableStateListOf(*Array(12) { false }) }

    OutlinedButton(
        onClick = {
            for (i in 0 until 12) states[i] = false
            onSendStates(states.toList())
        },
        modifier = Modifier.fillMaxWidth()
    ) {
        Text("全 12ch OFF")
    }

    for (row in 0 until 6) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            for (col in 0 until 2) {
                val ch = row * 2 + col
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier.weight(1f)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Valve ${ch + 1}", fontWeight = FontWeight.Bold)
                        Switch(
                            checked = states[ch],
                            onCheckedChange = {
                                states[ch] = it
                                onSendStates(states.toList())
                            }
                        )
                    }
                }
            }
        }
    }
}


@Composable
private fun RobomasTestPanel(
    module: ModuleEntry,
    feedback: RobomasFeedbackState,
    onSetTarget: (Double) -> Unit,
    onUpdateParams: (RobomasParams) -> Unit,
    onResetZero: () -> Unit
) {
    var params by remember(module) { mutableStateOf(module.robomas ?: RobomasParams()) }
    var target by remember(module) { mutableStateOf(0.0) }
    var showPidEditor by remember(module) { mutableStateOf(false) }

    var velKpText by remember(module) { mutableStateOf(params.velKp.toString()) }
    var velKiText by remember(module) { mutableStateOf(params.velKi.toString()) }
    var velKdText by remember(module) { mutableStateOf(params.velKd.toString()) }
    var posKpText by remember(module) { mutableStateOf(params.posKp.toString()) }
    var posKiText by remember(module) { mutableStateOf(params.posKi.toString()) }
    var posKdText by remember(module) { mutableStateOf(params.posKd.toString()) }
    var maxOutText by remember(module) { mutableStateOf(params.maxOutput.toString()) }

    val motorId = module.parsedRobomasMotorId()

    // フィードバック表示カード
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("RoboMaster ID:$motorId (${params.motorModel.uppercase()})", fontWeight = FontWeight.Bold)
                OutlinedButton(onClick = onResetZero) {
                    Text("ゼロ点リセット")
                }
            }
            Text("多回転角度: ${"%.1f".format(feedback.angleDeg)}°  (生値: ${feedback.rawAngle})")
            Text("速度: ${feedback.speedRpm} rpm  |  電流: ${feedback.torqueCurrent}  |  温度: ${feedback.temperatureC}°C")
            Text("出力指令値: ${feedback.outputCmd}", style = MaterialTheme.typography.bodySmall)
        }
    }

    // モデル・制御モード選択
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("モーターモデル", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("m3508" to "M3508", "m2006" to "M2006", "gm6020" to "GM6020").forEach { (m, label) ->
                    FilterChip(
                        selected = params.motorModel == m,
                        onClick = {
                            params = params.copy(motorModel = m)
                            onUpdateParams(params)
                        },
                        label = { Text(label) }
                    )
                }
            }

            Text("制御モード", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "current" to "電流",
                    "voltage" to "電圧",
                    "speed_pid" to "速度PID",
                    "position_pid" to "位置PID"
                ).forEach { (mode, label) ->
                    FilterChip(
                        selected = params.controlMode == mode,
                        onClick = {
                            params = params.copy(controlMode = mode)
                            target = 0.0
                            onSetTarget(0.0)
                            onUpdateParams(params)
                        },
                        label = { Text(label) }
                    )
                }
            }
        }
    }

    // 目標値スライダー
    val range = when (params.controlMode) {
        "speed_pid" -> -5000f..5000f
        "position_pid" -> -1800f..1800f
        else -> -10000f..10000f
    }
    val unitLabel = when (params.controlMode) {
        "speed_pid" -> "rpm"
        "position_pid" -> "deg"
        else -> "raw"
    }

    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text("目標値 [$unitLabel]: ${"%.1f".format(target)}", fontWeight = FontWeight.Bold)
            Slider(
                value = target.toFloat().coerceIn(range.start, range.endInclusive),
                onValueChange = {
                    target = (it * 10f).roundToInt() / 10.0
                    onSetTarget(target)
                },
                valueRange = range
            )
            OutlinedButton(
                onClick = {
                    target = 0.0
                    onSetTarget(0.0)
                },
                modifier = Modifier.align(Alignment.End)
            ) {
                Text("0 に戻す")
            }
        }
    }

    // PID・出力設定
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("PID・出力設定", fontWeight = FontWeight.Bold)
                TextButton(onClick = { showPidEditor = !showPidEditor }) {
                    Text(if (showPidEditor) "閉じる ▲" else "開く ▼")
                }
            }

            if (showPidEditor) {
                Text("速度 PID", style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedTextField(
                        value = velKpText,
                        onValueChange = { v -> velKpText = v; v.toDoubleOrNull()?.let { params = params.copy(velKp = it) } },
                        label = { Text("Kp") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = velKiText,
                        onValueChange = { v -> velKiText = v; v.toDoubleOrNull()?.let { params = params.copy(velKi = it) } },
                        label = { Text("Ki") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = velKdText,
                        onValueChange = { v -> velKdText = v; v.toDoubleOrNull()?.let { params = params.copy(velKd = it) } },
                        label = { Text("Kd") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }

                Text("位置 PID", style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedTextField(
                        value = posKpText,
                        onValueChange = { v -> posKpText = v; v.toDoubleOrNull()?.let { params = params.copy(posKp = it) } },
                        label = { Text("Kp") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = posKiText,
                        onValueChange = { v -> posKiText = v; v.toDoubleOrNull()?.let { params = params.copy(posKi = it) } },
                        label = { Text("Ki") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = posKdText,
                        onValueChange = { v -> posKdText = v; v.toDoubleOrNull()?.let { params = params.copy(posKd = it) } },
                        label = { Text("Kd") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = maxOutText,
                        onValueChange = { v -> maxOutText = v; v.toDoubleOrNull()?.let { params = params.copy(maxOutput = it) } },
                        label = { Text("最大出力") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    FilterChip(
                        selected = params.direction >= 0,
                        onClick = { params = params.copy(direction = 1) },
                        label = { Text("通常 (+1)") }
                    )
                    FilterChip(
                        selected = params.direction < 0,
                        onClick = { params = params.copy(direction = -1) },
                        label = { Text("反転 (-1)") }
                    )
                }

                Button(onClick = { onUpdateParams(params) }, modifier = Modifier.fillMaxWidth()) {
                    Text("設定を保存")
                }
            }
        }
    }
}

@Composable
private fun RobostrideTestPanel(
    module: ModuleEntry,
    feedback: RobStrideFeedbackState,
    onSendCommand: (Double, String?, Boolean) -> Unit,
    onUpdateParams: (RobStrideParams) -> Unit,
    onResetZero: () -> Unit
) {
    val rs = module.robostride ?: RobStrideParams()
    var model by remember(module.name, rs.motorModel) { mutableStateOf(rs.motorModel) }
    var mode by remember(module.name, rs.controlMode) { mutableStateOf(rs.controlMode) }
    var targetValue by remember(module.name, mode) { mutableStateOf(0f) }

    val (minVal, maxVal, unitLabel) = when (mode) {
        "position", "mit" -> Triple(-720f, 720f, "deg")
        "current" -> Triple(-20f, 20f, "A")
        else -> Triple(-300f, 300f, "rpm")
    }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${module.name} (RobStride / ID: ${module.baseId})", fontWeight = FontWeight.Bold)

            // 型番選択
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                listOf("rs00", "rs01", "rs02", "rs03", "rs04", "rs05", "rs06").forEach { m ->
                    FilterChip(
                        selected = model == m,
                        onClick = {
                            model = m
                            onUpdateParams(rs.copy(motorModel = m, controlMode = mode))
                        },
                        label = { Text(m.uppercase()) }
                    )
                }
            }

            // 制御モード選択
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("speed" to "速度", "position" to "位置", "current" to "電流", "mit" to "MIT").forEach { (m, label) ->
                    FilterChip(
                        selected = mode == m,
                        onClick = {
                            mode = m
                            targetValue = 0f
                            onUpdateParams(rs.copy(motorModel = model, controlMode = m))
                        },
                        label = { Text(label) }
                    )
                }
            }

            // 目標値スライダー
            Text("目標値: ${"%.1f".format(targetValue)} $unitLabel", style = MaterialTheme.typography.bodyMedium)
            Slider(
                value = targetValue.coerceIn(minVal, maxVal),
                onValueChange = {
                    targetValue = it
                    onSendCommand(it.toDouble(), mode, true)
                },
                valueRange = minVal..maxVal
            )

            // ゼロ点設定・停止ボタン
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    onClick = onResetZero,
                    modifier = Modifier.weight(1f)
                ) {
                    Text("ゼロ点設定")
                }
                Button(
                    onClick = {
                        targetValue = 0f
                        onSendCommand(0.0, mode, false)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                    modifier = Modifier.weight(1f)
                ) {
                    Text("停止")
                }
            }

            // フィードバック表示
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = "状態: ${if (feedback.online) "オンライン" else "待機中"} / 故障コード: ${feedback.fault}",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (feedback.fault != 0) Color(0xFFF87171) else Color(0xFF94A3B8)
                )
                Text(
                    text = "角度: ${"%.1f".format(feedback.positionDeg)}°  速度: ${"%.2f".format(feedback.velocityRadS)} rad/s",
                    style = MaterialTheme.typography.bodySmall
                )
                Text(
                    text = "トルク: ${"%.2f".format(feedback.torqueNm)} Nm  温度: ${"%.1f".format(feedback.temperature)}°C",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}
