import parserPath from './parser/filter-parser?modulePath'

/**
 * The filter list parser's script: electron-vite builds `parser/filter-parser.ts` as its own
 * bundle next to the main bundle (in the app's asar when packaged), run in a utility process
 * (D-095). Kept in its own module so unit tests never load it.
 */
export const FILTER_PARSER_PATH: string = parserPath
