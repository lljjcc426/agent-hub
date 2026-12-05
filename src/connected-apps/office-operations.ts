import type { JsonObject } from '#roppo-harness'
import { z } from 'zod'
import { localFilePath } from '../local-files.ts'

export const officeKinds = ['word', 'excel', 'powerpoint'] as const
export type OfficeKind = typeof officeKinds[number]
export const isOfficeConnection = (id: unknown) => officeKinds.some(kind=>id==='app:office-'+kind)
export const officeExtensions = { word: '.docx', excel: '.xlsx', powerpoint: '.pptx' } as const
const officeNames = { word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint' } as const

const body = String.raw`/body/(?:p\[(?:[1-9]\d{0,5}|@paraId=[A-Fa-f0-9]{8})\]|tbl\[[1-9]\d{0,5}\](?:/tr\[[1-9]\d{0,5}\](?:/tc\[[1-9]\d{0,5}\](?:/p\[(?:[1-9]\d{0,5}|@paraId=[A-Fa-f0-9]{8})\])?)?)?)`
const run = String.raw`${body}/r\[[1-9]\d{0,5}\]`
const drawing = String.raw`${run}/drawing\[[1-9]\d{0,5}\]`
const row = String.raw`/body/tbl\[[1-9]\d{0,5}\]/tr\[[1-9]\d{0,5}\]`
const wordParagraph = String.raw`/body/p\[(?:[1-9]\d{0,5}|@paraId=[A-Fa-f0-9]{8})\]`
const sheet = String.raw`/[^/\\\[\]\x00-\x1f]{1,31}`
const cell = String.raw`${sheet}/[A-Z]{1,3}[1-9]\d{0,6}`
const slide = String.raw`/slide\[[1-9]\d{0,5}\]`
const elementIndex = String.raw`(?:[1-9]\d{0,5}|@id=[1-9]\d{0,9})`
const shape = String.raw`${slide}/shape\[${elementIndex}\]`
const slideElement = String.raw`${slide}/(?:shape|picture|table|chart|group|connector)\[${elementIndex}\]`
const selection = (pattern: string) => z.string().max(150).regex(new RegExp('^(?:' + pattern + ')$(?![\\s\\S])', 'u'))
const text = z.string().max(8000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]*(?![\s\S])/u)
const font = z.string().min(1).max(80).regex(/^[\p{L}\p{M}\p{N} ._+()-]+$/u)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const format = {
  font: font.optional(),
  fontSize: z.number().min(1).max(300).optional().describe('Size in points'),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  color: color.optional(),
}
const fontFormat = z.object(format).strict()
const cellFormat = z.object({
  ...format,
  fill: color.optional(),
  numberFormat: text.min(1).max(128).optional().describe('Excel number format code'),
}).strict()
const replace = { oldText: text.min(1), newText: text.min(1) }
const wordRun = selection(run).describe('Exact Word text-run path from word_read, including /r[n]')
const excelCell = selection(cell).describe('One exact sheet/cell path, e.g. /Sheet1/B3')
const pptShape = selection(shape).describe('One exact shape path from powerpoint_read')
const edits = {
  word: z.union([
    z.object({ target: wordRun, kind: z.literal('replace_text').optional(), ...replace }).strict(),
    z.object({ target: wordRun, kind: z.literal('format'), format: fontFormat }).strict(),
    z.object({ target: selection(row), kind: z.literal('delete_row') }).strict(),
    z.object({ target: selection(drawing), kind: z.literal('delete_image') }).strict(),
    z.object({ target:selection('/body/tbl\\[[1-9]\\d{0,5}\\]'), kind:z.literal('delete_table') }).strict(),
    z.object({ target:selection(wordParagraph), kind:z.literal('insert_image'), imagePath:localFilePath,
      description:text.max(240).optional(), widthMm:z.number().min(10).max(155).default(120) }).strict(),
    z.object({ target:selection(wordParagraph), kind:z.literal('insert_table'),
      rows:z.array(z.array(text.max(240)).min(1).max(8)).min(1).max(20) }).strict(),
  ]),
  excel: z.union([
    z.object({ target: excelCell, kind: z.literal('set_value'), value: z.union([text, z.number(), z.boolean()]) }).strict(),
    z.object({ target: excelCell, kind: z.literal('set_formula'), formula: text.min(2).regex(/^=/) }).strict(),
    z.object({ target: excelCell, kind: z.literal('format'), format: cellFormat }).strict(),
  ]),
  powerpoint: z.union([
    z.object({ target: pptShape, kind: z.literal('replace_text'), ...replace }).strict(),
    z.object({ target: pptShape, kind: z.literal('format'), format: fontFormat }).strict(),
    z.object({ target: selection(slideElement), kind: z.literal('delete_element') }).strict(),
  ]),
}
export type OfficeEdit = z.infer<typeof edits[OfficeKind]>
export type OfficeEditKind = NonNullable<OfficeEdit['kind']>

