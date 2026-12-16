import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { OnboardingError } from './onboarding.ts'

export const hfConnection = '@huggingface'
export const hfReadGuidance =
  'Use canonical hf://models/owner/repo or hf://datasets/owner/repo URIs from Hub results or move notices. Append the file path for file reads. ' +
  'Use collection URIs from search, discussion numbers listed on that Hub repo, and individual user handles for likes. ' +
  'A retained result with resultSuccess=true ran successfully. Use the indicated reader for details.'
export const hfEndpoint = 'https://huggingface.co/mcp'
const profile = z.enum(['ptc', 'personal'])
export const hfToken = z.string().trim().regex(/^hf_[A-Za-z0-9_-]+$/).max(16000)
export const hfSetup = z.discriminatedUnion('method', [
  z.object({ method: z.literal('public') }).strict(),
  z.object({ method: z.literal('token'), profile, token: hfToken }).strict(),
  z.object({ method: z.literal('oauth'), profile, write: z.boolean(), jobs: z.boolean() }).strict(),
])
export type HfSetup = z.infer<typeof hfSetup> & { owner: string }
export const hfBinding = z.object({
  owner: z.string().min(1), profile, write: z.boolean().optional(), jobs: z.boolean().optional(),
}).strict()
export type HfBinding = z.infer<typeof hfBinding>

export function hfUrl(binding: HfBinding, authenticated: boolean) {
  // PTC exposes typed tools. The default endpoint instead honors the account's saved Spaces and tool selection.
  return binding.profile === 'personal' ? hfEndpoint + '?login' :
    hfEndpoint + (authenticated ? '?login&' : '?') + 'bouquet=ptc'
}

// Only reviewed Hub reads can skip approval or be delegated. In particular, a Space invocation
// can execute arbitrary community code, even when the Space appears in a public catalog.
const reads: Record<string, string> = {
  hf_whoami: '查看登录身份和权限', hf_models_search: '搜索模型', hf_datasets_search: '搜索数据集',
  hf_spaces_list: '列出 Spaces', hf_spaces_search: '搜索 Spaces', hf_trending: '查看热门项目',
  hf_repo_fulltext_search: '全文搜索仓库', hf_hub_lookup: '查找 Hub 资源', hf_filter_values: '查看筛选条件',
  hf_hardware_flavors: '查看算力规格', hf_buckets_list: '列出存储桶', hf_repo_info: '查看仓库详情',
  hf_repo_list_files: '列出仓库文件', hf_repo_paths_info: '查看文件信息', hf_repo_read_text: '读取文本文件',
  hf_repo_read_image: '查看仓库图片', hf_repo_history: '查看提交历史', hf_dataset_structure: '查看数据集结构',
  hf_dataset_rows: '读取数据集样本', hf_papers_search: '搜索论文', hf_daily_papers: '浏览每日论文',
  hf_paper_get: '查看论文详情', hf_paper_read: '阅读论文', hf_collections_search: '搜索合集',
  hf_collection_get: '查看合集', hf_docs_search: '搜索文档', hf_docs_read: '阅读文档',
  hf_space_tools: '查看 Space 可用工具', hf_profile_get: '查看个人资料', hf_org_members: '列出组织成员',
  hf_follow_graph: '查看关注关系', hf_user_likes: '查看用户点赞', hf_repo_likers: '查看仓库点赞用户',
  hf_activity: '查看动态', hf_discussions_list: '浏览讨论', hf_discussion_get: '阅读讨论',
  hf_jobs_list: '列出云端任务', hf_job_get: '查看任务详情', hf_job_logs: '读取任务日志',
  hf_sandbox_status: '查看沙箱状态', hf_sandbox_fs_read: '读取沙箱文件',
  hf_fs: '浏览 Hub 资源', hub_repo_details: '查看仓库详情', model_search: '搜索模型',
  dataset_search: '搜索数据集', paper_search: '搜索论文', space_search: '搜索 Spaces',
  hf_doc_search: '搜索文档', hf_doc_fetch: '阅读文档',
}
const actions: Record<string, string> = {
  hf_space_invoke: '调用 Space', hf_repo_create: '创建仓库', hf_repo_write_files: '写入仓库文件',
  hf_job_run: '运行云端任务', hf_job_schedule: '定时运行任务', hf_job_update: '更新任务', hf_job_cancel: '取消任务',
  hf_sandbox_create: '创建沙箱', hf_sandbox_terminate: '关闭沙箱', hf_sandbox_exec: '在沙箱中执行命令',
  hf_sandbox_kill: '停止沙箱进程', hf_sandbox_fs_write: '写入沙箱文件',
  create_repo: '创建仓库', hf_fs_write: '写入或删除仓库文件',
  dynamic_space: '发现和调用 Space', hfnlweb: '搜索网页',
}
export const hfRead = (name: string) => Object.hasOwn(reads, name)
export function hfTool(name: string) {
  const readOnly = hfRead(name)
  const label = readOnly ? reads[name] : Object.hasOwn(actions, name) ? actions[name] :
    /^gr\d+_z_image_turbo_generate$/.test(name) ? '用 Z-Image-Turbo 生成图片' :
    /^gr\d+_/.test(name) ? '调用社区 Space' : '个人工具'
  return { name, readOnly, label }
}

// MCP uses POST for reads and writes alike. Never replay an action or an OAuth exchange.
function hfCanRetry(url: URL, init?: RequestInit) {
  if (url.pathname.startsWith('/.well-known/')) return (init?.method ?? 'GET') === 'GET'
  if (url.pathname !== '/mcp' || init?.method !== 'POST' || typeof init.body !== 'string') return false
  const { method, params } = JSON.parse(init.body)
  if (method !== 'tools/call') return method === 'initialize' || method === 'notifications/initialized' || method === 'tools/list'
  return hfRead(params.name) ||
    params.name === 'dynamic_space' && ['discover', 'view_parameters'].includes(params.arguments?.operation)
}

export async function fetchHf(url: URL, init: RequestInit | undefined, signal: AbortSignal, send: (signal: AbortSignal) => Promise<Response>) {
  if (!hfCanRetry(url, init)) return send(signal)
  for (const wait of [250, 750]) {
    // A stalled socket can use up the entire tool timeout. Limit only the wait for headers.
    const attempt = new AbortController()
    const timer = setTimeout(() => attempt.abort(), 8_000)
    let response: Response | undefined
    try {
      response = await send(AbortSignal.any([signal, attempt.signal]))
    } catch (error) {
      if (signal.aborted || !attempt.signal.aborted && !(error instanceof TypeError)) throw error
    } finally {
      clearTimeout(timer)
    }
    if (response && ![429, 502, 503, 504].includes(response.status)) return response
    const retryAfter = response?.headers.get('retry-after')
    const pause = retryAfter ? Number(retryAfter) * 1000 : response?.status === 429 ? wait * 4 : wait
    // Let the user know about longer limits instead of keeping the connection dialog waiting.
    if (response && (!Number.isFinite(pause) || pause > 3000)) return response
    await response?.body?.cancel()
    await delay(pause, undefined, { signal })
  }
  return send(signal)
}

export async function checkHfAccount(client: Client, signal: AbortSignal) {
  // An invalid token may still receive a public catalog. Verify identity without retaining the account response.
  const result = await client.request({ method: 'tools/call', params: { name: 'hf_whoami', arguments: {} } },
    CallToolResultSchema, { signal, timeout: 15_000 })
  if (result.isError || result.structuredContent?.signedIn !== true)
    throw new OnboardingError('hf_auth_required', 'Hugging Face 未确认登录，请检查令牌或重新授权。', 400)
}
