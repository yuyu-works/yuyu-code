import type { ArtifactSummary } from '@yuyu/kit';
import type { AppStore } from '../../state/AppStore';
import type { CatalogHost } from './YuyuCatalogHost';
import type { SearchRead, SearchRow } from './YuyuSearchModel';
import { searchWords } from './YuyuSearchText';

export class SearchArtifactAction {
  private lastKey: string = '';
  private lastTap: number = 0;

  open(store: AppStore, host: CatalogHost | undefined, read: SearchRead | undefined,
    row: SearchRow, language: string, navigate: (artifact: ArtifactSummary) => void,
    preview: (artifact: ArtifactSummary) => boolean): boolean {
    if (!host?.current() || !read || read.revision !== row.revision) return false;
    const key = JSON.stringify([row.hostId, row.revision, row.id]);
    const now = Date.now();
    if (this.lastKey === key && now - this.lastTap < 400) return false;
    this.lastKey = key;
    this.lastTap = now;
    const words = searchWords(language);
    const artifact = store.artifacts.find(a => a.hostId === row.hostId && a.id === row.id && a.deletedAt === undefined);
    if (!artifact || read.artifacts === 'unsupported') {
      store.showToast(words.artifactGone, '', undefined, 'alert');
      return false;
    }
    if (!store.hostOnline(row.hostId)) {
      if (preview(artifact)) return true;
      store.showToast(words.noOfflinePreview, '', undefined, 'alert');
      return false;
    }
    navigate(artifact);
    return true;
  }
}
