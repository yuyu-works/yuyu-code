package com.anzhiyu.yuyucode.android.system

import android.app.Activity
import android.app.ActivityOptions
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.window.SplashScreen
import androidx.annotation.StyleRes
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.account.RelayInvalidations
import com.anzhiyu.yuyucode.kit.instance.InstanceSecretStoreFactory
import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.ByteArrayOutputStream
import java.io.File
import java.lang.ref.WeakReference
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume

/**
 * 基于 AndroidKeyStore 的硬件隔离安全存储（AES-256-GCM 封装设备私钥与 OAuth 刷新令牌）。
 * 密钥永不导出，且 AndroidManifest 已设置 allowBackup="false"，不随云备份流向其他设备。
 */
class AndroidSecureStore(
    private val context: Context,
    private val alias: String = DEFAULT_ALIAS,
    private val vaultName: String = VAULT_NAME,
    /** Whether a write may clear a vault whose key is broken for good. Otherwise the write fails. */
    private val startsAnewWhenBroken: Boolean = true,
    private val retryTransientRead: Boolean = true,
) {
    private val prefs = context.getSharedPreferences(vaultName, Context.MODE_PRIVATE)
    private val lock = Any()

    internal companion object {
        const val DEFAULT_ALIAS = "sh.kettu.android.master_key.v1"
        const val VAULT_NAME = "kettu_secure_vault"
    }

    /** Destroys a company instance's isolated SharedPreferences file and AndroidKeyStore master key. */
    fun destroyIsolatedVault() = synchronized(lock) {
        check(alias != DEFAULT_ALIAS && vaultName != VAULT_NAME) {
            "Refusing to destroy the default official keystore vault"
        }
        val cleared = runCatching { prefs.edit().clear().commit() }.getOrDefault(false)
        val deleted = runCatching { context.deleteSharedPreferences(vaultName) }.getOrDefault(false)
        val keyRemoved = runCatching {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (ks.containsAlias(alias)) {
                ks.deleteEntry(alias)
            }
            !ks.containsAlias(alias)
        }.getOrDefault(false)
        cleared && deleted && keyRemoved
    }

    /**
     * 获取或创建硬件隔离 AES-256-GCM 主密钥。
     * - 仅在 KeyStore 明确不存在该别名时才生成新密钥；
     * - [recreateIfPermanentlyBroken] 仅在写入新凭据时设为 true：若旧密钥因系统 OTA/TEE 异常永久损坏，
     *   允许受控删除旧别名并重建，防止用户永远无法重新登录（读取场景严禁删旧密钥）。
     */
    private fun masterKey(recreateIfPermanentlyBroken: Boolean = false): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (ks.containsAlias(alias)) {
            val existing = try {
                ks.getKey(alias, null) as? SecretKey
            } catch (e: Throwable) {
                if (recreateIfPermanentlyBroken && isPermanentKeyCorruption(e)) {
                    resetBrokenMasterKey(ks)
                    null
                } else {
                    throw e
                }
            }
            if (existing != null) return existing
            if (recreateIfPermanentlyBroken) {
                resetBrokenMasterKey(ks)
            } else {
                throw IllegalStateException("AndroidKeyStore alias $alias exists but returned null key") // not a count: a name
            }
        }
        return generateMasterKey()
    }

    /**
     * 主密钥确认永久损坏时，连同依赖旧主密钥的密文一并清理后再重建，
     * 避免新密钥写好账号后，同 vault 里残留的旧 `device-key` 密文在后续读取时持续抛出 AEADBadTagException。
     */
    private fun resetBrokenMasterKey(ks: KeyStore) {
        runCatching { ks.deleteEntry(alias) }
        runCatching { prefs.edit().clear().commit() }
    }

    private fun generateMasterKey(): SecretKey {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    private fun isPermanentKeyCorruption(error: Throwable): Boolean =
        error is android.security.keystore.KeyPermanentlyInvalidatedException ||
            error is java.security.UnrecoverableKeyException ||
            error is java.security.InvalidKeyException

    /**
     * 加密并同步落盘（commit），确保函数返回时刷新令牌与私钥已完整刷入闪存，
     * 避免切后台被系统回收或应用内覆盖更新 SIGKILL 时丢盘导致 refresh_token_reused 掉登录。
     * 若检测到旧主密钥永久损坏，自动重建主密钥一次完成自愈写入，避免陷入永久无法登录死锁。
     */
    fun putBytes(key: String, plain: ByteArray) = synchronized(lock) {
        var lastError: Throwable? = null
        for (attempt in 0 until 2) {
            try {
                val keyObj = masterKey(recreateIfPermanentlyBroken = startsAnewWhenBroken && attempt > 0)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, keyObj)
                val iv = cipher.iv
                val ciphertext = cipher.doFinal(plain)
                val combined = ByteArray(1 + iv.size + ciphertext.size)
                combined[0] = iv.size.toByte()
                System.arraycopy(iv, 0, combined, 1, iv.size)
                System.arraycopy(ciphertext, 0, combined, 1 + iv.size, ciphertext.size)
                val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)
                val ok = prefs.edit().putString(key, encoded).commit()
                if (!ok) {
                    throw java.io.IOException("SharedPreferences commit failed for secure key: $key")
                }
                return@synchronized
            } catch (e: Throwable) {
                lastError = e
                if (attempt == 0) {
                    if (startsAnewWhenBroken && isPermanentKeyCorruption(e)) {
                        runCatching {
                            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                            resetBrokenMasterKey(ks)
                        }
                    } else {
                        try {
                            Thread.sleep(30L)
                        } catch (_: InterruptedException) {
                            Thread.currentThread().interrupt()
                            break
                        }
                    }
                }
            }
        }
        throw IllegalStateException("AndroidSecureStore write failed for key: $key", lastError)
    }

    /**
     * 读取并解密安全条目：
     * - 仅当存储中确实不存在该 key 时返回 `null`；
     * - 若密文存在但 KeyStore 遭遇瞬态故障，单层短重试 2 次后向上抛异常（绝不伪装成 `null`），
     *   防止 `DeviceKeyStore` 误判“无私钥”而生成新私钥覆写原设备私钥；
     * - 对确定性密文损坏（`AEADBadTagException`）立即快速失败不盲目休眠阻塞主线程。
     */
    fun getBytes(key: String): ByteArray? = synchronized(lock) {
        if (!prefs.contains(key)) return@synchronized null
        val raw = prefs.getString(key, null) ?: return@synchronized null
        val combined = try {
            Base64.decode(raw, Base64.NO_WRAP)
        } catch (e: Throwable) {
            throw IllegalStateException("Corrupted base64 in AndroidSecureStore for key: $key", e)
        }
        if (combined.size < 2) {
            throw IllegalStateException("Truncated payload in AndroidSecureStore for key: $key")
        }
        val ivLen = combined[0].toInt() and 0xFF
        if (ivLen <= 0 || 1 + ivLen >= combined.size) {
            throw IllegalStateException("Invalid IV length in AndroidSecureStore for key: $key")
        }
        val iv = combined.copyOfRange(1, 1 + ivLen)
        val ct = combined.copyOfRange(1 + ivLen, combined.size)

        var lastError: Throwable? = null
        for (attempt in 0 until 2) {
            try {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, masterKey(recreateIfPermanentlyBroken = false), GCMParameterSpec(128, iv))
                return@synchronized cipher.doFinal(ct)
            } catch (e: javax.crypto.AEADBadTagException) {
                throw IllegalStateException("AEAD authentication failed for key: $key", e)
            } catch (e: Throwable) {
                lastError = e
                if (isPermanentKeyCorruption(e)) {
                    throw IllegalStateException("Master key permanently corrupted for key: $key", e)
                }
                if (!retryTransientRead) break
                if (attempt == 0) {
                    try {
                        Thread.sleep(30L)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        break
                    }
                }
            }
        }
        throw IllegalStateException("AndroidSecureStore read failed for key: $key", lastError)
    }

    fun putString(key: String, value: String?) {
        if (value == null) remove(key)
        else putBytes(key, value.toByteArray(Charsets.UTF_8))
    }

    fun getString(key: String): String? = runCatching { getBytes(key)?.toString(Charsets.UTF_8) }.getOrNull()

    fun checkedRemove(key: String) = synchronized(lock) {
        check(prefs.edit().remove(key).commit()) { "Could not remove the secure entry" }
    }

    fun remove(key: String) = synchronized(lock) {
        prefs.edit().remove(key).commit()
        Unit
    }
}

