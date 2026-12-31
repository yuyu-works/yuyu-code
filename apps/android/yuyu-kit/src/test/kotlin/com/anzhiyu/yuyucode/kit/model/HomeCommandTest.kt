package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class HomeCommandTest {
    @Test fun skipsOnlyLeadingDirectoryChanges() {
        assertEquals("echo 你好 👋", homeCommand("cd 'a && b' && cd c; echo 你好 👋"))
        assertEquals("pwd", homeCommand("  cd \"a; b\"; pwd"))
        assertEquals("pwd", homeCommand("cd -- a\\ b && pwd"))
        assertEquals("x", homeCommand("cd a && cd b && x"))
        assertEquals("cd a", homeCommand("cd a"))
        assertEquals("cd b", homeCommand("cd a && cd b"))
        assertEquals("cd 'a && b'", homeCommand("cd 'a && b'"))
        assertEquals("cd a &&", homeCommand("cd a && "))
        assertEquals("cd a || echo failed; pwd", homeCommand("cd a || echo failed; pwd"))
        assertEquals("cd a echo one && pwd", homeCommand("cd a\necho one && pwd"))
        assertEquals("echo 'cd a && b'", homeCommand("echo 'cd a && b'"))
    }

    @Test fun flattensWhitespaceInTheRemainingCommand() {
        assertEquals("", homeCommand(""))
        assertEquals("", homeCommand(" \t\n "))
        assertEquals("cat <<'END' 你好 👋 END", homeCommand("cd a &&\ncat <<'END'\r\n  你好\t 👋\nEND\n"))
    }
}
