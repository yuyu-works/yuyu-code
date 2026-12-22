package com.anzhiyu.yuyucode.kit.teamcrypto

data class ChainDevice(
    val sign: ByteArray,
    val kem: ByteArray,
    val kind: Int,
    val account: String,
    val revoked: Boolean,
    val added: Long,
) {
    fun keys(): DeviceKeys = DeviceKeys(sign, kem)

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ChainDevice &&
                sign.contentEquals(other.sign) &&
                kem.contentEquals(other.kem) &&
                kind == other.kind &&
                account == other.account &&
                revoked == other.revoked &&
                added == other.added
            )

    override fun hashCode(): Int {
        var result = sign.contentHashCode()
        result = 31 * result + kem.contentHashCode()
        result = 31 * result + kind
        result = 31 * result + account.hashCode()
        result = 31 * result + revoked.hashCode()
        result = 31 * result + added.hashCode()
        return result
    }
}

data class ChainMember(
    val role: Int,
    val since: Long,
    val epoch: Long,
)

data class ChainPublication(
    val type: Int,
    val id: ByteArray,
    val version: Long,
    val digest: ByteArray,
    val signer: ByteArray,
    val previous: ChainHead,
    val team: ChainHead,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ChainPublication &&
                type == other.type &&
                id.contentEquals(other.id) &&
                version == other.version &&
                digest.contentEquals(other.digest) &&
                signer.contentEquals(other.signer) &&
                previous == other.previous &&
                team == other.team
            )

    override fun hashCode(): Int {
        var result = type
        result = 31 * result + id.contentHashCode()
        result = 31 * result + version.hashCode()
        result = 31 * result + digest.contentHashCode()
        result = 31 * result + signer.contentHashCode()
        result = 31 * result + previous.hashCode()
        result = 31 * result + team.hashCode()
        return result
    }
}

data class ChainState(
    val scope: Scope,
    val mode: Int,
    val recovery: Int,
    val owner: String,
    val head: ChainHead?,
    val teamHead: ChainHead?,
    val members: Map<String, ChainMember>,
    val devices: Map<String, ChainDevice>,
    val recovering: Boolean = false,
    val epoch: Long,
    val check: ByteArray?,
    val recipients: List<ByteArray>,
    val publications: Map<String, ChainPublication>,
) {
    val instance: ByteArray get() = scope.instance
    val team: ByteArray get() = scope.team
    val project: ByteArray? get() = scope.project

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ChainState &&
                scope == other.scope &&
                mode == other.mode &&
                recovery == other.recovery &&
                owner == other.owner &&
                head == other.head &&
                teamHead == other.teamHead &&
                members == other.members &&
                devices == other.devices &&
                recovering == other.recovering &&
                epoch == other.epoch &&
                ((check == null && other.check == null) ||
                    (check != null && other.check != null && check.contentEquals(other.check))) &&
                recipients.size == other.recipients.size &&
                recipients.indices.all { recipients[it].contentEquals(other.recipients[it]) } &&
                publications == other.publications
            )

    override fun hashCode(): Int {
        var result = scope.hashCode()
        result = 31 * result + mode
        result = 31 * result + recovery
        result = 31 * result + owner.hashCode()
        result = 31 * result + (head?.hashCode() ?: 0)
        result = 31 * result + (teamHead?.hashCode() ?: 0)
        result = 31 * result + members.hashCode()
        result = 31 * result + devices.hashCode()
        result = 31 * result + recovering.hashCode()
        result = 31 * result + epoch.hashCode()
        result = 31 * result + (check?.contentHashCode() ?: 0)
        result = 31 * result + recipients.fold(1) { acc, b -> 31 * acc + b.contentHashCode() }
        result = 31 * result + publications.hashCode()
        return result
    }
}

object TeamChain {
    fun initial(scope: Scope, mode: Int): ChainState {
        protocolCheck(mode == 1 || mode == 2)
        return ChainState(
            scope = scope,
            mode = mode,
            recovery = 0,
            owner = "",
            head = null,
            teamHead = null,
            members = emptyMap(),
            devices = emptyMap(),
            recovering = false,
            epoch = 0L,
            check = null,
            recipients = emptyList(),
            publications = emptyMap(),
        )
    }

    fun active(s: ChainState, t: ChainState, id: String): Boolean {
        val m = s.members[id]
        val member = t.members[id]
        return m != null && member != null && (s.project == null || member.since <= m.since)
    }

    fun manager(s: ChainState, id: String): Boolean =
        s.members.containsKey(id) && (s.owner == id || s.members[id]?.role == 1)

