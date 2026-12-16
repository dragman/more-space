// Renderer-independent payload. The location is selected by the exploration
// harness until campaign deployments persist a universe/system/orbital ID.
export type EnvironmentKind = "orbit" | "belt" | "deep";
export type Vec3 = readonly [number, number, number];
export type Universe = { systems: System[] };
type System = { id: number; stars: { name: string }[]; orbitals: Orbital[] };
type Orbital = { name: string; kind: string; distance: number; moons: Orbital[] };
export type CelestialBody = {
    name: string; kind: "Planetoid" | "Moon"; position: Vec3; radius: number;
    baseColor: number; highlightColor: number; rim: number;
};
export type EnvironmentDescriptor = {
    kind: EnvironmentKind; systemId: number; location: string; seed: number;
    star: { name: string; position: Vec3; radius: number; color: Vec3 };
    bodies: CelestialBody[]; belt: boolean; skyTint: Vec3;
};

export function hashName(name: string): number {
    let h = 2166136261;
    for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
}

export function describeEnvironment(universe: Universe, kind: EnvironmentKind, systemId = 0): EnvironmentDescriptor {
    const system = universe.systems.find(s => s.id === systemId);
    if (!system || !system.stars.length) throw new Error("No stellar system at " + systemId);
    const planet = system.orbitals.find(o => o.kind === "Planetoid");
    const belt = system.orbitals.find(o => o.kind === "Asteroid Belt");
    if (kind === "orbit" && !planet) throw new Error("No planetoid in system " + systemId);
    if (kind === "belt" && !belt) throw new Error("No asteroid belt in system " + systemId);
    const location = kind === "orbit" ? planet!.name : kind === "belt" ? belt!.name : "Outer system";
    const seed = hashName(system.id + ":" + system.stars[0].name + ":" + location);
    const star = { name: system.stars[0].name, position: [-3500, 1800, -4200] as Vec3,
        radius: kind === "deep" ? 9 : 55, color: [1, .88, .72] as Vec3 };
    const bodies: CelestialBody[] = [];
    if (kind === "orbit") {
        bodies.push({ name: planet!.name, kind: "Planetoid", position: [-900,-2500,-800],
            radius: 1620, baseColor: 0x392f29, highlightColor: 0xc6aa80, rim:.19 });
        if (planet!.moons.length) bodies.push({name: planet!.moons[0].name, kind:"Moon",
            position:[720,-220,-1600],radius:45,baseColor:0x343a48,highlightColor:0x999eaa,rim:.025});
    }
    if (kind === "belt" && planet) bodies.push({ name:planet.name, kind:"Planetoid",
        position:[-900,-420,-2200],radius:110,baseColor:0x39332e,highlightColor:0x9e8d76,rim:.07 });
    return {kind, systemId, location, seed, star, bodies, belt:kind==="belt",
        skyTint: kind==="orbit" ? [.24,.35,.53] : kind==="belt" ? [.37,.27,.21] : [.24,.32,.58]};
}
