package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.HostFolderPath
import com.anzhiyu.yuyucode.kit.model.HostFolderPlatform
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

data class WorkflowFolderFile(val path: String, val name: String)

private fun String.isWorkflowFile() = endsWith(".yaml", true) || endsWith(".yml", true)

suspend fun HostClient.workflowFiles(path: String, system: String?): List<WorkflowFolderFile> {
    if (path.isWorkflowFile()) {
        return listOf(WorkflowFolderFile(path, path.substringAfterLast('/').substringAfterLast('\\')))
    }
    val platform = HostFolderPlatform.detect(system, path)
    val listing = completePath(HostFolderPath.listing(path, platform))
    val folder = listing.folder.ifBlank { path }
    val names = listing.entries.filter { entry ->
        entry.kind == "file" && entry.name.isWorkflowFile() &&
            entry.name.none { it == '/' || it == '\\' || it.isISOControl() }
    }.map { it.name }.distinct()
    val preferred = names.firstOrNull { it == "workflow.yaml" } ?: names.firstOrNull { it.equals("workflow.yaml", true) }
    val choices = preferred?.let { listOf(it) } ?: names.sortedWith(String.CASE_INSENSITIVE_ORDER)
    return choices.map { WorkflowFolderFile(HostFolderPath.join(folder, it), it) }
}

sealed interface WorkflowImport {
    data class Added(val entry: WorkflowEntry) : WorkflowImport
    data object TooLarge : WorkflowImport
    data object Unreadable : WorkflowImport
    data object Changed : WorkflowImport
}

suspend fun HostClient.importWorkflowFile(file: WorkflowFolderFile, current: () -> Boolean): WorkflowImport {
    if (!current()) return WorkflowImport.Changed
    val content = fsRead(file.path, asText = true)
    currentCoroutineContext().ensureActive()
    if (!current()) return WorkflowImport.Changed
    return when (content) {
        is FileContent.Text -> WorkflowImport.Added(addWorkflow(file.name, content.text))
        is FileContent.TooLarge -> WorkflowImport.TooLarge
        else -> WorkflowImport.Unreadable
    }
}
