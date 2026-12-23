import {lowerLeg} from '../../src/extremities/lower-leg.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {rig} from '../../scripts/qa/shape.mjs'
import {calculate,project} from '../../src/app/models.js'
import {createDynamics,profile} from '../../src/dynamics/engine.js'
import {openBake} from '../../src/dynamics/cache.js'

const body=await rig(),state=project('asian'),model=calculate(body,state)
const maxDiff=(a,b)=>a.reduce((m,x,i)=>Math.max(m,Math.abs(x-b[i])),0)

test('both feet carry load, toe joints move, authored geometry is preserved',()=>{
  const sim=createDynamics(body,model),p=model.positions.slice(),j=model.joints.slice()
  const neutral=sim.step(model,{weight:0}).dynamics
  const load=sim.step(model,{weight:200})
  for(const [i,side] of ['l','r'].entries()){
    assert.ok(Math.abs(load.dynamics.loads[i]-2)<.001)
    assert.ok(load.dynamics.feet[i].contactSamples>neutral.feet[i].contactSamples)
    const k=sim.ids['littletoe_01_'+side]*4
    assert.ok(maxDiff(load.rotations.subarray(k,k+4),model.rotations.subarray(k,k+4))>.001)
  }
  assert.ok(sim.regions.feet.every(i=>load.positions[i*3+1]>=0))
  assert.deepEqual(p,model.positions)
  assert.deepEqual(j,model.joints)
  assert.ok(sim.step(model,{lateral:85}).dynamics.loads[0]>1.7)
  assert.equal(profile({weight:900}).weight,300)
})

test('flight, manual support and time-local load keys',()=>{
  const sim=createDynamics(body,model)
  const lift=a=>a.map((x,i)=>i%3===1?x+.1:x)
  const air={...model,positions:lift(model.positions),joints:lift(model.joints)}
  const tools={override:[1.75,null],keys:[{time:1,loads:[.5,null]}]}
  assert.deepEqual(sim.step(air,{},tools).dynamics.loads,[0,0])
  assert.equal(sim.step(model,{},tools,1).dynamics.loads[0],.5)
  assert.equal(sim.step(model,{},tools,1.3).dynamics.loads[0],1.75)
})

test('localized ring, probe and cuff work on the first frame',()=>{
  const sim=createDynamics(body,model)
  const base=sim.step(model,{self:false}).positions.slice()
  for(const key of ['thigh_l','calf_r','upperarm_l','forearm_r','palm_r','index_l','torso']){
    const ring={key,t:.58,width:24,depth:7}
    const {positions,dynamics}=sim.step(model,{self:false},{ring})
    assert.ok(dynamics.bands[0].peak>.001,key)
    assert.ok(positions.every(Number.isFinite))
    if(key==='thigh_l'){
      for(const v of sim.regions.legs)if(sim.ids.side[v]==='r')assert.equal(positions[3*v],base[3*v])
    }
  }
  const probe={vertex:sim.regions.legs[500],depth:5,radius:18}
  const first=createDynamics(body,model).step(model,{self:false},{probe})
  assert.ok(maxDiff(base,first.positions)>.002)
  assert.ok(maxDiff(base,sim.step(model,{self:false},{cuff:.555}).positions)>.0005)
})

test('local refinement shares edge samples, preserves UV seams and leaves distant skin alone',()=>{
  const sim=createDynamics(body,model),ring={key:'thigh_l',t:.65,width:30,depth:2.5}
  const before=sim.step(model)
  const original=before.positions.slice(),shading=before.normals.slice()
  const frame=sim.step(model,{},{ring})
  const r=frame.refinement,uv=r.uvLayout()
  assert.ok(r.count>r.base+100&&r.count<r.base*1.25)
  assert.ok(Math.abs(frame.dynamics.bands[0].peak-.0025)<.00001)
  assert.equal(r.triangles.length,uv.index.length)
  for(let i=0;i<uv.index.length;i++)assert.equal(uv.weld[uv.index[i]],r.triangles[i])
  assert.ok(r.positions.every(Number.isFinite)&&r.normals.every(Number.isFinite))
  const edges=new Map()
  for(let k=0;k<r.triangles.length;k+=3)for(let j=0;j<3;j++){
    const a=r.triangles[k+j],b=r.triangles[k+(j+1)%3]
    if(a<r.base&&b<r.base)continue
    const key=Math.min(a,b)*r.count+Math.max(a,b)
    edges.set(key,(edges.get(key)||0)+(a<b?1:-1))
  }
  assert.ok(edges.size>0)
  for(const d of edges.values())assert.equal(d,0)
  for(const i of sim.regions.legs)if(sim.ids.side[i]==='r')for(let c=0;c<3;c++){
    assert.equal(r.positions[3*i+c],original[3*i+c])
    assert.equal(r.normals[3*i+c],shading[3*i+c])
  }
  const same=sim.step(model,{},{ring:{...ring,depth:1}})
  assert.equal(same.refinement,r)
  const released=sim.step(model,{},{ring:{...ring,depth:0}})
  assert.equal(released.refinement,undefined)
  assert.deepEqual(released.positions,original)
  assert.deepEqual(released.normals,shading)
})

