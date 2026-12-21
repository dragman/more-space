"""Package extracted and generated structural modules and their validated links."""
import base64
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parent.parent
output=Path(sys.argv[1]).resolve()
reviews=[];modules=[];links=[]
for ship in ("scout","dreadnought","hybrid"):
    report=json.loads((output/f"{ship}-structure-report.json").read_text())
    report["ship"]=ship.capitalize()
    if "images" not in report:
        report["images"]={f"{kind}-{view}":"data:image/jpeg;base64,"+
                          base64.b64encode((output/f"{ship}-structure-{kind}-{view}.jpg").read_bytes()).decode()
                          for kind in ("equipped","stripped") for view in ("top","oblique")}
    asset=f"{ship}-structure.glb"
    if not (output/asset).is_file() or not report["verified_reassembly"]:
        raise RuntimeError(f"Missing verified source extraction for {ship}")
    for part in report["assemblies"]:
        if ship=="hybrid" and not part.get("library_addition"):
            continue
        identifier=f"{ship}/{part['id']}"
        ports=part.get("ports",[])
        modules.append({"id":identifier,"source_ship":ship,"name":part["name"],"kind":part["kind"],
                        "asset":asset,"node":part["id"],"source_sha256":report["source_sha256"],
                        "source_module":part.get("source_module"),"source":part.get("source",ship.capitalize()),
                        "triangles":sum(i["triangles"] for i in part["islands"]),
                        "origin":part.get("origin"),"ports":ports,
                        "interface_status":"validated cross-hull adapter" if ship=="hybrid" and ports else
                        "paired source cut" if ports else "existing equipment" if part["kind"]=="equipment" else
                        "candidate; no engineered mating profile"})
    # Assembly-local port pairs become graph links between reusable module IDs.
    parts={a["id"]:a for a in report["assemblies"]}
    def module_id(part_id):
        part=parts[part_id]
        return part["source_module"] if ship=="hybrid" and not part.get("library_addition") else f"{ship}/{part_id}"
    seen=set()
    for a in parts.values():
        for p in a.get("ports",[]):
            b=parts[p["mates_with"]["assembly"]]
            q=next(q for q in b["ports"] if q["id"]==p["mates_with"]["port"])
            pair=tuple(sorted(((module_id(a["id"]),p["id"]),(module_id(b["id"]),q["id"]))))
            if pair in seen:continue
            if q["profile_id"]!=p["profile_id"] or q["mates_with"]["assembly"]!=a["id"]:
                raise RuntimeError("Non-reciprocal structural interface")
            seen.add(pair)
            links.append({"profile_id":p["profile_id"],"a":{"module":pair[0][0],"port":pair[0][1]},
                          "b":{"module":pair[1][0],"port":pair[1][1]},"validated_in":ship})
    reviews.append(report)

lookup={m["id"]:m for m in modules}
if len(lookup)!=len(modules):
    raise RuntimeError("Duplicate library module ID")
for link in links:
    for end in ("a","b"):
        p=link[end];module=lookup[p["module"]]
        port=next(q for q in module["ports"] if q["id"]==p["port"])
        if port["profile_id"]!=link["profile_id"]:
            raise RuntimeError("Incompatible profile family link")
library={"version":2,"coordinate_system":"Canonical Blender: +Z up, -Y forward; exported GLB +Y up, +Z forward. Port vectors and origins use Blender local coordinates.",
         "status":"Experimental art library; only the explicitly validated profile pairs may be composed. No runtime equipment changes.",
         "modules":modules,"validated_links":links}
(output/"structural-library.json").write_text(json.dumps(library,indent=2)+"\n")
template=(ROOT/"art/scout-structure-review.html").read_text()
payload=json.dumps({"reviews":reviews,"library":library},separators=(",",":")).replace("<","\\u003c")
(output/"scout-review.html").write_text(template.replace("__SCOUT_DATA__",payload))
print(f"Library contains {sum(m['kind']=='structure' for m in modules)} structural modules and {sum(m['kind']=='equipment' for m in modules)} equipment assemblies; {len(links)} validated links.")
