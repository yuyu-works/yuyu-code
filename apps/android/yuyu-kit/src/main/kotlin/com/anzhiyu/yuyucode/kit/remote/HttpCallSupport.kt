package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Executes an OkHttp [Request] asynchronously so coroutine cancellation immediately cancels the
 * underlying [Call], aborting stalled TCP/TLS handshakes and hung body reads instead of leaking
 * worker threads or holding single-flight locks until OkHttp's read timeout expires.
 */
internal suspend fun <T> OkHttpClient.executeCancellable(
    request: Request,
    readResponse: (Response) -> T,
): T {
    val call = newCall(request)
    val response = suspendCancellableCoroutine<Response> { cont ->
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) {
                        cont.resumeWithException(e)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    if (cont.isActive) {
                        cont.resume(response) { _, value, _ ->
                            value.close()
                        }
                    } else {
                        response.close()
                    }
                }
            },
        )
    }
    return withContext(Dispatchers.IO) {
        val handle = coroutineContext[Job]?.invokeOnCompletion { cause ->
            if (cause != null) {
                call.cancel()
            }
        }
        try {
            response.use(readResponse)
        } finally {
            handle?.dispose()
        }
    }
}
