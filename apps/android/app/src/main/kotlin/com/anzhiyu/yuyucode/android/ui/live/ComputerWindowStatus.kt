package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.DataLaneRouteKind

internal val WindowState.message: String
    get() = when (reason) {
        "host_timeout" -> YuyuStrings.t("The computer did not respond in time. Try again.")
        "no_window" -> YuyuStrings.t("The agent hasn’t selected a window yet.")
        "idle" -> YuyuStrings.t("The computer is no longer in use.")
        "frame_timeout" -> YuyuStrings.t("No new picture arrived. Try again.")
        "relay_declined" -> YuyuStrings.t("You canceled the connection to the sponsored node. No window images were sent.")
        "relay_approval_timeout" -> YuyuStrings.t(
            "Relay node approval timed out (not approved within 2 minutes). Tap Retry to reconnect; if a relay node is needed, you’ll be asked again.",
        )
        "relay_restricted" -> YuyuStrings.t("Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.")
        "policy" -> YuyuStrings.t("Check the allowed nodes on both devices, or try the same local network or a VPN.")
        "no_rd_node" -> YuyuStrings.t("No Remote Desktop node is available. Try the same local network or a VPN.")
        "signed-out" -> YuyuStrings.t("Sign in on both devices to use a Remote Desktop node.")
        "account_mismatch" -> YuyuStrings.t("Sign in to the same account on both devices.")
        "busy" -> YuyuStrings.t("The node is at capacity. Try again later.")
        "account-limit" -> YuyuStrings.t("Close another viewing session for this account and try again.")
        "update_host" -> YuyuStrings.t("Update Yuyu Code on the computer to see the window.")
        "update_viewer" -> YuyuStrings.t("Update Yuyu Code on this device to see the window.")
        "host_offline" -> YuyuStrings.t("Disconnected from the computer. Waiting to reconnect.")
        "disabled" -> YuyuStrings.t("On the computer, enable Computer use in Settings and allow the agent to use this app.")
        "remote_disabled" -> YuyuStrings.t("On the computer, enable the Remote Desktop plugin. In Settings → Remote Access → Remote Desktop, allow paired owner devices to control this computer.")
        "approval_pending" -> YuyuStrings.t("Approve the agent’s request to use this app on the computer.")
        "forbidden" -> YuyuStrings.t("Access to this window was denied or revoked. Check pairing and session access on the computer.")
        "screen_recording" -> YuyuStrings.t("On the Mac, open System Settings → Privacy & Security → Screen & System Audio Recording and allow Yuyu Code.")
        "accessibility" -> YuyuStrings.t("View only. To take over, open System Settings → Privacy & Security on the Mac and allow Yuyu Code under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override).")
        "permission_unknown" -> YuyuStrings.t("In System Settings on the computer, check Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then try again.")
        "minimized" -> YuyuStrings.t("Restore the minimized window on the computer.")
        "not_visible" -> YuyuStrings.t("The window is hidden or on another desktop.")
        "window_gone" -> YuyuStrings.t("The window has closed.")
        "locked" -> YuyuStrings.t("Unlock the computer to see this window.")
        "screen_only" -> YuyuStrings.t("This session is using the full screen. Only a single window can be shown here.")
        "remote_target" -> YuyuStrings.t("The agent is using another computer. Open the session on that computer.")
        "capture_unsupported" -> YuyuStrings.t("This computer cannot share an individual window.")
        "capture_failed" -> YuyuStrings.t("Couldn’t capture or display this window. Try again.")
        "frame_too_large" -> YuyuStrings.t("The window image is too large. Make the window smaller and try again.")
        "control_busy" -> YuyuStrings.t("Someone else is controlling this window. Try again later.")
        "not_controller" -> YuyuStrings.t("Control was released. Take over again to interact.")
        "stale_frame" -> YuyuStrings.t("The picture changed. Check the latest image and try again.")
        "focus_lost" -> YuyuStrings.t("Tap the text field in this window again before typing.")
        "input_unsupported" -> if (hasControl) {
            YuyuStrings.t("This control can’t receive remote input.")
        } else {
            YuyuStrings.t("This window is view only. Check the Remote Desktop plugin’s control permission on the computer.")
        }
        null -> when {
            route != null -> YuyuStrings.t("Connected. Getting the window…")
            stage == ClientDataLane.DialStage.DIALING_DIRECT -> YuyuStrings.t("Trying a direct connection…")
            stage == ClientDataLane.DialStage.PUNCHING_P2P -> YuyuStrings.t("Trying a P2P connection…")
            stage == ClientDataLane.DialStage.DIALING_RELAY -> YuyuStrings.t("Trying a Remote Desktop node…")
            else -> YuyuStrings.t("Checking the window…")
        }
        else -> YuyuStrings.t("This window can’t be shown right now. Try again.")
    }

internal val DataLaneRouteKind.windowLabel: String
    get() = when (this) {
        DataLaneRouteKind.LAN_DIRECT -> YuyuStrings.t("LAN Direct")
        DataLaneRouteKind.DIRECT -> YuyuStrings.t("Direct")
        DataLaneRouteKind.P2P -> "P2P"
        DataLaneRouteKind.OWN_RELAY -> YuyuStrings.t("Own Relay")
        DataLaneRouteKind.RD_RELAY -> YuyuStrings.t("Remote Desktop node")
        else -> ""
    }
