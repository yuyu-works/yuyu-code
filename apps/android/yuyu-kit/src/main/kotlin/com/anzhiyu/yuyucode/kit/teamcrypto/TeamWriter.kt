package com.anzhiyu.yuyucode.kit.teamcrypto

/** A record this device signed, and the key it brings. */
class WrittenRecord(
    val record: SignedRecord,
    /** Who is in and which devices are, once the record counts. */
    val state: ChainState,
    /** The key of generation [ChainState.epoch], or null when the one before stays. */
    val key: ByteArray?,
    /** [key] sealed for each device that gets it, by the hex of its id. */
    val envelopes: Map<String, ByteArray>,
) {
    override fun toString(): String = "WrittenRecord(seq=${state.head?.seq}, envelopes=${envelopes.size})"
}

/**
 * Signs what follows [state], the records of a team or of a project that goes by [team]. Each record is
 * taken in here the way everybody else will, so none that others would refuse leaves this device.
 */
class TeamWriter(
    private val state: ChainState,
    private val team: ChainState?,
    private val signer: GeneratedDevice,
    private val timeS: Long,
) {
    /** Lets in another device of whoever signs, by the code it showed (1) or by digits (2). The keys stay. */
    fun addOwnDevice(account: ByteArray, device: DeviceKeys, kind: Int, request: ByteArray, method: Int): WrittenRecord =
        sign(listOf(TeamOperation.DeviceAdd(kind, method, device, account, request)), isRotating = false)

    /** Lets in the first device of someone after the digits matched, and them with it when they are new. */
    fun addMember(account: ByteArray, device: DeviceKeys, kind: Int, request: ByteArray): WrittenRecord {
        val join = TeamOperation.MemberAdd(account).takeIf { TeamSuite.hexEncode(account) !in state.members }
        return sign(listOfNotNull(join, TeamOperation.DeviceAdd(kind, BY_DIGITS_WITH_A_MANAGER, device, account, request)))
    }

    fun revokeDevice(
        device: ByteArray,
        events: List<ByteArray> = emptyList(),
        anchors: List<ProjectAnchor> = emptyList(),
    ): WrittenRecord = sign(listOf(TeamOperation.DeviceRevoke(device, REVOKED_BY_PERSON)), events, anchors)

    /** Writes down that someone is out, with all of their devices. */
    fun removeMember(account: ByteArray, reason: Int, events: List<ByteArray>, anchors: List<ProjectAnchor>): WrittenRecord {
        val person = TeamSuite.hexEncode(account)
        val devices = state.devices.filterValues { !it.revoked && it.kind <= 2 && it.account == person }.keys
        val revoked = devices.map { TeamOperation.DeviceRevoke(TeamSuite.hexDecode(it), REVOKED_WITH_PERSON) }
        return sign(listOf(TeamOperation.MemberRemove(account, reason)) + revoked, events, anchors)
    }

    /** Gives someone of the team a place in this project. */
    fun addToProject(account: ByteArray): WrittenRecord = sign(listOf(TeamOperation.ProjectRole(account, role = 2)))

    /**
     * Writes down who is out of this project, each with the reason, and that the code kept for it no
     * longer counts when nobody who leads it keeps that.
     */
    fun removeFromProject(accounts: Map<String, Int>, events: List<ByteArray>): WrittenRecord {
        val removed = accounts.map { (person, reason) -> TeamOperation.ProjectRevokeMember(TeamSuite.hexDecode(person), reason) }
        val code = state.devices.entries.firstOrNull { it.value.kind == 4 && !it.value.revoked }
            ?.takeIf { (_, kept) -> kept.account in accounts || !TeamChain.lead(state, team!!, kept.account) }
            ?.let { TeamOperation.ProjectRecoveryRevoke(TeamSuite.hexDecode(it.key)) }
        return sign(removed + listOfNotNull(code), events)
    }

    /** Changes the key and nothing else. */
    fun changeKey(events: List<ByteArray> = emptyList()): WrittenRecord = sign(emptyList(), events)

    private fun sign(
        steps: List<TeamOperation>,
        events: List<ByteArray> = emptyList(),
        anchors: List<ProjectAnchor> = emptyList(),
        isRotating: Boolean = true,
    ): WrittenRecord {
        val key = if (isRotating) TeamSuite.randomBytes(32) else null
        val head = state.head!!
        val commit = TeamCommit(
            instance = state.instance,
            team = state.team,
            project = state.project,
            seq = head.seq + 1,
            previous = head.hash,
            signer = TeamSuite.deviceId(signer.keys()),
            ops = steps + listOfNotNull(key?.let { rotation(it, steps.fold(state, ::after)) }),
            teamHead = team?.head,
            events = events.sortedWith(TeamSuite::compareUnsigned),
            time = timeS,
            anchors = anchors.sortedWith { a, b -> TeamSuite.compareUnsigned(a.project, b.project) },
        )
        val record = TeamSuite.signBody("commit", TeamCommitCodec.written(commit), signer.seed)
        val next = TeamChain.apply(state, record, team)
        if (key == null) return WrittenRecord(record, next, null, emptyMap())
        val envelopes = next.recipients.associate { id ->
            val hex = TeamSuite.hexEncode(id)
            val device = (team ?: next).devices[hex] ?: next.devices.getValue(hex)
            hex to TeamEnvelope.sealEnvelope(EnvelopeContext(next.scope, next.epoch, id, next.check!!), device.kem, key)
        }
        TeamChain.checkEnvelopes(next, envelopes)
        return WrittenRecord(record, next, key, envelopes)
    }

    private fun rotation(key: ByteArray, next: ChainState): TeamOperation {
        val epoch = state.epoch + 1
        val check = TeamSuite.keyCheck(state.scope, epoch, key)
        val recipients = TeamSuite.recipientsHash(TeamChain.recipientIds(next, team ?: next))
        return if (team == null) TeamOperation.TeamRotate(epoch, check, recipients) else TeamOperation.ProjectRotate(epoch, check, recipients)
    }

    /** Who gets the next key once [step] counts. Whether it may be done at all is for [TeamChain] to say. */
    private fun after(before: ChainState, step: TeamOperation): ChainState {
        val since = (team?.head ?: before.head!!.let { it.copy(seq = it.seq + 1) })!!.seq
        fun revoked(device: ByteArray): Map<String, ChainDevice> {
            val id = TeamSuite.hexEncode(device)
            return before.devices[id]?.let { before.devices + (id to it.copy(revoked = true)) } ?: before.devices
        }
        return when (step) {
            is TeamOperation.MemberAdd ->
                before.copy(members = before.members + (TeamSuite.hexEncode(step.account) to ChainMember(2, since, before.epoch + 1)))
            is TeamOperation.MemberRemove -> before.copy(members = before.members - TeamSuite.hexEncode(step.account))
            is TeamOperation.DeviceAdd -> {
                val account = TeamSuite.hexEncode(step.account!!)
                val device = ChainDevice(step.keys.sign, step.keys.kem, step.kind, account, revoked = false, added = since)
                before.copy(devices = before.devices + (TeamSuite.hexEncode(TeamSuite.deviceId(step.keys)) to device))
            }
            is TeamOperation.DeviceRevoke -> before.copy(devices = revoked(step.device))
            is TeamOperation.ProjectRole -> {
                val person = TeamSuite.hexEncode(step.account)
                val member = before.members[person] ?: ChainMember(step.role, since, before.epoch + 1)
                before.copy(members = before.members + (person to member.copy(role = step.role)))
            }
            is TeamOperation.ProjectRevokeMember -> before.copy(members = before.members - TeamSuite.hexEncode(step.account))
            is TeamOperation.ProjectRecoveryRevoke -> before.copy(devices = revoked(step.device))
            else -> before
        }
    }

    private companion object {
        const val BY_DIGITS_WITH_A_MANAGER = 4
        const val REVOKED_BY_PERSON = 1
        const val REVOKED_WITH_PERSON = 2
    }
}
