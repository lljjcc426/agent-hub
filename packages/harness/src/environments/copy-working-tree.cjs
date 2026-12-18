// Product-controlled capture program. Copy only the authorized project into the private destination.
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const [destination, ...privateFiles] = process.argv.slice(1)
const root = fs.realpathSync('.')
const protectedPaths = new Set(privateFiles)
const copied = new Map()
function remember(file) {
  const {dev,ino,ctimeNs}=fs.lstatSync(file,{bigint:true})
  copied.set(file,[dev,ino,ctimeNs])
}
const inside = (base, file) => file === base || file.startsWith(base + path.sep)
const env = {...process.env, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1',
  GIT_ATTR_NOSYSTEM:'1', GIT_OPTIONAL_LOCKS:'0', GIT_TERMINAL_PROMPT:'0', GIT_NO_LAZY_FETCH:'1'}
const git = (cwd, args, options={}) => execFileSync('git',
  ['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{cwd,env,maxBuffer:128*1024*1024,...options})
const hasGit = process.env.ROPPO_FILES_ONLY!=='1' && fs.existsSync('.git')
const optional = args => {
  try {return git(root,args,{stdio:['ignore','pipe','ignore']}).toString().trim()}
  catch(error){if(error.status===1 || error.status===128)return '';throw error}
}
const gitState=()=>({
  head:optional(['rev-parse','--verify','HEAD']),branch:optional(['symbolic-ref','-q','HEAD']),
  index:git(root,['ls-files','--stage','-z']), flags:git(root,['ls-files','-v','-z']),
  others:git(root,['ls-files','--others','--exclude-standard','-z'])
})
const initial=hasGit?gitState():undefined
const visible = new Set(), tracked = new Set(), trackedDirs = new Set()
if (hasGit) {
  for(const entry of initial.flags.toString().split('\0')){
    if(!entry)continue
    if(!entry.startsWith('H '))throw Error('Resolve sparse, unmerged or assume-unchanged index entries before checkpointing.')
    tracked.add(entry.slice(2))
  }
  for(const name of [...tracked,...initial.others.toString().split('\0')]){
    if(!name)continue
    if(tracked.has(name))for(let dir=path.dirname(name);dir!=='.';dir=path.dirname(dir))trackedDirs.add(dir)
    for(let part=name;part!=='.';part=path.dirname(part))visible.add(part)
  }
}
const allowed = file => inside(root, file) && ![...protectedPaths].some(p=>inside(p,file)) &&
  !path.relative(root, file).split(path.sep).includes('.git')
// Git stores the link text, including "./". Check each hop before copying it:
// realpath alone cannot distinguish a generated target from an escaping link.
function safeRelativeLink(directory, link, budget={remaining:40}) {
  if (--budget.remaining < 0 || path.isAbsolute(link)) return false
  let cursor = directory
  for (const part of link.split(path.sep)) {
    if (!part || part === '.') continue
    const next = path.join(cursor, part)
    if (!allowed(next)) return false
    const stat = fs.lstatSync(next, {throwIfNoEntry:false})
    if (stat?.isSymbolicLink()) {
      remember(next)
      cursor = safeRelativeLink(cursor, fs.readlinkSync(next), budget)
      if (!cursor) return false
    } else cursor = next
  }
  return cursor
}
function copy(directory, target) {
  if(fs.realpathSync(directory)!==directory)throw Error('Project changed during workspace preparation')
  remember(directory)
  for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
    const file = path.join(directory, entry.name)
    const relative=path.relative(root,file)
    if (!allowed(file) || (hasGit && !visible.has(relative)) ||
      (!tracked.has(relative) && !trackedDirs.has(relative) && (/^\.env(?:\..*)?$/.test(entry.name) ||
        process.env.ROPPO_RUNTIME_INPUT!=='1' && ['node_modules','.venv'].includes(entry.name)))) continue
    const out = path.join(target, entry.name)
    if (entry.isSymbolicLink()) {
      remember(file)
      const link = fs.readlinkSync(file)
      const absolute = path.isAbsolute(link)
      // Only untracked local links can be rebased without changing Git content.
      const candidate = absolute ? path.relative(directory, link) || '.' : link
      if ((!absolute || !tracked.has(relative)) && safeRelativeLink(directory, candidate)) {
        fs.symlinkSync(candidate, out)
      } else if (tracked.has(relative)) {
        throw Error('Cannot safely preserve tracked symbolic link: ' + relative)
      }
    } else if (entry.isDirectory()) {
      fs.mkdirSync(out, {mode:0o700})
      copy(file, out)
    } else if (entry.isFile()) {
      const original = fs.lstatSync(file, {bigint:true})
      fs.copyFileSync(file, out, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL)
      copied.set(file,[original.dev,original.ino,original.ctimeNs])
      fs.chmodSync(out, Number(original.mode & 0o777n) | 0o600)
    }
  }
}
copy(root, destination)

// Rebuild a standalone shallow checkout. Never copy hooks, repository config, remotes,
// linked worktree pointers, or the parent's index lock. The checkout bytes above remain dirty.
if (hasGit) {
  const {head,branch,index}=initial
  const scratch = process.env.TMPDIR
  const format=git(root,['rev-parse','--show-object-format']).toString().trim()
  git(destination,['-c','init.templateDir=','init','-q','--object-format='+format])
  if(index.toString('latin1').split('\0').some(row=>row && !/^((100644|100755|120000) [0-9a-f]+ 0)\t/.test(row)))
    throw Error('Resolve unmerged entries or submodules before creating a workspace checkpoint.')
  // An excluded file in the Git tree or index would still be reachable via git show.
  if(privateFiles.some(file=>inside(root,file))){
    const names=new Set([...tracked,...(head?git(root,['ls-tree','--name-only','-rz',head]).toString().split('\0'):[])])
    for(const name of names)if(name && !allowed(path.join(root,name)))throw Error('A protected file is tracked in this repository.')
  }
  const objects = new Set()
  for (const record of index.toString('latin1').split('\0')) {
    const match=/^(\d+) ([a-f0-9]+) [0-3]\t/.exec(record)
    if (match && match[1]!=='160000') objects.add(match[2])
  }
  if (head) {
    objects.add(head)
    objects.add(git(root,['rev-parse',head+'^{tree}']).toString().trim())
    for (const row of git(root,['ls-tree','-r','-t','--format=%(objecttype) %(objectname)',head]).toString().trim().split('\n')) {
      const [type,id]=row.split(' ')
      if (type==='tree'||type==='blob') objects.add(id)
    }
  }
  if (objects.size) {
    const pack=path.join(scratch,'fork.pack')
    const fd=fs.openSync(pack,'wx',0o600)
    try {git(root,['pack-objects','--stdout'],{input:[...objects].join('\n')+'\n',stdio:['pipe',fd,'pipe']})}
    finally {fs.closeSync(fd)}
    const input=fs.openSync(pack,'r')
    try {git(destination,['index-pack','--stdin'],{stdio:[input,'pipe','pipe']})}
    finally {fs.closeSync(input)}
  }
  if(branch)git(destination,['symbolic-ref','HEAD',branch])
  if(head){
    fs.writeFileSync(path.join(destination,'.git','shallow'),head+'\n')
    git(destination,branch?['update-ref','HEAD',head]:['update-ref','--no-deref','HEAD',head])
  }
  if(index.length)git(destination,['update-index','-z','--index-info'],{input:index})
  const additions=flag=>git(root,['diff','--cached','--no-ext-diff','--no-textconv','--no-renames','--name-only','--diff-filter=A','-z',flag])
    .toString().split('\0').filter(Boolean)
  const staged=new Set(additions('--ita-invisible-in-index'))
  const intent=additions('--ita-visible-in-index').filter(name=>!staged.has(name))
  if(intent.length){
    const paths=Buffer.from(intent.join('\0')+'\0')
    git(destination,['update-index','--force-remove','-z','--stdin'],{input:paths})
    git(destination,['--literal-pathspecs','add','-N','--pathspec-from-file=-','--pathspec-file-nul'],{input:paths})
    fs.mkdirSync(path.join(destination,'.git','info'),{recursive:true})
    fs.writeFileSync(path.join(destination,'.git','info','workspace-intent'),paths)
  }
  const end=gitState()
  if(head!==end.head || branch!==end.branch || !index.equals(end.index) ||
     !initial.others.equals(end.others) || !initial.flags.equals(end.flags))throw Error('Git state changed during workspace preparation; retry delegation.')
}

for(const [file,[dev,ino,ctimeNs]] of copied){
  const stat=fs.lstatSync(file,{bigint:true})
  if(stat.dev!==dev || stat.ino!==ino || stat.ctimeNs!==ctimeNs)
    throw Error('Project changed during workspace preparation; retry delegation.')
}
