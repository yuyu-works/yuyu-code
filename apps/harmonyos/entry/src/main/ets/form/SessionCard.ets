const storage = new LocalStorage()

@Entry(storage)
@Component
struct SessionCard {
  @LocalStorageProp('status') status: string = 'Waiting'

  build() {
    Column({ space: 10 }) {
      Text($r('app.string.session_card_name')).fontSize(18).fontWeight(FontWeight.Medium)
      Text('Yuyu Code').fontSize(16)
      Text(this.status).fontSize(14)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.start_window_background'))
    .onClick(() => {
      postCardAction(this, { action: 'message', params: { refresh: 'true' } })
    })
  }
}
