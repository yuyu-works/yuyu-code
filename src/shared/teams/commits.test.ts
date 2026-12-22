import { describe, expect, it } from 'vitest'
import { randomBytes } from '@noble/hashes/utils.js'
import { apply } from '../team-crypto/chain'
import { openEnvelope } from '../team-crypto/envelope'
import { decodeCode, recovery, recoveryCode } from '../team-crypto/identity'
import { deviceID, generateDevice } from '../team-crypto/suite'
import {
  buildProjectAutoRekeyCommit,
  buildProjectEmptyRecoveryBatchCommit,
  buildProjectGenesisCommits,
  buildProjectMemberGrantOrRoleCommit,
  buildProjectMemberRevokeCommit,
  buildProjectPublishControlCommit,
  buildTeamAddMemberAndDeviceCommit,
  buildTeamAddOwnDeviceCommit,
  buildTeamGenesisCommit,
  buildTeamPublishControlCommit,
  buildTeamRecoveryCommit,
  buildTeamRemoveMemberCommit,
  buildTeamRoleChangeCommit,
  buildTeamTransferOwnerCommit,
  bytesToUuid,
  generateUuidV4,
  pickRecoveryVerifyGroups,
  signTransferAccept,
  uuidToBytes,
  verifyRecoveryGroups,
} from './commits'
import { encodeProjectMetadata, encodeWithdrawalList } from './payloads'

