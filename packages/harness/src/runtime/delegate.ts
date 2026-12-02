/** Only the parent can advertise this tool. The host binds each child's capabilities. */
export const delegateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['prompt', 'files'],
        properties: {
          prompt: { type: 'string', minLength: 1, maxLength: 8192 },
          files: {
            type: 'array',
            maxItems: 32,
            items: { type: 'string', minLength: 1, maxLength: 1024 },
          },
        },
      },
    },
  },
}

export interface DelegatedTask {
  prompt: string
  files: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseDelegation(value: unknown): DelegatedTask[] {
  if (
    !isRecord(value) || Object.keys(value).length !== 1 ||
    !Array.isArray(value.tasks) || value.tasks.length === 0 || value.tasks.length > 16
  ) throw new Error('delegate expects between 1 and 16 tasks')

  return value.tasks.map((task: unknown) => {
    if (
      !isRecord(task) || Object.keys(task).some((key) => key !== 'prompt' && key !== 'files') ||
      typeof task.prompt !== 'string' || !task.prompt.trim() || task.prompt.length > 8192 ||
      !Array.isArray(task.files) || task.files.length > 32 ||
      !task.files.every((path: unknown): path is string => typeof path === 'string' &&
        path.length > 0 && path.length <= 1024)
    ) throw new Error('Each delegated task requires a prompt and a list of files')
    return { prompt: task.prompt, files: [...new Set(task.files)] }
  })
}
