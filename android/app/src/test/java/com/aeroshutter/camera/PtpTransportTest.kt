package com.aeroshutter.camera

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class FakeUsbPipe(private val scriptedInputs: List<ByteArray>) : UsbPipe {
    private var inputIndex = 0
    val writtenOutputs = mutableListOf<ByteArray>()

    override fun bulkIn(buf: ByteArray): Int {
        if (inputIndex >= scriptedInputs.size) return -1
        val nextChunk = scriptedInputs[inputIndex++]
        if (nextChunk.isEmpty()) return 0 // Zero-length packet
        val len = minOf(buf.size, nextChunk.size)
        System.arraycopy(nextChunk, 0, buf, 0, len)
        return len
    }

    override fun bulkOut(data: ByteArray, offset: Int, length: Int): Int {
        writtenOutputs.add(data.copyOfRange(offset, offset + length))
        return length
    }
}

class PtpTransportTest {

    private fun ptpContainer(
        type: Int,
        code: Int,
        tx: Int,
        params: IntArray = IntArray(0),
        payload: ByteArray = ByteArray(0)
    ): ByteArray {
        val len = 12 + params.size * 4 + payload.size
        val bb = ByteBuffer.allocate(len).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(len)
        bb.putShort(type.toShort())
        bb.putShort(code.toShort())
        bb.putInt(tx)
        for (p in params) bb.putInt(p)
        if (payload.isNotEmpty()) bb.put(payload)
        return bb.array()
    }

    @Test
    fun testDataSplitAcrossThreeChunksFollowedByResponse() {
        val payload = byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)
        val dataContainer = ptpContainer(PtpTransport.TYPE_DATA, 0x1009, 1, payload = payload)
        assertEquals(24, dataContainer.size) // 12 header + 12 payload

        // Split into 3 chunks: 8, 8, 8 bytes
        val chunk1 = dataContainer.copyOfRange(0, 8)
        val chunk2 = dataContainer.copyOfRange(8, 16)
        val chunk3 = dataContainer.copyOfRange(16, 24)
        val responseContainer = ptpContainer(PtpTransport.TYPE_RESPONSE, PtpTransport.RC_OK, 1)

        val pipe = FakeUsbPipe(listOf(chunk1, chunk2, chunk3, responseContainer))
        val transport = PtpTransport(pipe)

        val result = transport.transaction(0x1009, intArrayOf(1), requireOk = true)

