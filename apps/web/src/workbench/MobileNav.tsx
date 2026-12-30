import { CalendarDays, Map as MapIcon, MessageCircle, Navigation } from 'lucide-react';
import type { Pane } from './shared';

type MobileNavProps = {
  mobilePane: Pane;
  onSelectPane: (pane: Pane) => void;
  onTripOpen: boolean;
  onToggleOnTrip: () => void;
};

export function MobileNav({ mobilePane, onSelectPane, onTripOpen, onToggleOnTrip }: MobileNavProps) {
  return <nav className="mobile-nav" aria-label="手机视图">
    <button type="button" aria-pressed={!onTripOpen && mobilePane === 'itinerary'} onClick={() => onSelectPane('itinerary')}><CalendarDays />行程</button>
    <button type="button" aria-pressed={!onTripOpen && mobilePane === 'map'} data-cursor="map" data-cursor-label="路线" onClick={() => onSelectPane('map')}><MapIcon />路线</button>
    <button type="button" aria-pressed={!onTripOpen && mobilePane === 'assistant'} onClick={() => onSelectPane('assistant')}><MessageCircle />对话</button>
    <button type="button" aria-pressed={onTripOpen} onClick={onToggleOnTrip}><Navigation />随行</button>
  </nav>;
}
