package com.anzhiyu.yuyucode.kit.teamcrypto

const val MAX_OPS_PER_COMMIT: Int = 64
const val MAX_EVENTS_PER_COMMIT: Int = 64

data class ProjectAnchor(
    val project: ByteArray,
    val head: ChainHead,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is ProjectAnchor && project.contentEquals(other.project) && head == other.head)

    override fun hashCode(): Int = 31 * project.contentHashCode() + head.hashCode()
}

sealed class TeamOperation(val code: Int) {
    data class TeamGenesis(
        val mode: Int,
        val recovery: Int,
        val owner: ByteArray,
    ) : TeamOperation(1) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is TeamGenesis && mode == other.mode && recovery == other.recovery && owner.contentEquals(other.owner))

        override fun hashCode(): Int = 31 * (31 * mode + recovery) + owner.contentHashCode()
    }

    data class MemberAdd(val account: ByteArray) : TeamOperation(2) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is MemberAdd && account.contentEquals(other.account))

        override fun hashCode(): Int = account.contentHashCode()
    }

    data class MemberRemove(val account: ByteArray, val reason: Int) : TeamOperation(3) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is MemberRemove && account.contentEquals(other.account) && reason == other.reason)

        override fun hashCode(): Int = 31 * account.contentHashCode() + reason
    }

    data class RoleChange(val account: ByteArray, val role: Int) : TeamOperation(4) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is RoleChange && account.contentEquals(other.account) && role == other.role)

        override fun hashCode(): Int = 31 * account.contentHashCode() + role
    }

    data class OwnerTransfer(
        val newOwner: ByteArray,
        val acceptDevice: ByteArray,
        val acceptSignature: ByteArray,
    ) : TeamOperation(5) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is OwnerTransfer &&
                    newOwner.contentEquals(other.newOwner) &&
                    acceptDevice.contentEquals(other.acceptDevice) &&
                    acceptSignature.contentEquals(other.acceptSignature)
                )

        override fun hashCode(): Int {
            var result = newOwner.contentHashCode()
            result = 31 * result + acceptDevice.contentHashCode()
            result = 31 * result + acceptSignature.contentHashCode()
            return result
        }
    }

    data class DeviceAdd(
        val kind: Int,
        val method: Int,
        val keys: DeviceKeys,
        val account: ByteArray?,
        val request: ByteArray?,
    ) : TeamOperation(6) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is DeviceAdd &&
                    kind == other.kind &&
                    method == other.method &&
                    keys == other.keys &&
                    ((account == null && other.account == null) ||
                        (account != null && other.account != null && account.contentEquals(other.account))) &&
                    ((request == null && other.request == null) ||
                        (request != null && other.request != null && request.contentEquals(other.request)))
                )

        override fun hashCode(): Int {
            var result = kind
            result = 31 * result + method
            result = 31 * result + keys.hashCode()
            result = 31 * result + (account?.contentHashCode() ?: 0)
            result = 31 * result + (request?.contentHashCode() ?: 0)
            return result
        }
    }

    data class DeviceRevoke(val device: ByteArray, val reason: Int) : TeamOperation(7) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is DeviceRevoke && device.contentEquals(other.device) && reason == other.reason)

        override fun hashCode(): Int = 31 * device.contentHashCode() + reason
    }

    data class TeamRotate(
        val epoch: Long,
        val check: ByteArray,
        val recipients: ByteArray,
    ) : TeamOperation(8) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is TeamRotate &&
                    epoch == other.epoch &&
                    check.contentEquals(other.check) &&
                    recipients.contentEquals(other.recipients)
                )

        override fun hashCode(): Int {
            var result = epoch.hashCode()
            result = 31 * result + check.contentHashCode()
            result = 31 * result + recipients.contentHashCode()
            return result
        }
    }

    data class TeamPublish(
        val type: Int,
        val objectId: ByteArray,
        val version: Long,
        val digest: ByteArray,
    ) : TeamOperation(9) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is TeamPublish &&
                    type == other.type &&
                    objectId.contentEquals(other.objectId) &&
                    version == other.version &&
                    digest.contentEquals(other.digest)
                )

        override fun hashCode(): Int {
            var result = type
            result = 31 * result + objectId.contentHashCode()
            result = 31 * result + version.hashCode()
            result = 31 * result + digest.contentHashCode()
            return result
        }
    }

    data class ProjectGenesis(val creator: ByteArray) : TeamOperation(21) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is ProjectGenesis && creator.contentEquals(other.creator))

        override fun hashCode(): Int = creator.contentHashCode()
    }

    data class ProjectRole(val account: ByteArray, val role: Int) : TeamOperation(22) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is ProjectRole && account.contentEquals(other.account) && role == other.role)

        override fun hashCode(): Int = 31 * account.contentHashCode() + role
    }

    data class ProjectRevokeMember(val account: ByteArray, val reason: Int) : TeamOperation(23) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is ProjectRevokeMember && account.contentEquals(other.account) && reason == other.reason)

        override fun hashCode(): Int = 31 * account.contentHashCode() + reason
    }

    data class ProjectRecoveryAdd(val keys: DeviceKeys, val custodian: ByteArray) : TeamOperation(24) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is ProjectRecoveryAdd && keys == other.keys && custodian.contentEquals(other.custodian))

        override fun hashCode(): Int = 31 * keys.hashCode() + custodian.contentHashCode()
    }

    data class ProjectRecoveryRevoke(val device: ByteArray) : TeamOperation(25) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is ProjectRecoveryRevoke && device.contentEquals(other.device))

        override fun hashCode(): Int = device.contentHashCode()
    }

    data class ProjectRotate(
        val epoch: Long,
        val check: ByteArray,
        val recipients: ByteArray,
    ) : TeamOperation(27) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is ProjectRotate &&
                    epoch == other.epoch &&
                    check.contentEquals(other.check) &&
                    recipients.contentEquals(other.recipients)
                )

        override fun hashCode(): Int {
            var result = epoch.hashCode()
            result = 31 * result + check.contentHashCode()
            result = 31 * result + recipients.contentHashCode()
            return result
        }
    }

    data class ProjectPublish(
        val type: Int,
        val objectId: ByteArray,
        val version: Long,
        val digest: ByteArray,
    ) : TeamOperation(28) {
        override fun equals(other: Any?): Boolean =
            this === other || (
                other is ProjectPublish &&
                    type == other.type &&
                    objectId.contentEquals(other.objectId) &&
                    version == other.version &&
                    digest.contentEquals(other.digest)
                )

        override fun hashCode(): Int {
            var result = type
            result = 31 * result + objectId.contentHashCode()
            result = 31 * result + version.hashCode()
            result = 31 * result + digest.contentHashCode()
            return result
        }
    }
}

