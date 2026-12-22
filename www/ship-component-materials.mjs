// Capture authored variants on the source container, before cloning.
// Assign material references on individual meshes; never mutate shared materials.
export function captureComponentPaint(root, meshes, variants) {
    const paints=new Map();
    try {
        for(const paint of ["Blue","Red"]){
            variants.SelectVariant(root,paint);
            paints.set(paint,new Map(meshes.map(mesh=>[mesh.name,mesh.material])));
        }
    } finally {variants.SelectVariant(root,"Blue");}
    return paints;
}

export function applyComponentPaint(meshes, paint, materials, componentId) {
    const palette=materials.get(paint);
    if(!palette)throw new Error("Unknown component paint: "+paint);
    for(const mesh of meshes){
        const id=componentId(mesh);
        if(!palette.has(id))throw new Error("Unknown component: "+id);
        mesh.material=palette.get(id);
    }
}
