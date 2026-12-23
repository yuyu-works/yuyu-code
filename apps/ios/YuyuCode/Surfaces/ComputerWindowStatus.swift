import Foundation
import YuyuKit

func windowText(_ key: String.LocalizationValue) -> String {
  String(localized: key, table: "Yuyu", bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
}

extension ComputerWindowStream {
  var message: String {
    if let reason {
      switch reason {
      case "host_timeout": return windowText("The computer did not respond in time. Try again.")
      case "no_window": return windowText("The agent hasn’t selected a window yet.")
      case "idle": return windowText("The computer is no longer in use.")
      case "frame_timeout": return windowText("No new picture arrived. Try again.")
      case "relay_declined":
        return windowText("You canceled the connection to the sponsored node. No window images were sent.")
      case "relay_approval_timeout":
        return windowText(
          "Relay node approval timed out (not approved within 2 minutes). Tap Retry to reconnect; if a relay node is needed, you’ll be asked again.")
      case "relay_restricted":
        return windowText(
          "Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.")
      case "policy":
        return windowText("Check the allowed nodes on both devices, or try the same local network or a VPN.")
      case "no_rd_node":
        return windowText("No Remote Desktop node is available. Try the same local network or a VPN.")
      case "signed-out": return windowText("Sign in on both devices to use a Remote Desktop node.")
      case "account_mismatch": return windowText("Sign in to the same account on both devices.")
      case "busy": return windowText("The node is at capacity. Try again later.")
      case "account-limit": return windowText("Close another viewing session for this account and try again.")
      case "update_host": return windowText("Update Yuyu Code on the computer to see the window.")
      case "update_viewer": return windowText("Update Yuyu Code on this device to see the window.")
      case "host_offline": return windowText("Waiting to reconnect to the computer.")
      case "disabled":
        return windowText("On the computer, enable Computer use in Settings and allow the agent to use this app.")
      case "remote_disabled":
        return windowText(
          "On the computer, enable the Remote Desktop plugin. In Settings → Remote Access → Remote Desktop, allow paired owner devices to control this computer."
        )
      case "approval_pending": return windowText("Approve the agent’s request to use this app on the computer.")
      case "forbidden":
        return windowText(
          "Access to this window was denied or revoked. Check pairing and session access on the computer.")
      case "screen_recording":
        return windowText(
          "On the Mac, open System Settings → Privacy & Security → Screen & System Audio Recording and allow Yuyu Code."
        )
      case "accessibility":
        return windowText(
          "View only. To take over, open System Settings → Privacy & Security on the Mac and allow Yuyu Code under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override)."
        )
      case "permission_unknown":
        return windowText(
          "In System Settings on the computer, check Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then try again."
        )
      case "minimized": return windowText("Restore the minimized window on the computer.")
      case "not_visible": return windowText("The window is hidden or on another desktop.")
      case "window_gone": return windowText("The window has closed.")
      case "locked": return windowText("Unlock the computer to see this window.")
      case "screen_only":
        return windowText("This session is using the full screen. Only a single window can be shown here.")
      case "remote_target":
        return windowText("The agent is using another computer. Open the session on that computer.")
      case "capture_unsupported": return windowText("This computer cannot share an individual window.")
      case "capture_failed": return windowText("Couldn’t capture or display this window. Try again.")
      case "frame_too_large":
        return windowText("The window image is too large. Make the window smaller and try again.")
      case "control_busy": return windowText("Someone else is controlling this window. Try again later.")
      case "not_controller": return windowText("Control was released. Take over again to interact.")
      case "stale_frame": return windowText("The picture changed. Check the latest image and try again.")
      case "focus_lost": return windowText("Tap the text field in this window again before typing.")
      case "input_unsupported" where viewer.controlling:
        return windowText("This control can’t receive remote input.")
      case "input_unsupported":
        return windowText(
          "This window is view only. Check the Remote Desktop plugin’s control permission on the computer.")
      default: return windowText("This window can’t be shown right now. Try again.")
      }
    }
    if connected { return windowText("Connected. Getting the window…") }
    switch stage {
    case .dialingDirect: return windowText("Trying a direct connection…")
    case .punchingP2p: return windowText("Trying a P2P connection…")
    case .dialingRelay: return windowText("Trying a Remote Desktop node…")
    case nil: return windowText("Checking the window…")
    }
  }
}

extension DataLaneRouteKind {
  var windowLabel: String {
    switch self {
    case .direct: String(localized: "Direct")
    case .lanDirect: String(localized: "LAN Direct")
    case .p2p: "P2P"
    case .ssh: "SSH"
    case .ownRelay: String(localized: "Own Relay")
    case .rdRelay: String(localized: "Sponsored node", table: "Yuyu")
    case .officialRelay, .communityRelay, .mainRelay: ""
    }
  }
}
