import test from 'node:test'
import assert from 'node:assert/strict'
import {bindBody,bodyMomentum,carrySettings,rootDriver} from '../../src/dynamics/body-momentum.js'
import {normalSupport} from '../../src/dynamics/support-impulse.js'
import {groundSupport} from '../../src/dynamics/support-wrench.js'
import {ankleUnits} from '../../src/dynamics/ankle-mechanics.js'
import {ankleWork} from '../../src/dynamics/support-audit.js'

const near=(x,y,tol=1e-7)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y)
const match=(a,b)=>a.forEach((v,i)=>near(v,b[i]))
const both=[1,-1]
function rig(){
  const p={neck_01:[0,1.45,.04],head:[0,1.58,.04]}
  for(const i of both){
    const s=i>0?'l':'r'
    for(const [name,x,y,z] of [['upperarm',.18,1.4,.04],['lowerarm',.21,1.14,.04],
      ['hand',.22,.88,.04],['middle_01',.22,.8,.04],['thigh',.1,.9,.04],
      ['calf',.1,.48,.04],['foot',.1,.08,0],['ball',.1,.02,.14]])p[name+'_'+s]=[i*x,y,z]
  }
  const points=()=>Object.values(p).flat()
  const sample=bindBody({jointNames:Object.keys(p)},{joints:points()})
  return {p,sample:()=>sample(points())}
}
test('arms, spin, variable step, motion of the carried point and seek history are independent of the hips',()=>{
  const {p,sample}=rig(),options=carrySettings({carriedMass:10,carryForward:20})
  const initial=bodyMomentum(sample(),0,options)
  const step=bodyMomentum(sample(),.01,options,initial)
  p.hand_l[2]+=.01;p.middle_01_l[2]+=.01
  const moved=bodyMomentum(sample(),.03,options,step)
  near(moved.centre[2]-initial.centre[2],70*(.006+.016*.430)*.01/80)
  near(moved.force[2],70*(.006+.016*.430)*.01/(.02*.015))
  assert.ok(Math.hypot(...moved.moment)>1)
  assert.ok(Math.hypot(...moved.links.find(l=>l.name==='forearm_l').spin)>0)
  const saved=structuredClone(initial)
  for(const v of Object.values(p)){const [x,y,z]=v;v[0]=z;v[1]=y;v[2]=-x}
  const cut=bodyMomentum(sample(),1,options,moved)
  near(cut.payload[0],.24)
  near(cut.dt,0)
  assert.deepEqual(initial,saved)
  assert.deepEqual(cut,bodyMomentum(sample(),1,options))
  const edit=bodyMomentum(sample(),1.01,carrySettings({carriedMass:11}),cut)
  near(edit.dt,0)
  match(edit.force,[0,81*9.81,0])
  assert.equal(bindBody({jointNames:['foot_l']},{}),undefined)
})

test('a prescribed cyclic heave with no contact does not create net kinetic energy at the root',()=>{
  const {p,sample}=rig()
  const options=carrySettings({carriedMass:10})
  let last,net=0
  for(let k=-2;k<48;k++){
    const y=i=>.05*Math.sin(i*Math.PI/24)
    for(const v of Object.values(p))v[1]+=y(k)-y(k-1)
    const body=bodyMomentum(sample(),k/60,options,last)
    const driver=rootDriver(body,body)
    if(k>=0){
      const deltaKE=40*(body.speed[1]**2-last.speed[1]**2)
      near(driver.work.step,deltaKE+80*9.81*body.travel[1])
      net+=driver.work.step
    }
    last=body
  }
  near(net,0)
})

function feet(){
  return both.map(sign=>{
    const patches=[]
    for(const z of [-.04,.05,.14,.19])for(const x of [-.04,.04]){
      const id=patches.length
      patches.push({id,y:0,k:1,x:sign*(.1+x),z})
    }
    return {floor:0,patches}
  })
}

