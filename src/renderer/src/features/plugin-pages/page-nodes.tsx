// Renders every declarative component a platform 2 plugin page may return. All text is drawn as
// plain text, all colors come from theme tokens, and ordinary plugin dialogs keep the plugin's
// name and source pinned at the top so they stay visually distinct from host consent cards.

import { useState, type FormEvent } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  File01Icon,
  MoreHorizontalIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type {
  PageBadge,
  PageButton,
  PageDetail,
  PageDialog,
  PageEmpty,
  PageError,
  PageFieldRow,
  PageList,
  PageMenu,
  PageNode,
  PageSkeleton,
  PageTabs,
} from '@shared/plugin-pages'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@renderer/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@renderer/components/ui/empty'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Spinner } from '@renderer/components/ui/spinner'
import { Tabs, TabsList, TabsTrigger } from '@renderer/components/ui/tabs'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { BatchRow, ProgressCard } from './batch-row'
import { IdeaCards } from './idea-cards'
import { ImageComposer } from './image-composer'
import { MediaGrid } from './media-grid'
import { MediaStrip } from './media-picker'
import { overBy } from './media-picker-model'
import { MediaViewer } from './media-viewer'
import { OptionsButton } from './options-popover'
import { PluginOriginPill } from './origin-badge'
import { useActionState, usePage } from './page-context'
import {
  NumberFieldInput,
  SegmentedField,
  SelectField,
  SwitchField,
  TextAreaField,
  TextInputField,
} from './page-fields'
import { PAGE_ICONS } from './page-icons'
import { ProfileMenu, SummaryText } from './profile-picker'

const BADGE_VARIANT = {
  neutral: 'neutral',
  info: 'info',
  success: 'success',
  warning: 'warning',
  danger: 'error',
} as const

function buttonVariant(variant: PageButton['variant']) {
  if (variant === 'primary') return 'default'
  if (variant === 'danger') return 'destructive-outline'
  if (variant === 'quiet') return 'quiet'
  return 'outline'
}

export function PageActionButton({
  node,
  item,
  type = 'button',
  onAfterClick,
}: {
  node: Omit<PageButton, 'type'>
  item?: string
  type?: 'button' | 'submit'
  onAfterClick?: () => void
}) {
  const { t } = useTranslation('plugin-pages')
  const action = useActionState(node.action, node.disabled, item)
  const note = node.hint ?? (node.cost === 'maybe' ? t('summary.maybeCost') : undefined)
  const btn = (
    <Button
      type={type}
      size="sm"
      variant={buttonVariant(node.variant)}
      disabled={action.disabled}
      onClick={
        type === 'submit'
          ? undefined
          : () => {
              action.press()
              onAfterClick?.()
            }
      }
    >
      {action.running ? (
        <Spinner className="size-3.5" />
      ) : (
        node.icon && <Glyph icon={PAGE_ICONS[node.icon]} size={14} data-icon="inline-start" />
      )}
      {node.label}
    </Button>
  )
  if (!note) return btn
  return (
    <span className="kpp-btn-wrap">
      {btn}
      <span className="kpp-btn-hint" data-cost={node.cost === 'maybe' || undefined}>
        {note}
      </span>
    </span>
  )
}

function PageBadgeView({ badge }: { badge: Omit<PageBadge, 'type'> }) {
  return <Badge variant={BADGE_VARIANT[badge.tone ?? 'neutral']}>{badge.text}</Badge>
}

function PageEmptyView({ node }: { node: Omit<PageEmpty, 'type'> }) {
  // Default to the file glyph only when the plugin passed no icon.
  const glyph = node.icon ? PAGE_ICONS[node.icon] : File01Icon
  return (
    <Empty className="kpp-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Glyph icon={glyph} size={20} />
        </EmptyMedia>
        <EmptyTitle>{node.title}</EmptyTitle>
        {node.description && <EmptyDescription>{node.description}</EmptyDescription>}
      </EmptyHeader>
      {node.action && (
        <EmptyContent>
          <PageActionButton node={node.action} />
        </EmptyContent>
      )}
    </Empty>
  )
}