    fun lead(s: ChainState, t: ChainState, id: String): Boolean =
        active(s, t, id) && s.members[id]?.role == 1

    private fun countUserDevices(devices: Map<String, ChainDevice>, accountId: String): Int =
        devices.values.count { !it.revoked && it.kind <= 2 && it.account == accountId }

    private fun activeRecovery(devices: Map<String, ChainDevice>, kind: Int): ChainDevice? =
        devices.values.firstOrNull { it.kind == kind && !it.revoked }

    private fun keysUsed(devices: Map<String, ChainDevice>, k: DeviceKeys): Boolean {
        val idHex = TeamSuite.hexEncode(TeamSuite.deviceId(k))
        return devices.containsKey(idHex) ||
            devices.values.any { TeamSuite.equalConstantTime(it.sign, k.sign) || TeamSuite.equalConstantTime(it.kem, k.kem) }
    }

    fun recipientIds(s: ChainState, t: ChainState): List<ByteArray> =
        recipientIdsInternal(s.project != null, s.members, s.devices, t)

    private fun recipientIdsInternal(
        isProject: Boolean,
        scopeMembers: Map<String, ChainMember>,
        scopeDevices: Map<String, ChainDevice>,
        team: ChainState,
    ): List<ByteArray> {
        val ids = ArrayList<ByteArray>()
        for (d in team.devices.values) {
            if (d.revoked) continue
            val include = d.kind == 5 ||
                (d.kind == 3 && !isProject) ||
                (d.kind <= 2 && isActiveInMaps(isProject, scopeMembers, team.members, d.account))
            if (include) ids.add(TeamSuite.deviceId(d.keys()))
        }
        val projectRecovery = activeRecovery(scopeDevices, 4)
        if (projectRecovery != null) ids.add(TeamSuite.deviceId(projectRecovery.keys()))
        ids.sortWith { a, b -> TeamSuite.compareUnsigned(a, b) }
        return ids
    }

    private fun isActiveInMaps(
        isProject: Boolean,
        scopeMembers: Map<String, ChainMember>,
        teamMembers: Map<String, ChainMember>,
        id: String,
    ): Boolean {
        val m = scopeMembers[id]
        val tm = teamMembers[id]
        return m != null && tm != null && (!isProject || tm.since <= m.since)
    }

    private fun isLeadInMaps(
        isProject: Boolean,
        scopeMembers: Map<String, ChainMember>,
        teamMembers: Map<String, ChainMember>,
        id: String,
    ): Boolean = isActiveInMaps(isProject, scopeMembers, teamMembers, id) && scopeMembers[id]?.role == 1

    fun checkAnchors(anchors: List<ProjectAnchor>, expected: Map<String, ChainHead>) {
        protocolCheck(
            anchors.size == expected.size &&
                anchors.all { a -> TeamSuite.matches(a.head, expected[TeamSuite.hexEncode(a.project)]) },
            ProtocolReason.CHAIN_CONFLICT,
        )
    }

    fun objectKey(type: Int, id: ByteArray): String = "$type-${TeamSuite.hexEncode(id)}"

    fun validObjectId(s: ChainState, type: Int, id: ByteArray): Boolean =
        validObjectIdInternal(s.scope, s.publications, type, id)

    private fun validObjectIdInternal(
        scope: Scope,
        publications: Map<String, ChainPublication>,
        type: Int,
        id: ByteArray,
    ): Boolean {
        TeamSuite.uuid(CborBytes(id))
        if (type == 3) return true
        val proj = scope.project
        if (proj == null) return type == 5 && TeamSuite.equalConstantTime(scope.team, id)
        if (type == 2) {
            return publications.values.all { it.type != 2 || TeamSuite.equalConstantTime(it.id, id) }
        }
        return (type == 1 || type == 4 || type == 5) && TeamSuite.equalConstantTime(proj, id)
    }

    private fun matchesPattern(c: TeamCommit, vararg codes: Int): Boolean =
        c.ops.size == codes.size && c.ops.indices.all { c.ops[it].code == codes[it] }

