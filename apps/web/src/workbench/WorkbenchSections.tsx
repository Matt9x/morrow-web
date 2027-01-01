import { ArrowRight, CalendarDays, ChevronDown, MapPin, Route, Settings2, Users } from 'lucide-react';
import { DEFAULT_CURRENCY, displayMoney } from '@morrow/web-core';
import type { TripDocument, ValidationFinding, ValidationResult } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CalendarPlus, Download, HardDrive, Share2, Upload } from 'lucide-react';
import { Count, RailPrint, type Edition } from '../editions/Edition';
import { Amap2DView } from './Amap2DView';
import { dateLabel, type ClientConfig, type FocusTarget, type Pane, type ReviewFocus } from './shared';

type TripIntroProps = {
  doc: TripDocument; dayIndex: number; view: Edition; chooseDay: (index: number) => void; showSide: (pane: 'map' | 'assistant') => void;
  setFamilyPane: (p: 'discovery' | 'repair' | 'replay' | null) => void; busy: boolean; isSynthetic: boolean;
  validation: ValidationResult | null; protectedVisits: Array<unknown>; unverifiedVisitCount: number;
  issueOpen: boolean; setIssueOpen: (v: boolean) => void; sortedIssues: ValidationFinding[];
  issueTarget: (finding: ValidationFinding) => FocusTarget & { label: string };
  focusFinding: (finding: ValidationFinding) => void; peekFinding: (finding: ValidationFinding) => void;
  setHovered: (v: ReviewFocus | null) => void;
};

export function TripIntro(props: TripIntroProps) {
  const { doc, dayIndex, view, chooseDay, showSide, setFamilyPane, busy, isSynthetic, validation, protectedVisits, unverifiedVisitCount, issueOpen, setIssueOpen, sortedIssues, issueTarget, focusFinding, peekFinding, setHovered } = props;
  return (<>
        <section className="trip-intro" aria-labelledby="trip-title">
          <div className="trip-intro-main">
            <h1 id="trip-title" className={doc.request.city.length > 6 ? "long-city" : undefined}>{doc.request.city ? `${doc.request.city}行程` : doc.core.trip.title}</h1>
            <div className="trip-meta">
              <span><CalendarDays /><time className="num" dateTime={doc.request.startDate}>{doc.request.startDate}</time> · <b className="num">{doc.request.dayCount}</b> 天</span>
              <span><Users /><b className="num">{doc.request.people}</b> 位同行</span>
              {doc.request.hotel && <span><MapPin />{doc.request.hotel}</span>}
            </div>
          </div>
          {view === 'rail' && <RailPrint index={dayIndex} total={doc.core.days.length} onNext={() => doc.core.days.length > 1 ? chooseDay((dayIndex + 1) % doc.core.days.length) : showSide('map')} />}
          <div className="trip-intro-status">
            <Button variant="outline" size="sm" onClick={() => setFamilyPane('repair')} disabled={busy}><Route data-icon="inline-start" />临时变化，尽量少改</Button>
            {isSynthetic && <Badge variant="outline">合成示例 · 非实时数据</Badge>}
            <Badge variant={validation?.status === 'FEASIBLE' ? 'positive' : validation?.status === 'CONFLICT' ? 'warning' : 'secondary'}>
              {validation?.status === 'FEASIBLE' ? '已检查' : validation?.status === 'CONFLICT' ? '有冲突' : '草案'}
            </Badge>
            {protectedVisits.length > 0 && <Badge variant="outline" data-testid="import-protection-summary">
              已保护 <span className="num">{protectedVisits.length}</span> 项 · <span className="num">{unverifiedVisitCount}</span> 个地点待核实
            </Badge>}
            {Boolean(validation?.findings.length) && <div className="issue-popover">
              <button type="button" className="issue-capsule" aria-expanded={issueOpen} aria-controls="issue-locator" onClick={() => setIssueOpen(!issueOpen)}>
                <span className="num">{validation?.findings.length}</span> 项待处理<ChevronDown aria-hidden="true" />
              </button>
              {issueOpen && <div id="issue-locator" className="issue-locator" role="group" aria-label="待处理事项定位">
                <p className="issue-locator-head">硬冲突在前 · 点击定位</p>
                <ol>{sortedIssues.map((finding, index) => {
                  const target = issueTarget(finding);
                  return <li key={`${finding.code}-${finding.entityId ?? 'trip'}-${index}`}>
                    <button type="button" onClick={() => focusFinding(finding)}
                      onMouseEnter={() => peekFinding(finding)} onFocus={() => peekFinding(finding)}
                      onMouseLeave={() => setHovered(null)} onBlur={() => setHovered(null)}>
                      <span className={`issue-severity${finding.severity === 'FAIL' ? ' is-fail' : ''}`}>{finding.severity === 'FAIL' ? '硬冲突' : '待核实'}</span>
                      <span className="issue-text">{finding.message}</span>
                      <span className="issue-target">{target.label}</span>
                    </button>
                  </li>;
                })}</ol>
              </div>}
            </div>}
          </div>
        </section>
  </>);
}

