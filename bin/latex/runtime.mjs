import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const version = '0.17.0'
export const release = version + '-v1-' + process.platform + '-' + process.arch
export const runtimeDirectory = fileURLToPath(new URL('../../dist/tectonic/' + release + '/', import.meta.url))
export const executable = process.platform === 'win32' ? 'tectonic.exe' : 'tectonic'
export const seedCache = join(runtimeDirectory, 'cache')
