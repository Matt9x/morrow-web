import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, Compass, FilePlus2, Ticket, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RouteSliceArt, StampArt, TicketStubArt } from '@/components/paper-art';
import { observeReveal } from '@/ui/scroll-stage';
import { EditionCover, type Edition } from '../editions/Edition';
import { islandCity, type City } from '../island3d/cities';

export function FirstRun({ view, onCreate, onPasteTrip, onSample, onImport, onDiscover, onRepairSample, onReplay }: {
  view: Edition; onCreate: () => void; onPasteTrip: () => void; onSample: (city: City) => void; onImport: () => void;
  onDiscover: () => void; onRepairSample: () => void; onReplay: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [island,setIsland] = useState<City>(()=>islandCity(new URL(location.href).searchParams.get('city') ?? '') ?? 'hangzhou');
  const sample = () => onSample(view === 'island' ? island : 'hangzhou');
  useEffect(() => observeReveal(root.current), [view]);
  return <main ref={root} className="first-run page-width">
    <div className="first-run-copy">
      <p className="first-run-kicker" data-reveal="title"><span>杭州 · 12 月</span><span><span className="num">20</span> 日 · <span className="num">2</span> 人</span></p>
      <h1 data-reveal="title" style={{ '--reveal-delay': '40ms' } as CSSProperties}><span>行程常变，</span><span>已订不变</span></h1>
      <p className="first-run-lede" data-reveal="title" style={{ '--reveal-delay': '80ms' } as CSSProperties}>锁住车票与预约，其余随时微调。</p>
      <div className="first-run-actions" data-reveal="title" style={{ '--reveal-delay': '120ms' } as CSSProperties}>
        <Button size="lg" onClick={onCreate}><FilePlus2 data-icon="inline-start" />新建行程</Button>
        <Button variant="outline" size="lg" onClick={onImport}><Upload data-icon="inline-start" />导入行程备份</Button>
      </div>
      <div className="first-run-scenarios" data-reveal="entry" style={{ '--reveal-delay': '60ms' } as CSSProperties}>
        <button type="button" className="first-run-scenario" onClick={onPasteTrip}>
          <span className="scenario-icon"><Ticket aria-hidden="true" /></span>
          <span className="scenario-copy"><strong>已有行程临时有变？</strong><small>车票 · 粘贴即锁</small></span>
          <ArrowRight className="scenario-arrow" aria-hidden="true" />
        </button>
        <button type="button" className="first-run-scenario" onClick={onDiscover}>
          <span className="scenario-icon"><Compass aria-hidden="true" /></span>
          <span className="scenario-copy"><strong>还没想好去哪？</strong><small>候选 · 先比再选</small></span>
          <ArrowRight className="scenario-arrow" aria-hidden="true" />
        </button>
      </div>
      <div className="first-run-example" data-reveal="entry" style={{ '--reveal-delay': '120ms' } as CSSProperties}>
        <Button variant="link" onClick={sample} aria-describedby="sample-note">查看合成示例 <ArrowRight data-icon="inline-end" /></Button>
        <Button variant="link" onClick={onReplay}>回放一次冲突修正 <ArrowRight data-icon="inline-end" /></Button>
        <p id="sample-note">示例数据</p>
      </div>
    </div>
    <EditionCover view={view} sample={sample} city={island} setCity={setIsland}><div className="first-run-stage">
      <figure className="stage-card stage-ticket" data-cursor="ticket" data-cursor-label="试试改行程" data-reveal="art" style={{ '--reveal-delay': '80ms' } as CSSProperties}>
        <TicketStubArt />
        <figcaption><span>存根</span><span className="num">G100 · 08:15</span></figcaption>
      </figure>
      <figure className="stage-card stage-route" data-cursor="ticket" data-cursor-label="试试改行程" data-reveal="art" style={{ '--reveal-delay': '180ms' } as CSSProperties}>
        <RouteSliceArt />
        <figcaption><span>改道</span><span className="num">15:45 → 16:30</span></figcaption>
      </figure>
      <div className="stage-stamp" aria-hidden="true" data-reveal="art" style={{ '--reveal-delay': '260ms' } as CSSProperties}><StampArt /></div>
    </div></EditionCover>
  </main>;
}