export function DayNav({ doc, currentDay, view, chooseDay, setShowEdit }: {
  doc: TripDocument; currentDay: TripDocument['core']['days'][number] | undefined; view: Edition;
  chooseDay: (index: number) => void; setShowEdit: (id: string | null) => void;
}) {
  return (<>
        <nav className="day-nav" aria-label="选择出行日期">
          <div className="day-tabs">{doc.core.days.map((day, index) => <button className="day-tab" key={day.id} data-note={index} data-cursor="ticket" data-cursor-label={day.visitIds.length+' 个地点'} onClick={() => chooseDay(index)} aria-pressed={day.id === currentDay?.id}>
            {view !== 'classic' && <span aria-hidden="true" className="day-no">{String(index+1).padStart(2,'0')}</span>}<strong>第 <span className="num">{index + 1}</span> 天</strong><time dateTime={day.date}>{dateLabel(day.date)}</time>
          </button>)}</div>
          <Button variant="outline" className="constraints-button" aria-label="行程约束" title="行程约束" onClick={() => setShowEdit('constraints')}><Settings2 data-icon="inline-start" /><span>行程约束</span></Button>
        </nav>
  </>);
}

type MapRoutePaneProps = {
  canSearch: boolean; busy: boolean; routeBusy: boolean; estimateDayRoutes: () => Promise<void>;
  doc: TripDocument; currentDay: TripDocument['core']['days'][number] | undefined;
  currentDayDetails: TripDocument['dayDetails'][string] | undefined; currentLegs: TripDocument['dayDetails'][string]['legs'];
  missingLegs: number; legPlaceName: (placeId: string) => string; dayDate: string; money: (minor: number) => string;
  view: Edition; clientConfig: ClientConfig | null; mapAvailable: boolean; mobilePane: Pane; assistantOpen: boolean;
  feedback: string; setFeedback: (msg: string) => void;
};

