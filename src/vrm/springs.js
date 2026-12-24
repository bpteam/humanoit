import * as T from 'three'
import {MeshBVH} from 'three-mesh-bvh'
import {chains as groupLocks} from '../hair-studio/locks/game-rig.js'
import {N} from '../hair-studio/curves.js'

const smooth=(a,b,x)=>T.MathUtils.smoothstep(x,a,b)
const clamp=T.MathUtils.clamp
const world=node=>node.getWorldPosition(new T.Vector3())
const quantile=(values,q)=>values.length?Float64Array.from(values).sort()[Math.floor(q*(values.length-1))]:0

// Every added joint is aligned with the world axes in the bind pose.
function chain(parent,name,points){
  const nodes=[]
  for(const [i,p] of points.entries()){
    const bone=new T.Bone()
    bone.name=name+'_'+(i===points.length-1?'end':i+1)
    parent.updateWorldMatrix(true,false)
    new T.Matrix4().copy(parent.matrixWorld).invert().multiply(new T.Matrix4().makeTranslation(p))
      .decompose(bone.position,bone.quaternion,bone.scale)
    parent.add(bone)
    bone.updateWorldMatrix(false,false)
    nodes.push(bone)
    parent=bone
  }
  return nodes
}

// A joint that copies part of a thigh's rotation. A skirt hung from it clears
// the lap in a deep bend, which collisions alone cannot do.
function follower(parent,source,name,weight,constraints){
  const node=new T.Bone(),matrix=new T.Matrix4()
  node.name=name
  // The constraint applies the source's local delta, so share its axes.
  matrix.compose(world(source),source.getWorldQuaternion(new T.Quaternion()),new T.Vector3(1,1,1))
  parent.updateWorldMatrix(true,false)
  matrix.premultiply(parent.matrixWorld.clone().invert()).decompose(node.position,node.quaternion,node.scale)
  parent.add(node)
  node.updateWorldMatrix(false,false)
  constraints.push({node,source,weight})
  return node
}

// Rows are [joint, weight] pairs. Keep the strongest four.
function writeRow(geometry,i,rows){
  const sum=new Map()
  for(const [joint,w] of rows)if(w>1e-5)sum.set(joint,(sum.get(joint)??0)+w)
  const best=[...sum].sort((a,b)=>b[1]-a[1]).slice(0,4)
  const total=best.reduce((s,r)=>s+r[1],0)
  const {skinIndex,skinWeight}=geometry.attributes
  for(let j=0;j<4;j++){
    skinIndex.array[4*i+j]=best[j]?.[0]??0
    skinWeight.array[4*i+j]=best[j]?best[j][1]/total:0
  }
}
function readRow({attributes:{skinIndex,skinWeight}},i,scale){
  const rows=[]
  for(let j=0;j<4;j++)if(skinWeight.array[4*i+j]>0)rows.push([skinIndex.array[4*i+j],skinWeight.array[4*i+j]*scale])
  return rows
}
// A mesh gets its own joint palette once it needs extra joints. Nothing else
// in the character pays for the hair or a hem.
function extend(mesh,nodes){
  const bones=[...mesh.skeleton.bones]
  const ids=nodes.map(node=>{
    const known=bones.indexOf(node)
    return known<0?bones.push(node)-1:known
  })
  mesh.bind(new T.Skeleton(bones),new T.Matrix4())
  return ids
}
// Share of each joint along a chain. A segment follows the joint at its top
// and bends smoothly into the next one.
export function along(stops,t){
  const last=stops.length-2
  if(t<=stops[0])return [[-1,1]]
  let k=0
  while(k<last&&t>stops[k+1])k++
  const u=clamp((t-stops[k])/(stops[k+1]-stops[k]||1),0,1),before=.5*(1-smooth(0,.5,u))
  const after=k<last ? .5*smooth(.5,1,u) : 0
  return [[k-1,before],[k,1-before-after],[k+1,after]]
}