    private fun resolveSigner(s: ChainState, t: ChainState, c: TeamCommit): ChainDevice {
        if (s.project == null && s.head == null) {
            val g = c.ops[0]
            protocolCheck(c.ops.size >= 4 && g is TeamOperation.TeamGenesis, ProtocolReason.INVALID_COMMIT)
            val genesis = g as TeamOperation.TeamGenesis
            for (o in c.ops) {
                if (
                    o is TeamOperation.DeviceAdd &&
                    o.kind <= 2 &&
                    o.account != null &&
                    TeamSuite.equalConstantTime(o.account, genesis.owner) &&
                    TeamSuite.equalConstantTime(TeamSuite.deviceId(o.keys), c.signer)
                ) {
                    return ChainDevice(
                        sign = o.keys.sign,
                        kem = o.keys.kem,
                        kind = o.kind,
                        account = TeamSuite.hexEncode(o.account),
                        revoked = false,
                        added = 0L,
                    )
                }
            }
            throw TeamCryptoException(ProtocolReason.COMMIT_FORBIDDEN)
        }
        val signerHex = TeamSuite.hexEncode(c.signer)
        val d = t.devices[signerHex] ?: s.devices[signerHex]
        protocolCheck(d != null && !d.revoked, ProtocolReason.COMMIT_FORBIDDEN)
        return d!!
    }

    private fun checkTransfer(b: ChainState, c: TeamCommit, d: ChainDevice) {
        protocolCheck(matchesPattern(c, 5, 7, 6, 8), ProtocolReason.COMMIT_FORBIDDEN)
        val transfer = c.ops[0] as TeamOperation.OwnerTransfer
        val revoke = c.ops[1] as TeamOperation.DeviceRevoke
        val add = c.ops[2] as TeamOperation.DeviceAdd
        protocolCheck(
            (d.kind == 3 || d.kind == 5 || b.owner == d.account) &&
                TeamSuite.hexEncode(transfer.newOwner) != b.owner,
            ProtocolReason.COMMIT_FORBIDDEN,
        )
        val old = activeRecovery(b.devices, 3)
        val accept = b.devices[TeamSuite.hexEncode(transfer.acceptDevice)]
        protocolCheck(
            old != null &&
                TeamSuite.equalConstantTime(revoke.device, TeamSuite.deviceId(old.keys())) &&
                revoke.reason == 4 &&
                add.kind == 3 &&
                add.method == 5 &&
                accept != null &&
                !accept.revoked &&
                accept.kind <= 2 &&
                accept.account == TeamSuite.hexEncode(transfer.newOwner),
            ProtocolReason.INVALID_COMMIT,
        )
        val head = protocolRequireNotNull(b.head, ProtocolReason.INVALID_COMMIT)
        val body = TeamCbor.fields(
            CborBytes(b.instance),
            CborBytes(b.team),
            CborBytes(transfer.newOwner),
            CborBytes(revoke.device),
            CborBytes(add.keys.sign),
            CborBytes(add.keys.kem),
            CborBytes(transfer.acceptDevice),
            TeamSuite.headToCbor(head),
        )
        protocolCheck(
            TeamSuite.verify(accept!!.sign, TeamSuite.message("transfer-accept", TeamCbor.encode(body)), transfer.acceptSignature),
            ProtocolReason.INVALID_SIGNATURE,
        )
    }

    private fun checkSpecial(b: ChainState, t: ChainState, c: TeamCommit, d: ChainDevice, empty: Boolean) {
        if (b.project == null) {
            if (c.ops.any { it.code == 5 }) {
                checkTransfer(b, c, d)
                return
            }
            if (d.kind == 3) {
                val added = c.ops.any { it is TeamOperation.DeviceAdd && it.kind <= 2 }
                val revoked = c.ops.any {
                    it is TeamOperation.DeviceRevoke &&
                        (b.devices[TeamSuite.hexEncode(it.device)]?.kind ?: 3) <= 2
                }
                protocolCheck(
                    c.ops.any { it is TeamOperation.DeviceAdd && it.kind == 3 } && (!revoked || added),
                    ProtocolReason.INVALID_COMMIT,
                )
                if (added) {
                    for ((id, old) in b.devices) {
                        if (!old.revoked && old.account == b.owner && old.kind <= 2) {
                            protocolCheck(
                                c.ops.any { it is TeamOperation.DeviceRevoke && TeamSuite.hexEncode(it.device) == id },
                                ProtocolReason.INVALID_COMMIT,
                            )
                        }
                    }
                }
                protocolCheck(c.ops.last().code == 8, ProtocolReason.INVALID_COMMIT)
            }
            if (d.kind == 5) {
                protocolCheck(matchesPattern(c, 8) || matchesPattern(c, 7, 6, 8), ProtocolReason.COMMIT_FORBIDDEN)
            }
            return
        }

        protocolCheck(d.kind != 3, ProtocolReason.COMMIT_FORBIDDEN)
        if (d.kind == 4 && !empty) {
            protocolCheck(
                lead(b, t, d.account) && (matchesPattern(c, 27) || matchesPattern(c, 25, 24, 27)),
                ProtocolReason.COMMIT_FORBIDDEN,
            )
        }
    }

