import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject } from '../../src/client/index.tsx'
import { en, NS, zh } from '../../src/client/locales.ts'

describe('@prism/prism-browser/client settings registration', () => {
  it('registers bilingual dictionaries, stylesheet, and settings.section slot on real SlotRegistry + LocaleRuntime, and cleans up on dispose', async () => {
    expect(inject).toEqual(['slots', 'locale'])
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())

    const appendedStyles: Array<{ dataset: Record<string, string>; textContent: string; removed: boolean; remove: () => void }> = []
    const fakeDocument = {
      createElement: () => {
        const el = {
          dataset: {} as Record<string, string>,
          textContent: '',
          removed: false,
          remove() { el.removed = true },
        }
        return el
      },
      head: {
        append: (node: (typeof appendedStyles)[number]) => {
          appendedStyles.push(node)
        },
        appendChild: (node: (typeof appendedStyles)[number]) => {
          appendedStyles.push(node)
          return node
        },
      },
    }
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true })

    try {
      const ctx = new Context()
      const locale = new LocaleRuntime(ctx)
      ctx.provide('locale', locale)
      const slots = new SlotRegistry(ctx)

      // Declare the parent settings.section.view factory so `settings.section` exists.
      slots.registerFactory({
        name: 'settings.section.view',
        scope: 'root',
        children: { 'settings.section': { kind: 'list', scope: 'root' } },
      }, () => null)

      const fiber = ctx.plugin({ name: 'prism-browser-client', inject: ['slots', 'locale'], apply })
      await fiber.await()

      expect(appendedStyles).toHaveLength(1)
      expect(appendedStyles[0]?.dataset['plugin']).toBe('prism-browser')
      expect(appendedStyles[0]?.removed).toBe(false)

      const entries = slots.entries('settings.section')
      expect(entries).toHaveLength(1)
      expect(entries[0]?.options.id).toBe('prism-browser')
      expect(entries[0]?.options.order).toBe(35)
      expect(locale.bind(NS)('nav')).toBe('Browser extension')

      await fiber.dispose()
      expect(slots.entries('settings.section')).toHaveLength(0)
      expect(appendedStyles[0]?.removed).toBe(true)
      await ctx.fiber.dispose()
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document
      } else {
        Object.defineProperty(globalThis, 'document', prevDocument)
      }
    }
  })
})
