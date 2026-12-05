import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { visibleWorkbenchPath } from './chat-workbench-files.ts'

/** Seed the private copy before any process or terminal can open it. */
export async function writePrivateMaterial(root:string,file:{path:string;revision:string;text:string;executable?:number}){
  if(!visibleWorkbenchPath(file.path))throw Error('Invalid delegated path')
  let parent=root
  for(const part of file.path.split('/').slice(0,-1)){
    parent=join(parent,part)
    await mkdir(parent,{recursive:true,mode:0o700})
    if(await realpath(parent)!==parent)throw Error('Invalid delegated directory')
  }
  const path=join(root,file.path)
  if(file.revision==='new') return
  const staging=join(dirname(path),'.seed-'+randomUUID())
  try {
    const existing=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e})
    const executable=file.executable ?? (existing?.isFile()?existing.mode & 0o111:0)
    await writeFile(staging,file.text,{flag:'wx',mode:0o600 | executable})
    await rename(staging,path)
  } finally { await rm(staging,{force:true}) }
}
