import type { AccessOptions } from '../../src/connected-apps/communications-permissions.ts'
import type { AppKind } from '../../src/connected-apps/contract.ts'

export function CommunicationAccessFields({
  kind,
  options,
  setOptions,
  write,
  setWrite,
  L,
}: {
  kind: AppKind
  options: AccessOptions
  setOptions: (value: AccessOptions) => void
  write: boolean
  setWrite: (value: boolean) => void
  L: (en: string, zh: string) => string
}) {
  return (
    <>
      {kind === 'outlook' ? (
        <label>
          {L('Mail access', '邮件权限')}{' '}
          <select
            value={options.outlookMail === false ? 'none' : write ? 'write' : 'read'}
            onChange={(e) => {
              setOptions({ ...options, outlookMail: e.target.value !== 'none' })
              setWrite(e.target.value === 'write')
            }}
          >
            <option value="none">{L('Off', '不开启')}</option>
            <option value="read">{L('Read mail', '只读邮件')}</option>
            <option value="write">{L('Read and send mail', '读取和发送邮件')}</option>
          </select>
        </label>
      ) : (
        <label>
          <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
          {L('Request permission to write', '请求写入权限')}
        </label>
      )}
      {kind === 'outlook' && (
        <label>
          {L('Calendar access', '日历权限')}{' '}
          <select
            value={options.calendarAccess ?? 'none'}
            onChange={(e) =>
              setOptions({ ...options, calendarAccess: e.target.value as AccessOptions['calendarAccess'] })
            }
          >
            <option value="none">{L('Off', '不开启')}</option>
            <option value="read">{L('Read calendars', '只读日历')}</option>
            <option value="write">{L('Read and edit events', '读取和编辑日程')}</option>
          </select>
        </label>
      )}
      {kind === 'slack' && (
        <>
          <label>
            {L('Workspace search', '工作区搜索')}{' '}
            <select
              value={options.searchAccess ?? 'none'}
              onChange={(e) =>
                setOptions({
                  searchAccess: e.target.value as AccessOptions['searchAccess'],
                  searchFiles: e.target.value !== 'none' && options.searchFiles === true,
                  searchPeople: e.target.value !== 'none' && options.searchPeople === true,
                })
              }
            >
              <option value="none">{L('Off', '不开启')}</option>
              <option value="public">{L('Public channels', '公开频道')}</option>
              <option value="private">{L('Include private channels and DMs', '包含私有频道和私信')}</option>
            </select>
          </label>
          {options.searchAccess && options.searchAccess !== 'none' && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={!!options.searchFiles}
                  onChange={(e) => setOptions({ ...options, searchFiles: e.target.checked })}
                />
                {L('Include file search', '允许搜索文件')}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!options.searchPeople}
                  onChange={(e) => setOptions({ ...options, searchPeople: e.target.checked })}
                />
                {L('Include people search', '允许搜索成员')}
              </label>
              <small>
                {L(
                  'Use an internal or Marketplace-listed Slack app. Private searches also require consent in Slack.',
                  '需要企业内部应用或已上架的 Slack 应用，搜索私有内容还需在 Slack 内同意。',
                )}
              </small>
            </>
          )}
        </>
      )}
    </>
  )
}
