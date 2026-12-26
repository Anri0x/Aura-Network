import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {NovaRobot} from '../src/components/NovaRobot';
import type {RobotState} from '../src/types';

function Companion(){
  const [state,setState]=useState<RobotState>('idle');
  useEffect(()=>{
    const change=(event:Event)=>setState((event as CustomEvent<RobotState>).detail);
    window.addEventListener('nova-state',change);
    return ()=>window.removeEventListener('nova-state',change);
  },[]);
  return <NovaRobot state={state} mouthLevel={state==='speaking'?0.7:0} onTap={()=>document.getElementById('mic')?.click()} ariaLabel="აურას მიკროფონი"/>;
}
createRoot(document.getElementById('nova')!).render(<Companion/>);
