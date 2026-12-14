import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { fitChatAttachmentImage } from '../src/chat-images.ts'
import { viewImage } from '../src/direct-images.ts'
import { DirectSkillResources } from '../src/direct-skill-resources.ts'

let folder: string
beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), 'direct-resources-'))) })
afterEach(() => rmSync(folder, {recursive: true, force: true}))

function bundle(root: string, id: string) {
  mkdirSync(root, {recursive: true})
  const file = join(root, 'SKILL.md')
  const instructions = 'Read the guide.'
  writeFileSync(file, instructions)
  return {id, name: id, file, instructions}
}

it('grants only the chosen bundles and revokes replaced roots without blocking other skills', () => {
  const state = join(folder, 'state')
  const a = join(folder, 'outside')
  const b = join(state, 'workspace', '.agents', 'skills', 'inside')
  const resources = new DirectSkillResources([
    bundle(a, 'one'), bundle(b, 'two'), bundle(join(state, 'private'), 'private'),
    {...bundle(join(folder, 'changed'), 'changed'), instructions: 'Stale snapshot'},
    {id: 'inline', name: 'inline', instructions: 'Use /tmp'},
  ], state)
  expect(resources.commandRoots()).toEqual([a, b])
  expect(resources.resolve(join(b, 'references', 'guide'))).toEqual({root: b, path: 'references/guide'})
  expect(resources.resolve(join(a, '..', 'sibling'))).toBeUndefined()
  renameSync(a, a + '-previous')
  bundle(a, 'replacement')
  expect(resources.commandRoots()).toEqual([b])
  expect(() => resources.resolve(join(a, 'script.py'))).toThrow('changed')
  renameSync(b, b + '-previous')
  symlinkSync(a, b)
  expect(resources.commandRoots()).toEqual([])
})

it.each(['png', 'jpeg', 'webp', 'gif'] as const)('decodes a %s and keeps original bytes when supported', async format => {
  const bytes = await sharp({create: {width: 20, height: 12, channels: 3, background: '#809922'}}).toFormat(format).toBuffer()
  // Detect the format from the actual data, independent of extension.
  const path = join(folder, 'figure')
  writeFileSync(path, bytes)
  const result = await viewImage({path}, folder, undefined, new AbortController().signal)
  const fitted = await fitChatAttachmentImage(result, 8192)
  const image = fitted.contentItems.find(item => item.type === 'inputImage')
  if (format === 'gif') expect(image?.imageUrl).toMatch(/^data:image\/webp;base64,/)
  else expect(image?.imageUrl).toBe('data:image/' + format + ';base64,' + bytes.toString('base64'))
  const tiny = await fitChatAttachmentImage(result, 32)
  expect(tiny.success).toBe(false)
  expect(tiny.contentItems.some(item => item.type === 'inputImage')).toBe(false)
})

it('rejects a truncated raster before handing it to the model, even with a valid header', async () => {
  const bytes = await sharp({create: {width: 300, height: 300, channels: 3, background: 'green'}}).png().toBuffer()
  const partial = bytes.subarray(0, bytes.length >> 1)
  expect((await sharp(partial).metadata()).width).toBe(300)
  writeFileSync(join(folder, 'incomplete.png'), partial)
  const result = await viewImage({path: 'incomplete.png'}, folder, undefined, new AbortController().signal)
  const fitted = await fitChatAttachmentImage(result, 8192)
  expect(fitted).toMatchObject({success: false, contentItems: [{type:'inputText', text: expect.stringContaining('decode')}]})
})
