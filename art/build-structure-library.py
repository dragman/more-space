"""Package the two extracted hulls as a common, provenance-labelled part library."""
import base64
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
output = Path(sys.argv[1]).resolve()
reviews=[]
modules=[]
for ship in ("scout","dreadnought"):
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
        identifier=f"{ship}/{part['id']}"
        ports=part.get("ports",[])
        modules.append({"id":identifier,"source_ship":ship,"name":part["name"],"kind":part["kind"],
                        "asset":asset,"node":part["id"],"source_sha256":report["source_sha256"],
                        "triangles":sum(i["triangles"] for i in part["islands"]),
                        "origin":part.get("origin"),"ports":ports,
                        "interface_status":"paired source cut" if ports else
                        "existing equipment" if part["kind"]=="equipment" else "candidate; no engineered mating profile"})
    reviews.append(report)
lookup={m["id"]:m for m in modules}
if len(lookup)!=len(modules):
    raise RuntimeError("Duplicate library module ID")
for m in modules:
    for p in m["ports"]:
        other=lookup[f"{m['source_ship']}/{p['mates_with']['assembly']}"]
        mate=next(q for q in other["ports"] if q["id"]==p["mates_with"]["port"])
        if mate["profile_id"]!=p["profile_id"] or mate["mates_with"]["assembly"]!=m["node"]:
            raise RuntimeError("Non-reciprocal structural interface")
library={"version":1,"coordinate_system":"Canonical Blender: +Z up, -Y forward; exported GLB +Y up, +Z forward. Port vectors and origins use Blender local coordinates.",
         "status":"Experimental art library, not player equipment or a validated cross-hull fitting system.",
         "modules":modules}
(output/"structural-library.json").write_text(json.dumps(library,indent=2)+"\n")
template=(ROOT/"art/scout-structure-review.html").read_text()
payload=json.dumps({"reviews":reviews,"library":library},separators=(",",":")).replace("<","\\u003c")
(output/"scout-review.html").write_text(template.replace("__SCOUT_DATA__",payload))
print(f"Library contains {sum(m['kind']=='structure' for m in modules)} structural modules and {sum(m['kind']=='equipment' for m in modules)} equipment assemblies; 2 reciprocal source-cut interfaces.")
