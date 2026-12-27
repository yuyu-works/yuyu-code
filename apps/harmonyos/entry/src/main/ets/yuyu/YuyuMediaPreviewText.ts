// Yuyu Code's own composer image preview and viewer accessibility copy on HarmonyOS.
// A sync replaces upstream's SessionStrings.ets whole, so keys that are ours alone live here.

export interface YuyuMediaPreviewStrings {
  openImagePreview: string;
  draftImageUnavailable: string;
  mediaPrevious: string;
  mediaNext: string;
  mediaZoomOut: string;
  mediaZoomFit: string;
  mediaZoomIn: string;
  mediaPagePosition: string;
}

const EN: YuyuMediaPreviewStrings = {
  openImagePreview: 'View full-size image',
  draftImageUnavailable: 'Could not read the original image from this computer.',
  mediaPrevious: 'Previous',
  mediaNext: 'Next',
  mediaZoomOut: 'Zoom out',
  mediaZoomFit: 'Fit',
  mediaZoomIn: 'Zoom in',
  mediaPagePosition: '{current} of {total}',
};

const ZH: YuyuMediaPreviewStrings = {
  openImagePreview: '查看大图',
  draftImageUnavailable: '无法从这台电脑读取原图。',
  mediaPrevious: '上一张',
  mediaNext: '下一张',
  mediaZoomOut: '缩小',
  mediaZoomFit: '适应',
  mediaZoomIn: '放大',
  mediaPagePosition: '第 {current} 张，共 {total} 张',
};

export function yuyuMediaPreviewStrings(language: string): YuyuMediaPreviewStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
