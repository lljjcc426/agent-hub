import {fileDigest} from '#roppo-harness'

/** Data for an authorized agent, never a shell fragment or an environment to inject. */
export interface ExecutionProfile {
  version:string
  source:'requested'|'observed'
  executable:string
  dependencies?:Record<string,string>
  options?:Record<string,string>
}
const dependencies:Record<string,string>={python:'PYTHONPATH',node:'NODE_PATH',ruby:'RUBYLIB',java:'CLASSPATH'}
const path=/^\/(?!.*(?:^|\/)\.\.(?:\/|$))[\p{L}\d_./+-]{1,512}$/u
const unquote=(s:string)=>s.replace(/^(['"])(.*)\1$/,'$2')

export function executionProfile(text:string,source:ExecutionProfile['source']):ExecutionProfile|undefined {
  // Only consider literal executable and path values. A supplied recipe is not evidence
  // of a successful run, and neither receipt can authorize access to a location.
  for(const line of text.split(source==='requested'?/[\r\n]/:/[;\n]|&&/).reverse()){
    const tokens=line.trim().split(/\s+/)
    const start=source==='requested'?tokens.findIndex(t=>/^(?:PYTHONPATH|NODE_PATH|RUBYLIB|CLASSPATH)=/.test(t)):0
    if(start<0)continue
    const env=new Map<string,string>()
    for(const token of tokens.slice(start,start+20)){
      const assign=/^([A-Z_]\w*)=(.*)$/.exec(token)
      if(assign){env.set(assign[1]!,unquote(assign[2]!));continue}
      const executable=unquote(token)
      const kind=executable.match(/\/(python|node|ruby|java)(?:\d+(?:\.\d+)*)?$/)?.[1]
      if(!kind || !path.test(executable))break
      const key=dependencies[kind]!
      const dep=env.get(key)
      if(source==='requested' && (!dep || !path.test(dep)))break
      const options:Record<string,string>={}
      for(const key of ['OPENBLAS_NUM_THREADS','OMP_NUM_THREADS','MKL_NUM_THREADS']){
        const value=env.get(key)
        if(value && /^[1-9]\d{0,2}$/.test(value))options[key]=value
      }
      if(env.get('MPLBACKEND')==='Agg')options.MPLBACKEND='Agg'
      // Cache directories are relative to the child's workspace.
      if(env.get('MPLCONFIGDIR')==='$PWD/.mpl')options.MPLCONFIGDIR='./.mpl'
      const data={executable,...(dep && path.test(dep) && {dependencies:{[key]:dep}}),
        ...(Object.keys(options).length && {options})}
      return {...data,source,version:fileDigest(JSON.stringify(data)).slice(0,16)}
    }
  }
}
