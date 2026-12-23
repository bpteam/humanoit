// Sagittal plane. SI, +x anterior, +y up, positive ankle angle and
// internal moment in plantar flexion. Ground moments are signed CCW.
// Winter, Biomechanics and Motor Control of Human Movement, table 4.1.
// Segment lengths: lateral malleolus to metatarsal II, knee to malleolus.
import {clamp} from '../math/mesh.js'

export function segments(mass,foot,shin){
  const link=(fraction,length,center,radius)=>({
    mass:mass*fraction,center,length,inertia:mass*fraction*(length*radius)**2
  })
  return {foot:link(.0145,foot,.5,.475),shank:link(.0465,shin,.433,.302)}
}

export function legBalance({foot,shank},{ankle,knee,ball,contacts=[],gravity=9.81,time,forward},last){
  const dt=time-last?.time,continuous=dt>0&&dt<=.12
  // In a turning clip differentiate the world trajectory, not the
  // coordinates in the rotating sagittal plane. Contacts are planar.
  const project=p=>forward?[forward(p[0],p[2]),p[1]]:p
  const torque=(pivot,p,x,y)=>(p[0]-pivot[0])*y-(p[1]-pivot[1])*x
  function segment(link,a,b,previous){
    const {mass,center,inertia}=link
    const world=a.map((v,i)=>v+(b[i]-v)*center)
    const p=project(world),start=project(a),end=project(b)
    const angle=Math.atan2(end[1]-start[1],end[0]-start[0])
    const da=continuous?angle-previous.angle:0
    const omega=continuous?Math.atan2(Math.sin(da),Math.cos(da))/dt:0
    const v=world.map((x,i)=>continuous?(x-previous.world[i])/dt:0)
    // Velocities live halfway between samples. No transient on a seek.
    const span=continuous&&previous.dt?(dt+previous.dt)/2:0
    const accel=v.map((x,i)=>span?(x-previous.v[i])/span:0)
    const angular=span?(omega-previous.omega)/span:0
    const x=-mass*project(accel)[0],y=-mass*(accel[1]+gravity)
    return {p,world,v,accel,angle,omega,dt:continuous?dt:0,x,y,spin:-inertia*angular}
  }
  const distal=segment(foot,ankle,ball,last?.distal)
  const proximal=segment(shank,knee,ankle,last?.proximal)
  function balance(pivot,links,forces){
    let x=0,y=0,moment=0
    for(const f of forces.concat(links)){
      x+=f.x;y+=f.y
      moment+=torque(pivot,f.p,f.x,f.y)+(f.spin??0)
    }
    return {x:-x,y:-y,moment}
  }
  const ankleLoad=balance(project(ankle),[distal],contacts.filter(f=>f.segment!=='shank'))
  const kneeLoad=balance(project(knee),[distal,proximal],contacts)
  return {time,distal,proximal,ankleLoad,kneeLoad}
}

// Nominal strength, optimal fibre length, slack length, pennation (SI
// except degrees). Rajagopal et al. 2016, table II. These are not EMG
// measurements or a patient-specific fit. Each head has its own series
// element; the reported Achilles load is the sum of the three branches.
const muscles=[
  ['medial',3116,.051,.399,9.5],
  ['lateral',1575,.059,.376,12],
  ['soleus',6195,.044,.277,21.9],
  ['anterior',1227,.068,.241,11.2]
]

export function ankleUnits(length,areaScale=1,offsets={}){
  const scale=length/.40
  return muscles.map(([name,force,optimal,slack,angle],i)=>{
    const span=1-(offsets?.[name]??0)/(i===2?.72:.54)
    const l0=optimal*scale*span
    const width=l0*Math.sin(angle*Math.PI/180)
    const tendon=slack*scale+(optimal*scale-l0)*Math.cos(angle*Math.PI/180)
    return {name,l0,width,tendon,scale,max:force*areaScale,posterior:i<3,biarticular:i<2}
  })
}

// Length and moment arms are conjugate: r = -dL/dq. Use a monotone ankle
// pulley and a wrapping path across the back of the knee for the two heads.
function path(unit,q,knee){
  const {posterior,biarticular,l0,width,scale}=unit
  const arm=scale*(posterior?.048+.013*q:-.033+.003*q)
  const ankle=scale*q*(posterior?.048+.0065*q:-.033+.0015*q)
  const kneeArm=biarticular?.019*scale*Math.cos(.6*knee):0
  const overKnee=biarticular?.019*scale*Math.sin(.6*knee)/.6:0
  const projection=Math.sqrt((1.075*l0)**2-width**2)-ankle-overKnee
  return {arm,kneeArm,projection}
}

