import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {DOMParser} from '@xmldom/xmldom'
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'

const run = promisify(execFile)
const server = new McpServer({name:'news-rss',version:'1.0.0'})
server.registerTool('read_latest_news', {
  description:'Read the latest BBC World News RSS headlines, summaries, publication dates and original article links. Takes no arguments.',
  inputSchema:{},
  annotations:{readOnlyHint:true,destructiveHint:false},
}, async () => {
  const {stdout} = await run('curl',['--fail','--silent','--show-error','--location','--max-time','20',
    'https://feeds.bbci.co.uk/news/world/rss.xml'],{maxBuffer:1024*1024})
  const feed = new DOMParser().parseFromString(stdout,'application/xml')
  const articles = Array.from(feed.getElementsByTagName('item')).slice(0,12).map(item=>{
    const field = name => item.getElementsByTagName(name)[0]?.textContent?.trim()
    return {title:field('title'),summary:field('description'),url:field('link'),published:field('pubDate')}
  })
  if(!articles.length)throw Error('BBC World News returned no articles')
  return {content:[{type:'text',text:JSON.stringify({source:'BBC World News',articles})}]}
})
await server.connect(new StdioServerTransport())
