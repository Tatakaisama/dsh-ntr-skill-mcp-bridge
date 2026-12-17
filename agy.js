import { lstatSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export function isAgy(def) {
  return /(?:^|[\\/])agy(?:\.exe|\.cmd)?$/i.test(def.command) && def.args?.[0] === 'acp'
}

// Agy matches a top-level exclude by folder, not by frontmatter name.
// Flat Markdown skills are manager-only; never exclude their parent directory.
export function agyOverlay(denied) {
  const folders = new Set()
  for (const item of denied) {
    if (item.form === 'file' || basename(item.path).toLowerCase() !== 'skill.md') continue
    const folder = basename(dirname(item.path))
    if (!folder || folder === '.' || folder === '..' || /[\\/]/.test(folder)) {
      throw new Error('dsh-managed: invalid Agy skill folder')
    }
    folders.add(folder)
  }
  if (!folders.size) return

  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-agy-'))
  const dir = join(root, '.agents')
  const file = join(dir, 'skills.json')
  let closed = false
  function close() {
    if (closed) return
    closed = true
    // --add-dir makes this workspace visible to the CLI. Never recursively
    // remove a workspace, follow a replaced directory, or delete extra files.
    try {
      if (!lstatSync(root).isDirectory()) return
      if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) unlinkSync(file)
        rmdirSync(dir)
      }
      rmdirSync(root)
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('dsh-managed: Agy temporary directory retained:', root, error.code)
    }
  }
  try {
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(file, JSON.stringify({ exclude: [...folders].sort() }), { flag: 'wx', mode: 0o600 })
    return { root, close }
  } catch (error) {
    close()
    throw error
  }
}
