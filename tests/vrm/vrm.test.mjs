import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {expressionNames} from '../../src/character/expressions.js'
import {arkitNames,mouthCloseShape,presets,expressionTable} from '../../src/vrm/expressions.js'
import {fitTPose} from '../../src/vrm/pose.js'
import {hideCovered,splitFace} from '../../src/vrm/geometry.js'
import {smoothWeights,springExtension} from '../../src/vrm/springs.js'

const near=(a,b,e=1e-6)=>assert(Math.abs(a-b)<e,`${a} is not close to ${b}`)
function skinned(geometry,bones,row=()=>[0,0]){
  const n=geometry.attributes.position.count,index=new Uint16Array(4*n),weight=new Float32Array(4*n)
  for(let i=0;i<n;i++){index[4*i]=row(i)[0];weight[4*i]=1}
  geometry.setAttribute('skinIndex',new T.BufferAttribute(index,4))
  geometry.setAttribute('skinWeight',new T.BufferAttribute(weight,4))
  const mesh=new T.SkinnedMesh(geometry,new T.MeshStandardMaterial())
  mesh.bind(new T.Skeleton(bones),new T.Matrix4())
  return mesh
}

test('expressions cover every VRM preset and all 52 ARKit shapes',()=>{
  const used=new Set(Object.values(presets).flatMap(r=>Object.keys(r)))
  for(const name of used)assert(expressionNames.includes(name),name)
  assert.deepEqual(Object.keys(presets).sort(),['aa','angry','blink','blinkLeft','blinkRight','ee','happy','ih','lookDown','lookLeft',
    'lookRight','lookUp','oh','ou','relaxed','sad','surprised'])
  const {preset,custom}=expressionTable({nodes:[{},{mesh:0},{mesh:1}],
    meshes:[{extras:{targetNames:['jawOpen','eyeBlinkLeft']}},{extras:{targetNames:['eyeBlinkLeft']}}]})
  assert.equal(Object.keys(custom).length,52)
  assert.equal(new Set(arkitNames).size,52)
  assert.deepEqual(preset.blinkLeft.morphTargetBinds,[{node:1,index:1,weight:1},{node:2,index:0,weight:1}])
  assert.deepEqual(custom.jawOpen.morphTargetBinds,[{node:1,index:0,weight:1}])
})

test('mouthClose added to jawOpen gives an open jaw with sealed lips',()=>{
  const rawControls=['jawOpen',...['UL','UR','DL','DR'].map(s=>'mouthLipsTogether'+s)]
  // The lips seal only against an open jaw. The solver reuses one buffer.
  const buffer=new Float32Array(3),head={rawControls,previewPose:()=>raw=>{
    buffer.set([-.03*raw[0],-.02*raw[0]*(1-raw[1]*raw[2]*raw[3]*raw[4]),1e-8*raw[1]])
    return buffer
  }}
  const {name,delta}=mouthCloseShape(head,{})
  assert.equal(name,'mouthClose')
  assert.equal(delta[0],0)
  near(delta[1],.02)
  assert.equal(delta[2],0)
})

test('the T-pose solver levels arms, hands and digits on a bent skeleton',()=>{
  // The solver only sees joint positions, exactly as with the fitted body.
  const nodes=new Map(),root=new T.Group()
  const add=(name,parent,offset,tilt=[0,0,0])=>{
    const node=new T.Group()
    node.position.fromArray(offset);node.rotation.set(...tilt);node.userData.rest=node.quaternion.clone()
    ;(nodes.get(parent)??root).add(node)
    nodes.set(name,node)
  }
  for(const [side,s] of [['_l',1],['_r',-1]]){
    add('upperarm'+side,null,[.15*s,1.4,0],[0,.05*s,-.12*s])
    add('lowerarm'+side,'upperarm'+side,[.27*s,0,0],[0,-.15*s,.05*s])
    add('hand'+side,'lowerarm'+side,[.25*s,0,0],[.2,0,-.1*s])
    for(const [f,z] of [['index',.03],['middle',0],['ring',-.02],['pinky',-.04]]){
      add(f+'_01'+side,'hand'+side,[.09*s,0,z],[0,.03*s,-.2*s])
      add(f+'_02'+side,f+'_01'+side,[.04*s,0,0],[0,0,-.2*s])
      add(f+'_03'+side,f+'_02'+side,[.03*s,0,0])
    }
    add('thumb_01'+side,'hand'+side,[.03*s,-.01,.03],[.1,-.5*s,-.2*s])
    add('thumb_02'+side,'thumb_01'+side,[.04*s,0,0],[0,.1*s,0])
    add('thumb_03'+side,'thumb_02'+side,[.03*s,0,0])
    add('foot'+side,null,[.1*s,.08,0],[0,.2*s,0])
    add('middletoe_01'+side,'foot'+side,[0,-.06,.13])
  }
  const position=name=>nodes.get(name).getWorldPosition(new T.Vector3()).toArray()
  const {angles,degrees}=fitTPose(angles=>{
    for(const [name,node] of nodes){
      const a=(angles[name]??[0,0,0]).map(T.MathUtils.degToRad)
      node.quaternion.copy(node.userData.rest).multiply(new T.Quaternion().setFromEuler(new T.Euler(...a)))
    }
    root.updateMatrixWorld(true)
    return position
  })
  assert(degrees<1,'worst joint is off by '+degrees)
  assert(Object.keys(angles).length>0)
  near(position('upperarm_l')[1],position('hand_l')[1],.005)
  near(position('foot_r')[0],position('middletoe_01_r')[0],.005)
})

