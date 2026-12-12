import { z } from 'zod'
import { validRetainedPath } from '#roppo-harness'

export const commandLogPath = z.string().refine(path => validRetainedPath(path) &&
  path === path.trim() && /\.log$/i.test(path), 'Choose a workspace-relative .log path')

const text = z.string().trim().min(1).max(1200)
const key = z.string().regex(/^[\p{L}\p{N}_.-]{1,80}$/u)
const ids = z.array(key).max(128)
const amount = z.number().nonnegative().max(1e9)
function table(rows: (string | number)[][]) {
  return rows.flatMap((row,i) => {
    const line = '| ' + row.map(value => String(value).replace(/\|/g,'\\|').replace(/[\r\n]+/g,' ')).join(' | ') + ' |'
    return i ? [line] : [line,'|' + '---|'.repeat(row.length)]
  }).join('\n')
}

const planHeader = z.strictObject({
  plan_id:key, version:key, claims:ids.min(1), unit:text, budget:amount,
})
const capacity = z.strictObject({task:key, amount, perItem:amount.positive().optional()})
const summaryHeader = planHeader.extend({
  total:amount,
  capacity:z.union([z.array(capacity).max(128),z.strictObject({notApplicable:text})]).optional(),
})
const task = z.strictObject({
  id:key, name:text, claims:ids.min(1), after:ids, inputs:ids,
  output:text, accept:text, cost:amount, isReserve:z.boolean().optional(),
  logPath:commandLogPath.optional(),
  phase:z.enum(['prepare','smoke','run','verify','package']).optional(),
})
const taskPlan = planHeader.extend({reserve:amount, tasks:z.array(task).min(1).max(128)})
type TaskPlan = z.infer<typeof taskPlan>
export type ReportBinding = z.infer<typeof planHeader> & {total:number; plan:TaskPlan}
export type PlanBase = {id:string; binding:ReportBinding}

const patch = z.strictObject({
  base:z.string().uuid(), version:key, reserve:amount.optional(),
  updates:z.array(task.partial().required({id:true})).max(128),
})

// Patches can modify existing rows only. Always check the entire reconstructed plan.
export function resolveTaskPlan(data: unknown, base?: PlanBase): TaskPlan {
  if (!data || typeof data !== 'object' || !('base' in data)) return taskPlan.parse(data)
  const change = patch.parse(data)
  if (!base || base.id !== change.base) throw Error('Stale or unavailable task plan base. Use the current revisionBase or send a full list.')
  const changes = new Map(change.updates.map(row=>[row.id,row]))
  if (changes.size !== change.updates.length) throw Error('Duplicate task update')
  const before = base.binding.plan
  // Avoid treating a different version (v10) as a literal reference to v1.
  const oldVersion = new RegExp('(?:^|[^\\p{L}\\p{N}])'+before.version.replaceAll('.','\\.')+'(?![\\p{L}\\p{N}])','u')
  const tasks = before.tasks.map(row=>{
    const update = changes.get(row.id)
    const next = {...row,...update}
    if (before.version!==change.version && before.version.length>1) {
      for (const field of ['output','logPath'] as const)
        if (!update?.[field] && oldVersion.test(row[field]?.replaceAll('{version}','') ?? ''))
          throw Error('Check '+field+' for '+row.id+' and supply the versioned path or use {version}.')
    }
    changes.delete(row.id)
    return next
  })
  if (changes.size) throw Error('Unknown task update. Send a complete list to add or remove tasks.')
  return taskPlan.parse({...before,version:change.version,reserve:change.reserve ?? before.reserve,tasks})
}

// Reachability through a third task is insufficient for a declared direct input.
export function planRemovals(before:ReportBinding, after:ReportBinding) {
  const next = new Map(after.plan.tasks.map(row=>[row.id,row]))
  const lost:string[] = []
  if (before.plan_id !== after.plan_id) lost.push('plan_id')
  if (before.unit !== after.unit) lost.push('unit')
  if (before.budget < after.budget) lost.push('budget increase')
  for (const row of before.plan.tasks) {
    const current = next.get(row.id)
    if (!current) { lost.push('task '+row.id); continue }
    if (row.logPath && row.logPath !== current.logPath) lost.push(row.id+' logPath')
    if (row.phase && row.phase !== current.phase) lost.push(row.id+' phase')
    if (row.isReserve && !current.isReserve) lost.push(row.id+' reserve designation')
    for (const field of ['inputs','after','claims'] as const) {
      const removed = row[field].filter(id=>!current[field].includes(id))
      if (removed.length) lost.push(row.id+' '+field+' '+removed.join(','))
    }
  }
  return lost
}

