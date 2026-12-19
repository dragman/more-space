//! Expedition formations are independent of persistent loadout groups.
//! Formations always partition the living deployed units; a singleton is valid.
use crate::hex::CubeCoord;
use super::sim::{CellRef, UnitView};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Deserialize)]
pub struct FormationMove {
    pub unit_ids: Vec<u32>,
    pub to_cell_id: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExtractionOrder {
    pub unit_ids: Vec<u32>,
    pub start: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LootOrder {
    pub unit_id:u32,
    pub loot_id:u32,
    pub cargo_cell:Option<u32>,
}

/// Inventory interactions are immediate planning-phase actions, not turn orders.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag="type", rename_all="snake_case")]
pub enum CargoAction {
    Take { unit_id:u32, loot_id:u32, cell:u32 },
    Move { unit_id:u32, loot_id:u32, cell:Option<u32> },
    Transfer { from_unit:u32, to_unit:u32, loot_id:u32, cell:u32 },
}
#[derive(Debug, Clone, Deserialize)]
pub struct FormationTurn {
    pub moves: Vec<FormationMove>,
    #[serde(default)]
    pub extraction: Vec<ExtractionOrder>,
    #[serde(default)]
    pub loot:Vec<LootOrder>,
    #[serde(default)]
    pub cargo_moves:Vec<serde_json::Value>,
    #[serde(default)]
    pub cargo_transfers:Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FormationView {
    pub id: u32,
    pub unit_ids: Vec<u32>,
    pub anchor: CellRef,
    pub movement_range: u32,
}

#[derive(Debug, Clone)]
pub(crate) struct FormationBook {
    groups: BTreeMap<u32, BTreeSet<u32>>,
    next_id: u32,
}

impl FormationBook {
    pub(crate) fn new(pairs: impl IntoIterator<Item=(u32,u32)>) -> Self {
        let mut groups: BTreeMap<u32,BTreeSet<u32>>=BTreeMap::new();
        for (unit,group) in pairs { groups.entry(group).or_default().insert(unit); }
        let next_id=groups.keys().copied().max().unwrap_or(0)+1;
        Self { groups, next_id }
    }

    /// Apply only to a proposed copy until the sim accepts the whole turn.
    pub(crate) fn regroup(&mut self, ids:&[u32]) -> Result<(), &'static str> {
        let selected: BTreeSet<_>=ids.iter().copied().collect();
        if selected.is_empty() || selected.len()!=ids.len() ||
            selected.iter().any(|id| !self.groups.values().any(|g|g.contains(id))) {
            return Err("invalid formation members");
        }
        if self.groups.values().any(|g| *g==selected) { return Ok(()); }
        let id=self.next_id;
        self.next_id=id.checked_add(1).ok_or("formation IDs exhausted")?;
        for group in self.groups.values_mut() { group.retain(|u|!selected.contains(u)); }
        self.groups.retain(|_,g|!g.is_empty());
        self.groups.insert(id,selected);
        Ok(())
    }

    pub(crate) fn partitions(&self) -> Vec<Vec<u32>> { self.groups.values().map(|g|g.iter().copied().collect()).collect() }

    pub(crate) fn retain_live(&mut self, live:&BTreeSet<u32>) {
        for group in self.groups.values_mut() { group.retain(|u|live.contains(u)); }
        self.groups.retain(|_,g|!g.is_empty());
    }

    pub(crate) fn views(&self, units:&[UnitView]) -> Vec<FormationView> {
        self.groups.iter().filter_map(|(&id,group)| {
            let members:Vec<_>=units.iter().filter(|u|group.contains(&u.id)&&u.hp>0).collect();
            if members.is_empty(){return None;}
            let pivot=pivot_id(members.iter().map(|u|(u.id,CubeCoord::new(u.pos.q,-u.pos.q-u.pos.r,u.pos.r))));
            let member=members.iter().find(|u|u.id==pivot).expect("live formation member");
            Some(FormationView{id,unit_ids:members.iter().map(|u|u.id).collect(),anchor:member.pos.clone(),
                movement_range:members.iter().map(|u|u.movement_range).min().unwrap_or(0)})
        }).collect()
    }
}

/// Pick the actual member closest to the exact centroid, breaking ties by ID.
/// Squared cube norm is invariant under hex rotations and translation. The
/// chosen pivot therefore remains stable until the membership changes.
pub(crate) fn pivot_id(positions:impl IntoIterator<Item=(u32,CubeCoord)>)->u32 {
    let positions:Vec<_>=positions.into_iter().collect();
    let n=positions.len() as i64;
    assert!(n>0);
    let sum=positions.iter().fold([0i64;3],|a,(_,p)|[a[0]+i64::from(p.x),a[1]+i64::from(p.y),a[2]+i64::from(p.z)]);
    positions.iter().min_by_key(|(id,p)|{
        let d=[i64::from(p.x)*n-sum[0],i64::from(p.y)*n-sum[1],i64::from(p.z)*n-sum[2]];
        (d.iter().map(|v|v*v).sum::<i64>(),*id)
    }).expect("nonempty formation").0
}

/// Integer cube rounding of the centroid, using translation-invariant floor
/// rounding at ties so translating every member also translates the anchor.
pub(crate) fn anchor(positions:&[CubeCoord])->CubeCoord {
    assert!(!positions.is_empty());
    let n=positions.len() as i32;
    let sums=[positions.iter().map(|p|p.x).sum::<i32>(),positions.iter().map(|p|p.y).sum(),positions.iter().map(|p|p.z).sum()];
    let mut rounded=sums.map(|s|(s*2+n).div_euclid(2*n));
    let errors=[(rounded[0]*n-sums[0]).abs(),(rounded[1]*n-sums[1]).abs(),(rounded[2]*n-sums[2]).abs()];
    let i=if errors[0]>=errors[1]&&errors[0]>=errors[2]{0}else if errors[1]>=errors[2]{1}else{2};
    rounded[i]=-rounded[(i+1)%3]-rounded[(i+2)%3];
    CubeCoord::new(rounded[0],rounded[1],rounded[2])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_and_regroup_preserve_partition_and_ids() {
        let mut book=FormationBook::new([(1,1),(2,1),(3,1),(4,2)]);
        book.regroup(&[2]).unwrap();
        assert_eq!(book.groups[&1],BTreeSet::from([1,3]));
        let detached=book.next_id-1;
        book.regroup(&[2]).unwrap();
        assert!(book.groups.contains_key(&detached));
        book.regroup(&[2,4]).unwrap();
        assert!(!book.groups.contains_key(&2));
        book.retain_live(&BTreeSet::from([1,4]));
        assert_eq!(book.groups.values().flatten().copied().collect::<BTreeSet<_>>(),BTreeSet::from([1,4]));
        assert!(book.regroup(&[99]).is_err());
    }
    #[test]
    fn pivot_is_central_and_stable_under_rotations() {
        let members=[(1,CubeCoord::new(-2,2,0)),(2,CubeCoord::new(0,0,0)),(3,CubeCoord::new(2,-2,0))];
        assert_eq!(pivot_id(members),2);
        let mut rotated=members;
        for _ in 0..6 {
            rotated=rotated.map(|(id,p)|(id,CubeCoord::new(-p.y,-p.z,-p.x)));
            assert_eq!(pivot_id(rotated),2);
        }
    }
    #[test]
    fn anchor_moves_with_formation_at_rounding_ties() {
        let a=[CubeCoord::new(-2,1,1),CubeCoord::new(-1,0,1)];
        let b=a.map(|p|CubeCoord::new(p.x+1,p.y-1,p.z));
        let old=anchor(&a);let new=anchor(&b);
        assert_eq!(new,CubeCoord::new(old.x+1,old.y-1,old.z));
    }
}
