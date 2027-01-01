package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary

class StoppedWorkflowBannerStoreTest {
    private class InMemoryBackend : StoppedWorkflowBannerBackend {
        private var stored: Set<String> = emptySet()
        override fun readDismissedKeys(): Set<String> = stored.toSet()
        override fun writeDismissedKeys(keys: Set<String>) {
            stored = keys.toSet()
        }
    }

    private fun task(
        id: String,
        status: TaskStatus,
        updatedAt: Double = 2_000.0,
        endedAt: Double? = null,
    ) = TaskSummary(
        id = id,
        projectPath = "/work/app",
        title = "Ship feature",
        workflowId = "wf-1",
        workflowName = "Feature flow",
        status = status,
        createdAt = 1_000.0,
        updatedAt = updatedAt,
        endedAt = endedAt,
    )

    @Test
    fun `stopped task dismissal persists across app restarts and resets once the task runs again`() {
        val backend = InMemoryBackend()
        val storeBeforeRestart = StoppedWorkflowBannerStore(backend)

        assertFalse(storeBeforeRestart.isDismissed("host-a", "task-1"))
        storeBeforeRestart.dismiss("host-a", "task-1")
        assertTrue(storeBeforeRestart.isDismissed("host-a", "task-1"))
        // Scoped per computer and task
        assertFalse(storeBeforeRestart.isDismissed("host-b", "task-1"))
        assertFalse(storeBeforeRestart.isDismissed("host-a", "task-2"))

        // Simulate app restart with a fresh store reading the same persisted backend.
        val storeAfterRestart = StoppedWorkflowBannerStore(backend)
        assertTrue(storeAfterRestart.isDismissed("host-a", "task-1"))

        // Staying cancelled keeps the dismissal intact.
        storeAfterRestart.onTaskChanged("host-a", task("task-1", TaskStatus.CANCELLED))
        assertTrue(storeAfterRestart.isDismissed("host-a", "task-1"))

        // Once the task runs again, forget the dismissal so a later stop shows the card again.
        storeAfterRestart.onTaskChanged("host-a", task("task-1", TaskStatus.RUNNING))
        assertFalse(storeAfterRestart.isDismissed("host-a", "task-1"))

        // Persisted state also reflects the reset after another restart.
        val storeAfterSecondRestart = StoppedWorkflowBannerStore(backend)
        assertFalse(storeAfterSecondRestart.isDismissed("host-a", "task-1"))

        // Stopped again later -> card shows (not dismissed).
        storeAfterSecondRestart.onTaskChanged("host-a", task("task-1", TaskStatus.CANCELLED))
        assertFalse(storeAfterSecondRestart.isDismissed("host-a", "task-1"))
    }

    @Test
    fun `reconcileHostTasks forgets dismissed stopped task when live tasks list reports it running`() {
        val backend = InMemoryBackend()
        val store = StoppedWorkflowBannerStore(backend)
        store.dismiss("host-a", "task-1")
        store.dismiss("host-a", "task-2")

        store.reconcileHostTasks(
            hostId = "host-a",
            liveTasks = mapOf(
                "task-1" to task("task-1", TaskStatus.RUNNING),
                "task-2" to task("task-2", TaskStatus.CANCELLED),
            ),
        )

        assertFalse(store.isDismissed("host-a", "task-1"))
        assertTrue(store.isDismissed("host-a", "task-2"))

        // Survives restart cleanly
        val restarted = StoppedWorkflowBannerStore(backend)
        assertFalse(restarted.isDismissed("host-a", "task-1"))
        assertTrue(restarted.isDismissed("host-a", "task-2"))
    }

    @Test
    fun `banner stays hidden for the same stop and reappears when rerun and stopped offline`() {
        val backend = InMemoryBackend()
        val store = StoppedWorkflowBannerStore(backend)
        val firstStop = task("task-1", TaskStatus.CANCELLED, updatedAt = 2_000.0, endedAt = 2_000.0)
        store.dismiss("host-a", firstStop)
        assertTrue(store.isDismissed("host-a", firstStop))

        // Renaming or pinning without a new stop keeps the same endedAt and stays dismissed.
        val sameStopUpdated = firstStop.copy(updatedAt = 3_000.0)
        assertTrue(store.isDismissed("host-a", sameStopUpdated))
        store.onTaskChanged("host-a", sameStopUpdated)
        assertTrue(store.isDismissed("host-a", sameStopUpdated))

        // Task resumed and stopped again while this phone was offline (never observed RUNNING).
        val secondStop = task("task-1", TaskStatus.CANCELLED, updatedAt = 5_000.0, endedAt = 5_000.0)
        assertFalse(store.isDismissed("host-a", secondStop))
        store.reconcileHostTasks("host-a", mapOf("task-1" to secondStop))
        assertFalse(store.isDismissed("host-a", secondStop))
        assertFalse(StoppedWorkflowBannerStore(backend).isDismissed("host-a", secondStop))

        // Older hosts without endedAt fall back to updatedAt.
        val noEndedFirst = task("task-2", TaskStatus.CANCELLED, updatedAt = 4_000.0, endedAt = null)
        store.dismiss("host-a", noEndedFirst)
        assertTrue(store.isDismissed("host-a", noEndedFirst))
        val noEndedSecond = task("task-2", TaskStatus.CANCELLED, updatedAt = 7_000.0, endedAt = null)
        assertFalse(store.isDismissed("host-a", noEndedSecond))
    }

    @Test
    fun `legacy unstamped dismissals keep the current stop hidden after upgrade and reappear on a later stop`() {
        val backend = InMemoryBackend().apply {
            writeDismissedKeys(setOf(StoppedWorkflowBannerStore.key("host-a", "task-1")))
        }
        val store = StoppedWorkflowBannerStore(backend)
        val currentStop = task("task-1", TaskStatus.CANCELLED, updatedAt = 2_000.0, endedAt = 2_000.0)

        // Before and after live sync, the upgraded dismissal hides the current stop.
        assertTrue(store.isDismissed("host-a", currentStop))
        store.reconcileHostTasks("host-a", mapOf("task-1" to currentStop))
        assertTrue(store.isDismissed("host-a", currentStop))

        // Restarting keeps the migrated stop timestamp, so a later offline stop reappears.
        val restarted = StoppedWorkflowBannerStore(backend)
        assertTrue(restarted.isDismissed("host-a", currentStop))
        val laterStop = task("task-1", TaskStatus.CANCELLED, updatedAt = 6_000.0, endedAt = 6_000.0)
        assertFalse(restarted.isDismissed("host-a", laterStop))
        restarted.onTaskChanged("host-a", laterStop)
        assertFalse(restarted.isDismissed("host-a", laterStop))
    }
}