/**
 * Provides one hardware-backed [AndroidSecureStore] per server instance using distinct
 * AndroidKeyStore aliases and SharedPreferences vault files so instances never read each other's tokens.
 */
open class AndroidInstanceSecretStoreFactory(
    private val context: Context,
) : InstanceSecretStoreFactory {
    private val lock = Any()
    private val vaults = HashMap<String, AndroidSecureStore>()
    private val relayVaultName = "yuyu_relay_vault_v1"

    fun androidStoreFor(layout: InstanceStorageLayout): AndroidSecureStore = synchronized(lock) {
        vaults.getOrPut(layout.secureVaultName) {
            AndroidSecureStore(
                context = context,
                alias = layout.keystoreAlias,
                vaultName = layout.secureVaultName,
                // A locked relay key can reject a renewal write while the previous grant is still good.
                startsAnewWhenBroken = layout.secureVaultName != relayVaultName,
                // Relay reads have a separate five-second retry window across dials.
                retryTransientRead = layout.secureVaultName != relayVaultName,
            )
        }
    }

    /** The sign-in can be had again when its key breaks, while these may be the only keys to a team. */
    private fun teamVaultFor(layout: InstanceStorageLayout): AndroidSecureStore = synchronized(lock) {
        vaults.getOrPut(layout.teamVaultName) {
            AndroidSecureStore(
                context = context,
                alias = layout.teamKeystoreAlias,
                vaultName = layout.teamVaultName,
                startsAnewWhenBroken = false,
            )
        }
    }

    override fun secretStoreFor(layout: InstanceStorageLayout): SecretStore = storeOver(androidStoreFor(layout))

    /** The store of [secretStoreFor], where deleting throws when the entry could not be removed. */
    open fun checkedStoreFor(layout: InstanceStorageLayout): SecretStore = checkedStoreOver(androidStoreFor(layout))

    private val relayLock = Any()
    private var relayScope = 0L

    /** A separate key and vault for the official relay, independent of sign-in and team keys. */
    fun relayStoreFor(layout: InstanceStorageLayout): SecretStore? {
        if (layout.instanceKey != ServerInstance.OFFICIAL_KEY) return null
        // The previous scope can finish signing out after the official server is selected again.
        val generation = synchronized(relayLock) { ++relayScope }
        val store = try {
            checkedStoreFor(
                layout.copy(
                    keystoreAlias = "com.anzhiyu.yuyucode.android.relay_key.v1",
                    secureVaultName = relayVaultName,
                ),
            )
        } catch (_: Exception) {
            return null
        }
        return object : SecretStore, RelayInvalidations {
            private val markers by lazy { context.getSharedPreferences("yuyu_relay_invalidations_v1", Context.MODE_PRIVATE) }

            override fun readInvalidation(): String? = synchronized(relayLock) {
                if (generation == relayScope) markers.getString("invalid", null) else null
            }

            override fun writeInvalidation(value: String?): Unit = synchronized(relayLock) {
                if (generation == relayScope) check(markers.edit().putString("invalid", value).commit())
            }

            override fun read(account: String): ByteArray? {
                if (!synchronized(relayLock) { generation == relayScope }) return null
                // A locked keystore must not prevent recording a refusal or starting a new scope.
                val bytes = store.read(account)
                return synchronized(relayLock) { if (generation == relayScope) bytes else null }
            }

            override fun write(secret: ByteArray, account: String): Unit = synchronized(relayLock) {
                if (generation == relayScope) store.write(secret, account)
            }

            override fun delete(account: String): Unit = synchronized(relayLock) {
                if (generation == relayScope) store.delete(account)
            }

            override fun add(secret: ByteArray, account: String) = synchronized(relayLock) {
                check(generation == relayScope)
                store.add(secret, account)
            }
        }
    }

    /** Where the keys to a server's teams are. Deleting throws when the entry could not be removed. */
    open fun teamStoreFor(layout: InstanceStorageLayout): SecretStore = checkedStoreOver(teamVaultFor(layout))

    private fun checkedStoreOver(vault: AndroidSecureStore): SecretStore = object : SecretStore by storeOver(vault) {
        override fun delete(account: String) = vault.checkedRemove(account)
    }

    private fun storeOver(vault: AndroidSecureStore): SecretStore = object : SecretStore {
        private val opLock = Any()
        override fun read(account: String): ByteArray? = synchronized(opLock) { vault.getBytes(account) }
        override fun add(secret: ByteArray, account: String): ByteArray = synchronized(opLock) {
            val existing = vault.getBytes(account)
            if (existing != null) return existing
            vault.putBytes(account, secret)
            secret.copyOf()
        }
        override fun write(secret: ByteArray, account: String) = synchronized(opLock) { vault.putBytes(account, secret) }
        override fun delete(account: String) = synchronized(opLock) { vault.remove(account) }
    }

    override fun destroyVault(layout: InstanceStorageLayout) {
        val destroyed = synchronized(lock) {
            listOf(androidStoreFor(layout), teamVaultFor(layout)).also {
                vaults -= setOf(layout.secureVaultName, layout.teamVaultName)
            }
        }
        // Attempt both vaults even when only one can be cleared on this pass.
        val results = destroyed.map { it.destroyIsolatedVault() }
        check(results.all { it }) { "Company vault cleanup is pending" }
    }
}

/** Device authentication readiness for app lock and sensitive-action verification. */
enum class BiometricAvailability {
    READY_BIOMETRIC_OR_CREDENTIAL,
    READY_DEVICE_CREDENTIAL_ONLY,
    NOT_ENROLLED,
    UNAVAILABLE,
}

/** Result of a device owner authentication request, distinguishing cancellation from unavailable/failed checks. */
sealed interface BiometricAuthOutcome {
    data object Confirmed : BiometricAuthOutcome
    data object Cancelled : BiometricAuthOutcome
    data class Unavailable(val needsDeviceSetup: Boolean) : BiometricAuthOutcome
    data class Failed(val errorCode: Int, val message: String) : BiometricAuthOutcome
}

/** User-visible explanation when device authentication cannot complete. */
data class AppLockFailure(
    val message: String,
    val needsDeviceSetup: Boolean = false,
)

