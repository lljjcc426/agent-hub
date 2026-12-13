import {posix} from 'node:path'
import {DOMParser} from '@xmldom/xmldom'
import {CFB} from 'xlsx'

function xml(content:Buffer){
  return new DOMParser().parseFromString(content.toString('utf8'),'application/xml')
}
function elements(doc:Document|Element,name:string){
  return Array.from(doc.getElementsByTagNameNS('*',name))
}
export function htmlDocumentText(source:string){
  const doc=new DOMParser().parseFromString(source,'text/html')
  for(const name of ['script','style','head'])for(const node of Array.from(doc.getElementsByTagName(name)))node.parentNode?.removeChild(node)
  for(const name of ['p','div','br','li','h1','h2','h3','tr'])for(const node of Array.from(doc.getElementsByTagName(name)))node.appendChild(doc.createTextNode('\n'))
  return (doc.documentElement.textContent??'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
}
export function extractArchiveDocument(bytes:Buffer,extension:string){
  const book=CFB.read(bytes,{type:'buffer'})
  const files=new Map<string,Buffer>()
  for(let i=0;i<book.FullPaths.length;i++){
    const name=book.FullPaths[i].replace(/^[^/]+\//,''),entry=book.FileIndex[i]
    if(entry.type===2)files.set(name,Buffer.from(entry.content))
  }
  function file(path:string){
    const data=files.get(path)
    if(!data)throw Error('文档缺少 '+path)
    return data
  }
  if(extension==='.pptx'){
    const order=elements(xml(file('ppt/presentation.xml')),'sldId')
    const rels=new Map(elements(xml(file('ppt/_rels/presentation.xml.rels')),'Relationship').map(r=>[r.getAttribute('Id'),r.getAttribute('Target')!]))
    return order.map(slide=>{
      const target=rels.get(slide.getAttribute('r:id'))!
      const doc=xml(file(target.startsWith('/')?target.slice(1):posix.join('ppt',target)))
      return elements(doc,'p').map(p=>elements(p,'t').map(n=>n.textContent).join('')).join('\n')
    }).join('\n')
  }
  if(extension==='.odt')return Array.from(xml(file('content.xml')).getElementsByTagName('*')).filter(n=>['text:p','text:h'].includes(n.tagName)).map(n=>n.textContent).join('\n')
  if(extension==='.epub'){
    const opf=elements(xml(file('META-INF/container.xml')),'rootfile')[0]?.getAttribute('full-path')
    if(!opf)throw Error('EPUB 缺少目录文件')
    const doc=xml(file(opf))
    const manifest=new Map(elements(doc,'item').map(el=>[el.getAttribute('id'),el.getAttribute('href')!]))
    return elements(doc,'itemref').map(el=>{
      const href=manifest.get(el.getAttribute('idref'))!
      return htmlDocumentText(file(posix.join(posix.dirname(opf),decodeURIComponent(href))).toString('utf8'))
    }).join('\n')
  }
  // Binary PowerPoint stores text in nested records, using UTF-16LE or a compact byte per character.
  const stream=file('PowerPoint Document'),texts:string[]=[]
  const bounds=[stream.length]
  let offset=0
  while(bounds.length){
    const end=bounds[bounds.length-1]!
    if(offset+8>end){offset=end;bounds.pop();continue}
    const version=stream.readUInt16LE(offset)&15,type=stream.readUInt16LE(offset+2),size=stream.readUInt32LE(offset+4)
    offset+=8
    if(size>end-offset)throw Error('PowerPoint 记录长度无效')
    if(version===15){bounds.push(offset+size);continue}
    if(type===4000||type===4008)texts.push(stream.toString(type===4000?'utf16le':'latin1',offset,offset+size).replace(/\r/g,'\n'))
    offset+=size
  }
  return texts.join('\n')
}
