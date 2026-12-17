// Deterministic, uncompressed ZIP container for already-compressed, verified JPEGs and GIFs.
// No filesystem extraction or user-controlled archive paths.
const table = Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=table[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
export function comicArchive(entries){
  if(!Array.isArray(entries)||!entries.length||entries.length>100)throw Error('Invalid archive');
  const local=[],central=[];let offset=0,total=0;
  for(const {name,bytes} of entries){
    if(!/^[A-Za-z0-9_-]+\.(?:jpg|gif|txt)$/.test(name)||!Buffer.isBuffer(bytes))throw Error('Invalid archive entry');
    total+=bytes.length;if(total>30*1024*1024)throw Error('Archive too large');
    const filename=Buffer.from(name),crc=crc32(bytes),head=Buffer.alloc(30),index=Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50);head.writeUInt16LE(20,4);head.writeUInt16LE(0x0800,6);head.writeUInt32LE(crc,14);head.writeUInt32LE(bytes.length,18);head.writeUInt32LE(bytes.length,22);head.writeUInt16LE(filename.length,26);
    index.writeUInt32LE(0x02014b50);index.writeUInt16LE(20,4);index.writeUInt16LE(20,6);index.writeUInt16LE(0x0800,8);index.writeUInt32LE(crc,16);index.writeUInt32LE(bytes.length,20);index.writeUInt32LE(bytes.length,24);index.writeUInt16LE(filename.length,28);index.writeUInt32LE(offset,42);
    local.push(head,filename,bytes);central.push(index,filename);offset+=head.length+filename.length+bytes.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}
