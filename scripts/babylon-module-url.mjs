// Data URL modules have no package resolution base. Resolve Babylon imports here,
// using the same installed ESM modules as the application.
export function resolveBabylonImports(source) {
    return source.replace(/(["'])(@babylonjs\/[^"'\s]+)\1/g, (_, quote, specifier) => {
        const resolved = import.meta.resolve(specifier === "@babylonjs/core" ? specifier : specifier.endsWith(".js") ? specifier : specifier + ".js");
        // Node ESM requires a file extension for Babylon deep imports.
        return JSON.stringify(resolved);
    });
}