// Blended cards write no depth, so far locks show through near ones and dark
// hair turns grey. A solid pass covers the head and a blended one on top keeps
// the tips soft. Cards have no self-shadowing, hence the weaker highlights.
function hairMaterials(source,soft){
  source.specularIntensity=.35
  const solid=source.clone()
  Object.assign(solid,{name:'Hair solid',transparent:false,depthWrite:true,alphaTest:soft?.35:.15})
  return soft?[solid,source]:solid
}

// `strands` holds the single hairs. A groom that the editor draws from strands
// alone drops the cards, a hybrid one keeps them underneath.
export function hairSprings(out,head,cards,frames,groups,groom,{chains,joints,soft},strands){
  const source=out.getObjectByName('Baked hair cards')
  if(!source)return []
  const {position}=source.geometry.attributes
  if(cards?.lockIds.length!==position.count)throw Error('The hair changed during export. Try again.')
  source.updateWorldMatrix(true,false)
  const layers=[]
  const layer=(geometry,material,name,{lockIds,stations},matrix)=>{
    geometry.applyMatrix4(matrix)
    const mesh=new T.SkinnedMesh(geometry,material),count=geometry.attributes.position.count
    mesh.name=name
    out.add(mesh)
    geometry.setAttribute('skinIndex',new T.BufferAttribute(new Uint16Array(count*4),4))
    geometry.setAttribute('skinWeight',new T.BufferAttribute(new Float32Array(count*4),4))
    mesh.bind(new T.Skeleton([head]),new T.Matrix4())
    layers.push({mesh,lockIds,stations})
  }
  if(!strands||groom.renderMode!=='strands'){
    // Both passes draw the same triangles.
    if(soft)for(const i of [0,1])source.geometry.addGroup(0,source.geometry.index.count,i)
    layer(source.geometry,hairMaterials(source.material,soft),'Hair',cards,source.matrixWorld)
  }
  if(strands)layer(strands.mesh.geometry,strands.mesh.material,'Hair strands',strands,frames.matrix)
  source.removeFromParent()
  // Lock paths are in portrait space, a translated copy of model space with
  // the head's own rotation. The rest matrix of the source mesh bridges both.
  const point=(lock,j)=>new T.Vector3().fromArray(frames.centers,3*(lock*N+j)).applyMatrix4(frames.matrix)
  const springs=[],owner=new Map()
  const stiffness=clamp(groom.stiffness??50,0,100)/100,damping=clamp(groom.damping??50,0,100)/100
  for(const [c,members] of groupLocks(frames.centers,groups,chains).entries()){
    const total=members.reduce((n,i)=>n+groups[i].length,0)
    const mean=j=>members.reduce((p,i)=>p.addScaledVector(point(i,j),groups[i].length/total),new T.Vector3())
    let length=0
    for(let j=1;j<N;j++)length+=mean(j).distanceTo(mean(j-1))
    // Close-cropped hair has no visible swing and only costs time.
    if(length<.04)continue
    const count=length<.12?2:joints
    const stops=Array.from({length:count+1},(_,i)=>Math.round(2+(N-3)*i/count))
    const nodes=chain(head,'Hair'+(c+1),stops.map(mean)),ids=layers.map(({mesh})=>extend(mesh,nodes.slice(0,-1)))[0]
    for(const lock of members)owner.set(lock,{stops,ids})
    // The runtime adds stiffness*dt metres per frame. Around 2 that is most of a
    // short joint, so a head turn moved the tips by about 2 mm.
    springs.push({name:'Hair '+(c+1),nodes,hitRadius:.012,stiffness:.15+.5*stiffness,
      dragForce:.25+.45*damping,gravityPower:.06*clamp(length/.3,0,1)})
  }
  // Every layer lists the same joints in the same order.
  for(const {mesh,lockIds,stations} of layers)for(let i=0;i<lockIds.length;i++){
    const row=owner.get(lockIds[i])
    writeRow(mesh.geometry,i,row?along(row.stops,stations[i]).map(([k,w])=>[k<0?0:row.ids[k],w]):[[0,1]])
  }
  // Hair has far more vertices than the body, so its weights take 16 bits.
  for(const {mesh:{geometry}} of layers){
    const packed=Uint16Array.from(geometry.attributes.skinWeight.array,w=>Math.round(65535*w))
    geometry.setAttribute('skinWeight',new T.BufferAttribute(packed,4,true))
  }
  return springs
}

