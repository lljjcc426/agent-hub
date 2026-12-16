import type {ModelRequest} from './model.ts'
type HostedToolResult=Awaited<ReturnType<NonNullable<ModelRequest['onTool']>>>

// Project only already released output. Never load files, parse the command as
// authority, or expose hidden log data. Keep the durable receipt for exact paging.
export function shellPreview(result:HostedToolResult, maxBytes:number) {
  if(result.contentItems.length!==1 || result.contentItems[0]?.type!=='inputText')return
  let data
  try {data=JSON.parse(result.contentItems[0].text!)} catch {return}
  if(typeof data?.output!=='string' || !data.output.length)return
  const {id,state,exitCode,nextOffset,outputOffset,outputCharacters,output}=data
  const text=Array.from(output as string)
  const diagnostic=(output as string).split('\n').filter(line=>
    /\b(error|failed|exception|traceback|assertionerror|fatal|warning)\b/i.test(line))
    .slice(-4).map(line=>Array.from(line.slice(0,400)).slice(0,180).join(''))
  return {maxBytes,present(resource:string,reader:string){
    for(let cap=Math.min(text.length,6000);cap>=128;cap=Math.floor(cap/2)){
      const head=Math.ceil(cap*0.6)
      const preview=cap===text.length ? {output} : {
        head:text.slice(0,head).join(''),tail:text.slice(head-cap).join(''),
        ...(diagnostic.length && cap>=1024 && {diagnostic}),
      }
      const shown={success:result.success,contentItems:[{type:'inputText' as const,text:JSON.stringify({
        id,state,exitCode,outputOffset,outputCharacters,nextOffset,...preview,
        truncated:cap<text.length || nextOffset!=null,resource,reader,
        notice:'Saved receipt for this page. Read more command output with job_control at nextOffset when present.',
      })}]}
      if(Buffer.byteLength(JSON.stringify(shown))<=maxBytes)return shown
    }
  }}
}
