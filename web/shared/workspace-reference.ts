export interface WorkspaceReference { path: string; line?: number; endLine?: number }

const explicitFile = /^(?:roppo-file:\/\/|file:\/\/(?=\/)|sandbox:(?=\/))/i
const insideApp = /^(?:#|\/(?:api|chat|configure)(?:[/#?]|$))/
const lineSuffix = /(?:#L(\d+)(?:-L?(\d+))?|:(\d+)(?:-(\d+))?)$/i
export const referenceExtension = (path: string) => /\.([\w-]{1,12})$/.exec(path.split('/').at(-1) ?? '')?.[1]?.toLowerCase()

export function workspaceReference(url: string): WorkspaceReference | undefined {
  const href=url.trim()
  if(!href || insideApp.test(href) || href.startsWith('//'))return
  const explicit=explicitFile.test(href), target=href.replace(explicitFile,'')
  const match=lineSuffix.exec(target)
  const line=match ? Number(match[1]??match[3]) : undefined
  const range=match?.[2]??match?.[4]
  const endLine=range===undefined ? undefined : Number(range)
  if(line!==undefined && (!Number.isSafeInteger(line) || line<1) ||
     endLine!==undefined && (!Number.isSafeInteger(endLine) || (line===undefined || endLine<line)))return
  const raw=match ? target.slice(0,match.index) : target
  if(!explicit && /^[a-z][\w+.-]*:/i.test(href) && (!match || !referenceExtension(raw)))return
  let path: string
  try{path=decodeURIComponent(raw).replace(/^(?:\.\/)+/,'')}catch{return}
  if(!path || path.length>4096 || /[:?#\\\u0000-\u001f]/u.test(path) || path.startsWith('//') || path.split('/').includes('..'))return
  if(!explicit && !line && !referenceExtension(path) && !/(^|\/)(?:README|LICENSE|Makefile|Dockerfile)$/i.test(path))return
  return {path,...(line!==undefined && {line}),...(endLine!==undefined && {endLine})}
}
