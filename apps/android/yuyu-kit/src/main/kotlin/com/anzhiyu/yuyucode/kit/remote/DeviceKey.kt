package com.anzhiyu.yuyucode.kit.remote

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * 设备敏感凭据存储抽象（私钥、账号刷新令牌等）。
 * Android 应用层可注入基于 Android Keystore / EncryptedSharedPreferences 的实现；
 * 单元测试与纯 JVM 环境可使用 [MemorySecretStore] 或 [FileSecretStore]。
 */
interface SecretStore {
    /** 读取指定 [account] 对应的密钥字节；不存在返回 null。 */
    fun read(account: String): ByteArray?

    /** 若 [account] 尚未保存则写入 [secret] 并返回实际保存值；若已存在则返回已有值，避免竞态覆盖。 */
    fun add(secret: ByteArray, account: String): ByteArray

    /** 写入或覆盖 [account] 的密钥字节。 */
    fun write(secret: ByteArray, account: String)

    /** 删除 [account] 的密钥，不存在时静默成功。 */
    fun delete(account: String)
}

/** 线程安全的内存凭据存储，供测试与临时会话使用。 */
class MemorySecretStore : SecretStore {
    private val lock = Any()
    private val items = HashMap<String, ByteArray>()

    override fun read(account: String): ByteArray? = synchronized(lock) {
        items[account]?.copyOf()
    }

    override fun add(secret: ByteArray, account: String): ByteArray = synchronized(lock) {
        val existing = items[account]
        if (existing != null) return existing.copyOf()
        val copy = secret.copyOf()
        items[account] = copy
        copy.copyOf()
    }

    override fun write(secret: ByteArray, account: String) {
        synchronized(lock) {
            items[account] = secret.copyOf()
        }
    }

    override fun delete(account: String) {
        synchronized(lock) {
            items.remove(account)
        }
    }
}

/**
 * 基于文件目录的凭据持久化实现，采用临时文件原子替换并收紧文件读写权限（仅当前用户可读可写）。
 */
class FileSecretStore(private val directory: File) : SecretStore {
    private val lock = Any()

    override fun read(account: String): ByteArray? = synchronized(lock) {
        val file = fileFor(account)
        if (!file.exists()) return null
        file.readBytes()
    }

    override fun add(secret: ByteArray, account: String): ByteArray = synchronized(lock) {
        val file = fileFor(account)
        if (file.exists()) {
            return file.readBytes()
        }
        writeAtomic(file, secret)
        secret.copyOf()
    }

    override fun write(secret: ByteArray, account: String) {
        synchronized(lock) {
            writeAtomic(fileFor(account), secret)
        }
    }

    override fun delete(account: String) {
        synchronized(lock) {
            val file = fileFor(account)
            if (file.exists()) file.delete()
        }
    }

    private fun fileFor(account: String): File {
        // 对键名做安全编码防止路径穿越。
        val safe = Base64Url.encode(account.toByteArray(Charsets.UTF_8))
        return File(directory, "$safe.secret")
    }

    private fun writeAtomic(target: File, data: ByteArray) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(data)
        tmp.setReadable(false, false)
        tmp.setWritable(false, false)
        tmp.setReadable(true, true)
        tmp.setWritable(true, true)
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }
}

/**
 * 本设备的 X25519 长期身份密钥管理器。
 * 首次调用 [key] 时自动生成并通过 [SecretStore] 持久化，私钥永不离开本设备。
 */
class DeviceKeyStore(
    private val store: SecretStore,
) {
    private val lock = Any()
    private var cached: NoiseKeyPair? = null

    /** 获取或首次生成设备 X25519 密钥对（并发安全，返回同一密钥对）。 */
    fun key(): NoiseKeyPair = synchronized(lock) {
        cached?.let { return it }
        val raw = store.read(ACCOUNT_KEY) ?: store.add(NoiseKeyPair.generate().rawPrivateKey, ACCOUNT_KEY)
        val pair = NoiseKeyPair.fromRawPrivateKey(raw)
        cached = pair
        pair
    }

    /** 仅读取已存在的设备密钥，若尚未创建则返回 null（供后台推送服务等只读场景使用）。 */
    fun existingKey(): NoiseKeyPair? = synchronized(lock) {
        cached?.let { return it }
        val raw = store.read(ACCOUNT_KEY) ?: return null
        val pair = NoiseKeyPair.fromRawPrivateKey(raw)
        cached = pair
        pair
    }

    companion object {
        const val ACCOUNT_KEY: String = "device-key"
    }
}
