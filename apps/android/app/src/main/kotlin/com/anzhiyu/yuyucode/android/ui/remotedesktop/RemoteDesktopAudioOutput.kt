package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import com.anzhiyu.yuyucode.android.system.MediaAudioFocusController
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFocus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFocus.State
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioOutput
import com.anzhiyu.yuyucode.kit.model.remoteDesktopOpusConfig
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal class DesktopAudioFocus(private val context: Context) : RemoteDesktopAudioFocus {
    private var owner: MediaAudioFocusController? = null

    override fun request(change: (State) -> Unit): State {
        lateinit var focus: MediaAudioFocusController
        focus = MediaAudioFocusController(
            context, isVideo = false, supportsDucking = true, mixWithMusic = true,
            onPause = { if (focus.awaitingFocus) change(State.WAITING) },
            onResume = { change(State.GRANTED) },
            onAbandoned = { change(State.LOST) },
        )
        owner = focus
        return when {
            focus.requestStart() -> State.GRANTED
            focus.awaitingFocus -> State.WAITING
            else -> State.LOST
        }
    }

    override fun release() {
        val previous = owner
        owner = null
        previous?.release()
    }
}

/** A single IO coroutine owns the codec and track, including reset and release. */
internal class AndroidDesktopAudioOutput private constructor(
    private val codec: MediaCodec,
    private val track: AudioTrack,
    private val job: Job,
) : RemoteDesktopAudioOutput {
    private val info = MediaCodec.BufferInfo()
    private var ptsUs = 0L

    override fun decode(payload: ByteArray): ShortArray {
        job.ensureActive()
        val input = codec.dequeueInputBuffer(10_000)
        check(input >= 0)
        checkNotNull(codec.getInputBuffer(input)).apply {
            clear()
            put(payload)
        }
        codec.queueInputBuffer(input, 0, payload.size, ptsUs, 0)
        ptsUs += 20_000L
        repeat(12) {
            job.ensureActive()
            val index = codec.dequeueOutputBuffer(info, 5_000)
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                val format = codec.outputFormat
                check(format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) == 2)
                check(format.getInteger(MediaFormat.KEY_SAMPLE_RATE) == RATE)
                if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                    check(format.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_16BIT)
                }
            } else if (index >= 0) {
                try {
                    if (info.size == 0 || info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) return@repeat
                    check(info.size == FRAME_BYTES)
                    val data = checkNotNull(codec.getOutputBuffer(index)).order(ByteOrder.nativeOrder())
                    data.position(info.offset)
                    data.limit(info.offset + info.size)
                    return ShortArray(FRAME_BYTES / 2).also { data.asShortBuffer().get(it) }
                } finally {
                    codec.releaseOutputBuffer(index, false)
                }
            }
        }
        error("Opus decoder did not return a frame")
    }

    override fun play(samples: ShortArray) {
        job.ensureActive()
        if (track.playState != AudioTrack.PLAYSTATE_PLAYING) track.play()
        var offset = 0
        var stalls = 0
        while (offset < samples.size) {
            job.ensureActive()
            val wrote = track.write(samples, offset, samples.size - offset, AudioTrack.WRITE_NON_BLOCKING)
            check(wrote >= 0)
            if (wrote == 0) {
                check(++stalls < 50)
                Thread.sleep(2)
            }
            offset += wrote
        }
    }

    override fun reset() {
        if (ptsUs == 0L) return
        track.pause()
        track.flush()
        codec.flush()
        ptsUs = 0L
    }

    override fun close() {
        runCatching { track.pause() }
        runCatching { track.flush() }
        runCatching { track.release() }
        runCatching { codec.stop() }
        runCatching { codec.release() }
    }

    companion object {
        private const val RATE = 48000
        private const val FRAME_BYTES = 960 * 2 * 2

        private fun opusFormat() = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, RATE, 2).apply {
            remoteDesktopOpusConfig().forEachIndexed { index, bytes ->
                setByteBuffer("csd-$index", ByteBuffer.wrap(bytes))
            }
        }

        fun decoderName(): String? = runCatching {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(opusFormat())
        }.getOrNull()

        fun open(name: String, job: Job): AndroidDesktopAudioOutput {
            val codec = MediaCodec.createByCodecName(name)
            try {
                codec.configure(opusFormat(), null, null, 0)
                codec.start()
                job.ensureActive()
                val minimum = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
                check(minimum > 0)
                val track = AudioTrack.Builder()
                    .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setBufferSizeInBytes(maxOf(minimum, 2 * FRAME_BYTES))
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
                if (track.state != AudioTrack.STATE_INITIALIZED) {
                    track.release()
                    error("Audio output unavailable")
                }
                return AndroidDesktopAudioOutput(codec, track, job)
            } catch (failure: Exception) {
                runCatching { codec.stop() }
                runCatching { codec.release() }
                throw failure
            }
        }
    }
}
