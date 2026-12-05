// Copy only approved source paths into a separate working tree.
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
const allowed = file => inside(root, file) && ![...protectedPaths].some(entry=>inside(entry,file)) &&
  !path.relative(root, file).split(path.sep).includes('.git')
function copy(directory, target) {
  remember(directory)
  for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
    const file = path.join(directory, entry.name)
    if (!allowed(file)) continue
    const out = path.join(target, entry.name)
    if (entry.isSymbolicLink()) {
      remember(file)
      const link = fs.readlinkSync(file)
      const absolute = path.resolve(directory, link)
      let resolved
      try { resolved = fs.realpathSync(file) } catch { continue }
      if (allowed(absolute) && allowed(resolved))
        fs.symlinkSync(path.relative(directory, absolute) || '.', out)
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
if (fs.existsSync('.git') && !privateFiles.some(file => inside(root,file))) {
  const scratch = process.env.TMPDIR
  const env = {...process.env, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1', GIT_OPTIONAL_LOCKS:'0', GIT_TERMINAL_PROMPT:'0', GIT_NO_LAZY_FETCH:'1'}
  const git = (cwd, args, options={}) => execFileSync('git',
    ['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],
    {cwd,env,maxBuffer:128*1024*1024,...options})
  const format=git(root,['rev-parse','--show-object-format']).toString().trim()
  git(destination,['-c','init.templateDir=','init','-q','--object-format='+format])
  const optional = args => {
    try {return git(root,args,{stdio:['ignore','pipe','ignore']}).toString().trim()}
    catch(error){if(error.status===1||error.status===128)return '';throw error}
  }
  const head = optional(['rev-parse','--verify','HEAD'])
  const branch = optional(['symbolic-ref','-q','HEAD'])
  const index = git(root,['ls-files','--stage','-z'])
  const objects = new Set()
  for (const record of index.toString('latin1').split('\0')) {
    const match=/^(\d+) ([a-f0-9]+) [0-3]\t/.exec(record)
    if (match && match[1]!=='160000') objects.add(match[2])
  }
  if (head) {
    objects.add(head)
    objects.add(git(root,['rev-parse','HEAD^{tree}']).toString().trim())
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
  if(head!==optional(['rev-parse','--verify','HEAD']) || branch!==optional(['symbolic-ref','-q','HEAD']) ||
      !index.equals(git(root,['ls-files','--stage','-z'])))throw Error('Git state changed during workspace preparation; retry delegation.')
}

for(const [file,[dev,ino,ctimeNs]] of copied){
  const stat=fs.lstatSync(file,{bigint:true})
  if(stat.dev!==dev || stat.ino!==ino || stat.ctimeNs!==ctimeNs)
    throw Error('Project changed during workspace preparation; retry delegation.')
}
