import * as T from 'three'
import {MeshBVH} from 'three-mesh-bvh'
import {MeshoptSimplifier} from 'meshoptimizer/meshopt_simplifier.module.js'

// Copy the vertices used by an index list, with their skin and expressions.
export function subset(geometry,ids,{morphs=true,groups=[]}={}){
  const map=new Int32Array(geometry.attributes.position.count).fill(-1),used=[]
  const index=Uint32Array.from(ids,id=>map[id]<0?(map[id]=used.push(id)-1):map[id])
  const pick=({array,itemSize,normalized,name})=>{
    const data=new array.constructor(used.length*itemSize)
    used.forEach((id,i)=>{for(let k=0;k<itemSize;k++)data[i*itemSize+k]=array[id*itemSize+k]})
    return Object.assign(new T.BufferAttribute(data,itemSize,normalized),{name})
  }
  const g=new T.BufferGeometry()
  for(const [key,a] of Object.entries(geometry.attributes))g.setAttribute(key,pick(a))
  if(morphs){
    for(const [key,list] of Object.entries(geometry.morphAttributes))g.morphAttributes[key]=list.map(pick)
    g.morphTargetsRelative=geometry.morphTargetsRelative
  }
  g.setIndex(new T.BufferAttribute(used.length>65535?index:Uint16Array.from(index),1))
  for(const {start,count,materialIndex} of groups)g.addGroup(start,count,materialIndex)
  return g
}

// Each material keeps its own border, so seams between them stay closed. The
// error is a share of the size of the mesh, or meters if absolute. A relative
// one counts normals too: large triangles break up a highlight long before the
// shape moves. Skin that mostly follows the bones in fine keeps every triangle.
export async function simplified(geometry,ratio,error=.01,absolute=false,fine=new Set()){
  await MeshoptSimplifier.ready
  const source=Uint32Array.from(geometry.index.array),position=Float32Array.from(geometry.attributes.position.array)
  const normal=Float32Array.from(geometry.attributes.normal.array),lock=new Uint8Array(position.length/3)
  const {skinIndex,skinWeight}=geometry.attributes,ids=[],groups=[]
  if(fine.size)for(let i=0;i<lock.length;i++){
    let weight=0
    for(let k=0;k<4;k++)if(fine.has(skinIndex.getComponent(i,k)))weight+=skinWeight.getComponent(i,k)
    lock[i]=weight>.5
  }
  for(const {start,count,materialIndex} of geometry.groups.length?geometry.groups:[{start:0,count:source.length}]){
    const part=source.slice(start,start+count)
    let kept=0
    for(let i=0;i<count;i+=3)if(lock[part[i]]&&lock[part[i+1]]&&lock[part[i+2]])kept+=3
    const target=Math.max(3,3*Math.floor((kept+(count-kept)*ratio)/3)),weight=absolute?0:.5
    const [result]=MeshoptSimplifier.simplifyWithAttributes(part,position,3,normal,3,[weight,weight,weight],lock,target,error,
      absolute?['LockBorder','ErrorAbsolute']:['LockBorder'])
    const from=ids.length
    for(const id of result.length?result:part)ids.push(id)
    if(geometry.groups.length)groups.push({start:from,count:ids.length-from,materialIndex})
  }
  return subset(geometry,ids,{groups})
}

// A lining lies a millimeter or two under its cloth. With fewer triangles the
// two bend differently and it comes through, so it gets more room, except at
// the edges, where it is sewn on and seen. Its normals face the body.
export function sinkLining(mesh,{depth=.004,margin=.02}={}){
  const {geometry}=mesh,{position,normal}=geometry.attributes,index=geometry.index.array,p=new T.Vector3(),n=new T.Vector3()
  const key=i=>[0,1,2].map(k=>Math.round(position.getComponent(i,k)*1e5)).join()
  for(const {start,count,materialIndex} of geometry.groups){
    if(!/^lining$/i.test([mesh.material].flat()[materialIndex]?.name))continue
    const edges=new Map(),ids=new Set()
    for(let i=start;i<start+count;i+=3)for(let j=0;j<3;j++){
      const a=index[i+j],b=index[i+(j+1)%3],id=[key(a),key(b)].sort().join('|')
      ids.add(a)
      edges.set(id,edges.has(id)?null:[a,b])
    }
    const rim=[...edges.values()].filter(Boolean).flat().map(i=>new T.Vector3().fromBufferAttribute(position,i))
    const moved=[...ids].map(i=>{
      p.fromBufferAttribute(position,i)
      const away=Math.sqrt(rim.reduce((d,q)=>Math.min(d,q.distanceToSquared(p)),margin*margin))
      return [i,p.addScaledVector(n.fromBufferAttribute(normal,i),depth*away/margin).toArray()]
    })
    for(const [i,at] of moved)position.setXYZ(i,...at)
  }
  position.needsUpdate=true
}

