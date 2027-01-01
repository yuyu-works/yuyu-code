plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    api(libs.kotlinx.coroutines.core)
    api(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.bouncycastle.prov)

    testImplementation(libs.junit5.jupiter)
    testImplementation(libs.kotlinx.coroutines.test)
    testRuntimeOnly(libs.junit5.platform.launcher)
}

tasks.processResources {
    from(rootProject.file("../ios/Packages/YuyuKit/Sources/YuyuKit/Resources/BotPromptTags.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Sources/YuyuKit/Resources/HostMessages.json"))
}

tasks.processTestResources {
    from(rootProject.file("../../src/shared/remote/rd-media-vectors.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/workflow-fixtures.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/rd-token-fields.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/session-contract.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/bot-delivery-waits.json"))
    from(rootProject.file("../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/bot-chat-ceilings.json"))
    from(rootProject.file("../../src/shared/yuyu/tool-name-samples.json"))
    from(rootProject.file("../../src/shared/yuyu/bot-empty-modes.json"))
    from(rootProject.file("../../src/shared/yuyu/workflow-pending-samples.json"))
    from(rootProject.file("../../src/shared/yuyu/step-pick-samples.json"))
    from(rootProject.file("../../src/shared/yuyu/routine-agent-samples.json"))
    from(rootProject.file("../../src/shared/yuyu/new-session-workspace-samples.json"))
    for (name in listOf("suite1.json", "scan.json")) {
        from(rootProject.file("../../src/shared/team-crypto/testdata/$name")) { into("team-crypto") }
    }
}

tasks.test {
    useJUnitPlatform()
}