// Skin and clothes share one spatial field, so a shirt follows the body below
// it without a separate fit.
export function breastSprings(out,chest,apexes,physics){
  const springs=[],fields=[]
  for(const {side,apex,root,width,height} of apexes){
    const name=(side>0?'Left':'Right')+'Breast'
    const nodes=chain(chest,name,[root,apex])
    fields.push({side,apex,root,width,height,node:nodes[0]})
    springs.push({name,nodes,hitRadius:0,stiffness:1+2.5*(physics.firmness??50)/100+1.5*(physics.support??10)/100,
      dragForce:.2+.5*(physics.damping??35)/100,gravityPower:0,free:true})
  }
  if(!fields.length)return springs
  const p=new T.Vector3()
  out.traverse(mesh=>{
    if(!mesh.isSkinnedMesh||mesh.name.startsWith('Hair'))return
    const {position}=mesh.geometry.attributes
    let ids
    for(let i=0;i<position.count;i++){
      p.fromBufferAttribute(position,i)
      for(const [k,f] of fields.entries()){
        const w=.85*breastWeight(p,f)
        if(w<.004)continue
        ids??=extend(mesh,fields.map(f=>f.node))
        writeRow(mesh.geometry,i,[...readRow(mesh.geometry,i,1-w),[ids[k],w]])
      }
    }
  })
  return springs
}
export function breastWeight(p,{side,apex,root,width,height}){
  const x=side*p.x
  if(x<=0)return 0
  const u=(p.x-apex.x)/width,v=(p.y-apex.y)/height
  return smooth(0,.03,x)*(1-smooth(.2,1,Math.hypot(u,v)))*smooth(root.z-.01,apex.z-.01,p.z)
}

