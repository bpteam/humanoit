import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {MeshBVH} from 'three-mesh-bvh'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {expressionNames} from '../../src/character/expressions.js'
import {arkitNames,mouthCloseShape,presets,expressionTable,restingFace,restingShape} from '../../src/vrm/expressions.js'
import {fitDirections,fitTPose} from '../../src/vrm/pose.js'
import {finishCorrectives,unskinned} from '../../src/vrm/correctives.js'
import {bakeShape,dullCloth,hideCovered,lowerArch,shadeMouth,simplified,sinkLining,splitFace,softFibers} from '../../src/vrm/geometry.js'
import {viewerLight} from '../../src/vrm/light.js'
import {compressGlb} from '../../src/vrm/compress.js'
import {chunks,writeGlb} from '../../src/rig/sparse.js'
import {MeshoptDecoder} from 'meshoptimizer/meshopt_decoder.module.js'
import {armCaps,capTurn,liningRows,liningShape,liningWeights,clothSprings,faceBalls,necklace,withBreast,slack,smoothWeights,springExtension,swing} from '../../src/vrm/springs.js'
import {simplify,strandMesh,shadeScalp} from '../../src/vrm/strands.js'
import {N,stride,guides} from '../../src/hair-studio/curves.js'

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
  // mouthClose is baked by the export, the others are controls of the face.
  for(const name of used)assert(arkitNames.includes(name)&&(name==='mouthClose'||expressionNames.includes(name)),name)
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

test('skin sinks away from an open edge without a step, and a chain leaves no trace',()=>{
  const cloth=new T.PlaneGeometry(.5,1,10,10).translate(-.25,0,.01),chain=new T.PlaneGeometry(.4,.012,40,1).translate(.24,0,.004)
  const mesh=skinned(new T.PlaneGeometry(1,1,200,200),[new T.Bone()])
  hideCovered(mesh,[skinned(cloth,[new T.Bone()]),skinned(chain,[new T.Bone()])])
  const {position}=mesh.geometry.attributes
  let deepest=0
  for(let i=0;i<position.count;i++){
    if(position.getX(i)>.004)near(position.getZ(i),0,1e-4)
    if(position.getX(i)>-.006)assert(position.getZ(i)>-.003,position.getX(i)+' '+position.getZ(i))
    deepest=Math.min(deepest,position.getZ(i))
  }
  near(deepest,-.006,1e-4)
})

test('face colliders fill a head without leaving it',()=>{
  const geometry=new T.SphereGeometry(.09,60,40),head=new T.Bone(),bvh=new MeshBVH(geometry,{indirect:true})
  const balls=faceBalls(geometry,bvh,head)
  assert(balls.length>3&&balls.length<=14)
  for(const {a,radius} of balls)assert(a.length()+radius<.0905)
  for(const y of [-.03,0,.05])for(const x of [-.05,0,.05]){
    const p=new T.Vector3(x,y,Math.sqrt(.0081-x*x-y*y))
    assert(balls.some(({a,radius})=>p.distanceTo(a)-radius<.006),p.toArray().join())
  }
})

test('a breast joint never takes the place of an arm',()=>{
  const [hips,chest,upper,shoulder,arm,breast]=Array.from({length:6},()=>new T.Bone()),bones=[hips,chest,upper,shoulder,arm,breast]
  hips.add(chest);chest.add(upper);upper.add(shoulder,breast);shoulder.add(arm)
  for(const w of [.01,.05,.2]){
    const rows=withBreast([[1,.3*(1-w)],[2,.35*(1-w)],[3,.2*(1-w)],[4,.15*(1-w)]],5,w,bones).filter(([,v])=>v>1e-9),sum=new Map(rows)
    assert(rows.length<=4)
    near(rows.reduce((n,[,v])=>n+v,0),1)
    near(sum.get(3),.2*(1-w))
    near(sum.get(4),.15*(1-w))
  }
})

