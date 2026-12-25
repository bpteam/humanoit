import * as T from 'three'
import {performanceSettings} from '../head/performance.js'
import {neutralState} from '../rig/schema.js'
import {transientShapes} from '../rig/morphs.js'
import {gameRigProfiles} from '../rig/game.js'
import {withBakedHair} from '../hair-studio/bake.js'
import {physicsSettings} from '../epic/breasts.js'
import {fitTPose} from './pose.js'
import {bakeShape,hideCovered,shadeMouth,lowerArch,dull,dullCloth,sinkLining,dullFibers,wetEyes,simplified,splitFace,softFibers} from './geometry.js'
import {compressGlb} from './compress.js'
import {expressionTable,mouthCloseShape,restingShape} from './expressions.js'
import {sampleArms,finishCorrectives,extensionName} from './correctives.js'
import {strandMesh,shadeScalp} from './strands.js'
import {hairLight,viewerLight,lookExtension} from './light.js'
import {armCaps,liningWeights,hairSprings,breastSprings,clothSprings,bodyColliders,smoothWeights,springExtension} from './springs.js'

export const vrmTargets={
  desktop:{hair:{chains:24,joints:4,soft:true,strands:{}},cloth:{sectors:12},minTextureSize:4096,compress:true},
  mobile:{hair:{chains:10,joints:3,strands:{share:.25,limit:.0006,reach:.025}},cloth:{sectors:8},teeth:.05,ratio:.35,face:.5,textureSize:1024,compress:true}
}

const human=name=>name[0].toLowerCase()+name.slice(1)
const settled=(node,p)=>node.worldToLocal(p.clone()).toArray()

// The angle one full gaze shape turns the eye, read from its front vertex.
function gazeAngle(eye,name){
  const index=eye?.morphTargetDictionary?.[name]
  if(index===undefined)return 30
  const {position}=eye.geometry.attributes,delta=eye.geometry.morphAttributes.position[index]
  let front=0
  const box=new T.Box3().setFromBufferAttribute(position),center=box.getCenter(new T.Vector3())
  for(let i=1;i<position.count;i++)if(position.getZ(i)>position.getZ(front))front=i
  const radius=.5*(box.max.x-box.min.x)
  const d=new T.Vector3().fromBufferAttribute(delta,front).length()
  const angle=T.MathUtils.radToDeg(2*Math.asin(Math.min(1,d/(2*radius))))
  return Number.isFinite(center.x)&&angle>5?angle:30
}

// Landmarks sit on the bust span. The fold under each one gives the depth.
function breastShapes(b,m,cages){
  const [vertices]=b.contours.slice(2,3).map(c=>c.vertex)
  return [...vertices].flatMap(id=>{
    const apex=new T.Vector3().fromArray(m.positions,3*id),side=Math.sign(apex.x)
    const cage=cages?.find(c=>c.sign===side)
    let fold=apex.z
    for(let i=0;i<m.positions.length;i+=3){
      const dx=m.positions[i]-apex.x,dy=m.positions[i+1]-apex.y
      if(Math.abs(dx)<.015&&dy<-.05&&dy>-.09&&m.positions[i+2]>0)fold=Math.min(fold,m.positions[i+2])
    }
    if(apex.z-fold<.012)return []
    const depth=T.MathUtils.clamp(cage?.depth??apex.z-fold+.03,.035,.11)
    const height=cage?.height??.075
    return [{side,apex,root:new T.Vector3(.8*apex.x,apex.y+.25*height,apex.z-depth),width:1.25*height,height:1.3*height}]
  })
}

// World transforms of every joint in the strict T-pose, read from the editor's
// own fitted skeleton.
function tPose(ctx,neutral){
  const names=ctx.runtime.root.jointNames,ids=new Map(names.map((name,i)=>[name,i])),state={...neutral,pose:'t'}
  const evaluate=angles=>ctx.fitIdentity(false,{...state,angles},{bodyStateOnly:true})
  const fit=fitTPose(angles=>{
    const joints=evaluate(angles).joints.slice()
    return name=>joints.subarray(3*ids.get(name),3*ids.get(name)+3)
  })
  if(!(fit.degrees<3))throw Error('Could not fit the T-pose for this character.')
  const {joints,rotations}=evaluate(fit.angles)
  return new Map(names.map((name,i)=>[name,new T.Matrix4().compose(new T.Vector3().fromArray(joints,3*i),
    new T.Quaternion().fromArray(rotations,4*i).normalize(),new T.Vector3(1,1,1))]))
}
// The skin stays bound in the A-pose, where clothes fit best and lowered arms
// stay close to the bind. Only the resting joints move to the T-pose.
function restInTPose(bones,caps,pose,sources,lift){
  for(const bone of bones){
    const target=pose.get(sources.get(bone))
    target.elements[13]+=lift
    bone.parent.updateWorldMatrix(true,false)
    bone.parent.matrixWorld.clone().invert().multiply(target).decompose(bone.position,bone.quaternion,bone.scale)
    bone.scale.set(1,1,1)
    bone.updateMatrixWorld(true)
  }
  for(const {node,upper,base} of caps){
    node.position.copy(upper.position)
    node.quaternion.copy(base)
    node.updateMatrixWorld(true)
  }
}

