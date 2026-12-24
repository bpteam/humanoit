import * as T from 'three'

// VRM has no place for lights, so a viewer brings its own and the character
// looks different in each. Moviva reads this extension and uses these lights.
export const lookExtension='MOVIVA_avatar'

const round=x=>Math.round(1000*x)/1000

// The editor's current lights in the units of Three. Positions are relative
// to the point the light looks at.
export function viewerLight({hemi,activeKey,activeFill,edge}){
  const lamp=light=>{
    const position=light.position.clone().sub(light.target.position)
    // A close spot is measured at the lamp, a distant light at the subject.
    const intensity=light.intensity/(light.isSpotLight?position.lengthSq():1)
    return {enabled:light.visible&&intensity>0,color:'#'+light.color.getHexString(),intensity:round(intensity),position:position.toArray().map(round)}
  }
  const ambient=new T.Color().lerpColors(hemi.groundColor,hemi.color,.5)
  return {toneMapping:'none',exposure:1,
    environment:{enabled:hemi.intensity>0,color:'#'+ambient.getHexString(),intensity:round(hemi.intensity)},
    lighting:{key:lamp(activeKey),fill:lamp(activeFill),rim:lamp(edge)},
    reflections:0,shadows:true,shadowStrength:round(activeKey.shadow.intensity),shadowBlur:10,minPixelRatio:2}
}

// The same lights as the hair shader reads them: direction to the lamp and
// linear color times intensity.
export function hairLight({hemi,activeKey,activeFill,edge,back}){
  const power=(color,k)=>color.toArray().map(c=>c*k)
  return {dome:power(hemi.color,hemi.intensity),lamps:[activeKey,activeFill,edge,back].map(light=>{
    const offset=light.position.clone().sub(light.target.position)
    return {direction:offset.toArray(),color:power(light.color,light.visible?light.intensity/(light.isSpotLight?offset.lengthSq():1):0)}
  })}
}