data class TeamCommit(
    val instance: ByteArray,
    val team: ByteArray,
    val project: ByteArray?,
    val seq: Long,
    val previous: ByteArray?,
    val signer: ByteArray,
    val ops: List<TeamOperation>,
    val teamHead: ChainHead?,
    val events: List<ByteArray>,
    val time: Long,
    val anchors: List<ProjectAnchor>,
) {
    fun scope(): Scope = Scope(instance, team, project)

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is TeamCommit &&
                instance.contentEquals(other.instance) &&
                team.contentEquals(other.team) &&
                ((project == null && other.project == null) ||
                    (project != null && other.project != null && project.contentEquals(other.project))) &&
                seq == other.seq &&
                ((previous == null && other.previous == null) ||
                    (previous != null && other.previous != null && previous.contentEquals(other.previous))) &&
                signer.contentEquals(other.signer) &&
                ops == other.ops &&
                teamHead == other.teamHead &&
                events.size == other.events.size &&
                events.indices.all { events[it].contentEquals(other.events[it]) } &&
                time == other.time &&
                anchors == other.anchors
            )

    override fun hashCode(): Int {
        var result = instance.contentHashCode()
        result = 31 * result + team.contentHashCode()
        result = 31 * result + (project?.contentHashCode() ?: 0)
        result = 31 * result + seq.hashCode()
        result = 31 * result + (previous?.contentHashCode() ?: 0)
        result = 31 * result + signer.contentHashCode()
        result = 31 * result + ops.hashCode()
        result = 31 * result + (teamHead?.hashCode() ?: 0)
        result = 31 * result + events.fold(1) { acc, b -> 31 * acc + b.contentHashCode() }
        result = 31 * result + time.hashCode()
        result = 31 * result + anchors.hashCode()
        return result
    }
}

object TeamCommitCodec {
    private fun checkStrictAscending(ids: List<ByteArray>) {
        for (i in 1 until ids.size) {
            protocolCheck(TeamSuite.compareUnsigned(ids[i - 1], ids[i]) < 0)
        }
    }