test('a sleeve cap points down the arm but does not roll with it',()=>{
  const [root,shoulder,upper,lower]=['Hips','LeftShoulder','LeftUpperArm','LeftLowerArm'].map(name=>Object.assign(new T.Bone(),{name}))
  root.add(shoulder);shoulder.add(upper);upper.add(lower)
  shoulder.position.set(.05,1.4,0);upper.position.set(.12,0,0);lower.position.set(.28,0,0)
  root.updateMatrixWorld(true)
  const bones=[root,shoulder,upper,lower],sources=new Map(bones.map(b=>[b,b.name]))
  const pose=new Map(bones.map(b=>[b.name,b.matrixWorld.clone()]))
  // Bound with the arm lowered.
  upper.rotation.z=-.8
  root.updateMatrixWorld(true)
  const geometry=new T.PlaneGeometry(.4,.05,20,1).applyMatrix4(new T.Matrix4().makeTranslation(.18,0,0).premultiply(upper.matrixWorld))
  const mesh=skinned(geometry,bones,()=>[2]),out=new T.Group().add(root,mesh)
  const [cap]=armCaps(out,name=>bones.find(b=>b.name===name),pose,sources),id=mesh.skeleton.bones.indexOf(cap.node)
  assert.equal(id,4)
  const share=i=>[0,1,2,3].reduce((n,j)=>n+(geometry.attributes.skinIndex.array[4*i+j]===id?geometry.attributes.skinWeight.array[4*i+j]:0),0)
  near(share(0),1)
  near(share(20),0)
  // What a viewer computes from the resting T-pose gives the bind pose back.
  const aim=()=>capTurn(cap,lower.getWorldPosition(new T.Vector3()).sub(upper.getWorldPosition(new T.Vector3())).normalize())
  near(aim().angleTo(cap.node.quaternion),0,1e-3)
  const before=aim()
  upper.quaternion.multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),1.4))
  root.updateMatrixWorld(true)
  near(aim().angleTo(before),0,1e-3)
})

