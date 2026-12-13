// cURL is parsed as text. It is never handed to a shell.
export function importHttpCurl(source:string){
  const words=source.trim().replace(/\\\r?\n/g,' ').match(/(?:[^\s'"\\]|\\.|'[^']*'|"(?:[^"\\]|\\.)*")+/g)??[]
  const tokens=words.map(word=>word.replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/g,(_,single,double,escaped)=>single??double?.replace(/\\(["\\])/g,'$1')??escaped))
  if(tokens.shift()!=='curl')throw Error('请输入以 curl 开头的命令')
  const headers:Record<string,string>={}
  let url='',method='',body=''
  for(let i=0;i<tokens.length;i++){
    const flag=tokens[i]!
    const next=()=>{const value=tokens[++i];if(value===undefined)throw Error('缺少参数 '+flag);return value}
    if(flag==='-X'||flag==='--request')method=next().toUpperCase()
    else if(flag==='-H'||flag==='--header'){const header=next(),colon=header.indexOf(':')
      if(colon<=0)throw Error('请求头缺少键或冒号')
      headers[header.slice(0,colon).trim()]=header.slice(colon+1).trim()
    }else if(['-d','--data','--data-raw','--data-binary','--data-ascii','--json'].includes(flag)){
      const data=next()
      if(flag!=='--data-raw'&&data.startsWith('@'))throw Error('请在节点中选择文件')
      body=body?body+'&'+data:data
      if(flag==='--json'){headers['Content-Type']='application/json';headers.Accept='application/json'}
    }else if(flag==='--url')url=next()
    else if(flag==='-I'||flag==='--head')method='HEAD'
    else if(['-s','--silent','-S','--show-error','--compressed'].includes(flag))continue
    else if(!flag.startsWith('-')&&!url)url=flag
    else throw Error('此 cURL 参数暂不支持：'+flag)
  }
  if(!url)throw Error('请填写 URL')
  const parsed=new URL(url)
  if(!['http:','https:'].includes(parsed.protocol))throw Error('URL 需要使用 HTTP 或 HTTPS')
  const params=Array.from(parsed.searchParams,([key,value])=>({key,value}))
  parsed.search=''
  const type=Object.entries(headers).find(([key])=>key.toLowerCase()==='content-type')?.[1]??''
  const bodyType=body ? type.includes('json')?'JSON':type.includes('x-www-form-urlencoded')?'x-www-form-urlencoded':'raw':'none'
  return {method:method||(body?'POST':'GET'),url:parsed.href,headers,params,bodyType,body}
}

// Convert editor fields to the method, URL, headers and body expected by the connected HTTP tool.
export function prepareHttpArguments(values:Record<string,unknown>){
  const {params,bodyType,body,auth,...args}=values
  const headers={...args.headers as Record<string,string>}
  const url=new URL(String(args.url))
  if(!['http:','https:'].includes(url.protocol))throw Error('URL 需要使用 HTTP 或 HTTPS')
  for(const row of (params??[]) as {key:string;value:unknown}[])if(row.key)url.searchParams.append(row.key,String(row.value??''))
  const authorization=auth as {kind:string;key?:string;value?:string}|undefined
  if(authorization?.kind==='bearer')headers.Authorization='Bearer '+authorization.value
  if(authorization?.kind==='basic')headers.Authorization='Basic '+Buffer.from(authorization.value??'').toString('base64')
  if(authorization?.kind==='custom'&&authorization.key)headers[authorization.key]=authorization.value??''
  const req:Record<string,unknown>={...args,url:url.href,headers}
  if(bodyType==='none'||body===undefined)return req
  const contentType=(value:string)=>{if(!Object.keys(headers).some(k=>k.toLowerCase()==='content-type'))headers['Content-Type']=value}
  if(bodyType==='JSON'){
    req.body=typeof body==='string'?JSON.parse(body):body
    contentType('application/json')
  }else{
    req.body=body
    if(bodyType==='x-www-form-urlencoded')contentType('application/x-www-form-urlencoded')
  }
  return req
}
