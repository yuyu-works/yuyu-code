import type { SessionRoleDraft } from '../../state/SessionRoles';

// Keep navigation state only as long as this exact route. No draft keys or user preferences.
export class PickerPosition {
  query: string = '';
  expanded: boolean = false;
  offset: number = 0;
}

export type NewSessionPanel = 'computer' | 'folder' | 'branch' | 'agent' | 'flowchart' | 'step' |
  'browse' | 'import' | 'settings' | 'commands' | 'mode' | 'model' | 'none';

export interface OpenPanel {
  kind: NewSessionPanel;
  host: string;
  path: string;
  agent: string;
  workflow: string;
  step: string;
}

const positions = new WeakMap<SessionRoleDraft, YuyuNewSessionPosition>();

export class YuyuNewSessionPosition {
  top: number = 0;
  left: number = 0;
  recent: boolean = false;
  panel?: OpenPanel;
  computer: PickerPosition = new PickerPosition();
  private projects: Map<string, PickerPosition> = new Map();
  private agents: Map<string, PickerPosition> = new Map();

  static forRoute(route?: SessionRoleDraft): YuyuNewSessionPosition {
    if (!route) return new YuyuNewSessionPosition();
    const saved = positions.get(route);
    if (saved) return saved;
    const position = new YuyuNewSessionPosition();
    positions.set(route, position);
    return position;
  }

  picker(host: string, kind: 'project' | 'agent'): PickerPosition {
    const group = kind === 'project' ? this.projects : this.agents;
    const saved = group.get(host);
    if (saved) return saved;
    const position = new PickerPosition();
    group.set(host, position);
    return position;
  }
}
