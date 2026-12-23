import {Quaternion,Vector3} from 'three'
import {clamp,smooth} from '../math/mesh.js'
import {lowerLeg} from './lower-leg.js'
import {coverField} from './lower-leg-anatomy.js'
import {insertionSteps} from './lower-leg-contours.js'
import {heelInsertion,legCover} from './leg-cover.js'
import {calfLayers} from './calf-layers.js'
import {muscleDrive} from './calf-fibres.js'
import {calfSurface} from './calf-surface.js'
import {achillesSurface} from './calf-achilles.js'
import {registerLeg} from './leg-registration.js'

const tau=2*Math.PI
const mix=(a,b,w)=>a+(b-a)*w

// The frame is measured from the fitted joint, not the object's origin.
// All points on one bone use exactly one rigid transform, even at the ankle.
function pivots(leg,rest,bindings){
  const ids=new Map(),{calf,thigh,foot}=leg.ids
  function add(key,index,pivot=index){
    const anchor=new Vector3().fromArray(rest.joints,3*pivot)
    const inv=new Quaternion().fromArray(rest.rotations,4*index).invert()
    const q=new Quaternion(),shift=new Vector3()
    ids.set(key,{q,shift,update(frame){
      if(key==='patella')q.slerpQuaternions(ids.get('calf').q,ids.get('thigh').q,.48)
      else q.fromArray(frame.rotations,4*index).multiply(inv)
      shift.copy(anchor).applyQuaternion(q).negate()
      shift.x+=frame.joints[3*pivot]
      shift.y+=frame.joints[3*pivot+1]
      shift.z+=frame.joints[3*pivot+2]
    }})
  }
  add('calf',calf,foot);add('thigh',thigh,calf)
  add('foot',foot);add('patella',calf,calf)
  for(const {bone} of bindings)if(typeof bone==='number'&&!ids.has(bone))add(bone,bone)
  return {ids,update(frame){for(const p of ids.values())p.update(frame)}}
}

// A continuous polar field on the actual posed skin. Interpolate angular
// samples across the seam and adjacent sections along the tibia.
function distance(rows,t,x,z){
  const y=clamp(100*t,0,98),j=Math.min(97,Math.floor(y))
  const a=rows[j].cover,b=rows[j+1].cover,n=a.length
  const u=(Math.atan2(z,x)/tau+1)*n,k=Math.floor(u),i=k%n,l=(k+1)%n
  const d=mix(mix(a[i],a[l],u-k),mix(b[i],b[l],u-k),y-j)
  return Number.isFinite(d)?d:0
}