// Only the face moves with expressions. Splitting it off keeps 52 targets out
// of the body, where they would cost memory on every vertex.
export function splitFace(mesh){
  const {geometry}=mesh,targets=geometry.morphAttributes.position
  if(!targets?.length)return null
  const moves=new Uint8Array(geometry.attributes.position.count)
  for(const {array} of targets)for(let i=0;i<array.length;i++)if(array[i])moves[Math.floor(i/3)]=1
  const face=[],rest=[],index=geometry.index.array
  for(let i=0;i<index.length;i+=3){
    const tri=[index[i],index[i+1],index[i+2]]
    ;(tri.some(id=>moves[id])?face:rest).push(...tri)
  }
  if(!face.length||!rest.length)return null
  const part=(name,ids,morphs)=>{
    const piece=new T.SkinnedMesh(subset(geometry,ids,{morphs}),mesh.material)
    piece.name=name
    piece.bind(mesh.skeleton,new T.Matrix4())
    mesh.parent.add(piece)
    return piece
  }
  const pieces={face:part('Face',face,true),body:part('Body',rest,false)}
  mesh.removeFromParent()
  return pieces
}

const opaque=mat=>!mat.transparent&&!mat.alphaTest&&!(mat.transmission>0)&&(mat.opacity??1)===1
// Viewers cast no shadow into the mouth, so the tongue and molars would glow
// between the lips. Darken them by their depth behind the front teeth.
export function shadeMouth(mesh,{lit=.002,dark=.034,floor=.07,enamel=[.62,.57,.5]}={}){
  // Gums, tongue and enamel already keep their tints in the vertex colors.
  const {position,color:tint}=mesh.geometry.attributes,color=new Float32Array(3*position.count)
  let front=-Infinity
  for(let i=0;i<position.count;i++)front=Math.max(front,position.getZ(i))
  for(let i=0;i<position.count;i++){
    const t=Math.min(1,Math.max(0,(front-position.getZ(i)-lit)/(dark-lit)))
    for(let k=0;k<3;k++)color[3*i+k]=enamel[k]*(tint?.getComponent(i,k)??1)*(1-(1-floor)*t*t*(3-2*t))
  }
  mesh.geometry.setAttribute('color',new T.BufferAttribute(color,3))
  for(const mat of [mesh.material].flat())mat.vertexColors=true
}

// A wet cornea gives a small sharp reflection. The editor's own film is part
// of its shader; without it the eye keeps one broad haze over the pupil. The
// lids cast no shadow in a viewer either, so the white gets it as a tint.
export function wetEyes(eyes){
  for(const mesh of eyes){
    const {position}=mesh.geometry.attributes,color=new Float32Array(3*position.count)
    const box=new T.Box3().setFromBufferAttribute(position),center=box.getCenter(new T.Vector3()),r=(box.max.y-box.min.y)/2
    const step=(a,b,x)=>T.MathUtils.smoothstep(x,a,b)
    for(let i=0;i<position.count;i++){
      const y=(position.getY(i)-center.y)/r,x=Math.abs(position.getX(i)-center.x)/r
      const sclera=step(.42,.52,Math.hypot(x,y)),lid=T.MathUtils.lerp(.3,.62,sclera)
      const v=T.MathUtils.lerp(1,.84,sclera)*(1-lid*step(.12,.55,y))*(1-.2*step(.2,.5,-y))*(1-.45*step(.42,.85,x))
      // Next to dark skin a clean white stares, so only the iris stays bright.
      const white=1-.2*sclera
      color.set([v*white,v*white*.97,v*white*.95],3*i)
    }
    mesh.geometry.setAttribute('color',new T.BufferAttribute(color,3))
    for(const mat of [mesh.material].flat())if(mat.isMeshPhysicalMaterial)
      Object.assign(mat,{vertexColors:true,transmission:0,roughness:.8,specularIntensity:.25,clearcoat:1,clearcoatRoughness:.04})
  }
}

