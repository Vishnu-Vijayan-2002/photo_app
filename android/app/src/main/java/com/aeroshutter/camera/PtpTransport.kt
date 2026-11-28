package com.aeroshutter.camera

import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PtpException(val code: Int, message: String) : IOException(message)

/** Small interface so the transport can be unit tested without a real USB connection. */
interface UsbPipe {
    fun bulkIn(buf: ByteArray): Int      // returns bytes read, 0 for a zero-length packet, -1 on error or timeout
    fun bulkOut(data: ByteArray, offset: Int, length: Int): Int
}

class RealUsbPipe(
    private val conn: UsbDeviceConnection,
    private val epIn: UsbEndpoint,
    private val epOut: UsbEndpoint,
    private val timeoutMs: Int = 5000
) : UsbPipe {
    override fun bulkIn(buf: ByteArray) = conn.bulkTransfer(epIn, buf, buf.size, timeoutMs)
    override fun bulkOut(data: ByteArray, offset: Int, length: Int) =
        conn.bulkTransfer(epOut, data, offset, length, timeoutMs)
}

class PtpTransport(private val pipe: UsbPipe) {
    companion object {
        const val TYPE_COMMAND = 1
        const val TYPE_DATA = 2
        const val TYPE_RESPONSE = 3
        const val RC_OK = 0x2001
        private const val HEADER = 12
        private const val CHUNK = 16384 // safe size for bulk transfers on all Android versions
    }

    private val lock = Any()
    private var nextTransactionId = 1

    class Result(val responseCode: Int, val params: IntArray, val data: ByteArray?)

    /** One complete PTP transaction. Only one runs at a time, so commands never overlap. */
    fun transaction(
        opcode: Int,
        params: IntArray = IntArray(0),
        sink: OutputStream? = null,
        dataOut: ByteArray? = null,
        requireOk: Boolean = true
    ): Result = synchronized(lock) {
        val tx = nextTransactionId++
        writeAll(container(TYPE_COMMAND, opcode, tx, params, null))
        if (dataOut != null) writeAll(container(TYPE_DATA, opcode, tx, IntArray(0), dataOut))
        val mem = if (sink == null) ByteArrayOutputStream() else null
        val (code, respParams) = readPhases(sink ?: mem!!)
        if (requireOk && code != RC_OK) {
            throw PtpException(code, "PTP operation 0x${opcode.toString(16)} failed with response 0x${code.toString(16)}")
        }
        Result(code, respParams, mem?.toByteArray())
    }

    private fun container(type: Int, code: Int, tx: Int, params: IntArray, payload: ByteArray?): ByteArray {
        val len = HEADER + params.size * 4 + (payload?.size ?: 0)
        val bb = ByteBuffer.allocate(len).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(len)
        bb.putShort(type.toShort())
        bb.putShort(code.toShort())
        bb.putInt(tx)
        for (p in params) bb.putInt(p)
        if (payload != null) bb.put(payload)
        return bb.array()
    }

    private fun writeAll(data: ByteArray) {
        var off = 0
        while (off < data.size) {
            val n = pipe.bulkOut(data, off, data.size - off)
            if (n <= 0) throw IOException("USB write failed")
            off += n
        }
    }

    private fun readPhases(out: OutputStream): Pair<Int, IntArray> {
        val buf = ByteArray(CHUNK)
        var zeroReads = 0
        fun readChunk(): ByteArray {
            while (true) {
                val n = pipe.bulkIn(buf)
                if (n < 0) throw IOException("USB read failed or timed out")
                if (n == 0) {
                    if (++zeroReads > 5) throw IOException("USB read returned no data")
                    continue // zero-length packet that ends a transfer
                }
                zeroReads = 0
                return buf.copyOf(n)
            }
        }

        var carry = ByteArray(0)
        while (true) {
            var head = carry
            carry = ByteArray(0)
            while (head.size < HEADER) head += readChunk()

            val bb = ByteBuffer.wrap(head).order(ByteOrder.LITTLE_ENDIAN)
            val length = bb.int.toLong() and 0xFFFFFFFFL
            val type = bb.short.toInt() and 0xFFFF
            val code = bb.short.toInt() and 0xFFFF

            when (type) {
                TYPE_DATA -> {
                    if (length == 0xFFFFFFFFL) throw IOException("Objects larger than 4 GB are not supported")
                    var remaining = length - HEADER
                    var chunk = head.copyOfRange(HEADER, head.size)
                    while (true) {
                        val take = minOf(remaining, chunk.size.toLong()).toInt()
                        if (take > 0) { out.write(chunk, 0, take); remaining -= take }
                        if (take < chunk.size) carry = chunk.copyOfRange(take, chunk.size) // start of the response container
                        if (remaining <= 0L) break
                        chunk = readChunk()
                    }
                }
                TYPE_RESPONSE -> {
                    var full = head
                    while (full.size < length) full += readChunk()
                    val count = ((length - HEADER) / 4).toInt()
                    val pb = ByteBuffer.wrap(full, HEADER, count * 4).order(ByteOrder.LITTLE_ENDIAN)
                    return Pair(code, IntArray(count) { pb.int })
                }
                else -> throw IOException("Unexpected PTP container type $type")
            }
        }
    }
}
