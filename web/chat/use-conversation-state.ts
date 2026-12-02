import { useCallback, useMemo, useState, type SetStateAction } from 'react'

// Change the conversation and its local state in the same render. A completion from
// an older thread still holds its old setter and cannot update the current thread.
export function useConversationState<T>(id: string | null, initial: () => T) {
  const visit = useMemo(() => ({id}), [id])
  const [stored, setStored] = useState(() => ({ visit, value: initial() }))
  let current = stored
  if (stored.visit !== visit) {
    current = { visit, value: initial() }
    setStored(current)
  }
  const set = useCallback((update: SetStateAction<T>) => setStored(previous => {
    if (previous.visit !== visit) return previous
    const value = typeof update === 'function' ? (update as (value: T) => T)(previous.value) : update
    return Object.is(previous.value, value) ? previous : { visit, value }
  }), [visit])
  return [current.value, set] as const
}

export function useConversationRef<T>(id: string | null, initial: () => T) {
  return useMemo(() => ({ current: initial() }), [id])
}
