package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.CommitDetails
import com.anzhiyu.yuyucode.kit.model.FileDiff

/** Resolve renames from the same commit as the revision, even after switching files. */
suspend fun HostClient.commitFileDiff(projectPath: String, commit: CommitDetails, path: String): FileDiff {
    require(commit.oid.isNotBlank())
    val file = requireNotNull(commit.files.firstOrNull { it.path == path })
    return fileDiff(projectPath, file.path, file.oldPath, ref = commit.oid)
}
