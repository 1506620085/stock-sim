import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function TooltipWrap({
  tip,
  children,
  placement = "top",
}: {
  tip: string;
  children: ReactNode;
  placement?: "top" | "bottom";
}) {
  const [point, setPoint] = useState<{left:number;top:number} | null>(null);
  function show(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const half = Math.min(110, (window.innerWidth-20)/2);
    const left = Math.max(half+10, Math.min(rect.left+rect.width/2,window.innerWidth-half-10));
    const below = placement==="bottom" && rect.bottom+90 < window.innerHeight;
    setPoint({left, top:below ? rect.bottom+6 : Math.max(8,rect.top-72)});
  }
  useEffect(()=>{
    if (!point) return;
    const dismiss = () => setPoint(null);
    window.addEventListener("scroll",dismiss,true);
    window.addEventListener("resize",dismiss);
    return ()=>{
      window.removeEventListener("scroll",dismiss,true);
      window.removeEventListener("resize",dismiss);
    };
  },[point]);
  return (
    <span className="tooltip-wrap" onMouseEnter={e=>show(e.currentTarget)} onMouseLeave={()=>setPoint(null)}
      onFocus={e=>show(e.currentTarget)} onBlur={()=>setPoint(null)}>
      {children}
      {point && createPortal(<span className="day-tip" role="tooltip" style={point}>{tip}</span>,document.body)}
    </span>
  );
}
