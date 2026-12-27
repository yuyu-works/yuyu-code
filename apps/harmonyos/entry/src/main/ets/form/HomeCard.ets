const homeCardStorage = new LocalStorage();

interface HomeLine {
  key?: string;
  title: string;
  label: string;
  link: string;
  detail: string;
  attention: boolean;
}

@Entry(homeCardStorage)
@Component
struct HomeCard {
  @LocalStorageProp('heading') heading: string = '';
  @LocalStorageProp('updated') updated: string = '';
  @LocalStorageProp('hint') hint: string = '';
  @LocalStorageProp('link') link: string = '';
  @LocalStorageProp('rows') rows: HomeLine[] = [];
  @LocalStorageProp('small') small: boolean = false;

  build() {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        Text(this.heading)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.card_ink'))
        if (!this.small) {
          Text(this.updated)
            .textAlign(TextAlign.End)
            .fontSize(12)
            .fontColor($r('app.color.card_secondary'))
        }
      }
      .width('100%')

      if (!this.rows.length) {
        Text(this.hint)
          .fontSize(14)
          .fontColor($r('app.color.card_secondary'))
          .layoutWeight(1)
          .width('100%')
          .textAlign(TextAlign.Center)
      } else {
        ForEach(this.rows, (row: HomeLine) => {
          Flex({ direction: this.small && this.rows.length === 1 ? FlexDirection.Column : FlexDirection.Row,
            alignItems: this.small && this.rows.length === 1 ? ItemAlign.Start : ItemAlign.Center, justifyContent: FlexAlign.SpaceBetween }) {
            Text(row.title)
              .fontSize(15)
              .fontColor($r('app.color.card_ink'))
              .flexShrink(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .maxLines(1)
            Text(row.label)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(row.attention ? $r('app.color.card_attention') : $r('app.color.card_ink'))
              .backgroundColor(row.attention ? $r('app.color.card_attention_fill') : $r('app.color.card_fill'))
              .borderRadius(6)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .margin({ left: this.small ? 0 : 6 })
              .flexShrink(0)
              .maxLines(1)
              .minFontSize(10)
              .maxFontSize(14)
            if (row.detail) {
              Text(row.detail)
                .margin({ left: this.small ? 0 : 6 })
                .fontSize(12)
                .fontColor($r('app.color.card_secondary'))
                .flexShrink(0)
            }
          }
          .width('100%')
          .layoutWeight(1)
          .onClick(() => {
            postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { homeCard: row.link } });
          })
        }, (row: HomeLine): string => row.key ?? JSON.stringify(row))
      }
      if (this.small) {
        Text(this.updated)
          .fontSize(12)
          .fontColor($r('app.color.card_secondary'))
          .width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, top: 9, bottom: 9 })
    .backgroundColor($r('app.color.start_window_background'))
    .onClick(() => {
      postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { homeCard: this.link } });
    })
  }
}
