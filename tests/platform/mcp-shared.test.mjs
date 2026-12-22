import assert from 'node:assert/strict'
import test from 'node:test'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {CallToolRequestSchema,ListToolsRequestSchema,ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js'
import {sharedServer} from '../../mcp/shared.mjs'

test('two assistants share one editor connection and never overlap commands',async t=>{
  let active=0,overlap=false
  const editor=new Server({name:'humanoit',version:'1'},
    {instructions:'Guide',capabilities:{tools:{listChanged:true},resources:{listChanged:true},prompts:{}}})
  editor.setRequestHandler(ListToolsRequestSchema,()=>({tools:[{name:'humanoit_inspect',inputSchema:{type:'object'}}]}))
  editor.setRequestHandler(CallToolRequestSchema,async({params})=>{
    overlap||=active++>0
    await new Promise(resolve=>setTimeout(resolve,20))
    active--
    if(params.arguments.fail)throw Error('Refused')
    return {content:[{type:'text',text:params.arguments.who}]}
  })
  const [near,far]=InMemoryTransport.createLinkedPair()
  await editor.connect(far)
  const shared=await sharedServer(near,{port:0})
  t.after(()=>shared.close())
  const url='http://127.0.0.1:'+shared.http.address().port+'/mcp'
  const clients=await Promise.all(['codex','claude'].map(async name=>{
    const client=new Client({name,version:'1'})
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))
    return client
  }))
  t.after(()=>Promise.all(clients.map(client=>client.close())))
  assert.equal(clients[0].getInstructions(),'Guide')
  assert.equal((await clients[1].listTools()).tools[0].name,'humanoit_inspect')
  const call=(client,args)=>client.callTool({name:'humanoit_inspect',arguments:args})
  const [first,failed,last]=await Promise.allSettled([
    call(clients[0],{who:'codex'}),call(clients[1],{fail:true}),call(clients[1],{who:'claude'})])
  assert.equal(first.value.content[0].text,'codex')
  assert.match(failed.reason.message,/Refused/)
  assert.equal(last.value.content[0].text,'claude')
  assert.equal(overlap,false)

  const changed=clients.map(client=>new Promise(resolve=>client.setNotificationHandler(ToolListChangedNotificationSchema,resolve)))
  await editor.sendToolListChanged()
  await Promise.all(changed)

  const post=headers=>fetch(url,{method:'POST',body:'{}',headers})
  assert.equal((await post({origin:'https://example.com'})).status,403)
  assert.equal((await post({'mcp-session-id':'from-before-a-restart'})).status,404)
})
