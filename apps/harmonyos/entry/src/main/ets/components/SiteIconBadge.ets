// Favicon badge backed by SiteIconStore (30d disk + 200-LRU memory cache), falling back to a globe icon.

import { siteIcons } from '../state/SiteIconStore';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct SiteIconBadge {
  @Prop @Watch('loadIcon') url: string = '';
  @Prop @Watch('loadIcon') host: string = '';
  @Prop iconSize: number = 14;
  @Prop tint: string = '#6E6E6E';
  @State private dataUrl: string = '';
  private gen: number = 0;

  aboutToAppear(): void {
    this.loadIcon();
  }

  loadIcon(): void {
    const token = ++this.gen;
    const cached = this.url.length > 0
      ? siteIcons.cachedForUrl(this.url)
      : (this.host.length > 0 ? siteIcons.cachedForHost(this.host) : null);
    if (cached !== null) {
      this.dataUrl = cached;
      return;
    }
    this.dataUrl = '';
    const task = this.url.length > 0
      ? siteIcons.iconForUrl(this.url)
      : (this.host.length > 0 ? siteIcons.iconForHost(this.host) : Promise.resolve(null));
    void task.then((resolved: string | null): void => {
      if (token !== this.gen) return;
      if (resolved !== null) this.dataUrl = resolved;
    });
  }

  build() {
    if (this.dataUrl.length > 0) {
      Image(this.dataUrl)
        .width(this.iconSize)
        .height(this.iconSize)
        .borderRadius(3)
        .objectFit(ImageFit.Cover);
    } else {
      YuyuIcon({ icon: 'globe', iconSize: this.iconSize, tint: this.tint });
    }
  }
}
