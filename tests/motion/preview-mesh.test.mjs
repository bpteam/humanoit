import test from 'node:test'
import assert from 'node:assert/strict'
import {previewInput} from '../../src/motion/preview-input.js'
import {previewBodyKey} from '../../src/motion/preview-store.js'
import {topology} from '../../src/math/mesh.js'

test('digit calibration reaches the motion worker, changes the cache key and excludes the import chart',async t=>{
  globalThis.document={baseURI:'http://localhost/'}
  t.after(()=>{delete globalThis.document})
  const vertices=new Float32Array(12),joints=new Float32Array(3),rotations=Float32Array.of(0,0,0,1)
  const triangles=Uint32Array.of(0,1,3,1,2,3)
  const root={engine:'epic',jointNames:['root'],parents:[-1],jointBase:joints,jointRotation:rotations,
    anchor:vertices,triangles,topology:topology(4,triangles),regions:{},chartSource:{triangles:Uint32Array.of(0,1,2,0,2,3)},
    edgeRotations:Uint32Array.of(0,2,1,3),head:{previewState:()=>({}),motionTables:()=>({})}}
  const model={positions:vertices,restPositions:vertices,rotations,restRotations:rotations,
    joints,restJoints:joints,head:{},rest:{}}
  const ctx={runtime:{root},model,s:{look:{},head:{},digits:{}}}
  const payload=()=>structuredClone(previewInput(ctx,'standard'))
  const input=payload()
  assert.deepEqual(input.body.triangles,triangles)
  assert.deepEqual(input.body.topology,root.topology)
  assert.deepEqual(input.body.edgeRotations,root.edgeRotations)
  assert(!('chartSource' in input.body))
  const key=await previewBodyKey(input,[])
  assert.equal(await previewBodyKey(payload(),[]),key)
  delete root.edgeRotations
  assert(!('edgeRotations' in payload().body))
  assert.notEqual(await previewBodyKey(payload(),[]),key)
})
