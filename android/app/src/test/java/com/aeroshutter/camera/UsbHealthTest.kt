package com.aeroshutter.camera

import org.junit.Assert.assertEquals
import org.junit.Test

class UsbHealthTest {

    @Test
    fun attachedWith5TimeoutsGivesContinue() {
        val action = nextHealthAction(
            isAttached = true,
            consecutiveTimeouts = 5,
            probeFailed = false
        )
        assertEquals(HealthAction.CONTINUE, action)
    }

    @Test
    fun attachedWith20TimeoutsGivesProbe() {
        val action = nextHealthAction(
            isAttached = true,
            consecutiveTimeouts = 20,
            probeFailed = false
        )
        assertEquals(HealthAction.PROBE, action)
    }

    @Test
    fun notAttachedGivesDisconnect() {
        val action = nextHealthAction(
            isAttached = false,
            consecutiveTimeouts = 0,
            probeFailed = false
        )
        assertEquals(HealthAction.DISCONNECT, action)
    }

    @Test
    fun probeFailedGivesDisconnect() {
        val action = nextHealthAction(
            isAttached = true,
            consecutiveTimeouts = 20,
            probeFailed = true
        )
        assertEquals(HealthAction.DISCONNECT, action)
    }

    @Test
    fun attachedWith10TimeoutsNeverGivesDisconnect() {
        val action = nextHealthAction(
            isAttached = true,
            consecutiveTimeouts = 10,
            probeFailed = false
        )
        // BUG 1 regression check: 10 timeouts used to disconnect, now must be CONTINUE
        assertEquals(HealthAction.CONTINUE, action)
    }
}
