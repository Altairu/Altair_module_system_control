package com.altair.modulecontrol

import com.altair.modulecontrol.controller.ModuleController
import com.altair.modulecontrol.controller.RobomasController
import com.altair.modulecontrol.controller.RobStrideController
import com.altair.modulecontrol.model.RobStrideParams
import com.altair.modulecontrol.model.MddFeedbackState
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.MotorParams
import com.altair.modulecontrol.model.RobomasParams
import com.altair.modulecontrol.protocol.CanFrameEvent
import com.altair.modulecontrol.protocol.EthCanProtocol
import com.altair.modulecontrol.updater.GitHubUpdater
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EthCanProtocolAndControllerTest {

    @Test
    fun encodeAndDecodeStandardFrame() {
        val data = byteArrayOf(0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88.toByte())
        val tx = EthCanProtocol.encodeStandardTx(0x220, data, sendCan1 = true, sendCan2 = false)
        assertEquals(20, tx.size)
        assertEquals(0x02.toByte(), tx[0])
        assertEquals(0x20.toByte(), tx[1])
        assertArrayEquals(data, tx.copyOfRange(2, 10))

        // 60B 受信パケットを模擬してデコード確認
        val rx = ByteArray(60)
        rx[0] = 0x02
        rx[1] = 0x30
        rx[2] = 0x01
        rx[3] = 0x00
        rx[6] = 0x02 // error = CAN_RX_TIMEOUT
        rx[7] = 0x01 // opMode = 1

        val decoded = EthCanProtocol.decodeRxPacket(rx, 1000L)
        assertEquals(1, decoded.size)
        assertEquals(0x230L, decoded[0].id)
        assertEquals("can1", decoded[0].channel)
        assertFalse(decoded[0].isExtended)
    }

    @Test
    fun mddServoSolenoidPayloads() {
        val controller = ModuleController(null)

        val pid = controller.buildMddPidPayload(
            MotorParams(p = 10.0, i = 0.5, d = 0.0, diameter = 100.0, direction = -1, mode = 0)
        )
        assertEquals(8, pid.size)
        assertEquals(10000, ModuleController.readInt16Le(pid, 0))
        assertEquals(500, ModuleController.readInt16Le(pid, 2))
        assertEquals(0, ModuleController.readInt16Le(pid, 4))
        assertEquals(-100, ModuleController.readInt16Le(pid, 6))

        val targets = controller.buildMddTargetPayload(listOf(12.3, -4.5, 0.0, 1.0))
        assertEquals(123, ModuleController.readInt16Le(targets, 0))
        assertEquals(-45, ModuleController.readInt16Le(targets, 2))

        val servo = controller.buildServoPayload(listOf(0, 90, 180, 200, -5, 45))
        assertArrayEquals(byteArrayOf(0, 90, 180.toByte(), 180.toByte(), 0, 45), servo)

        val sol = controller.buildSolenoidPayload(
            listOf(true, false, true, false, false, false, false, false, true, false, false, true)
        )
        assertEquals(0x05.toByte(), sol[0])
        assertEquals(0x09.toByte(), sol[1])
    }

    @Test
    fun applyMddFeedback() {
        val controller = ModuleController(null)
        val statusFrame = CanFrameEvent(
            direction = "RX",
            channel = "can1",
            id = 0x230L,
            isExtended = false,
            dlc = 8,
            data = byteArrayOf(1, 0, 1, 0, 0x02, 1, 0, 0),
            timestampMs = 5000L
        )
        val updated = controller.applyMddFeedback(MddFeedbackState(), 0x200, statusFrame)!!
        assertEquals(listOf(true, false, true, false), updated.limitSwitches)
        assertEquals(2, updated.errorCode)
        assertEquals(1, updated.operationMode)
        assertEquals("CAN_RX_TIMEOUT", updated.errorLabel())
    }

    @Test
    fun githubVersionComparison() {
        assertTrue(GitHubUpdater.isNewerVersion("2.0.5", "2.0.6"))
        assertTrue(GitHubUpdater.isNewerVersion("v2.0.5", "v2.1.0"))
        assertTrue(GitHubUpdater.isNewerVersion("0.1.0-beta", "mobile-v0.1.1"))
        assertFalse(GitHubUpdater.isNewerVersion("0.1.0-beta", "0.1.0"))
        assertFalse(GitHubUpdater.isNewerVersion("2.0.5", "2.0.5"))
        assertFalse(GitHubUpdater.isNewerVersion("2.1.0", "2.0.9"))

        val sampleAtom = """
            <feed>
              <entry><link rel="alternate" href="https://github.com/Altairu/Altair_module_system_control/releases/tag/v2.0.61"/></entry>
              <entry><link rel="alternate" href="https://github.com/Altairu/Altair_module_system_control/releases/tag/mobile-v0.1.3-beta"/></entry>
            </feed>
        """.trimIndent()
        assertEquals("mobile-v0.1.3-beta", GitHubUpdater.parseLatestMobileTagFromAtom(sampleAtom))
    }

    @Test
    fun robomasIdsFeedbackAndAggregation() {
        assertEquals(Triple(0x200, 0, 0x201), RobomasController.robomasCanIds("m3508", 1))
        assertEquals(Triple(0x1FF, 0, 0x205), RobomasController.robomasCanIds("m3508", 5))
        assertEquals(Triple(0x1FF, 0, 0x205), RobomasController.robomasCanIds("gm6020", 1))
        assertEquals(Triple(0x2FF, 0, 0x209), RobomasController.robomasCanIds("gm6020", 5))

        val rmCtrl = RobomasController()
        val rmMod = ModuleEntry(
            name = "RM1",
            type = "robomas",
            baseId = "1",
            robomas = RobomasParams(motorModel = "m3508", controlMode = "speed_pid", velKp = 10.0)
        )

        val f1 = CanFrameEvent("RX", "can1", 0x201L, false, 8, byteArrayOf(0x1F, 0x40, 0x03, 0xE8.toByte(), 0x01, 0xF4.toByte(), 42, 0))
        val fb1 = rmCtrl.applyFeedback(rmMod, f1)!!
        assertEquals(8000, fb1.rawAngle)
        assertEquals(1000, fb1.speedRpm)
        assertEquals(42, fb1.temperatureC)

        val f2 = CanFrameEvent("RX", "can1", 0x201L, false, 8, byteArrayOf(0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 42, 0))
        val fb2 = rmCtrl.applyFeedback(rmMod, f2)!!
        assertEquals(100, fb2.rawAngle)
        assertEquals((8292 * 360.0) / 8192.0, fb2.angleDeg, 0.01)

        rmCtrl.setTarget("RM1", 500.0)
        val out = rmCtrl.computeOutput(rmMod, 1_000_000_000L)
        assertEquals(5000, out)

        val frames = rmCtrl.buildAggregatedFrames(listOf(rmMod), mapOf("RM1" to out))
        val payload = frames["" to 0x200]!!
        assertEquals(0x13.toByte(), payload[0])
        assertEquals(0x88.toByte(), payload[1])
    }

    @Test
    fun robostrideEncodeAndFeedback() {
        val (cid, data) = RobStrideController.encodeParamU8(1, RobStrideController.IDX_RUN_MODE, 2)
        assertEquals((18L shl 24) or (0xFDL shl 8) or 1L, cid)
        assertArrayEquals(byteArrayOf(0x05, 0x70, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00), data)

        val rsCtrl = RobStrideController()
        val rsMod = ModuleEntry(
            name = "RS1",
            type = "robostride",
            baseId = "1",
            robostride = RobStrideParams(motorModel = "rs01", controlMode = "speed")
        )
        val fbFrame = CanFrameEvent(
            direction = "RX",
            channel = "can1",
            id = (2L shl 24) or (1L shl 8),
            isExtended = true,
            dlc = 8,
            data = byteArrayOf(0x7F.toByte(), 0xFF.toByte(), 0x7F.toByte(), 0xFF.toByte(), 0x7F.toByte(), 0xFF.toByte(), 0x01, 0x2C),
            timestampMs = 100L
        )
        val fb = rsCtrl.applyFeedback(rsMod, fbFrame)!!
        assertTrue(fb.online)
        assertEquals(30.0, fb.temperature, 0.1)
    }
}