test('a lining moves with the cloth above it',()=>{
  const top=new T.PlaneGeometry(1,1,4,4),under=new T.PlaneGeometry(.9,.9,7,7).translate(0,0,-.001)
  const mesh=skinned(mergeGeometries([top,under],true),[new T.Bone(),new T.Bone()],()=>[0])
  mesh.material=['body','lining'].map(name=>Object.assign(new T.MeshStandardMaterial(),{name}))
  const {position,skinIndex,skinWeight}=mesh.geometry.attributes,cloth=top.attributes.position.count
  for(let i=0;i<cloth;i++){
    const w=position.getX(i)+.5
    skinIndex.setXYZW(i,0,1,0,0);skinWeight.setXYZW(i,1-w,w,0,0)
  }
  liningWeights(mesh)
  const delta=Float32Array.from({length:3*position.count},(_,k)=>k<3*cloth&&k%3===2?position.getX(Math.floor(k/3)):0)
  const shape=liningShape(delta,liningRows(mesh))
  for(let i=cloth;i<position.count;i++){
    const w=[0,1,2,3].reduce((sum,j)=>sum+(skinIndex.array[4*i+j]===1?skinWeight.array[4*i+j]:0),0)
    near(w,position.getX(i)+.5,1e-5)
    near(shape[3*i+2],position.getX(i),1e-5)
  }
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

test('a metal necklace swings with its pendant and stays off the chest',()=>{
  const chest=new T.Bone(),neck=new T.Vector3(0,1.4,0)
  const ring=new T.TorusGeometry(.07,.0008,6,60).rotateX(-Math.PI/2+.9).translate(0,1.38,.04)
  ring.computeBoundingBox()
  const low=ring.boundingBox.min.y,p=ring.attributes.position
  let z=0
  for(let i=0;i<p.count;i++)if(p.getY(i)<low+.001)z=p.getZ(i)
  const coin=new T.CylinderGeometry(.007,.007,.002,16).rotateX(Math.PI/2).translate(0,low-.007,z),stud=new T.BoxGeometry(.005,.005,.005).translate(.08,1.55,0)
  const body=new MeshBVH(new T.PlaneGeometry(.4,.6).translate(0,1.35,z-.004))
  const make=metalness=>{
    const geometry=mergeGeometries([ring,coin,stud],true),mesh=skinned(geometry,[chest],()=>[0])
    mesh.material=[metalness,1,1].map(m=>new T.MeshStandardMaterial({metalness:m}))
    return mesh
  }
  const mesh=make(.45),[spring]=necklace(1,[mesh],body,chest,neck),{position,skinIndex,skinWeight}=mesh.geometry.attributes
  const moved=i=>[0,1,2,3].reduce((sum,j)=>sum+(skinIndex.array[4*i+j]===1?skinWeight.array[4*i+j]:0),0)
  for(let i=0;i<position.count;i++){
    if(position.getY(i)>1.5||position.getZ(i)<0)near(moved(i),0)
    if(i>=p.count&&position.getY(i)<1.5)near(moved(i),1)
  }
  const nodes=[chest,...spring.nodes],{springs,colliders}=springExtension([spring],[])(n=>nodes.indexOf(n))
  assert.deepEqual(springs[0].colliderGroups,[0])
  assert(colliders[0].shape.sphere.radius>0&&springs[0].joints[0].hitRadius>0)
  assert.deepEqual(necklace(1,[make(0)],body,chest,neck),[])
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

test('a ribbon drops points on a straight hair and keeps those of a curl',()=>{
  const line=Array.from({length:21},(_,i)=>[.001*i,0,0]).flat()
  const curl=Array.from({length:21},(_,i)=>[.006*Math.cos(i*.6),.006*Math.sin(i*.6),.001*i]).flat()
  const straight=simplify(line),bent=simplify(curl)
  assert.deepEqual([straight[0],straight.at(-1),bent[0],bent.at(-1)],[0,20,0,20])
  assert(straight.length<=4)
  assert(bent.length>14)
})

test('every hair becomes a ribbon that tapers and faces both ways',()=>{
  const count=3,out=new Float32Array(count*stride)
  for(let i=0;i<count;i++)for(let j=0;j<N;j++)out.set([.03*(i-1)+.004*Math.sin(j),1.71+.005*j,.01],i*stride+3*j)
  const fibers={out,ids:Uint16Array.from([0,1,2]),shade:new Float32Array(count).fill(1)}
  const studio={view:{fibers},scalp:{project(){}},locks:{fiberLocks:Uint16Array.from([0,1,1])}}
  const look={hairColor:'#7a5230',groom:{width:100,edits:[],strandDetail:true,guideWidths:Array(guides).fill(100)}}
  const {mesh,scalp,lockIds,stations}=strandMesh(studio,look),{position,color}=mesh.geometry.attributes
  assert.equal(lockIds.length,position.count)
  assert.deepEqual([...new Set(lockIds)],[0,1])
  assert.equal(Math.max(...stations),N-1)
  assert([...position.array].every(Number.isFinite))
  assert(color.array[0]>0)
  // Near-black hair shows its curls by the baked highlight, not by its pigment.
  const black=strandMesh(studio,{...look,hairColor:'#000000'}).mesh.geometry.attributes.color
  assert([...black.array].some((v,i)=>i%4<3&&v>60),'black hair keeps a highlight')
  const wide=i=>new T.Vector3().fromBufferAttribute(position,i).distanceTo(new T.Vector3().fromBufferAttribute(position,i+1))
  near(wide(0),Math.PI*.00021*T.MathUtils.lerp(.74,1.26,.59),1e-5)
  assert(wide(position.count-2)<.1*wide(0))
  const light=strandMesh(studio,look,{share:.5}).mesh.geometry.attributes.position
  assert(light.count>0&&light.count<position.count,'a lighter groom has fewer hairs')
  assert(new T.Vector3().fromBufferAttribute(light,0).distanceTo(new T.Vector3().fromBufferAttribute(light,1))>wide(0))
  // Four triangles for each piece between two rows of the three ribbons.
  assert.equal(mesh.geometry.index.count,12*(position.count/2-count))
  const skin=new T.Mesh(new T.PlaneGeometry(.01,.01).translate(0,3,0),new T.MeshStandardMaterial())
  shadeScalp(skin,scalp,new T.Matrix4())
  assert([...skin.geometry.attributes.color.array].every(v=>v===255))
  studio.locks.fiberLocks=new Uint16Array(2)
  assert.throws(()=>strandMesh(studio,look),/changed/)
})

test('covered scalp takes the hair color, the hairline and shaded skin keep theirs',()=>{
  const roots=[]
  for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)roots.push(.005*x,0,.005*z)
  const paint=(x,open)=>{
    const skin=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial())
    skin.geometry.setAttribute('position',new T.Float32BufferAttribute([x,0,0],3))
    shadeScalp(skin,{sky:()=>open,roots:Float32Array.from(roots),pigment:[.01,.01,.01]},new T.Matrix4())
    return skin.geometry.attributes.color.getX(0)
  }
  assert(paint(0,.4)<.05,'scalp among the roots')
  near(paint(.03,.4),.4,.01)
  near(paint(.2,.4),.4,.01)
  assert.equal(paint(0,1),1)
  const edge=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial())
  edge.geometry.setAttribute('position',new T.Float32BufferAttribute([0,0,0, .005,0,0, .005,0,.005, 0,0,0, .03,0,0, .03,0,.005],3))
  edge.geometry.setIndex([0,1,2,3,4,5])
  shadeScalp(edge,{sky:()=>.4,roots:Float32Array.from(roots),pigment:[.01,.01,.01]},new T.Matrix4())
  near(edge.geometry.attributes.color.getX(0),.4,.01)
  assert(edge.geometry.attributes.color.getX(1)<.05,'the dye stops one corner inside the edge')
})

test('a resting smile stays mild, and strong mouth shapes end where they did',()=>{
  const rawControls=['mouthCornerPullL','mouthCornerPullR','eyeCheekRaiseL','eyeCheekRaiseR','mouthDimpleL','mouthDimpleR']
  const head={rawControls,previewPose:()=>raw=>Float32Array.from([raw[0],raw[1],raw[2]])}
  const shapes=[{name:'mouthSmileLeft',delta:Float32Array.of(1,0,0)},{name:'mouthFrownRight',delta:Float32Array.of(0,-1,0)},{name:'jawOpen',delta:Float32Array.of(0,0,1)},
    {name:'mouthPucker',delta:Float32Array.of(-.5,-.5,0)}]
  assert.equal(restingShape(head,{},{},{},shapes),null)
  const {delta}=restingShape(head,{},{},{smile:.64},shapes)
  near(delta[0],.35);near(delta[1],.35)
  near(delta[0]+shapes[0].delta[0],1)
  near(delta[1]+shapes[1].delta[1],-1)
  assert.deepEqual([...shapes[2].delta],[0,0,1])
  near(delta[0]+shapes[3].delta[0],-.5);near(delta[1]+shapes[3].delta[1],-.5)
})

test('a pose corrective restores the posed surface under four-weight skinning',()=>{
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute([.1,1,.2, .3,1.1,0],3))
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute([0,1,0,0, 1,0,0,0],4))
  g.setAttribute('skinWeight',new T.Float32BufferAttribute([.5,.5,0,0, 1,0,0,0],4))
  const moves=[new T.Matrix4(),new T.Matrix4().makeRotationZ(-.8).setPosition(.02,.1,0)]
  const skin=(p,i)=>{
    const m=new T.Matrix4();m.elements.fill(0)
    for(let j=0;j<4;j++)for(let k=0;k<16;k++)m.elements[k]+=g.attributes.skinWeight.array[4*i+j]*moves[g.attributes.skinIndex.array[4*i+j]].elements[k]
    return p.applyMatrix4(m)
  }
  const rigid=skin(new T.Vector3(.3,1.1,0),1)
  const posed=new Float32Array([.12,.97,.23, ...rigid.toArray()])
  const delta=unskinned(g,posed,moves)
  const back=skin(new T.Vector3(.1,1,.2).add(new T.Vector3().fromArray(delta)),0)
  assert.ok(back.distanceTo(new T.Vector3(.12,.97,.23))<1e-6)
  assert.deepEqual([...delta.slice(3)],[0,0,0],'a vertex the skin already places stays untouched')
})

