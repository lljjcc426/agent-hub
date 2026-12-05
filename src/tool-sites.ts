/** Only explicit web targets are transcript metadata. Paths, keywords, credentials and local hosts stay private. */
export function siteHostname(value:unknown) {
  if(typeof value!=='string'||!value||value.length>8192)return
  try {
    const url=new URL(value.includes('://')?value:'https://'+value)
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return
    const host=url.hostname.toLowerCase().replace(/\.$/,'')
    if(host.length<=253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
       !/\.(?:local|localhost|internal|lan|home|test|invalid)$/.test(host))return host
  } catch { /* Non-URL tool input has no website icon. */ }
}

function uniqueHosts(values:unknown[]) {
  return [...new Set(values.map(siteHostname).filter((host):host is string=>!!host))].slice(0,8)
}

export function toolSites(name:string, args:Record<string,unknown>):string[]|undefined {
  const browser=['browser_control','workspace_browser'].includes(name)
  if(browser && !['open','navigate','new_tab'].includes(String(args.action)))return
  if(!browser && !/(?:^|[./_:])(?:web_?search(?:_batch)?|web_?fetch(?:_batch)?|search_web|open_page|search_query|web[._]run)$/i.test(name))return
  const fields:unknown[]=[]
  for(const scope of [args,...[args.search_query,args.open,args.queries].flat().slice(0,32)]){
    if(!scope||typeof scope!=='object')continue
    const row=scope as Record<string,unknown>
    fields.push(...[row.url,row.urls,row.domain,row.domains,row.allowed_domains,row.include_domains,row.site,row.sites].flat().slice(0,64))
    for(const query of [row.q,row.query,row.queries].flat().slice(0,32))if(typeof query==='string'){
      for(const match of query.slice(0,8192).matchAll(/(?:^|\s)site:([^\s]+)/gi))fields.push(match[1])
    }
  }
  return uniqueHosts(fields)
}

/** For a broad search the returned links can be the first evidence of which sites were visited. */
export function resultSites(items:readonly {type:string;text?:string}[]|undefined) {
  const targets:unknown[]=[]
  for(const item of (items??[]).slice(0,8)){
    if(item.type!=='inputText'||!item.text||item.text.length>128_000)continue
    try{
      const value=JSON.parse(item.text)
      if(!value||typeof value!=='object')continue
      const rows=Array.isArray(value)?value:[value,...[value.results,value.sources,value.pages,value.organic_results].flat()]
      for(const row of rows.slice(0,32))if(row && typeof row==='object')targets.push(row.url,row.link)
    }catch{ /* Plain text search results have no structured site identity. */ }
  }
  return uniqueHosts(targets)
}