function distances(mesh,bvh,below=Infinity){
  const {position}=mesh.geometry.attributes,p=new T.Vector3(),hit={}
  return Float32Array.from({length:position.count},(_,i)=>{
    p.fromBufferAttribute(position,i)
    return p.y>below?0:bvh.closestPointToPoint(p,hit)?hit.distance:0
  })
}
// A skirt crosses the gap between the legs only in front and behind.
// Trousers also have cloth on the inside of each leg.
export function isSkirt(points,{hip,leg}){
  let low=0,inner=0
  for(const p of points){
    if(p.y>hip-.16)continue
    low++
    if(Math.abs(p.x)<.65*leg.x&&Math.abs(p.z-leg.z)<.05)inner++
  }
  return low>30&&inner/low<.04
}
function hem(id,meshes,bvh,bone,{hip,leg},{sectors},constraints){
  const top=hip-.01,rows=[]
  for(const mesh of meshes){
    const d=distances(mesh,bvh,top),{position}=mesh.geometry.attributes
    for(let i=0;i<position.count;i++){
      const p=new T.Vector3().fromBufferAttribute(position,i)
      if(p.y<top)rows.push({mesh,i,p,d:d[i],angle:Math.atan2(p.x,p.z-leg.z)})
    }
  }
  if(!rows.length||!isSkirt(rows.map(r=>r.p),{hip,leg}))return null
  const bottom=quantile(rows.map(r=>r.p.y),.02)
  if(top-bottom<.1||quantile(rows.filter(r=>r.p.y<bottom+.3*(top-bottom)).map(r=>r.d),.5)<.018)return null
  const turn=2*Math.PI/sectors,wrap=a=>Math.atan2(Math.sin(a),Math.cos(a))
  const columns=[],hips=bone('Hips'),left=bone('LeftUpperLeg'),right=bone('RightUpperLeg')
  const sides=[follower(hips,right,'Cloth'+id+'_right',.8,constraints),null,follower(hips,left,'Cloth'+id+'_left',.8,constraints)]
  sides[1]=follower(follower(hips,left,'Cloth'+id+'_middle1',.4,constraints),right,'Cloth'+id+'_middle2',.4,constraints)
  for(let s=0;s<sectors;s++){
    const near=rows.filter(r=>Math.abs(wrap(r.angle-s*turn))<.6*turn)
    // An open coat has no cloth in front. Its neighbors cover the edges.
    if(near.length<8)continue
    const end=quantile(near.map(r=>r.p.y),.03)
    if(top-end<.08)continue
    const count=top-end>.45?4:3
    const stops=Array.from({length:count+1},(_,i)=>(top-end)*i/count)
    const points=stops.map(drop=>{
      const level=top-drop,sorted=near.map(r=>[Math.abs(r.p.y-level)+.15*Math.abs(wrap(r.angle-s*turn)),r]).sort((a,b)=>a[0]-b[0]).slice(0,8)
      const mean=sorted.reduce((sum,[,r])=>sum.add(r.p),new T.Vector3()).divideScalar(sorted.length)
      mean.y=level
      return mean
    })
    columns.push({s,stops,nodes:chain(sides[1+(Math.abs(Math.sin(s*turn))<.3?0:Math.sign(Math.sin(s*turn)))],'Cloth'+id+'_'+(s+1),points)})
  }
  if(!columns.length)return null
  const palette=new Map(meshes.map(mesh=>[mesh,columns.map(c=>extend(mesh,c.nodes.slice(0,-1)))]))
  for(const {mesh,i,p,angle} of rows){
    const near=columns.map((c,k)=>[Math.abs(wrap(angle-c.s*turn))/turn,k]).sort((a,b)=>a[0]-b[0]).slice(0,2)
    const total=near.reduce((sum,[d])=>sum+Math.max(0,1-d),0)
    const free=smooth(0,1,(top-p.y)/columns[near[0][1]].stops[1])
    const row=readRow(mesh.geometry,i,1-free)
    for(const [d,k] of near){
      const share=total?Math.max(0,1-d)/total:k===near[0][1]?1:0
      for(const [j,w] of along(columns[k].stops,top-p.y))row.push([palette.get(mesh)[k][Math.max(0,j)],free*share*w])
    }
    writeRow(mesh.geometry,i,row)
  }
  return columns.map(c=>({name:'Cloth '+id+' '+(c.s+1),nodes:c.nodes,hitRadius:.055,stiffness:.7,dragForce:.45,gravityPower:.12}))
}
// Ribbon tails, veils and similar pieces hang off the body as separate parts.
function pieces(geometry){
  const {position}=geometry.attributes,index=geometry.index.array
  const parent=Int32Array.from({length:position.count},(_,i)=>i),seen=new Map()
  const find=i=>{while(parent[i]!==i)i=parent[i]=parent[parent[i]];return i}
  for(let i=0;i<position.count;i++){
    const key=[0,1,2].map(j=>Math.round(position.array[3*i+j]*1e5)).join()
    if(seen.has(key))parent[find(i)]=find(seen.get(key));else seen.set(key,i)
  }
  for(let i=0;i<index.length;i+=3){
    parent[find(index[i+1])]=find(index[i])
    parent[find(index[i+2])]=find(index[i])
  }
  const out=new Map()
  for(let i=0;i<position.count;i++){
    const id=find(i)
    if(!out.has(id))out.set(id,[])
    out.get(id).push(i)
  }
  return [...out.values()]
}
function hanging(id,mesh,bvh,neck){
  const {position}=mesh.geometry.attributes,springs=[]
  let d
  for(const part of pieces(mesh.geometry)){
    const y=i=>position.getY(i),heights=part.map(y),top=quantile(heights,1),bottom=quantile(heights,0)
    if(part.length<12||top-bottom<.1)continue
    d??=distances(mesh,bvh)
    if(quantile(part.map(i=>d[i]),.5)<.03)continue
    const share=new Map()
    for(const i of part)if(y(i)>top-.02)for(const [j,w] of readRow(mesh.geometry,i,1))share.set(j,(share.get(j)??0)+w)
    const anchor=[...share].sort((a,b)=>b[1]-a[1])[0][0],bone=mesh.skeleton.bones[anchor]
    // Hats and shoes stand off the body too, but they are rigid.
    if(/Leg|Foot|Toes|Hand|Thumb|Index|Middle|Ring|Little/.test(bone.name)||bone.name==='Head'&&bottom>neck)continue
    const count=3,stops=Array.from({length:count+1},(_,i)=>(top-bottom)*i/count)
    const nodes=chain(bone,'Cloth'+id+'_'+(springs.length+1),stops.map(drop=>{
      const near=part.map(i=>[Math.abs(y(i)-(top-drop)),i]).sort((a,b)=>a[0]-b[0]).slice(0,8)
      return near.reduce((p,[,i])=>p.add(new T.Vector3().fromBufferAttribute(position,i)),new T.Vector3()).divideScalar(near.length)
    }))
    const ids=extend(mesh,nodes.slice(0,-1))
    for(const i of part)writeRow(mesh.geometry,i,along(stops,top-y(i)).map(([k,w])=>[k<0?anchor:ids[k],w]))
    springs.push({name:'Cloth '+id+' '+(springs.length+1),nodes,hitRadius:.01,stiffness:.6,dragForce:.4,gravityPower:.15})
  }
  return springs
}
// All regions of a garment share one mesh, with a material for each group.
function metal({geometry,material},i){
  if(!Array.isArray(material))return material.metalness>.5
  const at=geometry.index.array.indexOf(i),group=geometry.groups.find(g=>at>=g.start&&at<g.start+g.count)
  return material[group?.materialIndex]?.metalness>.5
}
// A thin metal ring round the neck rests on the skin, so it never counts as
// hanging. Let its front swing from the collarbones and take the pendant along.
export function necklace(id,meshes,bvh,chest,neck){
  const point=({mesh,i})=>new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,i)
  const parts=meshes.flatMap(mesh=>pieces(mesh.geometry).map(part=>{
    const rows=part.map(i=>({mesh,i})),box=new T.Box3().setFromPoints(rows.map(point))
    return {mesh,rows,box,size:box.getSize(new T.Vector3())}
  }))
  const ring=parts.find(({mesh,rows,box:{min,max},size})=>min.x<neck.x-.03&&max.x>neck.x+.03&&
    min.z<neck.z&&max.z>neck.z&&min.y<neck.y&&max.y>neck.y-.05&&size.y>.08&&size.y<.35&&metal(mesh,rows[0].i))
  if(!ring)return []
  const front=ring.rows.map(row=>({...row,p:point(row)})).filter(({p})=>p.z>neck.z).sort((a,b)=>a.p.y-b.p.y)
  const low=front[0].p,length=Math.min(.08,.55*ring.size.y),top=low.y+length
  const charms=parts.filter(({box,size})=>Math.max(size.x,size.y,size.z)<.06&&box.distanceToPoint(low)<.012)
  const hung=charms.length?charms.flatMap(c=>c.rows.map(point)):front.slice(0,8).map(r=>r.p)
  const middle=new T.Box3().setFromPoints(hung).getCenter(new T.Vector3()),hit=bvh.closestPointToPoint(middle,{})
  const level=front.filter(({p})=>Math.abs(p.y-top)<.01)
  if(!hit||!level.length)return []
  const pivot=new T.Vector3(low.x,top,level.reduce((sum,{p})=>sum+p.z,0)/level.length)
  const nodes=chain(chest,'Necklace'+id,[pivot,middle])
  const palette=new Map([ring.mesh,...charms.map(c=>c.mesh)].map(mesh=>[mesh,extend(mesh,nodes.slice(0,1))[0]]))
  for(const {mesh,i,p} of front){
    const w=smooth(0,.6,(top-p.y)/length)
    if(w)writeRow(mesh.geometry,i,[...readRow(mesh.geometry,i,1-w),[palette.get(mesh),w]])
  }
  for(const {mesh,rows} of charms)for(const {i} of rows)writeRow(mesh.geometry,i,[[palette.get(mesh),1]])
  // The torso capsule is too coarse here. A ball just under the skin keeps the
  // pendant out of the chest and lets it slide sideways or fall forward.
  const radius=.05,center=hit.point.clone().addScaledVector(middle.clone().sub(hit.point).normalize(),-radius)
  return [{name:'Necklace '+id,nodes,hitRadius:.02,stiffness:2,dragForce:.2,gravityPower:.4,free:true,
    colliders:[{name:'Necklace '+id,node:chest,a:center,b:center,radius}]}]
}
export function clothSprings(out,body,bone,budget,constraints){
  const garments=new Map()
  out.traverse(mesh=>{
    const info=mesh.userData.ultrahumanGarment
    if(!mesh.isSkinnedMesh||!info)return
    if(!garments.has(info.id))garments.set(info.id,[])
    garments.get(info.id).push(mesh)
  })
  if(!garments.size)return []
  const bvh=new MeshBVH(body,{indirect:true}),springs=[]
  const hip=world(bone('Hips')).y,leg=world(bone('LeftUpperLeg')),neck=world(bone('Neck'))
  leg.x=Math.abs(leg.x)
  let id=0
  for(const meshes of garments.values()){
    id++
    springs.push(...hem(id,meshes,bvh,bone,{hip,leg},budget,constraints)??meshes.flatMap((mesh,i)=>hanging(id+(i?'_'+i:''),mesh,bvh,neck.y)))
    springs.push(...necklace(id,meshes,bvh,bone('UpperChest'),neck))
  }
  return springs
}

