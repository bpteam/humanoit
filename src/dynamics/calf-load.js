import {clamp,smooth} from '../math/mesh.js'
import {segments,ankleUnits,legBalance,solveAnkle} from './ankle-mechanics.js'

// Imported clips may not provide loads or run the Dynamics IK pass.
// Share the available weight between the supporting feet, including a
// foot whose visual response is disabled. Flight cannot create support.
export function bindStance({anchor,jointNames}){
  const soles=[[],[]]
  for(let k=0;k<anchor.length;k+=3)if(anchor[k+1]<.055)soles[anchor[k]>0?0:1].push(k+1)
  const [a,b,l,r]=['foot_l','foot_r','thigh_l','thigh_r'].map(id=>3*jointNames.indexOf(id))
  if(Math.min(a,b,l,r)<0||soles.some(s=>!s.length))return ()=>undefined
  return ({positions,joints:j,seated})=>{
    const [left,right]=soles.map(indices=>{
      let y=Infinity
      for(const i of indices)y=Math.min(y,positions[i])
      return smooth(.027,.003,y)
    })
    const x=j[a]-j[b],z=j[a+2]-j[b+2]
    const u=(j[l]+j[r]-j[a]-j[b])*.5,v=(j[l+2]+j[r+2]-j[a+2]-j[b+2])*.5
    const balance=clamp(.5+(x*u+z*v)/Math.max(.015,x*x+z*z),.02,.98)
    const first=left*balance,second=right*(1-balance)
    const load=(seated?.36:2)*Math.max(left,right)/Math.max(.001,first+second)
    return [first*load,second*load]
  }
}

// Integrate the relative plantar pressure over projected triangle area.
// This gives only a centre of pressure, not the magnitude of the force.
function soleArea(body,leg){
  const selected=new Set(leg.map.filter(i=>body.anchor[3*i+1]<.055))
  const faces=[],tri=body.triangles
  for(let i=0;i<tri.length;i+=3){
    if(selected.has(tri[i])&&selected.has(tri[i+1])&&selected.has(tri[i+2]))
      faces.push(tri[i],tri[i+1],tri[i+2])
  }
  return (p,pressure,forward,estimate=false)=>{
    if(!pressure&&!estimate)return
    let total=0,moment=0,patch=0,center=0
    for(let i=0;i<faces.length;i+=3){
      const a=faces[i]*3,b=faces[i+1]*3,c=faces[i+2]*3
      const area=Math.abs((p[b]-p[a])*(p[c+2]-p[a+2])-(p[c]-p[a])*(p[b+2]-p[a+2]))
      for(let j=i;j<i+3;j++){
        const k=3*faces[j]
        if(p[k+1]>.025)continue
        const x=forward(p[k],p[k+2]),w=area*(pressure?.[faces[j]]??0)
        total+=w;moment+=x*w
        // A plain motion clip need not have pressure pads enabled.
        // Estimate the rolling contact patch, never an additional load.
        if(estimate){
          const weight=area*smooth(.022,.003,p[k+1])
          patch+=weight;center+=weight*x
        }
      }
    }
    return total>1e-12?moment/total:patch>1e-12?center/patch:undefined
  }
}

// The lab and playback use the same material sections and moment arms.
// Increasing the outer fat layer must not increase the force capacity.
export function ankleSystem(body,rest,leg){
  const [,,w,d]=leg.section(.65)
  const units=ankleUnits(leg.basis.length,w*d/.00375,leg.layout.offsets)
  const foot=leg.ids.ball*3
  const length=Math.hypot(...Array.from(rest.joints.slice(foot,foot+3),(v,i)=>v-rest.joints[3*leg.ids.foot+i]))
  return {units,foot,length,sole:soleArea(body,leg)}
}

const scale=(n,max=2)=>Number.isFinite(n)?clamp(n*.01,0,max):1

// Reduced playback solve: infer the ankle moment from the moving foot
// and its support. No tetrahedral mesh, inspector or atlas in the loop.
export function bindCalfLoad(body,rest,leg){
  const {units,foot,length,sole}=ankleSystem(body,rest,leg)
  const {basis}=leg
  return (frame,{space,load},pressure,{time,settings,solvedLoads},previous)=>{
    const ball=[frame.joints[foot],frame.joints[foot+1],frame.joints[foot+2]]
    const ankle=space.ankle.toArray(),knee=space.knee.toArray()
    const dx=ball[0]-ankle[0],dz=ball[2]-ankle[2],span=Math.hypot(dx,dz)
    const forward=(x,z)=>span>.001?(dx*x+dz*z)/span:0
    const angle=clamp(space.pitch-basis.pitch,-.75,1)
    const flexion=clamp(space.flexion-basis.flexion,-.18,2.85)
    const mass=70*scale(settings?.weight,3),gravity=9.81*scale(settings?.gravity)
    // Dynamics already scales solved support by weight AND gravity.
    const force=.5*Math.max(0,load)*(solvedLoads?70*9.81:mass*gravity)
    const pivot=forward(ankle[0],ankle[2])
    const cop=force?sole(frame.positions,pressure,forward,true):undefined
    const arm=cop==null?span*(.34+.66*smooth(0,.23,angle)):cop-pivot
    const contacts=[{p:[pivot+arm,0],x:0,y:force}]
    const links=segments(mass,length,basis.length)
    const balance=legBalance(links,{ankle,knee,ball,gravity,time,forward,contacts},previous?.balance)
    const moment=balance.ankleLoad.moment
    const muscle=solveAnkle(units,{angle,knee:flexion,time,moment},previous?.muscle)
    return {balance,muscle,force,arm,gravity}
  }
}