test('pose shapes join the facial ones as named targets and become expressions',()=>{
  const mesh=new T.Mesh(new T.BoxGeometry()),n=mesh.geometry.attributes.position.count
  const add=(name,value)=>mesh.geometry.setAttribute(name,new T.BufferAttribute(new Float32Array(3*n).fill(value),3))
  mesh.geometry.morphAttributes.position=[Object.assign(new T.BufferAttribute(new Float32Array(3*n),3),{name:'jawOpen'})]
  mesh.geometry.morphAttributes.normal=[Object.assign(new T.BufferAttribute(new Float32Array(3*n),3),{name:'jawOpen'})]
  add('_pose_leftArmDown',.01);add('_pose_leftArmSide',0)
  finishCorrectives([mesh])
  assert.deepEqual(Object.keys(mesh.morphTargetDictionary),['jawOpen','leftArmDown'])
  assert.equal(mesh.geometry.morphAttributes.normal.length,2)
  assert.ok(!Object.keys(mesh.geometry.attributes).some(k=>k.startsWith('_pose_')))
  const json={nodes:[{mesh:0}],meshes:[{extras:{targetNames:['jawOpen','leftArmDown']},primitives:[{}]}]}
  assert.deepEqual(expressionTable(json,['leftArmDown']).custom.leftArmDown.morphTargetBinds,[{node:0,index:1,weight:1}])
})

