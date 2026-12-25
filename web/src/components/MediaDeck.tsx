import {Children,isValidElement,useLayoutEffect,useRef,type ReactNode,type ComponentProps} from 'react';
import {ChevronDown} from 'lucide-react';
import {bindGazeRange} from '../utils/spatialAim';
import './MediaDeck.css';

// Options stay inside the same scroll surface. A system picker would
// destroy the relative-mouse session even for a two-item choice.
export function DeckSelect({children,value,onValue,'aria-label':label}:{
  children:ReactNode;value:string|number;onValue:(value:string)=>void;'aria-label':string;
}){
  const options=Children.toArray(children).filter(item=>isValidElement<ComponentProps<'option'>>(item));
  const current=options.find(o=>String(o.props.value)===String(value));
  return <details className="md-select">
    <summary aria-label={label}><span>{current?.props.children??'请选择'}</span><ChevronDown size={14}/></summary>
    <div role="group" aria-label={label}>{options.map(({props})=>
      <button key={String(props.value)} type="button" disabled={props.disabled} aria-pressed={String(props.value)===String(value)}
        onClick={e=>{
          const list=e.currentTarget.closest('details');
          if(list){
            list.open=false;
            if(!list.closest('[data-free-look]'))list.querySelector('summary')?.focus({preventScroll:true});
          }
          onValue(String(props.value));
        }}>{props.children}</button>)}</div>
  </details>;
}

export function DeckRange({min,max,value,onValue,unit='%',label}:{
  min:number;max:number;value:number;onValue:(n:number)=>void;unit?:string;label:string;
}){
  const input=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{
    if(input.current)return bindGazeRange(input.current,onValue,1,n=>n+unit);
  },[onValue,unit]);
  return <span className="sc-volume md-range">
    <input aria-label={label} ref={input} type="range" min={min} max={max} step={1} value={value}
      aria-valuetext={value+unit} onChange={e=>onValue(e.currentTarget.valueAsNumber)}/>
    <span className="sc-line" aria-hidden="true"><i style={{width:(value-min)/(max-min)*100+'%'}}/></span>
  </span>;
}

export function DeckTabs<T extends string>({items,value,change,label,disabled}:{
  items:readonly (readonly [T,string])[];value:T;change:(value:T)=>void;label:string;disabled?:boolean;
}){
  return <div className="rp-choice md-tabs" role="group" aria-label={label}>
    {items.map(([id,name])=><button key={id} type="button" aria-pressed={value===id} disabled={disabled}
      onClick={e=>{
        change(id);
        const scroll=e.currentTarget.closest('.rp-scroll');
        if(scroll)scroll.scrollTop=0;
      }}>{name}</button>)}
  </div>;
}
