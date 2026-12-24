package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The titles of one computer's artifacts, for links in a reply that have only an address. They are
 * read while such a link shows, once and again after each change, and those that were read stay when
 * the computer goes out of reach. Used on the main thread alone.
 */
internal class ArtifactTitles(
    private val scope: CoroutineScope,
    private val list: suspend () -> List<ArtifactSummary>,
) {
    private val _titles = MutableStateFlow<Map<String, String>>(emptyMap())

    /** Titles by the artifact's id. */
    val titles: StateFlow<Map<String, String>> = _titles.asStateFlow()

    /** How many links on screen need a title. */
    private var shown = 0

    /** Whether the last read began after the last change, and has not failed. */
    private var isCurrent = false
    private var reading: Job? = null

    fun show() {
        shown += 1
        if (!isCurrent) read()
    }

    fun hide() {
        shown -= 1
    }

    /** The computer connected, or said that its artifacts changed. */
    fun changed() {
        isCurrent = false
        if (shown > 0) read()
    }

    private fun read() {
        isCurrent = true
        reading?.cancel()
        reading = scope.launch {
            try {
                _titles.value = list().associate { it.id to it.title }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                isCurrent = false
            }
        }
    }
}
