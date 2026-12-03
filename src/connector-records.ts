import { ConnectorReceipts, type ConnectorReceipt } from '#roppo-harness'
import type { ToolConnection } from './connector-config.ts'
import type { Store } from './store.ts'

export interface ProductConnectorReceipt extends ConnectorReceipt {
  ticketId: string
  agentId?: string
  connection: string
  tool: string
  revision?: string
}

export function connectorJournal(store: Store) {
  const journal = new ConnectorReceipts<ProductConnectorReceipt>({
    claim: (row) =>
      store.atomic(() => {
        const previous = store.get<ProductConnectorReceipt>('tool-receipt', row.id)
        if (!previous) store.put('tool-receipt', row.id, row)
        return previous
      }),
    put: (row) => store.put('tool-receipt', row.id, row),
  })
  const interrupted = store.db
    .prepare("SELECT body FROM records WHERE kind='tool-receipt' AND json_extract(body,'$.state')='running'")
    .all()
  journal.recover(interrupted.map((row) => JSON.parse(String(row.body)) as ProductConnectorReceipt))
  return journal
}

export function configuredConnections(config: Record<string, ToolConnection>) {
  return Object.entries(config).map(([id, c]) => ({
    id,
    label: c.label ?? id,
    enabled: c.enabled,
    transport: c.transport.kind,
    ...(c.transport.kind === 'cli-mcp' ? { workers: c.transport.workers } : {}),
    allowedTools: c.allowedTools,
  }))
}
export function connectorReceiptViews(store: Store, ticketId?: string) {
  // Status and inventory polls return metadata even when stored results contain large documents or images.
  const sql =
    "SELECT json_remove(body,'$.result','$.fingerprint') AS metadata FROM records WHERE kind='tool-receipt'"
  const rows =
    ticketId === undefined
      ? store.db.prepare(sql + ' ORDER BY rowid').all()
      : store.db.prepare(sql + " AND json_extract(body,'$.ticketId')=? ORDER BY rowid").all(ticketId)
  return rows.map((row) => {
    const metadata = JSON.parse(String(row.metadata)) as Omit<
      ProductConnectorReceipt,
      'result' | 'fingerprint'
    >
    return { ...metadata, resource: 'tool-call/' + metadata.id }
  })
}
