declare module '*.sql?raw' {
  const sql: string
  // eslint-disable-next-line no-restricted-syntax -- Vite's ?raw imports are default exports
  export default sql
}
