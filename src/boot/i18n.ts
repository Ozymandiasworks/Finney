import { messages, defaultLocale } from 'src/i18n'
import { boot } from 'quasar/wrappers'
import { createI18n } from 'vue-i18n'
import enUS from 'quasar/lang/en-US'
import fr from 'quasar/lang/fr'
import { watch } from 'vue'
import { useAppearanceStore } from 'src/stores/appearance'

const quasarLanguages = { 'en-us': enUS, 'fr-fr': fr }

const i18n = createI18n({
  locale: defaultLocale,
  fallbackLocale: defaultLocale,
  globalInjection: true,
  messages,
})

export default boot(async ({ app }) => {
  app.use(i18n)
  const appearance = useAppearanceStore()
  await appearance.restored
  watch(
    () => appearance.locale,
    locale => {
      i18n.global.locale = locale
      app.config.globalProperties.$q.lang.set(quasarLanguages[locale])
    },
    { immediate: true, flush: 'sync' },
  )
})

export { i18n }
