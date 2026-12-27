import type { TaskSummary } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';

@Component
export struct WorkflowTabs {
  @Prop title: string;
  @Prop task: TaskSummary;
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop inWorkflow: boolean;
  onChat: () => void = () => {};
  onTask: () => void = () => {};

  private progress(): string {
    const copy = returnCopy(this.language);
    const title = this.task.needsYou || this.task.error ? copy.needsYou : copy.workflow;
    return this.task.steps.length ? title + ' ' + String(this.task.at ?? 1) + '/' + this.task.steps.length : title;
  }

  @Builder
  private Tab(label: string, workflow: boolean) {
    Text(label).fontSize(14).fontWeight(500)
      .fontColor(workflow && (this.task.needsYou || this.task.error) ? this.palette.att : this.palette.ink)
      .textAlign(TextAlign.Center).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      .layoutWeight(1).height(31).borderRadius(9)
      .backgroundColor(workflow === this.inWorkflow ? this.palette.card : Color.Transparent)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => {
        if (workflow) this.onTask();
        else this.onChat();
      });
  }

  build() {
    Row({ space: 2 }) {
      this.Tab(this.title, false);
      this.Tab(this.progress(), true);
    }.padding(3).backgroundColor(this.palette.subtle).borderRadius(12).width('100%');
  }
}
