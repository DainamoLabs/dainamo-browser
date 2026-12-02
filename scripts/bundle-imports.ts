import ts from 'typescript'

/**
 * The module specifiers a bundle loads: static imports and re-exports, `import(…)`, and
 * `require(…)` including member calls such as `module.require(…)` or `x['require'](…)`.
 * A call with a computed argument gives `<computed>`. Read from the syntax tree: a text
 * search also matched strings such as `case "from":` in the filter engine's code.
 */
export function importsOf(code: string): string[] {
  const specifiers = new Set<string>()
  const source = ts.createSourceFile('index.js', code, ts.ScriptTarget.Latest, true)
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.add(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      const callee = node.expression
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword
      const isRequire =
        (ts.isIdentifier(callee) && callee.text === 'require') ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require') ||
        (ts.isElementAccessExpression(callee) &&
          ts.isStringLiteralLike(callee.argumentExpression) &&
          callee.argumentExpression.text === 'require')
      if ((isImport || isRequire) && first !== undefined) {
        specifiers.add(ts.isStringLiteralLike(first) ? first.text : '<computed>')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...specifiers]
}