// Fit simple shapes to the skin each joint owns.
export function bodyColliders(body,bones,bone){
  const {position,skinIndex,skinWeight}=body.attributes,owned=bones.map(()=>[])
  for(let i=0;i<position.count;i++){
    let best=0
    for(let j=1;j<4;j++)if(skinWeight.array[4*i+j]>skinWeight.array[4*i+best])best=j
    owned[skinIndex.array[4*i+best]]?.push(new T.Vector3().fromBufferAttribute(position,i))
  }
  const points=name=>owned[bones.indexOf(bone(name))]
  const colliders=[]
  const add=(name,a,b,radius)=>{
    if(!(radius>.005))return
    colliders.push({name,node:bone(name),a,b,radius})
  }
  for(const name of ['Hips','Spine','Chest','UpperChest','Head']){
    const p=points(name)
    if(p.length<20)continue
    const range=k=>[quantile(p.map(v=>v.getComponent(k)),.06),quantile(p.map(v=>v.getComponent(k)),.94)]
    const [x0,x1]=range(0),[z0,z1]=range(2)
    const y=name==='Head'?quantile(p.map(v=>v.y),1)-.5*(x1-x0):quantile(p.map(v=>v.y),.5)
    const along=x1-x0>z1-z0,radius=.5*Math.min(x1-x0,z1-z0),spread=.5*Math.abs(x1-x0-z1+z0)
    const middle=new T.Vector3(.5*(x0+x1),y,.5*(z0+z1)),offset=along?new T.Vector3(spread,0,0):new T.Vector3(0,0,spread)
    add(name,middle.clone().sub(offset),middle.add(offset),radius)
  }
  const limbs=[['Neck','Head']]
  for(const s of ['Left','Right'])limbs.push([s+'UpperArm',s+'LowerArm'],[s+'LowerArm',s+'Hand'],[s+'UpperLeg',s+'LowerLeg'],[s+'LowerLeg',s+'Foot'])
  for(const [name,to] of limbs){
    const a=world(bone(name)),b=world(bone(to)),line=new T.Line3(a,b),q=new T.Vector3()
    add(name,a,b,quantile(points(name).map(p=>line.closestPointToPoint(p,true,q).distanceTo(p)),name.endsWith('Leg')?.75:.5))
  }
  return colliders
}

