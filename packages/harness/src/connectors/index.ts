export {
  ConnectorManager,
  type ConnectorConnection,
  type ConnectorGrant,
  type ConnectorScope,
} from './manager.js'
export { connectMcpTools, type McpConnectionOptions, type McpConnection } from './mcp.js'
export { githubIssueConnection, connectGithubIssueMcp, type IssueBinding } from './github-issue.js'
export { feishuThreadConnection, feishuReplyUuid } from './feishu-thread.js'