test('the direction solver aims one arm and reports what is left',()=>{
  const evaluate=angles=>{
    const q=new T.Quaternion().setFromEuler(new T.Euler(...(angles.arm??[0,0,0]).map(v=>v*Math.PI/180)))
    return name=>name==='arm'?[0,0,0]:new T.Vector3(.6,-.8,0).applyQuaternion(q).toArray()
  }
  const dir=new T.Vector3(.2,-.6,.75).normalize().toArray()
  assert.ok(fitDirections(evaluate,[[{joint:'arm',to:'elbow',dir}]],{passes:6}).degrees<1)
})

test('the mouth darkens with depth and the front teeth keep the color of enamel',()=>{
  const geometry=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([0,0,.1, 0,0,.096, 0,0,.08, 0,0,.03],3))
  const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial())
  shadeMouth(mesh)
  const c=[0,1,2,3].map(i=>geometry.attributes.color.getX(i))
  near(c[0],.62)
  assert.ok(c[1]<=c[0]&&c[1]>.98*c[0])
  assert.ok(c[2]<1&&c[2]>c[3]&&c[3]>0)
  assert.ok(mesh.material.vertexColors)
  geometry.setAttribute('color',new T.Float32BufferAttribute(Array(4).fill([.6,.2,.25]).flat(),3))
  shadeMouth(mesh)
  near(geometry.attributes.color.getY(0),.57*.2)
})

test('the saved bite and lip fit stays in the mesh, a mood does not',()=>{
  assert.deepEqual(restingFace({teethDownU:.25,mouthLipsThickDL:.5,mouthCornerPullL:.8,teethUpD:0}),{teethDownU:.25,mouthLipsThickDL:.5})
  assert.deepEqual(restingFace(undefined),{})
  const geometry=new T.BufferGeometry(),attribute=(...v)=>new T.BufferAttribute(new Float32Array(v),3)
  geometry.setAttribute('position',attribute(1,2,3))
  geometry.morphAttributes.position=[attribute(9,0,0),attribute(0,-1,0),attribute(0,0,5)]
  geometry.morphTargetsRelative=true
  const mesh=new T.Mesh(geometry)
  mesh.morphTargetDictionary={jawOpen:0,restingFit:1,mouthClose:2};mesh.morphTargetInfluences=[0,0,0]
  bakeShape(mesh,'restingFit')
  assert.deepEqual([...geometry.attributes.position.array],[1,1,3])
  assert.deepEqual(mesh.morphTargetDictionary,{jawOpen:0,mouthClose:1})
  assert.equal(geometry.morphAttributes.position[1].getZ(0),5)
})

test('hair flat on the scalp stays with the head, the puff above it swings',()=>{
  assert.equal(swing(.002,.1),0)
  assert.equal(swing(.05,.1),1)
  assert.equal(swing(.002,-.05),1)
})

