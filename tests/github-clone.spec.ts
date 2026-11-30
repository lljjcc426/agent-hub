import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {githubGit,githubGitRevision,parseGithubCloneCommand} from '../src/github-git.ts'
import {GithubError,githubFailure} from '../src/github-errors.ts'

const {invoke,pause}=vi.hoisted(()=>({invoke:vi.fn(),pause:vi.fn()}))
vi.mock('node:timers/promises',()=>({setTimeout:pause}))
vi.mock('node:child_process',()=>({
 execFile:Object.assign(()=>{}, {[Symbol.for('nodejs.util.promisify.custom')]:invoke}),
}))

const input={action:'clone' as const,repository:'fixture/project',branch:'main'}
const sha='a'.repeat(40)
const handshake='LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443'
let root:string
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),'github-clone-test-'));invoke.mockReset();pause.mockReset()})
afterEach(()=>rmSync(root,{recursive:true,force:true}))

function transport(...failures:string[]){
 const stages:string[]=[]
 invoke.mockImplementation(async(command:string,args:string[])=>{
  expect(command).toBe('git')
  if(args.includes('rev-parse'))return {stdout:sha+'\n'}
  expect(args).toContain('clone')
  expect(args).toContain('https://github.com/fixture/project.git')
  expect(stages.some(path=>existsSync(path))).toBe(false)
  const stage=args.at(-1)!
  stages.push(stage)
  writeFileSync(join(stage,'received'),'data')
  const failure=failures.shift()
  if(failure)throw Object.assign(new Error('command failed'),{stderr:failure})
  return {stdout:''}
 })
 return stages
}
async function clone(check=()=>{},signal?:AbortSignal){
 return githubGit(input,await githubGitRevision(root,input),'tester','test-token',check,signal)
}

it('retries an interrupted direct clone in a fresh directory and publishes one verified checkout',async()=>{
 const stages=transport(handshake)
 expect(await clone()).toMatchObject({status:'complete',sha,attempts:2,recoveredFrom:['git_tls_interrupted']})
 expect(new Set(stages).size).toBe(2)
 expect(readdirSync(root)).toEqual(['project'])
 expect(readdirSync(join(root,'project'))).toEqual(['received'])
})

it.each([
 ['fatal: Authentication failed','auth_required'],
 ['fatal: requested URL returned error: 403','access_denied'],
 ['fatal: Remote branch unknown not found in upstream origin','not_found'],
 ['fatal: SSL certificate problem: certificate has expired','git_certificate_error'],
 ['fatal: No space left on device','git_clone_storage'],
 ['other failure','git_clone_failed'],
])('preserves a permanent clone failure and does not retry %s',async(message,status)=>{
 const stages=transport(message)
 await expect(clone()).rejects.toMatchObject({code:status,attempts:1})
 expect(stages).toHaveLength(1)
 expect(readdirSync(root)).toEqual([])
})

it('returns a classified failure when repeated interruptions exhaust recovery without retaining raw diagnostics or partial data',async()=>{
 const stages=transport(...Array(6).fill(handshake+' PRIVATE_DIAGNOSTIC'))
 const error=await clone().catch(e=>e)
 expect(error).toBeInstanceOf(GithubError)
 const receipt=githubFailure(error)
 expect(JSON.parse(receipt.contentItems[0]!.text!)).toMatchObject({status:'git_tls_interrupted',attempts:6})
 expect(JSON.stringify(receipt)).not.toContain('PRIVATE_DIAGNOSTIC')
 expect(stages).toHaveLength(6)
 expect(pause.mock.calls.map(call=>call[0])).toEqual([500,1000,2000,4000,8000])
 expect(readdirSync(root)).toEqual([])
})

it('rechecks authority before retrying and stops on cancellation',async()=>{
 const stages=transport(handshake)
 const check=vi.fn().mockImplementationOnce(()=>{}).mockImplementation(()=>{throw new GithubError('conflict')})
 await expect(clone(check)).rejects.toMatchObject({code:'conflict'})
 expect(stages).toHaveLength(1)
 const controller=new AbortController()
 invoke.mockImplementationOnce(()=>{controller.abort();throw new Error('interrupted')})
 await expect(clone(()=>{},controller.signal)).rejects.toMatchObject({name:'AbortError'})
 expect(readdirSync(root)).toEqual([])
})

it('does not replace a directory another task created during the transfer',async()=>{
 const stages=transport()
 let checked=0
 const check=()=>{if(++checked===2)mkdirSync(join(root,'project'))}
 await expect(clone(check)).rejects.toMatchObject({code:'conflict'})
 expect(stages).toHaveLength(1)
 expect(readdirSync(root)).toEqual(['project'])
 expect(readdirSync(join(root,'project'))).toEqual([])
})

it('does not start another attempt after the retry window',async()=>{
 const now=vi.spyOn(performance,'now').mockReturnValue(0)
 try{
  const stages=transport(handshake)
  now.mockReturnValueOnce(0).mockReturnValue(60_000)
  await expect(clone()).rejects.toMatchObject({code:'git_tls_interrupted',attempts:1})
  expect(stages).toHaveLength(1)
  expect(pause).not.toHaveBeenCalled()
 }finally{now.mockRestore()}
})

it('routes only standalone GitHub clone commands with equivalent arguments',()=>{
 expect(parseGithubCloneCommand('GIT_TERMINAL_PROMPT=0 git clone --branch main -- https://github.com/org/Repo.git repo'))
  .toMatchObject({action:'clone',repository:'org/Repo.git',branch:'main',directory:'repo'})
 expect(parseGithubCloneCommand('git clone https://github.com/org/Repo.git')?.directory).toBe('Repo')
 for(const cmd of ['git clone https://other.test/org/repo','git clone --depth 1 https://github.com/org/repo',
  'git clone https://github.com/org/repo ../external','git clone https://github.com/org/repo .',
  'git clone https://github.com/org/repo && make','git clone -b $BRANCH https://github.com/org/repo',
  'git clone https://github.com/org/repo;touch','git clone https://github.com/org/repo ./sub/repo'])
  expect(parseGithubCloneCommand(cmd)).toBeUndefined()
})
