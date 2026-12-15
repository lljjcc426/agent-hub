import {expect,it} from 'vitest'
import {readFileSync} from 'node:fs'
import {parseTeamTemplate} from '../src/direct-team-template.ts'
import {interpreterHint, checkCommand, combineLimits, commandDiagnostic, CommandFailures, requestLimits} from '../src/direct-execution-policy.ts'

it('inherits additive task limits without taking examples as user requests',()=>{
  const base=requestLimits('只写本会话工作区，不联网、不安装、不外发。')
  expect(base).toEqual(['no_external_delivery','no_install','offline','workspace_writes'])
  expect(requestLimits('Explain `do not install`\n> 不联网')).toBeUndefined()
  expect(combineLimits(base,[],['offline'])).toEqual(base)
  expect(combineLimits(['no_install'],requestLimits('stay offline'))).toEqual(['no_install','offline'])
})
it('rejects installation in compound commands before execution and preserves dependency receipts',()=>{
  for(const command of [
    '/usr/bin/python3 -m pip install --quiet matplotlib | tail; echo ok',
    'python3 -m venv .venv && .venv/bin/pip3 install numpy','npm ci','uv pip install x',
  ])expect(()=>checkCommand(command,['no_install'])).toThrow('installation')
  expect(()=>checkCommand('pip list && python3 -c "import sklearn"',['no_install'])).not.toThrow()
  expect(commandDiagnostic('ERROR: No matching distribution found for abc\nexit:0')).toMatchObject({reason:'dependency_unavailable'})
})
it('counts consecutive failed jobs once and keeps recovery local to the task',()=>{
  const failures=new CommandFailures()
  const diagnostic=commandDiagnostic("ModuleNotFoundError: No module named 'numpy'")
  expect(diagnostic).toMatchObject({reason:'missing_module',module:'numpy'})
  for(let i=0;i<2;i++)failures.record('one','job-a','test',diagnostic,1)
  failures.check('one','test')
  failures.record('one','job-b','test',diagnostic,1)
  expect(()=>failures.check('one','test')).toThrow('twice')
  failures.check('two','test')
  failures.check('one','another')
  failures.record('one','job-c','another',undefined,0)
  failures.check('one','test')
})
it('loads the six-role research template with graded verification and dependency handoff',()=>{
  const template=parseTeamTemplate(readFileSync(new URL('../examples/teams/research-publication-team.yaml',import.meta.url),'utf8'))
  expect(template.root.children).toHaveLength(5)
  expect(template.root.children.find(c=>c.id==='research-review')?.instructions).toContain('L4')
  expect(template.root.children.find(c=>c.id==='paper-figures')?.instructions).toContain('解释器')
})

it('only projects interpreter and dependency paths from simple invocations',()=>{
  expect(interpreterHint('TOKEN=private PYTHONPATH="/project/site" /usr/bin/python3 -B run.py --key example'))
    .toEqual({interpreter:'/usr/bin/python3',pythonPath:'/project/site'})
  expect(interpreterHint('PYTHONPATH=$(something) /usr/bin/python3 script.py')).toEqual({interpreter:'/usr/bin/python3'})
  expect(interpreterHint('/usr/bin/python3 run.py | tail')).toBeUndefined()
})
