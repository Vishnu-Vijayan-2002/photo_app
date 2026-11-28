package com.aeroshutter.camera

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.*
import android.os.Build
import com.aeroshutter.storage.photosDir
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder

class UsbTetherModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), UsbReceiver.UsbEventCallback {

    private val usbManager: UsbManager?
        get() = try {
            reactContext.getSystemService(Context.USB_SERVICE) as? UsbManager
        } catch (e: Exception) {
            null
        }

    private var activeDevice: UsbDevice? = null
    private var connection: UsbDeviceConnection? = null
    private var ptpInterface: UsbInterface? = null
    private var endpointIn: UsbEndpoint? = null
    private var endpointOut: UsbEndpoint? = null
    private var endpointInterrupt: UsbEndpoint? = null

    private var ptpTransport: PtpTransport? = null
    private var currentDeviceInfo: PtpDeviceInfo? = null

    private var eventJob: Job? = null
    private var downloadJob: Job? = null
    private var objectChannel: Channel<Int>? = null

    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private var permissionPromise: Promise? = null

    init {
        scope.launch {
            try {
                val receiver = UsbReceiver(this@UsbTetherModule)
                val filter = IntentFilter().apply {
                    addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
                    addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
                    addAction(UsbReceiver.ACTION_USB_PERMISSION)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    reactContext.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
                } else {
                    reactContext.registerReceiver(receiver, filter)
                }
            } catch (e: Exception) {
                val map = Arguments.createMap().apply {
                    putString("code", "RECEIVER_REGISTRATION_FAILED")
                    putString("message", e.message ?: "Failed to register USB broadcast receiver")
                }
                sendEvent("USB_ERROR", map)
            }
        }
    }

    override fun getName(): String = "UsbTetherModule"

    @ReactMethod
    fun getConnectedDevices(promise: Promise) {
        val result = Arguments.createArray()
        val mgr = usbManager ?: run {
            promise.resolve(result)
            return
        }
        val deviceList = mgr.deviceList

        for ((_, device) in deviceList) {
            val vendorBrand = when (device.vendorId) {
                0x054C -> "Sony"
                0x04A9 -> "Canon"
                0x04B0 -> "Nikon"
                0x04CB -> "Fujifilm"
                0x057B -> "OM System"
                0x04DA -> "Panasonic"
                0x090C -> "Leica"
                else -> device.manufacturerName ?: "Generic"
            }
            val map = Arguments.createMap().apply {
                putInt("deviceId", device.deviceId)
                putInt("vendorId", device.vendorId)
                putInt("productId", device.productId)
                putString("deviceName", device.deviceName)
                putString("manufacturerName", device.manufacturerName ?: vendorBrand)
                putString("productName", device.productName ?: "$vendorBrand Camera")
                putString("brand", vendorBrand)
                putString("serialNumber", device.serialNumber ?: "")
                putBoolean("hasPermission", mgr.hasPermission(device))
            }
            result.pushMap(map)
        }
        promise.resolve(result)
    }

