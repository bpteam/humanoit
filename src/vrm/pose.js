// VRM requires a strict T-pose. The editor's own preset is close, so measure
// the fitted joints and correct the remaining angles for this character.
const fingers=['index','middle','ring','pinky']
const flat=Math.SQRT1_2

// Each level depends only on the ones before it. Its joints never affect one
// another, which lets a single evaluation probe both sides and all digits.
function levels(){
  const rows=[[],[],[],[],[]]
  for(const [side,s] of [['_l',1],['_r',-1]]){
    const out=[s,0,0],thumb=[s*flat,0,flat]
    const aim=(level,joint,to,dir,extra)=>rows[level].push({joint:joint+side,to:to+side,dir,...extra})
    aim(0,'upperarm','lowerarm',out)
    aim(0,'foot','middletoe_01',null,{plane:true})
    aim(1,'lowerarm','hand',out)
    // The knuckle row runs back along -Z when the palm faces the floor.
    aim(2,'hand','middle_01',out,{roll:['index_01'+side,'pinky_01'+side]})
    for(const f of fingers){
      aim(3,f+'_01',f+'_02',out)
      aim(4,f+'_02',f+'_03',out)
    }
    aim(3,'thumb_01','thumb_02',thumb)
    aim(4,'thumb_02','thumb_03',thumb)
  }
  return rows
}
function between(joint,a,b){
  const p=joint(a),q=joint(b),d=[q[0]-p[0],q[1]-p[1],q[2]-p[2]]
  const n=Math.hypot(...d)
  return d.map(v=>v/n)
}
function residual(joint,{joint:from,to,dir,plane,roll}){
  const d=between(joint,from,to)
  if(plane)return [d[0]]
  const r=d.map((v,i)=>v-dir[i])
  if(roll)r.push(between(joint,...roll)[1])
  return r
}
// Damped least squares over three local angles in degrees.
function step(jacobian,r){
  const a=[[1e-7,0,0],[0,1e-7,0],[0,0,1e-7]],b=[0,0,0]
  for(let i=0;i<3;i++){
    for(let k=0;k<r.length;k++)b[i]-=jacobian[i][k]*r[k]
    for(let j=0;j<3;j++)for(let k=0;k<r.length;k++)a[i][j]+=jacobian[i][k]*jacobian[j][k]
  }
  for(let i=0;i<3;i++)for(let j=i+1;j<3;j++){
    const f=a[j][i]/a[i][i]
    for(let k=i;k<3;k++)a[j][k]-=f*a[i][k]
    b[j]-=f*b[i]
  }
  for(let i=2;i>=0;i--){
    for(let j=i+1;j<3;j++)b[i]-=a[i][j]*b[j]
    b[i]/=a[i][i]
  }
  return b
}

// evaluate(angles) returns a function reading a joint position by name.
export const fitTPose=(evaluate,options)=>fitDirections(evaluate,levels(),options)
export function fitDirections(evaluate,rows,{passes=2}={}){
  const angles={}
  const probe=.5
  for(let pass=0;pass<passes;pass++)for(const level of rows){
    for(const {joint} of level)angles[joint]??=[0,0,0]
    const base=evaluate(angles),start=level.map(t=>residual(base,t))
    const jacobians=level.map(()=>[])
    for(let axis=0;axis<3;axis++){
      for(const {joint} of level)angles[joint][axis]+=probe
      const moved=evaluate(angles)
      level.forEach((t,i)=>jacobians[i].push(residual(moved,t).map((v,k)=>(v-start[i][k])/probe)))
      for(const {joint} of level)angles[joint][axis]-=probe
    }
    level.forEach(({joint},i)=>step(jacobians[i],start[i]).forEach((d,axis)=>{
      angles[joint][axis]+=Math.max(-25,Math.min(25,d))
    }))
  }
  const end=evaluate(angles)
  const error=Math.max(...rows.flat().map(t=>Math.hypot(...residual(end,t))))
  return {angles,degrees:error*180/Math.PI}
}
