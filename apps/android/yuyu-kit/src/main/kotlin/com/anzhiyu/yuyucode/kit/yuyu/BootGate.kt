package com.anzhiyu.yuyucode.kit.yuyu

/**
 * Decides whether the cold-launch boot screen stays up or gives way, and which real step it shows.
 *
 * The screen never holds the app back: it gives way as soon as a page of the app can draw (Home
 * with lists, Welcome, the lock or a page opened from a notification or link), when every computer
 * has already failed, after [LIMIT_MS], or once the app has left the foreground. Once it gave way
 * it never comes back. The iOS app's `BootGate` decides the same way.
 */
class BootGate {
    enum class Link {
        /** The app has not started dialing this computer yet. */
        WAITING,

        /** Connecting or reconnecting. */
        CONNECTING,
        CONNECTED,

        /** Unreachable, offline or closed: Home shows that state. */
        FAILED,
    }

    /** One computer; [loaded] when its lists are on screen, from this device's cache or the computer. */
    data class Host(val name: String, val link: Link, val loaded: Boolean = false)

    data class Input(
        val elapsedMs: Long,
        /** Welcome, the lock, pairing, a page opened from outside or any other page that is not Home. */
        val otherPage: Boolean = false,
        val foreground: Boolean = true,
        val hosts: List<Host>,
    )

    sealed class Step(
        /** Where the bar stands at this step. */
        val progress: Float,
    ) {
        data object Finding : Step(0.3f)
        data class Connecting(val name: String) : Step(0.52f)
        data object Loading : Step(0.8f)
    }

    sealed class Decision {
        data class Show(val step: Step) : Decision()
        data object Yield : Decision()
    }

    var yielded: Boolean = false
        private set

    /** Reads the latest input; a [Decision.Yield] sticks. */
    fun update(input: Input): Decision {
        if (yielded) return Decision.Yield
        val decision = decide(input)
        if (decision == Decision.Yield) yielded = true
        return decision
    }

    companion object {
        /** How long the screen may stay up at most. */
        const val LIMIT_MS = 3_000L

        /** How long the bar and the line wait before they show. */
        const val DETAIL_DELAY_MS = 400L

        fun showsDetail(elapsedMs: Long): Boolean = elapsedMs >= DETAIL_DELAY_MS

        fun decide(input: Input): Decision {
            if (input.elapsedMs >= LIMIT_MS || !input.foreground || input.otherPage) return Decision.Yield
            val hosts = input.hosts
            if (hosts.isEmpty() || hosts.any { it.loaded }) return Decision.Yield
            if (hosts.any { it.link == Link.CONNECTED }) return Decision.Show(Step.Loading)
            val connecting = hosts.filter { it.link == Link.CONNECTING }
            val waiting = hosts.any { it.link == Link.WAITING }
            if (connecting.isEmpty() && !waiting) return Decision.Yield
            // Several computers dialed at once: which one answers is not known yet.
            if (connecting.size == 1 && !waiting) return Decision.Show(Step.Connecting(connecting[0].name))
            return Decision.Show(Step.Finding)
        }
    }
}