    // Only a cleanup-only batch may postpone the rotation and the checks
    // for departed members. The final batch uses the normal transition.
    private fun emptyRecovery(
        b: ChainState,
        nextMembers: MutableMap<String, ChainMember>,
        t: ChainState,
        c: TeamCommit,
        d: ChainDevice,
        empty: Boolean,
    ): Boolean {
        protocolCheck(
            empty && d.kind == (if (t.recovery == 1) 4 else 5) && c.events.isEmpty(),
            ProtocolReason.COMMIT_FORBIDDEN,
        )
        val hasBackup = activeRecovery(b.devices, 4) != null
        val tail = if (hasBackup) 3 else 2
        if (c.ops.last().code == 23) {
            protocolCheck(b.members.size + tail > MAX_OPS_PER_COMMIT, ProtocolReason.INVALID_COMMIT)
            for (op in c.ops) {
                protocolCheck(
                    op is TeamOperation.ProjectRevokeMember &&
                        nextMembers.remove(TeamSuite.hexEncode(op.account)) != null,
                    ProtocolReason.INVALID_COMMIT,
                )
            }
            return true
        }
        protocolCheck(c.ops.none { it.code == 24 }, ProtocolReason.COMMIT_FORBIDDEN)
        protocolCheck(
            c.ops.size == b.members.size + tail &&
                c.ops.subList(0, c.ops.size - tail).all { it.code == 23 } &&
                c.ops[c.ops.size - tail].code == 22 &&
                (!hasBackup || c.ops[c.ops.size - 2].code == 25) &&
                c.ops.last().code == 27,
            ProtocolReason.INVALID_COMMIT,
        )
        return false
    }