test('whole-body support is a checkpointed readout, not a force applied to the pose',()=>{
  const sim=createDynamics(body,model),plain=createDynamics(body,model)
  const trial={supportAudit:{carriedMass:10,carrySide:24,carryForward:4}}
  for(const time of [0,.01,.03]){
    const snapshot=sim.snapshot()
    const before=plain.step(model,{self:false},{},time)
    const after=sim.step(model,{self:false},trial,time)
    assert.deepEqual(after.positions,before.positions)
    assert.deepEqual(after.joints,before.joints)
    assert.deepEqual(after.dynamics.loads,before.dynamics.loads)
    const support=after.dynamics.support
    assert.equal(support.body.time,time===.03 ? .01 : 0)
    assert.ok(!before.dynamics.support)
    assert.ok(Math.abs(support.body.mass-80)<.001)
    assert.ok(Math.abs(support.applied.force[1]-80*9.81)<.01)
    assert.ok(support.ankles[0].vertical>support.ankles[1].vertical)
    sim.restore(snapshot)
    assert.deepEqual(sim.step(model,{self:false},trial,time).dynamics.support,support)
  }
  assert.ok(!sim.step(model,{self:false},{},.04).dynamics.support)
})

test('ring stays continuous through the knee and tools share a single patch',()=>{
  const sim=createDynamics(body,model),ring={key:'thigh_l',t:1,width:30,depth:2.5}
  const high=sim.step(model,{},{ring}).refinement.positions.slice()
  const low=sim.step(model,{},{ring:{...ring,key:'calf_l',t:0}})
  assert.equal(high.length,low.refinement.positions.length)
  assert.ok(maxDiff(high,low.refinement.positions)<.00001)
  const probe={vertex:sim.regions.arms[50],depth:5,radius:22}
  const combined=sim.step(model,{},{ring,probe,cuff:.555})
  assert.equal(combined.refinement.mask[probe.vertex],1)
  assert.ok(combined.refinement.count>high.length/3)
  assert.ok(combined.refinement.positions.every(Number.isFinite))
})

test('moving refined surfaces round trip with changing topology and a released frame',async()=>{
  const {captureFrame,packFrames}=await import('../../src/dynamics/cache.js')
  const sim=createDynamics(body,model),blocks=[],expected=[]
  for(const p of [.65,.54,null]){
    const ring=p?{key:'thigh_l',t:p,width:30,depth:2.5}:null
    const f=sim.step(model,{},{ring})
    blocks.push(captureFrame(f))
    expected.push((f.refinement||f).positions.slice())
  }
  const reader=openBake(packFrames(model,blocks,30),model,body)
  for(const i of [1,2,0,1]){
    const f=reader.sample(i/30),surface=f.refinement||f
    assert.equal(surface.positions.length,expected[i].length)
    assert.ok(maxDiff(surface.positions,expected[i])<.00005)
    assert.ok(surface.normals.every(Number.isFinite))
  }
})

test('a held calf probe spends its depth once, releases and restores from the same checkpoint',async()=>{
  const projectState=project('neutral')
  for(const key of ['left','right'])
    Object.assign(projectState.digits[key],{calfResponse:100,calfMass:33})
  const m=calculate(body,projectState)
  const leg=lowerLeg(body,m.rest,0)
  const cost=p=>12*(p.t-.63)**2+1+p.b
  const k=leg.points.reduce((a,b)=>cost(a)<cost(b)?a:b).k
  const probe={vertex:k/3,depth:5,radius:27,balance:true}
  const sim=createDynamics(body,m),free=createDynamics(body,m)
  for(let i=0;i<29;i++){
    const target=free.step(m,{self:false,calfVolume:true},{},i/60)
    const tools=i>=3&&i<=16?{probe}:{}
    const previous=sim.snapshot()
    const at=()=>sim.step(m,{self:false,calfVolume:true},tools,i/60)
    const frame=at(),[l,r]=frame.calfMotion
    let depth=0
    for(let j=k;j<k+3;j++)depth+=(target.positions[j]-frame.positions[j])*target.normals[j]
    if(tools.probe){
      const patch=frame.dynamics.probe.tissue
      assert.ok(patch.force>0&&patch.travel>0&&patch.center>0&&patch.center<.005)
      assert.ok(Math.abs(depth-.005)<.0004)
      assert.ok(l.volume.cover.minJ>.36&&!r.volume.cover.contact)
    }
    if(i===12){
      const original=frame.positions.slice()
      sim.restore(previous)
      assert.deepEqual(at().positions,original)
    }
    if(i===28)assert.ok(Math.abs(depth)<.0002)
  }
})
