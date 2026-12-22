package com.anzhiyu.yuyucode.kit.teamcrypto

// Inputs are verified histories, including the account at signing time.
// Recompute on either chain's advance. Never mutate the verified snapshots.
data class VerifiedCommit(
    val commit: TeamCommit,
    val hash: ByteArray,
    val account: ByteArray? = null,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is VerifiedCommit &&
                commit == other.commit &&
                hash.contentEquals(other.hash) &&
                ((account == null && other.account == null) ||
                    (account != null && other.account != null && account.contentEquals(other.account)))
            )

    override fun hashCode(): Int {
        var result = commit.hashCode()
        result = 31 * result + hash.contentHashCode()
        result = 31 * result + (account?.contentHashCode() ?: 0)
        return result
    }
}

data class EffectiveState(
    val marked: Set<Int>,
    val unconfirmed: Set<String>,
    val blocked: Set<String>,
    val review: Set<String>,
    val versions: Map<String, List<Long>>,
    val latest: Map<String, Long>,
    val pauseWrites: Boolean,
)

data class VersionSnapshot(
    val version: Long,
    val team: ChainHead,
    val project: ChainHead? = null,
)

data class PreviewSummary(
    val recovery: Int,
    val fingerprint: String? = null,
)

object TeamLocal {
    private data class RevocationPoint(val seq: Long, val limit: Long)

    fun effective(project: List<VerifiedCommit>, team: List<VerifiedCommit>): EffectiveState {
        val id = project.firstOrNull()?.commit?.project
        protocolCheck(id != null, ProtocolReason.CHAIN_CONFLICT)
        val projectId = id!!

        val revoked = LinkedHashMap<String, MutableList<RevocationPoint>>()
        for ((index, entry) in team.withIndex()) {
            val r = entry.commit
            protocolCheck(
                r.seq == index.toLong() &&
                    r.project == null &&
                    TeamSuite.equalConstantTime(r.team, project[0].commit.team) &&
                    TeamSuite.equalConstantTime(r.instance, project[0].commit.instance),
                ProtocolReason.CHAIN_CONFLICT,
            )
            val anchor = r.anchors.firstOrNull { TeamSuite.equalConstantTime(it.project, projectId) }
            if (anchor != null) {
                val anchorSeq = anchor.head.seq
                protocolCheck(
                    anchorSeq >= 0L && anchorSeq < project.size.toLong(),
                    ProtocolReason.SYNC_REQUIRED,
                )
                val row = project[anchorSeq.toInt()]
                protocolCheck(
                    TeamSuite.equalConstantTime(anchor.head.hash, row.hash),
                    ProtocolReason.CHAIN_CONFLICT,
                )
            }
            for (op in r.ops) {
                val target = when (op) {
                    is TeamOperation.MemberRemove -> op.account
                    is TeamOperation.DeviceRevoke -> op.device
                    else -> continue
                }
                val key = "${op.code}-${TeamSuite.hexEncode(target)}"
                revoked.getOrPut(key) { ArrayList() }.add(
                    RevocationPoint(seq = r.seq, limit = anchor?.head?.seq ?: -1L),
                )
            }
        }

        val members = LinkedHashSet<String>()
        val unconfirmed = LinkedHashSet<String>()
        val blocked = LinkedHashSet<String>()
        val marked = LinkedHashSet<Int>()
        val review = LinkedHashSet<String>()
        val versions = LinkedHashMap<String, List<Long>>()
        val latest = LinkedHashMap<String, Long>()

        for ((i, entry) in project.withIndex()) {
            val c = entry.commit
            protocolCheck(
                c.seq == i.toLong() &&
                    c.project != null &&
                    TeamSuite.equalConstantTime(c.project, projectId) &&
                    c.teamHead != null,
                ProtocolReason.CHAIN_CONFLICT,
            )
            val ref = c.teamHead!!.seq
            protocolCheck(ref >= 0L && ref < team.size.toLong(), ProtocolReason.SYNC_REQUIRED)
            val refRow = team[ref.toInt()]
            protocolCheck(
                TeamSuite.equalConstantTime(refRow.hash, c.teamHead.hash),
                ProtocolReason.CHAIN_CONFLICT,
            )
            fun affected(key: String): Boolean =
                revoked[key]?.any { r -> r.seq > ref && c.seq > r.limit } == true

            val accountHex = entry.account?.let(TeamSuite::hexEncode)
            val bad = affected("7-${TeamSuite.hexEncode(c.signer)}") ||
                (accountHex != null && (affected("3-$accountHex") || unconfirmed.contains(accountHex)))
            if (bad) marked.add(i)

            for (o in c.ops) {
                when (o) {
                    is TeamOperation.ProjectPublish -> {
                        val k = TeamChain.objectKey(o.type, o.objectId)
                        latest[k] = o.version
                        if (!bad) {
                            versions[k] = listOf(o.version)
                        } else if (o.type == 5) {
                            versions[k] = (versions[k] ?: emptyList()) + o.version
                        }
                    }
                    is TeamOperation.ProjectGenesis -> {
                        members.add(TeamSuite.hexEncode(o.creator))
                    }
                    is TeamOperation.ProjectRole -> {
                        val key = TeamSuite.hexEncode(o.account)
                        if (o.role == 1) {
                            if (bad || blocked.contains(key)) unconfirmed.add(key)
                        } else {
                            unconfirmed.remove(key)
                            if (bad) {
                                if (members.contains(key)) review.add(key) else blocked.add(key)
                            }
                        }
                        members.add(key)
                    }
                    is TeamOperation.ProjectRevokeMember -> {
                        val key = TeamSuite.hexEncode(o.account)
                        members.remove(key)
                        blocked.remove(key)
                        unconfirmed.remove(key)
                        if (bad) review.add(key)
                    }
                    else -> Unit
                }
            }
        }

        // In a verified history only an intermediate recovery batch ends in op 23.
        val recovering = project.lastOrNull()?.commit?.ops?.lastOrNull()?.code == 23
        return EffectiveState(
            marked = marked,
            unconfirmed = unconfirmed,
            blocked = blocked,
            review = review,
            versions = versions,
            latest = latest,
            pauseWrites = blocked.isNotEmpty() || recovering,
        )
    }

