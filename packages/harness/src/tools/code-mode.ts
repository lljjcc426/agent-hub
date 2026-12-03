import type { QuickJSDeferredPromise } from 'quickjs-emscripten'
import type { Json, JsonObject, ToolDefinition } from '../contracts/index.js'

export const codeTool: ToolDefinition = {
  name: 'code_mode',
  description:
    'Use bounded asynchronous JavaScript to call the available tools, await every call, and return only the JSON needed for this task. Use Promise.all for independent reads.',
  inputSchema: {
    type: 'object',
    required: ['source'],
    additionalProperties: false,
    properties: { source: { type: 'string', minLength: 1, maxLength: 16000 } },
  },
}
export interface ProgramOptions {
  names: readonly string[]
  aliases?: Readonly<Record<string, string>>
  signal?: AbortSignal
  outputBytes: number
  /** Expose per-child execution receipts for runtimes that retain original results. */
  receipts?: boolean
  invoke(name: string, args: JsonObject, index: number, signal: AbortSignal, receipt?: boolean): Promise<Json>
}

/** QuickJS exposes only this closure's selected actions. The caller owns admission, grants and receipts. */
export async function runToolProgram(source: string, options: ProgramOptions): Promise<Json> {
  if (!source.trim() || source.length > 16000) throw new Error('Expected a bounded JavaScript program')
  const wasm = await (await import('quickjs-emscripten')).getQuickJS()
  options.signal?.throwIfAborted()
  const runtime = wasm.newRuntime()
  runtime.setMemoryLimit(32 * 1024 * 1024)
  runtime.setMaxStackSize(512 * 1024)
  const vm = runtime.newContext(),
    pending: QuickJSDeferredPromise[] = [],
    jobs: Promise<void>[] = []
  const names = new Set(options.names)
  let open = true,
    outstanding = 0,
    count = 0,
    failure: unknown,
    wake: (() => void) | undefined
  const controller = new AbortController()
  const stop = () => {
    open = false
    controller.abort()
    wake?.()
  }
  const deadline = performance.now() + 60000
  let until = Math.min(deadline, performance.now() + 1000)
  const timer = setTimeout(stop, 60000)
  options.signal?.addEventListener('abort', stop, { once: true })
  runtime.setInterruptHandler(() => !open || performance.now() >= until)
  try {
    const invoke = vm.newFunction('invoke', (nameValue, argsValue, receiptValue) => {
      const name = vm.getString(nameValue),
        encoded = vm.getString(argsValue)
      if (!open || !names.has(name) || ++count > 128 || Buffer.byteLength(encoded) > 128 * 1024)
        throw new Error('Tool call outside program limits')
      const args = JSON.parse(encoded)
      if (args === null || typeof args !== 'object' || Array.isArray(args))
        throw new Error('Expected JSON object arguments')
      const receipt = options.receipts === true && vm.getNumber(receiptValue!) === 1
      const index = count,
        promise = vm.newPromise()
      pending.push(promise)
      outstanding++
      jobs.push(
        Promise.resolve().then(async () => {
          try {
            if (!open) return
            const value = await options.invoke(name, args, index, controller.signal, receipt)
            if (!open) return
            const raw = JSON.stringify(value)
            if (Buffer.byteLength(raw) > options.outputBytes)
              throw new Error('Tool result exceeds program budget')
            const handle = vm.newString(raw)
            try {
              promise.resolve(handle)
            } finally {
              handle.dispose()
            }
          } catch (error) {
            failure ??= error
            stop()
          } finally {
            outstanding--
            wake?.()
          }
        }),
      )
      return promise.handle
    })
    vm.setProp(vm.global, '__invoke', invoke)
    invoke.dispose()
    const program = [
      '(async(invoke)=>{ delete globalThis.__invoke; const tools=Object.create(null);',
      'for(const name of ' +
        JSON.stringify([...names]) +
        ') tools[name]=async(args={},options={})=>JSON.parse(await invoke(name,JSON.stringify(args),options?.receipt===true?1:0));',
      'for(const [alias,name] of ' +
        JSON.stringify(Object.entries(options.aliases ?? {})) +
        ') if(!Object.hasOwn(tools,alias)) Object.defineProperty(tools,alias,{value:tools[name]});',
      'Object.freeze(tools);return JSON.stringify((await(async()=>{',
      source,
      '})())??null)})(__invoke)',
    ].join('\n')
    const value = vm.evalCode(program, 'tool-program.js')
    if (value.error) {
      value.error.dispose()
      throw new Error('Invalid program or compute limit exceeded')
    }
    try {
      while (open) {
        until = Math.min(deadline, performance.now() + 1000)
        const result = runtime.executePendingJobs()
        if (result.error) {
          result.error.dispose()
          throw new Error('Program compute limit exceeded')
        }
        const state = vm.getPromiseState(value.value)
        if (state.type === 'rejected') {
          state.error.dispose()
          throw new Error('Tool program failed')
        }
        if (state.type === 'fulfilled') {
          try {
            if (outstanding) throw new Error('Await every submitted tool')
            const raw = vm.getString(state.value)
            if (Buffer.byteLength(raw) > options.outputBytes)
              throw new Error('Return a smaller program result')
            return JSON.parse(raw)
          } finally {
            state.value.dispose()
          }
        }
        if (!outstanding) throw new Error('Program is waiting without pending tools')
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
      options.signal?.throwIfAborted()
      throw failure ?? new Error('Tool program timed out')
    } finally {
      value.value.dispose()
    }
  } finally {
    stop()
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', stop)
    await Promise.allSettled(jobs)
    for (const result of pending) result.dispose()
    vm.dispose()
    runtime.dispose()
  }
}
