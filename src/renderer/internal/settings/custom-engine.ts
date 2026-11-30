import { isValidSearchTemplate, QUERY_PLACEHOLDER } from '@shared/search-engines'

/** Limits of the custom search engine form (the settings schema enforces them in main). */
export const MAX_ENGINE_NAME_LENGTH = 64
export const MAX_SEARCH_TEMPLATE_LENGTH = 2048

/** Why a custom engine cannot be saved, or null if it can. */
export function customEngineProblem(name: string, template: string): string | null {
  if (name.trim() === '') return 'Give the search engine a name.'
  if (!template.includes(QUERY_PLACEHOLDER)) {
    return `The address must contain ${QUERY_PLACEHOLDER} where the search terms go.`
  }
  if (!isValidSearchTemplate(template)) {
    return `Enter an http:// or https:// address with ${QUERY_PLACEHOLDER} exactly once.`
  }
  return null
}