// Bind the whole atlas once per shape. A deep point follows the skeleton;
// superficial tissue also follows a change of skin cover, including contact.
// These visual drivers are not measured forces or clinical thicknesses.
export function bindLegAtlas(body,side,rest,atlas){
  if(!atlas||!rest?.rotations)return
  const index=side==='right'?1:0,leg=lowerLeg(body,rest,index)
  if(!leg?.heel)return
  const {section,basis}=leg
  const map=[]
  for(let i=0;i<body.anchor.length;i+=3)if(body.anchor[i]*(index?-1:1)>0&&body.anchor[i+1]<.67)map.push(i/3)
  const bindings=registerLeg(atlas,body,leg,rest,side)
  const interior=leg.envelope(rest,basis)
  const cover=legCover(body,{...rest,positions:interior},map)
  cover.seat(bindings)
  // Digit tendons use the posed phalanges. Retain source order for selection.
  const ordered=bindings.slice().sort((a,b)=>Number(!a.bone)-Number(!b.bone))
  for(const link of ordered)link.follow=cover.couple(link)
  cover.dispose()
  const seatHeel=heelInsertion(bindings)
  const motion=pivots(leg,rest,bindings)
  const rows=[]
  for(let i=-insertionSteps;i<=98;i++)rows[i]={section:section(i/100)}
  const field=coverField(body,new Map(Array.from({length:99+insertionSteps},(_,i)=>[i-insertionSteps,rows[i-insertionSteps]])),index)
  field(interior,basis)
  const solve=calfLayers(bindings,basis,rows,distance)
  const shells=[]
  if(solve){
    // Solve from superficial to deep, then lay the exposed tendon over
    // soleus. This order must not depend on the source's selection order.
    const find=id=>bindings.find(b=>b.part.id===id)
    const bones=['tibia','fibula'].map(id=>find(id).part)
    function install(id,shell){
      find(id).shell=shell
      shells.push(shell)
      return shell.output
    }
    const heads=['medial','lateral'].map(id=>install(id,calfSurface(find(id).part,!!index,bones)))
    install('soleus',calfSurface(find('soleus').part,!!index,bones,heads))
    const cord=achillesSurface(bindings,!!index,basis,map,cover.faces)
    if(cord)install('achilles',cord)
  }
  const buffer=new Vector3(),tmp=new Vector3()
  for(const link of bindings){
    const {bind,part,local,bone}=link
    if(bone)continue
    const data=link.samples=new Float32Array(bind.length/3*7)
    const top=['medial','lateral','plantaris','popliteus'].includes(part.id)
    for(let i=0,j=0;i<bind.length;i+=3,j+=7){
      const t=local[i+1]/basis.length,[cx,cz]=section(t)
      const x=local[i]-cx,z=local[i+2]-cz,r=Math.max(.0001,Math.hypot(x,z))
      const skin=distance(rows,t,x,z)
      data[j]=t;data[j+1]=x/r;data[j+2]=z/r;data[j+3]=r
      data[j+4]=skin
      data[j+5]=smooth(.14,-.055,t)
      data[j+6]=top?smooth(.845,1.036,t):0
    }
  }
  const foot=motion.ids.get('foot'),thigh=motion.ids.get('thigh'),calf=motion.ids.get('calf')
  // During deep flexion the back of the leg is pressed into the thigh.
  // Read the first skin hit in the new position, after material transport.
  // A rest-space sample alone can be pulled across the closing fold.
  function contain(p,space,bend){
    const {ankle,length,out,up,front}=space
    for(let k=0;k<p.length;k+=3){
      tmp.fromArray(p,k).sub(ankle)
      const t=tmp.dot(up)/length
      if(t<.15||t>.96)continue
      // As the knee closes, a single ray can miss the near side of the
      // fold and hit the thigh. Fade into a posterior wrap at the joint.
      const row=rows[Math.round(100*t)]
      const wrap=smooth(.65,.79,t)*smooth(.97,.90,t)*bend
      const back=-tmp.dot(front),limit=row.section[3]*.157
      if(wrap>0&&back>limit){
        const offset=wrap*((back-limit)-.003*(1-Math.exp(-(back-limit)/.003)))
        tmp.addScaledVector(front,offset)
        buffer.fromArray(p,k).addScaledVector(front,offset).toArray(p,k)
      }
      const x=tmp.dot(out)-row.section[0],z=tmp.dot(front)-row.section[1]
      const radius=Math.sqrt(x*x+z*z),skin=distance(rows,t,x,z)
      if(skin<.004||radius<skin-.0045)continue
      const d=(skin-.0024-.0021*Math.exp((skin-.0045-radius)/.0021))/radius-1
      buffer.fromArray(p,k).addScaledVector(out,d*x).addScaledVector(front,d*z).toArray(p,k)
    }
  }
  function update(frame){
    const sample=leg.sample(frame,frame.dynamics?.loads??frame.footLoads)
    const {space,support,delta}=sample
    const state=frame.calfMotion?.[index],drive=state?.drive??sample.drive
    const {up,out,front}=space
    motion.update(frame)
    // Roll around the distal femoral condyles rather than a zero-radius hinge.
    const angle=clamp(space.flexion-basis.flexion,0,Math.PI)
    const deep=smooth(1.78,2.61,angle)
    const radius=(.058-.023*deep)*basis.length
    const turn=tmp.copy(basis.up).applyQuaternion(thigh.q)
    const roll=radius*Math.sin(angle*.5)
    // Include a small glide across the plateau as the knee unlocks.
    // The glide returns to zero as the posterior roll takes over.
    const glide=.09*radius*Math.sin(angle)*smooth(1.4,.45,angle)
    thigh.shift.addScaledVector(up,radius+glide).addScaledVector(turn,-radius)
      .addScaledVector(front,-roll*1.88).addScaledVector(out,.011*basis.length*deep)
    motion.ids.get('patella').shift.addScaledVector(up,radius*(1-Math.cos(angle))*.29)
      .addScaledVector(out,.013*basis.length*deep)
    const skinPoints=leg.envelope(frame,space)
    field(skinPoints,space)
    for(const {part,bind,bone,samples,follow} of ordered){
      const {positions:p,key}=part,rig=bone?motion.ids.get(bone):calf
      const activity=part.activation=muscleDrive(drive,key,part.layer)
      if(part.id==='achilles')part.support=support
      if(key==='gastro'&&part.layer)part.excursion=1000*delta[part.layer]
      let minimum=Infinity
      for(let i=0,j=0;i<bind.length;i+=3,j+=7){
        buffer.fromArray(bind,i).applyQuaternion(rig.q).add(rig.shift)
        if(!bone){
          const t=samples[j],a=samples[j+1],b=samples[j+2],r=samples[j+3]
          const neutral=samples[j+4],distal=samples[j+5],proximal=samples[j+6]
          if(distal>0)buffer.lerp(tmp.fromArray(bind,i).applyQuaternion(foot.q).add(foot.shift),distal)
          if(proximal>0)buffer.lerp(tmp.fromArray(bind,i).applyQuaternion(thigh.q).add(thigh.shift),proximal)
          if(t>.04&&t<.98&&neutral>.002){
            const skin=distance(rows,t,a,b)
            const ramp=smooth(.04,.21,t)*smooth(.98,.855,t)
            const outer=clamp(r/neutral,0,1)
            const follow=(skin-neutral)*outer*outer
            const bulge=activity*r*.054*outer
            const dr=ramp*(follow+bulge)
            const change=skin>.003?Math.min(dr,Math.max(-.014,skin-r-.001)*ramp):0
            buffer.addScaledVector(out,change*a).addScaledVector(front,change*b)
            if(part.kind==='muscle')buffer.addScaledVector(up,ramp*outer*((state?.glide??0)+.003*drive.slide))
            if(skin>0&&t>.16&&t<.88)minimum=Math.min(minimum,skin-r-change)
          }
        }
        buffer.toArray(p,i)
      }
      part.thickness=1000*minimum
      follow(skinPoints)
      if(part.id==='achilles')seatHeel?.(foot)
      if(!bone)contain(p,space,smooth(1.6,2.42,space.flexion-basis.flexion))
    }
    solve?.(space,drive,state?.glide??0,smooth(1.6,2.42,angle),leg.fibres.update(drive,state?.glide))
    for(const {part,shell} of bindings){
      if(shell)continue
      const p=part.positions
      let floor=Infinity
      for(let k=1;k<p.length;k+=3)floor=Math.min(floor,p[k])
      part.ground=1000*floor
    }
    for(const shell of shells)shell.update(space,skinPoints)
  }
  // Calibrate once on the actual rest frame, never on the first scrubbed pose.
  if(solve)update(rest)
  return {atlas:true,map,parts:bindings.map(link=>link.shell?.output??link.part),
    current:leg.current,skinLift:leg.skinLift,update}
}
