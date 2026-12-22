// Keep extraction independent of Babylon's importer and coordinate conversion.
// The caller supplies decoded source accessors, including every vertex attribute.
export function extractComponent(component, attributes, indices) {
    const vertices = component.vertex_ranges.flatMap(([start,count]) =>
        Array.from({length:count}, (_,i)=>start+i));
    const remap = new Map(vertices.map((source,local)=>[source,local]));
    if(remap.size!==vertices.length) throw new Error("Duplicate component vertex");
    const result = {};
    for(const [semantic,{data,size}] of Object.entries(attributes)){
        if(!Number.isInteger(size)||size<1||data.length%size)
            throw new Error("Invalid attribute: "+semantic);
        const local = new data.constructor(vertices.length*size);
        for(const [i,source] of vertices.entries()){
            if(source<0||(source+1)*size>data.length)
                throw new Error("Component vertex outside "+semantic);
            local.set(data.subarray(source*size,(source+1)*size),i*size);
        }
        result[semantic]={data:local,size};
    }
    const triangles=component.triangle_ranges.flatMap(([start,count])=>
        Array.from({length:count},(_,i)=>start+i));
    const localIndices=new Uint32Array(triangles.length*3);
    for(const [i,triangle] of triangles.entries()){
        for(let corner=0;corner<3;corner++){
            const local=remap.get(indices[triangle*3+corner]);
            if(local===undefined) throw new Error("Triangle outside component");
            localIndices[i*3+corner]=local;
        }
    }
    return {attributes:result,indices:localIndices};
}
