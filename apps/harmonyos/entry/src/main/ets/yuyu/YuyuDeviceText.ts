export interface DevicePreviewText {
  previewRestricted: string;
  previewReleased: string;
  previewCodec: string;
  previewLegacy: string;
  previewUnavailable: string;
}

const EN: DevicePreviewText = {
  previewRestricted: 'Device preview is unavailable on the primary relay.',
  previewReleased: 'This session no longer holds the device. Refresh the device list.',
  previewCodec: 'Video decoding is unavailable. Showing snapshots.',
  previewLegacy: 'This computer only supports snapshots.',
  previewUnavailable: 'This computer cannot preview this device.',
};

const ZH: DevicePreviewText = {
  previewRestricted: '主中继不支持设备预览。',
  previewReleased: '设备已不属于此会话，请刷新设备列表。',
  previewCodec: '当前设备无法解码视频，已改为逐张刷新。',
  previewLegacy: '这台电脑只支持逐张刷新。',
  previewUnavailable: '这台电脑不支持预览此设备。',
};

export function devicePreviewText(language: string): DevicePreviewText {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