/** Classifies [BiometricManager.canAuthenticate] statuses and keyguard state into an actionable availability state. */
internal fun classifyBiometricAvailability(
    combinedStatus: Int,
    credentialStatus: Int,
    isDeviceSecure: Boolean,
): BiometricAvailability = when {
    combinedStatus == BiometricManager.BIOMETRIC_SUCCESS ->
        BiometricAvailability.READY_BIOMETRIC_OR_CREDENTIAL
    credentialStatus == BiometricManager.BIOMETRIC_SUCCESS ->
        BiometricAvailability.READY_DEVICE_CREDENTIAL_ONLY
    !isDeviceSecure ||
        combinedStatus == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ||
        credentialStatus == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ->
        BiometricAvailability.NOT_ENROLLED
    else ->
        BiometricAvailability.UNAVAILABLE
}

/** Maps a [BiometricPrompt] error callback into a typed [BiometricAuthOutcome]. */
internal fun classifyBiometricError(errorCode: Int, message: String): BiometricAuthOutcome = when (errorCode) {
    BiometricPrompt.ERROR_USER_CANCELED,
    BiometricPrompt.ERROR_NEGATIVE_BUTTON,
    BiometricPrompt.ERROR_CANCELED,
    -> BiometricAuthOutcome.Cancelled
    BiometricPrompt.ERROR_NO_BIOMETRICS,
    BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
    BiometricPrompt.ERROR_HW_NOT_PRESENT,
    -> BiometricAuthOutcome.Unavailable(needsDeviceSetup = true)
    else -> BiometricAuthOutcome.Failed(errorCode = errorCode, message = message.trim())
}

/**
 * Shared rule across notifications, Live Updates, widgets, and broadcast receivers:
 * allowing a request from outside Kettu is disabled whenever app lock or approval verification is enabled.
 */
internal fun requiresUnlockToAllowExternally(lockApp: Boolean, confirmApprovals: Boolean): Boolean =
    lockApp || confirmApprovals

/** Formats a user-facing notice for a non-confirmed authentication outcome on the app lock cover. */
internal fun failureForUnlockOutcome(outcome: BiometricAuthOutcome): AppLockFailure? = when (outcome) {
    BiometricAuthOutcome.Confirmed,
    BiometricAuthOutcome.Cancelled,
    -> null
    is BiometricAuthOutcome.Unavailable -> if (outcome.needsDeviceSetup) {
        AppLockFailure(
            message = YuyuStrings.t(
                "Screen lock or biometrics are turned off. Set up a screen lock in Android settings to unlock Kettu.",
            ),
            needsDeviceSetup = true,
        )
    } else {
        AppLockFailure(
            message = YuyuStrings.t("Device verification is unavailable right now. Try again in a moment."),
            needsDeviceSetup = false,
        )
    }
    is BiometricAuthOutcome.Failed -> AppLockFailure(
        message = outcome.message.ifBlank { YuyuStrings.t("Verification failed. Try again.") },
        needsDeviceSetup = false,
    )
}

/** Formats a user-facing notice for a non-confirmed sensitive-action authentication outcome. */
internal fun failureForAuthOutcome(outcome: BiometricAuthOutcome): AppLockFailure? = when (outcome) {
    BiometricAuthOutcome.Confirmed,
    BiometricAuthOutcome.Cancelled,
    -> null
    is BiometricAuthOutcome.Unavailable -> if (outcome.needsDeviceSetup) {
        AppLockFailure(
            message = YuyuStrings.t("Set up biometrics or a screen lock in Android settings first"),
            needsDeviceSetup = true,
        )
    } else {
        AppLockFailure(
            message = YuyuStrings.t("Device verification is unavailable right now. Try again in a moment."),
            needsDeviceSetup = false,
        )
    }
    is BiometricAuthOutcome.Failed -> AppLockFailure(
        message = outcome.message.ifBlank { YuyuStrings.t("Verification failed. Try again.") },
        needsDeviceSetup = false,
    )
}

/** Opens Android's security settings screen (falling back to top-level Settings) so the user can configure a screen lock. */
internal fun openDeviceSecuritySettings(context: Context): Boolean {
    val flags = if (context is Activity) 0 else Intent.FLAG_ACTIVITY_NEW_TASK
    val securityIntent = Intent(Settings.ACTION_SECURITY_SETTINGS).addFlags(flags)
    if (runCatching { context.startActivity(securityIntent) }.isSuccess) return true
    val fallbackIntent = Intent(Settings.ACTION_SETTINGS).addFlags(flags)
    return runCatching { context.startActivity(fallbackIntent) }.isSuccess
}

/** 生物识别与锁屏凭据辅助封装（支持指纹、人脸与设备锁屏密码回退）。 */
object BiometricHelper {
    private const val ALLOWED =
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.BIOMETRIC_WEAK or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL

    private const val CREDENTIAL_ONLY = BiometricManager.Authenticators.DEVICE_CREDENTIAL

    fun availability(context: Context): BiometricAvailability {
        val mgr = BiometricManager.from(context)
        val combined = mgr.canAuthenticate(ALLOWED)
        val credential = mgr.canAuthenticate(CREDENTIAL_ONLY)
        val keyguardSecure = context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
        return classifyBiometricAvailability(
            combinedStatus = combined,
            credentialStatus = credential,
            isDeviceSecure = keyguardSecure,
        )
    }

    fun isAvailable(context: Context): Boolean = when (availability(context)) {
        BiometricAvailability.READY_BIOMETRIC_OR_CREDENTIAL,
        BiometricAvailability.READY_DEVICE_CREDENTIAL_ONLY,
        -> true
        BiometricAvailability.NOT_ENROLLED,
        BiometricAvailability.UNAVAILABLE,
        -> false
    }

