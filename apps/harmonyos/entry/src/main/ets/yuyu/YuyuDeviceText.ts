export interface DevicePreviewText {
  listFailed: string;
  textNotSent: string;
  textUnconfirmed: string;
  previewRestricted: string;
  movieEmpty: string;
  movieFailed: string;
  movieDisk: string;
  movieShort: string;
  movieDenied: string;
  movieCancelled: string;
  devices: string;
  inUse: string;
  free: string;
  simulator: string;
  emulator: string;
  physical: string;
  usb: string;
  network: string;
  usedBy: string;
  chooseSession: string;
  noSessions: string;
  noDevices: string;
  noTools: string;
  refreshOwner: string;
  reconnectToStop: string;
  previewReleased: string;
  previewCodec: string;
  previewLegacy: string;
  previewUnavailable: string;
}

const EN: DevicePreviewText = {
  listFailed: 'Could not load devices.',
  textNotSent: 'Unsent text is still in the input box. Check the device preview and try again.',
  textUnconfirmed: 'Could not confirm text input. Check the device before typing it again.',
  previewRestricted: 'Device preview is unavailable on the primary relay.',
  movieEmpty: 'No video frames were recorded.',
  movieFailed: 'Could not save the recording.',
  movieDisk: 'There is not enough storage for the recording.',
  movieShort: 'The recording was only partially written.',
  movieDenied: 'Photos access was denied.',
  movieCancelled: 'Saving the recording was cancelled.',
  devices: 'Devices',
  inUse: 'In use',
  free: 'Free',
  simulator: 'Simulator',
  emulator: 'Emulator',
  physical: 'Physical device',
  usb: 'Connected by USB',
  network: 'On the same Wi-Fi',
  usedBy: 'Used by {session}',
  chooseSession: 'Choose a session on this computer',
  noSessions: 'Create a session on this computer first.',
  noDevices: 'No devices found. Connect a phone or start a simulator.',
  noTools: 'No devices found. Connect a phone or install Xcode or the Android SDK.',
  refreshOwner: 'Device or session unavailable. Refresh the device list.',
  reconnectToStop: 'Reconnect the preview to stop this turn.',
  previewReleased: 'This session no longer holds the device. Refresh the device list.',
  previewCodec: 'Video decoding is unavailable. Showing snapshots.',
  previewLegacy: 'This computer only supports snapshots.',
  previewUnavailable: 'This computer cannot preview this device.',
};

const ZH: DevicePreviewText = {
  listFailed: '读取设备列表失败。',
  textNotSent: '未发送的文字已保留在输入框中，请检查设备预览后重试。',
  textUnconfirmed: '无法确认文字是否已输入，请先查看设备再决定是否重输。',
  previewRestricted: '主中继不支持设备预览。',
  movieEmpty: '没有录到可用画面。',
  movieFailed: '无法保存录屏。',
  movieDisk: '存储空间不足，无法保存录屏。',
  movieShort: '录屏文件未写完整。',
  movieDenied: '相册未授权，无法保存录屏。',
  movieCancelled: '已取消保存录屏。',
  devices: '设备',
  inUse: '使用中',
  free: '空闲',
  simulator: '模拟器',
  emulator: '仿真器',
  physical: '真机',
  usb: '通过 USB 连接',
  network: '在同一 Wi-Fi 下',
  usedBy: '会话“{session}”使用中',
  chooseSession: '选择这台电脑上的会话',
  noSessions: '请先在这台电脑上创建会话。',
  noDevices: '未发现设备。请连接手机或启动模拟器。',
  noTools: '未发现设备。请连接手机，或安装 Xcode 或 Android SDK。',
  refreshOwner: '找不到设备或所属会话，请刷新设备列表。',
  reconnectToStop: '请先重连设备预览，再停止本轮。',
  previewReleased: '设备已不属于此会话，请刷新设备列表。',
  previewCodec: '当前设备无法解码视频，已改为逐张刷新。',
  previewLegacy: '这台电脑只支持逐张刷新。',
  previewUnavailable: '这台电脑不支持预览此设备。',
};

export function devicePreviewText(language: string): DevicePreviewText {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