export const officeAttachmentId = z.string().uuid()
export const officeDocumentSource = z.union([
  z.object({attachmentId:officeAttachmentId}),
  z.object({filePath:localFilePath.describe('Absolute local path or a path relative to the current workspace')}),
  z.object({deliveryId:z.string().uuid().describe('ID of a published file in this conversation')}),
])
export type OfficeDocumentSource = z.infer<typeof officeDocumentSource>
const documentFields = {
  attachmentId: officeAttachmentId.optional(),
  filePath: localFilePath.optional().describe('Absolute local path or a workspace-relative file path'),
  deliveryId: z.string().uuid().optional().describe('Published file ID in this conversation'),
}
export function documentSource(value: Record<string, unknown>): OfficeDocumentSource {
  if (Object.keys(documentFields).filter(key => value[key] !== undefined).length !== 1)
    throw new Error('Provide exactly one of attachmentId, filePath, or deliveryId')
  return officeDocumentSource.parse(value)
}
export const officeRevision = z.string().regex(/^[a-f0-9]{64}$/)
const readInputs = {
  word: selection([body, run, drawing].join('|')),
  excel: selection([sheet, cell, String.raw`${cell}:[A-Z]{1,3}[1-9]\d{0,6}`].join('|')),
  powerpoint: selection([slide, slideElement].join('|')),
}
const descriptions = {
  word: 'Use exact run paths for text and formatting. Delete rows, tables, or picture drawings. Use insert_image with a PNG or JPEG imagePath, or insert_table with rows, to add after a body paragraph.',
  excel: 'Set a cell value, set a formula starting with =, or format the font, fill or number format. Use exact sheet/cell paths from excel_read.',
  powerpoint: 'Replace exact shape text, format a shape’s text, or delete an element. Use paths from powerpoint_read.',
}

export function officeContract(kind: OfficeKind) {
  return {
    name: officeNames[kind],
    extension: officeExtensions[kind],
    description: descriptions[kind],
    read: z.object({
      ...documentFields,
      target: readInputs[kind].optional().describe('Exact element path within this document'),
      depth: z.number().int().min(0).max(3).optional(),
      offset: z.number().int().min(0).max(1000000).optional(),
      limit: z.number().int().min(1).max(40).optional(),
    }).strict(),
    edit: z.object({ ...documentFields, revision: officeRevision,
      edits: z.array(edits[kind] as z.ZodType<OfficeEdit>).min(1).max(24),
    }).strict(),
  }
}

export function formatProperties(kind: OfficeKind, values: z.infer<typeof cellFormat>): JsonObject {
  const properties: JsonObject = {}
  if (values.font !== undefined) {
    properties[kind === 'excel' ? 'font.name' : 'font'] = values.font
    if (kind === 'word') properties['font.ea'] = values.font
  }
  if (values.fontSize !== undefined) properties[kind === 'excel' ? 'font.size' : 'size'] = values.fontSize + 'pt'
  if (values.bold !== undefined) properties.bold = String(values.bold)
  if (values.italic !== undefined) properties.italic = String(values.italic)
  if (values.underline !== undefined) properties.underline = values.underline ? 'single' : 'none'
  if (values.color !== undefined) properties[kind === 'excel' ? 'font.color' : 'color'] = values.color
  if (values.fill !== undefined) properties.fill = values.fill
  if (values.numberFormat !== undefined) properties.numfmt = values.numberFormat
  return properties
}

export function isDeletion(edit: OfficeEdit) {
  return edit.kind === 'delete_row' || edit.kind === 'delete_image' || edit.kind === 'delete_element' || edit.kind === 'delete_table'
}

export function isInsertion(edit: OfficeEdit): edit is Extract<OfficeEdit, { kind:'insert_image'|'insert_table' }> {
  return edit.kind==='insert_image'||edit.kind==='insert_table'
}

export function editCommand(kind: OfficeKind, edit: OfficeEdit): JsonObject {
  if (edit.kind === 'format') return { command: 'set', path: edit.target, props: formatProperties(kind, edit.format) }
  if (edit.kind === 'set_value') return { command: 'set', path: edit.target,
    props: { value: typeof edit.value === 'string' && edit.value.startsWith("'") ? "'" + edit.value : String(edit.value), type: typeof edit.value === 'string' ? 'string' : typeof edit.value } }
  if (edit.kind === 'set_formula') return { command: 'set', path: edit.target, props: { formula: edit.formula } }
  if ('newText' in edit) return { command: 'set', path: edit.target, props: { text: edit.newText } }
  return { command: 'remove', path: edit.target }
}

export function officeKind(name: string): OfficeKind {
  const lower = name.toLowerCase()
  return officeKinds.find(kind => lower.endsWith(officeExtensions[kind])) ?? 'word'
}