// A figure of tubes: a torso with arms straight out and a wide shirt over it.
function dressed({room=.03}={}){
  const root=new T.Bone(),bones=[root],bone=(name,x,y,parent=root)=>{
    const b=new T.Bone(),at=parent.getWorldPosition(new T.Vector3())
    b.name=name;b.position.set(x-at.x,y-at.y,0);parent.add(b);b.updateWorldMatrix(true,true);bones.push(b)
    return b
  }
  root.name='Hips';root.position.y=.95;root.updateMatrixWorld(true)
  const chest=bone('UpperChest',0,1.25),out=new T.Group()
  bone('Head',0,1.5,bone('Neck',0,1.43,chest))
  for(const [side,x] of [['Left',1],['Right',-1]]){
    bone(side+'UpperLeg',.09*x,.9)
    const arm=bone(side+'UpperArm',.17*x,1.38,chest),lower=bone(side+'LowerArm',.42*x,1.38,arm)
    bone(side+'Hand',.66*x,1.38,lower)
  }
  out.add(root)
  const tube=(radius,low,high)=>new T.CylinderGeometry(radius,radius,high-low,48,24,true).translate(0,.5*(low+high),0)
  const mesh=(geometry,joint,name)=>{
    const n=geometry.attributes.position.count,index=bones.findIndex(b=>b.name===joint)
    geometry.setAttribute('skinIndex',new T.BufferAttribute(Uint16Array.from({length:4*n},(_,i)=>i%4?0:index),4))
    geometry.setAttribute('skinWeight',new T.BufferAttribute(Float32Array.from({length:4*n},(_,i)=>i%4?0:1),4))
    const m=new T.SkinnedMesh(geometry,new T.MeshBasicMaterial())
    m.bind(new T.Skeleton(bones.slice()),new T.Matrix4())
    m.name=name;m.userData.ultrahumanGarment={id:name}
    out.add(m)
    return m
  }
  const body=tube(.075,0,1.7),shirt=mesh(tube(.075+room,.85,1.42),'UpperChest','shirt')
  return {out,body,shirt,mesh,bone:name=>bones.find(b=>b.name===name),bones}
}
const moved=({geometry:{attributes:{position,skinIndex,skinWeight}},skeleton},pattern)=>Array.from({length:position.count},(_,i)=>({y:position.getY(i),
  w:[0,1,2,3].reduce((sum,j)=>sum+(pattern.test(skeleton.bones[skinIndex.array[4*i+j]].name)?skinWeight.array[4*i+j]:0),0),
  total:[0,1,2,3].reduce((sum,j)=>sum+skinWeight.array[4*i+j],0)}))

test('the hem of a loose shirt lags behind the hips and fades out above',()=>{
  const {out,body,shirt,bone}=dressed(),springs=clothSprings(out,body,bone,{sectors:8},[])
  assert.equal(springs.filter(s=>s.name.includes('hem')).length,8)
  const rows=moved(shirt,/hem/)
  for(const {y,w,total} of rows){
    assert.ok(Math.abs(total-1)<1e-5)
    if(y>1.06)assert.equal(w,0)
    if(y<.86)assert.ok(w>.3&&w<=.75+1e-6)
  }
})

test('a fitted top gets no springs',()=>{
  const {out,body,bone}=dressed({room:.004})
  assert.equal(clothSprings(out,body,bone,{sectors:8},[]).filter(s=>s.name.startsWith('Cloth')).length,0)
  assert.equal(slack(.004),0)
})

test('a ball collider keeps its place among the capsules',()=>{
  const root=new T.Bone(),tip=new T.Bone()
  root.add(tip);tip.position.set(0,-.1,0);root.updateMatrixWorld(true)
  const at=new T.Vector3(.052,-.1,0),ball={name:'ball',node:root,a:at,b:at,radius:.05}
  const spring={name:'s',nodes:[root,tip],hitRadius:.001,stiffness:1,dragForce:.4,gravityPower:0}
  const {springs,colliders}=springExtension([spring],[ball])(n=>[root,tip].indexOf(n))
  assert.deepEqual(springs[0].colliderGroups,[0])
  near(springs[0].joints[0].hitRadius,.001)
  assert.deepEqual(colliders[0].shape,{sphere:{offset:[.052,-.1,0],radius:.05}})
})

const jewel=(...boxes)=>{
  const list=boxes.map(([x,y,z,w,h,d])=>new T.BoxGeometry(w,h,d).translate(x,y,z)),geometry=new T.BufferGeometry()
  const position=[],index=[]
  for(const g of list){index.push(...Array.from(g.index.array,i=>i+position.length/3));position.push(...g.attributes.position.array)}
  return geometry.setAttribute('position',new T.Float32BufferAttribute(position,3)).setIndex(index)
}
const swinging=boxes=>{
  const {out,body,mesh,bone}=dressed(),worn=mesh(jewel(...boxes),'Head','jewel')
  return {worn,springs:clothSprings(out,body,bone,{sectors:8},[]).filter(s=>s.name.includes('Earring'))}
}
// The tube is equally wide everywhere, its first ring of points is the ear.
const lobe=1.7

test('drop earrings swing from the lobe on both sides',()=>{
  const drop=x=>[x,lobe-.02,0,.004,.03,.01],{worn,springs}=swinging([drop(.079),drop(-.079)])
  assert.deepEqual(springs.map(s=>s.name),['LeftEarring2 1','RightEarring2 2'])
  assert.deepEqual(springs.map(s=>s.colliders.length),[1,1])
  const [top,end]=springs[0].nodes.map(n=>n.getWorldPosition(new T.Vector3()))
  assert.ok(top.y>end.y);near(top.x,end.x);near(top.z,end.z)
  for(const {w,total} of moved(worn,/Earring/)){near(w,1);near(total,1)}
})

