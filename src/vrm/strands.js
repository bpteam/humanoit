import * as T from 'three'
import {N,stride,accentMask} from '../hair-studio/curves.js'
import {pigmentSampler} from '../hair-studio/root-pigment.js'
import {guideWidth} from '../hair-studio/guide-width.js'
import {densityGrid} from '../hair-studio/locks/optics.js'
import {bakeStrandLight} from '../hair-studio/strand-light.js'
import {scalpOrigin} from '../hair-studio/scalp-field.js'
import {detailDefaults} from '../hair-studio/strand-detail.js'

const {lerp,smoothstep}=T.MathUtils
const fract=x=>x-Math.floor(x)
// Largest distance between the curve and its ribbon, and the longest straight
// piece, both in metres. Curls keep their shape, combed hair stays light.
const sun=new T.Vector3(.35,.72,.6).normalize()
const tolerance=.0002,longest=.012,maxSteps=4

// The editor's curve between two knots, as in sampleFiber.
function curve(p,k,j){
  const at=(i,d)=>p[k+3*i+d],unit=(a,b)=>{
    const v=[0,1,2].map(d=>at(b,d)-at(a,d)),l=Math.hypot(...v)||1
    return v.map(x=>x/l)
  }
  const d=[0,1,2].map(d=>at(j+1,d)-at(j,d)),length=Math.hypot(...d)
  const l=unit(Math.max(0,j-1),j+1),r=unit(j,Math.min(N-1,j+2))
  const m=l.map((x,i)=>x*length-d[i]),n=r.map((x,i)=>d[i]-x*length)
  const arch=Math.max(Math.hypot(...m),Math.hypot(...n))/4
  return {length,steps:Math.min(maxSteps,Math.max(1,Math.ceil(Math.sqrt(arch/tolerance)))),
    point:(t,out)=>out.set(...[0,1,2].map(i=>at(j,i)+t*d[i]+t*(1-t)*lerp(m[i],n[i],t)))}
}

// Indices of the points that a polyline needs to stay within the tolerance.
export function simplify(points,limit=tolerance,reach=longest){
  const n=points.length/3,kept=[0],at=(i,d)=>points[3*i+d]
  const fits=(a,b)=>{
    const d=[0,1,2].map(k=>at(b,k)-at(a,k)),l2=d[0]**2+d[1]**2+d[2]**2
    if(l2>reach*reach)return false
    for(let i=a+1;i<b;i++){
      const v=[0,1,2].map(k=>at(i,k)-at(a,k))
      const t=l2?Math.min(1,Math.max(0,(v[0]*d[0]+v[1]*d[1]+v[2]*d[2])/l2)):0
      if(Math.hypot(v[0]-t*d[0],v[1]-t*d[1],v[2]-t*d[2])>limit)return false
    }
    return true
  }
  for(let a=0;a<n-1;){
    let b=a+1
    while(b+1<n&&fits(a,b+1))b++
    kept.push(b);a=b
  }
  return kept
}