    fun apply(b: ChainState, record: SignedRecord, team: ChainState? = null): ChainState {
        val c = TeamCommitCodec.parseCommit(record.body)
        val isProject = b.project != null
        val t = if (isProject) team else b
        val prevHead = b.head
        protocolCheck(
            TeamSuite.sameScope(b.scope, c.scope()) &&
                if (prevHead != null) {
                    c.seq == prevHead.seq + 1L &&
                        c.previous != null &&
                        TeamSuite.equalConstantTime(prevHead.hash, c.previous)
                } else {
                    c.seq == 0L
                },
            ProtocolReason.CHAIN_CONFLICT,
        )
        protocolCheck(
            t != null &&
                t.project == null &&
                TeamSuite.equalConstantTime(t.team, b.team) &&
                TeamSuite.equalConstantTime(t.instance, b.instance) &&
                (!isProject ||
                    (c.teamHead != null &&
                        TeamSuite.matches(c.teamHead, t.head) &&
                        (b.teamHead == null || c.teamHead.seq >= b.teamHead.seq))),
            ProtocolReason.CHAIN_CONFLICT,
        )
        val teamState = t!!
        val d = resolveSigner(b, teamState, c)
        protocolCheck(
            TeamSuite.verify(d.sign, TeamSuite.message("commit", record.body), record.signature),
            ProtocolReason.INVALID_SIGNATURE,
        )

        val nextMembers = LinkedHashMap(b.members)
        val nextDevices = LinkedHashMap(b.devices)
        val nextPublications = LinkedHashMap(b.publications)
        var nextOwner = b.owner
        var nextRecovery = b.recovery
        var nextEpoch = b.epoch
        var nextCheck = b.check
        var nextRecipients = b.recipients

        val auto = c.events.isNotEmpty()
        val user = d.kind <= 2
        val owner = user && d.account == teamState.owner
        val admin = user && manager(teamState, d.account)
        val isLead = user && lead(b, teamState, d.account)
        val current = b.members.keys.filter { active(b, teamState, it) }
        val empty = current.isEmpty()
        val leaderless = current.none { lead(b, teamState, it) }
        val since = c.teamHead?.seq ?: c.seq
        var rotate = false
        var rotated = false

        if (auto) protocolCheck(user && active(b, teamState, d.account), ProtocolReason.COMMIT_FORBIDDEN)

        if (c.seq == 0L) {
            val g = c.ops[0]
            if (isProject) {
                protocolCheck(
                    admin &&
                        g is TeamOperation.ProjectGenesis &&
                        TeamSuite.hexEncode(g.creator) == d.account &&
                        (matchesPattern(c, 21, 27) || matchesPattern(c, 21, 24, 27)),
                    ProtocolReason.INVALID_COMMIT,
                )
            } else {
                protocolCheck(
                    g is TeamOperation.TeamGenesis &&
                        g.mode == b.mode &&
                        !(g.mode == 1 && g.recovery == 2) &&
                        c.ops.size == 3 + g.recovery,
                    ProtocolReason.INVALID_COMMIT,
                )
                val genesis = g as TeamOperation.TeamGenesis
                protocolCheck(
                    c.ops.subList(1, c.ops.size - 1).all { it is TeamOperation.DeviceAdd && it.method == 0 } &&
                        c.ops.last().code == 8,
                    ProtocolReason.INVALID_COMMIT,
                )
                nextOwner = TeamSuite.hexEncode(genesis.owner)
                nextRecovery = genesis.recovery
            }
        } else if (isProject && c.seq == 1L) {
            protocolCheck(
                matchesPattern(c, 28) && (c.ops[0] as TeamOperation.ProjectPublish).type == 1,
                ProtocolReason.INVALID_COMMIT,
            )
        }

        var nextRecovering = b.recovering
        if (
            isProject &&
            c.seq > 1L &&
            (b.recovering || (empty && (d.kind == 4 || d.kind == 5)))
        ) {
            if (emptyRecovery(b, nextMembers, teamState, c, d, empty)) {
                return ChainState(
                    scope = b.scope,
                    mode = b.mode,
                    recovery = nextRecovery,
                    owner = nextOwner,
                    head = ChainHead(c.seq, TeamSuite.digest("commit-hash", record.body)),
                    teamHead = c.teamHead,
                    members = nextMembers,
                    devices = nextDevices,
                    recovering = true,
                    epoch = nextEpoch,
                    check = nextCheck,
                    recipients = nextRecipients,
                    publications = nextPublications,
                )
            }
            nextRecovering = false
        }

        checkSpecial(b, teamState, c, d, empty)

        for ((i, o) in c.ops.withIndex()) {
            if (auto) {
                protocolCheck(o.code in setOf(3, 7, 8, 23, 25, 27), ProtocolReason.INVALID_COMMIT)
            }
            if (c.seq == 0L) {
                protocolCheck(o.code in setOf(1, 6, 8, 21, 24, 27), ProtocolReason.INVALID_COMMIT)
            }

            when (o) {
                is TeamOperation.TeamGenesis -> {
                    protocolCheck(c.seq == 0L && i == 0, ProtocolReason.INVALID_COMMIT)
                    nextMembers[TeamSuite.hexEncode(o.owner)] = ChainMember(role = 1, since = since, epoch = 1L)
                    rotate = true
                }
                is TeamOperation.ProjectGenesis -> {
                    protocolCheck(c.seq == 0L && i == 0, ProtocolReason.INVALID_COMMIT)
                    nextMembers[TeamSuite.hexEncode(o.creator)] = ChainMember(role = 1, since = since, epoch = 1L)
                    rotate = true
                }
                is TeamOperation.MemberAdd -> {
                    val id = TeamSuite.hexEncode(o.account)
                    protocolCheck(admin && !nextMembers.containsKey(id), ProtocolReason.COMMIT_FORBIDDEN)
                    nextMembers[id] = ChainMember(role = 2, since = since, epoch = b.epoch + 1L)
                    rotate = true
                }
                is TeamOperation.MemberRemove -> {
                    val id = TeamSuite.hexEncode(o.account)
                    val m = nextMembers[id]
                    protocolCheck(
                        m != null &&
                            id != b.owner &&
                            (owner || (admin && b.members[id]?.role == 2) || auto),
                        ProtocolReason.COMMIT_FORBIDDEN,
                    )
                    nextMembers.remove(id)
                    rotate = true
                }
                is TeamOperation.RoleChange -> {
                    val id = TeamSuite.hexEncode(o.account)
                    val m = nextMembers[id]
                    protocolCheck(
                        owner && m != null && id != b.owner && m.role != o.role,
                        ProtocolReason.COMMIT_FORBIDDEN,
                    )
                    nextMembers[id] = m!!.copy(role = o.role)
                    if (o.role == 2) rotate = true
                }
                is TeamOperation.OwnerTransfer -> {
                    val id = TeamSuite.hexEncode(o.newOwner)
                    val m = nextMembers[id]
                    protocolCheck(m != null, ProtocolReason.INVALID_COMMIT)
                    nextMembers[b.owner] = b.members.getValue(b.owner).copy(role = 2)
                    nextMembers[id] = m!!.copy(role = 1)
                    nextOwner = id
                    rotate = true
                }
                is TeamOperation.DeviceAdd -> {
                    protocolCheck(!keysUsed(nextDevices, o.keys), ProtocolReason.INVALID_COMMIT)
                    val id = o.account?.let(TeamSuite::hexEncode) ?: ""
                    val m = nextMembers[id]
                    if (o.kind <= 2) {
                        protocolCheck(m != null && countUserDevices(nextDevices, id) < 20, ProtocolReason.INVALID_COMMIT)
                        if (c.seq == 0L) {
                            protocolCheck(
                                o.method == 0 &&
                                    id == nextOwner &&
                                    TeamSuite.equalConstantTime(TeamSuite.deviceId(o.keys), c.signer),
                                ProtocolReason.INVALID_COMMIT,
                            )
                        } else if (countUserDevices(b.devices, id) > 0 && user) {
                            protocolCheck(
                                d.account == id && (o.method == 1 || o.method == 2),
                                ProtocolReason.COMMIT_FORBIDDEN,
                            )
                        } else if (id == b.owner) {
                            protocolCheck(d.kind == 3 && o.method == 5, ProtocolReason.COMMIT_FORBIDDEN)
                        } else {
                            protocolCheck(
                                admin && (o.method == 4 || (!b.members.containsKey(id) && o.method == 3)),
                                ProtocolReason.COMMIT_FORBIDDEN,
                            )
                        }
                    } else {
                        protocolCheck(activeRecovery(nextDevices, o.kind) == null, ProtocolReason.INVALID_COMMIT)
                        if (c.seq == 0L) {
                            protocolCheck(o.method == 0, ProtocolReason.INVALID_COMMIT)
                        } else {
                            val allowed = o.method == 5 && if (o.kind == 3) {
                                owner || d.kind == 3 || (d.kind == 5 && c.ops[0].code == 5)
                            } else {
                                d.kind == 5
                            }
                            protocolCheck(allowed, ProtocolReason.COMMIT_FORBIDDEN)
                        }
                    }
                    nextDevices[TeamSuite.hexEncode(TeamSuite.deviceId(o.keys))] = ChainDevice(
                        sign = o.keys.sign,
                        kem = o.keys.kem,
                        kind = o.kind,
                        account = id,
                        revoked = false,
                        added = c.seq,
                    )
                }
                is TeamOperation.DeviceRevoke -> {
                    val id = TeamSuite.hexEncode(o.device)
                    val target = b.devices[id]
                    protocolCheck(target != null && nextDevices[id]?.revoked != true, ProtocolReason.INVALID_COMMIT)
                    val dev = target!!
                    val allowed = when {
                        auto -> dev.kind <= 2 && dev.account != b.owner
                        dev.kind == 3 -> owner || d.kind == 3 || (d.kind == 5 && c.ops[0].code == 5)
                        dev.kind == 5 -> d.kind == 5
                        user -> d.account == dev.account || owner || (admin && b.members[dev.account]?.role == 2)
                        else -> d.kind == 3 && dev.account == b.owner
                    }
                    protocolCheck(allowed, ProtocolReason.COMMIT_FORBIDDEN)
                    nextDevices[id] = dev.copy(revoked = true)
                    rotate = true
                }
                is TeamOperation.ProjectRole -> {
                    val id = TeamSuite.hexEncode(o.account)
                    val m = nextMembers[id]
                    val member = teamState.members[id]
                    protocolCheck(
                        member != null && (m == null || (member.since <= m.since && m.role != o.role)),
                        ProtocolReason.INVALID_COMMIT,
                    )
                    protocolCheck(
                        isLead ||
                            (leaderless &&
                                o.role == 1 &&
                                ((owner && m != null) ||
                                    d.kind == 5 ||
                                    (d.kind == 4 && empty && teamState.recovery == 1))),
                        ProtocolReason.COMMIT_FORBIDDEN,
                    )
                    nextMembers[id] = ChainMember(
                        role = o.role,
                        since = m?.since ?: since,
                        epoch = m?.epoch ?: (b.epoch + 1L),
                    )
                    if (m == null || o.role == 2) rotate = true
                }
                is TeamOperation.ProjectRevokeMember -> {
                    val id = TeamSuite.hexEncode(o.account)
                    val m = nextMembers[id]
                    protocolCheck(
                        m != null &&
                            (auto ||
                                (isLead && id != d.account) ||
                                ((d.kind == 5 || (d.kind == 4 && empty)) && !active(b, teamState, id))),
                        ProtocolReason.COMMIT_FORBIDDEN,
                    )
                    nextMembers.remove(id)
                    rotate = true
                }
                is TeamOperation.ProjectRecoveryAdd -> {
                    val id = TeamSuite.hexEncode(o.custodian)
                    protocolCheck(
                        activeRecovery(nextDevices, 4) == null &&
                            !keysUsed(nextDevices, o.keys) &&
                            !keysUsed(teamState.devices, o.keys),
                        ProtocolReason.INVALID_COMMIT,
                    )
                    protocolCheck(
                        (isLead || c.seq == 0L || d.kind == 4) && d.account == id,
                        ProtocolReason.COMMIT_FORBIDDEN,
                    )
                    nextDevices[TeamSuite.hexEncode(TeamSuite.deviceId(o.keys))] = ChainDevice(
                        sign = o.keys.sign,
                        kem = o.keys.kem,
                        kind = 4,
                        account = id,
                        revoked = false,
                        added = c.seq,
                    )
                    rotate = true
                }
                is TeamOperation.ProjectRecoveryRevoke -> {
                    val id = TeamSuite.hexEncode(o.device)
                    val old = b.devices[id]
                    protocolCheck(old != null && nextDevices[id]?.revoked != true, ProtocolReason.INVALID_COMMIT)
                    val oldDev = old!!
                    when {
                        auto -> protocolCheck(
                            !lead(b, teamState, oldDev.account) ||
                                c.ops.any { it is TeamOperation.ProjectRevokeMember && TeamSuite.hexEncode(it.account) == oldDev.account },
                            ProtocolReason.COMMIT_FORBIDDEN,
                        )
                        d.kind == 5 -> protocolCheck(!lead(b, teamState, oldDev.account), ProtocolReason.COMMIT_FORBIDDEN)
                        else -> protocolCheck(d.kind == 4 || isLead, ProtocolReason.COMMIT_FORBIDDEN)
                    }
                    nextDevices[id] = oldDev.copy(revoked = true)
                    rotate = true
                }
                is TeamOperation.TeamRotate -> {
                    protocolCheck(i == c.ops.lastIndex, ProtocolReason.INVALID_COMMIT)
                    protocolCheck(o.epoch == b.epoch + 1L, ProtocolReason.STALE_EPOCH)
                    val tempState = ChainState(
                        scope = b.scope,
                        mode = b.mode,
                        recovery = nextRecovery,
                        owner = nextOwner,
                        head = b.head,
                        teamHead = c.teamHead,
                        members = nextMembers,
                        devices = nextDevices,
                        epoch = nextEpoch,
                        check = nextCheck,
                        recipients = nextRecipients,
                        publications = nextPublications,
                    )
                    nextRecipients = recipientIds(tempState, tempState)
                    protocolCheck(
                        TeamSuite.equalConstantTime(TeamSuite.recipientsHash(nextRecipients), o.recipients),
                        ProtocolReason.INVALID_RECIPIENTS,
                    )
                    nextEpoch = o.epoch
                    nextCheck = o.check
                    rotated = true
                }
                is TeamOperation.ProjectRotate -> {
                    protocolCheck(i == c.ops.lastIndex, ProtocolReason.INVALID_COMMIT)
                    protocolCheck(o.epoch == b.epoch + 1L, ProtocolReason.STALE_EPOCH)
                    if (user && c.seq != 0L) protocolCheck(active(b, teamState, d.account), ProtocolReason.COMMIT_FORBIDDEN)
                    nextRecipients = recipientIdsInternal(true, nextMembers, nextDevices, teamState)
                    protocolCheck(
                        TeamSuite.equalConstantTime(TeamSuite.recipientsHash(nextRecipients), o.recipients),
                        ProtocolReason.INVALID_RECIPIENTS,
                    )
                    nextEpoch = o.epoch
                    nextCheck = o.check
                    rotated = true
                }
                is TeamOperation.TeamPublish -> {
                    protocolCheck(c.seq != 0L && admin, ProtocolReason.COMMIT_FORBIDDEN)
                    protocolCheck(
                        c.ops.last().code != 8 && validObjectIdInternal(b.scope, nextPublications, o.type, o.objectId),
                        ProtocolReason.INVALID_COMMIT,
                    )
                    val key = objectKey(o.type, o.objectId)
                    protocolCheck(o.version == (nextPublications[key]?.version ?: 0L) + 1L, ProtocolReason.INVALID_COMMIT)
                    val bHead = protocolRequireNotNull(b.head, ProtocolReason.INVALID_COMMIT)
                    nextPublications[key] = ChainPublication(
                        type = o.type,
                        id = o.objectId,
                        version = o.version,
                        digest = o.digest,
                        signer = c.signer,
                        previous = bHead,
                        team = bHead,
                    )
                }
                is TeamOperation.ProjectPublish -> {
                    protocolCheck(c.seq != 0L && isLead, ProtocolReason.COMMIT_FORBIDDEN)
                    protocolCheck(
                        c.ops.last().code != 27 && validObjectIdInternal(b.scope, nextPublications, o.type, o.objectId),
                        ProtocolReason.INVALID_COMMIT,
                    )
                    val key = objectKey(o.type, o.objectId)
                    protocolCheck(o.version == (nextPublications[key]?.version ?: 0L) + 1L, ProtocolReason.INVALID_COMMIT)
                    val bHead = protocolRequireNotNull(b.head, ProtocolReason.INVALID_COMMIT)
                    val tHead = protocolRequireNotNull(c.teamHead, ProtocolReason.INVALID_COMMIT)
                    nextPublications[key] = ChainPublication(
                        type = o.type,
                        id = o.objectId,
                        version = o.version,
                        digest = o.digest,
                        signer = c.signer,
                        previous = bHead,
                        team = tHead,
                    )
                }
            }
        }

        if (isProject) {
            for (id in nextMembers.keys) {
                protocolCheck(isActiveInMaps(true, nextMembers, teamState.members, id), ProtocolReason.INVALID_COMMIT)
            }
            protocolCheck(
                auto || nextMembers.isEmpty() || nextMembers.keys.any { isLeadInMaps(true, nextMembers, teamState.members, it) },
                ProtocolReason.INVALID_COMMIT,
            )
            val r = activeRecovery(nextDevices, 4)
            protocolCheck(r == null || isLeadInMaps(true, nextMembers, teamState.members, r.account), ProtocolReason.INVALID_COMMIT)
            if (b.recipients.any { id -> teamState.devices[TeamSuite.hexEncode(id)]?.revoked == true }) {
                rotate = true
            }
        } else {
            protocolCheck(
                nextMembers.containsKey(nextOwner) &&
                    activeRecovery(nextDevices, 3) != null &&
                    (activeRecovery(nextDevices, 5) != null) == (nextRecovery == 2),
                ProtocolReason.INVALID_COMMIT,
            )
            for (dev in nextDevices.values) {
                if (dev.kind <= 2 && !dev.revoked) {
                    protocolCheck(nextMembers.containsKey(dev.account), ProtocolReason.INVALID_COMMIT)
                }
            }
        }

        protocolCheck(!rotate || rotated, ProtocolReason.STALE_EPOCH)
        return ChainState(
            scope = b.scope,
            mode = b.mode,
            recovery = nextRecovery,
            owner = nextOwner,
            head = ChainHead(c.seq, TeamSuite.digest("commit-hash", record.body)),
            teamHead = c.teamHead,
            members = nextMembers,
            devices = nextDevices,
            recovering = nextRecovering,
            epoch = nextEpoch,
            check = nextCheck,
            recipients = nextRecipients,
            publications = nextPublications,
        )
    }

