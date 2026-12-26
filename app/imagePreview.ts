// Decode once with EXIF orientation. Always redraw from the source, including retries.
export async function imagePreview(file:File){
  if(file.size<=524288||!/\.(png|jpe?g|webp)$/i.test(file.name))return
  const image=await createImageBitmap(file,{imageOrientation:'from-image'})
  try{
    const canvas=document.createElement('canvas')
    const ctx=canvas.getContext('2d')
    if(!ctx)return
    for(const [edge,quality] of [[1568,.9],[1568,.76],[1280,.72],[960,.68],[640,.6]]){
      const scale=Math.min(1,edge/Math.max(image.width,image.height))
      canvas.width=Math.max(1,Math.round(image.width*scale))
      canvas.height=Math.max(1,Math.round(image.height*scale))
      ctx.fillStyle='#fff'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      const jpeg=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',quality))
      if(jpeg?.type==='image/jpeg'&&jpeg.size&&jpeg.size<=524288)return jpeg
    }
  }finally{image.close()}
}