    /**
     * Prompts biometric or device-credential verification and reports a typed [BiometricAuthOutcome].
     * Never confirms automatically when no screen lock or authenticator is available.
     */
    fun authenticateOutcome(
        activity: FragmentActivity,
        title: String,
        subtitle: String? = null,
        onResult: (BiometricAuthOutcome) -> Unit,
    ) {
        val allowedAuthenticators = when (availability(activity)) {
            BiometricAvailability.READY_BIOMETRIC_OR_CREDENTIAL -> ALLOWED
            BiometricAvailability.READY_DEVICE_CREDENTIAL_ONLY -> CREDENTIAL_ONLY
            BiometricAvailability.NOT_ENROLLED -> {
                onResult(BiometricAuthOutcome.Unavailable(needsDeviceSetup = true))
                return
            }
            BiometricAvailability.UNAVAILABLE -> {
                onResult(BiometricAuthOutcome.Unavailable(needsDeviceSetup = false))
                return
            }
        }
        var settled = false
        fun finish(outcome: BiometricAuthOutcome) {
            if (settled) return
            settled = true
            onResult(outcome)
        }
        val executor = ContextCompat.getMainExecutor(activity)
        val prompt = BiometricPrompt(
            activity,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    finish(BiometricAuthOutcome.Confirmed)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    finish(classifyBiometricError(errorCode, errString.toString()))
                }

                override fun onAuthenticationFailed() {
                    // Single recognition mismatch lets the system prompt keep retrying.
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .apply { if (!subtitle.isNullOrBlank()) setSubtitle(subtitle) }
            .setAllowedAuthenticators(allowedAuthenticators)
            .build()
        runCatching { prompt.authenticate(info) }.onFailure { err ->
            finish(BiometricAuthOutcome.Failed(BiometricPrompt.ERROR_VENDOR, err.message.orEmpty()))
        }
    }

    fun authenticate(
        activity: FragmentActivity,
        title: String,
        subtitle: String? = null,
        onResult: (Boolean) -> Unit,
    ) {
        authenticateOutcome(activity, title, subtitle) { outcome ->
            onResult(outcome is BiometricAuthOutcome.Confirmed)
        }
    }
}

/** Selectable launcher app icon variants across the Classic and Origami sets. */
enum class YuyuAppIcon(
    val key: String,
    val label: String,
    val aliasName: String,
    val isOrigami: Boolean = false,
) {
    Default("kettu", YuyuBrand.NAME, "com.anzhiyu.yuyucode.android.launcher.DefaultIcon"),
    Ink("ink", "Ink", "com.anzhiyu.yuyucode.android.launcher.InkIcon"),
    Paper("paper", "Paper", "com.anzhiyu.yuyucode.android.launcher.PaperIcon"),
    OrangeFlat("orange-flat", "Orange Flat", "com.anzhiyu.yuyucode.android.launcher.OrangeFlatIcon"),
    InkSheets("ink-sheets", "Ink Sheets", "com.anzhiyu.yuyucode.android.launcher.InkSheetsIcon"),
    PaperSheets("paper-sheets", "Paper Sheets", "com.anzhiyu.yuyucode.android.launcher.PaperSheetsIcon"),
    OrigamiYuyu("origami-kettu", "Origami Yuyu", "com.anzhiyu.yuyucode.android.launcher.OrigamiYuyuIcon", true),
    OrigamiWarm("origami-warm", "Origami Warm", "com.anzhiyu.yuyucode.android.launcher.OrigamiWarmIcon", true),
    OrigamiOrange("origami-orange", "Origami Orange", "com.anzhiyu.yuyucode.android.launcher.OrigamiOrangeIcon", true),
    OrigamiInk("origami-ink", "Origami Ink", "com.anzhiyu.yuyucode.android.launcher.OrigamiInkIcon", true),
    OrigamiPaper("origami-paper", "Origami Paper", "com.anzhiyu.yuyucode.android.launcher.OrigamiPaperIcon", true),
    OrigamiNight("origami-night", "Origami Night", "com.anzhiyu.yuyucode.android.launcher.OrigamiNightIcon", true),
    OrigamiSage("origami-sage", "Origami Sage", "com.anzhiyu.yuyucode.android.launcher.OrigamiSageIcon", true),
    OrigamiIndigo("origami-indigo", "Origami Indigo", "com.anzhiyu.yuyucode.android.launcher.OrigamiIndigoIcon", true),
    OrigamiRose("origami-rose", "Origami Rose", "com.anzhiyu.yuyucode.android.launcher.OrigamiRoseIcon", true);

    companion object {
        val classicEntries: List<YuyuAppIcon> = entries.filterNot { it.isOrigami }
        val origamiEntries: List<YuyuAppIcon> = entries.filter { it.isOrigami }

        fun fromKey(key: String?): YuyuAppIcon = entries.firstOrNull { it.key == key } ?: Default
    }
}

/** The app's entries in the launcher, one for each icon, and the icon that was chosen last. */
internal interface LauncherEntries {
    var chosen: YuyuAppIcon?
    fun isOn(icon: YuyuAppIcon): Boolean
    fun turn(icon: YuyuAppIcon, on: Boolean)
}

/** The icon in use: the chosen one, and for an install from before the choice was kept, the entry that is on. */
internal fun LauncherEntries.current(): YuyuAppIcon =
    chosen?.takeIf(::isOn) ?: YuyuAppIcon.entries.firstOrNull(::isOn) ?: YuyuAppIcon.Default

/** Shows [icon] in the launcher. The entry before it stays on until [turnOffOthers]. */
internal fun LauncherEntries.choose(icon: YuyuAppIcon) {
    chosen = icon
    if (!isOn(icon)) turn(icon, true)
}

/**
 * Leaves the icon in use as the only entry; when none is on, turns it on. [except] stays: the entry
 * the app on screen was started from, as the system closes the app that goes with an entry turned
 * off. True when no other entry is left on.
 */
internal fun LauncherEntries.turnOffOthers(except: YuyuAppIcon? = null): Boolean {
    val current = current()
    if (!isOn(current)) turn(current, true)
    val others = YuyuAppIcon.entries.filter { it != current && isOn(it) }
    others.filter { it != except }.forEach { turn(it, false) }
    return except == null || except !in others
}

private class PackageLauncherEntries(private val context: Context) : LauncherEntries {
    private val prefs = context.getSharedPreferences("yuyu_app_icon_prefs", Context.MODE_PRIVATE)

    override var chosen: YuyuAppIcon?
        get() = prefs.getString(KEY_CHOSEN, null)?.let { key -> YuyuAppIcon.entries.firstOrNull { it.key == key } }
        set(value) {
            prefs.edit().putString(KEY_CHOSEN, value?.key).commit()
        }

    override fun isOn(icon: YuyuAppIcon): Boolean {
        val state = context.packageManager.getComponentEnabledSetting(ComponentName(context, icon.aliasName))
        return state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED ||
            (icon == YuyuAppIcon.Default && state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)
    }

    override fun turn(icon: YuyuAppIcon, on: Boolean) {
        context.packageManager.setComponentEnabledSetting(
            ComponentName(context, icon.aliasName),
            if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP,
        )
    }

    private companion object {
        const val KEY_CHOSEN = "chosen"
    }
}

/**
 * Changes the launcher icon. Turning off the entry the app was started from closes the app, so the
 * old one goes once the app is no longer on screen, or at its next start.
 */
object AppIconSwitcher {
    @Volatile
    private var othersLeft = false

    fun current(context: Context): YuyuAppIcon = PackageLauncherEntries(context).current()

    fun apply(context: Context, target: YuyuAppIcon) {
        PackageLauncherEntries(context).choose(target)
        othersLeft = true
        AppShortcutsController.refreshForActiveLauncherIcon(context)
    }

    /** At a start, [launchedFrom] being the entry or the activity that was opened. */
    fun onStart(context: Context, launchedFrom: ComponentName?) {
        val from = YuyuAppIcon.entries.firstOrNull { it.aliasName == launchedFrom?.className }
        othersLeft = !PackageLauncherEntries(context).turnOffOthers(except = from)
    }

