import { defineStore } from 'pinia'
import { defaultLocale, isLocale, type Locale } from 'src/i18n'

export interface State {
  darkMode: boolean
  lastDismissed: number
  locale: Locale
}

export const useAppearanceStore = defineStore('appearance', {
  state: (): State => ({
    darkMode: false,
    lastDismissed: 0,
    locale: defaultLocale,
  }),
  actions: {
    setDarkMode(darkMode: boolean) {
      this.darkMode = darkMode
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      return storage.put('appearance', JSON.stringify(state))
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async restore(storage): Promise<Partial<State>> {
      let appearance = '{}'
      try {
        appearance = await storage.get('appearance')
      } catch (error) {
        if (
          !error ||
          typeof error !== 'object' ||
          !('type' in error) ||
          error.type !== 'NotFoundError'
        ) {
          throw new Error('Unable to read appearance settings')
        }
      }
      const saved = JSON.parse(appearance) as Partial<State>
      return {
        ...saved,
        locale: isLocale(saved?.locale) ? saved.locale : defaultLocale,
      }
    },
  },
})
