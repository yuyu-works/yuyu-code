package com.anzhiyu.yuyucode.android.ui.instances

import com.anzhiyu.yuyucode.android.app.InstanceManager
import com.anzhiyu.yuyucode.android.app.ServerReach
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.RenewalTrouble
import com.anzhiyu.yuyucode.kit.account.SignInRenewal
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What becomes of a company sign-in, up to what the user is told of it. */
class CompanySignInConditionTest {
    private val server = ServerInstance(
        key = ServerInstance.deriveCompanyKey(ORIGIN, ID),
        instanceId = ID,
        origin = ORIGIN,
        mode = InstanceMode.SELF_HOSTED,
        name = "Company",
    )

    private val policy =
        InstancePolicyEvaluator.evaluate(server, clientVersion = "1.2.0", nowMs = 1_797_897_600_000L, managed = null)
    private val signedIn = AccountStatus.SignedIn(
        SignedInAccount(AccountProfile(id = "emp_42", email = ""), subscription = "none", instanceId = ID),
    )

    private fun condition(account: AccountStatus, renewal: SignInRenewal = SignInRenewal()) = serverCondition(
        instance = server,
        policy = policy,
        reach = ServerReach.Answered,
        account = account,
        renewal = renewal,
    )

    @Test
    fun `a renewal that fails for now does not read like the end of the sign-in`() {
        assertEquals(ServerCondition.Ready, condition(signedIn))
        val troubles = mapOf(
            RenewalTrouble.Unreachable to ServerCondition.Unreachable,
            RenewalTrouble.ServerError to ServerCondition.Failing(canSignInAgain = true),
            RenewalTrouble.Unconfirmed to ServerCondition.Unconfirmed,
            RenewalTrouble.UpdateRequired("2.0.0") to
                ServerCondition.UpdateRequired("2.0.0", InstanceManager.effectiveClientVersion()),
        )
        for ((trouble, told) in troubles) assertEquals(told, condition(signedIn, SignInRenewal(trouble)))
        assertTrue(troubles.filterKeys { it !is RenewalTrouble.UpdateRequired }.values.all { it.keepsSignIn })
    }

    /** The app goes on trying by itself, and the browser is there in case the sign-in is over after all. */
    @Test
    fun `a sign-in the server does not renew can be made anew`() {
        for (trouble in listOf(RenewalTrouble.ServerError, RenewalTrouble.Unconfirmed)) {
            val page = serverPage(condition(signedIn, SignInRenewal(trouble)), server, policy)
            assertEquals(
                listOf(ServerAction.TryAgain, ServerAction.SignInAgain, ServerAction.BackToMyComputer),
                listOf(page.primary, page.secondary, page.tertiary),
            )
        }
    }

    @Test
    fun `the end of a sign-in says who ended it`() {
        val ends = mapOf(
            SignedOutReason.EXPIRED to ServerCondition.SignInExpired,
            SignedOutReason.INVALID to ServerCondition.SignInExpired,
            SignedOutReason.REUSED to ServerCondition.SignedOutForSafety,
            SignedOutReason.ACCOUNT_PAGE to ServerCondition.SignedOutElsewhere,
            SignedOutReason.ADMIN to ServerCondition.SignedOutByAdmin,
            SignedOutReason.NO_ACCESS to ServerCondition.NoAccess,
            SignedOutReason.DISABLED to ServerCondition.AccountOff,
            null to ServerCondition.SignedOut,
        )
        assertEquals(SignedOutReason.entries.toSet(), ends.keys.filterNotNull().toSet())
        for ((reason, told) in ends) {
            assertEquals(told, condition(AccountStatus.SignedOut(reason)))
            assertEquals(false, told.keepsSignIn)
        }
    }

    private companion object {
        const val ORIGIN = "https://yuyu.shanque.example"
        const val ID = "7f3a21c9-4e82-4b10-9c3d-0123456789ab"
    }
}
