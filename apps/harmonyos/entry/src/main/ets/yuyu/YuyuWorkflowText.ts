export function taskReadFailed(language: string): string {
  return language.startsWith('zh') ? '未能打开这条需求' : "Couldn't open this task";
}
