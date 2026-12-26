import {Buffer} from 'node:buffer'
import {InputError} from './input.ts'

// Walk length-delimited segments, skipping EXIF and embedded thumbnails.
// Browser previews must be baseline JPEG with a frame, tables, scan and EOI.
function jpeg(b:Buffer,preview=false){
  if(b.length<4||b.readUInt16BE(0)!==0xffd8)return
  let frame:number[]|undefined,quant=false,huffman=false
  for(let i=2;i+4<=b.length;){
    if(b[i++]!==255)return
    while(b[i]===255)i++
    if(i+3>b.length)return
    const marker=b[i++],len=b.readUInt16BE(i)
    if(len<2||i+len>b.length)return
    if(preview&&marker===0xdb){
      if(len<67||(len-2)%65)return
      for(let j=i+2;j<i+len;j+=65)if(b[j]>3||b.subarray(j+1,j+65).includes(0))return
      quant=true
    }
    if(preview&&marker===0xc4){
      if(len<20)return
      for(let j=i+2;j<i+len;){
        if(j+17>=i+len||![0,1,2,3,16,17,18,19].includes(b[j++]))return
        let count=0,available=1
        for(let k=0;k<16;k++){
          const n=b[j++]
          count+=n
          available=2*available-n
          if(available<=0)return
        }
        if(!count||count>256||j+count>i+len)return
        j+=count
      }
      huffman=true
    }
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
      if(frame||len<11||len!==8+3*b[i+7]||(preview&&(marker!==0xc0||b[i+2]!==8)))return
      frame=[b.readUInt16BE(i+5),b.readUInt16BE(i+3)]
      if(!preview)return frame
    }
    if(marker===0xda){
      if(!quant||!huffman||!frame||len!==6+2*b[i+2]||i+len>=b.length-2||b.readUInt16BE(b.length-2)!==0xffd9)return
      for(let j=i+len;j<b.length-2;j++){
        if(b[j]===255&&b[j+1]!==0&&(b[j+1]<0xd0||b[j+1]>0xd7))return
      }
      return frame
    }
    i+=len
  }
}

function dimensions(mime:string,b:Buffer){
  if(b.length<30)return
  if(mime==='image/jpeg')return jpeg(b)
  if(mime==='image/png'&&b.toString('ascii',12,16)==='IHDR')return [b.readUInt32BE(16),b.readUInt32BE(20)]
  if(mime==='image/webp')switch(b.toString('latin1',12,16)){
    case 'VP8X':return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)]
    case 'VP8 ':return [b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383]
    case 'VP8L':return [1+(b.readUInt16LE(21)&16383),1+((b.readUInt32LE(21)>>>14)&16383)]
  }
}

export function validatePreview(mime:string,bytes:Uint8Array,preview:Uint8Array){
  const original=dimensions(mime,Buffer.from(bytes.buffer,bytes.byteOffset,bytes.length))
  const small=jpeg(Buffer.from(preview),true)
  if(!original||!small||Math.min(...original,...small)<1||
    Math.max(...small)>Math.min(1568,Math.max(...original))||Math.min(...small)>Math.min(...original)||
    Math.abs(Math.min(...original)*Math.max(...small)/Math.max(...original)-Math.min(...small))>1)
    throw new InputError('縮小版須為符合原圖比例且長邊不超過 1568 的 JPEG',415)
  return original.join('×')
}
