// One ground plane, two compliant soles. Only feet marked as supporting
// may deliver a wrench. Infeasible parts remain visible on the clip.
import {sub,sumWrench,proximalLoads,rootDriver} from './body-momentum.js'

// Hertz-like onset with finite-thickness stiffening. The transition
// depths are tuning lengths (mm), not estimates of a subject's fat pad.
// Keep the root search and final force evaluation on the same law.
function reaction(cell,mm){
  const depth=cell.id<4?9:cell.id<7?6:5
  return 2.35*cell.k*mm*Math.sqrt(mm)*(1+(mm/depth)**4)
}

const tiltLimit=.055

// Solve a common compression, then two small changes in pad preload
// (m/m). The Schur complement of the common sink is a 2x2 covariance
// weighted by tangent stiffness. The bound prevents an unreachable CoP
// from loading the back of a lifted heel. No negative pressure.
function distribute(pads,total,x,z){
  let a=0,b=0,cx=0,cz=0
  for(let iter=0;iter<=6;iter++){
    let high=-Infinity
    for(const p of pads){
      p.depth=p.start+a*p.x+b*p.z
      high=Math.max(high,p.depth)
    }
    let lo=-high,hi=lo+.004
    function sum(s){
      let n=0
      for(const p of pads)if(p.depth+s>0)n+=reaction(p.cell,1000*(p.depth+s))
      return n
    }
    // A finite upper bound even if the only touching patch is a toe:
    // its Hertz term alone can carry the target at this depth.
    for(const p of pads)if(p.depth===high){
      const limit=lo+.001*(total/(2.35*p.cell.k))**(2/3)
      while(hi<limit&&sum(hi)<total)hi=lo+2*(hi-lo)
      break
    }
    for(let j=0;j<20;j++){
      const mid=.5*(lo+hi)
      if(sum(mid)>total)hi=mid
      else lo=mid
    }
    const sink=.5*(lo+hi)
    let n=0,k=0,sx=0,sz=0,xx=0,zz=0,xz=0
    cx=cz=0
    for(const p of pads){
      const c=p.cell
      c.sink=Math.max(0,p.depth+sink)
      const mm=1000*c.sink
      c.normal=reaction(c,mm)
      if(!mm)continue
      const w=5.5*c.normal/c.sink-4*2350*c.k*Math.sqrt(mm)
      k+=w;sx+=w*p.x;sz+=w*p.z
      xx+=w*p.x*p.x;xz+=w*p.x*p.z;zz+=w*p.z*p.z
      n+=c.normal;cx+=c.normal*p.x;cz+=c.normal*p.z
    }
    if(!n)break
    cx/=n;cz/=n
    for(const p of pads)p.cell.normal*=total/n
    const dx=x-cx,dz=z-cz
    if(Math.hypot(dx,dz)<1e-6||iter===6)break
    xx=(xx-sx*sx/k)/n+.0001;zz=(zz-sz*sz/k)/n+.0001;xz=(xz-sx*sz/k)/n
    // Project the Newton step onto a disc in the *stiffness* metric.
    // Simple radial clipping can lose the other moment on a narrow foot.
    const u=dx+xx*a+xz*b,v=dz+xz*a+zz*b
    function solve(reg){
      const d=(xx+reg)*(zz+reg)-xz*xz
      a=(u*(zz+reg)-v*xz)/d;b=(v*(xx+reg)-u*xz)/d
      return Math.hypot(a,b)
    }
    const oldA=a,oldB=b
    if(solve(0)>tiltLimit){
      let l=0,h=Math.hypot(u,v)/tiltLimit
      for(let j=0;j<16;j++){
        const m=(l+h)*.5
        if(solve(m)>tiltLimit)l=m
        else h=m
      }
      solve(h)
    }
    if(Math.hypot(a-oldA,b-oldB)<1e-6)break
  }
  return {cx,cz,tilt:[a,b]}
}

// The common shear field gives the requested net force, subject to
// Coulomb friction. A pressure-weighted vortex adds a *pure* yaw moment;
// limit its amplitude by the first individual cone, not an average cone.
function traction(pads,n,cx,cz,x,z,yaw,mu){
  const gain=Math.min(1,mu*n/Math.max(1e-10,Math.hypot(x,z)))/n
  const u=x*gain,v=z*gain
  let radius=0
  for(const p of pads)radius+=p.cell.normal*((p.x-cx)**2+(p.z-cz)**2)
  const twist=radius>1e-10?(yaw-n*(cz*u-cx*v))/radius:0
  let scale=1
  const spare=Math.max(0,mu*mu-u*u-v*v)
  for(const p of pads){
    if(!p.cell.normal)continue
    const dx=(p.z-cz)*twist,dz=(cx-p.x)*twist
    const dot=dx*u+dz*v,t=dx*dx+dz*dz
    if(t>1e-14)scale=Math.min(scale,(Math.sqrt(dot*dot+t*spare)-dot)/t)
  }
  for(const p of pads){
    const {cell,x,z}=p
    cell.force=[cell.normal*(u+scale*twist*(z-cz)),cell.normal,
      cell.normal*(v+scale*twist*(cx-x))]
  }
}

// The vertical component and the two tilts determine the pressure
// field. Missing contact, a centre outside the soles and limited shear
// all leave a residual. Never add the residual back to the feet.
export function groundSupport(body,soles,contact,mu,previous,total=Math.max(0,body.force[1])*Math.max(...contact)){
  const {centre,force,moment}=body
  const pads=[],contacts=[[],[]]
  let floor=Infinity
  for(const [i,sole] of soles.entries())if(contact[i]>0)floor=Math.min(floor,sole.floor)
  let cop
  if(total>1e-8&&Number.isFinite(floor)){
    for(const [i,sole] of soles.entries()){
      if(!(contact[i]>0))continue
      for(const {x,y,z,k,name,id} of sole.patches){
        const cell={id,name,p:[x,floor,z],k:k*contact[i]}
        contacts[i].push(cell)
        pads.push({x:x-centre[0],z:z-centre[2],cell,start:floor-y})
      }
    }
    const h=centre[1]-floor
    const x=(moment[2]-h*force[0])/total,z=(-moment[0]-h*force[2])/total
    const {cx,cz}=distribute(pads,total,x,z)
    cop=[centre[0]+cx,floor,centre[2]+cz]
    traction(pads,total,cx,cz,force[0],force[2],moment[1],mu)
  }
  const applied=sumWrench(contacts.flat(),centre)
  const residual={force:sub(body.force,applied.force),moment:sub(body.moment,applied.moment)}
  const transfer=proximalLoads(body,contacts)
  const driver=rootDriver(body,transfer.pelvis,previous?.driver)
  return {contacts,cop,applied,residual,transfer,driver}
}
