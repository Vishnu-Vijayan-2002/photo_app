package com.aeroshutter.camera

import java.nio.ByteBuffer
import java.nio.ByteOrder

class PtpReader(bytes: ByteArray) {
    private val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    fun u8() = bb.get().toInt() and 0xFF
    fun u16() = bb.short.toInt() and 0xFFFF
    fun u32() = bb.int.toLong() and 0xFFFFFFFFL
    fun string(): String {
        val n = u8()
        if (n == 0) return ""
        val sb = StringBuilder()
        repeat(n) { sb.append(u16().toChar()) }
        return sb.toString().trimEnd('\u0000')
    }
    fun u16Array(): IntArray {
        val n = u32().toInt()
        return IntArray(n) { u16() }
    }
}

data class PtpDeviceInfo(
    val vendorExtensionId: Int,
    val operations: Set<Int>,
    val events: Set<Int>,
    val properties: Set<Int>,
    val manufacturer: String,
    val model: String
)

fun parseDeviceInfo(b: ByteArray): PtpDeviceInfo {
    val r = PtpReader(b)
    r.u16()                              // standard version
    val vendorExt = r.u32().toInt()      // vendor extension id
    r.u16(); r.string(); r.u16()         // extension version, description, functional mode
    val ops = r.u16Array().toSet()
    val events = r.u16Array().toSet()
    val props = r.u16Array().toSet()
    r.u16Array(); r.u16Array()           // capture formats, image formats
    val manufacturer = r.string()
    val model = r.string()
    return PtpDeviceInfo(vendorExt, ops, events, props, manufacturer, model)
}

data class PtpObjectInfo(val format: Int, val size: Long, val filename: String, val width: Int, val height: Int)

fun parseObjectInfo(b: ByteArray): PtpObjectInfo {
    val r = PtpReader(b)
    r.u32()                              // storage id
    val format = r.u16()
    r.u16()                              // protection status
    val size = r.u32()                   // compressed size
    r.u16(); r.u32(); r.u32(); r.u32()   // thumb format, size, width, height
    val w = r.u32().toInt()
    val h = r.u32().toInt()
    r.u32(); r.u32(); r.u16(); r.u32(); r.u32() // depth, parent, association type, description, sequence
    val name = r.string()
    return PtpObjectInfo(format, size, name, w, h)
}
