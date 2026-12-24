import {expressionNames} from '../character/expressions.js'
import {poseRaw} from '../rig/pose-review.js'

// Saved projects fix the order of their 51 shapes, so the last ARKit shape
// exists only in the VRM file.
export const arkitNames=[...expressionNames,'mouthClose']

// Raw controls that fit the bite and the lips to a face, not a mood. Without
// them the arches sit too high: the upper teeth hide, the lower ones stick out.
export const restingFace=raw=>Object.fromEntries(Object.entries(raw??{}).filter(([key])=>
  /^(CTRL_expressions\.)?(teeth|mouthLipsThi)/.test(key)&&raw[key]))
export function restingShape(head,settings,raw){
  const fit=restingFace(raw)
  if(!Object.keys(fit).length)return null
  const pose=head.previewPose(settings),rest=pose(poseRaw(head.rawControls,{})).slice()
  const names=Object.fromEntries(Object.entries(fit).map(([key,v])=>[key.replace('CTRL_expressions.',''),v]))
  const delta=pose(poseRaw(head.rawControls,names)).slice()
  for(let i=0;i<delta.length;i++)delta[i]=Math.abs(delta[i]-rest[i])<1e-6?0:delta[i]-rest[i]
  return {name:'restingFit',delta}
}

// ARKit closes the lips on top of an open jaw: jawOpen and mouthClose at equal
// weights give a lowered jaw with sealed lips. Alone, the shape has no meaning.
export function mouthCloseShape(head,settings){
  const pose=head.previewPose(settings),jaw={jawOpen:1}
  const lips=Object.fromEntries(['UL','UR','DL','DR'].map(side=>['mouthLipsTogether'+side,1]))
  const open=pose(poseRaw(head.rawControls,jaw)).slice()
  const delta=pose(poseRaw(head.rawControls,{...jaw,...lips})).slice()
  for(let i=0;i<delta.length;i++){
    const d=delta[i]-open[i]
    // Below one micrometre is solver noise, as in the other shapes.
    delta[i]=Math.abs(d)<1e-6?0:d
  }
  return {name:'mouthClose',delta}
}

const both=(name,w)=>({[name+'Left']:w,[name+'Right']:w})
export const presets={
  happy:{...both('mouthSmile',.8),...both('cheekSquint',.55),...both('eyeSquint',.3)},
  angry:{...both('browDown',1),...both('eyeSquint',.35),...both('noseSneer',.4),...both('mouthFrown',.35),...both('mouthPress',.3)},
  sad:{browInnerUp:1,...both('mouthFrown',.7),mouthShrugLower:.35},
  relaxed:{...both('mouthSmile',.35),...both('eyeSquint',.4)},
  surprised:{browInnerUp:.8,...both('browOuterUp',.9),...both('eyeWide',.8),jawOpen:.35},
  // The jaw alone bares the lower teeth. Lowering the lip too shows the gums.
  aa:{jawOpen:.5,...both('mouthUpperUp',.3)},
  ih:{jawOpen:.2,...both('mouthStretch',.2),...both('mouthLowerDown',.1),...both('mouthUpperUp',.25),...both('mouthSmile',.15)},
  ou:{jawOpen:.06,mouthFunnel:.12,mouthPucker:.95},
  ee:{jawOpen:.18,...both('mouthStretch',.2),...both('mouthSmile',.4),...both('mouthLowerDown',.1),...both('mouthUpperUp',.3)},
  oh:{jawOpen:.4,mouthFunnel:.35,mouthPucker:.45},
  blink:both('eyeBlink',1),
  blinkLeft:{eyeBlinkLeft:1},
  blinkRight:{eyeBlinkRight:1},
  lookUp:both('eyeLookUp',1),
  lookDown:both('eyeLookDown',1),
  lookLeft:{eyeLookOutLeft:1,eyeLookInRight:1},
  lookRight:{eyeLookInLeft:1,eyeLookOutRight:1}
}

// Shapes keep their target order in every mesh, but read the written names so
// a mesh with fewer targets never receives a wrong index.
export function expressionTable(json,extra=[]){
  const targets=new Map()
  json.nodes.forEach((node,i)=>{
    const names=node.mesh==null?null:json.meshes[node.mesh].extras?.targetNames
    names?.forEach((name,index)=>{
      if(!targets.has(name))targets.set(name,[])
      targets.get(name).push({node:i,index})
    })
  })
  const expression=recipe=>({isBinary:false,overrideBlink:'none',overrideLookAt:'none',overrideMouth:'none',
    morphTargetBinds:Object.entries(recipe).flatMap(([name,weight])=>(targets.get(name)??[]).map(t=>({...t,weight})))})
  const table=recipes=>Object.fromEntries(Object.entries(recipes).map(([id,recipe])=>[id,expression(recipe)]))
  // Face trackers address the 52 ARKit shapes by their original names.
  return {preset:table(presets),custom:table(Object.fromEntries([...arkitNames,...extra].map(name=>[name,{[name]:1}])))}
}
