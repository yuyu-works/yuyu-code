package com.anzhiyu.yuyucode.kit.model

fun List<AgentStatus>.toolsAgents(): List<AgentStatus> =
    filter { it.canStart && it.registered != false && it.id.isNotBlank() }
        .distinctBy { it.id }.groupBy { it.harnessId ?: it.id }.values.flatten()
