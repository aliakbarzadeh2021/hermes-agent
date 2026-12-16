/**
 * Fail the pack when the unpacked Electron tree is missing files the app cannot
 * start without (#102013, #169145). A locked file (EBUSY on
 * v8_context_snapshot.bin, AV, indexer) or a truncated Electron zip can leave a
 * torn win-unpacked / linux-unpacked: "Invalid file descriptor to ICU data" from
 * a missing icudtl.dat, empty locales/, or a blank window from a missing
 * renderer bundle. macOS bundles use a framework layout and are not checked here.
 *
 * Mirrors hermes_cli/main_desktop.py::_unpacked_tree_error; keep the shared lists
 * in sync. Note the Python side is a superset: it additionally checks the renderer
 * chunks and the node-pty native binary on the live/staged tree.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** Chromium payload beside the product exe — every non-macOS Electron layout. */
export const CHROMIUM_RUNTIME_FILES = ['icudtl.dat', 'resources.pak']

/** Windows-only DLLs Chromium opens at process start; absent in the #169145 Store MSIX. */
export const WIN32_RUNTIME_DLLS = ['ffmpeg.dll', 'libEGL.dll', 'libGLESv2.dll']

const PACKAGED_APP_FILES = ['resources/app.asar', 'resources/app.asar.unpacked/dist/index.html']

/**
 * @param {string} root unpacked Electron directory (win-unpacked, prepared electron/, …)
 * @param {{ platform?: string }} [opts]
 * @returns {string[]}
 */
export function missingChromiumRuntimeFiles(root, opts = {}) {
  const missing = CHROMIUM_RUNTIME_FILES.filter(rel => !fs.existsSync(path.join(root, rel)))
  const locales = path.join(root, 'locales')
  const hasLocale = fs.existsSync(locales) && fs.readdirSync(locales).some(name => name.endsWith('.pak'))
  if (!hasLocale) missing.push('locales/*.pak')
  if ((opts.platform || process.platform) === 'win32') {
    for (const rel of WIN32_RUNTIME_DLLS) {
      if (!fs.existsSync(path.join(root, rel))) missing.push(rel)
    }
  }
  return missing
}

/** @param {string} appOutDir @param {{ platform?: string }} [opts] @returns {string[]} */
export function missingUnpackedFiles(appOutDir, opts = {}) {
  const missing = [
    ...missingChromiumRuntimeFiles(appOutDir, opts),
    ...PACKAGED_APP_FILES.filter(rel => !fs.existsSync(path.join(appOutDir, rel))),
  ]
  return missing
}

/** @param {{ appOutDir: string, electronPlatformName: string }} context @returns {void} */
export function assertUnpackedComplete({ appOutDir, electronPlatformName }) {
  if (electronPlatformName === 'darwin') return
  const missing = missingUnpackedFiles(appOutDir, { platform: electronPlatformName })
  if (missing.length) {
    throw new Error(
      `Unpacked app is incomplete (${appOutDir}); missing: ${missing.join(', ')}. ` +
        'A running Hermes.exe, antivirus, indexer, or a truncated Electron download ' +
        'probably left a torn tree. Close Hermes, clear the packager cache if needed, then pack again.'
    )
  }
}

/**
 * Entry paths from a 7-Zip technical listing (`7z l -slt`), normalized to forward
 * slashes. In this format each entry starts at a `Path = ` line (the archive's own
 * metadata block comes first and has `Physical Size` but no `Size = `), fields
 * follow the `Path = ` line, and entries are separated by blank lines. Walking
 * `Path = ` records instead of splitting on whitespace keeps names intact when
 * they contain spaces ("locales/zh CN.pak" must not become "CN.pak", and
 * "backup icudtl.dat" must not pass for "icudtl.dat").
 * @param {string} listing raw `7z l -slt` output
 * @returns {string[]}
 */
export function parseSevenZipListing(listing) {
  const records = []
  let current = null
  for (const rawLine of listing.split('\n')) {
    const line = rawLine.replace(/\r/g, '')
    const pathMatch = /^[ \t]*Path = (.*)$/.exec(line)
    if (pathMatch) {
      current = { name: pathMatch[1], hasSize: false, dir: false }
      records.push(current)
      continue
    }
    if (!current) continue
    if (/^[ \t]*Size = /.test(line)) current.hasSize = true
    if (/^[ \t]*Folder = \+/.test(line)) current.dir = true
  }
  return records.filter(r => r.hasSize && !r.dir).map(r => r.name.replace(/\\/g, '/'))
}

/**
 * Paths listed inside a 7-Zip archive (`7z l -slt`), normalized to forward slashes.
 * @param {string} archive
 * @param {string} sevenZipBin
 * @returns {string[]}
 */
export function listArchivePaths(archive, sevenZipBin) {
  const listing = execFileSync(sevenZipBin, ['l', '-slt', archive], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return parseSevenZipListing(listing)
}

/**
 * @param {string[]} names archive entry paths
 * @param {{ platform?: string }} [opts]
 * @returns {string[]}
 */
export function missingChromiumRuntimeInListing(names, opts = {}) {
  const missing = []
  for (const rel of CHROMIUM_RUNTIME_FILES) {
    if (!names.some(name => name === rel || name.endsWith(`/${rel}`))) missing.push(rel)
  }
  if (!names.some(name => /(?:^|\/)locales\/[^/]+\.pak$/i.test(name))) {
    missing.push('locales/*.pak')
  }
  if ((opts.platform || process.platform) === 'win32') {
    for (const rel of WIN32_RUNTIME_DLLS) {
      if (!names.some(name => name === rel || name.endsWith(`/${rel}`))) missing.push(rel)
    }
  }
  return missing
}

/**
 * Refuse a prepared Electron zip or directory that cannot start Chromium (#169145).
 * @param {string} electron path to electron.zip or an unpacked electron/ directory
 * @param {string | null | undefined} [sevenZipBin] required when ``electron`` is a zip
 * @param {{ platform?: string }} [opts]
 * @returns {void}
 */
export function assertElectronRuntimeSource(electron, sevenZipBin, opts = {}) {
  if (!fs.existsSync(electron)) {
    throw new Error(`Prepared Electron input not found: ${electron}`)
  }
  const stat = fs.statSync(electron)
  if (stat.isDirectory()) {
    const missing = missingChromiumRuntimeFiles(electron, opts)
    if (missing.length) {
      throw new Error(`Prepared Electron distribution is incomplete (${electron}); missing: ${missing.join(', ')}`)
    }
    return
  }
  if (!electron.toLowerCase().endsWith('.zip')) {
    throw new Error(`Prepared Electron input must be a zip or directory: ${electron}`)
  }
  if (!sevenZipBin) {
    throw new Error(`Prepared Electron zip requires 7-Zip to verify Chromium runtime files: ${electron}`)
  }
  const missing = missingChromiumRuntimeInListing(listArchivePaths(electron, sevenZipBin), opts)
  if (missing.length) {
    throw new Error(`Prepared Electron archive is incomplete (${electron}); missing: ${missing.join(', ')}`)
  }
}