        assertEquals(PtpTransport.RC_OK, result.responseCode)
        assertNotNull(result.data)
        assertArrayEquals(payload, result.data)
    }

    @Test
    fun testResponseGluedToEndOfLastDataChunk() {
        val payload = byteArrayOf(0xAA.toByte(), 0xBB.toByte(), 0xCC.toByte(), 0xDD.toByte())
        val dataContainer = ptpContainer(PtpTransport.TYPE_DATA, 0x1009, 1, payload = payload) // 16 bytes
        val responseContainer = ptpContainer(PtpTransport.TYPE_RESPONSE, PtpTransport.RC_OK, 1) // 12 bytes

        // Glue them together into 1 chunk of 28 bytes
        val glued = dataContainer + responseContainer

        val pipe = FakeUsbPipe(listOf(glued))
        val transport = PtpTransport(pipe)

        val result = transport.transaction(0x1009, intArrayOf(1), requireOk = true)

        assertEquals(PtpTransport.RC_OK, result.responseCode)
        assertNotNull(result.data)
        assertArrayEquals(payload, result.data)
    }

    @Test
    fun testZeroLengthPacketAfterData() {
        val payload = byteArrayOf(10, 20, 30, 40)
        val dataContainer = ptpContainer(PtpTransport.TYPE_DATA, 0x1009, 1, payload = payload)
        val zeroLengthPacket = ByteArray(0)
        val responseContainer = ptpContainer(PtpTransport.TYPE_RESPONSE, PtpTransport.RC_OK, 1)

        val pipe = FakeUsbPipe(listOf(dataContainer, zeroLengthPacket, responseContainer))
        val transport = PtpTransport(pipe)

        val result = transport.transaction(0x1009, intArrayOf(1), requireOk = true)

        assertEquals(PtpTransport.RC_OK, result.responseCode)
        assertNotNull(result.data)
        assertArrayEquals(payload, result.data)
    }

    @Test
    fun testNon2001ResponseThrowsPtpException() {
        val responseContainer = ptpContainer(PtpTransport.TYPE_RESPONSE, 0x2019 /*DeviceBusy*/, 1)
        val pipe = FakeUsbPipe(listOf(responseContainer))
        val transport = PtpTransport(pipe)

        try {
            transport.transaction(0x100E, intArrayOf(0, 0), requireOk = true)
            fail("Expected PtpException was not thrown")
        } catch (e: PtpException) {
            assertEquals(0x2019, e.code)
            assertTrue(e.message?.contains("0x2019") == true)
        }
    }

    @Test
    fun testParseDeviceInfoOnSampleByteArray() {
        fun putPtpString(bb: ByteBuffer, s: String) {
            val withNull = s + "\u0000"
            bb.put(withNull.length.toByte())
            for (c in withNull) {
                bb.putShort(c.code.toShort())
            }
        }

        val bb = ByteBuffer.allocate(1024).order(ByteOrder.LITTLE_ENDIAN)
        bb.putShort(100.toShort()) // standard version
        bb.putInt(6)               // vendor extension id
        bb.putShort(100.toShort()) // extension version
        putPtpString(bb, "Sony PTP Extension")
        bb.putShort(0.toShort())   // functional mode

        // OperationsSupported (3 ops: 0x1001, 0x1002, 0x100E)
        bb.putInt(3)
        bb.putShort(0x1001.toShort())
        bb.putShort(0x1002.toShort())
        bb.putShort(0x100E.toShort())

        // EventsSupported (2 events: 0x4002, 0x4003)
        bb.putInt(2)
        bb.putShort(0x4002.toShort())
        bb.putShort(0x4003.toShort())

        // DevicePropertiesSupported (1 prop: 0x5001)
        bb.putInt(1)
        bb.putShort(0x5001.toShort())

        // CaptureFormats
        bb.putInt(0)
        // ImageFormats
        bb.putInt(0)

        // Manufacturer
        putPtpString(bb, "Sony")
        // Model
        putPtpString(bb, "ILCE-7M4")

        val bytes = bb.array().copyOfRange(0, bb.position())
        val info = parseDeviceInfo(bytes)

        assertEquals(6, info.vendorExtensionId)
        assertEquals("Sony", info.manufacturer)
        assertEquals("ILCE-7M4", info.model)
        assertEquals(setOf(0x1001, 0x1002, 0x100E), info.operations)
        assertEquals(setOf(0x4002, 0x4003), info.events)
        assertEquals(setOf(0x5001), info.properties)
    }

    @Test
    fun testParseObjectInfoOnSampleByteArray() {
        fun putPtpString(bb: ByteBuffer, s: String) {
            val withNull = s + "\u0000"
            bb.put(withNull.length.toByte())
            for (c in withNull) {
                bb.putShort(c.code.toShort())
            }
        }

        val bb = ByteBuffer.allocate(512).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(0x00010001)       // storage id
        bb.putShort(0x3801.toShort()) // format (JPEG)
        bb.putShort(0.toShort())      // protection status
        bb.putInt(32000000)          // size
        bb.putShort(0.toShort())      // thumb format
        bb.putInt(0)                 // thumb size
        bb.putInt(0)                 // thumb width
        bb.putInt(0)                 // thumb height
        bb.putInt(6000)              // image width
        bb.putInt(4000)              // image height
        bb.putInt(24)                // bit depth
        bb.putInt(0)                 // parent
        bb.putShort(0.toShort())     // association type
        bb.putInt(0)                 // description
        bb.putInt(0)                 // sequence
        putPtpString(bb, "DSC_1001.JPG")

        val bytes = bb.array().copyOfRange(0, bb.position())
        val info = parseObjectInfo(bytes)

        assertEquals(0x3801, info.format)
        assertEquals(32000000L, info.size)
        assertEquals(6000, info.width)
        assertEquals(4000, info.height)
        assertEquals("DSC_1001.JPG", info.filename)
    }
}
