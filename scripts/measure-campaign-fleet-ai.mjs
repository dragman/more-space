// Manual matched-seed benchmark: 12 deployments, player holds for 15 turns.
// Run against a built WASM package (not part of the CI browser gate).
import fs from 'node:fs';import * as w from '../pkg/more_space.js';
w.initSync({module:fs.readFileSync(new URL('../pkg/more_space_bg.wasm',import.meta.url))});
const u=s=>{const r=JSON.parse(s);if(!r.ok)throw Error(s);return r.value};
const totals={turns:0,combatTurns:0,playerCombatTurns:0,attacks:0,enemyLoot:0,enemyExited:0};
for(let seed=42;seed<54;seed++){
 u(w.init_campaign());let log=u(w.campaign_deploy_formed(BigInt(seed),'[1,2]'));
 const own=new Set(log.units.filter(x=>x.team_id===0).map(x=>x.id));
 for(let i=0;i<15 && log.units.some(x=>own.has(x.id));i++){
  log=u(w.campaign_submit_formed(BigInt(i+1),BigInt(i),JSON.stringify({moves:[]}))).resolved_turn;
  totals.turns++;
  const attacks=log.events.filter(e=>e.type==='attack');
  totals.combatTurns+=Number(attacks.length>0);totals.playerCombatTurns+=Number(attacks.some(e=>own.has(e.attacker_id)||own.has(e.target_id)));totals.attacks+=attacks.length;
  totals.enemyLoot+=log.events.filter(e=>['loot_recovered','module_recovered'].includes(e.type)&&!own.has(e.unit_id)).length;
  totals.enemyExited+=log.events.filter(e=>e.type==='unit_exited'&&!own.has(e.unit_id)).length;
 }
}
console.log(totals);
