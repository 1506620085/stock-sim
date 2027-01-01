import { CircleAlert, Inbox, LoaderCircle } from "lucide-react";

type Props = { message: string; empty?: boolean; retry?: () => void };
export function LoadState({message,empty,retry}: Props) {
  const Icon = retry ? CircleAlert : empty ? Inbox : LoaderCircle;
  return <div className="load-state" role={retry?"alert":"status"}>
    <Icon aria-hidden size={19} className={!retry&&!empty?"spinning":undefined} />
    <span>{message}</span>
    {retry && <button type="button" className="secondary-button" onClick={retry}>重新加载</button>}
  </div>;
}
