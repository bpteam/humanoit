import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {editorPort,serveEditor} from '../../scripts/start-editor.mjs'

test('only the paired loopback ports can be selected',()=>{
  assert.equal(editorPort([]),5848)
  assert.equal(editorPort(['--port','5848']),5848)
  assert.equal(editorPort(['--port=5872']),5872)
  assert.equal(editorPort(['--port','45848']),45848)
  for(const args of [['--host','0.0.0.0'],['--port=5868'],['--port'],['--port','5850','--host']])
    assert.throws(()=>editorPort(args))
})

function listener(occupied){
  const server=new EventEmitter()
  server.listen=(port,host)=>{
    assert.equal(host,'127.0.0.1')
    assert.equal(port,5850)
    queueMicrotask(()=>occupied?server.emit('error',Object.assign(Error(),{code:'EADDRINUSE'})):server.emit('listening'))
  }
  return server
}
test('a free port serves locally without probing another process',async()=>{
  assert.equal(await serveEditor(5850,{server:listener(false),request:assert.fail}),'http://127.0.0.1:5850/')
})
test('an occupied port is reused only for the rebuilt page and worker',async()=>{
  const read=async file=>Buffer.from(file.split('/').pop())
  const request=async(url,options)=>{
    assert.equal(options.redirect,'error')
    const body=await read(url)
    return new Response(body,{headers:{'Content-Length':String(body.length)}})
  }
  const launch=read=>serveEditor(5850,{server:listener(true),request,read})
  assert.equal(await launch(read),'http://127.0.0.1:5850/')
  await assert.rejects(launch(async file=>file.endsWith('.js')?Buffer.from('fake-worker.js'):read(file)),/occupied/)
})
