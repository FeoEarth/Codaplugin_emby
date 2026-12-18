// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional Android experiment. Compile together with Coda Android's unmodified
// BoundedAudioRangeReader.kt. Use synthetic local media, never playback URLs.
package org.feoearth.coda

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.io.RandomAccessFile

// Decode a short sample after seeking in the unrestricted control.
private fun decode(extractor: MediaExtractor, format: MediaFormat): String {
    val decoder = MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(format)
        ?: return "no decoder"
    val codec = MediaCodec.createByCodecName(decoder)
    try {
        codec.configure(format, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        repeat(40) {
            val input = codec.dequeueInputBuffer(50000)
            if (input >= 0) {
                val bytes = extractor.readSampleData(requireNotNull(codec.getInputBuffer(input)), 0)
                if (bytes < 0) return "no sample"
                codec.queueInputBuffer(input, 0, bytes, extractor.sampleTime, 0)
                extractor.advance()
            }
            val out = codec.dequeueOutputBuffer(info, 50000)
            if (out >= 0) {
                val pcm = requireNotNull(codec.getOutputBuffer(out))
                val signal = (pcm.position() until pcm.limit()).any { pcm[it].toInt() != 0 }
                codec.releaseOutputBuffer(out, false)
                if (signal) return "decoder=$decoder pcmMs=${info.presentationTimeUs / 1000} bytes=${info.size}"
            }
        }
        return "no PCM signal"
    } finally {
        runCatching { codec.stop() }
        codec.release()
    }
}

private fun probe(file: File, prefixSize: Int) = RandomAccessFile(file, "r").use { input ->
    val prefix = ByteArray(minOf(prefixSize.toLong(), input.length()).toInt())
    input.readFully(prefix)
    val reader = BoundedAudioRangeReader(prefix, input.length(), System.nanoTime() + 6_000_000_000L) { start, end ->
        input.seek(start)
        ByteArray((end - start + 1L).toInt()).also(input::readFully)
    }
    val data = object : MediaDataSource() {
        override fun getSize() = input.length()
        override fun close() = Unit
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int) =
            reader.readAt(position, buffer, offset, size)
    }
    val extractor = MediaExtractor()
    val outcome = runCatching {
        if (prefixSize == 0) extractor.setDataSource(input.fd)
        else extractor.setDataSource(data)
        val index = (0 until extractor.trackCount).firstOrNull {
            extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
        } ?: return@runCatching "no audio"
        val format = extractor.getTrackFormat(index)
        val duration = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) / 1000 else 0
        val mime = format.getString(MediaFormat.KEY_MIME)
        val description = "mime=$mime durationMs=$duration"
        if (prefixSize != 0) return@runCatching description
        extractor.selectTrack(index)
        extractor.seekTo(87_000_000L, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
        val seek = extractor.sampleTime / 1000
        if (kotlin.math.abs(seek - 87000L) > 1000L) return@runCatching "$description seekMs=$seek seek failed"
        "$description seekMs=$seek ${decode(extractor, format)}"
    }.getOrElse { it.javaClass.simpleName }
    extractor.release()
    data.close()
    val method = if (prefixSize == 0) "file" else "prefix=$prefixSize reads=${reader.rangeRequests + 1}"
    println("${file.name} $method $outcome")
}

fun main(args: Array<String>) {
    println("Android API ${android.os.Build.VERSION.SDK_INT}")
    for (path in args) for (prefix in intArrayOf(4096, 102400, 0)) probe(File(path), prefix)
    // app_process tears down the runtime on return. Allow the platform's
    // asynchronous MediaCodec release handlers to finish first.
    android.os.SystemClock.sleep(3000)
}
