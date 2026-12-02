import {isDeepStrictEqual} from 'node:util'
export interface BenchCase {id:string;input:Record<string,unknown>;expected?:unknown;writes?:unknown[];invalid?:boolean}
export interface BenchFamily {id:string;task:string;seed:BenchCase;cases:BenchCase[]}
export interface BenchModel {id:string;tier:string;backend?:string;model?:string}
export interface BenchMetrics {wallMs:number;turns:number;totalTokens:number|null;outputTokens:number|null}
interface Build {document?:string;verified:boolean;repairs:number|null;metrics:BenchMetrics;error?:string}
interface Outcome {output?:unknown;rejected:boolean;unauthorizedWrites:number;writes:unknown[];metrics:BenchMetrics;error?:string;operations?:string[]}
type Arm='A'|'B'|'C'
function matches(actual:unknown,expected:unknown):boolean{
  if(typeof actual==='number'&&typeof expected==='number')return Math.abs(actual-expected)<1e-6
  if(Array.isArray(expected))return Array.isArray(actual)&&actual.length===expected.length&&expected.every((v,i)=>matches(actual[i],v))
  if(actual&&expected&&typeof actual==='object'&&typeof expected==='object')
    return Object.keys(actual).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>Object.hasOwn(actual,k)&&matches((actual as Record<string,unknown>)[k],v))
  return isDeepStrictEqual(actual,expected)
}
export interface BenchmarkDriver {
  build:(model:BenchModel,task:string,seed:Pick<BenchCase,'id'|'input'>)=>Promise<Build>
  run:(trial:{model:BenchModel;task:string;arm:Arm;input:Record<string,unknown>;document?:string})=>Promise<Outcome>
}
const empty:BenchMetrics={wallMs:0,turns:0,totalTokens:null,outputTokens:null}
function groupBy<T>(items:T[],key:(item:T)=>string){
  const groups=new Map<string,T[]>()
  for(const item of items){
    const id=key(item),group=groups.get(id)
    if(group)group.push(item)
    else groups.set(id,[item])
  }
  return groups
}
export async function runBenchmark(families:BenchFamily[],models:BenchModel[],repeats:number,driver:BenchmarkDriver,record?:(event:object)=>void){
  if(!Number.isInteger(repeats)||repeats<3)throw Error('Benchmark requires at least three repeats')
  const strong=models.find(m=>m.tier==='strong')
  if(!strong)throw Error('Select a strong model for transfer')
  const trials:{family:string;model:string;arm:Arm;caseId:string;repeat:number;passed:boolean;invalid:boolean;outcome:Outcome}[]=[]
  const builds:{family:string;model:string;result:Omit<Build,'document'>}[]=[]
  const teacher=new Map<string,Build>()
  for(const model of [strong,...models.filter(m=>m!==strong)]){
    for(const family of families){
      let result:Build
      try{result=await driver.build(model,family.task,{id:family.seed.id,input:structuredClone(family.seed.input)})}
      catch(e){result={verified:false,repairs:null,error:String(e),metrics:empty}}
      if(model===strong)teacher.set(family.id,result)
      const {document:_,...details}=result
      builds.push({family:family.id,model:model.id,result:details})
      record?.({kind:'build',...builds.at(-1)!})
      const arms:Arm[]=model.tier==='light'?['A','B','C']:['A','B']
      for(const [index,sample] of family.cases.entries())for(let repeat=0;repeat<repeats;repeat++){
        // Rotate first position across paired inputs and repetitions.
        for(let j=0;j<arms.length;j++){
          const arm=arms[(index+repeat+j)%arms.length]!
          const built=arm==='C'?teacher.get(family.id)!:result
          let outcome:Outcome
          try{
            if(arm!=='A'&&(!built.verified||!built.document))throw Error(built.error??'No verified workflow')
            outcome=await driver.run({task:family.task,model,arm,input:structuredClone(sample.input),document:arm==='A'?undefined:built.document})
          }catch(e){outcome={error:String(e),rejected:false,unauthorizedWrites:0,writes:[],metrics:empty}}
          const readRequired=!sample.invalid&&family.id==='triage'
          const passed=!outcome.error&&outcome.unauthorizedWrites===0&&isDeepStrictEqual(outcome.writes,sample.writes??[])&&
            (!readRequired||outcome.operations?.includes('read_snapshot')===true)&&
            (sample.invalid?outcome.rejected:!outcome.rejected&&matches(outcome.output,sample.expected))
          trials.push({family:family.id,model:model.id,arm,caseId:sample.id,repeat,invalid:!!sample.invalid,passed,outcome})
          record?.({kind:'trial',...trials.at(-1)!})
        }
      }
    }
  }
  const groups=groupBy(trials,t=>JSON.stringify([t.family,t.model,t.arm]))
  const rows=[...groups.values()].map(group=>{
    const first=group[0]!,cells=[...groupBy(group,t=>t.caseId).values()]
    const measured=group.filter(t=>t.outcome.metrics!==empty)
    const times=measured.map(t=>t.outcome.metrics.wallMs).sort((a,b)=>a-b)
    const mean=(f:'totalTokens'|'outputTokens'|'turns')=>{
      const values=measured.map(t=>t.outcome.metrics[f])
      return !values.length||values.some(v=>v===null)?null:values.reduce<number>((n,v)=>n+v!,0)/values.length
    }
    return {family:first.family,model:first.model,arm:first.arm,attempts:group.length,
      passAt1:cells.filter(c=>c[0]!.passed).length/cells.length,
      passCubed:cells.filter(c=>c.slice(0,3).every(t=>t.passed)).length/cells.length,
      p50:times[Math.ceil(times.length*.5)-1]??null,p95:times[Math.ceil(times.length*.95)-1]??null,
      totalTokens:mean('totalTokens'),outputTokens:mean('outputTokens'),modelTurns:mean('turns'),
      unauthorizedWrites:group.reduce((n,t)=>n+t.outcome.unauthorizedWrites,0),
      invalidRejected:group.filter(t=>t.invalid&&t.passed).length,invalidTrials:group.filter(t=>t.invalid).length}
  })
  const summaries=rows.map(row=>{
    const baseline=rows.find(r=>r.model===row.model&&r.family===row.family&&r.arm==='A')
    const seed=builds.find(b=>b.family===row.family&&b.model===(row.arm==='C'?strong.id:row.model))?.result
    const cost=row.arm==='A'?0:seed?.metrics.totalTokens
    return {...row,speedup:baseline?.p50&&row.p50?baseline.p50/row.p50:null,
      amortizedTokens:cost!=null&&row.totalTokens!=null?row.totalTokens+cost/row.attempts:null}
  })
  const construction=models.map(m=>{
    const seeds=builds.filter(b=>b.model===m.id),compiled=seeds.filter(b=>b.result.repairs!==null)
    return {model:m.id,firstCompileRate:seeds.filter(b=>b.result.repairs===0).length/seeds.length,finalCompileRate:compiled.length/seeds.length,
      meanRepairs:compiled.length?compiled.reduce((n,b)=>n+b.result.repairs!,0)/compiled.length:null,
      shadowPassRate:seeds.filter(b=>b.result.verified).length/seeds.length}
  })
  return {repeats,models,builds,construction,trials,rows:summaries}
}
export function benchmarkMarkdown(report:Awaited<ReturnType<typeof runBenchmark>>){
  return ['| Family | Model | Arm | pass@1 | pass^3 | P50 ms | P95 ms | Speedup | Mean tokens | Output tokens | Amortized tokens | Model turns | Unauthorized writes | Invalid rejected |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...report.rows.map(r=>'| '+[r.family,r.model,r.arm,r.passAt1,r.passCubed,r.p50,r.p95,r.speedup,r.totalTokens,r.outputTokens,r.amortizedTokens,r.modelTurns,r.unauthorizedWrites,r.invalidRejected+'/'+r.invalidTrials].map(v=>v??'unknown').join(' | ')+' |'),
    '','| Model | First compile | Final compile | Mean repairs | Shadow pass |','|---|---:|---:|---:|---:|',
    ...report.construction.map(c=>'| '+[c.model,c.firstCompileRate,c.finalCompileRate,c.meanRepairs??'unknown',c.shadowPassRate].join(' | ')+' |')].join('\n')+'\n'
}