test('studs, headphones and glasses do not swing',()=>{
  assert.equal(swinging([[.079,lobe-.01,0,.004,.006,.006]]).springs.length,0)
  const cup=x=>[x,lobe-.02,0,.02,.04,.05]
  assert.equal(swinging([cup(.085),cup(-.085),[0,lobe+.1,0,.2,.01,.02]]).springs.length,0)
  assert.equal(swinging([[0,lobe-.02,.08,.14,.03,.01]]).springs.length,0)
})

test('clothes keep their shape within an absolute error',async()=>{
  // A wave two millimeters high on a sheet of one meter.
  const wave=()=>{
    const g=new T.PlaneGeometry(1,1,80,80),{position}=g.attributes
    for(let i=0;i<position.count;i++)position.setZ(i,.002*Math.sin(40*position.getX(i)))
    return g
  }
  const off=g=>{
    const {position}=g.attributes,ids=g.index.array,p=new T.Vector3(),c=new T.Vector3()
    let worst=0
    for(let i=0;i<ids.length;i+=3){
      c.set(0,0,0)
      for(let j=0;j<3;j++)c.add(p.fromBufferAttribute(position,ids[i+j]))
      c.divideScalar(3)
      worst=Math.max(worst,Math.abs(c.z-.002*Math.sin(40*c.x)))
    }
    return worst
  }
  const target=.001*wave().index.count
  const loose=await simplified(wave(),.001,.01),tight=await simplified(wave(),.001,.0001,true)
  assert.ok(loose.index.count<tight.index.count,'the tight limit keeps more triangles')
  assert.ok(off(tight)<.0003)
  assert.ok(tight.index.count>target&&tight.index.count<wave().index.count)
})

test('a lining sinks towards the body and stays sewn to the edge of the cloth',()=>{
  const g=new T.PlaneGeometry(.1,.1,20,20),{position}=g.attributes
  g.clearGroups();g.addGroup(0,1200,0);g.addGroup(1200,1200,1)
  sinkLining(new T.Mesh(g,[{name:'body'},{name:'lining'}]))
  let deepest=0
  for(let i=0;i<position.count;i++){
    const x=Math.abs(position.getX(i)),y=position.getY(i),z=position.getZ(i)
    if(y>-1e-6||x>.0499||y<-.0499)assert.ok(Math.abs(z)<1e-9)
    deepest=Math.max(deepest,z)
  }
  near(deepest,.004,1e-5)
})

test('phone simplification thins the skin but keeps every triangle of a hand',async()=>{
  // The right half follows bone 1, which stands for a hand.
  const {geometry}=skinned(new T.SphereGeometry(1,64,48),[new T.Bone(),new T.Bone()])
  const {position,skinIndex}=geometry.attributes
  for(let i=0;i<position.count;i++)skinIndex.setX(i,position.getX(i)>0?1:0)
  const inHand=g=>{let n=0;for(let i=0;i<g.index.count;i+=3)if([0,1,2].every(k=>g.attributes.skinIndex.getX(g.index.getX(i+k))===1))n++;return n}
  const out=await simplified(geometry,.2,.05,false,new Set([1]))
  assert.equal(inHand(out),inHand(geometry))
  assert(out.index.count-3*inHand(out)<.5*(geometry.index.count-3*inHand(geometry)))
})