    fun onLeftScreen(context: Context) {
        if (!othersLeft) return
        othersLeft = !PackageLauncherEntries(context).turnOffOthers()
        // The shortcuts belong to an entry, so they are published again for the one that stays.
        AppShortcutsController.refreshForActiveLauncherIcon(context)
    }
}

/** The splash theme that draws this launcher icon. */
@StyleRes
internal fun YuyuAppIcon.splashThemeRes(): Int = when (this) {
    YuyuAppIcon.Default -> R.style.Theme_Yuyu_Splash
    YuyuAppIcon.Ink -> R.style.Theme_Yuyu_Splash_Ink
    YuyuAppIcon.Paper -> R.style.Theme_Yuyu_Splash_Paper
    YuyuAppIcon.OrangeFlat -> R.style.Theme_Yuyu_Splash_OrangeFlat
    YuyuAppIcon.InkSheets -> R.style.Theme_Yuyu_Splash_InkSheets
    YuyuAppIcon.PaperSheets -> R.style.Theme_Yuyu_Splash_PaperSheets
    YuyuAppIcon.OrigamiYuyu -> R.style.Theme_Yuyu_Splash_OrigamiYuyu
    YuyuAppIcon.OrigamiWarm -> R.style.Theme_Yuyu_Splash_OrigamiWarm
    YuyuAppIcon.OrigamiOrange -> R.style.Theme_Yuyu_Splash_OrigamiOrange
    YuyuAppIcon.OrigamiInk -> R.style.Theme_Yuyu_Splash_OrigamiInk
    YuyuAppIcon.OrigamiPaper -> R.style.Theme_Yuyu_Splash_OrigamiPaper
    YuyuAppIcon.OrigamiNight -> R.style.Theme_Yuyu_Splash_OrigamiNight
    YuyuAppIcon.OrigamiSage -> R.style.Theme_Yuyu_Splash_OrigamiSage
    YuyuAppIcon.OrigamiIndigo -> R.style.Theme_Yuyu_Splash_OrigamiIndigo
    YuyuAppIcon.OrigamiRose -> R.style.Theme_Yuyu_Splash_OrigamiRose
}

/**
 * Keeps the system splash screen on the chosen launcher icon.
 *
 * The system reads the splash theme from the activity an alias targets, never from the alias, so
 * the chosen theme is handed to the platform, which keeps it for every later cold start of the app:
 * from the launcher, a notification, a shortcut, a widget or a link. It is not used for a task that
 * outlived its process; `Theme.Yuyu.Splash.Launch` covers that. Android 11 and earlier have no such
 * call and keep the manifest theme.
 */
object SplashThemeSync {
    private const val PREFS = "kettu_splash_prefs"
    private const val KEY_APPLIED_THEME = "appliedTheme"

    fun sync(activity: Activity, icon: YuyuAppIcon) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val theme = icon.splashThemeRes()
        // By name, as the platform stores it: resource ids change between builds.
        val name = activity.resources.getResourceEntryName(theme)
        val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString(KEY_APPLIED_THEME, null) == name) return
        activity.splashScreen.setSplashScreenTheme(theme)
        prefs.edit().putString(KEY_APPLIED_THEME, name).apply()
    }
}

/**
 * Opens the app from a notification.
 *
 * System UI asks for a splash screen without an icon when a notification is tapped, whatever the
 * theme says. The style set here by the intent's creator takes its place, so a cold start shows the
 * chosen icon as a start from the launcher does.
 */
internal fun openAppPendingIntent(context: Context, requestCode: Int, intent: Intent): PendingIntent {
    InternalIntentAuth.sign(context, intent)
    val options = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ActivityOptions.makeBasic().setSplashScreenStyle(SplashScreen.SPLASH_SCREEN_STYLE_ICON).toBundle()
    } else {
        null
    }
    return PendingIntent.getActivity(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        options,
    )
}

/** Visual privacy cover state matching iOS `AppLock.Cover`. */
enum class AppLockCover {
    CLEAR,
    BLURRED,
    LOCKED,
}

/** Persistence abstraction for [AppLockController] so lock state transitions stay JVM-testable. */
internal interface AppLockPrefs {
    fun getBoolean(key: String, defaultValue: Boolean): Boolean
    fun getInt(key: String, defaultValue: Int): Int
    fun putBoolean(key: String, value: Boolean)
    fun putInt(key: String, value: Int)
}

private class SharedPrefsAppLockPrefs(context: Context) : AppLockPrefs {
    private val prefs = context.getSharedPreferences(AppLockController.PREFS_NAME, Context.MODE_PRIVATE)
    override fun getBoolean(key: String, defaultValue: Boolean): Boolean = prefs.getBoolean(key, defaultValue)
    override fun getInt(key: String, defaultValue: Int): Int = prefs.getInt(key, defaultValue)
    override fun putBoolean(key: String, value: Boolean) {
        prefs.edit().putBoolean(key, value).apply()
    }
    override fun putInt(key: String, value: Int) {
        prefs.edit().putInt(key, value).apply()
    }
}

/** Lifecycle handle for the activity currently presenting an authentication prompt. */
internal interface PromptHost {
    val activity: FragmentActivity?
    fun isAlive(): Boolean
    fun observeDestroy(onDestroy: () -> Unit): () -> Unit
}

private class ActivityPromptHost(activity: FragmentActivity) : PromptHost {
    private val ref = WeakReference(activity)

    override val activity: FragmentActivity?
        get() = ref.get()

    override fun isAlive(): Boolean {
        val act = ref.get() ?: return false
        return !act.isDestroyed && !act.isFinishing && act.lifecycle.currentState != Lifecycle.State.DESTROYED
    }

    override fun observeDestroy(onDestroy: () -> Unit): () -> Unit {
        val act = ref.get() ?: return {}
        val lifecycle = act.lifecycle
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_DESTROY) {
                onDestroy()
            }
        }
        lifecycle.addObserver(observer)
        return {
            if (Looper.myLooper() == Looper.getMainLooper()) {
                lifecycle.removeObserver(observer)
            } else {
                Handler(Looper.getMainLooper()).post { lifecycle.removeObserver(observer) }
            }
        }
    }
}

/**
 * Which biometric/credential gate applies when an action allows a request and/or grants Full
 * access, collapsing both settings into a single prompt when both apply.
 */
enum class ApprovalGate {
    NONE,
    ALLOW,
    FULL_ACCESS,
}

/**
 * Pure decision rule matching iOS `AppLockState.requiredApprovalGate`:
 * - When granting Full access and "verify before Full access" is enabled, only the Full access gate applies.
 * - Otherwise when allowing and "verify before allowing" is enabled, only the Allow gate applies.
 * - Otherwise no prompt is required.
 */
fun requiredApprovalGate(
    allows: Boolean,
    grantsFullAccess: Boolean,
    confirmApprovals: Boolean,
    confirmFullAccess: Boolean,
): ApprovalGate = when {
    grantsFullAccess && confirmFullAccess -> ApprovalGate.FULL_ACCESS
    allows && confirmApprovals -> ApprovalGate.ALLOW
    else -> ApprovalGate.NONE
}

/** Localized biometric prompt title for [gate], or null when no prompt is needed. */
internal fun approvalGatePromptTitle(gate: ApprovalGate): String? = when (gate) {
    ApprovalGate.NONE -> null
    ApprovalGate.ALLOW -> YuyuStrings.t("Allow the agent's request")
    ApprovalGate.FULL_ACCESS -> YuyuStrings.t("Choose Full access")
}

/**
 * Evaluates [requiredApprovalGate] and prompts at most once for the selected gate.
 * Shared by [AppLockController.mayAuthorize] and unit tests without an Android Context.
 */
internal suspend fun authorizeApprovalGate(
    allows: Boolean,
    grantsFullAccess: Boolean,
    confirmApprovals: Boolean,
    confirmFullAccess: Boolean,
    verify: suspend (title: String) -> Boolean,
    verifyFullAccess: suspend (title: String) -> Boolean = verify,
): Boolean = when (
    val gate = requiredApprovalGate(
        allows = allows,
        grantsFullAccess = grantsFullAccess,
        confirmApprovals = confirmApprovals,
        confirmFullAccess = confirmFullAccess,
    )
) {
    ApprovalGate.NONE -> true
    ApprovalGate.ALLOW -> verify(approvalGatePromptTitle(gate)!!)
    ApprovalGate.FULL_ACCESS -> verifyFullAccess(approvalGatePromptTitle(gate)!!)
}

/**
 * 应用生物识别锁控制器，1:1 复刻 iOS AppLock.swift 规则：
 * - 打开 App 锁定、多久后锁定（立即/1分/5分/15分）、允许授权前验证、完全访问前验证
 * - 切后台/进入最近任务前 0.2s 平滑模糊遮罩，自身弹生物识别时不模糊
 * - 离开终端超过 5 分钟再回来需要重新解锁
 */
