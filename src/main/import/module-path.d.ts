declare module '*?modulePath' {
  /** electron-vite bundles the module on its own and gives its output path (D-071, D-087). */
  const path: string
  // eslint-disable-next-line no-restricted-syntax -- electron-vite's ?modulePath imports are default exports
  export default path
}

declare module '*.wasm?inline' {
  /** Vite inlines the file as a base64 `data:` URL (the import sandbox's SQLite, D-088). */
  const dataUrl: string
  // eslint-disable-next-line no-restricted-syntax -- Vite's ?inline imports are default exports
  export default dataUrl
}
