package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateProbeResult
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceIdentityMismatchException
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** How the company server in use answered when it was last asked. */
internal sealed interface ServerReach {
    /** Not known yet, since it became the one in use or since the app came back. */
    data object Unknown : ServerReach
    data object Answered : ServerReach
    data object DeviceOffline : ServerReach
    data object Unreachable : ServerReach

    /** It answered, but with an error or something this app cannot read. */
    data object Failing : ServerReach

    /** Another installation answers at its address. */
    data object DifferentServer : ServerReach

    /** Its certificate is not the one the user trusted. */
    data object CertificateChanged : ServerReach

    /** Its certificate is out of date or belongs to another address. */
    data class BadCertificate(val certificate: CertificateInfo) : ServerReach
}

/** What is known of the company server in use. [isChecking] is a check someone waits on, not a silent repeat. */
internal data class CompanyServerWatch(
    val instanceKey: String? = null,
    val reach: ServerReach = ServerReach.Unknown,
    val isChecking: Boolean = false,
)

/**
 * Keeps in touch with the company server in use while the app is in front, so that its pages show how
 * it is and not how it was: whether it answers, and through [record] what it says about itself.
 * Failed checks are repeated less and less often. Everything runs on [scope]'s main thread.
 */
internal class CompanyServerMonitor(
    private val scope: CoroutineScope,
    private val isDeviceOnline: () -> Boolean,
    private val discover: suspend (ServerInstance) -> InstanceDiscoveryResult,
    private val probe: suspend (origin: String) -> CertificateProbeResult,
    /** Keeps an answer, and throws [InstanceIdentityMismatchException] for one of another installation. */
    private val record: suspend (ServerInstance, InstanceDiscoveryResult.Success) -> Unit,
    private val onCertificateChanged: (PendingCertificateChange) -> Unit,
    /** Makes up for a sign-in there that could not be renewed, now that the server answers. */
    private val renewSignIn: suspend (isAskedFor: Boolean) -> Unit,
    /** Asks about the sign-in there too, and says how long until the next look, or null for the usual time. */
    private val onAnswered: suspend () -> Long?,
    private val teams: TeamReads,
) {
    private val _watch = MutableStateFlow(CompanyServerWatch())
    val watch: StateFlow<CompanyServerWatch> = _watch.asStateFlow()

    private var instance: ServerInstance? = null
    private var isInFront = false
    private var job: Job? = null

    /** Starts over with [target], or stops when no company server is in use. */
    fun follow(target: ServerInstance?, hasJustAnswered: Boolean = false) {
        val sameServer = target != null && target.key == instance?.key
        instance = target
        if (!sameServer) {
            _watch.value = CompanyServerWatch(
                instanceKey = target?.key,
                reach = if (hasJustAnswered) ServerReach.Answered else ServerReach.Unknown,
            )
        }
        run()
    }

    fun setInFront(inFront: Boolean) {
        if (isInFront == inFront) return
        isInFront = inFront
        run()
    }

    /** Looks again now. One that [isAskedFor] by the user shows for long enough to be seen. */
    fun checkNow(isAskedFor: Boolean = false) = run(isAskedFor)

    /** Only this pull's own probe shares its team read. A retry after failure needs a fresh one. */
    suspend fun pullTeams() {
        if (instance != null) run(isAskedFor = true, pulling = true)
        teams.read()
    }

    private fun run(isAskedFor: Boolean = false, pulling: Boolean = false) {
        job?.cancel()
        val ready = isInFront && isDeviceOnline()
        teams.setActive(ready)
        val target = instance
        if (target == null || !ready) {
            _watch.update {
                // Hosted team reads pause too, but there is no company probe to report the outage or clear it.
                val reach = when {
                    isInFront && !ready -> ServerReach.DeviceOffline
                    target == null -> ServerReach.Unknown
                    else -> it.reach
                }
                it.copy(reach = reach, isChecking = false)
            }
            return
        }
        _watch.update { it.copy(isChecking = true) }
        job = scope.launch {
            var failures = 0
            var timed = false
            var isAsked = isAskedFor
            val shown = launch { if (isAskedFor) delay(SHOWN_AT_LEAST_MS) }
            while (true) {
                val reach = look(target)
                if (reach == ServerReach.Answered) renewSignIn(isAsked)
                val alreadyReading = isAsked && pulling
                isAsked = false
                shown.join()
                _watch.update { it.copy(reach = reach, isChecking = false) }
                if (reach == ServerReach.DeviceOffline) {
                    teams.setActive(false)
                    return@launch
                }
                if (reach == ServerReach.Answered) {
                    failures = 0
                    val pause = onAnswered() ?: USUAL_PAUSE_MS
                    val timedRead = timed
                    if (!alreadyReading) launch { teams.read(timedRead) }
                    timed = true
                    delay(pause.coerceIn(MIN_PAUSE_MS, USUAL_PAUSE_MS))
                } else {
                    delay(PAUSES_AFTER_FAILURE_MS[failures.coerceAtMost(PAUSES_AFTER_FAILURE_MS.lastIndex)])
                    failures++
                }
            }
        }
    }

    private suspend fun look(target: ServerInstance): ServerReach {
        if (!isDeviceOnline()) return ServerReach.DeviceOffline
        return when (val result = discover(target)) {
            is InstanceDiscoveryResult.Success -> try {
                record(target, result)
                ServerReach.Answered
            } catch (e: CancellationException) {
                throw e
            } catch (_: InstanceIdentityMismatchException) {
                ServerReach.DifferentServer
            } catch (_: Exception) {
                // Keeping its answer failed on this device, which says nothing against the server.
                ServerReach.Answered
            }
            is InstanceDiscoveryResult.CertificateChanged -> {
                onCertificateChanged(
                    PendingCertificateChange(
                        instanceKey = target.key,
                        origin = target.origin,
                        serverName = target.name,
                        previous = result.previous,
                        current = result.current,
                    ),
                )
                ServerReach.CertificateChanged
            }
            is InstanceDiscoveryResult.NetworkError -> refusedCertificate(target, result.cause) ?: ServerReach.Unreachable
            InstanceDiscoveryResult.RedirectRejected,
            is InstanceDiscoveryResult.HttpError,
            is InstanceDiscoveryResult.InvalidDocument,
            -> ServerReach.Failing
        }
    }

    /** The certificate behind [cause], when it is what stood in the way. */
    private suspend fun refusedCertificate(target: ServerInstance, cause: Throwable?): ServerReach? {
        val aboutCertificate = generateSequence(cause) { it.cause }.take(12)
            .any { it is SSLException || it is CertificateException }
        if (!aboutCertificate) return null
        val observed = (probe(target.origin) as? CertificateProbeResult.Observed)?.certificate ?: return null
        val now = System.currentTimeMillis()
        val isUsable = observed.hostnameMatches && now in observed.notBeforeMs..observed.notAfterMs
        return if (isUsable) null else ServerReach.BadCertificate(observed)
    }

    private companion object {
        const val SHOWN_AT_LEAST_MS = 600L
        const val MIN_PAUSE_MS = 1_000L
        const val USUAL_PAUSE_MS = 60_000L
        val PAUSES_AFTER_FAILURE_MS = longArrayOf(5_000L, 15_000L, 30_000L, 60_000L, 120_000L, 300_000L)
    }
}
