import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createSampleTrip, displayMoney } from '@morrow/web-core';
import { describeChanges } from '../conversation/diff';
import { FitCard } from '../family-discovery/Discovery';
import { assess, gentle, newDraft, samples } from '../family-discovery/decisions';
import { ConstraintsDialog } from './ConstraintsDialog';
import { EditVisitDialog } from './EditVisitDialog';
import { MapRoutePane, WorkspaceFooter } from './WorkbenchSections';

const noop = () => undefined;
const save = async () => true;

describe('workbench edits and projections', () => {
  it('uses a placeholder for unknown walking distances but still shows zero', () => {
    const draft = newDraft();
    draft.members[0]!.wish = gentle;
    const fit = (walk: number | null) => renderToStaticMarkup(<FitCard draft={draft} selected={false} onSelect={noop}
      item={assess(draft, { ...samples[0]!, walk })} />);
    expect(fit(null)).toContain('单日步行距离待核');
    expect(fit(null)).not.toContain('null 米');
    expect(fit(0)).toContain('0 米');
    const doc = createSampleTrip('杭州', 1);
    const diff = (maxWalkMeters: number | null) => describeChanges(doc, [{ kind: 'setConstraints', request: { maxWalkMeters } }]);
    expect(diff(null)[0]?.after).toBe('未设置');
    expect(diff(0)[0]?.after).toBe('0 m');
  });

  it('renders actionable inline validation and keeps locked stops read-only', () => {
    const doc = createSampleTrip();
    const visit = doc.core.visits[0]!;
    const render = () => renderToStaticMarkup(<EditVisitDialog target={visit.id} title={visit.title} doc={doc} setTitle={noop} onSave={save} onClose={noop} />);
    expect(render()).toContain('目标日期');
    visit.minimumStayMinutes = -1;
    expect(render()).toContain('停留时长请填写');
    visit.minimumStayMinutes = 5;
    doc.visitDetails[visit.id]!.protection = { locked: true, reason: 'booking' };
    expect(render()).toMatch(/<fieldset[^>]* disabled/);
    const constraints = () => renderToStaticMarkup(<ConstraintsDialog doc={doc} onSave={save} onClose={noop} />);
    doc.request.maxTransfers = 1.5;
    expect(constraints()).toContain('最多换乘次数请填写');
    doc.request.maxTransfers = null;
    doc.request.dailyEnd = doc.request.dailyStart;
    expect(constraints()).toContain('结束时间要晚于开始时间');
  });

  it('shows nonzero AMap tolls as CNY per vehicle, independent of trip currency and fares', () => {
    const doc = createSampleTrip('杭州', 1);
    const day = doc.core.days[0]!;
    const details = doc.dayDetails[day.id]!;
    const route = { ...details.legs[0]!, provenance: 'AMAP' as const, mode: 'drive' as const, fareMinor: null };
    const render = (tollsMinor: number | null) => renderToStaticMarkup(<MapRoutePane doc={doc} currentDay={day} currentDayDetails={details}
      currentLegs={[{ ...route, tollsMinor }]} dayDate={day.date} legPlaceName={id => id} money={n => displayMoney(n, 'JPY')}
      missingLegs={2} canSearch={false} busy={false} routeBusy={false} estimateDayRoutes={async () => {}}
      view="classic" mobilePane="map" clientConfig={null} mapAvailable={false} assistantOpen={false} feedback="" setFeedback={noop} />);
    expect(render(1350)).toContain('高速过路费（每车）');
    expect(render(1350)).toContain('¥13.50');
    expect(render(0)).not.toContain('高速过路费');
    expect(render(null)).not.toContain('高速过路费');
  });

  it('describes the JSON backup’s privacy boundary visibly and on the export control', () => {
    const html = renderToStaticMarkup(<WorkspaceFooter feedback="" exportWithExtras={false} setExportWithExtras={noop}
      exportMd={noop} exportIcs={noop} exportJson={noop} openShareCard={noop} fileRef={{ current: null }} />);
    expect(html).toContain('aria-describedby="backup-privacy"');
    expect(html).toContain('导出文件不含个人私有备注与清单');
  });
});