// Use decimal scaling to avoid flooring 0.3 / 0.1 to two units.
function itemLimit(available:number, perItem:number) {
  const decimal = (value:number) => {
    const [coefficient,exp] = value.toString().split('e')
    const [whole,fraction=''] = coefficient!.split('.')
    return {digits:BigInt(whole!+fraction), power:Number(exp ?? 0)-fraction.length}
  }
  const a=decimal(available), b=decimal(perItem)
  const shift=a.power-b.power
  const result=a.digits*10n**BigInt(Math.max(0,shift))/(b.digits*10n**BigInt(Math.max(0,-shift)))
  if (result>BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Capacity out of range')
  return Number(result)
}

// Extract only validated fields. The parent never controls which attachment is checked.
export function taskBinding(data: unknown) {
  const plan = taskPlan.parse(data)
  const total = plan.tasks.reduce((sum,t)=>sum+t.cost,0) + plan.reserve
  return {...planHeader.strip().parse(data),total:Number(total.toPrecision(12)),plan}
}

export function checkPlanHeader(data: unknown, attached: ReportBinding[], requireCapacity=false) {
  const header = summaryHeader.parse(data)
  if (attached.length !== 1) throw Error('Attach exactly one accepted task-plan report.')
  const list = attached[0]!
  const differences = (['plan_id','version','unit','budget','total'] as const).filter(k => list[k] !== header[k])
  const claims = (p: Pick<ReportBinding,'claims'>) => [...p.claims].sort().join(',')
  const mismatch: string[] = [...differences]
  if (claims(header) !== claims(list)) mismatch.push('claims')
  if (mismatch.length) throw Error('Conflict with approved task-plan: ' + mismatch.join(', ') +
    '. Check the assigned constraints and task costs. Count each reserve only once. Request a complete revised list if needed.')
  const summary = table([['方案','版本','主张','含预留合计','预算上限'],[header.plan_id,header.version,header.claims.join(', '),header.total+' '+header.unit,header.budget+' '+header.unit]])
  if (header.capacity && !Array.isArray(header.capacity))
    return summary+'\n\n'+table([['无需折算数量的原因'],[header.capacity.notApplicable]])
  if (!header.capacity?.length) {
    if (requireCapacity) throw Error('Declare capacity as [{task,amount,perItem?}] using the execution row budget. If unmeasured, omit perItem only. For work without any quantity estimate give capacity: {notApplicable:"reason"}.')
    return summary
  }
  const seen = new Set<string>()
  const rows = header.capacity.map(({task,amount,perItem})=>{
    const row = list.plan.tasks.find(r=>r.id===task)
    if (!row || row.isReserve || seen.has(task) || amount<=0 || amount>row.cost)
      throw Error('Invalid capacity for '+task+'. Use a distinct execution task, excluding reserves. Available: '+(row && !row.isReserve ? row.cost : 0)+' '+list.unit)
    seen.add(task)
    return [task,amount,perItem ?? '待测',perItem === undefined ? '待测' : itemLimit(amount,perItem)]
  })
  return summary+'\n\n'+table([['执行任务','可用额度（'+list.unit+'）','每项用量（同单位）','数量上限'],...rows])
}

export function resolvedLogPath(path:string,version:string) {
  return commandLogPath.parse(path.replaceAll('{version}',version))
}

// Inputs reference producer IDs. Requiring topological order also rejects cycles and dangling IDs.
export function checkTaskPlan(data: unknown) {
  const plan = taskPlan.parse(data)
  const claims = new Set(plan.claims), covered = new Set<string>(), done = new Set<string>()
  if (claims.size !== plan.claims.length) throw Error('Duplicate claim ID')
  const logs = new Set<string>()
  let total = 0
  for (const t of plan.tasks) {
    if (t.logPath) {
      if (/\.log\b/i.test(t.output)) throw Error(t.id+' must list its log only in logPath, not in output')
      const path=resolvedLogPath(t.logPath,plan.version)
      const normalized=path.normalize('NFC').toLowerCase()
      if (logs.has(normalized)) throw Error('Duplicate logPath '+path)
      logs.add(normalized)
    }
    if (done.has(t.id)) throw Error('Duplicate task ' + t.id)
    for (const ref of t.after) if (!done.has(ref)) throw Error(t.id + ' requires an earlier task ' + ref)
    for (const ref of t.inputs) if (!t.after.includes(ref)) throw Error(t.id + ' missing dependency ' + ref)
    for (const ref of t.claims) {
      if (!claims.has(ref)) throw Error(t.id + ' unknown claim ' + ref)
      covered.add(ref)
    }
    total += t.cost
    done.add(t.id)
  }
  for (const ref of claims) if (!covered.has(ref)) throw Error('Missing evidence task for ' + ref)
  const used = total + plan.reserve
  if (used - plan.budget > Number.EPSILON * Math.max(1,used) * (plan.tasks.length+1))
    throw Error('Budget exceeded. Tasks + reserve = ' + used + ' > ' + plan.budget)
  const version = plan.plan_id + ' / ' + plan.version
  return table([
    ['任务','方案 / 版本','主张','工作','输入任务','依赖','产物',...(logs.size?['日志']:[]),'验收',plan.unit],
    ...plan.tasks.map(t => [t.id,version,t.claims.join(', '),t.isReserve ? '〔预留〕'+t.name : t.name,t.inputs.join(', ')||'—',
      t.after.join(', ')||'—',t.output.replaceAll('{version}',plan.version),
      ...(logs.size?[t.logPath?resolvedLogPath(t.logPath,plan.version):'—']:[]),t.accept,t.cost]),
  ]) + '\n\n任务合计 ' + Number(total.toPrecision(12)) + '，另计预留 ' + plan.reserve + '，含预留合计 ' + Number(used.toPrecision(12)) + '，上限 ' + plan.budget + ' ' + plan.unit + '。'
}

// A row is a mask over independent yes/no predicates. Enumerate at most 256 combinations.
export function checkDecisionTable(data: unknown) {
  const {predicates, rules} = z.strictObject({
    predicates:z.array(text).min(1).max(8),
    rules:z.array(z.strictObject({when:z.string().regex(/^[01*]{1,8}$/),result:text})).min(1).max(256),
  }).parse(data)
  if (new Set(predicates).size !== predicates.length || rules.some(rule=>rule.when.length!==predicates.length))
    throw Error('Use one bit per distinct predicate.')
  for (let i=0;i<2**predicates.length;i++) {
    const bits = i.toString(2).padStart(predicates.length,'0')
    const matching = rules.filter(rule => [...rule.when].every((ch,j)=>ch==='*' || ch===bits[j]))
    if (matching.length !== 1) throw Error((matching.length ? 'Overlapping' : 'Uncovered') + ' conditions at ' + bits)
  }
  return table([[...predicates,'判定'], ...rules.map(rule=>[
    ...[...rule.when].map(ch=>ch==='*' ? '任意' : ch==='1' ? '是' : '否'),rule.result,
  ])])
}

// Compare a documented gather/scatter implementation against an independently specified example.
export function checkExamples(data: unknown) {
  const index = z.array(z.number().int().min(1).max(64)).min(2).max(64)
  const examples=z.array(z.strictObject({
    name:text, direction:z.enum(['read','write']), index, expected:index,
    input:z.array(key).min(2).max(64).optional(),
  })).max(20).parse(data)
  if (!examples.length) return ''
  return table([['规则','输入对象','索引语义','索引（从 1 开始）','按输入位置取序','输出对象'],...examples.map(row=>{
    const items = row.input ?? row.index.map((_,i)=>String(i+1))
    if (items.length !== row.index.length || new Set(items).size !== items.length)
      throw Error('Expected one distinct input ID per position for ' + row.name)
    if (new Set(row.index).size !== row.index.length || row.index.some(n=>n>row.index.length))
      throw Error('Invalid permutation ' + row.name)
    const output = [...row.index]
    if (row.direction==='write') row.index.forEach((position,i)=>{ output[position-1]=i+1 })
    if (output.join() !== row.expected.join())
      throw Error(row.name + ' produces ' + output.join() + '. Recheck direction against the source before correcting.')
    return [row.name,items.join(', '),row.direction==='write' ? '写入目标位置' : '从输入取值',
      row.index.join(', '),output.join(', '),output.map(i=>items[i-1]).join(', ')]
  })])
}

const norm = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'')
const http = z.url({protocol:/^https?$/}).max(2048)
const page = z.object({
  url:http, title:z.string().optional(), paragraphs:z.array(z.object({p:z.number(),text:z.string()})),
})

