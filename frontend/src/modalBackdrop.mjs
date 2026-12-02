// Native dialog backdrops retarget pointer events to the dialog itself. A
// direct hit within its bounds (padding, borders, etc.) is NOT a backdrop.
export function isBackdropHit(event,native=false){
  if(event.target!==event.currentTarget)return false;
  if(!native)return true;
  const {left,right,top,bottom}=event.currentTarget.getBoundingClientRect();
  return event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom;
}

// One real click closes only its own modal. Wait for click rather than
// unmounting on pointerdown: otherwise pointerup/click can reach the parent
// or controls behind a nested popup. Require both ends of the gesture to be
// on the backdrop; a drag from inside or into the dialog does not dismiss it.
const gestures=new WeakMap();
export function modalBackdropProps(onClose,{native=false,disabled=false}={}){
  return {
    onPointerDown(event){
      const node=event.currentTarget;
      gestures.delete(node);
      if(!isBackdropHit(event,native))return;
      event.stopPropagation();
      if(event.button===0&&event.isPrimary!==false)gestures.set(node,{pointerId:event.pointerId,ready:false});
    },
    onPointerUp(event){
      const node=event.currentTarget,gesture=gestures.get(node),outside=isBackdropHit(event,native);
      if(outside)event.stopPropagation();
      if(!gesture||gesture.pointerId!==event.pointerId||!outside){gestures.delete(node);return;}
      gesture.ready=true;
    },
    onPointerCancel(event){gestures.delete(event.currentTarget);},
    onClick(event){
      const node=event.currentTarget,gesture=gestures.get(node);
      gestures.delete(node);
      if(!isBackdropHit(event,native))return;
      event.stopPropagation();
      event.preventDefault();
      if(gesture?.ready&&!disabled)onClose?.();
    },
  };
}
