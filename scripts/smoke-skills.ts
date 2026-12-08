#!/usr/bin/env bun
/**
 * Skill-load smoke — load the markdown skills in src/core/skills/vault-skills
 * (or NXFLO_SKILL_DIR) and fail on any parse error, on an empty load, or, when
 * NXFLO_EXPECTED_SKILLS is set, on a loaded count that differs from it.
 *
 * scripts/container-skill-smoke.sh runs this on the source tree with --count,
 * then inside the built image with NXFLO_EXPECTED_SKILLS set to that count, so
 * packaging regressions (.dockerignore excluding the vault, the vault-skills
 * symlink left dangling, frontmatter rot) show up as a mismatch.
 *
 * Uses loadMarkdownSkills directly instead of registerMarkdownSkills so the
 * smoke doesn't need Google/CAPI/GTM env vars pulled in by tools/index.ts.
 *
 *   bun run scripts/smoke-skills.ts            # JSON summary + OK line
 *   bun run scripts/smoke-skills.ts --count    # print only the loaded count
 */
import { loadMarkdownSkills } from '../src/core/skills/markdownLoader.js'

const countOnly = process.argv.includes('--count')
const expectedEnv = process.env.NXFLO_EXPECTED_SKILLS
const expected = expectedEnv ? parseInt(expectedEnv, 10) : null
const dir = process.env.NXFLO_SKILL_DIR ?? new URL('../src/core/skills/vault-skills/', import.meta.url).pathname

const r = await loadMarkdownSkills(dir)

if (!countOnly) {
  const summary = {
    dir,
    loaded: r.skills.length,
    loaded_ids: r.skills.map(s => s.name).sort(),
    skipped: r.skipped,
    errors: r.errors,
  }
  console.log(JSON.stringify(summary, null, 2))
}

let failed = false
if (r.errors.length > 0) {
  console.error(`FAIL: ${r.errors.length} skill file(s) failed to parse`)
  failed = true
}
if (r.skills.length === 0) {
  console.error(`FAIL: no skills loaded from ${dir}`)
  failed = true
}
if (expected !== null && r.skills.length !== expected) {
  console.error(`FAIL: expected ${expected} skills, loaded ${r.skills.length}`)
  failed = true
}
if (failed) process.exit(1)

console.log(countOnly ? String(r.skills.length) : `OK: ${r.skills.length} skills loaded from ${dir}`)
