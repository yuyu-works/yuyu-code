// Example prompt cards shown on a fresh page: clicking one only puts its prompt into the target
// input and moves focus there, never sending anything to the plugin.

import { Idea01Icon, PencilEdit02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageIdeaCards } from '@shared/plugin-pages'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePage } from './page-context'
import { MediaThumb } from './page-media'

export function IdeaCards({ node }: { node: PageIdeaCards }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  if (node.items.length === 0) return null
  return (
    <section
      className="kpp-ideas"
      data-narrow={page.widthClass === 'narrow' || undefined}
      aria-label={node.title ?? t('ideas.title')}
    >
      <header className="kpp-ideas__head">
        <Glyph icon={Idea01Icon} size={14} />
        <span>{node.title ?? t('ideas.title')}</span>
      </header>
      <div className="kpp-ideas__grid">
        {node.items.map((item) => (
          <button
            key={item.id}
            type="button"
            className="kpp-idea"
            data-text={!item.image || undefined}
            onClick={() => page.fill(node.target, item.prompt)}
          >
            {item.image && (
              <span className="kpp-idea__art">
                <MediaThumb media={item.image} />
                <span className="kpp-idea__overlay">
                  <span className="kpp-idea__prompt">{item.prompt}</span>
                  <span className="kpp-idea__use">
                    <Glyph icon={PencilEdit02Icon} size={12} />
                    <span>{t('ideas.use')}</span>
                  </span>
                </span>
              </span>
            )}
            <span className="kpp-idea__label">{item.label}</span>
            {!item.image && <span className="kpp-idea__prompt">{item.prompt}</span>}
          </button>
        ))}
      </div>
    </section>
  )
}
