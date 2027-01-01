import { useState } from 'react';
import { TripActionsDialog, type TripActions } from '../sync/TripActionsDialog';
import { ChevronDown, MessageCircle, Navigation, Plus, Undo2, Unplug, Volume2, VolumeX } from 'lucide-react';
import type { PlanProposal, TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { BrandMark } from '@/components/brand-mark';
import { EditionPicker, useEdition } from '../editions/Edition';
import { cities, cityIds, type City } from '../island3d/cities';
import { TripMenuSyncGroup, type SyncStatusSummary } from '../sync/SyncStatusControls';

type TopBarProps = {
  actions: TripActions;
  doc: TripDocument | null; resumeTrip: { current: TripDocument | null }; setDoc: (doc: TripDocument | null) => void;
  trips: TripDocument[]; busy: boolean; routeBusy: boolean; menuOpen: boolean; setMenuOpen: (v: boolean) => void;
  setLastOp: (op: string | null) => void; setProposal: (p: PlanProposal | null) => void; setCreateTab: (t: 'blank' | 'paste') => void;
  view: ReturnType<typeof useEdition>['view']; sampleFor: (city: City) => TripDocument | undefined; loadSample: (city: City) => Promise<void>;
  setFamilyPane: (p: 'discovery' | 'repair' | 'replay' | null) => void; openRepairExample: (mode?: 'repair' | 'replay') => Promise<void>;
  syncStatusSummary: SyncStatusSummary; pullCloudTrips: () => Promise<void>; pushCurrentToCloud: () => Promise<void>;
  openSessionDialog: (presetError?: string) => void; setDismissedConflictIds: (ids: string[]) => void; setConflictNotice: (msg: string) => void;
  edition: ReturnType<typeof useEdition>; undo: () => Promise<void>; lastOp: string | null; showSide: (pane: 'map' | 'assistant') => void;
  modeLabel: string; setSettingsOpen: (v: boolean) => void; soundOn: boolean; toggleSound: () => void;
  onTripOpen?: boolean; onToggleOnTrip?: () => void;
};

export function TopBar(props: TopBarProps) {
  const { doc, resumeTrip, setDoc, trips, busy, routeBusy, menuOpen, setMenuOpen, setLastOp, setProposal, setCreateTab, view, sampleFor, loadSample, setFamilyPane, openRepairExample, syncStatusSummary, pullCloudTrips, pushCurrentToCloud, openSessionDialog, setDismissedConflictIds, setConflictNotice, edition, undo, lastOp, showSide, modeLabel, setSettingsOpen, soundOn, toggleSound, onTripOpen = false, onToggleOnTrip } = props;
  const [dialog, setDialog] = useState<{ id: string; mode: 'delete' | 'members' } | null>(null);
  return (<>
    {doc && dialog?.id === doc.id && (props.actions.isOwner || dialog.mode === 'delete') &&
      <TripActionsDialog {...props.actions} doc={doc} mode={dialog.mode} onClose={() => setDialog(null)} />}
    <header className="topbar">
      <div className="topbar-inner page-width">
        <a className="brand" href="#home" aria-label="向野首页">
          <span className="brand-mark"><BrandMark /></span>
          <span className="brand-name">向野</span>
          <span className="brand-en">Morrow</span>
        </a>
        {!doc && resumeTrip.current && <Button variant="ghost" onClick={() => setDoc(resumeTrip.current)}>返回行程</Button>}
        {doc && <div className="trip-switcher">
          <span className="crumb-label">我的行程</span>
          <Button variant="ghost" className="trip-switch-button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <span>{doc.request.city || doc.core.trip.title}</span><ChevronDown data-icon="inline-end" />
          </Button>
          {menuOpen && <div className="trip-menu" role="menu" aria-label="已保存行程">
            {trips.map((trip) => <Button variant="ghost" role="menuitem" disabled={busy || routeBusy} aria-current={trip.id === doc.id ? 'page' : undefined} key={trip.id} onClick={() => { setDoc(trip); setMenuOpen(false); setLastOp(null); setProposal(null); }}>
              <span>{trip.request.city || trip.core.trip.title}</span><time className="num" dateTime={trip.request.startDate}>{trip.request.startDate}</time>
            </Button>)}
            <Button variant="ghost" role="menuitem" className="trip-menu-add" onClick={() => { setCreateTab('blank'); setMenuOpen(false); }}><Plus data-icon="inline-start" />新建行程</Button>
            {view === 'island' && cityIds.map(city => !sampleFor(city) &&
              <Button key={city} variant="ghost" role="menuitem" disabled={busy || routeBusy} onClick={() => void loadSample(city)}>
                {cities[city].city}浮岛示例
              </Button>)}
            <Button variant="ghost" role="menuitem" onClick={() => { setFamilyPane('discovery'); setMenuOpen(false); }}>还没想好去哪</Button>
            <Button variant="ghost" role="menuitem" disabled={busy} onClick={() => void openRepairExample('replay')}>回放一次冲突修正</Button>
            <Button variant="ghost" role="menuitem" disabled={busy} onClick={() => void openRepairExample()}>试试雨天改程示例</Button>
            {props.actions.isOwner && <Button variant="ghost" role="menuitem" disabled={busy || routeBusy || syncStatusSummary.syncBusy}
              onClick={() => { setMenuOpen(false); setDialog({ id: doc.id, mode: 'members' }); }}>行程成员</Button>}
            <Button variant="ghost" role="menuitem" disabled={busy || routeBusy || syncStatusSummary.syncBusy}
              onClick={() => { setMenuOpen(false); setDialog({ id: doc.id, mode: 'delete' }); }}>删除当前行程</Button>
            <TripMenuSyncGroup
              status={syncStatusSummary}
              onPull={() => void pullCloudTrips()}
              onPushCurrent={() => void pushCurrentToCloud()}
              onOpenSession={() => openSessionDialog()}
              onReviewConflicts={() => { setDismissedConflictIds([]); setMenuOpen(false); setConflictNotice(''); }}
            />
          </div>}
        </div>}
        <EditionPicker {...edition} />
        <div className="top-actions">
          {doc && <>
            <Button variant="ghost" onClick={() => void undo()} disabled={!lastOp || busy || routeBusy} aria-label="撤销上一项修改" title="撤销上一项修改"><Undo2 data-icon="inline-start" /><span className="undo-label">撤销</span></Button>
            {onToggleOnTrip && <Button variant={onTripOpen ? 'default' : 'outline'} className="today-entry-button" aria-pressed={onTripOpen} aria-label={onTripOpen ? '退出随行视图' : '进入随行视图'} title="当日随行视图" onClick={onToggleOnTrip}>
              <Navigation data-icon="inline-start" /><span className="today-entry-label">{onTripOpen ? '退出随行' : '随行'}</span>
            </Button>}
            <Button variant="outline" className="desktop-ai-toggle" onClick={() => showSide('assistant')} aria-controls="trip-assistant">
              <MessageCircle />打开对话
            </Button>
          </>}
          <Button variant="ghost" className="connection-trigger" aria-label="连接设置" title={'连接设置 · ' + modeLabel} onClick={() => setSettingsOpen(true)}>
            <Unplug /><span>{modeLabel}</span>
          </Button>
          <Button variant="ghost" size="icon-sm" className={`sound-toggle${soundOn ? ' is-on' : ''}`} aria-pressed={soundOn}
            aria-label={soundOn ? '关闭声效' : '开启声效'} title={soundOn ? '关闭声效' : '开启声效'} onClick={toggleSound}>
            {soundOn ? <Volume2 /> : <VolumeX />}
          </Button>
        </div>
      </div>
    </header>
  </>);
}
