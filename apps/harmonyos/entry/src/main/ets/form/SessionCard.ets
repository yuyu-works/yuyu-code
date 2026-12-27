const storage = new LocalStorage();

interface CardLine {
  id: string;
  title: string;
  label: string;
  waiting: boolean;
}

@Entry(storage)
@Component
struct SessionCard {
  @LocalStorageProp('heading') heading: string = '';
  @LocalStorageProp('updated') updated: string = '';
  @LocalStorageProp('hint') hint: string = '';
  @LocalStorageProp('retry') retry: boolean = false;
  @LocalStorageProp('rows') rows: CardLine[] = [];

  build() {
    Column() {
      Row({ space: 6 }) {
        Text(this.heading)
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.card_ink'))
          .maxLines(1)
        Text(this.updated)
          .layoutWeight(1)
          .textAlign(TextAlign.End)
          .fontSize(12)
          .fontColor($r('app.color.card_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height('24%')
      .onClick(() => {
        postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { homeCard: this.retry ? 'retrySessions' : '' } });
      })

      if (this.rows.length === 0) {
        Text(this.hint)
          .fontSize(15)
          .fontColor($r('app.color.card_secondary'))
          .layoutWeight(1)
          .width('100%')
          .textAlign(TextAlign.Center)
          .maxLines(2)
          .onClick(() => {
            postCardAction(this, { action: 'router', abilityName: 'EntryAbility', params: { homeCard: this.retry ? 'retrySessions' : '' } });
          })
      } else {
        ForEach(this.rows, (row: CardLine) => {
          Row({ space: 8 }) {
            Text(row.title)
              .layoutWeight(1)
              .fontSize(15)
              .fontColor($r('app.color.card_ink'))
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .maxLines(1)
            Text(row.label)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(row.waiting ? $r('app.color.card_attention') : $r('app.color.card_secondary'))
              .backgroundColor(row.waiting ? $r('app.color.card_attention_fill') : $r('app.color.card_fill'))
              .borderRadius(6)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .maxLines(1)
          }
          .width('100%')
          .layoutWeight(1)
          .onClick(() => {
            postCardAction(this, {
              action: 'router', abilityName: 'EntryAbility', params: { sessionCardId: row.id },
            });
          })
        }, (row: CardLine): string => JSON.stringify(row))
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 6, bottom: 6 })
    .backgroundColor($r('app.color.start_window_background'))
  }
}
