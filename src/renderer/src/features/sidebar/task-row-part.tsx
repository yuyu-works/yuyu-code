import type { ComponentProps } from 'react'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'

const Row = lazyPart(() => import('./task-row').then((module) => ({ default: module.TaskRow })))

/** Most project lists have no active workflow. Reserve its place while the controls load. */
export function TaskRow(props: ComponentProps<typeof Row>) {
  return (
    <PartBoundary
      fallback={<div className="ui-as-side__item ui-as-chat-row__link" aria-hidden="true" />}
    >
      <Row {...props} />
    </PartBoundary>
  )
}
