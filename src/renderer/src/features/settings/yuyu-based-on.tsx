// The About card's line saying Yuyu Code is a modified version of Kettu and since when, as section
// 5 of the AGPL asks of a modified version, with links to Kettu and to the license.

import { LICENSE_URL, UPSTREAM_URL } from '@shared/yuyu/brand'
import { Trans } from '@renderer/components/trans'

export function YuyuBasedOn() {
  return (
    <small>
      <Trans
        ns="yuyu"
        i18nKey="about.basedOn"
        components={{
          kettu: <a href={UPSTREAM_URL} target="_blank" rel="noreferrer" className="k-link" />,
          license: <a href={LICENSE_URL} target="_blank" rel="noreferrer" className="k-link" />,
        }}
      />
    </small>
  )
}
