import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { pluginRiskTitle } from '../yuyu/YuyuMarketText';

@Component
export struct PluginRiskLabel {
  @Prop risk: string = 'high';
  @Prop language: string = 'en';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop textSizeIndex: number = 2;

  build() {
    Text(pluginRiskTitle(this.risk, this.language))
      .fontSize(scaledFont(11, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.risk === 'normal' ? this.palette.ink2 :
        this.risk === 'caution' ? this.palette.warning : this.palette.dangerStrong)
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(6)
      .backgroundColor(this.risk === 'normal' ? this.palette.subtle :
        this.risk === 'caution' ? this.palette.warningTint : this.palette.dangerTint);
  }
}