// Handle a leading BibTeX record only when its own title agrees exactly.
// Ignore multiple records, organizations, TeX commands and ambiguous suffixes.
function bibFirstAuthor(lines: string, title: string) {
  const match = /^@\w+\s*\{[^,]+,\s*title\s*=\s*"([^"]+)"\s*,\s*author\s*=\s*"([^"]{1,160}?)(?:\s+and\s+|")/iu.exec(lines.trim())
  if (!match || norm(match[1]!) !== title) return
  const names = match[2]!.trim().split(/\s*,\s*/)
  if (names.length !== 2 || names.some(n=>!/^[\p{L}][\p{L}\p{M}\-.'’\s]*$/u.test(n))) return
  return names[1] + ' ' + names[0]
}

// Only retain short headers of successful reads by this assistant with matching grants.
// A title match cannot establish authorship or prove a scientific claim.
export class SourcePages {
  private headers = new Map<string,{title:string; lines:Map<number,string>}>()
  observe(raw?: string) {
    if (!raw || raw.length > 2_000_000) return
    let result
    try { result = JSON.parse(raw) } catch { return }
    if (!Array.isArray(result?.pages)) return
    for (const item of result.pages) {
      const parsed = page.safeParse(item)
      if (!parsed.success) continue
      const {url,title,paragraphs}=parsed.data
      if (!this.headers.has(url) && this.headers.size>=128) continue
      const saved = this.headers.get(url) ?? {title:'',lines:new Map<number,string>()}
      if (title) saved.title = norm(title.slice(0,1200))
      for (const {p,text} of paragraphs) {
        if (Number.isInteger(p) && p>=0 && p<=6) saved.lines.set(p,text.slice(0,600))
      }
      this.headers.set(url,saved)
    }
  }
  check(data: unknown) {
    const refs = z.array(z.strictObject({
      url:http, title:text, author:text.nullable(), locator:text, finding:text,
    })).min(1).max(32).parse(data)
    const errors:string[] = []
    const rows = refs.map(ref=>{
      const header = this.headers.get(ref.url)
      const lines = header ? [...header.lines].sort(([a],[b])=>a-b).map(([,txt])=>txt).join(' ') : ''
      const title = norm(ref.title)
      const bib = bibFirstAuthor(lines,title)
      if (!header || !title || !(header.title.includes(title) || norm(lines).includes(title))) {
        errors.push('Verify title against web_read and use its exact page.url for ' + ref.url)
      } else if (bib) {
        if (ref.author && norm(ref.author)!==norm(bib))
          errors.push('Check the first author of the matching BibTeX record for '+ref.url)
      } else if (ref.author) {
        // PDF affiliation marks interrupt a string of consecutive names. Compare full
        // names in order, not a surname substring in a title or an abstract.
        const byline = lines.normalize('NFKC').split(/\babstract\b/iu)[0]!.replace(/[\p{P}\p{S}\d]+/gu,' ')
        const words = (s:string) => ' '+s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu,' ').trim()+' '
        const authors = words(byline).replace(words(ref.title),' ')
        let offset=0
        for (const name of ref.author.split(/[,，、;；]/)) {
          const part=words(name), pos=authors.indexOf(part,offset)
          if (part.trim().length < 2 || pos < 0) {
            errors.push('Byline not found for '+ref.url+'. Use only a verified first author or author=null.')
            break
          }
          offset=pos+part.length-1
        }
      }
      const link = new URL(ref.url).href.replace(/\(/g,'%28').replace(/\)/g,'%29')
      return ['[' + ref.title.replace(/[[\]]/g,'') + '](' + link + ')',bib ? bib + '（BibTeX）' : ref.author ?? '未核实',ref.locator,ref.finding]
    })
    if (errors.length) throw Error(errors.join('\n'))
    return table([['题名','署名','定位与阅读范围','依据与边界'],...rows])
  }
}
