// What to do about each reason a computer gives for a phone or simulator it cannot use yet, in the computer's own words.

function englishProblem(code: string): string {
  switch (code) {
    case 'xcode-missing': return 'Install Xcode from the App Store to use iOS simulators and iPhones.';
    case 'apple-silicon-required':
      return 'Simulator video needs a Mac with Apple silicon; agents can still use the simulator.';
    case 'android-sdk-missing':
      return 'Install the Android SDK (Android Studio, or its command-line tools) for emulators and Android phones.';
    case 'developer-mode-off':
      return 'Turn on Developer Mode on the device: Settings › Privacy & Security › Developer Mode.';
    case 'not-paired': return 'Unlock the device and tap Trust on the prompt about this computer.';
    case 'ddi-not-mounted':
      return 'Yuyu Code mounts the developer disk image when the device is unlocked; keep it unlocked.';
    case 'usb-required': return 'Connect the device with a USB cable to see and control its screen.';
    case 'ios-27-for-input':
      return 'Touch input from here needs iOS 27; before that, only agents can operate the device.';
    case 'runner-unsigned': return 'Sign in to Xcode with your Apple ID so Yuyu Code can sign the automation app.';
    case 'runner-untrusted':
      return 'On the device, trust the developer in Settings › General › VPN & Device Management.';
    case 'ui-automation-off': return 'On the device, turn on Settings › Developer › Enable UI Automation.';
    case 'usb-debugging-unauthorized': return 'Unlock the phone and allow USB debugging for this computer.';
    case 'offline': return 'The phone is offline. Reconnect its cable.';
    default: return 'Something else has to be set up first. Open Yuyu Code on the computer to see what it is.';
  }
}

function chineseProblem(code: string): string {
  switch (code) {
    case 'xcode-missing': return '从 App Store 装上 Xcode，才能用 iOS 模拟器和 iPhone。';
    case 'apple-silicon-required': return '模拟器的画面要 Apple 芯片的 Mac；智能体仍然能操作模拟器。';
    case 'android-sdk-missing':
      return '装上 Android SDK（Android Studio 或它的命令行工具），才能用 Android 模拟器和手机。';
    case 'developer-mode-off': return '在设备上打开开发者模式：设置 › 隐私与安全性 › 开发者模式。';
    case 'not-paired': return '解锁设备，在关于这台电脑的提示上点“信任”。';
    case 'ddi-not-mounted': return '设备解锁时鱼鱼 Code 会挂载开发者磁盘映像，请保持解锁。';
    case 'usb-required': return '用数据线连接设备，才能看画面和操作。';
    case 'ios-27-for-input': return '在这里点按要 iOS 27；更早的系统只有智能体能操作。';
    case 'runner-unsigned': return '在 Xcode 里登录 Apple ID，鱼鱼 Code 才能给自动化应用签名。';
    case 'runner-untrusted': return '在设备的 设置 › 通用 › VPN 与设备管理 里信任开发者。';
    case 'ui-automation-off': return '在设备上打开 设置 › 开发者 › Enable UI Automation。';
    case 'usb-debugging-unauthorized': return '解锁手机，允许这台电脑的 USB 调试。';
    case 'offline': return '手机离线了，请重新插上数据线。';
    default: return '还有一项需要先设置好，请在电脑上打开鱼鱼 Code 查看。';
  }
}

/** A line for each problem; the ones this app does not know share one. */
export function deviceProblemLines(codes: string[], language: 'en' | 'zh-CN'): string[] {
  const lines: string[] = [];
  for (const code of codes) {
    const line = language === 'zh-CN' ? chineseProblem(code) : englishProblem(code);
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}
