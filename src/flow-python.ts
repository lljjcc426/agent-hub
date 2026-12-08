import {fork} from 'node:child_process'

// The WASI runtime starts its own Worker. Isolate it from server loader flags and worker crashes.
export function runFlowPython(source:string,inputs:Record<string,unknown>,timeoutMs:number):Promise<unknown> {
  return new Promise((resolve,reject)=>{
    const child=fork(new URL('./flow-python-worker.mjs',import.meta.url),[],{
      execArgv:['--max-old-space-size=256'],env:{},stdio:['ignore','ignore','ignore','ipc'],
    })
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Python execution timed out'))},timeoutMs)
    child.once('error',error=>{clearTimeout(timer);reject(error)})
    child.once('exit',()=>{clearTimeout(timer);reject(Error('Python interpreter exited before returning a result'))})
    child.once('message',(message:{value?:unknown;error?:string})=>{
      clearTimeout(timer)
      child.kill()
      if(message.error)reject(Error(message.error))
      else resolve(message.value)
    })
    child.send({source,inputs,timeoutMs})
  })
}
