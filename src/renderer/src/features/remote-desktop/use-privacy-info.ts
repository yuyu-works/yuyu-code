import { useEffect, useRef, useState } from 'react'

export function usePrivacyInfo(shown: boolean) {
  const [info, setInfo] = useState<{ supported: boolean; thumbnail: string | null }>({
    supported: true,
    thumbnail: null,
  })
  const revision = useRef(0)
  useEffect(() => {
    if (!shown) return
    const read = revision.current
    let live = true
    window.kettu.remoteDesktop.request('remoteDesktop.privacyInfo', {}).then(
      (next) => {
        if (live && read === revision.current) setInfo(next)
      },
      () => {
        // A helper still starting has not answered whether it supports covers.
      },
    )
    return () => {
      live = false
    }
  }, [shown])
  return {
    ...info,
    picked(thumbnail: string) {
      revision.current++
      setInfo({ supported: true, thumbnail })
    },
  }
}
