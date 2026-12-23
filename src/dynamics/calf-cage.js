import {clamp,smooth} from '../math/mesh.js'
import {calfCover,profile,shinBones} from '../extremities/lower-leg-contours.js'

const ids=['medial','lateral','soleus','anterior']
const lo=.10,hi=.94

// The core follows the shank; two active layers, a fascial sheet and a
// softer subcutaneous ring ending in a skin membrane surround it. Material
// coordinates keep the embedding independent of current pose and world up.
export function calfCage(leg,padding,sides,rows,sliding=false){
  // In the moving model a thin low-shear layer separates the fascia
  // from the mobile padding. Opposing material points have independent
  // displacements but transmit normal and tangential traction.
  const levels=sliding?[0,.45,.873,.915,1]:[0,.45,.873,1]
  const rings=levels.length
  const {basis,layout,section}=leg
  const nodes=[],cells=[]
  const node=(j,i,r)=>rings*(j*sides+(i+sides)%sides)+r
  for(let j=0;j<=rows;j++){
    const t=lo+(hi-lo)*j/rows
    const [cx,cz,rx,rz]=section(t)
    const [bx,bz,bw,bd]=section(t,true)
    const [tibia,fibula]=shinBones.map((shape,i)=>{
      const [u,v,w,d]=profile(shape[3],100*t)
      const shift=i?Math.max(0,-bz-.022*basis.length):0
      return [(bx+u*bw-cx)/rx,(bz+v*bd+shift-cz)/rz,w*bw/rx,d*bd/rz]
    })
    let nearest=Infinity,attachment
    const start=nodes.length
    for(let i=0;i<sides;i++){
      const angle=i*2*Math.PI/sides,a=Math.cos(angle),b=Math.sin(angle)
      // An added layer goes outside the resting fascia. Increasing it
      // must not silently remove active material or move the bone shafts.
      const cover=padding*basis.length*calfCover(t,b)
      for(const [ring,f] of levels.entries()){
        const u=(tibia[0]+tibia[2]*a)*(1-f)+a*f
        const z=(tibia[1]+tibia[3]*b)*(1-f)+b*f
        if(ring===1){
          const distance=((u-fibula[0])/fibula[2])**2+((z-fibula[1])/fibula[3])**2
          if(distance<nearest){nearest=distance;attachment=nodes.length}
        }
        const weights=ids.map(id=>{
          const path=layout.paths[id]
          if(t*100<path[0][0]||t*100>path.at(-1)[0])return 0
          const [x,y,w,d]=profile(path,t*100)
          return Math.exp(-.64*(((u-x)/(w+.14))**2+((z-y)/(d+.14))**2))
        })
        if(sliding){
          // Secondary regions share the same volume as the four primary
          // groups. They do not create overlapping solid muscle meshes.
          const span=(lo,hi)=>smooth(lo,lo+.13,t)*smooth(hi,hi-.17,t)
          const path=(x,y,r)=>Math.exp(-((u-x)**2+(z-y)**2)/(r*r))
          weights.push(.84*path(-.17,-.27,.35)*span(.24,.86), // tibialis posterior
            .84*path(.72,-.11,.38)*span(.19,.91),            // fibular pair
            .77*path(-.37,-.46,.48)*span(.13,.73),           // long flexors
            .78*path(.53,.60,.35)*span(.20,.86))             // long extensors
        }
        const sum=Math.max(1,weights.reduce((a,b)=>a+b,0))
        const pad=ring===rings-1?cover:0
        nodes.push({position:[cx+u*rx+a*pad,t*basis.length,cz+z*rz+b*pad],ring,
          weights:weights.map(x=>x/sum),skin:ring===rings-1,fascia:ring===2,
          fixed:ring===0||j===0||j===rows})
      }
    }
    // The fibular shaft is narrower than the cell spacing. Constrain
    // the nearest deep node instead of fixing the overlying skin.
    if(nearest<5&&attachment>=start)nodes[attachment].fixed=true
  }
  // Six tets per annular brick. Always use the same diagonal on both
  // sides of a shared face, including the periodic cut at the back.
  for(let j=0;j<rows;j++)for(let i=0;i<sides;i++)for(let r=0;r<rings-1;r++){
    const v=k=>node(j+(k>>2),i+((k>>1)&1),r+(k&1))
    for(const a of [1,2,4])for(const b of [1,2,4])if(a!==b)
      cells.push({ids:[v(0),v(a),v(a+b),v(7)],cover:r>=2,glide:sliding&&r===2,braced:sliding&&r<2})
  }
  function embed({t,a,b}){
    const j0=clamp((t-lo)*rows/(hi-lo),0,rows),j=Math.min(Math.floor(j0),rows-1)
    const i0=Math.atan2(b,a)*sides/(2*Math.PI),i=Math.floor(i0)
    const u=i0-i,v=j0-j
    const end=rings-1
    const ids=[node(j,i,end),node(j,i+1,end),node(j+1,i,end),node(j+1,i+1,end)].map(i=>3*i)
    const w=[(1-u)*(1-v),u*(1-v),(1-u)*v,u*v]
    return {ids,w}
  }
  return {nodes,cells,node,embed,sides,rows,rings}
}