    fun receive(
        b: ChainState,
        record: SignedRecord,
        receipt: ByteArray,
        publicKeys: List<ByteArray>,
        team: ChainState? = null,
    ): ChainState {
        val next = apply(b, record, team)
        TeamSuite.verifyReceipt(next.scope, next.head!!, receipt, publicKeys)
        return next
    }

    fun replay(
        maintenance: Boolean,
        b: ChainState?,
        record: SignedRecord,
        receipt: ByteArray,
        publicKeys: List<ByteArray>,
        team: ChainState? = null,
        storedHash: ByteArray? = null,
    ): ChainState {
        protocolCheck(maintenance && b != null && b.head != null, ProtocolReason.COMMIT_FORBIDDEN)
        val state = b!!
        val c = TeamCommitCodec.parseCommit(record.body)
        protocolCheck(TeamSuite.sameScope(state.scope, c.scope()))
        val hash = TeamSuite.digest("commit-hash", record.body)
        TeamSuite.verifyReceipt(state.scope, ChainHead(c.seq, hash), receipt, publicKeys)
        if (storedHash != null) {
            protocolCheck(
                TeamSuite.equalConstantTime(storedHash, hash) && c.seq <= state.head!!.seq,
                ProtocolReason.CHAIN_CONFLICT,
            )
            return state
        }
        return receive(state, record, receipt, publicKeys, team)
    }

    fun checkEnvelopes(state: ChainState, envelopes: Map<String, ByteArray>) {
        protocolCheck(
            state.recipients.size == envelopes.size &&
                state.recipients.all { id -> envelopes[TeamSuite.hexEncode(id)]?.size == 80 },
            ProtocolReason.INVALID_RECIPIENTS,
        )
    }
}
