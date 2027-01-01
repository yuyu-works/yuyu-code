import com.android.build.api.variant.BuildConfigField

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.baselineprofile)
}

// Yuyu Code's own version. The Sign release workflow gives a release build the version of the
// release, as -Pyuyu.version=X.Y.Z; any other build is 0.0.0, as the desktop app's package.json is.
// The version code counts as upstream's does: major × 10000 + minor × 100 + patch.
val appVersion: String = providers.gradleProperty("yuyu.version").getOrElse("0.0.0")
val appVersionCode: Int = run {
    val parts = Regex("""(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)""").matchEntire(appVersion)
        ?.destructured?.toList()?.map(String::toInt)
        ?: error("yuyu.version is $appVersion, not X.Y.Z with a minor and patch below 100")
    // Android takes no version code below 1.
    maxOf(1, parts[0] * 10000 + parts[1] * 100 + parts[2])
}

android {
    namespace = "com.anzhiyu.yuyucode.android"
    compileSdk = 36
    ndkVersion = "27.2.12479018"

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    defaultConfig {
        // Keep the application id in sync with YuyuBrand.APPLICATION_ID.
        applicationId = "com.anzhiyu.yuyucode.android"
        minSdk = 26
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_static", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON")
                targets += "yuyu_rd_media"
            }
        }
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables.useSupportLibrary = true

        // True only in the build types the benches and the Baseline Profile generator install.
        buildConfigField("boolean", "BENCH", "false")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "META-INF/versions/9/OSGI-INF/MANIFEST.MF",
                "org/bouncycastle/pqc/**",
            )
        }
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }

    sourceSets.getByName("test").java.srcDir("../yuyu-kit/src/test/kotlin/fixtures")

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

composeCompiler {
    // 声明 :yuyu-kit 跨模块纯不可变数据类稳定性，减少 Compose 编译器保守全量重组
    stabilityConfigurationFiles.add(layout.projectDirectory.file("compose-stability.conf"))
}

baselineProfile {
    // The profiles are generated on a device by hand and committed, so a release build needs none.
    automaticGenerationDuringBuild = false
    mergeIntoMain = true
    dexLayoutOptimization = true
}

abstract class WriteThirdPartyNotices : DefaultTask() {
    // Names the project this app is based on (AGPL section 5), so it comes before the others.
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val licenseNotice: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val notices: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun writeNotices() {
        outputDir.file("THIRD_PARTY_NOTICES.txt").get().asFile.bufferedWriter().use { writer ->
            writer.write("Yuyu Code - Third-party notices\n")
            for (file in listOf(licenseNotice.get().asFile) + notices.files.sortedBy { it.name }) {
                writer.write("\n===== ${file.name} =====\n\n")
                writer.write(file.readText())
            }
        }
    }
}

val writeThirdPartyNotices = tasks.register<WriteThirdPartyNotices>("writeThirdPartyNotices") {
    licenseNotice.set(layout.projectDirectory.file("../../../LICENSE-EXCEPTION"))
    notices.from(
        "src/main/cpp/Peer-LICENSES.txt",
        "src/main/kotlin/com/anzhiyu/yuyucode/android/theme/Hugeicons-LICENSE.txt",
        "src/main/assets/licenses/JetBrainsMono-OFL.txt",
        "src/main/assets/licenses/Outfit-OFL.txt",
        "../../../src/renderer/src/components/agents/marks/LICENSES.txt",
        "src/main/assets/licenses/SourceSerif4-OFL.txt",
        "src/main/assets/licenses/SymbolsNerdFont-LICENSE.txt",
    )
    outputDir.set(layout.buildDirectory.dir("generated/thirdPartyNotices"))
}

androidComponents {
    // The Baseline Profile plugin derives emulator builds from release.
    finalizeDsl { extension ->
        extension.buildTypes.forEach { type ->
            type.ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a")
            if (type.name != "release") type.ndk.abiFilters += listOf("x86", "x86_64")
        }
    }

    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(writeThirdPartyNotices, WriteThirdPartyNotices::outputDir)
    }
    onVariants(selector().withBuildType("benchmarkRelease")) { variant ->
        variant.buildConfigFields?.put("BENCH", BuildConfigField("boolean", "true", null))
    }
    onVariants(selector().withBuildType("nonMinifiedRelease")) { variant ->
        variant.buildConfigFields?.put("BENCH", BuildConfigField("boolean", "true", null))
    }
}

dependencies {
    implementation(project(":yuyu-kit"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.splashscreen)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.biometric)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.profileinstaller)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.stream.webrtc.android)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material3.adaptive)
    debugImplementation(libs.androidx.compose.ui.tooling)

    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing.core)
    implementation(libs.coil.compose)
    implementation(libs.haze)
    implementation(libs.androidx.glance.appwidget)
    implementation(libs.androidx.glance.material3)

    baselineProfile(project(":macrobenchmark"))

    androidTestImplementation(libs.androidx.test.runner)
    testImplementation(libs.junit5.jupiter)
    testImplementation(libs.junit4)
    testImplementation(libs.robolectric)
    testRuntimeOnly(libs.junit5.vintage)
    testImplementation(libs.kotlinx.coroutines.test)
    testRuntimeOnly(libs.junit5.platform.launcher)
}

// Resolve each SDK separately so Gradle doesn't select just the newest version of android-all.
val robolectricSdks = libs.bundles.robolectric.sdks.get().map { sdk ->
    configurations.detachedConfiguration(sdk).apply { isTransitive = false }
}
val robolectricDir = layout.buildDirectory.dir("robolectric")
val syncRobolectricSdks by tasks.registering(Sync::class) {
    from(robolectricSdks)
    into(robolectricDir)
}

tasks.withType<Test>().configureEach {
    useJUnitPlatform()
    inputs.files(syncRobolectricSdks).withPathSensitivity(PathSensitivity.RELATIVE)
    systemProperty("robolectric.offline", "true")
    systemProperty("robolectric.dependency.dir", robolectricDir.get().asFile.absolutePath)

    val reportedSdks = mutableSetOf<String>()
    val missingSdk = Regex("""Path is not a file: .*android-all-instrumented-([\w.-]+)\.jar""")
    afterTest(KotlinClosure2<TestDescriptor, TestResult, Unit>({ _, result ->
        for (failure in result.exceptions) {
            val version = generateSequence(failure) { it.cause }
                .firstNotNullOfOrNull { missingSdk.find(it.message.orEmpty())?.groupValues?.get(1) }
                ?: continue
            if (!reportedSdks.add(version)) continue
            println(
                "Missing Robolectric SDK. Add org.robolectric:android-all-instrumented:$version " +
                    "to [libraries] and the robolectric-sdks bundle in apps/android/gradle/libs.versions.toml.",
            )
        }
    }))
}