// Every hair of the fitted groom as its own opaque ribbon, with the width,
// taper, pigment and depth shading that the editor's strand shader computes.
// Viewers sort nothing and need no texture. `share` keeps that part of the
// hairs and widens them, so a light groom covers the same area.
export function strandMesh({view,scalp,locks},look,{share=1,limit=tolerance,reach=longest}={}){
  const {out,ids,widths,times,shade,inner}=view.fibers,{groom}=look,count=ids.length
  if(locks.fiberLocks.length!==count)throw Error('The hair changed during export. Try again.')
  // Clear the skin first, like the editor's vertex shader.
  const paths=out.slice()
  for(let i=0;i<count;i++)for(let j=1;j<N;j++)
    scalp.project(paths,i*stride+3*j,lerp(.00055,.0028,smoothstep(j,0,4))*(widths?Math.min(1,widths[i*N+j]/255):1))
  const field=densityGrid(paths,{padding:2,minSize:32}),light=bakeStrandLight(field)
  const {w,h,l,ox,oy,oz,scale}=field,depth=(groom.strandDepth??detailDefaults.strandDepth)*.01
  const sky=p=>{
    const x=Math.min(w-1,Math.max(0,Math.round((p.x-ox)*scale))),y=Math.min(h-1,Math.max(0,Math.round((p.y-oy)*scale)))
    const z=Math.min(l-1,Math.max(0,Math.round((p.z-oz)*scale)))
    const g=light[4*(x+w*(y+h*z))+1]/255
    return Math.exp(-1.9*depth*g/Math.max(.002,1-g))
  }
  const sample=pigmentSampler(groom,new T.Color(look.hairColor)),accent=accentMask(groom)
  const full=(groom.tipFullness??detailDefaults.tipFullness)*.01
  const position=[],normal=[],tangent=[],color=[],index=[],lockIds=[],stations=[]
  const p=new T.Vector3(),q=p.clone(),dir=p.clone(),n=p.clone(),side=p.clone(),flat=p.clone()
  for(let i=0;i<count;i++){
    if(fract(i*.7548776662)>=share)continue
    const spans=Array.from({length:N-1},(_,j)=>curve(paths,i*stride,j))
    const total=spans.reduce((s,v)=>s+v.length,0)
    if(!(total>1e-5))continue
    const guide=ids[i],seed=shade[i],group=fract(guide*.381966+.43),offset=fract(seed*57.31)-.5
    const taper=total*lerp(.12+.325*Math.sqrt(group)+.07*offset,.055+.34*group*group+.068*offset,full)
    const base=.5*Math.PI*.0000021*groom.width*guideWidth(groom,guide)*lerp(.74,1.26,fract(17.59*seed))*(widths&&inner?.[i]?1.52:1)*share**-.7
    // A ribbon has no thickness. Random rolls and pi/2 of the width give the
    // groom the same cover as round hairs from every side.
    const roll=Math.PI*fract(i*.618034)
    let first=true
    const row=({j,t,s})=>{
      const span=spans[j]
      span.point(t,p)
      const e=.05
      span.point(Math.min(1,t+e),dir).sub(span.point(Math.max(0,t-e),q)).normalize()
      n.set(p.x-scalpOrigin[0],Math.max(0,p.y-scalpOrigin[1]),p.z-scalpOrigin[2]).normalize()
      n.addScaledVector(dir,-n.dot(dir))
      if(n.lengthSq()<1e-6)n.set(1,0,0).addScaledVector(dir,-dir.x)
      n.normalize();flat.crossVectors(dir,n)
      side.copy(flat).multiplyScalar(Math.cos(roll)).addScaledVector(n,Math.sin(roll))
      const k=i*N+j,wide=widths?Math.max(.001,lerp(widths[k],widths[k+1],t)/255):1
      const radius=base*wide*(.05+.95*smoothstep(total-s,0,taper)),station=j+t
      const guideStation=times?lerp(times[k],times[k+1],t):station
      const c=sample(accent[guide],guideStation/(N-1),s,guide)
      const open=sky(p),root=1-(groom.roots??32)*.01*.48*(1-smoothstep(s,0,.034))
      const tip=1+.004*(groom.tips??15)*smoothstep(station/(N-1),.42,1)
      // A hair is brightest where it runs across the light. Viewers shade the
      // ribbon like a wall, so without this every curl melts into one gray.
      const across=1-dir.dot(sun)**2,value=root*tip*seed*lerp(.06,1,open)*lerp(.3,1.9,across**3)
      const v=position.length/3
      for(const f of [-1,1]){
        position.push(p.x+f*radius*side.x,p.y+f*radius*side.y,p.z+f*radius*side.z)
        normal.push(n.x,n.y,n.z);tangent.push(flat.x,flat.y,flat.z,1)
        color.push(...[c.r,c.g,c.b].map(x=>Math.round(65535*Math.min(1,x*value))),65535)
        lockIds.push(locks.fiberLocks[i]);stations.push(station)
      }
      // Both windings, so a viewer never flips the outward normal.
      if(!first)index.push(v-2,v-1,v,v-1,v+1,v,v-2,v,v-1,v-1,v,v+1)
      first=false
    }
    const samples=[],points=[]
    for(let j=0,arc=0;j<N-1;arc+=spans[j++].length){
      const {steps,length}=spans[j]
      for(let a=0;a<steps+(j===N-2);a++)samples.push({j,t:a/steps,s:arc+a/steps*length})
    }
    for(const {j,t} of samples)points.push(...spans[j].point(t,p).toArray())
    for(const k of simplify(points,limit,reach))row(samples[k])
  }
  const geometry=new T.BufferGeometry(),set=(name,data,size,normalized)=>geometry.setAttribute(name,new T.BufferAttribute(data,size,normalized))
  set('position',Float32Array.from(position),3);set('normal',Float32Array.from(normal),3)
  set('tangent',Float32Array.from(tangent),4);set('color',Uint16Array.from(color),4,true)
  geometry.setIndex(new T.BufferAttribute(Uint32Array.from(index),1))
  const gloss=(groom.gloss??35)*.01
  const material=new T.MeshPhysicalMaterial({name:'Hair strands',vertexColors:true,roughness:.77-.36*gloss,
    anisotropy:.32+.45*gloss,specularIntensity:.16})
  const mesh=new T.Mesh(geometry,material)
  mesh.name='Hair strands'
  mesh.dispose=()=>{geometry.dispose();material.dispose()}
  return {mesh,sky,lockIds:Uint16Array.from(lockIds),stations:Float32Array.from(stations)}
}

// The editor lets the hair shade the skin below it. A viewer does not, and
// bright scalp would show between the hairs. `matrix` maps hair to the body.
export function shadeScalp(mesh,sky,matrix){
  const {position}=mesh.geometry.attributes,color=new Uint8Array(4*position.count).fill(255)
  const inverse=matrix.clone().invert(),p=new T.Vector3()
  for(let i=0;i<position.count;i++)
    color.fill(Math.round(255*sky(p.fromBufferAttribute(position,i).applyMatrix4(inverse))),4*i,4*i+3)
  mesh.geometry.setAttribute('color',new T.BufferAttribute(color,4,true))
  mesh.material.vertexColors=true
}
