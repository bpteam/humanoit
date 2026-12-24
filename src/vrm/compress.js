import {MeshoptEncoder} from 'meshoptimizer/meshopt_encoder.module.js'
import {chunks,writeGlb} from '../rig/sparse.js'

const extension='EXT_meshopt_compression'
const bytesOf={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4},width={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16}
// Steps per unit. A position keeps 0.015 mm, a direction about 0.1 degrees.
// The dropped bits are noise that would not compress.
const steps={POSITION:2**16,NORMAL:2**9,TANGENT:2**9},shapeSteps={POSITION:2**17,NORMAL:2**9}
const align=n=>Math.ceil(n/4)*4

// Pack the geometry of a finished GLB. Images and everything else stay as they
// are, and viewers need EXT_meshopt_compression to open the file.
export async function compressGlb(bytes){
  await MeshoptEncoder.ready
  const {json,bin}=chunks(bytes),{accessors,bufferViews:views}=json,plans=new Map()
  const plan=(id,mode,stride,step)=>{
    // A view with several users has no single layout to encode.
    if(plans.has(id))return plans.set(id,null)
    plans.set(id,{mode,stride,step})
  }
  const seen=new Set()
  function use(id,mode,step){
    if(id===undefined||seen.has(id))return
    seen.add(id)
    const a=accessors[id],size=bytesOf[a.componentType]*width[a.type]
    step=a.componentType===5126?step:undefined
    if(a.bufferView!==undefined)plan(a.bufferView,a.byteOffset?null:mode,views[a.bufferView].byteStride??size,step)
    if(a.sparse){
      plan(a.sparse.indices.bufferView,'INDICES',bytesOf[a.sparse.indices.componentType])
      plan(a.sparse.values.bufferView,'ATTRIBUTES',size,step)
    }
    if(step)for(const key of ['min','max'])a[key]=a[key]?.map(v=>Math.round(v*step)/step)
  }
  for(const p of json.meshes.flatMap(m=>m.primitives)){
    use(p.indices,(p.mode??4)===4?'TRIANGLES':'INDICES')
    for(const [name,id] of Object.entries(p.attributes))use(id,'ATTRIBUTES',steps[name])
    for(const target of p.targets??[])for(const [name,id] of Object.entries(target))use(id,'ATTRIBUTES',shapeSteps[name])
  }
  const parts=[]
  let size=0,plain=0
  const store=data=>{const at=size;parts.push([at,data]);size+=align(data.length);return at}
  for(const [i,view] of views.entries()){
    const source=bin.slice(view.byteOffset??0,(view.byteOffset??0)+view.byteLength),p=plans.get(i)
    const count=p&&source.length/p.stride
    let packed
    if(p?.mode&&Number.isInteger(count)&&!(p.mode==='ATTRIBUTES'&&p.stride%4)&&!(p.mode==='TRIANGLES'&&count%3)){
      if(p.step){
        const values=new Float32Array(source.buffer)
        for(let k=0;k<values.length;k++)values[k]=Math.round(values[k]*p.step)/p.step
      }
      packed=MeshoptEncoder.encodeGltfBuffer(source,count,p.stride,p.mode)
    }
    if(!packed||packed.length>=source.length){view.byteOffset=store(source);continue}
    view.extensions={...view.extensions,[extension]:{buffer:0,byteOffset:store(packed),byteLength:packed.length,byteStride:p.stride,count,mode:p.mode}}
    view.buffer=1;view.byteOffset=plain
    plain+=align(source.length)
  }
  if(!plain)return bytes
  const out=new Uint8Array(size)
  for(const [at,data] of parts)out.set(data,at)
  json.buffers=[{...json.buffers[0],byteLength:size},{byteLength:plain,extensions:{[extension]:{fallback:true}}}]
  for(const key of ['extensionsUsed','extensionsRequired'])json[key]=[...new Set([...json[key]??[],extension])]
  return writeGlb(json,out)
}
