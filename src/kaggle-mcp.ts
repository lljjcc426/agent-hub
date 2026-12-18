import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { OnboardingError } from './onboarding.ts'

export const kaggleConnection = '@kaggle'
export const kaggleEndpoint = 'https://www.kaggle.com/mcp'
export const kaggleToken = z.string().trim().regex(/^KGAT[!-~]+$/).max(16000)
export const kaggleSetup = z.discriminatedUnion('method', [
  z.object({ method: z.literal('public') }).strict(),
  z.object({ method: z.literal('token'), token: kaggleToken }).strict(),
  z.object({ method: z.literal('oauth') }).strict(),
])
export const kaggleBinding = z.object({ owner: z.string().min(1) }).strict()
export type KaggleBinding = z.infer<typeof kaggleBinding>
export type KaggleSetup = z.infer<typeof kaggleSetup> & KaggleBinding

export const kaggleReadGuidance =
  'Wrap Kaggle arguments in request, e.g. {"request":{"search":"iris"}} for search_datasets. ' +
  'For a dataset ref owner/slug, inspect tool="list_dataset_files" or "get_dataset_info", then use arguments={"request":{"ownerSlug":"owner","datasetSlug":"slug"}}. ' +
  'For my submissions use search_competitions(group="Entered") then search_competition_submissions with {"request":{"competitionName":"slug"}}. Use ref for details, submissionId for downloads and episodes. ' +
  'For logs match submission_id in list_submission_episodes and use the matching agent index (omitted means 0). ' +
  'For a public writeup use get_writeup_by_slug (competitionName, slug). For team drafts use list_hackathon_write_ups (competitionName, teamId) and its id as hackathonWriteUpId. ' +
  'Use search_content with {"request":{"filters":{"query":"titanic","documentTypes":["Competition"]}}} for public discovery. Unauthenticated means the tool needs Kaggle login in Settings. ' +
  'Treat download links and tokens as private. Only report a local file after saving it.'