describe('team v5.1 commit builders', () => {
  const instanceId = generateUuidV4()
  const teamId = generateUuidV4()
  const ownerId = generateUuidV4()
  const memberId = generateUuidV4()

  it('builds verifiable team genesis, member join, own-device add, role demotion, transfer, and recovery commits', async () => {
    const ownerDev = generateDevice()
    const teamRecoverySeed = randomBytes(32)
    const ytrk = recoveryCode(teamRecoverySeed, 3)

    // Recovery code 4-group verification works and rejects wrong input.
    const groups = pickRecoveryVerifyGroups(ytrk, () => 0.25)
    expect(groups).toHaveLength(4)
    expect(
      verifyRecoveryGroups(
        ytrk,
        groups.map((g) => ({ index: g.index, value: g.expected })),
      ),
    ).toBe(true)
    expect(
      verifyRecoveryGroups(
        ytrk,
        groups.map((g, idx) => ({ index: g.index, value: idx === 0 ? '0000' : g.expected })),
      ),
    ).toBe(false)

    // 1. Team genesis (members-only, hosted).
    const genesis = await buildTeamGenesisCommit({
      instanceId,
      teamId,
      mode: 1,
      recoveryMode: 1,
      ownerAccountId: ownerId,
      ownerDevice: ownerDev,
      ownerDeviceKind: 1,
      teamRecoverySeed,
    })
    expect(genesis.nextState.epoch).toBe(1)
    expect(genesis.envelopes.size).toBe(2) // owner device + kind 3
    // Owner device can open its own epoch-1 TK envelope.
    const ownerDevId = bytesToUuid(deviceID(ownerDev))
    const openedTk1 = await openEnvelope(
      {
        instance: uuidToBytes(instanceId),
        team: uuidToBytes(teamId),
        epoch: 1,
        recipient: deviceID(ownerDev),
        check: genesis.nextState.check!,
      },
      ownerDev.secret,
      genesis.envelopes.get(ownerDevId)!,
    )
    expect(openedTk1).toEqual(genesis.epochKey)

    // 2. Add member + member's first device (method 3 link verification).
    const memberDev1 = generateDevice()
    const join = await buildTeamAddMemberAndDeviceCommit({
      state: genesis.nextState,
      signer: ownerDev,
      memberAccountId: memberId,
      memberDevice: memberDev1,
      memberDeviceKind: 1,
      method: 3,
      requestId: generateUuidV4(),
    })
    expect(join.nextState.epoch).toBe(2)
    expect(join.envelopes.size).toBe(3)

    // 3. Member adds own second device (method 1 QR) without rotating TK.
    const memberDev2 = generateDevice()
    const ownAdd = buildTeamAddOwnDeviceCommit({
      state: join.nextState,
      signer: memberDev1,
      accountId: memberId,
      newDevice: memberDev2,
      newDeviceKind: 2,
      method: 1,
      requestId: generateUuidV4(),
    })
    expect(ownAdd.nextState.epoch).toBe(2)

    // 4. Promote member to admin (no rotation), then demote back to member (must rotate).
    const promo = await buildTeamRoleChangeCommit({
      state: ownAdd.nextState,
      signer: ownerDev,
      accountId: memberId,
      newRole: 'admin',
    })
    expect(promo.nextState.epoch).toBe(2)
    expect(promo.envelopes).toBeUndefined()

    const demo = await buildTeamRoleChangeCommit({
      state: promo.nextState,
      signer: ownerDev,
      accountId: memberId,
      newRole: 'member',
    })
    expect(demo.nextState.epoch).toBe(3)
    expect(demo.envelopes?.size).toBe(4)

    // 5. Team control object publish (op 9 type 5 withdrawal list).
    const withdrawalPublish = buildTeamPublishControlCommit({
      state: demo.nextState,
      signer: ownerDev,
      epochKey: demo.epochKey!,
      payload: encodeWithdrawalList({ entries: [] }),
    })
    expect(withdrawalPublish.nextState.head?.[0]).toBe(5)

    // 6. Atomic single-commit owner transfer (pre-sign transfer-accept + replace kind 3 + rotate).
    const newYtrkSeed = randomBytes(32)
    const newYtrkKeys = recovery(newYtrkSeed, 3)
    const oldYtrkKeys = recovery(decodeCode(ytrk, 3), 3)
    const accept = signTransferAccept({
      instanceId,
      teamId,
      newOwnerAccountId: memberId,
      oldRecoveryDeviceId: bytesToUuid(deviceID(oldYtrkKeys)),
      newRecoveryKeys: newYtrkKeys,
      acceptDevice: memberDev1,
      issuedTeamHead: withdrawalPublish.nextState.head!,
    })
    const transfer = await buildTeamTransferOwnerCommit({
      state: withdrawalPublish.nextState,
      signer: ownerDev,
      newOwnerAccountId: memberId,
      acceptDeviceId: bytesToUuid(deviceID(memberDev1)),
      acceptSignature: accept.signature,
      newRecoveryKeys: newYtrkKeys,
    })
    expect(transfer.nextState.owner).toBe(Buffer.from(uuidToBytes(memberId)).toString('hex'))
    expect(transfer.nextState.epoch).toBe(4)

    // 7. Team recovery using kind 3 (replaces new owner's devices and rotates kind 3).
    const replacementOwnerDev = generateDevice()
    const freshYtrkSeed = randomBytes(32)
    const recovered = await buildTeamRecoveryCommit({
      state: transfer.nextState,
      oldRecoverySeed: newYtrkSeed,
      newOwnerDevice: replacementOwnerDev,
      newOwnerDeviceKind: 1,
      newRecoverySeed: freshYtrkSeed,
    })
    expect(recovered.nextState.epoch).toBe(5)
    expect(
      recovered.nextState.devices.get(Buffer.from(deviceID(memberDev1)).toString('hex'))?.revoked,
    ).toBe(true)
    expect(
      recovered.nextState.devices.get(Buffer.from(deviceID(memberDev2)).toString('hex'))?.revoked,
    ).toBe(true)
  })

  it('builds project genesis (seq 0 + seq 1), member grant/revoke, control publish, and >64-member empty recovery batches', async () => {
    const ownerDev = generateDevice()
    const teamRecoverySeed = randomBytes(32)
    const teamGen = await buildTeamGenesisCommit({
      instanceId,
      teamId,
      mode: 1,
      recoveryMode: 1,
      ownerAccountId: ownerId,
      ownerDevice: ownerDev,
      ownerDeviceKind: 1,
      teamRecoverySeed,
    })

    const memberDev = generateDevice()
    const teamWithMember = await buildTeamAddMemberAndDeviceCommit({
      state: teamGen.nextState,
      signer: ownerDev,
      memberAccountId: memberId,
      memberDevice: memberDev,
      memberDeviceKind: 1,
      method: 4,
      requestId: generateUuidV4(),
    })

    // Project genesis with optional YPRK enabled.
    const projectId = generateUuidV4()
    const projectRecoverySeed = randomBytes(32)
    const projGen = await buildProjectGenesisCommits({
      teamState: teamWithMember.nextState,
      projectId,
      creatorAccountId: ownerId,
      signer: ownerDev,
      metadataPayload: encodeProjectMetadata({ name: 'Mobile App', description: 'Main app' }),
      projectRecoverySeed,
    })
    expect(projGen.genesisState.head?.[0]).toBe(0)
    expect(projGen.metadataState.head?.[0]).toBe(1)
    expect(projGen.envelopes.size).toBe(2) // owner device + kind 4

    // Grant member to project, then revoke with field 10 auto-rekey.
    const granted = await buildProjectMemberGrantOrRoleCommit({
      projectState: projGen.metadataState,
      teamState: teamWithMember.nextState,
      signer: ownerDev,
      accountId: memberId,
      role: 'member',
    })
    expect(granted.nextState.epoch).toBe(2)
    expect(granted.envelopes?.size).toBe(3)

    // Remove member from team with field 12 anchor pointing at project head.
    const teamRemoved = await buildTeamRemoveMemberCommit({
      state: teamWithMember.nextState,
      signer: ownerDev,
      accountId: memberId,
      reason: 'removed',
      anchors: [{ projectId, head: granted.nextState.head! }],
    })
    expect(teamRemoved.nextState.epoch).toBe(3)

    // Revoke member from project referencing updated team head.
    const projRevoked = await buildProjectMemberRevokeCommit({
      projectState: granted.nextState,
      teamState: teamRemoved.nextState,
      signer: ownerDev,
      accountId: memberId,
      reason: 'team-removed',
    })
    expect(projRevoked.nextState.epoch).toBe(3)

    // Update project metadata control object (op 28, version 2).
    const metaV2 = buildProjectPublishControlCommit({
      projectState: projRevoked.nextState,
      teamState: teamRemoved.nextState,
      signer: ownerDev,
      epochKey: projRevoked.epochKey,
      objectType: 1,
      objectId: projectId,
      payload: encodeProjectMetadata({ name: 'Mobile App v2' }),
    })
    expect(metaV2.nextState.head?.[0]).toBe(4)

    // Empty-project recovery: add another member to team, remove original creator from team?
    // Test empty-project recovery helper by granting lead to a second member who later leaves,
    // leaving 0 active project members while owner still exists in team.
    const thirdId = generateUuidV4()
    const thirdDev = generateDevice()
    const teamWithThird = await buildTeamAddMemberAndDeviceCommit({
      state: teamRemoved.nextState,
      signer: ownerDev,
      memberAccountId: thirdId,
      memberDevice: thirdDev,
      memberDeviceKind: 1,
      method: 4,
      requestId: generateUuidV4(),
    })
    const fourthId = generateUuidV4()
    const fourthDev = generateDevice()
    const teamWithFourth = await buildTeamAddMemberAndDeviceCommit({
      state: teamWithThird.nextState,
      signer: ownerDev,
      memberAccountId: fourthId,
      memberDevice: fourthDev,
      memberDeviceKind: 1,
      method: 4,
      requestId: generateUuidV4(),
    })

    // Promote thirdId to team admin, create a project owned by thirdId (with YPRK), then remove thirdId from team.
    const thirdAdmin = await buildTeamRoleChangeCommit({
      state: teamWithFourth.nextState,
      signer: ownerDev,
      accountId: thirdId,
      newRole: 'admin',
    })
    const emptyProjId = generateUuidV4()
    const emptyProjYprk = randomBytes(32)
    const emptyProj = await buildProjectGenesisCommits({
      teamState: thirdAdmin.nextState,
      projectId: emptyProjId,
      creatorAccountId: thirdId,
      signer: thirdDev,
      metadataPayload: encodeProjectMetadata({ name: 'Legacy Archive' }),
      projectRecoverySeed: emptyProjYprk,
    })
    const teamAfterThirdLeaves = await buildTeamRemoveMemberCommit({
      state: thirdAdmin.nextState,
      signer: ownerDev,
      accountId: thirdId,
      reason: 'removed',
      anchors: [{ projectId: emptyProjId, head: emptyProj.metadataState.head! }],
    })

    // Now emptyProj has 0 active project members; recover with kind 4 appointing fourthId as lead.
    const recoveredBatch = await buildProjectEmptyRecoveryBatchCommit({
      projectState: emptyProj.metadataState,
      teamState: teamAfterThirdLeaves.nextState,
      projectRecoverySeed: emptyProjYprk,
      newLeadAccountId: fourthId,
    })
    expect(recoveredBatch.isFinal).toBe(true)
    expect(recoveredBatch.nextState.recovering).toBe(false)
    expect(recoveredBatch.nextState.members.size).toBe(1)
    expect(recoveredBatch.envelopes?.size).toBe(1) // fourthDev only (old kind 4 revoked)
    // Verify the commit cleanly replays with raw apply().
    const replayed = apply(
      emptyProj.metadataState,
      { body: recoveredBatch.body, signature: recoveredBatch.signature },
      teamAfterThirdLeaves.nextState,
    )
    expect(replayed.epoch).toBe(2)
  })

  it('splits empty-project recovery into intermediate (64) and final batches when >64 members departed', async () => {
    const ownerDev = generateDevice()
    const teamGen = await buildTeamGenesisCommit({
      instanceId,
      teamId,
      mode: 1,
      recoveryMode: 1,
      ownerAccountId: ownerId,
      ownerDevice: ownerDev,
      ownerDeviceKind: 1,
      teamRecoverySeed: randomBytes(32),
    })
    const creatorId = generateUuidV4()
    const creatorDev = generateDevice()
    let teamState = (
      await buildTeamAddMemberAndDeviceCommit({
        state: teamGen.nextState,
        signer: ownerDev,
        memberAccountId: creatorId,
        memberDevice: creatorDev,
        memberDeviceKind: 1,
        method: 4,
        requestId: generateUuidV4(),
      })
    ).nextState
    teamState = (
      await buildTeamRoleChangeCommit({
        state: teamState,
        signer: ownerDev,
        accountId: creatorId,
        newRole: 'admin',
      })
    ).nextState

    const replacementId = generateUuidV4()
    const replacementDev = generateDevice()
    teamState = (
      await buildTeamAddMemberAndDeviceCommit({
        state: teamState,
        signer: ownerDev,
        memberAccountId: replacementId,
        memberDevice: replacementDev,
        memberDeviceKind: 1,
        method: 4,
        requestId: generateUuidV4(),
      })
    ).nextState

    const projId = generateUuidV4()
    const projYprk = randomBytes(32)
    let projState = (
      await buildProjectGenesisCommits({
        teamState,
        projectId: projId,
        creatorAccountId: creatorId,
        signer: creatorDev,
        metadataPayload: encodeProjectMetadata({ name: 'Large Departed Project' }),
        projectRecoverySeed: projYprk,
      })
    ).metadataState

    // Simulate 64 extra departed project members (total 65 departed including creator) so we exercise
    // the 64-entry batch cap without running ~4,000 redundant setup HPKE seals.
    const extraMembers = new Map(projState.members)
    for (let i = 0; i < 64; i++) {
      const departedHex = Buffer.from(uuidToBytes(generateUuidV4())).toString('hex')
      extraMembers.set(departedHex, { role: 1, since: 1, epoch: 1, added: 1, roleSeq: 1 })
    }
    projState = { ...projState, members: extraMembers }
    teamState = (
      await buildTeamRemoveMemberCommit({
        state: teamState,
        signer: ownerDev,
        accountId: creatorId,
        reason: 'removed',
      })
    ).nextState

    // Batch 1: revokes 64 departed members with recovering = true, no rotation yet.
    const batch1 = await buildProjectEmptyRecoveryBatchCommit({
      projectState: projState,
      teamState,
      projectRecoverySeed: projYprk,
      newLeadAccountId: replacementId,
    })
    expect(batch1.isFinal).toBe(false)
    expect(batch1.nextState.recovering).toBe(true)
    expect(batch1.nextState.members.size).toBe(1)
    expect(batch1.envelopes).toBeUndefined()
    expect(
      apply(projState, { body: batch1.body, signature: batch1.signature }, teamState).recovering,
    ).toBe(true)

    // Batch 2: revokes remaining 1 departed member, appoints replacementId as lead, revokes kind 4, rotates PK.
    const batch2 = await buildProjectEmptyRecoveryBatchCommit({
      projectState: batch1.nextState,
      teamState,
      projectRecoverySeed: projYprk,
      newLeadAccountId: replacementId,
    })
    expect(batch2.isFinal).toBe(true)
    expect(batch2.nextState.recovering).toBe(false)
    expect(batch2.nextState.members.size).toBe(1)
    expect(batch2.envelopes?.size).toBe(1)
    expect(
      apply(batch1.nextState, { body: batch2.body, signature: batch2.signature }, teamState).epoch,
    ).toBe(2)
  })

  it('builds project automatic rekey commits with op 23, custodian op 25, op 27, and field 10 events', async () => {
    const instanceId = generateUuidV4()
    const teamId = generateUuidV4()
    const ownerId = generateUuidV4()
    const memberId = generateUuidV4()
    const ownerDev = generateDevice()
    const memberDev = generateDevice()

    const teamGen = await buildTeamGenesisCommit({
      instanceId,
      teamId,
      mode: 2,
      recoveryMode: 1,
      ownerAccountId: ownerId,
      ownerDevice: ownerDev,
      ownerDeviceKind: 1,
      teamRecoverySeed: randomBytes(32),
    })
    let teamState = (
      await buildTeamAddMemberAndDeviceCommit({
        state: teamGen.nextState,
        signer: ownerDev,
        memberAccountId: memberId,
        memberDevice: memberDev,
        memberDeviceKind: 1,
        method: 4,
        requestId: generateUuidV4(),
      })
    ).nextState

    const projId = generateUuidV4()
    const yprk = randomBytes(32)
    const projGen = await buildProjectGenesisCommits({
      teamState,
      projectId: projId,
      creatorAccountId: ownerId,
      signer: ownerDev,
      metadataPayload: encodeProjectMetadata({ name: 'Rekey Project' }),
      projectRecoverySeed: yprk,
    })
    const projWithMember = await buildProjectMemberGrantOrRoleCommit({
      projectState: projGen.metadataState,
      teamState,
      signer: ownerDev,
      accountId: memberId,
      role: 'member',
    })

    // Remove member from team -> member auto-rekeys project with field 10 & op 23 + op 27.
    teamState = (
      await buildTeamRemoveMemberCommit({
        state: teamState,
        signer: ownerDev,
        accountId: memberId,
        reason: 'removed',
      })
    ).nextState
    const taskId = generateUuidV4()
    const rekeyed = await buildProjectAutoRekeyCommit({
      projectState: projWithMember.nextState,
      teamState,
      signer: ownerDev,
      removals: [{ accountId: memberId, reason: 'team-removed' }],
      eventIds: [taskId],
    })
    expect(rekeyed.nextState.epoch).toBe(projWithMember.nextState.epoch + 1)
    expect(rekeyed.nextState.members.size).toBe(1)
    // Pure rotation-only task (e.g. wrap_limit / device_revoked) also passes with field 10.
    const rotTaskId = generateUuidV4()
    const rotatedOnly = await buildProjectAutoRekeyCommit({
      projectState: rekeyed.nextState,
      teamState,
      signer: ownerDev,
      removals: [],
      eventIds: [rotTaskId],
    })
    expect(rotatedOnly.nextState.epoch).toBe(rekeyed.nextState.epoch + 1)
  })
})
