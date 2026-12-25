// Agent brand marks (generated from Kettu for Android AgentMarkArt.kt) keyed by harness id.

export function agentMarkMedia(agentId: string, isDark: boolean): Resource | null {
  const harness = agentId.split('~')[0];
  switch (harness) {
    case 'antigravity':
      return $r('app.media.agent_antigravity');
    case 'claude-code':
      return isDark ? $r('app.media.agent_claude_code_dark') : $r('app.media.agent_claude_code');
    case 'codex':
      return isDark ? $r('app.media.agent_codex_dark') : $r('app.media.agent_codex');
    case 'copilot':
      return isDark ? $r('app.media.agent_copilot_dark') : $r('app.media.agent_copilot');
    case 'deveco':
      return isDark ? $r('app.media.agent_deveco_dark') : $r('app.media.agent_deveco');
    case 'doubao':
      return isDark ? $r('app.media.agent_doubao_dark') : $r('app.media.agent_doubao');
    case 'gemini':
      return isDark ? $r('app.media.agent_gemini_dark') : $r('app.media.agent_gemini');
    case 'opencode':
      return isDark ? $r('app.media.agent_opencode_dark') : $r('app.media.agent_opencode');
    case 'openclaw':
      return isDark ? $r('app.media.agent_openclaw_dark') : $r('app.media.agent_openclaw');
    case 'pi':
      return isDark ? $r('app.media.agent_pi_dark') : $r('app.media.agent_pi');
    case 'trae':
      return isDark ? $r('app.media.agent_trae_dark') : $r('app.media.agent_trae');
    default:
      return null;
  }
}

/** 28vp round agent bubble used as the leading mark of a session row (Android SessionAgentBubble). */
@Component
export struct AgentBubble {
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop isDark: boolean = false;
  @Prop bubbleColor: string = '#F4F4F5';
  @Prop ink: string = '#1F1F1F';
  @Prop bubbleSize: number = 28;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (agentMarkMedia(this.agentId, this.isDark) !== null) {
        Image(agentMarkMedia(this.agentId, this.isDark) as Resource)
          .width(this.bubbleSize * 0.6)
          .height(this.bubbleSize * 0.6)
          .objectFit(ImageFit.Contain);
      } else {
        Text(this.agentName.length > 0 ? this.agentName.substring(0, 1).toUpperCase() : '?')
          .fontSize(this.bubbleSize * 0.45)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.ink);
      }
    }
    .width(this.bubbleSize)
    .height(this.bubbleSize)
    .borderRadius(this.bubbleSize / 2)
    .backgroundColor(this.bubbleColor);
  }
}
