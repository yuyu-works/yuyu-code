// Artifacts' titles for the links in replies that are only an address. Replies are drawn without the
// app's store, so it hands the titles over, and reads its lists while such a link is on screen.

import type { ArtifactSummary } from '@yuyu/kit';
import { unnamedArtifactText } from '../yuyu/YuyuArtifactLinkText';

export const ARTIFACT_TITLES_REVISION_KEY = 'yuyu_artifact_titles_revision';

export class ArtifactTitles {
  private titles: Map<string, string> = new Map();
  private revision: number = 0;
  private views: number = 0;
  private read: (() => void) | undefined = undefined;

  /** Sets what reads the lists of artifacts that are not known, for when a link comes on screen. */
  setReader(read: () => void): void {
    this.read = read;
  }

  /** Whether a link on screen shows a title. */
  needed(): boolean {
    return this.views > 0;
  }

  show(): void {
    this.views++;
    if (this.views > 1) return;
    // The page is still being built, which no state may change during.
    setTimeout((): void => {
      if (this.views > 0 && this.read !== undefined) this.read();
    }, 0);
  }

  hide(): void {
    this.views--;
  }

  /** What a link to the artifact says: its title, or a general word while that is not known. */
  name(artifactId: string, language: string): string {
    return this.titles.get(artifactId) ?? unnamedArtifactText(language);
  }

  /** Takes the artifacts of all computers, where a later one replaces one with the same id. */
  update(artifacts: ArtifactSummary[]): void {
    const titles = new Map<string, string>();
    for (const artifact of artifacts) titles.set(artifact.id, artifact.title);
    this.titles = titles;
    this.revision++;
    AppStorage.setOrCreate<number>(ARTIFACT_TITLES_REVISION_KEY, this.revision);
  }
}

export const artifactTitles = new ArtifactTitles();