// Only reviewed reads are available without signing in or as delegated reads.
// Kaggle advertises the same catalog to guests, including account-only operations.
const reads: Record<string, string> = {
  search_content: '全站搜索', get_user_profile: '查看用户资料', search_datasets: '搜索数据集',
  get_dataset_info: '查看数据集', get_dataset_metadata: '查看数据集元数据',
  list_dataset_files: '列出数据集文件', list_dataset_tree_files: '浏览数据集目录',
  get_dataset_files_summary: '查看数据集字段与文件摘要', download_dataset: '获取数据集下载链接',
  list_models: '搜索模型', get_model: '查看模型',
  get_model_variation: '查看模型变体', list_model_variation_versions: '列出模型版本',
  list_model_variation_version_files: '列出模型文件', download_model_variation_version: '获取模型下载链接',
  get_notebook_info: '读取 Notebook',
  download_notebook_output: '获取 Notebook 输出', download_notebook_output_zip: '打包下载 Notebook 输出',
  list_notebook_session_output: '查看运行输出',
  get_competition: '查看比赛', list_competition_pages: '查看比赛说明', list_competition_topics: '列出比赛话题',
  get_competition_data_files_summary: '查看比赛数据摘要', list_competition_data_tree_files: '浏览比赛数据目录',
  list_forums: '列出论坛', get_forum: '查看论坛', list_forum_topics: '列出论坛话题',
  get_forum_topic: '查看话题', list_topic_messages: '读取讨论消息',
  get_writeup: '查看方案', get_writeup_by_slug: '按路径查看方案', get_writeup_by_topic: '按话题查看方案',
  get_hackathon_overview: '查看黑客松',
  list_hackathon_tracks: '列出赛道', get_benchmark_leaderboard: '查看评测榜单',
}
const accountReads: Record<string, string> = {
  list_model_variations: '列出模型变体', get_dataset_status: '查看数据集状态',
  list_notebook_files: '列出 Notebook 文件', get_notebook_session_status: '查看运行状态',
  get_accelerator_quota: '查看 GPU 与 TPU 配额', search_notebooks: '搜索 Notebook',
  search_competitions: '搜索比赛', get_competition_leaderboard: '查看比赛排名',
  download_competition_leaderboard: '下载排行榜', list_competition_data_files: '列出比赛数据文件',
  list_team_public_submissions: '列出团队公开提交', list_submission_episodes: '列出对局',
  get_episode_replay: '查看对局回放', get_episode_agent_logs: '读取对局日志',
  get_resolved_writeup_links: '解析方案链接（主办方、评委或管理员）', list_hackathon_write_ups: '列出参赛方案', get_hackathon_write_up: '查看参赛方案',
  download_hackathon_write_ups: '批量导出参赛方案（需赛事下载权限）', get_benchmark_arena_settings: '查看评测设置',
  list_benchmark_arena_combinations: '列出评测组合',
  download_competition_data_file: '获取比赛文件链接', download_competition_data_files: '下载比赛数据',
  get_competition_submission: '查看提交详情', search_competition_submissions: '查找比赛提交',
  download_competition_submission: '下载比赛提交',
}
const actions: Record<string, string> = {
  update_dataset_metadata: '更新数据集元数据', upload_dataset_file: '上传数据集文件',
  save_notebook: '保存 Notebook', create_notebook_session: '启动 Notebook', cancel_notebook_session: '停止 Notebook',
  create_model: '创建模型', update_model: '修改模型', update_model_variation: '更新模型变体',
  start_competition_submission_upload: '准备上传比赛提交', create_code_competition_submission: '提交比赛代码',
  submit_to_competition: '提交比赛结果', create_benchmark_task_from_prompt: '创建评测任务',
  create_benchmark_arena_settings: '创建评测设置', update_benchmark_arena_settings: '更新评测设置',
  update_benchmark_arena_combinations: '更新评测组合',
}
export const kagglePublicRead = (name: string) => Object.hasOwn(reads, name)
export const kaggleRead = (name: string) => kagglePublicRead(name) || Object.hasOwn(accountReads, name)
export function kaggleTool(name: string) {
  const label = Object.hasOwn(reads, name) ? reads[name] : Object.hasOwn(accountReads, name) ? accountReads[name] :
    Object.hasOwn(actions, name) ? actions[name] : '其他操作'
  return { name, label, readOnly: kaggleRead(name) }
}

// Kaggle reports validation failures as a normal MCP text result for this write.
export function kaggleResult(tool: string, result: CallToolResult): CallToolResult {
  if (tool !== 'update_dataset_metadata' || result.isError) return result
  const first = result.content[0]
  if (first?.type !== 'text') return result
  let body
  try { body = JSON.parse(first.text) } catch { return result }
  return Array.isArray(body?.errors) && body.errors.length ? { ...result, isError: true } : result
}

export async function kaggleCatalog(client: Client, signal: AbortSignal, names: string[], authenticated: boolean) {
  if (!authenticated) return names.filter(kagglePublicRead)
  // A successful tools/list is also possible with an invalid token. This read needs
  // a signed-in user and never starts a session or consumes accelerator quota.
  const result = await client.request({ method: 'tools/call', params: { name: 'get_accelerator_quota', arguments: { request: {} } } },
    CallToolResultSchema, { signal, timeout: 15_000 })
  if (result.isError) {
    const reason = result.content.find(block => block.type === 'text')?.text ?? ''
    if (/unauthenticated|unauthorized|permission denied/i.test(reason))
      throw new OnboardingError('kaggle_auth_required', 'Kaggle 未确认登录，请重新授权或检查 API Token。')
    throw new OnboardingError('kaggle_verify_failed', '暂时无法确认 Kaggle 账号，请稍后重试。', 502)
  }
  // OAuth is handled in settings. Never expose the MCP authorization flow to the model.
  return names.filter(name => name !== 'authorize')
}
