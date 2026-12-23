package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class ProjectImageTest {
    @Test
    fun keepsImageReferenceForProjectUpdates() {
        val reference = ModelJson.parseToJsonElement("""{"kind":"image","value":"aaaaaaaaaaaaaaaa.png"}""")
        for (extra in listOf("", ""","dataUrl":"data:image/png;base64,AA=="""")) {
            val projects = ModelJson.decodeFromString<List<Project>>(
                """[{"path":"/project","name":"Project","missing":false,"lastOpenedAt":1,
                    "icon":{"kind":"image","value":"aaaaaaaaaaaaaaaa.png"$extra}}]""",
            )
            assertEquals(reference, projects.single().icon?.toUpdateJson())
        }
    }

    @Test
    fun dropsInvalidImageReferences() {
        val icon = ModelJson.parseToJsonElement("""{"kind":"image","value":"../aaaaaaaaaaaaaaaa.png"}""")
        assertNull(ProjectIcon.parse(icon))
    }
}
