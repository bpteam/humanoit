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
const tolerance=.0002,longest=.012,maxSteps=4

// The editor computes several highlights on every hair, and viewers have no such
// material. Bake its shading, as in shadeFiber, under the editor's own lights
// for a viewer who mostly looks at the face. The material is unlit, so that a
// viewer does not light the hair a second time.
const portrait={dome:[.52,.53,.56],lamps:[{direction:[-.43,.56,.71],color:[3.8,3.5,3.3]}]}
const clamp=(x,lo=0,hi=1)=>Math.min(hi,Math.max(lo,x))
function fiberLight({w,h,l,ox,oy,oz,scale},light,depth,{gloss,roots,tips,chroma},{dome,lamps}){
  const [main,...others]=lamps.map(({direction,color})=>({color,direction:new T.Vector3(...direction).normalize()})),key=main.direction
  const plane=w*h,cell=[0,0,0]
  const read=(x,y,z,c)=>{
    x=Math.min(w-1.001,Math.max(0,x));y=Math.min(h-1.001,Math.max(0,y));z=Math.min(l-1.001,Math.max(0,z))
    const i=(x|0)+w*(y|0)+plane*(z|0),u=x-(x|0),v=y-(y|0),f=z-(z|0),at=j=>light[4*j+c]/255
    const near=(1-v)*(at(i)*(1-u)+at(i+1)*u)+v*(at(i+w)*(1-u)+at(i+w+1)*u)
    const far=(1-v)*(at(i+plane)*(1-u)+at(i+plane+1)*u)+v*(at(i+plane+w)*(1-u)+at(i+plane+w+1)*u)
    return near*(1-f)+far*f
  }
  const place=p=>{cell[0]=(p.x-ox)*scale;cell[1]=(p.y-oy)*scale;cell[2]=(p.z-oz)*scale}
  const sky=()=>{
    const g=read(...cell,1)
    return Math.exp(-1.9*depth*g/Math.max(.002,1-g))
  }
  const view=new T.Vector3(),bent=view.clone()
  return {
    sky:p=>(place(p),sky()),
    shade(p,dir,outward,pigment,{seed,arc,t}){
      place(p)
      const open=sky(),[x,y,z]=cell
      let mass=0
      for(const [weight,step] of [[.56,.32],[1,1.12],[1.38,2.35],[1.84,3.9],[2.25,6]])
        mass+=2*weight*read(x+step*key.x,y+step*key.y,z+step*key.z,0)
      const reach=Math.exp(-1.9*depth*mass)
      bent.set(outward.x+2.2*(read(x,y,z,2)-128/255),outward.y,outward.z+2.2*(read(x,y,z,3)-128/255)).normalize()
      const n=bent.lerp(outward,.44).normalize()
      view.set(.5*outward.x,0,.7+.5*outward.z).normalize()
      const tone=Math.min(1,Math.max(0,(seed-.72)/.56)),tl=dir.dot(key),tv=dir.dot(view)
      const cl=Math.sqrt(Math.max(0,1-tl*tl)),cv=Math.sqrt(Math.max(0,1-tv*tv))
      const phi=Math.min(1,Math.max(-1,(key.dot(view)-tl*tv)/Math.max(.065,cl*cv)))
      const front=.5+.5*phi,half=(tl+tv)/Math.sqrt(Math.max(.08,2*(1+tl*tv+cl*cv)))
      const spread=.102+.06*(1-gloss)+.027*tone
      const lobe=(shift,width)=>2**(-.72135*((half+shift+.035*(tone-.5))/(spread*width))**2)
      const facing=n.dot(key),wrap=Math.min(1,Math.max(.02,.49+.61*facing)),soft=Math.min(1,Math.max(0,.49+.52*facing))
      const value=(1-roots*.48*(1-smoothstep(arc,0,.034)))*seed*(1+.16*tips*smoothstep(t,.42,1))
      const reflect=gloss*.235*lobe(.078,1)*(.28+.72*front),through=1.16*(1-front)**2*lobe(-.039,.73)
      const internal=gloss*.51*(.26+.74*front)*lobe(-.117,1.85),broad=Math.sqrt(reach)-reach
      const source=dir.dot(sheen.copy(view).add(ceiling).normalize())
      const fill=.13*gloss*open*2**(-15*source*source)*(.21+.79*Math.max(0,n.dot(view)))
      const outer=clamp(n.dot(view)),rim=.034+.118*(1-outer)**1.4
      const rest=others.map(({direction,color},i)=>{
        const ll=dir.dot(direction),across=Math.sqrt(Math.max(0,1-ll*ll))
        const turn=.5-.5*clamp((direction.dot(view)-ll*tv)/Math.max(.06,across*cv),-1)
        const bend=(ll+tv)/Math.sqrt(Math.max(.08,2*(1+ll*tv+across*cv)))
        return {color,share:[.116,.292*rim,.318*rim][i]*open*open*across,body:.12+.88*clamp(.46+.56*n.dot(direction)),
          shine:gloss*.18*2**(-18*(bend+.075)**2)*(1-.44*turn),through:.75*2**(-34*(bend-.06)**2)*turn*turn}
      })
      const rgb=pigment.map((c,i)=>{
        c*=value
        const pale=Math.sqrt(c)
        const direct=c*.98*wrap*cl*reach+c*pale*broad*(.26+.61*soft)+cl*reach*(pale*through+c*internal+reflect)
        return main.color[i]/2.38*direct+dome[i]/1.31*(c*(.036+.176*open*open)+fill*[1,1.03,1.1][i])+
          rest.reduce((sum,l)=>sum+l.color[i]*l.share*(c*l.body+l.shine+pale*l.through),0)
      })
      if(!chroma)return rgb
      const luma=.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]
      const gain=Math.min(1+chroma*(1.1*(1-smoothstep(luma,.015,.215))-.68*smoothstep(luma,.245,.65)),luma/Math.max(1e-6,luma-Math.min(...rgb)))
      return rgb.map(c=>Math.max(0,luma+(c-luma)*gain))
    }
  }
}
const sheen=new T.Vector3(),ceiling=new T.Vector3(.3,.53,.31)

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
export function strandMesh({view,scalp,locks},look,{share=1,limit=tolerance,reach=longest,lights=portrait}={}){
  const {out,ids,widths,times,shade,inner}=view.fibers,{groom}=look,count=ids.length
  if(locks.fiberLocks.length!==count)throw Error('The hair changed during export. Try again.')
  // Clear the skin first, like the editor's vertex shader.
  const paths=out.slice()
  for(let i=0;i<count;i++)for(let j=1;j<N;j++)
    scalp.project(paths,i*stride+3*j,lerp(.00055,.0028,smoothstep(j,0,4))*(widths?Math.min(1,widths[i*N+j]/255):1))
  const field=densityGrid(paths,{padding:2,minSize:32}),light=bakeStrandLight(field)
  const depth=(groom.strandDepth??detailDefaults.strandDepth)*.01
  const {sky,shade:shadeHair}=fiberLight(field,light,depth,{gloss:(groom.gloss??35)*.01,roots:(groom.roots??32)*.01,tips:(groom.tips??15)*.025,chroma:(groom.strandChroma??detailDefaults.strandChroma)*.01},lights)
  const sample=pigmentSampler(groom,new T.Color(look.hairColor)),accent=accentMask(groom)
  const full=(groom.tipFullness??detailDefaults.tipFullness)*.01,rootFade=(groom.rootFade??detailDefaults.rootFade)*.001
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
    // The editor fades both ends of a hair. Below a pixel a narrower ribbon
    // covers just as little, and it needs no blending.
    const tip=Math.min(.021,.082*total),entry=Math.min(.22*total,rootFade*(.83+.34*fract(seed*13.17)))
    const fade=s=>smoothstep(total-s,0,tip)*(entry?lerp(.03,1,smoothstep(s,0,entry)):1)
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
      const radius=base*wide*(.05+.95*smoothstep(total-s,0,taper))*Math.max(.02,fade(s)),station=j+t
      const guideStation=times?lerp(times[k],times[k+1],t):station
      const c=sample(accent[guide],guideStation/(N-1),s,guide)
      const lit=shadeHair(p,dir,n,[c.r,c.g,c.b],{seed,arc:s,t:station/(N-1)})
      const v=position.length/3
      for(const f of [-1,1]){
        position.push(p.x+f*radius*side.x,p.y+f*radius*side.y,p.z+f*radius*side.z)
        normal.push(n.x,n.y,n.z);tangent.push(flat.x,flat.y,flat.z,1)
        color.push(...lit.map(x=>Math.round(65535*Math.min(1,x))),65535)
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
  const material=new T.MeshBasicMaterial({name:'Hair strands',vertexColors:true})
  const mesh=new T.Mesh(geometry,material)
  mesh.name='Hair strands'
  mesh.dispose=()=>{geometry.dispose();material.dispose()}
  const roots=new Float32Array(3*count)
  for(let i=0;i<count;i++)roots.set(paths.subarray(i*stride,i*stride+3),3*i)
  const {r,g,b}=new T.Color(look.hairColor)
  return {mesh,scalp:{sky,roots,pigment:[r,g,b]},lockIds:Uint16Array.from(lockIds),stations:Float32Array.from(stations)}
}

// The editor lets the hair shade the skin below it. A viewer does not, and
// bright scalp would show between the hairs. Scalp has roots on every side and
// also takes the color of the hair. Ears, the hairline and skin below loose
// locks do not, so they are only shaded. `matrix` maps hair to the body.
const skinTone=[.5,.3,.2],around=.045
export function shadeScalp(mesh,{sky,roots,pigment},matrix){
  const {position}=mesh.geometry.attributes,color=new Uint8Array(4*position.count).fill(255)
  const inverse=matrix.clone().invert(),p=new T.Vector3(),d=p.clone(),sum=p.clone()
  // The mean direction to the roots: near 0 among them, near 1 outside.
  const oneSided=()=>{
    let n=0
    sum.set(0,0,0)
    for(let i=0;i<roots.length;i+=3){
      d.set(roots[i]-p.x,roots[i+1]-p.y,roots[i+2]-p.z)
      const l=d.lengthSq()
      if(l<around*around){sum.addScaledVector(d,1/Math.max(1e-6,Math.sqrt(l)));n++}
    }
    return n?sum.length()/n:1
  }
  const open=new Float32Array(position.count),dye=new Float32Array(position.count),points=new Map(),ids=[]
  for(let i=0;i<position.count;i++){
    const key=[0,1,2].map(k=>Math.round(1e6*position.getComponent(i,k))).join()
    ids.push(points.get(key)??i)
    if(!points.has(key))points.set(key,i)
    open[i]=sky(p.fromBufferAttribute(position,i).applyMatrix4(inverse))
    const cover=1-smoothstep(open[i],.45,.9)
    dye[i]=cover&&cover*(1-smoothstep(oneSided(),.55,.75))
  }
  // A triangle fades between its corners. Stay one corner inside the hairline,
  // or the dye ends in teeth on bare skin.
  const inner=dye.slice(),index=mesh.geometry.index?.array??[]
  for(let i=0;i<index.length;i+=3){
    const corners=[ids[index[i]],ids[index[i+1]],ids[index[i+2]]],least=Math.min(...corners.map(c=>dye[c]))
    for(const c of corners)inner[c]=Math.min(inner[c],least)
  }
  for(let i=0;i<position.count;i++)for(let k=0;k<3;k++)
    color[4*i+k]=Math.round(255*open[i]*lerp(1,Math.min(1,pigment[k]/skinTone[k]),inner[ids[i]]))
  mesh.geometry.setAttribute('color',new T.BufferAttribute(color,4,true))
  mesh.material.vertexColors=true
}
