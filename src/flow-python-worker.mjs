import {runFS} from '@runno/sandbox'

/** The interpreter can only access its WASI filesystem. The OS never executes user source. */
async function runFlowPython(source,inputs,timeoutMs) {
  const runner = [
    'import sys, json, runpy',
    'from contextlib import redirect_stdout',
    'with open("/inputs.json") as f: inputs = json.load(f)',
    'with redirect_stdout(sys.stderr):',
    '    scope = runpy.run_path("/workflow.py")',
    '    value = scope["main"](**inputs)',
    'print(json.dumps(value, allow_nan=False))',
  ].join('\n')
  const now=new Date()
  const timestamps={access:now,modification:now,change:now}
  const files=Object.fromEntries(Object.entries({'/main.py':runner,'/workflow.py':source,'/inputs.json':JSON.stringify(inputs)})
    .map(([path,content])=>[path,{mode:'string',path,content,timestamps}]))
  const result = await runFS('python','/main.py',files,{timeout:timeoutMs/1000})
  if (result.resultType==='crash') throw Error(result.error.message)
  if (result.resultType!=='complete') throw Error('Python '+result.resultType)
  if (result.exitCode!==0) throw Error(result.stderr.trim().slice(-2048)||'Python 执行失败')
  if (Buffer.byteLength(result.stdout)>128*1024) throw Error('Python output exceeds 128 KiB')
  return JSON.parse(result.stdout)
}

process.once('message',async ({source,inputs,timeoutMs})=>{
  try {
    const value=await runFlowPython(source,inputs,timeoutMs)
    process.send({value},()=>process.disconnect())
  } catch (error) {
    process.send({error:error.message},()=>process.disconnect())
  }
})
