import {expressionNames} from '../character/expressions.js'
import {poseRaw} from '../rig/pose-review.js'

// Saved projects fix the order of their 51 shapes, so the last ARKit shape
// exists only in the VRM file.
export const arkitNames=[...expressionNames,'mouthClose']

// Raw controls that fit the bite and the lips to a face, not a mood. Without
// them the arches sit too high: the upper teeth hide, the lower ones stick out.
export const restingFace=raw=>Object.fromEntries(Object.entries(raw??{}).filter(([key])=>
  /^(CTRL_expressions\.)?(teeth|mouthLipsThi)/.test(key)&&raw[key]))
// Viewers start from a blank face. A project that smiles keeps a trace of it,
// mild enough for speech and blinks on top.
const softSmile=.35
const smileOf=(expression,side)=>Math.min(softSmile,Math.max(0,expression?.smile??0,expression?.['smile'+side]??0))
const smileControls=(side,v)=>({['mouthCornerPull'+side]:v,['eyeCheekRaise'+side]:.24*v,['mouthDimple'+side]:.12*v})
export function restingShape(head,settings,raw,expression,shapes=[]){
  const fit=Object.fromEntries(Object.entries(restingFace(raw)).map(([key,v])=>[key.replace('CTRL_expressions.',''),v]))
  const smiles=[['L','Left'],['R','Right']].map(([side,name])=>({name,controls:smileControls(side,smileOf(expression,side))}))
    .filter(({controls})=>Object.values(controls).some(Boolean))
  if(!Object.keys(fit).length&&!smiles.length)return null
  const pose=head.previewPose(settings),rest=pose(poseRaw(head.rawControls,{})).slice()
  const change=controls=>{
    const delta=pose(poseRaw(head.rawControls,controls)).slice()
    for(let i=0;i<delta.length;i++)delta[i]=Math.abs(delta[i]-rest[i])<1e-6?0:delta[i]-rest[i]
    return delta
  }
  // A full smile then ends where it did before. Frowns and rounded lips let go
  // of it: stretched corners would push the lips into the teeth.
  for(const {name,controls} of smiles){
    const smile=change(controls)
    for(const shape of shapes)if(['mouthSmile'+name,'mouthFrown'+name,'mouthPucker'].includes(shape.name))
      shape.delta=shape.delta.map((v,i)=>v-smile[i])
  }
  return {name:'restingFit',delta:change(Object.assign({},fit,...smiles.map(s=>s.controls)))}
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
  // Fitted to drawn expressions of this kind of face, point by point, with the
  // lips within about a millimetre. Lifting the lip further bares the gums.
  happy:{...both('mouthSmile',.74),...both('mouthDimple',.18),...both('mouthStretch',.12),...both('mouthUpperUp',.25),...both('cheekSquint',.5),...both('eyeSquint',.38)},
  angry:{...both('browDown',1),...both('eyeSquint',.55),...both('noseSneer',.35),...both('mouthPress',.4),...both('mouthFrown',.25),mouthShrugLower:.35},
  sad:{browInnerUp:.95,...both('browDown',.25),...both('mouthFrown',.45),...both('eyeBlink',.22),...both('eyeSquint',.15),mouthPucker:.12,mouthShrugLower:.15},
  relaxed:{...both('mouthSmile',.35),...both('eyeSquint',.3),...both('cheekSquint',.15)},
  surprised:{browInnerUp:.65,...both('browOuterUp',.8),...both('eyeWide',.5),jawOpen:.42,mouthPucker:.25,mouthFunnel:.08},
  aa:{jawOpen:.62,mouthFunnel:.22,...both('mouthUpperUp',.13),...both('mouthSmile',.08),mouthPucker:.06},
  ih:{jawOpen:.2,...both('mouthStretch',.28),mouthFunnel:.15,mouthPucker:.2,...both('mouthUpperUp',.08),...both('mouthLowerDown',.05)},
  ou:{jawOpen:.22,mouthFunnel:.6,mouthPucker:.85,mouthClose:.12},
  ee:{jawOpen:.17,...both('mouthStretch',.22),...both('mouthSmile',.2),...both('mouthUpperUp',.12),mouthFunnel:.15,...both('mouthLowerDown',.08)},
  oh:{jawOpen:.48,mouthFunnel:.45,mouthPucker:.7,mouthClose:.12},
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
