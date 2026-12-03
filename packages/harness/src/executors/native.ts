/** Optional adapter for an independently installed agent CLI and its own login and transcript. */
export { createNativeExecutor } from './native-cli.js'
export type { NativeExecutorOptions, ExternalExecutor, ExternalGrant, ExternalRequest, ExternalResult } from './native-cli.js'
export { createExternalExecutorTool } from './tool.js'
