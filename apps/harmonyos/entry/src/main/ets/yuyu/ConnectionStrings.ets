export interface ConnectionSponsorStrings {
  sectionTitle: string;
  sponsorNode: string;
  sponsorNodeRegion: string;
}

export function connectionSponsorStrings(language: string): ConnectionSponsorStrings {
  return language === 'zh-CN'
    ? { sectionTitle: '赞助节点', sponsorNode: '赞助节点', sponsorNodeRegion: '赞助节点 · %s' }
    : { sectionTitle: 'Sponsored nodes', sponsorNode: 'Sponsored node', sponsorNodeRegion: 'Sponsored node · %s' };
}
