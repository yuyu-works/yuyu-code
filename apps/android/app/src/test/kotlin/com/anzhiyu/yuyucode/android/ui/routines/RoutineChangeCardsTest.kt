package com.anzhiyu.yuyucode.android.ui.routines

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.android.ui.requests.RegisterRequestFold
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.kit.model.RoutineChangeEntry
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class RoutineChangeCardsTest {

    private lateinit var savedLocale: String

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
    }

    @Test
    fun `readRoots always produces a warning row listing all folders and marking hidden chars`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = RoutineChangeEntry(
            id = "rc-1",
            action = RoutineChangeEntry.Action.CREATE,
            routine = RoutineChangeEntry.CardFields(
                name = "Check\u202Edocs",
                prompt = "Inspect",
                readRoots = listOf("/Users/alice/secrets", "/opt/corp/\u202Eprod"),
            ),
        )

        val rows = buildRoutineChangeRows(
            entry = entry,
            resolveProjectName = { it },
            resolveAgentName = { it },
            isChinese = true,
        )
        val nameRow = rows.first { it.field == RoutineChangeField.NAME }
        assertTrue(nameRow.to.contains("[U+202E]"), nameRow.to)

        val readRootsRow = rows.firstOrNull { it.field == RoutineChangeField.READ_ROOTS }
        assertNotNull(readRootsRow, "Routine with readRoots must always have a READ_ROOTS row")
        assertTrue(readRootsRow!!.danger, "READ_ROOTS row must be marked danger/warning")
        assertTrue(readRootsRow.to.contains("/Users/alice/secrets"), readRootsRow.to)
        assertTrue(readRootsRow.to.contains("/opt/corp/[U+202E]prod"), readRootsRow.to)
        assertEquals("额外可读文件夹", routineChangeFieldLabel(RoutineChangeField.READ_ROOTS))
    }

    @Test
    fun `hold outside shows outside-message label in Chinese and English`() {
        val outsideEntry = RoutineChangeEntry(
            id = "rc-2",
            action = RoutineChangeEntry.Action.CREATE,
            routine = RoutineChangeEntry.CardFields(name = "Outside"),
            hold = RoutineChangeEntry.Hold(outside = true, level = "read"),
        )
        val ownerEntry = RoutineChangeEntry(
            id = "rc-3",
            action = RoutineChangeEntry.Action.CREATE,
            routine = RoutineChangeEntry.CardFields(name = "Owner"),
            hold = RoutineChangeEntry.Hold(outside = false, level = "write"),
        )

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("来自外面的消息", routineChangeOutsideLabel(outsideEntry))
        assertNull(routineChangeOutsideLabel(ownerEntry))

        YuyuStrings.currentLocale = "en"
        assertEquals("From an outside message", routineChangeOutsideLabel(outsideEntry))
    }

    @Test
    fun `folded or visually cut routine prompt blocks confirm until expanded while decline never blocks`() = runTest {
        var now = 1_000L
        val folds = RequestFolds(clockMs = { now })
        var promptExpanded by mutableStateOf(false)
        var promptCut by mutableStateOf(true) // e.g. Chinese single line < 120 chars overflowing 3 lines

        withComposition(
            content = {
                RequestFoldsScope(folds) {
                    RegisterRequestFold(folded = promptCut && !promptExpanded) { promptExpanded = true }
                }
            },
        ) { pumpFrame ->
            assertTrue(folds.any)
            assertFalse(folds.interceptAllow(allows = false), "Declining routine change must never be blocked")
            assertTrue(folds.interceptAllow(allows = true), "First Confirm must expand prompt instead of confirming")
            pumpFrame()
            assertTrue(promptExpanded)
            assertFalse(folds.any)
            now += ANSWER_PAUSE_MS
            assertFalse(folds.interceptAllow(allows = true), "Second Confirm proceeds once prompt is expanded")
        }

        val src = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/routines/RoutineChangeCards.kt").readText()
        val detailed = src.substringAfter("private fun RoutineChangeDetailedBody(")
            .substringBefore("private fun RoutineChangeFactRow(")
        assertTrue("RegisterRequestFold(" in detailed)
        assertTrue("promptCut" in detailed)
        val promptRow = src.substringAfter("private fun RoutineChangePromptRow(")
        assertTrue("hasVisualOverflow" in promptRow)
        assertTrue("visibleRequestText(" in promptRow)
    }

    @Test
    fun `compact routine card surfaces Full access permission mode and updates`() {
        YuyuStrings.currentLocale = "zh-CN"

        val createFull = RoutineChangeEntry(
            id = "rc-compact-full",
            action = RoutineChangeEntry.Action.CREATE,
            routine = RoutineChangeEntry.CardFields(
                name = "Nightly fix",
                prompt = "Fix build",
                permissionMode = RoutineChangeEntry.PermissionMode.FullAccess,
            ),
        )
        val fullRow = routineChangeCompactPermissionModeRow(createFull)
        assertNotNull(fullRow)
        assertEquals(RoutineChangeField.PERMISSION_MODE, fullRow!!.field)
        assertNull(fullRow.from)
        assertEquals(YuyuStrings.t("Full access"), fullRow.to)
        assertTrue(fullRow.danger)

        val updateToFull = RoutineChangeEntry(
            id = "rc-compact-update",
            action = RoutineChangeEntry.Action.UPDATE,
            routine = RoutineChangeEntry.CardFields(
                name = "Nightly fix",
                permissionMode = RoutineChangeEntry.PermissionMode.FullAccess,
            ),
            before = RoutineChangeEntry.CardFields(
                name = "Nightly fix",
                permissionMode = RoutineChangeEntry.PermissionMode.Ask,
            ),
        )
        val updateRow = routineChangeCompactPermissionModeRow(updateToFull)
        assertNotNull(updateRow)
        assertEquals(YuyuStrings.t("Ask (permission)"), updateRow!!.from)
        assertEquals(YuyuStrings.t("Full access"), updateRow.to)
        assertTrue(updateRow.danger)

        val defaultCreate = RoutineChangeEntry(
            id = "rc-compact-default",
            action = RoutineChangeEntry.Action.CREATE,
            routine = RoutineChangeEntry.CardFields(name = "Safe check", permissionMode = null),
        )
        assertNull(routineChangeCompactPermissionModeRow(defaultCreate))

        val deleteFull = createFull.copy(action = RoutineChangeEntry.Action.DELETE)
        assertNull(routineChangeCompactPermissionModeRow(deleteFull))

        val src = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/routines/RoutineChangeCards.kt").readText()
        val compactFn = src
            .substringAfter("private fun RoutineChangeCompactSummary(")
            .substringBefore("private fun RoutineChangeDetailedBody(")
        assertTrue("routineChangeCompactPermissionModeRow(" in compactFn)
        assertTrue("RoutineChangeFactRow(" in compactFn)
    }

    @Test
    fun `detailed routine card does not clip settings inside a 260dp box and button reflects folded state`() = runTest {
        YuyuStrings.currentLocale = "zh-CN"

        val src = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/routines/RoutineChangeCards.kt").readText()
        val detailedFn = src
            .substringAfter("private fun RoutineChangeDetailedBody(")
            .substringBefore("private fun RoutineChangeFactRow(")
        assertFalse("260.dp" in detailedFn, "Detailed body must not clip schedule/permission rows in a 260dp scroll box")
        assertFalse("verticalScroll(" in detailedFn, "Detailed body must let all setting rows render above action buttons")

        // When any fold is still closed, the primary button says Show all instead of Create/Change/Run.
        var now = 1_000L
        val folds = RequestFolds(clockMs = { now })
        var expanded by mutableStateOf(false)
        withComposition(
            content = {
                RequestFoldsScope(folds) {
                    RegisterRequestFold(folded = !expanded) { expanded = true }
                }
            },
        ) { pumpFrame ->
            assertTrue(folds.any)
            assertEquals(YuyuStrings.t("Show all"), routineChangeConfirmLabel(RoutineChangeEntry.Action.CREATE, folds.any))
            assertEquals(YuyuStrings.t("Show all"), routineChangeConfirmLabel(RoutineChangeEntry.Action.UPDATE, folds.any))
            assertEquals(YuyuStrings.t("Show all"), routineChangeConfirmLabel(RoutineChangeEntry.Action.RUN, folds.any))

            assertTrue(folds.interceptAllow(allows = true))
            pumpFrame()
            assertFalse(folds.any)
            assertEquals(YuyuStrings.t("Create"), routineChangeConfirmLabel(RoutineChangeEntry.Action.CREATE, folds.any))
            assertEquals(YuyuStrings.t("Change"), routineChangeConfirmLabel(RoutineChangeEntry.Action.UPDATE, folds.any))
            assertEquals(YuyuStrings.t("Run"), routineChangeConfirmLabel(RoutineChangeEntry.Action.RUN, folds.any))
            now += ANSWER_PAUSE_MS
            assertFalse(folds.interceptAllow(allows = true))
        }
    }

    @Test
    fun `formatRoutinePermissionMode uses Ask each time for ask`() {
        YuyuStrings.currentLocale = "en"
        assertEquals("Ask each time", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.Ask))
        assertEquals("Accept edits", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.AcceptEdits))
        assertEquals("Auto", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.Auto))
        assertEquals("Full access", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.FullAccess))
        assertEquals("custom-mode", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.Other("custom-mode")))

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("每次询问", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.Ask))
        assertEquals("接受编辑", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.AcceptEdits))
        assertEquals("自动", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.Auto))
        assertEquals("完全访问", formatRoutinePermissionMode(RoutineChangeEntry.PermissionMode.FullAccess))
    }
}
