import type { Message, ModelMeasurement, ModelProvider, ModelUsage, ToolDefinition } from '../contracts/index.js'
import type { ExecutionLog } from './journal.js'

export function integer(name: string, value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(name + ' outside supported range')
  return value
}

export class ModelBudgetError extends Error {
  constructor(readonly reason: 'run_step_limit' | 'role_step_limit' | 'token_budget' | 'cost_budget' | 'quote_unavailable', message: string) {
    super(message)
  }
}

export interface RunCaps {
  maxSteps: number
  maxToolCalls: number
  maxChildren: number
  parentReserveTokens?: number
  parentReserveCostMicros?: number
  maxTokens?: number
  maxCostMicros?: number
}

/** Reserve synchronously before admitting concurrent inference; a missing usage receipt consumes the reservation. */
export function budget(log: ExecutionLog, caps: RunCaps) {
  const state = log.read('budget') ?? { steps: 0, calls: 0, children: 0, tokens: 0, cost: 0 }
  const get = (key: string) => Number(state[key] ?? 0)
  const save = () => log.commit('budget', state)
  return {
    admit(
      provider: ModelProvider,
      messages: Message[],
      tools: ToolDefinition[],
      reserveParent: boolean,
      taskId: string,
      taskLimit?: number,
      measurement?: ModelMeasurement,
    ) {
      if (get('steps') >= caps.maxSteps - Number(reserveParent))
        throw new ModelBudgetError('run_step_limit', 'Run model step budget exhausted')
      const taskKey = 'roleSteps/' + taskId
      if (taskLimit !== undefined && get(taskKey) >= taskLimit)
        throw new ModelBudgetError('role_step_limit', 'Task role model step budget exhausted')
      const limited = caps.maxTokens !== undefined || caps.maxCostMicros !== undefined
      const quote = limited ? provider.quote?.({ messages, tools, measurement }) : undefined
      if (limited && !quote) throw new ModelBudgetError('quote_unavailable', 'Provider has no guaranteed inference budget estimate')
      const tokens = quote ? integer('token reservation', quote.tokens, 0, Number.MAX_SAFE_INTEGER) : 0
      const cost =
        caps.maxCostMicros === undefined
          ? 0
          : integer('cost reservation', quote?.costMicros ?? NaN, 0, Number.MAX_SAFE_INTEGER)
      const parentTokens = reserveParent ? caps.parentReserveTokens ?? get('rootTokens') : 0
      const parentCost = reserveParent ? caps.parentReserveCostMicros ?? get('rootCost') : 0
      if (caps.maxTokens !== undefined && tokens > caps.maxTokens - get('tokens') - parentTokens)
        throw new ModelBudgetError('token_budget', 'Run token budget exhausted')
      if (caps.maxCostMicros !== undefined && cost > caps.maxCostMicros - get('cost') - parentCost)
        throw new ModelBudgetError('cost_budget', 'Run cost budget exhausted')
      const step = get('steps') + 1
      if (!reserveParent && limited) Object.assign(state, { rootTokens: tokens, rootCost: cost })
      if (taskLimit !== undefined) state[taskKey] = get(taskKey) + 1
      Object.assign(state, { steps: step, tokens: get('tokens') + tokens, cost: get('cost') + cost })
      save()
      return { step, tokens, cost }
    },
    settle(held: { tokens: number; cost: number }, usage: ModelUsage | undefined, calls: number) {
      if (caps.maxTokens !== undefined && usage) {
        const actual = Math.max(usage.totalTokens ?? 0, usage.inputTokens + usage.outputTokens)
        if (actual > held.tokens) throw new Error('Provider exceeded its guaranteed token estimate')
        state.tokens = get('tokens') - held.tokens + actual
      }
      if (caps.maxCostMicros !== undefined && usage?.costMicros !== undefined) {
        if (usage.costMicros > held.cost) throw new Error('Provider exceeded its guaranteed cost estimate')
        state.cost = get('cost') - held.cost + usage.costMicros
      }
      if (calls > caps.maxToolCalls - get('calls')) throw new Error('Tool call budget exceeded')
      state.calls = get('calls') + calls
      save()
    },
    programCall(operation: string) {
      const key = 'program-call/' + operation
      if (state[key]) return
      if (get('calls') >= caps.maxToolCalls) throw new Error('Tool call budget exceeded')
      state.calls = get('calls') + 1
      state[key] = true
      save()
    },
    children(n: number, key: string) {
      const old = state[key]
      // Journals from the first checkpoint format stored a boolean. The exact old
      // allocation is unknown, so conservatively reserve the new batch in full.
      const previous = typeof old === 'number' ? old : 0
      const extra = Math.max(0, n - previous)
      if (!extra) return
      if (get('children') + extra > caps.maxChildren) throw new Error('Run child task budget exceeded')
      state.children = get('children') + extra
      state[key] = n
      save()
    },
  }
}
