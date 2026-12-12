import { expect, it } from 'vitest'
import { workspaceReference } from '../web/shared/workspace-reference.ts'

it('parses inline chat references with file names, absolute paths and line ranges',()=>{
  expect(workspaceReference('roppo-file://src/组件.tsx#L42-L47')).toEqual({path:'src/组件.tsx',line:42,endLine:47})
  expect(workspaceReference('/Users/alex/Work%20Files/review.ts:8')).toEqual({path:'/Users/alex/Work Files/review.ts',line:8})
  expect(workspaceReference('file:///repo/README.md')).toEqual({path:'/repo/README.md'})
  expect(workspaceReference('./design.md')).toEqual({path:'design.md'})
})

it('leaves web and application routes to navigation and declines invalid file references',()=>{
  for(const link of ['https://github.com/org/repo/blob/main/file.ts#L10','//example.com/a.pdf','/configure#models',
    '/api/chat/conversations/id/deliveries/a.pdf','tel:812','javascript:alert(1)','../outside.ts','file:///repo/%2e%2e/private.ts',
    'src/x.ts#L16-L2','src/x.ts#L0','src/a%ZZ.ts'])expect(workspaceReference(link),link).toBeUndefined()
})
