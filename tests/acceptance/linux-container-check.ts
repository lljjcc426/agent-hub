import {spawnSync} from 'node:child_process'
import {readFileSync,existsSync,rmSync} from 'node:fs'
import {release} from 'node:os'
import {probeSandbox} from '../../src/sandbox.ts'
if(process.platform!=='linux'||process.getuid?.()===0)throw Error('Linux acceptance requires a non-root Linux user')
const probe=await probeSandbox('bubblewrap','/missing/codex')
const typecheck=spawnSync('npm',['run','typecheck'],{encoding:'utf8'});process.stderr.write(typecheck.stdout+typecheck.stderr)
if(typecheck.status!==0)throw typecheck.error??Error('Linux typecheck failed before Vitest')
const results='/tmp/roppo-vitest.json'
rmSync(results,{force:true})
const test=spawnSync('npm',['test','--','--reporter=json','--outputFile='+results],{encoding:'utf8',maxBuffer:8_000_000});process.stderr.write(test.stdout+test.stderr)
if(test.error)throw test.error
if(!existsSync(results))throw Error('Vitest produced no report (exit '+test.status+', signal '+test.signal+'). Check the preceding build and test output.')
const raw=JSON.parse(readFileSync(results,'utf8'))
for(const file of raw.testResults)for(const a of file.assertionResults)if(a.status==='failed')process.stderr.write(a.fullName+'\n'+a.failureMessages.join('\n')+'\n')
const assertions=raw.testResults.flatMap((file:any)=>file.assertionResults.map((a:any)=>({file:file.name.replace(/^.*\/tests\//,'tests/'),name:a.fullName,status:a.status})))
// Only macOS-only tests are exempt from the mandatory Linux sandbox gate.
const macOnly=new Set([
  'reads a linked checkout with Apple Git while keeping its shared refs read-only',
  'keeps the Seatbelt workspace root in place across commands',
  'gives the macOS Codex driver read access to the selected developer tools',
  'sends deduplicated input to an owned terminal inside the configured sandbox',
])
const mandatory=assertions.filter((a:any)=>!macOnly.has(a.name.trim()) && (['tests/sandbox.spec.ts','tests/work.spec.ts'].includes(a.file)||a.file==='tests/backend-api.spec.ts'&&a.name.includes('real managed shell')))
// Vitest counts platform skips and unfinished tests together in numPendingTests.
const skipped=assertions.filter((a:any)=>a.status==='skipped').length
const passed=test.status===0&&raw.numFailedTests===0&&raw.numPendingTests===skipped&&
  raw.numPassedTests+skipped===raw.numTotalTests&&mandatory.length>=22&&mandatory.every((a:any)=>a.status==='passed')
const report={at:new Date().toISOString(),version:JSON.parse(readFileSync('package.json','utf8')).version,platform:process.platform,architecture:process.arch,kernel:release(),node:process.version,uid:process.getuid!(),bubblewrap:spawnSync('bwrap',['--version'],{encoding:'utf8'}).stdout.trim(),probe,typecheckPassed:typecheck.status===0,tests:raw.numTotalTests,passedTests:raw.numPassedTests,failedTests:raw.numFailedTests,pendingTests:raw.numPendingTests,mandatorySandboxCases:mandatory.length,passed,assertions}
console.log('ROPPO_LINUX_REPORT '+JSON.stringify(report));process.exitCode=passed?0:1