export function MapRoutePane(props: MapRoutePaneProps) {
  const { canSearch, busy, routeBusy, estimateDayRoutes, doc, currentDay, currentDayDetails, currentLegs, missingLegs, legPlaceName, dayDate, money, view, clientConfig, mapAvailable, mobilePane, assistantOpen, feedback, setFeedback } = props;
  return (<>
          <section className="map-pane" aria-label="路线记录">
            {canSearch && <div className="pane-heading">
              <div><h2>路线耗时</h2><p>高德 · 公共交通</p></div>
              <Button variant="outline" disabled={busy || routeBusy} onClick={() => void estimateDayRoutes()}><Route />{routeBusy ? '查询中…' : '查询当日路线'}</Button>
            </div>}

            <Amap2DView doc={doc} currentDay={currentDay} clientConfig={clientConfig} mapAvailable={mapAvailable}
              mobilePane={mobilePane} assistantOpen={assistantOpen} feedback={feedback} setFeedback={setFeedback} />


            <section className="route-section" id="route-section" data-cursor="map" data-cursor-label="路线" aria-labelledby="route-title">
              {view !== 'classic' && missingLegs === 0 && currentDayDetails?.anchor && currentDayDetails.endAnchor && currentLegs.every(leg => leg.durationMinutes !== null) && <div className="route-total" aria-label={'当日交通 ' + currentLegs.reduce((sum, leg) => sum + (leg.durationMinutes ?? 0), 0) + ' 分钟'}>
                <Count value={currentLegs.reduce((sum, leg) => sum + (leg.durationMinutes ?? 0), 0)} /> <span>分钟</span>
              </div>}
              <div className="route-summary">
                <div><h3 id="route-title">当日路线</h3><span><span className="num">{currentLegs.length}</span> 段{currentLegs.length > 0 && missingLegs > 0 && ` · 缺 ${missingLegs} 段`}</span></div>
              </div>
              {currentLegs.length === 0 && <div className="route-empty"><span className="route-empty-rule" aria-hidden="true" /><p>暂无路线</p></div>}
              {currentLegs.length > 0 && <ol className="route-leg-list" role="list" aria-label="当日交通路线详情">{currentLegs.map((fact, index) => {
                const expired = !fact.expiresAt || Date.parse(fact.expiresAt) <= Date.now();
                const dateMismatch = Boolean(fact.applicableDate && fact.applicableDate !== dayDate);
                const retrievedLabel = fact.retrievedAt ? new Intl.DateTimeFormat('zh-CN', { timeZone: doc.core.trip.timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(fact.retrievedAt)) : null;
                return <li className="route-leg" data-note={index} key={`${fact.fromPlaceId}-${fact.toPlaceId}-${index}`}>
                  <div className="route-leg-title">
                    <h4>{legPlaceName(fact.fromPlaceId)} <ArrowRight /><span className="sr-only">到</span> {legPlaceName(fact.toPlaceId)}</h4>
                    <Badge variant={expired || dateMismatch ? 'warning' : 'positive'}>{dateMismatch ? '日期不匹配' : expired ? '时效未知' : '有效'}</Badge>
                  </div>
                  <div className="route-leg-metrics"><span>{fact.mode === 'walk' ? '步行' : fact.mode === 'transit' ? '公共交通' : fact.mode === 'drive' ? '驾车' : '方式未知'}</span><span>{fact.durationMinutes == null ? '耗时未知' : <><span className="num">{fact.durationMinutes}</span> 分钟</>}</span><span>{fact.distanceMeters == null ? '距离未知' : <><span className="num">{(fact.distanceMeters / 1000).toFixed(1)}</span> km</>}</span></div>
                  <div className="route-leg-metrics secondary">
                    <span>步行 {fact.walkingMeters == null ? '未知' : <><span className="num">{fact.walkingMeters}</span> m</>}</span>
                    <span>换乘 {fact.transfers == null ? '未知' : <><span className="num">{fact.transfers}</span> 次</>}</span>
                    <span>车费 {fact.fareMinor == null ? '待核实' : <span className="num">{fact.provenance === 'AMAP' ? displayMoney(fact.fareMinor, DEFAULT_CURRENCY) : money(fact.fareMinor)}</span>}</span>
                    {fact.tollsMinor != null && fact.tollsMinor > 0 && <span>高速过路费（每车）<span className="num">{fact.provenance === 'AMAP' ? displayMoney(fact.tollsMinor, DEFAULT_CURRENCY) : money(fact.tollsMinor)}</span></span>}
                  </div>
                  <p className="route-leg-source">{fact.provenance === 'AMAP' ? '高德' : fact.provenance === 'USER' ? '手动' : '合成'} · {fact.applicableDate ? <span className="num">{fact.applicableDate}</span> : '日期未知'} · {retrievedLabel ? <span className="num">{retrievedLabel}</span> : '时间未知'}</p>
                </li>;
              })}</ol>}
            </section>
          </section>
  </>);
}

export function WorkspaceFooter({ feedback, exportWithExtras, setExportWithExtras, exportMd, exportIcs, exportJson, openShareCard, fileRef }: {
  feedback: string; exportWithExtras: boolean; setExportWithExtras: (v: boolean) => void;
  exportMd: () => void; exportIcs: () => void; exportJson: () => void; openShareCard: () => void; fileRef: { current: HTMLInputElement | null };
}) {
  return (<>
        <footer className="workspace-footer">
          <span className="save-indicator" role="status"><HardDrive />{feedback || '行程保存在此设备'}</span>
          <div className="export-actions">
            <label className="export-extras-label" title="在 Markdown 中包含待排地点与共享清单（不含私人笔记与私人清单）">
              <input type="checkbox" checked={exportWithExtras} onChange={event => setExportWithExtras(event.target.checked)} />含待排与共享清单
            </label>
            <Button variant="ghost" size="sm" onClick={exportMd}><Download data-icon="inline-start" />导出 Markdown</Button>
            <Button variant="ghost" size="sm" onClick={exportIcs}><CalendarPlus data-icon="inline-start" />导出日历（.ics）</Button>
            <Button variant="ghost" size="sm" onClick={exportJson} aria-describedby="backup-privacy"><Download data-icon="inline-start" />备份 JSON</Button>
            <Button variant="ghost" size="sm" onClick={openShareCard}><Share2 data-icon="inline-start" />分享长图</Button>
            <Button variant="ghost" size="sm" onClick={() => fileRef.current?.click()}><Upload data-icon="inline-start" />导入副本</Button>
            <small id="backup-privacy" className="basis-full">导出文件不含个人私有备注与清单，也不含预订号。</small>
          </div>
        </footer>
  </>);
}
