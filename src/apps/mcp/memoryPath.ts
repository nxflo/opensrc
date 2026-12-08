import { resolve, sep } from 'path'

/**
 * Resolve a memory file path for the `nxflo://memory/{file}` MCP resource.
 *
 * Returns the canonical absolute path if `fileName` resolves safely inside
 * `memoryDir`, or `null` if the input contains path metacharacters or
 * escapes the directory.
 *
 * The previous handler had three concrete bugs we close here:
 *   1. The path it validated (`join(memDir, fileName)`) was not the path it
 *      read (`join(memDir, fileName + '.md')`).
 *   2. `startsWith(memDir)` without a trailing separator allowed sibling
 *      directory escape via prefix collision (`/x/memory` matches
 *      `/x/memory_backup`).
 *   3. No call to `resolve()` meant `..` segments were never collapsed.
 *
 * Tested independently in test/mcpMemoryPath.test.ts so we don't need to
 * spin up the MCP SDK to assert the contract.
 */
export function resolveMemoryFilePath(memoryDir: string, fileName: string): string | null {
  if (!fileName) return null
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0')) return null
  if (fileName === '.' || fileName === '..') return null

  const memDir = resolve(memoryDir)
  const withExt = fileName.endsWith('.md') ? fileName : `${fileName}.md`
  const filePath = resolve(memDir, withExt)

  if (filePath !== memDir && !filePath.startsWith(memDir + sep)) return null
  return filePath
}
