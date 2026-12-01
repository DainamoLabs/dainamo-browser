declare module '*?modulePath' {
  /** electron-vite bundles the module on its own and gives its output path (D-071). */
  const path: string
  // eslint-disable-next-line no-restricted-syntax -- electron-vite's ?modulePath imports are default exports
  export default path
}
