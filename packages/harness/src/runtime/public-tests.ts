import type { HarnessTool, PublicTestSuite } from '../contracts/index.js'
import { excerpt, requiredText } from './registry.js'

export const publicTestName = 'run_public_tests'
const required = 'Run run_public_tests with {} on the current project before submitting. If it fails, inspect the output, fix the implementation, and run it again.'

export function publicTestTool(suite: PublicTestSuite): HarnessTool {
  requiredText('public test suite identity', suite.id, 1024)
  const run = suite.run.bind(suite)
  return {
    name: publicTestName,
    description: 'Run the host-configured project public tests. Call after the last edit, inspect failures and keep fixing until they pass.',
    effect: 'write', // Project test processes can have side effects. Follow normal write/approval/recovery rules.
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_args, context) {
      const result = await run(context)
      if (typeof result.passed !== 'boolean' || typeof result.output !== 'string')
        throw new Error('Invalid public test runner receipt')
      return { passed: result.passed, output: excerpt(result.output, 5500) }
    },
  }
}

/** Reconstruct the gate in tool-call order, including private proposal applications.
 * A recovered success predates this writer; ask for a fresh check before a new submission. */
export class PublicTestGate {
  feedback: string | undefined = required
  observe(name: string, writes: boolean, content: string, recovered: boolean) {
    if (!writes) return
    if (name === publicTestName) {
      const receipt = JSON.parse(content)
      this.feedback = receipt?.passed === true && !recovered ? undefined
        : receipt?.passed === false ? required + '\nLast public test failure:\n' + receipt.output : required
    } else {
      this.feedback = required
    }
  }
}
