// How the user takes their own devices out of a team: this phone, or one that they have no more.

import type {
  OpenTeam, TeamDesk, TeamDeviceEntry, TeamObstacle, TeamPerson, TeamServerTeams, TeamSnapshot,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { yuyuInstanceCopy } from './YuyuInstanceText';
import { TeamFlow, teamStep, teamStepButton } from './YuyuTeamFlow';
import type { TeamStage, TeamStepView } from './YuyuTeamFlow';
import { teamTitle } from './YuyuTeamViewText';

/** A device of the user in a team. */
export interface TeamOwnedDevice {
  open: OpenTeam;
  device: TeamDeviceEntry;
}

/**
 * Another team on the same server where the user can take out such a device as well. Whether it is the same one, only
 * they can tell, as each team knows it by other keys.
 */
function alsoIn({ open: { server, team }, device: { id, kind, model } }: TeamOwnedDevice): TeamSnapshot | null {
  const isThisPhone = id === team.deviceId;
  const isAlike = (other: TeamDeviceEntry): boolean => other.standing === 'active' && other.kind === kind &&
    (model.length === 0 || other.model.length === 0 || other.model === model);
  return server.teams.find(({ approval, content, deviceId, teamId }: TeamSnapshot): boolean =>
    teamId !== team.teamId && approval === 'approved' && (isThisPhone || (content?.devices ?? []).some(
      (other: TeamDeviceEntry): boolean => other.id !== deviceId && isAlike(other)))) ?? null;
}

/** A flow in which a device may go out. */
export abstract class TeamRevoker extends TeamFlow {
  /** What is on its way out, as it was when the user said so. The list loses it before all of that is done. */
  protected leaving: TeamOwnedDevice | null = null;
  /** Where the same is to be done once more. */
  private also: TeamSnapshot | null = null;
  private kind: TeamDeviceEntry['kind'] = 'phone';

  /** Takes a device out once the user has shown that it is them, and closes the pages unless there is more to say. */
  protected async revoke(owned: TeamOwnedDevice): Promise<void> {
    if (await this.confirm('revokeIsYou') === 'no') {
      return;
    }
    const { device, open } = owned;
    const also = alsoIn(owned);
    this.leaving = owned;
    await this.run(async (desk: TeamDesk): Promise<TeamObstacle | null> => {
      const obstacle = await desk.revoke(open.team.teamId, [device.id]);
      if (obstacle === null && also === null) {
        this.stage.close();
      } else if (obstacle === null) {
        this.also = also;
        this.kind = device.kind;
      }
      return obstacle;
    });
    this.leaving = null;
  }

  /** That the device is out, and where it is not yet. Null before that. */
  protected revokedStep(): TeamStepView | null {
    if (this.also === null) {
      return null;
    }
    const team = teamTitle(this.also, this.host.language());
    return teamStep({
      id: 'revoked', mark: 'cut', peer: this.kind, title: this.say('revokedTitle'),
      text: this.say('alsoThere', { team, device: this.say(this.kind) }),
      buttons: [
        teamStepButton('go-there', this.say('goTo', { team }), 'primary'),
        teamStepButton('close', this.say('done')),
      ],
    });
  }

  protected act(act: string, _: string): void {
    if (act === 'go-there' && this.also !== null) {
      const { teamId } = this.also;
      this.stage.close();
      this.host.openTeam(teamId, 'devices');
    }
  }
}

/** Asks whether a device should go, over the page with the devices. */
export class TeamRevokeFlow extends TeamRevoker {
  private readonly teamId: string;
  private readonly deviceId: string;

  constructor(stage: TeamStage, teamId: string, deviceId: string) {
    super(stage);
    this.teamId = teamId;
    this.deviceId = deviceId;
  }

  protected step(): TeamStepView | null {
    const step = this.revokedStep() ?? this.askWhether();
    return step === null ? null : { ...step, isCard: true };
  }

  protected act(act: string, id: string): void {
    const owned = this.owned();
    if (act !== 'revoke') {
      super.act(act, id);
    } else if (owned !== null) {
      void this.revoke(owned);
    }
  }

  private owned(): TeamOwnedDevice | null {
    if (this.leaving !== null) {
      return this.leaving;
    }
    const open = this.find(this.teamId);
    const device = open?.team.content?.devices.find(({ id }: TeamDeviceEntry): boolean => id === this.deviceId);
    return open === null || device === undefined || device.standing === 'leaving' ? null : { open, device };
  }

  private askWhether(): TeamStepView | null {
    const owned = this.owned();
    if (owned === null) {
      return null;
    }
    const { device, open: { server, team } } = owned;
    if (team.connection === 'signed-out' || this.obstacle?.reason === 'sign-in') {
      return this.signInStep();
    }
    const isLast = !(team.content?.devices ?? []).some(({ id, standing }: TeamDeviceEntry): boolean =>
      id !== device.id && standing === 'active');
    const text = isLast ? this.say(this.isOwner(server, team) ? 'lastOfOwner' : 'lastDevice') :
      this.say(device.id === team.deviceId ? 'leave' : 'revokeWhat');
    const { serverCancel } = yuyuInstanceCopy(this.host.language());
    return teamStep({
      id: 'revoke', peer: device.kind, text,
      title: isLast ? this.say('lastDeviceTitle') : this.say('revokeAsk', { device: this.say(device.kind) }),
      notes: [...this.awayNotes(team), ...this.heldNotes(team), ...this.obstacleNotes(team)],
      buttons: [
        teamStepButton('close', serverCancel),
        this.revokeButton(this.say(isLast ? 'revokeAnyway' : 'revoke'), this.isHeld(team)),
      ],
    });
  }

  private isOwner({ accountId: me }: TeamServerTeams, { content }: TeamSnapshot): boolean {
    return (content?.people ?? []).some(({ accountId, role }: TeamPerson): boolean =>
      accountId === me && role === 'owner');
  }
}