export async function vrmBytes(ctx,name,target='desktop',progress=async()=>{}){
  if(ctx.s.engine!=='epic')throw Error('Choose an editable character for VRM export.')
  const budget=vrmTargets[target]
  if(!budget)throw Error('Unknown VRM target.')
  const {glb}=await import('../studio/rig-export.js')
  const project=ctx.snapshot(),state=neutralState(project)
  let strands
  try{
    await progress('Fitting the T-pose…')
    const pose=tPose(ctx,state)
    const m=ctx.fitIdentity(false,state),b=ctx.runtime.root
    const shapes=await transientShapes(b.head,performanceSettings(state),(i,n)=>progress('Fitting expressions · '+i+' / '+n))
    shapes.push(mouthCloseShape(b.head,performanceSettings(state)))
    const resting=restingShape(b.head,performanceSettings(state),project.head.rawExpression,project.head.expression,shapes)
    if(resting)shapes.push(resting)
    // Phones get brows and stubble as texture. Lashes stay geometry.
    if(target==='mobile'&&state.look.faceFidelity===true&&state.look.fiberOutput!=='none')state.look.fiberOutput='bake'
    ctx.stage.update(m,{...state.look,shade:'studio'},false)
    const apexes=breastShapes(b,m,m.rest?.breastCages),physics=physicsSettings(state.detail?.breasts?.physics)
    let bones,physicsBlock,gaze,correctives
    const constraints=[]
    // Runs on the finished game skeleton, just before the file is written.
    async function prepare(out,assembly){
      await progress('Building springs…')
      delete assembly.writeFaceSkin
      const info=out.userData.ultrahuman
      info.limitations=info.limitations.filter(text=>text!=='No independent Mouth Close pose')
      out.updateMatrixWorld(true)
      const {root,skeleton}=assembly
      const bone=name=>skeleton.bones.find(b=>b.name===name)
      bones=skeleton.bones.slice()
      const {names}=gameRigProfiles.godot,source=new Map(Object.entries(names).map(([from,to])=>[to,from]))
      const sources=new Map(bones.map(b=>[b,source.get(b.name)]))
      const body=out.getObjectByName('Fitted body'),studio=ctx.stage.figure.studio
      out.traverse(mesh=>{if(mesh.isSkinnedMesh&&mesh.userData.ultrahumanGarment)smoothWeights(mesh)})
      const worn=[]
      out.traverse(mesh=>{if(mesh.isSkinnedMesh&&mesh.userData.ultrahumanGarment)worn.push(mesh)})
      const colliders=bodyColliders(body.geometry,bones,bone)
      const springs=clothSprings(out,body.geometry,bone,budget.cloth,constraints)
      springs.push(...breastSprings(out,bone('UpperChest'),apexes,physics))
      const caps=armCaps(out,bone,pose,sources)
      for(const {node,lower} of caps)constraints.push({node,source:lower,aim:'PositiveX'})
      for(const mesh of worn)liningWeights(mesh)
      // After the springs: they change the skin weights these shapes correct.
      correctives=await sampleArms({ctx,state,resting:project.pose==='relaxed'?project:null,body,garments:worn,sources,caps,progress})
      const hair=out.getObjectByName('Baked hair cards')
      if(hair&&studio?.locks){
        const {cards,clusters,rig}=studio.locks
        const matrix=new T.Matrix4().copy(ctx.stage.figure.group.matrixWorld).invert().multiply(studio.root.parent.matrixWorld)
        if(budget.hair.strands){
          await progress('Building hair strands…')
          strands=strandMesh(studio,state.look,{...budget.hair.strands,lights:hairLight(ctx.stage.light)})
          shadeScalp(body,strands.scalp,matrix)
        }
        springs.push(...hairSprings(out,bone('Head'),body.geometry,cards,{centers:rig.frames.centers,matrix},clusters.groups,state.look.groom,budget.hair,strands))
      }
      root.updateMatrixWorld(true)
      const eye=out.getObjectByName('Left eye')
      const eyes=['Left eye','Right eye'].map(n=>out.getObjectByName(n)).filter(Boolean)
        .map(e=>new T.Box3().setFromBufferAttribute(e.geometry.attributes.position).getCenter(new T.Vector3()))
      const head=bone('Head'),center=eyes.length?eyes.reduce((a,p)=>a.add(p)).divideScalar(eyes.length):head.getWorldPosition(new T.Vector3())
      const map=shape=>({inputMaxValue:gazeAngle(eye,shape),outputScale:1})
      gaze={type:'expression',offsetFromHeadBone:settled(head,center),rangeMapHorizontalInner:map('eyeLookInLeft'),
        rangeMapHorizontalOuter:map('eyeLookOutLeft'),rangeMapVerticalDown:map('eyeLookDownLeft'),rangeMapVerticalUp:map('eyeLookUpLeft')}
      const {body:torso,face}=splitFace(body)??{body},garments=[]
      out.traverse(o=>{if(o.isSkinnedMesh&&o.userData.ultrahumanGarment)garments.push(o)})
      hideCovered(torso,garments,{face})
      const teeth=out.getObjectByName('Teeth')
      // Both arches move rigidly, so no expression depends on their density.
      if(teeth&&budget.teeth)teeth.geometry=await simplified(teeth.geometry,budget.teeth,.02)
      if(teeth){
        shadeMouth(teeth)
        lowerArch(teeth)
        teeth.material=dull(teeth.material,.08)
      }
      dullCloth(garments)
      dullFibers(out)
      wetEyes(['Left eye','Right eye'].map(n=>out.getObjectByName(n)).filter(o=>o?.isMesh))
      softFibers(out)
      if(budget.ratio){
        out.traverse(o=>{
          // Refraction costs a second pass over the scene in every frame.
          for(const mat of [o.material??[]].flat())if(mat.transmission)mat.transmission=0
        })
        const hands=new Set(bones.flatMap((b,i)=>/Hand|Thumb|Index|Middle|Ring|Little/.test(b.name)?i:[]))
        torso.geometry=await simplified(torso.geometry,budget.ratio,.01,false,hands)
        for(const mesh of garments){
          sinkLining(mesh)
          // Jewelry is small and thin: a chain breaks up long before it saves much.
          const small=mesh.geometry.index.count<30000
          mesh.geometry=await simplified(mesh.geometry,small?.8:budget.ratio,small?.0001:.0004,true)
        }
        // Lids and lips must still close, so the face keeps a tight tolerance.
        if(face)face.geometry=await simplified(face.geometry,budget.face,.002)
        out.getObjectByName('Peach fuzz')?.removeFromParent()
      }
      finishCorrectives([torso,face,...garments].filter(Boolean))
      if(resting)out.traverse(mesh=>bakeShape(mesh,resting.name))
      physicsBlock=springExtension(springs,colliders)
      // VRM characters stand on zero. Shoe soles reach slightly below the feet.
      let floor=Infinity
      out.traverse(o=>{if(o.isSkinnedMesh)floor=Math.min(floor,new T.Box3().setFromBufferAttribute(o.geometry.attributes.position).min.y)})
      restInTPose(bones,caps,pose,sources,-floor)
    }
    const plugin=writer=>({afterParse(){
      const {json}=writer,index=node=>writer.nodeMap.get(node)
      delete json.asset.copyright
      json.extensions={...json.extensions,
        VRMC_vrm:{specVersion:'1.0',
          meta:{name:state.name||name,version:'1',authors:['Humanoit'],licenseUrl:'https://vrm.dev/licenses/1.0/'},
          humanoid:{humanBones:Object.fromEntries(bones.map(bone=>[human(bone.name),{node:index(bone)}]))},
          expressions:expressionTable(json,correctives.drivers.flatMap(d=>d.poses.map(p=>p.expression))),lookAt:gaze},
        [extensionName]:correctives,
        VRMC_springBone:physicsBlock(index),
        [lookExtension]:{version:1,presentation:{render:viewerLight(ctx.stage.light)}}}
      for(const {node,source,weight,aim} of constraints){
        const definition=json.nodes[index(node)]
        definition.extensions={...definition.extensions,VRMC_node_constraint:{specVersion:'1.0',constraint:aim?{aim:{source:index(source),aimAxis:aim,weight:1}}:{rotation:{source:index(source),weight}}}}
        writer.extensionsUsed.VRMC_node_constraint=true
      }
      writer.extensionsUsed[lookExtension]=writer.extensionsUsed[extensionName]=writer.extensionsUsed.VRMC_vrm=writer.extensionsUsed.VRMC_springBone=true
    }})
    const bytes=await withBakedHair(ctx,()=>glb(ctx.stage,name,Math.min(Math.max(ctx.resolution||2048,budget.minTextureSize??0),budget.textureSize??Infinity),
      {state,shapes,reflections:true,game:{profile:'godot'},prepare,plugin,progress}))
    if(!budget.compress)return bytes
    await progress('Compressing…')
    return await compressGlb(bytes)
  }finally{strands?.mesh.dispose();ctx.draw();ctx.repaint()}
}

export async function exportVrm(ctx,target='desktop',save){
  const {download,slug}=await import('../app/ui.js')
  let last=0
  const progress=async label=>{
    ctx.dom.busy.textContent=label
    if(performance.now()-last>65){await new Promise(resolve=>setTimeout(resolve,8));last=performance.now()}
  }
  const name=slug(ctx.s.name),inspecting=ctx.model?.head?.inspectTeeth||ctx.drawnDentalPose
  const restoreGroom=ctx.groomInspection?.suspend()
  const run=()=>vrmBytes(ctx,name,target,progress)
  const still=()=>ctx.eyes?ctx.eyes.still(run):run()
  try{
    if(inspecting){ctx.suspendDental=true;ctx.draw()}
    const bytes=await (ctx.motion?ctx.motion.still(still):still())
    return await (save??download)(bytes,name+(target==='mobile'?'-mobile':'')+'.vrm','model/gltf-binary')
  }finally{
    restoreGroom?.()
    if(inspecting){ctx.suspendDental=false;ctx.draw();ctx.repaint()}
  }
}
