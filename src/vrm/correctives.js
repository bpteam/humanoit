import * as T from 'three'
import {fitDirections} from './pose.js'
import {capTurn,liningRows,liningShape,smoothShape} from './springs.js'

// The editor reshapes shoulders and chest for every arm pose with helper
// joints. A VRM humanoid has none, so each arm direction below stores the
// remaining difference as an expression. Left arm: x out, y up, z forward.
export const armPoses={
  Down:[.15,-1,.03],
  Side:[.87,-.5,0],
  Level:[1,0,0],
  Front:[.2,-.6,.75],
  Across:[-.2,-.7,.65]
}
export const extensionName='HUMANOIT_pose_correctives'
const sides=[['left','_l',1],['right','_r',-1]]
const expression=(side,id)=>side+'Arm'+id
const noise=2e-5

function positions(object,matrix,map){
  const a=object.geometry.attributes.position,n=map?.length??a.count,out=new Float32Array(3*n),p=new T.Vector3()
  for(let i=0;i<n;i++)p.fromBufferAttribute(a,map?map[i]:i).applyMatrix4(matrix).toArray(out,3*i)
  return out
}
function furthest(a,b){
  let d=0
  for(let i=0;i<a.length;i++)d=Math.max(d,Math.abs(a[i]-b[i]))
  return d
}

// Undo the exported four-weight skin on a posed surface. What is left is the
// shape to add in the bind pose, before that same skin moves it.
export function unskinned(geometry,posed,moves){
  const {position,skinIndex,skinWeight}=geometry.attributes
  const delta=new Float32Array(posed.length),m=new T.Matrix4(),p=new T.Vector3(),q=new T.Vector3()
  for(let i=0;i<position.count;i++){
    m.elements.fill(0)
    for(let j=0;j<4;j++){
      const w=skinWeight.array[4*i+j]
      if(w)for(let k=0;k<16;k++)m.elements[k]+=w*moves[skinIndex.array[4*i+j]].elements[k]
    }
    p.fromArray(posed,3*i).applyMatrix4(m.invert())
    p.sub(q.fromBufferAttribute(position,i))
    if(p.length()>noise)p.toArray(delta,3*i)
  }
  return delta
}