// The same surface with a weaker highlight, which only physical ones carry.
export function dull(source,specularIntensity){
  const mat=new T.MeshPhysicalMaterial()
  T.MeshStandardMaterial.prototype.copy.call(mat,source)
  return Object.assign(mat,{defines:{STANDARD:'',PHYSICAL:''},specularIntensity})
}

// The editor's cloth shader turns the plain highlight down, because yarn
// scatters it. At full strength it lays a gray haze over dark fabric.
export function dullCloth(garments){
  const cache=new Map()
  const cloth=mat=>{
    const share=mat.defines?.CLOTH_TEXTILE?.32:mat.defines?.CLOTH_COUTURE?.29:0
    if(!share)return mat
    if(!cache.has(mat))cache.set(mat,dull(mat,share))
    return cache.get(mat)
  }
  for(const mesh of garments)mesh.material=Array.isArray(mesh.material)?mesh.material.map(cloth):cloth(mesh.material)
}

// Lashes and brows are thinner than a pixel. A full highlight on them turns
// into white sparks, so they keep only a trace of it.
export function dullFibers(root,names=['Articulated lashes','Fitted brow fibers','Peach fuzz']){
  root.traverse(mesh=>{
    if(!names.includes(mesh.material?.name||mesh.name))return
    const mat=dull(mesh.material,0)
    mat.name||=mesh.name;mat.roughness=Math.max(.6,mat.roughness)
    mesh.material=mat
  })
}

// In life the lower lip covers most of the lower teeth in every open vowel.
// The fitted arch stands about one crown too high for that, unseen while the
// lips are closed. Sink what the jaw carries, further as it opens.
export function lowerArch(mesh,{rest=.0022,open=.004}={}){
  const {geometry}=mesh,shapes=geometry.morphAttributes.position??[]
  const jaw=shapes[mesh.morphTargetDictionary?.jawOpen??shapes.findIndex(a=>a.name==='jawOpen')],{position}=geometry.attributes
  if(!jaw)return
  for(let i=0;i<position.count;i++){
    const share=Math.min(1,Math.hypot(jaw.getX(i),jaw.getY(i),jaw.getZ(i))/.004)
    if(!share)continue
    position.setY(i,position.getY(i)-rest*share)
    jaw.setY(i,jaw.getY(i)-open*share)
  }
  position.needsUpdate=jaw.needsUpdate=true
}

