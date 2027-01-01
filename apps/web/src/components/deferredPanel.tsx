import { useEffect, useState, type ComponentType } from "react";
import { LoadState } from "./LoadState";

// Keep chunk errors local so other tabs stay usable and a failed download can be retried.
export function deferredPanel<P extends object>(label: string, load: () => Promise<ComponentType<P>>) {
  let cached: ComponentType<P> | undefined;
  return function DeferredPanel(props: P) {
    const [Panel, setPanel] = useState(() => cached);
    const [attempt, setAttempt] = useState(0);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (Panel) return;
      let active = true;
      load().then(component => {
        cached = component;
        if (active) setPanel(() => component);
      }).catch(() => {
        if (active) setFailed(true);
      });
      return () => { active = false; };
    }, [Panel, attempt]);

    if (Panel) return <Panel {...props} />;
    if (failed) return <LoadState message={label + "加载失败"} retry={() => {
      setFailed(false);
      setAttempt(value => value + 1);
    }} />;
    return <LoadState message={"正在加载" + label + "…"} />;
  };
}
