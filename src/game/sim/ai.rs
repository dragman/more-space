//! Common decision metadata emitted by the fleet controller and explicit orders.
use super::*;
#[derive(Clone)]
pub(super) struct IntentMeta {
    pub(super) intent_kind: DecisionIntent,
    pub(super) reason: String,
    pub(super) target: Option<CubeCoord>,
}