// Distance to the nearest of many points, up to a limit.
function nearest(points,limit){
  const cells=new Map(),key=(x,y,z)=>x+','+y+','+z,cell=v=>Math.floor(v/limit)
  for(const v of points){
    const k=key(cell(v.x),cell(v.y),cell(v.z))
    if(!cells.has(k))cells.set(k,[])
    cells.get(k).push(v)
  }
  return v=>{
    let best=limit*limit
    const x=cell(v.x),y=cell(v.y),z=cell(v.z)
    for(let i=-1;i<2;i++)for(let j=-1;j<2;j++)for(let k=-1;k<2;k++)
      for(const q of cells.get(key(x+i,y+j,z+k))??[])best=Math.min(best,q.distanceToSquared(v))
    return Math.sqrt(best)
  }
}
// Skin pressed under solid cloth pokes through it once a joint bends. Remove
// it, keeping a margin inside every neckline, sleeve and hem. That margin sinks
// under the cloth towards the removed part, so its open edge stays level and
// skin under a chain or a strap, where nothing goes, stays as it is. The skin
// also has to meet the face, which keeps its shape.
export function hideCovered(mesh,garments,{reach=.03,margin=.022,sink=.006,face}={}){
  const {geometry}=mesh,{position,normal}=geometry.attributes,count=position.count
  const covers=garments.filter(g=>[g.material].flat().every(opaque)).map(g=>new MeshBVH(g.geometry,{indirect:true}))
  if(!covers.length)return 0
  const ray=new T.Ray(),p=new T.Vector3(),points=Array.from({length:count},(_,i)=>new T.Vector3().fromBufferAttribute(position,i))
  const covered=new Uint8Array(count)
  for(let i=0;i<count;i++){
    ray.direction.fromBufferAttribute(normal,i).normalize()
    // Fitted cloth can already sit slightly inside the skin.
    ray.origin.copy(points[i]).addScaledVector(ray.direction,-.004)
    if(covers.some(bvh=>bvh.raycastFirst(ray,T.DoubleSide,0,reach+.004)))covered[i]=1
  }
  const toOpening=nearest(points.filter((_,i)=>!covered[i]),margin)
  const hidden=covered.map((c,i)=>c&&toOpening(points[i])>=margin?1:0)
  const toHidden=nearest(points.filter((_,i)=>hidden[i]),margin),fixed=new Set(),at=v=>v.toArray().map(x=>Math.round(x*1e5)).join()
  if(face)for(let i=0,a=face.geometry.attributes.position;i<a.count;i++)fixed.add(at(p.fromBufferAttribute(a,i)))
  for(let i=0;i<count;i++)if(covered[i]&&!fixed.has(at(points[i]))){
    const depth=sink*T.MathUtils.smoothstep(margin-toHidden(points[i]),0,margin)
    if(depth)p.fromBufferAttribute(normal,i).normalize().multiplyScalar(-depth).add(points[i]).toArray(position.array,3*i)
  }
  covered.set(hidden)
  position.needsUpdate=true
  const index=geometry.index.array,ids=[]
  for(let i=0;i<index.length;i+=3)if(!(covered[index[i]]&&covered[index[i+1]]&&covered[index[i+2]]))ids.push(index[i],index[i+1],index[i+2])
  const removed=(index.length-ids.length)/3
  if(removed&&ids.length)mesh.geometry=subset(geometry,ids)
  return removed
}

// The rig is assembled on a neutral head, so a resting fit arrives as one more
// shape. Add it to the mesh and drop the target.
export function bakeShape(mesh,name){
  const {position,normal}=mesh.geometry?.morphAttributes??{}
  const index=mesh.morphTargetDictionary?.[name]??position?.findIndex(a=>a.name===name)??-1
  if(index<0||!position?.[index])return
  for(const [key,targets] of Object.entries({position,normal})){
    const base=mesh.geometry.attributes[key],[delta]=targets?.splice(index,1)??[]
    if(!base||!delta)continue
    for(let i=0;i<base.count;i++)for(let k=0;k<3;k++)base.setComponent(i,k,base.getComponent(i,k)+delta.getComponent(i,k))
    base.needsUpdate=true
  }
  if(mesh.morphTargetDictionary){
    const names=Object.entries(mesh.morphTargetDictionary).filter(([n])=>n!==name).sort((a,b)=>a[1]-b[1])
    mesh.morphTargetDictionary=Object.fromEntries(names.map(([n],i)=>[n,i]))
  }
  mesh.morphTargetInfluences?.splice(index,1)
}

// Viewers cannot widen a hair to a whole pixel and fade it, as the editor does,
// so thin ones break into dots. Do it once here: wider hairs, as much clearer.
export function softFibers(root,widen=2.2){
  for(const [name,ring] of [['Articulated lashes',2],['Fitted brow fibers',4]])root.traverse(mesh=>{
    if((mesh.material?.name||mesh.name)!==name)return
    const {position,color}=mesh.geometry.attributes
    if(color?.itemSize!==4||position.count%ring)return
    const center=new T.Vector3(),p=center.clone()
    for(let i=0;i<position.count;i+=ring){
      center.set(0,0,0)
      for(let k=0;k<ring;k++)center.addScaledVector(p.fromBufferAttribute(position,i+k),1/ring)
      for(let k=0;k<ring;k++){
        p.fromBufferAttribute(position,i+k).sub(center).multiplyScalar(widen).add(center)
        position.setXYZ(i+k,p.x,p.y,p.z)
        color.setW(i+k,color.getW(i+k)/widen)
      }
    }
    mesh.material.transparent=true
    position.needsUpdate=color.needsUpdate=true
  })
}