    // The caller must fetch and verify the latest version even when excluded.
    fun requiredVersions(selected: List<Long>, latest: Long): List<Long> =
        LinkedHashSet<Long>().apply {
            add(latest)
            addAll(selected)
        }.toList()

    fun mergeWithdrawals(selected: List<Long>, rows: Map<Long, List<CborValue>>): List<List<CborValue>> {
        val union = LinkedHashMap<String, List<CborValue>>()
        for (v in selected) {
            val entries = rows[v]
            protocolCheck(entries != null, ProtocolReason.INVALID_OBJECT)
            for (item in entries!!) {
                val row = TeamCbor.list(item, 5, 5)
                val key = "${TeamSuite.hexEncode(TeamCbor.bytes(row[0], 16))}/${TeamCbor.uint(row[1], 1, 2)}/${TeamCbor.uint(row[2], 1)}"
                if (!union.containsKey(key) || TeamCbor.uint(row[4], 1, 2) == 2L) {
                    union[key] = row
                }
            }
        }
        return union.values.toList()
    }

    fun checkVersion(before: VersionSnapshot, after: VersionSnapshot) {
        fun ordered(a: ChainHead, b: ChainHead): Boolean = a.seq < b.seq || TeamSuite.matches(a, b)
        protocolCheck(
            after.version >= before.version &&
                ordered(before.team, after.team) &&
                if (before.project != null) {
                    after.project != null && ordered(before.project, after.project)
                } else {
                    after.project == null
                },
            ProtocolReason.CHAIN_CONFLICT,
        )
    }

    // Compare only after verifying the chain with the approver as trust anchor.
    // A mismatch is an alarm. An unchanged preview still needs confirmation.
    fun confirmPreview(preview: PreviewSummary, actual: PreviewSummary, confirmed: Boolean) {
        protocolCheck(
            preview.recovery == actual.recovery && preview.fingerprint == actual.fingerprint,
            ProtocolReason.CHAIN_CONFLICT,
        )
        protocolCheck(confirmed, ProtocolReason.COMMIT_FORBIDDEN)
    }
}
