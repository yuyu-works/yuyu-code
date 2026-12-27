// Yuyu Code's own copy about a computer on HarmonyOS. A sync takes upstream's string tables whole,
// so text that is ours alone lives here, picked by the same language rule.

/** What the user is told once a computer has a new name, by who took it. */
export function hostRenamedText(tookIt: 'computer' | 'this_device', language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (tookIt === 'computer') return zh ? '已改名' : 'Renamed';
  return zh ? '只改了这台手机上的名字' : 'Changed the name on this phone only';
}

export function agentPasswordConsentText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '开启后，智能体输入这些内容前不会再次询问你。'
    : 'When enabled, agents can enter these without asking again.';
}
