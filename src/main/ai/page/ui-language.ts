import { MAX_LANGUAGE_NAME_LENGTH } from '@shared/page-context'

/**
 * The language "Translate to …" names (D-123): the UI language Chromium chose from the
 * system (`app.getLocale()`, e.g. `de-AT`), as its English name ("German"), since the app's
 * own text is English. English if the locale is not one `Intl` knows.
 */
export function uiLanguageName(locale: string): string {
  try {
    const language = new Intl.Locale(locale).language
    const name = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(language)
    if (name === undefined || name === '' || name.length > MAX_LANGUAGE_NAME_LENGTH) {
      return 'English'
    }
    return name
  } catch {
    // An empty or malformed locale (Intl throws a RangeError): the app's own language.
    return 'English'
  }
}