function PageErrorView({ node }: { node: PageError }) {
  return (
    <div className="kpp-error-card" role="alert">
      <Glyph icon={Alert02Icon} size={18} />
      <div className="kpp-error-card__text">
        <b>{node.title}</b>
        {node.description && <p>{node.description}</p>}
      </div>
      {node.action && <PageActionButton node={node.action} />}
    </div>
  )
}

function PageSkeletonView({ node }: { node: PageSkeleton }) {
  if (node.ratio) {
    const count = node.count ?? 4
    return (
      <div className="kpp-skel-grid" aria-busy="true">
        {Array.from({ length: count }, (_, i) => (
          <Skeleton
            key={i}
            className="kpp-skel-tile"
            style={{ aspectRatio: `${node.ratio![0]} / ${node.ratio![1]}` }}
          />
        ))}
      </div>
    )
  }
  const lines = node.lines ?? 3
  return (
    <div className="kpp-skel-lines" aria-busy="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className="kpp-skel-line" data-short={i === lines - 1 || undefined} />
      ))}
    </div>
  )
}

function PageTabsView({ node }: { node: PageTabs }) {
  const page = usePage()
  const value = String(page.values[node.id] ?? node.value)
  return (
    <Tabs
      value={value}
      onValueChange={(next: unknown) => {
        if (typeof next !== 'string' || next === value) return
        page.setValue(node.id, next)
        page.run(node.action, { values: { [node.id]: next } })
      }}
    >
      <TabsList className="kpp-tabs">
        {node.items.map((item) => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            disabled={page.frozen || page.busy !== null}
          >
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

function PageFieldRowView({ node }: { node: PageFieldRow }) {
  return (
    <div className="kpp-field">
      <span className="kpp-field__label">
        <b>{node.label}</b>
        {node.description && <small>{node.description}</small>}
      </span>
      <span className="kpp-field__control">
        {node.value !== undefined && <span className="kpp-field__value">{node.value}</span>}
        {node.children && node.children.length > 0 && <PageNodes nodes={node.children} />}
      </span>
    </div>
  )
}

function PageListView({ node }: { node: PageList }) {
  const page = usePage()
  if (node.items.length === 0) {
    return node.empty ? <PageEmptyView node={node.empty} /> : null
  }
  return (
    <div className="kpp-list" role="list">
      {node.items.map((item) => {
        const disabled = !item.action || page.frozen || page.busy !== null
        const content = (
          <>
            {item.icon && (
              <span className="kpp-list__icon" aria-hidden>
                <Glyph icon={PAGE_ICONS[item.icon]} size={16} />
              </span>
            )}
            <span className="kpp-list__text">
              <b>{item.title}</b>
              {item.subtitle && <small>{item.subtitle}</small>}
            </span>
            {item.badge && <PageBadgeView badge={item.badge} />}
            {item.end && <span className="kpp-list__end">{item.end}</span>}
          </>
        )
        if (!item.action) {
          return (
            <div key={item.id} role="listitem" className="kpp-list__row" data-kpp-focus={item.id}>
              {content}
            </div>
          )
        }
        return (
          <button
            key={item.id}
            type="button"
            role="listitem"
            className="kpp-list__row kpp-list__row--btn"
            data-kpp-focus={item.id}
            disabled={disabled}
            onClick={() => {
              page.markFocus(item.id)
              page.run(item.action!, { item: item.id })
            }}
          >
            {content}
          </button>
        )
      })}
    </div>
  )
}

function PageDetailView({ node }: { node: PageDetail }) {
  return (
    <section className="kpp-detail">
      {(node.title || node.subtitle || node.icon || node.badges?.length) && (
        <header className="kpp-detail__head">
          {node.icon && (
            <span className="kpp-detail__icon" aria-hidden>
              <Glyph icon={PAGE_ICONS[node.icon]} size={18} />
            </span>
          )}
          <div className="kpp-detail__titles">
            {node.title && <h3>{node.title}</h3>}
            {node.subtitle && <p>{node.subtitle}</p>}
          </div>
          {node.badges && node.badges.length > 0 && (
            <div className="kpp-detail__badges">
              {node.badges.map((badge, i) => (
                <PageBadgeView key={i} badge={badge} />
              ))}
            </div>
          )}
        </header>
      )}
      {node.fields && node.fields.length > 0 && (
        <dl className="kpp-detail__fields">
          {node.fields.map((field, i) => (
            <div key={i} className="kpp-detail__row">
              <dt>{field.label}</dt>
              <dd data-mono={field.mono || undefined}>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {node.text && <p className="kpp-detail__text">{node.text}</p>}
      {node.actions && node.actions.length > 0 && (
        <div className="kpp-detail__actions">
          {node.actions.map((button) => (
            <PageActionButton key={button.action} node={button} />
          ))}
        </div>
      )}
    </section>
  )
}

function PageMenuView({ node }: { node: PageMenu }) {
  const page = usePage()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm" disabled={page.frozen || page.busy !== null}>
            <Glyph
              icon={node.icon ? PAGE_ICONS[node.icon] : MoreHorizontalIcon}
              size={14}
              data-icon="inline-start"
            />
            {node.label}
            <Glyph icon={ArrowDown01Icon} size={12} data-icon="inline-end" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {node.items.map((item) => (
          <DropdownMenuItem
            key={item.action}
            variant={item.danger ? 'destructive' : 'default'}
            disabled={item.disabled || page.frozen || page.busy !== null}
            onClick={() => page.run(item.action)}
          >
            {item.icon && <MenuGlyph icon={PAGE_ICONS[item.icon]} />}
            <span className="kpp-menu__item">
              <span>{item.label}</span>
              {item.description && <small>{item.description}</small>}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PageDialogView({ node }: { node: PageDialog }) {
  const { t } = useTranslation('common')
  const page = usePage()
  const [open, setOpen] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && node.children) page.discard(node.children)
        setOpen(next)
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant={buttonVariant(node.trigger.variant)}
            disabled={node.trigger.disabled || page.frozen || page.busy !== null}
          >
            {node.trigger.icon && (
              <Glyph icon={PAGE_ICONS[node.trigger.icon]} size={14} data-icon="inline-start" />
            )}
            {node.trigger.label}
          </Button>
        }
      />
      <DialogContent className="kpp-dialog">
        {/* Ordinary plugin dialog: always shows the plugin's own provenance, never host consent chrome. */}
        <div className="kpp-dialog__origin">
          <PluginOriginPill surface={page.surface} />
        </div>
        <DialogHeader>
          <DialogTitle>{node.title}</DialogTitle>
          {node.description && <DialogDescription>{node.description}</DialogDescription>}
        </DialogHeader>
        {node.children && node.children.length > 0 && (
          <div className="kpp-dialog__body">
            <PageNodes nodes={node.children} />
          </div>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" size="sm" />}>
            {t('actions.cancel')}
          </DialogClose>
          {node.actions?.map((button) => (
            <PageActionButton
              key={button.action}
              node={button}
              onAfterClick={() => setOpen(false)}
            />
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function hasOverLimitPicker(nodes: readonly PageNode[], values: Record<string, unknown>): boolean {
  for (const node of nodes) {
    if (node.type === 'mediaPicker' && overBy(node, values[node.id]) > 0) return true
    if (
      (node.type === 'section' || node.type === 'stack' || node.type === 'toolbar') &&
      hasOverLimitPicker(node.children, values)
    ) {
      return true
    }
    if (node.type === 'fieldRow' && node.children && hasOverLimitPicker(node.children, values)) {
      return true
    }
  }
  return false
}

function PageFormView({ node }: { node: Extract<PageNode, { type: 'form' }> }) {
  const page = usePage()
  const overLimit = hasOverLimitPicker(node.children, page.values)
  const submitNode = node.submit
    ? overLimit
      ? { ...node.submit, disabled: true }
      : node.submit
    : null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (!submitNode || submitNode.disabled || page.frozen || page.busy !== null) return
    page.run(submitNode.action)
  }
  return (
    <form className="kpp-form" onSubmit={submit}>
      <div className="kpp-card">
        {node.children.map((child, index) => (
          <div
            key={'id' in child ? `${child.type}:${child.id}` : `${child.type}:${index}`}
            className="kpp-card__row"
          >
            <PageNodeView node={child} />
          </div>
        ))}
      </div>
      {submitNode && (
        <div className="kpp-form__foot">
          <PageActionButton node={submitNode} type="submit" />
        </div>
      )}
    </form>
  )
}

export function PageNodeView({ node }: { node: PageNode }) {
  const page = usePage()
  switch (node.type) {
    case 'text':
      return (
        <p className="kpp-text" data-tone={node.tone ?? 'default'} data-size={node.size ?? 'body'}>
          {node.text}
        </p>
      )
    case 'icon':
      return (
        <span className="kpp-icon" aria-hidden>
          <Glyph icon={PAGE_ICONS[node.name]} size={16} />
        </span>
      )
    case 'badge':
      return <PageBadgeView badge={node} />
    case 'button':
      return <PageActionButton node={node} />
    case 'empty':
      return <PageEmptyView node={node} />
    case 'error':
      return <PageErrorView node={node} />
    case 'skeleton':
      return <PageSkeletonView node={node} />
    case 'section':
      return (
        <section className="kpp-section">
          {(node.title || node.description) && (
            <header className="kpp-section__head">
              {node.title && <h2 className="kpp-section__title">{node.title}</h2>}
              {node.description && <p className="kpp-section__desc">{node.description}</p>}
            </header>
          )}
          <div className="kpp-section__body">
            <PageNodes nodes={node.children} />
          </div>
        </section>
      )
    case 'stack':
      return (
        <div
          className="kpp-stack"
          data-dir={node.direction ?? 'column'}
          data-gap={node.gap ?? 'md'}
          data-align={node.align ?? 'start'}
          data-wrap={node.wrap || undefined}
        >
          <PageNodes nodes={node.children} />
        </div>
      )
    case 'toolbar':
      return (
        <div className="kpp-toolbar" data-narrow={page.widthClass === 'narrow' || undefined}>
          <PageNodes nodes={node.children} />
        </div>
      )
    case 'tabs':
      return <PageTabsView node={node} />
    case 'form':
      return <PageFormView node={node} />
    case 'fieldRow':
      return <PageFieldRowView node={node} />
    case 'list':
      return <PageListView node={node} />
    case 'detail':
      return <PageDetailView node={node} />
    case 'menu':
      return <PageMenuView node={node} />
    case 'dialog':
      return <PageDialogView node={node} />
    case 'textInput':
      return <TextInputField node={node} />
    case 'textArea':
      return <TextAreaField node={node} />
    case 'numberField':
      return <NumberFieldInput node={node} />
    case 'select':
      return <SelectField node={node} />
    case 'switch':
      return <SwitchField node={node} />
    case 'segmented':
      return <SegmentedField node={node} />
    case 'mediaPicker':
      return <MediaStrip picker={node} />
    case 'optionsPopover':
      return <OptionsButton options={node} />
    case 'profilePicker':
      return <ProfileMenu profile={node} />
    case 'submitSummary':
      return <SummaryText summary={node} />
    case 'imageComposer':
      return <ImageComposer node={node} />
    case 'ideaCards':
      return <IdeaCards node={node} />
    case 'mediaGrid':
      return <MediaGrid node={node} />
    case 'mediaViewer':
      return <MediaViewer node={node} />
    case 'batchRow':
      return <BatchRow node={node} />
    case 'progress':
      return <ProgressCard node={node} />
  }
}

export function PageNodes({ nodes }: { nodes: readonly PageNode[] }) {
  return (
    <>
      {nodes.map((node, index) => (
        <PageNodeView
          key={'id' in node ? `${node.type}:${node.id}` : `${node.type}:${index}`}
          node={node}
        />
      ))}
    </>
  )
}
