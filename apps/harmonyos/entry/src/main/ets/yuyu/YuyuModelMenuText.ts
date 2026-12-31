export function modelMenuNoModelsText(
  language: string,
  notice: 'none' | 'agent_managed' | 'update_host',
): string {
  const zh = language.startsWith('zh');
  if (notice === 'update_host') {
    return zh
      ? '把这台电脑上的鱼鱼 Code 更新一下，就能在这里选模型。'
      : 'Update Yuyu Code on this computer to pick a model here.';
  }
  if (notice === 'agent_managed') {
    return zh
      ? '没有可选的模型，用的是它自己设好的那个。'
      : 'No models to pick here. It uses the one set in the agent itself.';
  }
  return '';
}

export function modelMenuSignedOutText(language: string): string {
  return language.startsWith('zh')
    ? '登录后，它的模型会列在这里。'
    : 'Sign in to list its models here.';
}

export function modelMenuOfflineText(language: string): string {
  return language.startsWith('zh')
    ? '电脑已离线，重新连接后可切换模型。'
    : 'Computer is offline. Reconnect to switch models.';
}