class AppLockController internal constructor(
    private val prefs: AppLockPrefs,
    private val authenticateOutcome: (
        activity: FragmentActivity?,
        title: String,
        subtitle: String?,
        onResult: (BiometricAuthOutcome) -> Unit,
    ) -> Unit = { activity, title, subtitle, onResult ->
        if (activity == null) {
            onResult(BiometricAuthOutcome.Unavailable(needsDeviceSetup = false))
        } else {
            BiometricHelper.authenticateOutcome(activity, title, subtitle, onResult)
        }
    },
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val resolvePromptHost: (() -> PromptHost?)? = null,
) {
    constructor(context: Context) : this(prefs = SharedPrefsAppLockPrefs(context))

    companion object {
        internal const val PREFS_NAME = "kettu_lock_prefs"
        internal const val KEY_LOCK_APP = "lockApp"
        fun isAppLockEnabled(context: Context): Boolean =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_LOCK_APP, false)

        fun isConfirmApprovalsEnabled(context: Context): Boolean =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_CONFIRM_APPROVALS, false)

        internal const val KEY_LOCK_DELAY_SECONDS = "lockDelaySeconds"
        internal const val KEY_CONFIRM_APPROVALS = "confirmApprovals"
        internal const val KEY_CONFIRM_FULL_ACCESS = "confirmFullAccess"

        /**
         * Reads whether external allow actions (notifications, Live Updates, widgets) must open
         * and unlock Kettu first, using the live [AppLockController] when initialized and falling
         * back to persisted preferences in background/widget contexts.
         */
        fun requiresUnlockToAllowExternally(context: Context): Boolean {
            val live = (context.applicationContext as? YuyuApplication)?.appModel?.lock
            if (live != null) return live.requiresUnlockToAllowExternally
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return requiresUnlockToAllowExternally(
                lockApp = prefs.getBoolean(KEY_LOCK_APP, false),
                confirmApprovals = prefs.getBoolean(KEY_CONFIRM_APPROVALS, false),
            )
        }
    }

    private val _lockApp = MutableStateFlow(prefs.getBoolean(KEY_LOCK_APP, false))
    val lockApp: StateFlow<Boolean> = _lockApp.asStateFlow()

    private val _lockDelaySeconds = MutableStateFlow(prefs.getInt(KEY_LOCK_DELAY_SECONDS, 60))
    val lockDelaySeconds: StateFlow<Int> = _lockDelaySeconds.asStateFlow()

    private val _confirmApprovals = MutableStateFlow(prefs.getBoolean(KEY_CONFIRM_APPROVALS, false))
    val confirmApprovals: StateFlow<Boolean> = _confirmApprovals.asStateFlow()

    private val _confirmFullAccess = MutableStateFlow(prefs.getBoolean(KEY_CONFIRM_FULL_ACCESS, false))
    val confirmFullAccess: StateFlow<Boolean> = _confirmFullAccess.asStateFlow()

    private val _locked = MutableStateFlow(_lockApp.value)
    val locked: StateFlow<Boolean> = _locked.asStateFlow()

    private val _obscured = MutableStateFlow(false)
    val obscured: StateFlow<Boolean> = _obscured.asStateFlow()

    private val _lockFailure = MutableStateFlow<AppLockFailure?>(null)
    val lockFailure: StateFlow<AppLockFailure?> = _lockFailure.asStateFlow()

    /** Optional hook invoked when a sensitive action verification cannot proceed due to an unavailable or failed check. */
    @Volatile
    var onAuthFailure: ((AppLockFailure) -> Unit)? = null

    /** Whether allowing a request from outside the app requires opening and unlocking Kettu first. */
    val requiresUnlockToAllowExternally: Boolean
        get() = requiresUnlockToAllowExternally(_lockApp.value, _confirmApprovals.value)

    /** Current visual cover state (`LOCKED` takes precedence over multitasking `BLURRED`). */
    val cover: AppLockCover
        get() = when {
            _locked.value -> AppLockCover.LOCKED
            _obscured.value -> AppLockCover.BLURRED
            else -> AppLockCover.CLEAR
        }

    private class PendingPrompt(
        val id: Long,
        val host: PromptHost?,
        val onAbandoned: () -> Unit,
    ) {
        var removeDestroyObserver: (() -> Unit)? = null
        var armed: Boolean = false
        var settled: Boolean = false
    }

    private val promptStateLock = Any()
    private var nextPromptId: Long = 0L
    private var activePrompt: PendingPrompt? = null

    private var leftForegroundAtMs: Long = 0L
    private var visibleTerminals = 0
    private var terminalLeftAtMs: Long? = null
    private val _terminalLocked = MutableStateFlow(false)
    val terminalLocked: StateFlow<Boolean> = _terminalLocked.asStateFlow()
    private var promptActivity: WeakReference<FragmentActivity>? = null
    private val verifying = Mutex()

    private fun pruneStalePrompt() {
        val stale = synchronized(promptStateLock) {
            val current = activePrompt
            if (current != null && current.host != null && !current.host.isAlive() && !current.settled) {
                activePrompt = null
                current.settled = true
                current
            } else {
                null
            }
        } ?: return
        stale.removeDestroyObserver?.invoke()
        stale.removeDestroyObserver = null
        if (stale.armed) stale.onAbandoned()
    }

    private fun hasLivePrompt(): Boolean {
        pruneStalePrompt()
        return synchronized(promptStateLock) { activePrompt != null }
    }

    /**
     * Registers a new prompt bound to [host] if no live prompt is already showing.
     * Returns the assigned prompt token, or null if a live prompt is already active or [host] is destroyed.
     */
    private fun beginPrompt(host: PromptHost?, onAbandoned: () -> Unit): Long? {
        pruneStalePrompt()
        if (host != null && !host.isAlive()) return null
        val prompt = synchronized(promptStateLock) {
            if (activePrompt != null) return null
            val created = PendingPrompt(id = ++nextPromptId, host = host, onAbandoned = onAbandoned)
            if (host == null) created.armed = true
            activePrompt = created
            created
        }
        if (host != null) {
            val removeObserver = host.observeDestroy { abandonPrompt(prompt.id) }
            val stillValid = synchronized(promptStateLock) {
                if (prompt.settled || !host.isAlive()) {
                    if (activePrompt?.id == prompt.id) activePrompt = null
                    prompt.settled = true
                    false
                } else {
                    prompt.removeDestroyObserver = removeObserver
                    prompt.armed = true
                    true
                }
            }
            if (!stillValid) {
                removeObserver()
                return null
            }
        }
        return prompt.id
    }

    /** Marks [promptId] finished if it is still the active prompt; returns false for stale or late callbacks. */
    private fun completePrompt(promptId: Long): Boolean {
        val finished = synchronized(promptStateLock) {
            val current = activePrompt
            if (current != null && current.id == promptId && !current.settled) {
                activePrompt = null
                current.settled = true
                current
            } else {
                null
            }
        } ?: return false
        finished.removeDestroyObserver?.invoke()
        finished.removeDestroyObserver = null
        return true
    }

    /** Clears [promptId] without invoking its abandonment callback (for coroutine cancellation or throw). */
    private fun clearPrompt(promptId: Long) {
        completePrompt(promptId)
    }

    /** Clears [promptId] when its host activity is destroyed and notifies its caller. */
    private fun abandonPrompt(promptId: Long) {
        val abandoned = synchronized(promptStateLock) {
            val current = activePrompt
            if (current != null && current.id == promptId && !current.settled) {
                activePrompt = null
                current.settled = true
                current
            } else {
                null
            }
        } ?: return
        abandoned.removeDestroyObserver?.invoke()
        abandoned.removeDestroyObserver = null
        if (abandoned.armed) abandoned.onAbandoned()
    }

    fun setLockApp(on: Boolean) {
        _lockApp.value = on
        prefs.putBoolean(KEY_LOCK_APP, on)
        if (!on) {
            _locked.value = false
            _lockFailure.value = null
        }
    }

    fun setLockDelaySeconds(seconds: Int) {
        _lockDelaySeconds.value = seconds
        prefs.putInt(KEY_LOCK_DELAY_SECONDS, seconds)
    }

    fun setConfirmApprovals(on: Boolean) {
        _confirmApprovals.value = on
        prefs.putBoolean(KEY_CONFIRM_APPROVALS, on)
    }

    fun setConfirmFullAccess(on: Boolean) {
        _confirmFullAccess.value = on
        prefs.putBoolean(KEY_CONFIRM_FULL_ACCESS, on)
    }

    fun clearLockFailure() {
        _lockFailure.value = null
    }

    fun onEnterBackground() {
        if (hasLivePrompt()) return
        leftForegroundAtMs = nowMs()
        if (_lockApp.value) _obscured.value = true
    }

    fun onEnterForeground() {
        _obscured.value = false
        if (!_lockApp.value) return
        if (leftForegroundAtMs > 0L) {
            val elapsedSec = (nowMs() - leftForegroundAtMs) / 1000L
            if (elapsedSec >= _lockDelaySeconds.value) {
                _locked.value = true
            }
        }
    }

    fun unlock(activity: FragmentActivity, title: String, onUnlocked: () -> Unit = {}) {
        unlockInternal(ActivityPromptHost(activity), title, onUnlocked)
    }

    internal fun unlockInternal(host: PromptHost?, title: String, onUnlocked: () -> Unit = {}) {
        val promptId = beginPrompt(host = host, onAbandoned = {}) ?: return
        try {
            authenticateOutcome(host?.activity, title, null) { outcome ->
                if (!completePrompt(promptId)) return@authenticateOutcome
                when (outcome) {
                    BiometricAuthOutcome.Confirmed -> {
                        _lockFailure.value = null
                        _locked.value = false
                        onUnlocked()
                    }
                    BiometricAuthOutcome.Cancelled -> {
                        _lockFailure.value = null
                    }
                    is BiometricAuthOutcome.Unavailable,
                    is BiometricAuthOutcome.Failed,
                    -> {
                        _lockFailure.value = failureForUnlockOutcome(outcome)
                    }
                }
            }
        } catch (t: Throwable) {
            clearPrompt(promptId)
            throw t
        }
    }

    fun verifySensitiveAction(
        activity: FragmentActivity,
        title: String,
        onFailure: (AppLockFailure) -> Unit = {},
        onVerified: () -> Unit,
    ) {
        verifySensitiveActionInternal(ActivityPromptHost(activity), title, onFailure, onVerified)
    }

    internal fun verifySensitiveActionInternal(
        host: PromptHost?,
        title: String,
        onFailure: (AppLockFailure) -> Unit = {},
        onVerified: () -> Unit,
    ) {
        confirmSensitiveActionOutcomeInternal(host = host, title = title) { outcome ->
            when (outcome) {
                BiometricAuthOutcome.Confirmed -> onVerified()
                BiometricAuthOutcome.Cancelled -> Unit
                is BiometricAuthOutcome.Unavailable,
                is BiometricAuthOutcome.Failed,
                -> {
                    failureForAuthOutcome(outcome)?.let { failure ->
                        onFailure(failure)
                        onAuthFailure?.invoke(failure)
                    }
                }
            }
        }
    }

    /** Prompts biometric or device credential authentication and delivers both approval and cancellation. */
    fun confirmSensitiveAction(
        activity: FragmentActivity,
        title: String,
        subtitle: String? = null,
        onResult: (Boolean) -> Unit,
    ) {
        confirmSensitiveActionOutcomeInternal(ActivityPromptHost(activity), title, subtitle) { outcome ->
            onResult(outcome is BiometricAuthOutcome.Confirmed)
        }
    }

    /** Prompts biometric or device credential authentication and delivers the full [BiometricAuthOutcome]. */
    fun confirmSensitiveActionOutcome(
        activity: FragmentActivity,
        title: String,
        subtitle: String? = null,
        onResult: (BiometricAuthOutcome) -> Unit,
    ) {
        confirmSensitiveActionOutcomeInternal(ActivityPromptHost(activity), title, subtitle, onResult)
    }

    internal fun confirmSensitiveActionOutcomeInternal(
        host: PromptHost?,
        title: String,
        subtitle: String? = null,
        onResult: (BiometricAuthOutcome) -> Unit,
    ) {
        val promptId = beginPrompt(host = host, onAbandoned = { onResult(BiometricAuthOutcome.Cancelled) })
        if (promptId == null) {
            onResult(BiometricAuthOutcome.Cancelled)
            return
        }
        try {
            authenticateOutcome(host?.activity, title, subtitle) { outcome ->
                if (!completePrompt(promptId)) return@authenticateOutcome
                onResult(outcome)
            }
        } catch (t: Throwable) {
            clearPrompt(promptId)
            throw t
        }
    }

    /** The activity Kettu's own prompts show in, kept from its start to its stop. */
    fun attach(activity: FragmentActivity) {
        promptActivity = WeakReference(activity)
    }

    fun detach(activity: FragmentActivity) {
        if (promptActivity?.get() === activity) promptActivity = null
        pruneStalePrompt()
    }

    /** Whether an answer that allows a request may go: at once, unless the user asked to verify first. */
    suspend fun mayAllow(): Boolean =
        !_confirmApprovals.value || verify(approvalGatePromptTitle(ApprovalGate.ALLOW)!!)

    private val fullAccessPrompt = SharedPrompt { verify(approvalGatePromptTitle(ApprovalGate.FULL_ACCESS)!!) }

    /** Whether Full access may be chosen: at once, unless the user asked to verify first. */
    suspend fun mayChooseFullAccess(requireAppLock: Boolean = false): Boolean =
        (!_confirmFullAccess.value && !(requireAppLock && _lockApp.value)) || fullAccessPrompt.answer()

    /**
     * Whether an action that allows a request and/or grants Full access may proceed, asking at most
     * once when both settings apply.
     */
    suspend fun mayAuthorize(allows: Boolean, grantsFullAccess: Boolean = false): Boolean =
        authorizeApprovalGate(
            allows = allows,
            grantsFullAccess = grantsFullAccess,
            confirmApprovals = _confirmApprovals.value,
            confirmFullAccess = _confirmFullAccess.value,
            verify = { title -> verify(title) },
            verifyFullAccess = { fullAccessPrompt.answer() },
        )

    private suspend fun verify(title: String): Boolean = withContext(Dispatchers.Main.immediate) {
        verifying.withLock {
            // Without Kettu on screen there is no prompt to show, so nothing that needs one goes.
            val host = resolvePromptHost?.invoke() ?: promptActivity?.get()
                ?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
                ?.let(::ActivityPromptHost)
                ?: return@withLock false
            if (!host.isAlive()) return@withLock false
            val outcome = suspendCancellableCoroutine { cont ->
                val promptId = beginPrompt(
                    host = host,
                    onAbandoned = { if (cont.isActive) cont.resume(BiometricAuthOutcome.Cancelled) },
                )
                if (promptId == null) {
                    if (cont.isActive) cont.resume(BiometricAuthOutcome.Cancelled)
                    return@suspendCancellableCoroutine
                }
                cont.invokeOnCancellation { clearPrompt(promptId) }
                try {
                    authenticateOutcome(host.activity, title, null) { res ->
                        if (!completePrompt(promptId)) return@authenticateOutcome
                        if (cont.isActive) cont.resume(res)
                    }
                } catch (t: Throwable) {
                    clearPrompt(promptId)
                    throw t
                }
            }
            when (outcome) {
                BiometricAuthOutcome.Confirmed -> true
                BiometricAuthOutcome.Cancelled -> false
                is BiometricAuthOutcome.Unavailable,
                is BiometricAuthOutcome.Failed,
                -> {
                    failureForAuthOutcome(outcome)?.let { onAuthFailure?.invoke(it) }
                    false
                }
            }
        }
    }

    /** Count visible pages, not connections, so a reconnect or an overlapping page cannot start a timer. */
    fun onEnterTerminal() {
        if (visibleTerminals++ == 0) {
            isTerminalLocked()
            terminalLeftAtMs = null
        }
    }

    fun onLeaveTerminal() {
        if (visibleTerminals > 0) visibleTerminals--
        if (visibleTerminals == 0 && terminalLeftAtMs == null) terminalLeftAtMs = nowMs()
    }

    /** Publish a timeout found by any caller, including an action that resumes after an RPC. */
    fun isTerminalLocked(): Boolean {
        val left = terminalLeftAtMs
        if (left != null && nowMs() - left > 5 * 60_000L) _terminalLocked.value = true
        return _terminalLocked.value
    }

    fun unlockTerminal(
        activity: FragmentActivity,
        title: String,
        onFailure: (AppLockFailure) -> Unit = {},
        onDone: () -> Unit,
    ) {
        unlockTerminalInternal(ActivityPromptHost(activity), title, onFailure, onDone)
    }

    internal fun unlockTerminalInternal(
        host: PromptHost?,
        title: String,
        onFailure: (AppLockFailure) -> Unit = {},
        onDone: () -> Unit,
    ) {
        verifySensitiveActionInternal(host, title, onFailure = onFailure) {
            terminalLeftAtMs = null
            _terminalLocked.value = false
            onDone()
        }
    }
}

