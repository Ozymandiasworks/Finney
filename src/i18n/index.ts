import enUS from './en-us'
import frFR from './fr-fr'

const defaultLocale = 'en-us'

const messages = {
  'en-us': enUS,
  'fr-fr': frFR,
}

export type Locale = keyof typeof messages

export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(messages, value)
  )
}

const translatedLocaleOptions = [
  { value: 'en-us', label: 'English' },
  { value: 'fr-fr', label: 'Français' },
]

export { messages, defaultLocale, translatedLocaleOptions as localeOptions }
