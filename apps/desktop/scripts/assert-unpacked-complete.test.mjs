import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  assertElectronRuntimeSource,
  assertUnpackedComplete,
  missingChromiumRuntimeInListing,
  missingUnpackedFiles,
  parseSevenZipListing,
  WIN32_RUNTIME_DLLS,
} from './assert-unpacked-complete.mjs'

const FILES = [
  'icudtl.dat',
  'resources.pak',
  'locales/en-US.pak',
  'resources/app.asar',
  'resources/app.asar.unpacked/dist/index.html',
  ...WIN32_RUNTIME_DLLS,
]
const dirs = []

/** @param {string} [skip] */
async function tree(skip) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'unpacked-'))
  dirs.push(root)
  for (const rel of FILES.filter(f => f !== skip)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    await writeFile(path.join(root, rel), 'x')
  }
  return root
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true })))
})

it('accepts a complete Windows tree', async () => {
  const appOutDir = await tree()
  expect(missingUnpackedFiles(appOutDir, { platform: 'win32' })).toEqual([])
  expect(() => assertUnpackedComplete({ appOutDir, electronPlatformName: 'win32' })).not.toThrow()
})

it.each(FILES)('rejects a Windows tree missing %s', async skip => {
  const appOutDir = await tree(skip)
  expect(() => assertUnpackedComplete({ appOutDir, electronPlatformName: 'win32' })).toThrow(/incomplete/)
})

it('does not judge macOS bundles', async () => {
  const appOutDir = await tree('icudtl.dat')
  expect(() => assertUnpackedComplete({ appOutDir, electronPlatformName: 'darwin' })).not.toThrow()
})

it('linux trees do not require the Windows Chromium DLLs', async () => {
  const appOutDir = await tree()
  for (const rel of WIN32_RUNTIME_DLLS) {
    await rm(path.join(appOutDir, rel), { force: true })
  }
  expect(missingUnpackedFiles(appOutDir, { platform: 'linux' })).toEqual([])
  expect(() => assertUnpackedComplete({ appOutDir, electronPlatformName: 'linux' })).not.toThrow()
})

it('archive listings report the same Chromium gaps the Store MSIX hit (#169145)', () => {
  expect(
    missingChromiumRuntimeInListing(
      ['snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'locales/'],
      { platform: 'win32' }
    )
  ).toEqual(expect.arrayContaining(['icudtl.dat', 'resources.pak', 'locales/*.pak', 'ffmpeg.dll']))
})

it('assertElectronRuntimeSource accepts a complete directory', async () => {
  const root = await tree()
  expect(() => assertElectronRuntimeSource(root, null, { platform: 'win32' })).not.toThrow()
})

it('assertElectronRuntimeSource refuses a directory missing icudtl.dat', async () => {
  const root = await tree('icudtl.dat')
  expect(() => assertElectronRuntimeSource(root, null, { platform: 'win32' })).toThrow(/icudtl\.dat/)
})

it('parseSevenZipListing keeps entry names with spaces intact', () => {
  // Real `7z 24.09 l -slt` layout: one ten-dash separator before the entries,
  // entries then separated by blank lines, each starting at a `Path = ` line.
  const listing = [
    '7-Zip 24.09 (x64) : Copyright (c) 1999-2024 Igor Pavlov : 2024-11-29', '',
    'Listing archive: test.zip', '',
    '--',
    'Path = test.zip',
    'Type = zip',
    'Physical Size = 1062', '',
    '----------',
    'Path = icudtl.dat',
    'Folder = -',
    'Size = 100', '',
    'Path = spaced dir\\icudtl backup.dat',
    'Folder = -',
    'Size = 50', '',
    'Path = locales\\zh CN.pak',
    'Folder = -',
    'Size = 20', '',
    'Path = locales',
    'Folder = +',
    'Size = 0', '',
  ].join('\n')
  expect(parseSevenZipListing(listing)).toEqual([
    'icudtl.dat',
    'spaced dir/icudtl backup.dat',
    'locales/zh CN.pak',
  ])
})

it('a name merely ending in icudtl.dat does not satisfy icudtl.dat', () => {
  // The old `l -ba` whitespace split truncated "backup icudtl.dat" to "icudtl.dat":
  // a zip without a real icudtl.dat then passed the guard (review of e7270dfb).
  const names = parseSevenZipListing(
    [
      '--',
      'Path = test.zip',
      'Type = zip',
      'Physical Size = 400', '',
      '----------',
      'Path = backup icudtl.dat',
      'Folder = -',
      'Size = 50', '',
      'Path = resources.pak',
      'Folder = -',
      'Size = 300', '',
      'Path = locales\\en-US.pak',
      'Folder = -',
      'Size = 20', '',
      'Path = ffmpeg.dll',
      'Folder = -',
      'Size = 1', '',
      'Path = libEGL.dll',
      'Folder = -',
      'Size = 1', '',
      'Path = libGLESv2.dll',
      'Folder = -',
      'Size = 1', '',
    ].join('\n')
  )
  expect(missingChromiumRuntimeInListing(names, { platform: 'win32' })).toEqual(['icudtl.dat'])
})

it('assertElectronRuntimeSource reports a missing input instead of ENOENT', () => {
  expect(() => assertElectronRuntimeSource('/definitely/not/here.zip', null, { platform: 'win32' }))
    .toThrow(/not found/)
})
