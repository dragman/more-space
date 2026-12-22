import {extractComponent} from "./ship-component-geometry.mjs";

// Preserve glTF's material/texture/variant definitions and let the existing
// Babylon loader perform its normal coordinate and vertex conversions.
export function componentGlb(source, ship) {
    const bytes=new Uint8Array(source);
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(view.getUint32(0,true)!==0x46546c67 || view.getUint32(4,true)!==2 ||
       view.getUint32(8,true)!==bytes.length || view.getUint32(16,true)!==0x4e4f534a)
        throw new Error("Invalid GLB");
    const jsonLength=view.getUint32(12,true), binStart=28+jsonLength;
    if(view.getUint32(binStart-4,true)!==0x004e4942) throw new Error("Missing GLB binary chunk");
    const gltf=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+jsonLength)));
    const binary=bytes.subarray(binStart,binStart+view.getUint32(binStart-8,true));
    if(gltf.buffers.length!==1 || gltf.buffers[0].uri) throw new Error("Expected embedded buffer");
    const node=gltf.nodes.find(n=>n.name===ship.node);
    const mesh=gltf.meshes[ship.mesh], primitive=mesh.primitives[ship.primitive];
    if(node?.mesh!==ship.mesh || mesh.primitives.length!==1 || (primitive.mode??4)!==4 ||
       primitive.attributes.POSITION!==ship.position_accessor || primitive.indices!==ship.index_accessor ||
       primitive.targets || node.skin!==undefined)
        throw new Error("Unsupported component source");
    const types={5121:[Uint8Array,"getUint8"],5123:[Uint16Array,"getUint16"],
        5125:[Uint32Array,"getUint32"],5126:[Float32Array,"getFloat32"]};
    const sizes={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
    function decode(index){
        const a=gltf.accessors[index], b=gltf.bufferViews[a.bufferView];
        const [Type,read]=types[a.componentType]??[];
        const size=sizes[a.type];
        if(!Type||!size||a.sparse||a.normalized||b.buffer!==0) throw new Error("Unsupported accessor");
        const width=Type.BYTES_PER_ELEMENT, stride=b.byteStride??size*width;
        const start=(b.byteOffset??0)+(a.byteOffset??0);
        const data=new Type(a.count*size);
        const dv=new DataView(binary.buffer,binary.byteOffset,binary.byteLength);
        for(let i=0;i<a.count;i++)for(let j=0;j<size;j++)
            data[i*size+j]=dv[read](start+i*stride+j*width,true);
        return {data,size};
    }
    const attributes=Object.fromEntries(Object.entries(primitive.attributes).map(([key,index])=>[key,decode(index)]));
    const indices=decode(primitive.indices).data;
    if(attributes.POSITION.data.length!==ship.vertex_count*3||indices.length!==ship.triangle_count*3)
        throw new Error("Component source count mismatch");
    const chunks=[binary];
    let offset=binary.length;
    function append(data,original,target){
        const padding=(4-offset%4)%4;
        if(padding){chunks.push(new Uint8Array(padding));offset+=padding;}
        const raw=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
        const bufferView=gltf.bufferViews.push({buffer:0,byteOffset:offset,byteLength:raw.length,target})-1;
        chunks.push(raw);offset+=raw.length;
        const size=sizes[original.type];
        const accessor={bufferView,componentType:target===34963?5125:original.componentType,
            count:data.length/size,type:original.type};
        if(original.min||original.max){
            accessor.min=Array(size).fill(Infinity);accessor.max=Array(size).fill(-Infinity);
            for(let i=0;i<data.length;i++){
                const j=i%size;accessor.min[j]=Math.min(accessor.min[j],data[i]);
                accessor.max[j]=Math.max(accessor.max[j],data[i]);
            }
        }
        return gltf.accessors.push(accessor)-1;
    }
    delete node.mesh;
    node.children=[...(node.children??[])];
    for(const component of ship.components){
        const part=extractComponent(component,attributes,indices);
        // Centre positions on the manifest pivot; node translation restores
        // the authored pose. Other attributes remain in the original basis.
        const positions=part.attributes.POSITION.data;
        for(let i=0;i<positions.length;i++)positions[i]-=component.pivot[i%3];
        const attrs=Object.fromEntries(Object.entries(part.attributes).map(([key,{data}])=>
            [key,append(data,gltf.accessors[primitive.attributes[key]],34962)]));
        const index=append(part.indices,gltf.accessors[primitive.indices],34963);
        const meshIndex=gltf.meshes.push({name:component.id,primitives:[{...primitive,attributes:attrs,indices:index}]})-1;
        node.children.push(gltf.nodes.push({name:component.id,mesh:meshIndex,translation:component.pivot,extras:{componentId:component.id}})-1);
    }
    const pad=(4-offset%4)%4;
    if(pad){chunks.push(new Uint8Array(pad));offset+=pad;}
    gltf.buffers[0].byteLength=offset;
    const json=new TextEncoder().encode(JSON.stringify(gltf));
    const jsonSize=Math.ceil(json.length/4)*4;
    const out=new Uint8Array(28+jsonSize+offset), header=new DataView(out.buffer);
    for(const [at,value] of [[0,0x46546c67],[4,2],[8,out.length],[12,jsonSize],[16,0x4e4f534a],
        [20+jsonSize,offset],[24+jsonSize,0x004e4942]])header.setUint32(at,value,true);
    out.fill(32,20,20+jsonSize);out.set(json,20);
    let cursor=28+jsonSize;
    for(const chunk of chunks){out.set(chunk,cursor);cursor+=chunk.length;}
    return out;
}