// Garments copy weights from the nearest skin, which jumps between an arm and
// the torso. Average them over the cloth so its edges bend evenly.
export function smoothWeights(mesh,passes=6){
  const {geometry}=mesh,{position,skinIndex,skinWeight}=geometry.attributes,index=geometry.index.array
  const n=position.count,joints=mesh.skeleton.bones.length,weld=new Int32Array(n),seen=new Map()
  for(let i=0;i<n;i++){
    const key=[0,1,2].map(j=>Math.round(position.array[3*i+j]*1e5)).join()
    if(!seen.has(key))seen.set(key,seen.size)
    weld[i]=seen.get(key)
  }
  const count=seen.size,edges=new Set()
  for(let i=0;i<index.length;i+=3)for(let j=0;j<3;j++){
    const a=weld[index[i+j]],b=weld[index[i+(j+1)%3]]
    if(a!==b)edges.add(Math.min(a,b)*count+Math.max(a,b))
  }
  let current=new Float32Array(count*joints)
  for(let i=0;i<n;i++){
    const row=weld[i]*joints
    current.fill(0,row,row+joints)
    for(let j=0;j<4;j++)current[row+skinIndex.array[4*i+j]]+=skinWeight.array[4*i+j]
  }
  for(let pass=0;pass<passes;pass++){
    const next=current.slice(),degree=new Float32Array(count).fill(1)
    for(const edge of edges){
      const a=Math.floor(edge/count),b=edge%count
      degree[a]++;degree[b]++
      for(let j=0;j<joints;j++){
        next[a*joints+j]+=current[b*joints+j]
        next[b*joints+j]+=current[a*joints+j]
      }
    }
    for(let i=0;i<count;i++)for(let j=0;j<joints;j++)next[i*joints+j]/=degree[i]
    current=next
  }
  for(let i=0;i<n;i++){
    const row=[]
    for(let j=0;j<joints;j++)if(current[weld[i]*joints+j]>0)row.push([j,current[weld[i]*joints+j]])
    writeRow(geometry,i,row)
  }
}

