export interface ConnectionSponsorStrings {
  sectionTitle: string;
}

export function connectionSponsorStrings(language: string): ConnectionSponsorStrings {
  return language === 'zh-CN'
    ? { sectionTitle: '赞助节点' }
    : { sectionTitle: 'Sponsored nodes' };
}
