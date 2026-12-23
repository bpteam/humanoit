// One MCP server for every assistant working in the same editor. The stdio server owns
// the single editor pairing, so each assistant starting its own copy fights
// over the bridge port. This process runs one copy and shares it over HTTP.
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {CallToolRequestSchema,CallToolResultSchema,GetPromptRequestSchema,GetPromptResultSchema,
  ListPromptsRequestSchema,ListPromptsResultSchema,ListResourcesRequestSchema,ListResourcesResultSchema,
  ListResourceTemplatesRequestSchema,ListResourceTemplatesResultSchema,ListToolsRequestSchema,ListToolsResultSchema,
  ReadResourceRequestSchema,ReadResourceResultSchema,ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js'

const stdio=fileURLToPath(new URL('./server.mjs',import.meta.url))
// A fixed profile keeps the saved pairing across restarts.
const profile='--profile=00000000-0000-4000-8000-000000005869'
// The bridge gives up on a command after 15 minutes. Outlast it.
const timeout=16*60_000
const reads=[
  [ListToolsRequestSchema,ListToolsResultSchema],
  [ListResourcesRequestSchema,ListResourcesResultSchema],
  [ListResourceTemplatesRequestSchema,ListResourceTemplatesResultSchema],
  [ReadResourceRequestSchema,ReadResourceResultSchema],
  [ListPromptsRequestSchema,ListPromptsResultSchema],
  [GetPromptRequestSchema,GetPromptResultSchema]
]

export async function sharedServer(upstream,{port=5869}={}){
  const client=new Client({name:'humanoit-shared',version:'1.0.0'})
  await client.connect(upstream)
  const sessions=new Map()
  for(const [schema,send] of [[ToolListChangedNotificationSchema,'sendToolListChanged'],
    [ResourceListChangedNotificationSchema,'sendResourceListChanged']])
    client.setNotificationHandler(schema,()=>{for(const {server} of sessions.values())server[send]().catch(()=>{})})

  // The editor accepts one command at a time and rejects the rest.
  let queue=Promise.resolve()
  function call(params,{signal,_meta,sendNotification}){
    const progressToken=_meta?.progressToken
    const onprogress=progressToken===undefined?undefined:progress=>
      sendNotification({method:'notifications/progress',params:{...progress,progressToken}}).catch(()=>{})
    const {_meta:_,...request}=params
    const result=queue.then(()=>{
      signal.throwIfAborted()
      return client.request({method:'tools/call',params:request},CallToolResultSchema,
        {signal,timeout,onprogress})
    })
    queue=result.catch(()=>{})
    return result
  }

  async function open(){
    const server=new Server(client.getServerVersion(),
      {instructions:client.getInstructions(),capabilities:client.getServerCapabilities()})
    for(const [request,response] of reads)
      server.setRequestHandler(request,({method,params},{signal})=>client.request({method,params},response,{signal}))
    server.setRequestHandler(CallToolRequestSchema,({params},extra)=>call(params,extra))
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:randomUUID,
      onsessioninitialized:id=>{sessions.set(id,{server,transport})}})
    server.onclose=()=>sessions.delete(transport.sessionId)
    await server.connect(transport)
    return transport
  }

  const http=createServer(async(req,res)=>{
    // Assistants send no Origin. A web page always does on POST, and a
    // rebound DNS name shows up in Host. Neither may reach the editor.
    if(req.headers.origin||req.headers.host!=='127.0.0.1:'+http.address().port)return res.writeHead(403).end()
    if(req.url!=='/mcp')return res.writeHead(404).end()
    try{
      const id=req.headers['mcp-session-id']
      // 404 tells a client from before a restart to start a new session.
      if(id&&!sessions.has(id))return res.writeHead(404).end()
      await (id?sessions.get(id).transport:await open()).handleRequest(req,res)
    }catch(error){
      console.error(error.message)
      if(!res.headersSent)res.writeHead(500)
      res.end()
    }
  })
  await new Promise((resolve,reject)=>http.once('error',reject).listen(port,'127.0.0.1',resolve))
  async function close(){
    http.close()
    http.closeAllConnections()
    await client.close()
  }
  return {http,client,close}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [origin='http://127.0.0.1:5848',port='5869']=process.argv.slice(2)
  const {client,close}=await sharedServer(new StdioClientTransport(
    {command:process.execPath,args:[stdio,origin,profile],env:process.env,stderr:'inherit'}),{port:Number(port)})
  client.onclose=()=>process.exit(1)
  const stop=()=>{client.onclose=undefined;close().finally(()=>process.exit())}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  console.log('Shared Humanoit MCP at http://127.0.0.1:'+port+'/mcp')
}