/** 本地诊断日志与崩溃捕获（只记录连接、错误和调用栈，严禁记录会话内容与密钥）。 */
class CrashReports(context: Context) {
    private val dir = File(context.filesDir, "diagnostics").apply { mkdirs() }
    private val crashFile = File(dir, "last_crash.txt")
    private val logFile = File(dir, "app.log")
    private val prefs = context.getSharedPreferences("kettu_crash_prefs", Context.MODE_PRIVATE)

    private val _notice = MutableStateFlow(prefs.getBoolean("pendingNotice", false))
    val notice: StateFlow<Boolean> = _notice.asStateFlow()

    fun install() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                val ts = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                crashFile.writeText("$ts\n" + DiagnosticText.crash(throwable.stackTraceToString()))
                prefs.edit().putBoolean("pendingNotice", true).commit()
            } catch (_: Throwable) {
            }
            prev?.uncaughtException(thread, throwable)
        }
    }

    fun log(category: String, message: String) {
        try {
            val ts = SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(Date())
            if (logFile.length() > 512 * 1024) {
                val tail = logFile.readLines().takeLast(200).joinToString("\n")
                logFile.writeText(tail + "\n")
            }
            logFile.appendText("$ts [$category] $message\n")
        } catch (_: Throwable) {
        }
    }

    fun closeNotice() {
        _notice.value = false
        prefs.edit().putBoolean("pendingNotice", false).apply()
    }

    fun hasCrashReport(): Boolean = crashFile.exists()

    fun packBundle(
        includeLog: Boolean = true,
        includeCrash: Boolean = false,
        deviceFacts: Map<String, String> = defaultDeviceFacts(),
        screenshots: List<DiagnosticScreenshot> = emptyList(),
    ): ByteArray = packDiagnosticBundle(
        deviceFacts = deviceFacts,
        logFile = logFile,
        crashFile = crashFile,
        includeLog = includeLog,
        includeCrash = includeCrash,
        screenshots = screenshots,
    )

    companion object {
        /** Builds the non-sensitive device facts written into every Android diagnostic bundle. */
        fun defaultDeviceFacts(computers: List<String> = emptyList()): Map<String, String> = buildMap {
            put("app", "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            put("system", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            val model = listOfNotNull(
                Build.MANUFACTURER?.takeIf { it.isNotBlank() },
                Build.MODEL?.takeIf { it.isNotBlank() },
            ).joinToString(" ").ifBlank { "Android" }
            put("model", model)
            val versions = computers.map { it.trim() }.filter { it.isNotEmpty() }.joinToString(", ")
            if (versions.isNotEmpty()) {
                put("computers", versions)
            }
        }
    }
}