// Reads every pose from the live figure, clothes included, and restores it.
// The shapes travel as vertex attributes until all geometry work is done.
export async function sampleArms({ctx,state,resting,body,garments,sources,caps=[],progress}){
  const {stage}=ctx,{figure}=stage,root=ctx.runtime.root,names=root.jointNames,ids=new Map(names.map((n,i)=>[n,i]))
  const evaluate=(angles,bodyStateOnly)=>ctx.fitIdentity(false,{...state,angles},{bodyStateOnly})
  const joint=(m,name)=>new T.Vector3().fromArray(m.joints,3*ids.get(name))
  const show=angles=>stage.update(evaluate(angles,false),{...state.look,shade:'studio'},false)
  const identity=new T.Matrix4()
  const local=o=>{
    figure.group.updateMatrixWorld(true)
    return figure.group.matrixWorld.clone().invert().multiply(o.matrixWorld)
  }
  show({})
  // Match clothes by their surface. Names are editable and can repeat.
  const objects=[]
  figure.group.traverseVisible(o=>{if(o.isMesh&&o!==figure.mesh)objects.push(o)})
  const parts=[{mesh:body,read:()=>positions(figure,identity,root.baseIndex)}]
  for(const mesh of garments){
    const rest=mesh.geometry.attributes.position.array
    const source=objects.find(o=>o.geometry.attributes.position?.count===rest.length/3&&furthest(positions(o,local(o)),rest)<1e-4)
    if(source)parts.push({mesh,lining:liningRows(mesh),read:()=>positions(source,local(source))})
    else console.warn('No pose correctives for '+mesh.name)
  }
  const off=furthest(parts[0].read(),body.geometry.attributes.position.array)
  if(off>1e-4)throw Error('The body moved while its pose shapes were read.')
  // Spring bones move with the body joint they hang from.
  for(const part of parts){
    part.mesh.skeleton.bones[0].updateWorldMatrix(true,false)
    part.bones=part.mesh.skeleton.bones.map(bone=>{
      const cap=caps.find(c=>c.node===bone)
      if(cap)return {cap,k:ids.get(sources.get(cap.upper)),bind:bone.matrixWorld.clone().invert()}
      let owner=bone
      while(owner&&!ids.has(sources.get(owner)))owner=owner.parent
      if(!owner)throw Error('No body joint for “'+bone.name+'”.')
      return {k:ids.get(sources.get(owner)),bind:owner.matrixWorld.clone().invert()}
    })
  }
  // How the character lets its arms hang, as saved. A viewer that lowers the
  // T-pose by a fixed angle spreads them or presses them into the hips.
  // Every evaluation reuses the same buffer.
  const hanging={joints:ctx.fitIdentity(false,{...state,pose:'relaxed',angles:resting?.angles??{}},{bodyStateOnly:true}).joints.slice()}
  const relaxed={}
  const drivers=[]
  let done=0
  for(const [side,suffix,sign] of sides){
    const upper='upperarm'+suffix,lower='lowerarm'+suffix
    for(const [bone,from,to] of [['Shoulder','clavicle'+suffix,upper],['UpperArm',upper,lower],['LowerArm',lower,'hand'+suffix]])
      relaxed[side+bone]=joint(hanging,to).sub(joint(hanging,from)).normalize().toArray()
    const direction=m=>joint(m,lower).sub(joint(m,upper)).normalize().toArray()
    const driver={bone:side+'UpperArm',rest:direction(evaluate({},true)),poses:[]}
    for(const [id,[x,y,z]] of Object.entries(armPoses)){
      await progress('Fitting shoulders · '+(++done)+' / '+2*Object.keys(armPoses).length)
      const dir=id==='Down'?relaxed[side+'UpperArm']:new T.Vector3(sign*x,y,z).normalize().toArray()
      const {angles,degrees}=fitDirections(a=>{
        const joints=evaluate(a,true).joints.slice()
        return name=>joints.subarray(3*ids.get(name),3*ids.get(name)+3)
      },[...id==='Down'?[[{joint:'clavicle'+suffix,to:upper,dir:relaxed[side+'Shoulder']}]]:[],[{joint:upper,to:lower,dir}]],{passes:6})
      if(!(degrees<3))throw Error('Could not pose the '+side+' arm for “'+id+'”.')
      const m=evaluate(angles,false)
      const turn=k=>new T.Quaternion().fromArray(m.rotations,4*k).normalize()
      const aimed=cap=>{
        const shoulder=turn(ids.get(sources.get(cap.shoulder)))
        const dir=joint(m,sources.get(cap.lower)).sub(joint(m,sources.get(cap.upper))).applyQuaternion(shoulder.clone().invert()).normalize()
        return shoulder.multiply(capTurn(cap,dir))
      }
      const move=({k,bind,cap})=>new T.Matrix4().compose(new T.Vector3().fromArray(m.joints,3*k),cap?aimed(cap):turn(k),new T.Vector3(1,1,1)).multiply(bind)
      driver.poses.push({expression:expression(side,id),direction:direction(m)})
      stage.update(m,{...state.look,shade:'studio'},false)
      for(const {mesh,read,bones,lining} of parts){
        const exact=unskinned(mesh.geometry,read(),bones.map(move))
        const delta=mesh===body?exact:liningShape(smoothShape(mesh.geometry,exact),lining)
        if(delta.some(Boolean))mesh.geometry.setAttribute(attribute(expression(side,id)),new T.BufferAttribute(delta,3))
      }
    }
    drivers.push(driver)
  }
  show({})
  return {specVersion:'1.0',drivers,relaxed}
}
const prefix='_pose_',attribute=name=>prefix+name

// The face mesh reaches down to the collarbones, so it needs the shapes too.
export function finishCorrectives(meshes){
  for(const mesh of meshes){
    const {geometry}=mesh,targets=[]
    for(const name of Object.keys(geometry.attributes)){
      if(!name.startsWith(prefix))continue
      const a=geometry.attributes[name]
      geometry.deleteAttribute(name)
      a.name=name.slice(prefix.length)
      if(a.array.some(Boolean))targets.push(a)
    }
    if(!targets.length)continue
    const {position=[],normal}=geometry.morphAttributes
    geometry.morphAttributes.position=[...position,...targets]
    // Every target needs a normal once one of them has it.
    if(normal)geometry.morphAttributes.normal=[...normal,...targets.map(a=>
      Object.assign(new T.BufferAttribute(new Float32Array(a.array.length),3),{name:a.name}))]
    geometry.morphTargetsRelative=true
    mesh.updateMorphTargets()
  }
}
