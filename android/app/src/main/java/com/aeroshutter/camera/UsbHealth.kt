package com.aeroshutter.camera

enum class HealthAction {
    CONTINUE,
    PROBE,
    DISCONNECT
}

/**
 * Pure decision function for USB camera event loop keep-alive & health monitoring.
 *
 * @param isAttached Whether the USB device is currently enumerated by UsbManager
 * @param consecutiveTimeouts Number of consecutive 500ms read timeouts on the interrupt endpoint
 * @param probeFailed Whether the keep-alive probe (GetDeviceInfo) failed
 */
fun nextHealthAction(
    isAttached: Boolean,
    consecutiveTimeouts: Int,
    probeFailed: Boolean
): HealthAction {
    if (!isAttached || probeFailed) {
        return HealthAction.DISCONNECT
    }
    if (consecutiveTimeouts > 0 && consecutiveTimeouts % 20 == 0) {
        return HealthAction.PROBE
    }
    return HealthAction.CONTINUE
}