test('skin under opaque cloth goes, but its open edge and glass stay',()=>{
  const body=()=>skinned(new T.PlaneGeometry(1,1,100,100),[new T.Bone()])
  const cloth=new T.PlaneGeometry(.5,1,10,10).translate(-.25,0,.01)
  const mesh=body(),before=mesh.geometry.index.count/3
  const removed=hideCovered(mesh,[skinned(cloth,[new T.Bone()])])
  assert(removed>before*.4&&removed<before*.5,removed+' of '+before)
  const {position}=mesh.geometry.attributes
  for(const i of mesh.geometry.index.array)assert(position.getX(i)>-.04)
  const glass=skinned(cloth.clone(),[new T.Bone()])
  glass.material.transparent=true
  assert.equal(hideCovered(body(),[glass]),0)
})

test('cloth weights blend across a hard joint boundary and stay normalized',()=>{
  const geometry=new T.PlaneGeometry(1,.1,20,1),x=geometry.attributes.position
  const mesh=skinned(geometry,[new T.Bone(),new T.Bone()],i=>[x.getX(i)>0?1:0])
  smoothWeights(mesh)
  const {skinWeight}=geometry.attributes
  let mixed=0
  for(let i=0;i<x.count;i++){
    const row=[0,1,2,3].map(j=>skinWeight.array[4*i+j])
    near(row.reduce((a,b)=>a+b),1)
    if(row[1]>.1)mixed++
  }
  assert(mixed>=4)
})

test('springs ignore a collider they touch at rest and fit the gap to others',()=>{
  const root=new T.Bone(),a=new T.Bone(),b=new T.Bone()
  root.add(a);a.add(b);a.position.set(0,1,0);b.position.set(0,-.2,0)
  root.updateMatrixWorld(true)
  const capsule=(x,radius)=>({name:'c'+x,node:root,a:new T.Vector3(x,0,0),b:new T.Vector3(x,1,0),radius})
  const spring={name:'s',nodes:[a,b],hitRadius:.05,stiffness:1,dragForce:.4,gravityPower:0}
  const ids=[root,a,b],{springs,colliders}=springExtension([spring],[capsule(.01,.1),capsule(.12,.1)])(n=>ids.indexOf(n))
  assert.equal(colliders.length,2)
  assert.deepEqual(springs[0].colliderGroups,[1])
  near(springs[0].joints[0].hitRadius,.02)
  assert.deepEqual(springs[0].joints.map(j=>j.node),[1,2])
})

test('only the part of the skin that moves keeps the facial shapes',()=>{
  const geometry=new T.PlaneGeometry(1,1,10,10),position=geometry.attributes.position
  const delta=new Float32Array(position.count*3)
  for(let i=0;i<position.count;i++)if(position.getY(i)>.31)delta[3*i+2]=.01
  geometry.morphAttributes.position=[new T.BufferAttribute(delta,3)]
  geometry.morphTargetsRelative=true
  const mesh=skinned(geometry,[new T.Bone()]),total=geometry.index.count
  mesh.updateMorphTargets()
  new T.Group().add(mesh)
  const {face,body}=splitFace(mesh)
  assert.equal(face.geometry.index.count+body.geometry.index.count,total)
  assert(face.geometry.morphAttributes.position?.length===1)
  assert(!body.geometry.morphAttributes.position?.length)
})