    @ReactMethod
    fun requestPermission(deviceId: Int, promise: Promise) {
        val mgr = usbManager ?: run {
            promise.reject("UNAVAILABLE", "USB Manager unavailable")
            return
        }
        val device = mgr.deviceList.values.find { it.deviceId == deviceId }
        if (device == null) {
            promise.reject("DEVICE_NOT_FOUND", "USB Device not found")
            return
        }

        if (mgr.hasPermission(device)) {
            promise.resolve(true)
            return
        }

        permissionPromise = promise
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_IMMUTABLE
        }
        val intent = PendingIntent.getBroadcast(
            reactContext,
            0,
            Intent(UsbReceiver.ACTION_USB_PERMISSION),
            flags
        )
        mgr.requestPermission(device, intent)
    }

    @ReactMethod
    fun openSession(deviceId: Int, promise: Promise) {
        val mgr = usbManager ?: run {
            promise.reject("UNAVAILABLE", "USB Manager unavailable")
            return
        }
        val device = mgr.deviceList.values.find { it.deviceId == deviceId }
        if (device == null) {
            promise.reject("DEVICE_NOT_FOUND", "USB Device not found")
            return
        }

        if (!mgr.hasPermission(device)) {
            promise.reject("PERMISSION_DENIED", "USB Permission not granted for camera")
            return
        }

        scope.launch {
            try {
                closeSessionInternal()

                val conn = mgr.openDevice(device) ?: throw IOException("Failed to open USB device connection")
                connection = conn
                activeDevice = device

                // Find the interface with class 6 (also when device-level class is 0)
                var ptpIface: UsbInterface? = null
                for (i in 0 until device.interfaceCount) {
                    val iface = device.getInterface(i)
                    if (iface.interfaceClass == UsbConstants.USB_CLASS_STILL_IMAGE || iface.interfaceClass == 6) {
                        ptpIface = iface
                        break
                    }
                }
                val iface = ptpIface ?: device.getInterface(0)
                if (!conn.claimInterface(iface, true)) {
                    throw IOException("Failed to claim USB PTP interface")
                }
                ptpInterface = iface

                // Find bulk IN, bulk OUT and interrupt IN endpoints
                var epIn: UsbEndpoint? = null
                var epOut: UsbEndpoint? = null
                var epInt: UsbEndpoint? = null
                for (j in 0 until iface.endpointCount) {
                    val ep = iface.getEndpoint(j)
                    if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                        if (ep.direction == UsbConstants.USB_DIR_IN) {
                            epIn = ep
                        } else {
                            epOut = ep
                        }
                    } else if (ep.type == UsbConstants.USB_ENDPOINT_XFER_INT) {
                        if (ep.direction == UsbConstants.USB_DIR_IN) {
                            epInt = ep
                        }
                    }
                }

                if (epIn == null || epOut == null || epInt == null) {
                    throw IOException("Required PTP endpoints (Bulk IN, Bulk OUT, Interrupt IN) not found on interface")
                }

                endpointIn = epIn
                endpointOut = epOut
                endpointInterrupt = epInt

                val pipe = RealUsbPipe(conn, epIn, epOut)
                val transport = PtpTransport(pipe)
                ptpTransport = transport

                // Send OpenSession (0x1002, param 1)
                try {
                    transport.transaction(0x1002, intArrayOf(1), requireOk = true)
                } catch (e: PtpException) {
                    if (e.code == 0x201E) { // SessionAlreadyOpen
                        try {
                            transport.transaction(0x1003, intArrayOf(), requireOk = false)
                        } catch (closeErr: Exception) {
                            // ignore close failure before reopening
                        }
                        transport.transaction(0x1002, intArrayOf(1), requireOk = true)
                    } else {
                        throw e
                    }
                }

                // Call GetDeviceInfo (0x1001) and parse with parseDeviceInfo
                val devInfoRes = transport.transaction(0x1001, requireOk = true)
                val devInfoBytes = devInfoRes.data ?: throw IOException("Empty GetDeviceInfo payload received from camera")
                val deviceInfo = parseDeviceInfo(devInfoBytes)
                currentDeviceInfo = deviceInfo

                startEventLoopAndWorker(device, conn, epInt, transport)

                val map = Arguments.createMap().apply {
                    putString("manufacturer", deviceInfo.manufacturer)
                    putString("model", deviceInfo.model)
                    putInt("vendorExtensionId", deviceInfo.vendorExtensionId)

                    val opsArray = Arguments.createArray()
                    deviceInfo.operations.forEach { opsArray.pushInt(it) }
                    putArray("operations", opsArray)

                    val eventsArray = Arguments.createArray()
                    deviceInfo.events.forEach { eventsArray.pushInt(it) }
                    putArray("events", eventsArray)

                    val propsArray = Arguments.createArray()
                    deviceInfo.properties.forEach { propsArray.pushInt(it) }
                    putArray("properties", propsArray)
                }

                withContext(Dispatchers.Main) {
                    promise.resolve(map)
                }
            } catch (e: Exception) {
                closeSessionInternal()
                withContext(Dispatchers.Main) {
                    val code = if (e is PtpException) "PTP_0x${e.code.toString(16).uppercase()}" else "OPEN_SESSION_FAILED"
                    promise.reject(code, e.message ?: "Failed to open PTP session", e)
                }
            }
        }
    }

    private fun startEventLoopAndWorker(
        device: UsbDevice,
        conn: UsbDeviceConnection,
        epInt: UsbEndpoint,
        transport: PtpTransport
    ) {
        val channel = Channel<Int>(Channel.UNLIMITED)
        objectChannel = channel

        // Event loop coroutine on Dispatchers.IO
        eventJob = scope.launch {
            val buf = ByteArray(64)
            var consecutiveTimeouts = 0

            while (isActive && connection != null) {
                val read = conn.bulkTransfer(epInt, buf, buf.size, 500)
                if (read < 0) {
                    val isAttached = usbManager?.deviceList?.values?.any { it.deviceId == device.deviceId } == true
                    if (!isAttached) {
                        closeSessionInternal()
                        sendEvent("USB_DISCONNECTED", null)
                        break
                    }
                    consecutiveTimeouts++
                    val action = nextHealthAction(isAttached, consecutiveTimeouts, probeFailed = false)
                    if (action == HealthAction.PROBE) {
                        try {
                            transport.transaction(0x1001, requireOk = true) // GetDeviceInfo
                        } catch (e: Exception) {
                            val errMap = Arguments.createMap().apply {
                                putString("code", "USB_SESSION_LOST")
                                putString("message", e.message ?: "Camera did not answer a keep-alive request")
                            }
                            sendEvent("USB_ERROR", errMap)
                            closeSessionInternal()
                            sendEvent("USB_DISCONNECTED", null)
                            break
                        }
                    }
                    continue
                }

                consecutiveTimeouts = 0
                if (read >= 12) {
                    val bb = ByteBuffer.wrap(buf, 0, read).order(ByteOrder.LITTLE_ENDIAN)
                    bb.int // length
                    bb.short // type
                    val code = bb.short.toInt() and 0xFFFF
                    bb.int // tx
                    val paramCount = ((read - 12) / 4).coerceAtLeast(0)
                    val params = IntArray(paramCount) { bb.int }

                    when (code) {
                        0x4002 -> { // ObjectAdded
                            val handle = if (params.isNotEmpty()) params[0] else 0
                            if (handle != 0) {
                                channel.trySend(handle)
                            }
                        }
                        0x4003 -> { // ObjectRemoved
                            // Ignore as specified
                        }
                        0x400B -> { // DeviceReset
                            scope.launch {
                                try {
                                    transport.transaction(0x1003, intArrayOf(), requireOk = false)
                                    transport.transaction(0x1002, intArrayOf(1), requireOk = true)
                                } catch (e: Exception) {
                                    val errMap = Arguments.createMap().apply {
                                        putString("code", "DEVICE_RESET_FAILED")
                                        putString("message", e.message ?: "Failed to reset session")
                                    }
                                    sendEvent("USB_ERROR", errMap)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Download worker coroutine on Dispatchers.IO
        downloadJob = scope.launch {
            for (handle in channel) {
                if (!isActive || connection == null) break

                val photosDirectory = photosDir(reactContext)

                var partFile: File? = null
                var targetFile: File? = null

                try {
                    // 1. GetObjectInfo (0x1008)
                    val infoRes = transport.transaction(0x1008, intArrayOf(handle), requireOk = true)
                    val infoData = infoRes.data ?: throw IOException("Empty GetObjectInfo data for handle $handle")
                    val info = parseObjectInfo(infoData)

                    val extUpper = info.filename.split('.').lastOrNull()?.uppercase() ?: ""
                    val isSupportedExt = extUpper in listOf("JPG", "JPEG", "CR2", "CR3", "ARW", "NEF", "RAF", "RW2")
                    val isJpegFormat = info.format == 0x3801

                    if (!isSupportedExt && !isJpegFormat) {
                        continue
                    }

                    // Sanitize file name (last path segment, no control characters, no leading dots)
                    var rawName = File(info.filename).name
                        .replace(Regex("[\\p{Cntrl}]"), "")
                        .trimStart('.')
                    if (rawName.isEmpty()) {
                        val fallbackExt = if (isJpegFormat) "JPG" else "RAW"
                        rawName = "DSC_$handle.$fallbackExt"
                    }

                    // Claim unique final name with File.createNewFile() in a loop (name, name_1, name_2)
                    val dotIdx = rawName.lastIndexOf('.')
                    val baseName = if (dotIdx != -1) rawName.substring(0, dotIdx) else rawName
                    val fileExt = if (dotIdx != -1) rawName.substring(dotIdx) else ""

                    var candidate = File(photosDirectory, rawName)
                    var counter = 1
                    while (!candidate.createNewFile()) {
                        candidate = File(photosDirectory, "${baseName}_$counter$fileExt")
                        counter++
                    }
                    targetFile = candidate

                    // Stream object with transport.transaction(0x1009, intArrayOf(handle), sink = FileOutputStream(part))
                    val part = File(photosDirectory, ".${System.currentTimeMillis()}_$handle.part")
                    partFile = part

                    val fos = FileOutputStream(part)
                    try {
                        transport.transaction(0x1009, intArrayOf(handle), sink = fos, requireOk = true)
                        fos.flush()
                        fos.fd.sync()
                    } finally {
                        fos.close()
                    }

                    // Check size: empty, truncated, or mismatch warning
                    if (part.length() == 0L) {
                        throw IOException("Camera sent an empty file")
                    } else if (info.size != 0xFFFFFFFFL && info.size > 0 && part.length() < info.size) {
                        throw IOException("File is truncated: received ${part.length()} of ${info.size} bytes")
                    } else if (info.size != 0xFFFFFFFFL && info.size > 0 && part.length() > info.size) {
                        val warnMap = Arguments.createMap().apply {
                            putString("code", "SIZE_MISMATCH_WARNING")
                            putString("message", "Camera reported ${info.size} bytes but sent ${part.length()}")
                        }
                        sendEvent("USB_ERROR", warnMap)
                    }

                    if (candidate.exists()) {
                        candidate.delete()
                    }

                    if (!part.renameTo(candidate)) {
                        part.copyTo(candidate, overwrite = true)
                        part.delete()
                    }

                    val event = Arguments.createMap().apply {
                        putString("fileName", candidate.name)
                        putString("localPath", "file://" + candidate.absolutePath)
                        putDouble("fileSize", candidate.length().toDouble())
                        putInt("width", info.width)
                        putInt("height", info.height)
                    }
                    sendEvent("USB_PHOTO_CAPTURED", event)
                } catch (e: Exception) {
                    partFile?.let { if (it.exists()) it.delete() }
                    targetFile?.let { if (it.exists() && it.length() == 0L) it.delete() }

                    val errCode = if (e is PtpException) "PTP_0x${e.code.toString(16).uppercase()}" else "DOWNLOAD_FAILED"
                    val errMap = Arguments.createMap().apply {
                        putString("code", errCode)
                        putString("message", e.message ?: "Failed downloading photo handle $handle")
                    }
                    sendEvent("USB_ERROR", errMap)
                }
            }
        }
    }

    @ReactMethod
    fun captureShutter(promise: Promise) {
        val transport = ptpTransport ?: run {
            promise.reject("NOT_CONNECTED", "No active PTP camera session")
            return
        }
        val devInfo = currentDeviceInfo
        if (devInfo == null || !devInfo.operations.contains(0x100E)) {
            promise.reject(
                "CAPTURE_UNSUPPORTED",
                "This camera does not support remote shutter over USB with the standard command. Press the shutter on the camera."
            )
            return
        }

        scope.launch {
            try {
                var lastCode = 0
                for (attempt in 0..3) {
                    val res = transport.transaction(0x100E, intArrayOf(0, 0), requireOk = false)
                    lastCode = res.responseCode

                    if (res.responseCode == 0x2001) { // RC_OK
                        withContext(Dispatchers.Main) {
                            promise.resolve(true)
                        }
                        return@launch
                    }

                    if (res.responseCode == 0x2019) { // DeviceBusy
                        if (attempt < 3) {
                            delay(300)
                            continue
                        }
                    }

                    if (res.responseCode == 0x2005) { // OperationNotSupported
                        withContext(Dispatchers.Main) {
                            promise.reject(
                                "CAPTURE_UNSUPPORTED",
                                "This camera does not support remote shutter over USB with the standard command. Press the shutter on the camera."
                            )
                        }
                        return@launch
                    }

                    withContext(Dispatchers.Main) {
                        val hexCode = "0x${res.responseCode.toString(16).uppercase()}"
                        promise.reject(hexCode, "Remote shutter failed with response $hexCode")
                    }
                    return@launch
                }

                withContext(Dispatchers.Main) {
                    val hexCode = "0x${lastCode.toString(16).uppercase()}"
                    promise.reject(hexCode, "Device remained busy after 3 retries ($hexCode)")
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("CAPTURE_ERROR", e.message ?: "Failed to execute shutter trigger", e)
                }
            }
        }
    }

    @ReactMethod
    fun getBatteryLevel(promise: Promise) {
        val transport = ptpTransport ?: run {
            promise.resolve(null)
            return
        }
        val devInfo = currentDeviceInfo
        if (devInfo == null || !devInfo.properties.contains(0x5001)) {
            promise.resolve(null)
            return
        }

        scope.launch {
            try {
                val res = transport.transaction(0x1015, intArrayOf(0x5001), requireOk = true)
                val data = res.data
                if (data != null && data.isNotEmpty()) {
                    val battery = data[0].toInt() and 0xFF
                    withContext(Dispatchers.Main) {
                        promise.resolve(battery)
                    }
                } else {
                    withContext(Dispatchers.Main) {
                        promise.resolve(null)
                    }
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            }
        }
    }

    @ReactMethod
    fun closeSession(promise: Promise) {
        scope.launch {
            closeSessionInternal()
            withContext(Dispatchers.Main) {
                promise.resolve(true)
            }
        }
    }

    private fun closeSessionInternal() {
        eventJob?.cancel()
        eventJob = null
        downloadJob?.cancel()
        downloadJob = null
        objectChannel?.close()
        objectChannel = null

        ptpTransport?.let { transport ->
            try {
                transport.transaction(0x1003, intArrayOf(), requireOk = false)
            } catch (e: Exception) {
                val errMap = Arguments.createMap().apply {
                    putString("code", "CLOSE_SESSION_FAILED")
                    putString("message", e.message ?: "Failed to send CloseSession")
                }
                sendEvent("USB_ERROR", errMap)
            }
        }

        ptpTransport = null
        currentDeviceInfo = null

        connection?.let { conn ->
            ptpInterface?.let { iface ->
                try {
                    conn.releaseInterface(iface)
                } catch (ignored: Exception) {}
            }
            try {
                conn.close()
            } catch (ignored: Exception) {}
        }
        connection = null
        ptpInterface = null
        endpointIn = null
        endpointOut = null
        endpointInterrupt = null
        activeDevice = null
    }

    private fun sendEvent(eventName: String, params: WritableMap?) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN NativeEventEmitter
    }

    override fun onDeviceAttached(device: UsbDevice) {
        val map = Arguments.createMap().apply {
            putInt("deviceId", device.deviceId)
            putString("productName", device.productName ?: "Camera")
        }
        sendEvent("USB_DEVICE_ATTACHED", map)
    }

    override fun onDeviceDetached(device: UsbDevice) {
        if (activeDevice?.deviceId == device.deviceId) {
            closeSessionInternal()
            sendEvent("USB_DISCONNECTED", null)
        }
        sendEvent("USB_DEVICE_DETACHED", null)
    }

    override fun onPermissionResult(device: UsbDevice, granted: Boolean) {
        permissionPromise?.resolve(granted)
        permissionPromise = null
    }
}
