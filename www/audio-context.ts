// One Web Audio context for the lifetime of the page. Scenes own their nodes.
let context:AudioContext|undefined;
export const sharedAudioContext={
 current():AudioContext|undefined{return context;},
 acquire():AudioContext{
  if(!context||context.state==="closed")context=new AudioContext();
  return context;
 }
};