test('a compressed file decodes to the same mesh within 0.01 mm',async()=>{
  const g=new T.SphereGeometry(1,40,30),n=g.attributes.position.count,shape=new Float32Array(9).fill(.0123456)
  const data=[g.attributes.position.array,g.attributes.normal.array,Uint16Array.from(g.index.array),Uint16Array.of(3,8,40),shape,new Uint8Array(8).fill(7)]
  const bufferViews=[]
  let size=0
  for(const a of data){bufferViews.push({buffer:0,byteOffset:size,byteLength:a.byteLength});size+=Math.ceil(a.byteLength/4)*4}
  const bin=new Uint8Array(size)
  data.forEach((a,i)=>bin.set(new Uint8Array(a.buffer,a.byteOffset,a.byteLength),bufferViews[i].byteOffset))
  const packed=await compressGlb(writeGlb({asset:{version:'2.0'},buffers:[{byteLength:size}],bufferViews,images:[{bufferView:5}],
    accessors:[{bufferView:0,componentType:5126,type:'VEC3',count:n,min:[-1,-1,-1],max:[1,1,1]},{bufferView:1,componentType:5126,type:'VEC3',count:n},
      {bufferView:2,componentType:5123,type:'SCALAR',count:g.index.count},
      {componentType:5126,type:'VEC3',count:n,sparse:{count:3,indices:{bufferView:3,componentType:5123},values:{bufferView:4}}}],
    meshes:[{primitives:[{indices:2,attributes:{POSITION:0,NORMAL:1},targets:[{POSITION:3}]}]}]},bin))
  const {json,bin:body}=chunks(packed)
  assert(packed.length<.6*size)
  assert.deepEqual(json.extensionsRequired,['EXT_meshopt_compression'])
  await MeshoptDecoder.ready
  const read=i=>{
    const v=json.bufferViews[i],e=v.extensions?.EXT_meshopt_compression
    if(!e)return body.slice(v.byteOffset,v.byteOffset+v.byteLength)
    const out=new Uint8Array(e.count*e.byteStride)
    MeshoptDecoder.decodeGltfBuffer(out,e.count,e.byteStride,body.subarray(e.byteOffset,e.byteOffset+e.byteLength),e.mode,e.filter)
    return out
  }
  new Float32Array(read(0).buffer).forEach((v,i)=>near(v,data[0][i],1e-5))
  new Float32Array(read(4).buffer).forEach((v,i)=>near(v,shape[i],1e-5))
  assert.deepEqual([...new Uint16Array(read(3).buffer,0,3)],[3,8,40])
  assert.deepEqual([...read(5)],[...data[5]])
  // The encoder may rotate a triangle, never reorder or flip it.
  const turn=(a,i)=>{const t=[a[i],a[i+1],a[i+2]],k=t.indexOf(Math.min(...t));return [...t.slice(k),...t.slice(0,k)].join()}
  const index=new Uint16Array(read(2).buffer)
  for(let i=0;i<index.length;i+=3)assert.equal(turn(index,i),turn(data[2],i))
})

test('soft lashes are wider and as much clearer around the same line',()=>{
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute([-1,0,0,1,0,0,-1,2,0,1,2,0],3))
  geometry.setAttribute('color',new T.Float32BufferAttribute([0,0,0,1,0,0,0,1,0,0,0,.5,0,0,0,.5],4))
  const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({name:'Articulated lashes'}))
  softFibers(new T.Group().add(mesh),2)
  assert.deepEqual([...geometry.attributes.position.array],[-2,0,0,2,0,0,-2,2,0,2,2,0])
  assert.deepEqual([0,1,2,3].map(i=>geometry.attributes.color.getW(i)),[.5,.5,.25,.25])
  assert.equal(mesh.material.transparent,true)
})

test('woven cloth keeps the weak highlight of the editor, other materials their own',()=>{
  const twill=new T.MeshStandardMaterial({color:'#0c0c0d',roughness:.97}),leather=twill.clone()
  twill.defines={...twill.defines,CLOTH_TEXTILE:1}
  const meshes=[{material:[twill,leather]},{material:twill}]
  dullCloth(meshes)
  assert.equal(meshes[0].material[0].specularIntensity,.32)
  assert.equal(meshes[0].material[0].roughness,.97)
  assert.equal(meshes[1].material,meshes[0].material[0])
  assert.equal(meshes[0].material[1],leather)
})

test('the file carries the editor lights, a close spot as bright as at the subject',()=>{
  const lamp=(light,x,y,z)=>{light.position.set(x,y,z);light.target.position.set(0,1,0);return light}
  const activeKey=lamp(new T.SpotLight('#ffffff',12),0,1,2);activeKey.shadow.intensity=.76
  const off=lamp(new T.DirectionalLight('#ffffff',0),1,2,3)
  const {lighting,environment,shadowStrength}=viewerLight({hemi:new T.HemisphereLight('#ffffff','#ffffff',.7),activeKey,activeFill:off,edge:off})
  assert.deepEqual(lighting.key,{enabled:true,color:'#ffffff',intensity:3,position:[0,0,2]})
  assert.equal(lighting.rim.enabled,false)
  assert.deepEqual([environment.intensity,shadowStrength],[.7,.76])
})