/**
 * Packs an Android diagnostic report archive in memory.
 * Always writes `device.json` so the ZIP begins with a local file header (`PK\x03\x04`)
 * and passes `/api/v1/reports` validation even when no log, crash, or screenshot exists.
 * Screenshots are written under `screenshots/screenshot-<n>.<ext>` (at most 4, each `<= 2 MB`).
 */
internal fun packDiagnosticBundle(
    deviceFacts: Map<String, String>,
    logFile: File?,
    crashFile: File?,
    includeLog: Boolean,
    includeCrash: Boolean,
    screenshots: List<DiagnosticScreenshot> = emptyList(),
): ByteArray {
    val validScreenshots = screenshots
        .filter { it.bytes.isNotEmpty() }
        .take(MAX_REPORT_SCREENSHOTS)
    for (shot in validScreenshots) {
        require(shot.bytes.size <= MAX_REPORT_SCREENSHOT_BYTES) {
            "Screenshot attachment exceeds $MAX_REPORT_SCREENSHOT_BYTES bytes (${shot.bytes.size})" // not a count: a limit
        }
    }

    val out = ByteArrayOutputStream()
    ZipOutputStream(out).use { zos ->
        val deviceJson = buildJsonObject {
            for ((key, value) in deviceFacts.entries.sortedBy { it.key }) {
                put(key, DiagnosticText.masked(value))
            }
        }.toString()
        zos.putNextEntry(ZipEntry("device.json"))
        zos.write(deviceJson.toByteArray(Charsets.UTF_8))
        zos.closeEntry()

        if (includeLog && logFile != null && logFile.exists()) {
            zos.putNextEntry(ZipEntry("android.log"))
            zos.write(DiagnosticText.log(logFile.readText()).toByteArray())
            zos.closeEntry()
        }
        if (includeCrash && crashFile != null && crashFile.exists()) {
            zos.putNextEntry(ZipEntry("crash.txt"))
            zos.write(DiagnosticText.crash(crashFile.readText()).toByteArray())
            zos.closeEntry()
        }
        validScreenshots.forEachIndexed { index, shot ->
            zos.putNextEntry(ZipEntry(reportScreenshotEntryPath(index, shot.fileExtension)))
            zos.write(shot.bytes)
            zos.closeEntry()
        }
    }
    return out.toByteArray()
}