// Hill-type contractile element in parallel with passive fibres and in
// series with a tensile-only quadratic tendon. Solve for tendon extension
// instead of dividing by activation (which may be zero). Constant fibre
// thickness, bounded shortening speed. No force from a slack tendon.
function equilibrium(u,p,a,previous,dt){
  const {width,l0,tendon,max}=u
  const limit=Math.max(0,p.projection)
  let lo=0,hi=limit,fibre,speed,cos,active,passive,extension,tension
  for(let j=0;j<23;j++){
    extension=(lo+hi)/2
    const along=limit-extension
    fibre=Math.sqrt(along*along+width*width)
    cos=along/fibre
    const ratio=fibre/l0
    speed=dt?(fibre-previous.fibre)/(dt*l0*10):0
    const fv=speed<0?Math.max(0,1+speed)/(1-3*speed):1+.5*speed/(.1+speed)
    active=a*Math.exp(-(((ratio-1)/.47)**2))*fv
    passive=(Math.exp(4*Math.min(1,Math.max(0,ratio-1)/.6))-1)/(Math.exp(4)-1)
    tension=(extension/(.049*tendon))**2
    if(tension<(active+passive)*cos)lo=extension
    else hi=extension
  }
  const force=max*tension
  return {name:u.name,activation:a,force,active:max*active*cos,passive:max*passive*cos,
    fibre,ratio:fibre/l0,velocity:speed*l0*10,
    strain:extension/tendon,extension,energy:force*extension/3,
    moment:p.arm*force,kneeMoment:p.kneeArm*force,arm:p.arm,
    error:max*Math.abs(tension-(active+passive)*cos)}
}

// A common neural command to the plantar flexors, plus an antagonist.
// Command can be prescribed (forward dynamics), or inferred by matching
// the net ankle moment. Never silently assign residual torque to a tendon.
export function solveAnkle(units,{angle,knee=0,moment=0,time,brace=0,command},last){
  const elapsed=time-last?.time,dt=elapsed>0&&elapsed<=.12?elapsed:0
  const paths=units.map(u=>path(u,angle,knee))
  const base=clamp(brace,0,1)
  function attempt(input){
    let torque=0,achilles=0,energy=0,kneeMoment=0
    const fibres=units.map((u,i)=>{
      const prev=last?.fibres[i]
      // Tonic antagonist activity; the posterior group must compensate
      // through the moment balance, not an equal activation floor.
      const target=u.posterior?Math.max(0,input):base+(1-base)*Math.max(0,-input)
      const a=dt?target+(prev.activation-target)*Math.exp(-dt/(target>prev.activation?.02:.06)):target
      const fibre=equilibrium(u,paths[i],a,prev,dt)
      torque+=fibre.moment;kneeMoment+=fibre.kneeMoment
      if(u.posterior){achilles+=fibre.force;energy+=fibre.energy}
      return fibre
    })
    return {time,angle,knee,input,torque,moment,residual:moment-torque,achilles,kneeMoment,energy,fibres}
  }
  if(command!=null)return attempt(clamp(command,-1,1))
  let lo=-1,hi=1,result
  for(let j=0;j<18;j++){
    const x=(lo+hi)/2
    result=attempt(x)
    if(Math.abs(result.residual)<.001)break
    if(result.residual>0)lo=x
    else hi=x
  }
  return result
}

// Isolated plantar-flexion against a rotary load. Implicit angular step:
// the new joint angle changes fibre velocity and hence available torque.
// A hard stop can react a moment; it is not extra muscle strength.
export function pedalStep(units,last,{dt,command,load,inertia=.22,damping=3,limit=.45,minimum=0,knee=0}){
  if(!(dt>0&&dt<=.04&&inertia>0&&limit>minimum))throw RangeError('Invalid pedal step')
  const time=last.time+dt
  let lo=minimum,hi=limit
  function sample(q){
    const omega=(q-last.angle)/dt
    const m=solveAnkle(units,{angle:q,knee,command,moment:load,time},last)
    const net=m.torque-load-damping*omega-inertia*(omega-last.omega)/dt
    return {...m,omega,net}
  }
  for(let i=0;i<25;i++){
    const q=(lo+hi)/2
    if(sample(q).net>0)lo=q
    else hi=q
  }
  const angle=lo===minimum?minimum:hi===limit?limit:(lo+hi)/2
  const state=sample(angle)
  state.stop=angle===minimum||angle===limit?-state.net:0
  return state
}
