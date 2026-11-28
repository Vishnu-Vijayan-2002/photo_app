package com.aeroshutter.storage

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL

class NativeStorageModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "NativeStorageModule"

    @ReactMethod
    fun getStorageMetrics(promise: Promise) {
        try {
            val photosDir = photosDir(reactContext)
            var totalSize = 0L
            var fileCount = 0

            if (photosDir.exists()) {
                photosDir.listFiles()?.forEach { file ->
                    if (file.isFile) {
                        totalSize += file.length()
                        fileCount++
                    }
                }
            }

            val map = Arguments.createMap().apply {
                putDouble("totalBytes", totalSize.toDouble())
                putInt("photoCount", fileCount)
                putString("storagePath", photosDir.absolutePath)
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("STORAGE_ERROR", e.message)
        }
    }

    @ReactMethod
    fun exportToGallery(filePath: String, promise: Promise) {
        try {
            val srcFile = File(filePath.replace("file://", ""))
            if (!srcFile.exists()) {
                promise.reject("FILE_NOT_FOUND", "Source photo does not exist")
                return
            }

            MediaScannerConnection.scanFile(
                reactContext,
                arrayOf(srcFile.absolutePath),
                null
            ) { _, uri ->
                promise.resolve(uri?.toString() ?: "")
            }
        } catch (e: Exception) {
            promise.reject("EXPORT_ERROR", e.message)
        }
    }

    @ReactMethod
    fun uploadToGoogleDrive(params: ReadableMap, promise: Promise) {
        Thread {
            try {
                val uploadUrl = params.getString("uploadUrl") ?: throw IllegalArgumentException("uploadUrl is required")
                val filePath = if (params.hasKey("filePath")) params.getString("filePath") else null
                val base64Data = if (params.hasKey("base64Data")) params.getString("base64Data") else null
                val mimeType = if (params.hasKey("mimeType")) params.getString("mimeType") ?: "image/jpeg" else "image/jpeg"
                val taskId = if (params.hasKey("taskId")) params.getString("taskId") else ""
                val isChunk = params.hasKey("offset") && params.hasKey("chunkLength")
                val offset = if (params.hasKey("offset")) params.getDouble("offset").toLong() else 0L
                val chunkLength = if (params.hasKey("chunkLength")) params.getDouble("chunkLength").toLong() else -1L
                val expectedTotal = if (params.hasKey("totalBytes")) params.getDouble("totalBytes").toLong() else -1L

                // Check if file exists on disk
                var file: File? = null
                if (!filePath.isNullOrEmpty()) {
                    val cleanPath = filePath.replace("file://", "")
                    val candidate = File(cleanPath)
                    if (candidate.exists() && candidate.isFile && candidate.length() > 0) {
                        file = candidate
                    }
                }

                if (file == null && base64Data.isNullOrEmpty()) {
                    promise.reject("FILE_NOT_FOUND", "Local photo file does not exist: $filePath")
                    return@Thread
                }

                val totalFileSize: Long = if (expectedTotal > 0) expectedTotal else file?.length() ?: 0L
                val bytesToStream: Long
                val inputStream: InputStream

                if (file != null) {
                    if (isChunk && chunkLength > 0) {
                        val actualChunk = Math.min(chunkLength, totalFileSize - offset)
                        bytesToStream = actualChunk
                        val raf = RandomAccessFile(file, "r")
                        raf.seek(offset)
                        val chunkBytes = ByteArray(actualChunk.toInt())
                        raf.readFully(chunkBytes)
                        raf.close()
                        inputStream = ByteArrayInputStream(chunkBytes)
                    } else {
                        bytesToStream = file.length()
                        inputStream = FileInputStream(file)
                    }
                } else {
                    val rawBytes = android.util.Base64.decode(base64Data, android.util.Base64.DEFAULT)
                    bytesToStream = rawBytes.size.toLong()
                    inputStream = ByteArrayInputStream(rawBytes)
                }

                val url = URL(uploadUrl)
                val connection = url.openConnection() as HttpURLConnection
                connection.requestMethod = "PUT"
                connection.doOutput = true
                connection.setConnectTimeout(45000)
                connection.setReadTimeout(90000)

                connection.setRequestProperty("Content-Type", mimeType)
                connection.setRequestProperty("Content-Length", bytesToStream.toString())

                if (isChunk && chunkLength > 0 && totalFileSize > 0) {
                    val rangeEnd = offset + bytesToStream - 1
                    connection.setRequestProperty("Content-Range", "bytes $offset-$rangeEnd/$totalFileSize")
                }

                connection.setFixedLengthStreamingMode(bytesToStream)

                val outputStream = connection.outputStream
                val buffer = ByteArray(64 * 1024)
                var bytesRead: Int
                var uploadedBytes: Long = 0
                var lastProgressTime = System.currentTimeMillis()

                while (inputStream.read(buffer).also { bytesRead = it } != -1) {
                    outputStream.write(buffer, 0, bytesRead)
                    uploadedBytes += bytesRead

                    val now = System.currentTimeMillis()
                    if (now - lastProgressTime >= 100 || uploadedBytes == bytesToStream) {
                        lastProgressTime = now
                        val currentGlobalBytes = offset + uploadedBytes
                        val pct = if (totalFileSize > 0) Math.min(100, Math.round((currentGlobalBytes.toDouble() / totalFileSize.toDouble()) * 100)).toInt() else 0
                        val evt = Arguments.createMap().apply {
                            putString("taskId", taskId)
                            putDouble("bytesUploaded", currentGlobalBytes.toDouble())
                            putDouble("totalBytes", totalFileSize.toDouble())
                            putInt("percentage", pct)
                        }
                        reactContext
                            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                            ?.emit("UploadProgress", evt)
                    }
                }
                outputStream.flush()
                outputStream.close()
                inputStream.close()

                val responseCode = connection.responseCode
                if (responseCode in 200..299) {
                    val resp = connection.inputStream.bufferedReader().use { it.readText() }
                    val map = Arguments.createMap().apply {
                        putInt("statusCode", responseCode)
                        putString("response", resp)
                        putBoolean("isComplete", true)
                    }
                    promise.resolve(map)
                } else if (responseCode == 308) {
                    // Resume Incomplete - read Range header
                    val rangeHeader = connection.getHeaderField("Range")
                    val map = Arguments.createMap().apply {
                        putInt("statusCode", responseCode)
                        putString("range", rangeHeader ?: "")
                        putBoolean("isComplete", false)
                    }
                    promise.resolve(map)
                } else {
                    val err = connection.errorStream?.bufferedReader()?.use { it.readText() } ?: "HTTP $responseCode"
                    promise.reject("UPLOAD_FAILED", "Google Drive PUT returned $responseCode: $err")
                }
                connection.disconnect()
            } catch (e: Exception) {
                promise.reject("UPLOAD_ERROR", e.message, e)
            }
        }.start()
    }

    @ReactMethod
    fun readFileChunk(filePath: String, offset: Double, length: Double, promise: Promise) {
        Thread {
            try {
                val cleanPath = filePath.replace("file://", "")
                val file = File(cleanPath)
                if (!file.exists() || !file.isFile) {
                    promise.reject("FILE_NOT_FOUND", "File does not exist: $cleanPath")
                    return@Thread
                }
                val fileLen = file.length()
                val longOffset = offset.toLong()
                val intLength = length.toInt()

                if (longOffset >= fileLen) {
                    promise.resolve("")
                    return@Thread
                }

                val actualLength = Math.min(intLength.toLong(), fileLen - longOffset).toInt()
                val buffer = ByteArray(actualLength)

                RandomAccessFile(file, "r").use { raf ->
                    raf.seek(longOffset)
                    raf.readFully(buffer)
                }

                val base64 = android.util.Base64.encodeToString(buffer, android.util.Base64.NO_WRAP)
                promise.resolve(base64)
            } catch (e: Exception) {
                promise.reject("READ_CHUNK_ERROR", e.message, e)
            }
        }.start()
    }

    @ReactMethod
    fun readFileBase64(filePath: String, promise: Promise) {
        try {
            val cleanPath = filePath.replace("file://", "")
            val file = File(cleanPath)
            if (!file.exists()) {
                promise.reject("FILE_NOT_FOUND", "File does not exist: $cleanPath")
                return
            }
            val bytes = file.readBytes()
            val base64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
            promise.resolve(base64)
        } catch (e: Exception) {
            promise.reject("READ_ERROR", e.message)
        }
    }

    @ReactMethod
    fun setItem(key: String, value: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("aeroshutter_prefs", Context.MODE_PRIVATE)
            prefs.edit().putString(key, value).apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("PREFS_ERROR", e.message)
        }
    }

    @ReactMethod
    fun getItem(key: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("aeroshutter_prefs", Context.MODE_PRIVATE)
            val value = prefs.getString(key, null)
            promise.resolve(value)
        } catch (e: Exception) {
            promise.reject("PREFS_ERROR", e.message)
        }
    }

    @ReactMethod
    fun removeItem(key: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("aeroshutter_prefs", Context.MODE_PRIVATE)
            prefs.edit().remove(key).apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("PREFS_ERROR", e.message)
        }
    }

    private val KEY_ALIAS = "TetherFlowMasterSecureKey"
    private val ANDROID_KEYSTORE = "AndroidKeyStore"

    private fun getOrCreateSecretKey(): javax.crypto.SecretKey {
        val keyStore = java.security.KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            val keyGenerator = javax.crypto.KeyGenerator.getInstance(
                android.security.keystore.KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE
            )
            val builder = android.security.keystore.KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
            keyGenerator.init(builder.build())
            return keyGenerator.generateKey()
        }
        val entry = keyStore.getEntry(KEY_ALIAS, null) as java.security.KeyStore.SecretKeyEntry
        return entry.secretKey
    }

    @ReactMethod
    fun setSecureItem(key: String, value: String, promise: Promise) {
        try {
            val secretKey = getOrCreateSecretKey()
            val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, secretKey)
            val iv = cipher.iv
            val encryptedBytes = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(iv.size + encryptedBytes.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(encryptedBytes, 0, combined, iv.size, encryptedBytes.size)
            val base64 = android.util.Base64.encodeToString(combined, android.util.Base64.NO_WRAP)

            val prefs = reactContext.getSharedPreferences("tetherflow_secure_prefs", Context.MODE_PRIVATE)
            prefs.edit().putString(key, base64).apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("SECURE_STORAGE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun getSecureItem(key: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("tetherflow_secure_prefs", Context.MODE_PRIVATE)
            val base64 = prefs.getString(key, null)
            if (base64 == null) {
                promise.resolve(null)
                return
            }
            val combined = android.util.Base64.decode(base64, android.util.Base64.NO_WRAP)
            if (combined.size < 12) {
                promise.resolve(null)
                return
            }
            val iv = ByteArray(12)
            val encryptedBytes = ByteArray(combined.size - 12)
            System.arraycopy(combined, 0, iv, 0, 12)
            System.arraycopy(combined, 12, encryptedBytes, 0, encryptedBytes.size)

            val secretKey = getOrCreateSecretKey()
            val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
            val spec = javax.crypto.spec.GCMParameterSpec(128, iv)
            cipher.init(javax.crypto.Cipher.DECRYPT_MODE, secretKey, spec)
            val decryptedBytes = cipher.doFinal(encryptedBytes)
            promise.resolve(String(decryptedBytes, Charsets.UTF_8))
        } catch (e: Exception) {
            promise.reject("SECURE_STORAGE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun removeSecureItem(key: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("tetherflow_secure_prefs", Context.MODE_PRIVATE)
            prefs.edit().remove(key).apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("SECURE_STORAGE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun extractRawThumbnail(filePath: String, promise: Promise) {
        Thread {
            try {
                val cleanPath = filePath.replace("file://", "")
                val srcFile = File(cleanPath)
                if (!srcFile.exists()) {
                    promise.resolve(filePath)
                    return@Thread
                }

                val thumbsDir = File(reactContext.cacheDir, "Thumbnails")
                if (!thumbsDir.exists()) thumbsDir.mkdirs()
                val thumbFile = File(thumbsDir, "thumb_${srcFile.nameWithoutExtension}.jpg")

                if (thumbFile.exists() && thumbFile.length() > 0) {
                    promise.resolve("file://" + thumbFile.absolutePath)
                    return@Thread
                }

                val ext = srcFile.extension.uppercase()
                if (ext == "JPG" || ext == "JPEG") {
                    val opts = android.graphics.BitmapFactory.Options().apply {
                        inSampleSize = 4
                    }
                    val bmp = android.graphics.BitmapFactory.decodeFile(srcFile.absolutePath, opts)
                    if (bmp != null) {
                        val fos = FileOutputStream(thumbFile)
                        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, fos)
                        fos.flush()
                        fos.close()
                        bmp.recycle()
                        promise.resolve("file://" + thumbFile.absolutePath)
                        return@Thread
                    }
                }

                val fis = FileInputStream(srcFile)
                val bufferSize = Math.min(srcFile.length(), 4L * 1024 * 1024).toInt()
                val headerBytes = ByteArray(bufferSize)
                val read = fis.read(headerBytes)
                fis.close()

                var jpegStart = -1
                for (i in 0 until read - 3) {
                    if (headerBytes[i] == 0xFF.toByte() &&
                        headerBytes[i + 1] == 0xD8.toByte() &&
                        headerBytes[i + 2] == 0xFF.toByte()) {
                        jpegStart = i
                        break
                    }
                }

                if (jpegStart != -1) {
                    val opts = android.graphics.BitmapFactory.Options().apply {
                        inSampleSize = 2
                    }
                    val bmp = android.graphics.BitmapFactory.decodeByteArray(headerBytes, jpegStart, read - jpegStart, opts)
                    if (bmp != null) {
                        val fos = FileOutputStream(thumbFile)
                        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, fos)
                        fos.flush()
                        fos.close()
                        bmp.recycle()
                        promise.resolve("file://" + thumbFile.absolutePath)
                        return@Thread
                    }
                }

                promise.resolve(filePath)
            } catch (e: Exception) {
                promise.resolve(filePath)
            }
        }.start()
    }

    @ReactMethod
    fun writeFileBytes(filePath: String, base64Chunk: String, append: Boolean, promise: Promise) {
        try {
            val cleanPath = filePath.replace("file://", "")
            val file = File(cleanPath)
            file.parentFile?.mkdirs()
            val bytes = android.util.Base64.decode(base64Chunk, android.util.Base64.NO_WRAP)
            val fos = FileOutputStream(file, append)
            fos.write(bytes)
            fos.flush()
            fos.close()
            promise.resolve(file.length().toDouble())
        } catch (e: Exception) {
            promise.reject("WRITE_FILE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun copyExif(sourcePath: String, destPath: String, promise: Promise) {
        try {
            val cleanSrc = sourcePath.replace("file://", "")
            val cleanDest = destPath.replace("file://", "")
            val srcFile = File(cleanSrc)
            val destFile = File(cleanDest)
            if (!srcFile.exists() || !destFile.exists()) {
                promise.reject("EXIF_ERROR", "Source or destination file does not exist")
                return
            }

            val srcExif = androidx.exifinterface.media.ExifInterface(srcFile.absolutePath)
            val destExif = androidx.exifinterface.media.ExifInterface(destFile.absolutePath)

            val tags = arrayOf(
                androidx.exifinterface.media.ExifInterface.TAG_MAKE,
                androidx.exifinterface.media.ExifInterface.TAG_MODEL,
                androidx.exifinterface.media.ExifInterface.TAG_LENS_MAKE,
                androidx.exifinterface.media.ExifInterface.TAG_LENS_MODEL,
                androidx.exifinterface.media.ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
                androidx.exifinterface.media.ExifInterface.TAG_EXPOSURE_TIME,
                androidx.exifinterface.media.ExifInterface.TAG_F_NUMBER,
                androidx.exifinterface.media.ExifInterface.TAG_FOCAL_LENGTH,
                androidx.exifinterface.media.ExifInterface.TAG_DATETIME,
                androidx.exifinterface.media.ExifInterface.TAG_DATETIME_ORIGINAL,
                androidx.exifinterface.media.ExifInterface.TAG_DATETIME_DIGITIZED,
                androidx.exifinterface.media.ExifInterface.TAG_WHITE_BALANCE,
                androidx.exifinterface.media.ExifInterface.TAG_FLASH
            )

            for (tag in tags) {
                val value = srcExif.getAttribute(tag)
                if (value != null) {
                    destExif.setAttribute(tag, value)
                }
            }

            // Fix orientation to normal (1) for exported graded photo
            destExif.setAttribute(
                androidx.exifinterface.media.ExifInterface.TAG_ORIENTATION,
                androidx.exifinterface.media.ExifInterface.ORIENTATION_NORMAL.toString()
            )

            destExif.saveAttributes()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("EXIF_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun extractEmbeddedJpeg(filePath: String, promise: Promise) {
        Thread {
            try {
                val cleanPath = filePath.replace("file://", "")
                val srcFile = File(cleanPath)
                if (!srcFile.exists()) {
                    promise.reject("FILE_NOT_FOUND", "RAW file not found: $cleanPath")
                    return@Thread
                }

                val ext = srcFile.extension.uppercase()
                if (ext == "JPG" || ext == "JPEG") {
                    promise.resolve("file://" + srcFile.absolutePath)
                    return@Thread
                }

                val previewsDir = File(reactContext.filesDir, "previews")
                if (!previewsDir.exists()) previewsDir.mkdirs()
                val previewFile = File(previewsDir, "${srcFile.nameWithoutExtension}_preview.jpg")

                if (previewFile.exists() && previewFile.length() > 50000L) {
                    promise.resolve("file://" + previewFile.absolutePath)
                    return@Thread
                }

                val raf = RandomAccessFile(srcFile, "r")
                val fileLen = raf.length()

                var largestJpegOffset = -1L
                var largestJpegLength = 0L

                val scanLimit = Math.min(fileLen, 40L * 1024 * 1024)
                val chunkSize = 256 * 1024
                val buffer = ByteArray(chunkSize + 2)

                var pos = 0L
                var currentSoi = -1L

                while (pos < scanLimit) {
                    raf.seek(pos)
                    val read = raf.read(buffer, 0, chunkSize)
                    if (read <= 2) break

                    for (i in 0 until read - 2) {
                        val absPos = pos + i
                        if (buffer[i] == 0xFF.toByte() &&
                            buffer[i + 1] == 0xD8.toByte() &&
                            buffer[i + 2] == 0xFF.toByte()) {
                            currentSoi = absPos
                        } else if (currentSoi != -1L &&
                                   buffer[i] == 0xFF.toByte() &&
                                   buffer[i + 1] == 0xD9.toByte()) {
                            val candidateLen = (absPos + 2) - currentSoi
                            if (candidateLen > largestJpegLength && candidateLen > 64 * 1024) {
                                largestJpegOffset = currentSoi
                                largestJpegLength = candidateLen
                            }
                            currentSoi = -1L
                        }
                    }
                    pos += read - 2
                }

                if (largestJpegOffset != -1L && largestJpegLength > 64 * 1024) {
                    raf.seek(largestJpegOffset)
                    val fos = FileOutputStream(previewFile)
                    val copyBuf = ByteArray(64 * 1024)
                    var remaining = largestJpegLength
                    while (remaining > 0) {
                        val toRead = Math.min(copyBuf.size.toLong(), remaining).toInt()
                        val bytesRead = raf.read(copyBuf, 0, toRead)
                        if (bytesRead <= 0) break
                        fos.write(copyBuf, 0, bytesRead)
                        remaining -= bytesRead
                    }
                    fos.flush()
                    fos.close()
                    raf.close()
                    promise.resolve("file://" + previewFile.absolutePath)
                    return@Thread
                }

                raf.close()
                promise.reject("NO_PREVIEW_FOUND", "No valid embedded JPEG preview found in ${srcFile.name}")
            } catch (e: Exception) {
                promise.reject("EXTRACT_ERROR", e.message, e)
            }
        }.start()
    }

    @ReactMethod
    fun getFileSize(filePath: String, promise: Promise) {
        Thread {
            try {
                val cleanPath = filePath.replace("file://", "")
                val file = File(cleanPath)
                if (!file.exists() || !file.isFile) {
                    promise.reject("FILE_NOT_FOUND", "File not found: $cleanPath")
                    return@Thread
                }
                promise.resolve(file.length().toDouble())
            } catch (e: Exception) {
                promise.reject("FILE_SIZE_ERROR", e.message ?: "Failed to get file size", e)
            }
        }.start()
    }

    @ReactMethod
    fun getImageInfo(filePath: String, promise: Promise) {
        Thread {
            try {
                val cleanPath = filePath.replace("file://", "")
                val file = File(cleanPath)
                if (!file.exists() || !file.isFile) {
                    promise.reject("FILE_NOT_FOUND", "File not found: $cleanPath")
                    return@Thread
                }

                val exif = androidx.exifinterface.media.ExifInterface(file.absolutePath)

                var width = exif.getAttributeInt(androidx.exifinterface.media.ExifInterface.TAG_IMAGE_WIDTH, 0)
                var height = exif.getAttributeInt(androidx.exifinterface.media.ExifInterface.TAG_IMAGE_LENGTH, 0)

                if (width <= 0 || height <= 0) {
                    val opts = android.graphics.BitmapFactory.Options().apply {
                        inJustDecodeBounds = true
                    }
                    android.graphics.BitmapFactory.decodeFile(file.absolutePath, opts)
                    if (opts.outWidth > 0 && opts.outHeight > 0) {
                        width = opts.outWidth
                        height = opts.outHeight
                    }
                }

                val make = exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_MAKE) ?: ""
                val model = exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_MODEL) ?: ""
                val lensModel = exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_LENS_MODEL) ?: ""

                // Focal length
                val focalLengthDouble = exif.getAttributeDouble(androidx.exifinterface.media.ExifInterface.TAG_FOCAL_LENGTH, 0.0)
                val focalLength = if (focalLengthDouble > 0) "${focalLengthDouble.toInt()}mm" else (exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_FOCAL_LENGTH) ?: "")

                // Aperture / F-number as "f/1.8"
                val fNumberDouble = exif.getAttributeDouble(androidx.exifinterface.media.ExifInterface.TAG_F_NUMBER, 0.0)
                val aperture = if (fNumberDouble > 0) {
                    val formatted = if (fNumberDouble == fNumberDouble.toInt().toDouble()) "${fNumberDouble.toInt()}" else "$fNumberDouble"
                    "f/$formatted"
                } else {
                    val rawF = exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_F_NUMBER)
                    if (!rawF.isNullOrEmpty()) if (rawF.startsWith("f/")) rawF else "f/$rawF" else ""
                }

                // Shutter speed as "1/250" or "2s"
                val expTimeDouble = exif.getAttributeDouble(androidx.exifinterface.media.ExifInterface.TAG_EXPOSURE_TIME, 0.0)
                val shutterSpeed = if (expTimeDouble > 0) {
                    if (expTimeDouble < 1.0) {
                        val denom = Math.round(1.0 / expTimeDouble)
                        "1/$denom"
                    } else {
                        val sec = if (expTimeDouble == expTimeDouble.toInt().toDouble()) "${expTimeDouble.toInt()}" else "$expTimeDouble"
                        "${sec}s"
                    }
                } else {
                    exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_EXPOSURE_TIME) ?: ""
                }

                // ISO
                val iso = exif.getAttributeInt(
                    androidx.exifinterface.media.ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
                    exif.getAttributeInt(androidx.exifinterface.media.ExifInterface.TAG_ISO_SPEED_RATINGS, 0)
                )

                // Orientation
                val orientation = exif.getAttributeInt(
                    androidx.exifinterface.media.ExifInterface.TAG_ORIENTATION,
                    androidx.exifinterface.media.ExifInterface.ORIENTATION_NORMAL
                )

                // DateTimeOriginal to epoch milliseconds ("yyyy:MM:dd HH:mm:ss")
                var capturedAt: Double = 0.0
                val dateStr = exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_DATETIME_ORIGINAL)
                    ?: exif.getAttribute(androidx.exifinterface.media.ExifInterface.TAG_DATETIME)
                if (!dateStr.isNullOrEmpty()) {
                    try {
                        val sdf = java.text.SimpleDateFormat("yyyy:MM:dd HH:mm:ss", java.util.Locale.US)
                        val d = sdf.parse(dateStr)
                        if (d != null) {
                            capturedAt = d.time.toDouble()
                        }
                    } catch (ignored: Exception) {}
                }

                val exifMap = Arguments.createMap().apply {
                    putString("make", make)
                    putString("model", model)
                    putString("lens", lensModel)
                    putString("focalLength", focalLength)
                    putString("aperture", aperture)
                    putString("shutterSpeed", shutterSpeed)
                    putInt("iso", iso)
                    putInt("orientation", orientation)
                    if (capturedAt > 0) {
                        putDouble("capturedAt", capturedAt)
                    }
                }

                val result = Arguments.createMap().apply {
                    putInt("width", width)
                    putInt("height", height)
                    putMap("exif", exifMap)
                }
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("IMAGE_INFO_ERROR", e.message ?: "Failed to read image info", e)
            }
        }.start()
    }
}