    private fun parseOperation(value: CborValue): TeamOperation {
        protocolCheck(value is CborMap)
        val entries = (value as CborMap).entries
        val code = TeamCbor.uint(entries[0])

        fun id(key: Int): ByteArray = TeamCbor.bytes(entries[key], 16)
        fun num(key: Int, min: Long = 1L, max: Long = MAX_SAFE_UINT): Long =
            TeamCbor.uint(entries[key], min, max)

        return when (code) {
            1L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3))
                TeamOperation.TeamGenesis(
                    mode = num(1, 1, 2).toInt(),
                    recovery = num(2, 1, 2).toInt(),
                    owner = id(3),
                )
            }
            2L -> {
                TeamCbor.map(value, intArrayOf(0, 1))
                TeamOperation.MemberAdd(id(1))
            }
            21L -> {
                TeamCbor.map(value, intArrayOf(0, 1))
                TeamOperation.ProjectGenesis(id(1))
            }
            25L -> {
                TeamCbor.map(value, intArrayOf(0, 1))
                TeamOperation.ProjectRecoveryRevoke(id(1))
            }
            3L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2))
                TeamOperation.MemberRemove(id(1), num(2, 1, 4).toInt())
            }
            7L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2))
                TeamOperation.DeviceRevoke(id(1), num(2, 1, 5).toInt())
            }
            23L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2))
                TeamOperation.ProjectRevokeMember(id(1), num(2, 1, 4).toInt())
            }
            4L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2))
                TeamOperation.RoleChange(id(1), num(2, 1, 2).toInt())
            }
            22L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2))
                TeamOperation.ProjectRole(id(1), num(2, 1, 2).toInt())
            }
            5L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3))
                TeamOperation.OwnerTransfer(
                    newOwner = id(1),
                    acceptDevice = id(2),
                    acceptSignature = TeamCbor.bytes(entries[3], 64),
                )
            }
            6L -> {
                val kind = num(4, 1, 5).toInt()
                val method = num(5, 0, 5).toInt()
                protocolCheck(kind != 4 && (kind <= 2 || method == 0 || method == 5))
                val req = ArrayList<Int>(7).apply {
                    add(0)
                    add(2)
                    add(3)
                    add(4)
                    add(5)
                    if (kind <= 2) add(1)
                    if (kind <= 2 && method != 0) add(6)
                }
                TeamCbor.map(value, req.toIntArray())
                TeamOperation.DeviceAdd(
                    kind = kind,
                    method = method,
                    keys = TeamSuite.keys(entries[2], entries[3]),
                    account = if (kind <= 2) id(1) else null,
                    request = if (entries.containsKey(6)) TeamSuite.uuid(entries[6]) else null,
                )
            }
            8L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3))
                TeamOperation.TeamRotate(
                    epoch = num(1),
                    check = TeamCbor.bytes(entries[2], 32),
                    recipients = TeamCbor.bytes(entries[3], 32),
                )
            }
            27L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3))
                TeamOperation.ProjectRotate(
                    epoch = num(1),
                    check = TeamCbor.bytes(entries[2], 32),
                    recipients = TeamCbor.bytes(entries[3], 32),
                )
            }
            9L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3, 4))
                val type = num(1, 1, 5).toInt()
                protocolCheck(type == 5)
                TeamOperation.TeamPublish(
                    type = type,
                    objectId = id(2),
                    version = num(3),
                    digest = TeamCbor.bytes(entries[4], 32),
                )
            }
            28L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3, 4))
                val type = num(1, 1, 5).toInt()
                protocolCheck(type != 3)
                TeamOperation.ProjectPublish(
                    type = type,
                    objectId = id(2),
                    version = num(3),
                    digest = TeamCbor.bytes(entries[4], 32),
                )
            }
            24L -> {
                TeamCbor.map(value, intArrayOf(0, 1, 2, 3))
                TeamOperation.ProjectRecoveryAdd(
                    keys = TeamSuite.keys(entries[1], entries[2]),
                    custodian = id(3),
                )
            }
            else -> throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
        }
    }

    /** One step as records hold it. Only the steps this app signs can be written. */
    private fun written(step: TeamOperation): CborValue {
        fun step(vararg values: CborValue?) = TeamCbor.fields(CborUint(step.code.toLong()), *values)
        return when (step) {
            is TeamOperation.MemberAdd -> step(CborBytes(step.account))
            is TeamOperation.MemberRemove -> step(CborBytes(step.account), CborUint(step.reason.toLong()))
            is TeamOperation.DeviceAdd -> step(
                step.account?.let(::CborBytes),
                CborBytes(step.keys.sign),
                CborBytes(step.keys.kem),
                CborUint(step.kind.toLong()),
                CborUint(step.method.toLong()),
                step.request?.let(::CborBytes),
            )
            is TeamOperation.DeviceRevoke -> step(CborBytes(step.device), CborUint(step.reason.toLong()))
            is TeamOperation.TeamRotate -> step(CborUint(step.epoch), CborBytes(step.check), CborBytes(step.recipients))
            is TeamOperation.ProjectRole -> step(CborBytes(step.account), CborUint(step.role.toLong()))
            is TeamOperation.ProjectRevokeMember -> step(CborBytes(step.account), CborUint(step.reason.toLong()))
            is TeamOperation.ProjectRecoveryRevoke -> step(CborBytes(step.device))
            is TeamOperation.ProjectRotate -> step(CborUint(step.epoch), CborBytes(step.check), CborBytes(step.recipients))
            else -> throw IllegalArgumentException("This app signs no step ${step.code}")
        }
    }

    /** The other way round of [parseCommit]. */
    fun written(c: TeamCommit): CborValue = TeamCbor.fields(
        CborUint(1),
        CborUint(if (c.project == null) 1 else 2),
        CborBytes(c.instance),
        CborBytes(c.team),
        c.project?.let(::CborBytes),
        CborUint(c.seq),
        c.previous?.let(::CborBytes),
        CborBytes(c.signer),
        CborArray(c.ops.map(::written)),
        c.teamHead?.let(TeamSuite::headToCbor),
        if (c.events.isEmpty()) null else CborArray(c.events.map(::CborBytes)),
        CborUint(c.time),
        if (c.anchors.isEmpty()) {
            null
        } else {
            CborArray(c.anchors.map { CborArray(listOf(CborBytes(it.project)) + TeamSuite.headToCbor(it.head).items) })
        },
    )

    fun parseCommit(raw: ByteArray): TeamCommit {
        val m = TeamCbor.map(
            TeamCbor.decode(raw),
            intArrayOf(0, 1, 2, 3, 5, 7, 8, 11),
            intArrayOf(4, 6, 9, 10, 12),
        )
        protocolCheck(TeamCbor.uint(m[0]) == 1L)
        val isProject = TeamCbor.uint(m[1], 1, 2) == 2L
        val seq = TeamCbor.uint(m[5])
        protocolCheck(
            m.containsKey(4) == isProject &&
                m.containsKey(9) == isProject &&
                m.containsKey(6) == (seq > 0L),
        )
        val ops = TeamCbor.list(m[8], 1, MAX_OPS_PER_COMMIT).map(::parseOperation)
        protocolCheck(ops.all { (it.code >= 21) == isProject })
        val events = if (m.containsKey(10)) {
            TeamCbor.list(m[10], 1, MAX_EVENTS_PER_COMMIT).map { TeamCbor.bytes(it, 16) }
        } else {
            emptyList()
        }
        checkStrictAscending(events)

        val anchors = ArrayList<ProjectAnchor>()
        if (m.containsKey(12)) {
            protocolCheck(!isProject && ops.any { it.code == 3 || it.code == 7 })
            for (row in TeamCbor.list(m[12], 1)) {
                val items = TeamCbor.list(row, 3, 3)
                anchors.add(
                    ProjectAnchor(
                        project = TeamCbor.bytes(items[0], 16),
                        head = TeamSuite.head(CborArray(listOf(items[1], items[2]))),
                    ),
                )
            }
            checkStrictAscending(anchors.map { it.project })
        }

        return TeamCommit(
            instance = TeamCbor.bytes(m[2], 16),
            team = TeamCbor.bytes(m[3], 16),
            project = if (isProject) TeamCbor.bytes(m[4], 16) else null,
            seq = seq,
            previous = if (seq > 0L) TeamCbor.bytes(m[6], 32) else null,
            signer = TeamCbor.bytes(m[7], 16),
            ops = ops,
            teamHead = if (isProject) TeamSuite.head(m[9]) else null,
            events = events,
            time = TeamCbor.uint(m[11]),
            anchors = anchors,
        )
    }
}