test('forward and offset cargo move the centre of pressure, without adding load to a lifted foot',()=>{
  const pose=rig().sample()
  const solve=(forward,side,contact=[1,1])=>{
    const body=bodyMomentum(pose,0,carrySettings({carriedMass:12,carryForward:forward,carrySide:side}))
    const trial=groundSupport(body,feet(),contact,.5)
    const [left,right]=trial.contacts.map(pads=>pads.reduce((s,c)=>s+c.normal,0))
    near(left+right,82*9.81)
    for(const {normal} of trial.contacts.flat())assert.ok(normal>=0)
    return {...trial,left,right,body}
  }
  const a=solve(0,0),b=solve(25,0),c=solve(0,24)
  near(a.left,a.right)
  near(b.cop[2]-a.cop[2],12*.25/82,.00001)
  assert.ok(c.left>a.left&&c.right<a.right)
  assert.ok(Math.hypot(...c.residual.moment)<.003)
  const single=solve(0,-24,[1,0])
  near(single.right,0)
  assert.equal(single.contacts[1].length,0)
  assert.ok(Math.hypot(...single.residual.moment)>1)
  match(single.transfer.pelvis.force,single.residual.force)
  const flight=groundSupport(a.body,feet(),[0,0],.5)
  assert.equal(flight.cop,undefined)
  match(flight.applied.force,[0,0,0])
  match(flight.transfer.pelvis.force,a.body.force)
})

test('limiting yaw and shear respects every friction cone and reports the unserved demand',()=>{
  const body=bodyMomentum(rig().sample(),0,{})
  body.force=[580,520,720]
  body.moment=[23,36,-16]
  const sample=groundSupport(body,feet(),[1,1],.3)
  near(sample.applied.force[1],520)
  for(const {force:[x,y,z]} of sample.contacts.flat())assert.ok(Math.hypot(x,z)<=.3*y+1e-8)
  assert.ok(Math.hypot(...sample.residual.force)>600)
})

test('ankle work splits the observed rotation between active, passive, residual and numerical terms',()=>{
  const units=ankleUnits(.4)
  const step=(time,angle,last)=>ankleWork(units,{time,angle,knee:.4,moment:470},last)
  const start=step(0,0),up=step(.02,.05,start)
  const close=t=>near(t.demand,t.active+t.passive+t.assist+t.defect)
  for(const item of [start,up]){
    close(item.terms)
    close(item.work)
  }
  assert.ok(up.work.active>0&&up.work.assist>0)
  near(up.work.demand,470*.05)
  const hold=step(.03,.05,up)
  assert.deepEqual(hold.work,up.work)
  const down=step(.05,0,hold)
  near(down.work.demand,0)
  const seek=step(1,.13,down)
  for(const value of Object.values(seek.work))near(value,0)
})

test('only a non-ballistic alternating run uses the landing prior; integrate it over actual ticks',()=>{
  for(const fps of [30,60,120]){
    const step=(previous,contact,required=750)=>normalSupport(
      {mass:75,speed:[0,0,1.7],force:[0,required,0],dt:previous?1/fps:0},contact,10,previous)
    for(const ballistic of [false,true]){
      let p=step(null,[1,0])
      for(let cycle=0;cycle<7;cycle++){
        const w=cycle%2?[0,1]:[1,0]
        let impulse=0
        for(let i=0;i<fps*.3;i++){
          p=step(p,w)
          impulse+=p.normal/fps
          if(ballistic||cycle<2)assert.equal(p.pace.load,undefined)
        }
        if(cycle>3&&!ballistic){
          assert.ok(p.pace.alternating)
          near(impulse,750*.4,1e-6)
        }
        for(let i=0;i<fps*.1;i++){
          p=step(p,[0,0],ballistic?0:750)
          near(p.normal,0)
        }
      }
      const restart=step(null,[0,1])
      near(restart.normal,750)
      assert.equal(restart.pace,undefined)
      assert.equal(step(p,[1,1]).pace,undefined)
    }
  }
})

test('vertical impulses close with irregular timesteps, loss of stance and a long flight',()=>{
  let previous,total=0,ground=0
  for(let i=0;i<160;i++){
    const dt=!i?0:[.012,.021,.015,.009][i%4]
    const contact=i<15?[.4,0]:i<50?[0,0]:[0,1]
    const force=i<60?750:650
    const s=normalSupport({mass:75,speed:[0,0,0],force:[0,force,0],dt},contact,10,previous)
    total+=dt*force
    ground+=dt*s.normal
    near(ground+75*s.deficit+s.discarded,total,1e-6)
    if(i===46){
      near(s.deficit,0)
      assert.ok(s.discarded>0)
    }
    previous=s
  }
})
