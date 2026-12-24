package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainPublication
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommitCodec
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.teamcrypto.VerifiedCommit
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.util.TreeMap

/** One signed record this phone has checked, with the server's receipt for it. */
internal class LedgerEntry(val record: SignedRecord, val receipt: ByteArray, val verified: VerifiedCommit)

/**
 * The signed records of a team, or of one of its projects, which go by those of [team]. Each is
 * checked as it is taken in, from the first on. One that does not pass is thrown out with a
 * [TeamCryptoException] and changes nothing here.
 */
internal class TeamLedger(val scope: Scope, private val mode: Int, private val team: TeamLedger? = null) {
    private val kept = ArrayList<LedgerEntry>()
    private val states = TreeMap<Long, ChainState>()
    private val passing = ArrayDeque<Long>()
    private val checks = HashMap<Long, ByteArray>()
    private val published = HashMap<String, HashMap<Long, ChainPublication>>()

    init {
        require((scope.project == null) == (team == null)) { "A project goes by its team" }
    }

    val entries: List<LedgerEntry> get() = kept
    val size: Long get() = kept.size.toLong()

    /** Who is in and which devices are, after the last record. Null before the first. */
    var state: ChainState? = null
        private set

    val head: ChainHead? get() = state?.head

    /**
     * Checks the next record and takes it in. Without [receiptKeys] the receipt is not checked again,
     * which is only for what this phone kept itself.
     */
    fun append(record: SignedRecord, receipt: ByteArray, receiptKeys: List<ByteArray>?): LedgerEntry {
        val commit = TeamCommitCodec.parseCommit(record.body)
        val before = state ?: TeamChain.initial(scope, mode)
        val teamState = team?.stateFor(commit.teamHead)
        val after = if (receiptKeys == null) {
            TeamChain.apply(before, record, teamState)
        } else {
            TeamChain.receive(before, record, receipt, receiptKeys, teamState)
        }
        // The first record of a team brings the device that signs it.
        val signer = TeamSuite.hexEncode(commit.signer).let { (teamState ?: before).devices[it] ?: after.devices[it] }
        val account = signer?.takeIf { it.kind <= MAX_PERSONAL_KIND }?.let { TeamSuite.hexDecode(it.account) }
        val entry = LedgerEntry(record, receipt, VerifiedCommit(commit, after.head!!.hash, account))
        for (op in commit.ops) {
            when (op) {
                is TeamOperation.TeamRotate -> checks[op.epoch] = op.check
                is TeamOperation.ProjectRotate -> checks[op.epoch] = op.check
                is TeamOperation.TeamPublish -> announce(after, op.type, op.objectId)
                is TeamOperation.ProjectPublish -> announce(after, op.type, op.objectId)
                else -> Unit
            }
        }
        kept.add(entry)
        state = after
        keep(commit.seq, after)
        return entry
    }

    private fun announce(after: ChainState, type: Int, id: ByteArray) {
        val key = TeamChain.objectKey(type, id)
        val publication = after.publications.getValue(key)
        published.getOrPut(key) { HashMap() }[publication.version] = publication
    }

    /** What the records said right after number [seq]. */
    fun stateAt(seq: Long): ChainState {
        if (seq !in 0 until size) throw TeamCryptoException(ProtocolReason.SYNC_REQUIRED)
        val (from, known) = states.floorEntry(seq)!!
        if (from == seq) return known
        var state = known
        for (at in from + 1..seq) {
            val entry = kept[at.toInt()]
            state = TeamChain.apply(state, entry.record, team?.stateFor(entry.verified.commit.teamHead))
        }
        keep(seq, state)
        return state
    }

    /** A state repeats every member and device, so only some stay. The first of all is one of them. */
    private fun keep(seq: Long, state: ChainState) {
        if (states.put(seq, state) != null || seq % STATE_STEP == 0L) return
        passing.addLast(seq)
        if (passing.size > STATE_STEP) states.remove(passing.removeFirst())
    }

    /** The state something goes by. One this phone does not have yet is no contradiction. */
    fun stateFor(named: ChainHead?): ChainState {
        if (named == null) throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
        if (named.seq >= size) throw TeamCryptoException(ProtocolReason.SYNC_REQUIRED)
        if (!holds(named)) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
        return stateAt(named.seq)
    }

    /** Whether [head] is one of these records. */
    fun holds(head: ChainHead): Boolean =
        head.seq in 0 until size && kept[head.seq.toInt()].verified.hash.contentEquals(head.hash)

    /** What a key of generation [epoch] must match, or null when no such generation was signed. */
    fun checkOf(epoch: Long): ByteArray? = checks[epoch]

    /** The newest generation of keys that was signed when the team had records up to before number [teamSeq]. */
    fun epochBefore(teamSeq: Long): Long = kept.asReversed().asSequence().map { it.verified.commit }
        .filter { (it.teamHead?.seq ?: it.seq) < teamSeq }
        .flatMap { it.ops }
        .firstNotNullOfOrNull { op ->
            when (op) {
                is TeamOperation.TeamRotate -> op.epoch
                is TeamOperation.ProjectRotate -> op.epoch
                else -> null
            }
        } ?: 0

    /** How version [version] of an object was announced, or null when it was not. */
    fun publicationOf(key: String, version: Long): ChainPublication? = published[key]?.get(version)

    fun history(): List<VerifiedCommit> = kept.map { it.verified }

    /** The records as they were received, for the disk. */
    fun encoded(): ByteArray {
        val out = ByteArrayOutputStream()
        DataOutputStream(out).use { data ->
            data.write(scope.instance)
            data.write(scope.team)
            data.writeBoolean(scope.project != null)
            scope.project?.let(data::write)
            data.writeByte(mode)
            data.writeInt(kept.size)
            for (entry in kept) {
                for (part in listOf(entry.record.body, entry.record.signature, entry.receipt)) {
                    data.writeInt(part.size)
                    data.write(part)
                }
            }
        }
        return out.toByteArray()
    }

    companion object {
        /** Computers and phones, as opposed to the identities a recovery code stands for. */
        const val MAX_PERSONAL_KIND = 2

        private const val STATE_STEP = 64L
        private const val ID_BYTES = 16

        /** Builds up again what [encoded] gave, checking every record on the way. */
        @Throws(IOException::class, TeamCryptoException::class)
        fun restored(encoded: ByteArray, team: TeamLedger? = null): TeamLedger {
            val data = DataInputStream(ByteArrayInputStream(encoded))
            fun bytes(size: Int): ByteArray {
                if (size !in 0..data.available()) throw IOException("A kept record is cut short")
                return ByteArray(size).also(data::readFully)
            }
            val scope = Scope(bytes(ID_BYTES), bytes(ID_BYTES), if (data.readBoolean()) bytes(ID_BYTES) else null)
            if ((scope.project == null) != (team == null)) throw IOException("Not the records of this")
            val ledger = TeamLedger(scope, data.readUnsignedByte(), team)
            repeat(data.readInt()) {
                val record = SignedRecord(bytes(data.readInt()), bytes(data.readInt()))
                ledger.append(record, receipt = bytes(data.readInt()), receiptKeys = null)
            }
            return ledger
        }
    }
}