// Convert to node space while the skeleton is still in its bind pose. The
// returned function only adds node indices once the file has them.
// Runtimes push a joint out of a collider on the first frame. Give each joint
// the room it has, and skip a collider the rest shape already touches.
// A spring's own colliders apply to that spring alone.
export function springExtension(springs,body){
  const colliders=[...body,...springs.flatMap(s=>s.colliders??[])]
  const line=new T.Line3(),q=new T.Vector3(),local=(node,p)=>node.worldToLocal(p.clone()).toArray()
  const shapes=colliders.map(({node,a,b,radius})=>({node,
    shape:a===b?{sphere:{offset:local(node,a),radius:radius/node.getWorldScale(q).x}}:
      {capsule:{offset:local(node,a),radius:radius/node.getWorldScale(q).x,tail:local(node,b)}}}))
  const rows=springs.map(({name,nodes,hitRadius,stiffness,dragForce,gravityPower,free,colliders:own=[]})=>{
    const tips=nodes.slice(1).map(world)
    const gaps=colliders.map((collider,i)=>{
      if(i<body.length?free:!own.includes(collider))return [0]
      const {a,b,radius}=collider
      line.set(a,b)
      return tips.map(p=>(a===b?a:line.closestPointToPoint(p,true,q)).distanceTo(p)-radius)
    })
    const groups=gaps.flatMap((row,i)=>Math.min(...row)>0?[i]:[])
    return {name,nodes,colliderGroups:groups,joints:tips.map((_,j)=>({
      hitRadius:Math.min(hitRadius,...groups.map(i=>gaps[i][j])),stiffness,dragForce,gravityPower,gravityDir:[0,-1,0]}))}
  })
  return index=>({specVersion:'1.0',
    colliders:shapes.map(({node,shape})=>({node:index(node),shape})),
    colliderGroups:colliders.map(({name},i)=>({name,colliders:[i]})),
    springs:rows.map(({name,nodes,colliderGroups,joints})=>({name,colliderGroups,
      joints:nodes.map((node,i)=>({node:index(node),...joints[i]}))}))})
}
