# 保留 kotlinx.serialization 生成的序列化器（覆盖 :yuyu-kit 与 :app 全部模块）
-keepattributes *Annotation*, InnerClasses, Signature
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.anzhiyu.yuyucode.**$$serializer { *; }
-keepclassmembers class com.anzhiyu.yuyucode.** {
    *** Companion;
}
-keepclasseswithmembers class com.anzhiyu.yuyucode.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep class * implements kotlinx.serialization.KSerializer { *; }

# 显式保留账号与自建中继持久化/协议模型，避免 R8 升级引发序列化或枚举反射兼容问题
-keep class com.anzhiyu.yuyucode.kit.account.AccountStore$Stored { *; }
-keep class com.anzhiyu.yuyucode.kit.account.SignedInAccount { *; }
-keep class com.anzhiyu.yuyucode.kit.account.AccountProfile { *; }
-keep class com.anzhiyu.yuyucode.kit.account.AccountPlan { *; }
-keep class com.anzhiyu.yuyucode.kit.account.AccountUsage { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.HostRelay { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.RelayPolicy { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.RelayGroup { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.HostRelayPreference { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.HostRelayPreference$** { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.HostRelayPreferenceSerializer { *; }
-keep class com.anzhiyu.yuyucode.kit.remote.KnownHost { *; }
-keep class com.anzhiyu.yuyucode.kit.model.HostDetails { *; }
-keep class com.anzhiyu.yuyucode.kit.model.HostSettings$Remote { *; }
-keep class com.anzhiyu.yuyucode.kit.model.HostSettings$RelayChoice { *; }
-keep class com.anzhiyu.yuyucode.kit.model.HostSettings$OwnRelaySettings { *; }
-keep class com.anzhiyu.yuyucode.kit.model.HostSettings$OwnRelayConfig { *; }
-keep class com.anzhiyu.yuyucode.android.app.OwnRelayDiscoveryStore$** { *; }
-keepclassmembers enum com.anzhiyu.yuyucode.kit.** {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

# BouncyCastle 仅在 Noise.kt 中直接静态引用 Ed25519/X25519 轻量原语，交由 R8 按可达性自动裁剪其余未使用包（约省 4+ MB）
-dontwarn org.bouncycastle.**

# Native media callbacks look up receive() by name.
-keep class com.anzhiyu.yuyucode.android.system.DesktopMediaPeer { *; }

# Keep WebRTC JNI classes and callbacks used for P2P DataChannel NAT traversal
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**

# Keep WebView JavascriptInterface (including anonymous bridge classes)
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
