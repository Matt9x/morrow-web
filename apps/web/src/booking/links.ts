import { routeLegAt, type RouteFact, type TripDocument } from '@morrow/web-core';

// IDs for the sample destinations and common gateways from https://hotels.ctrip.com/citylist
const hotelCities = new Map(Object.entries({ 北京: 1, 上海: 2, 重庆: 4, 杭州: 17, 成都: 28, 深圳: 30, 南京: 12, 苏州: 14, 广州: 32, 宁波: 375 }));
const navigationModes = { walk: 'walk', transit: 'bus', drive: 'car', unknown: 'car' } as const;

export type BookingLink = { label: string; href: string };

function visitContext(doc: TripDocument, visitId: string) {
  const visit = doc.core.visits.find((item) => item.id === visitId);
  if (!visit) return null;
  const place = doc.core.places.find((item) => item.id === visit.placeId);
  const day = doc.core.days.find((item) => item.id === visit.dayId);
  if (!place || !day) return null;
  return { visit, place, day };
}

export function buildBookingLinks(doc: TripDocument, visitId: string): BookingLink[] {
  const context = visitContext(doc, visitId);
  if (!context) return [];
  const { place, day } = context;
  const city = doc.request.city.trim();
  const locationName = place.name.trim();
  const query = [city, locationName].filter(Boolean).join(' ');
  const encodedCity = encodeURIComponent(city);
  const cityId = hotelCities.get(city.replace(/市$/, ''));
  const encodedDate = encodeURIComponent(day.date);
  const encodedQuery = encodeURIComponent(query);
  const links: BookingLink[] = [];
  const coordinate = place.coordinate;

  if (coordinate) {
    const position = coordinate.longitude + ',' + coordinate.latitude;
    const details = doc.dayDetails[day.id];
    const index = day.visitIds.indexOf(visitId);
    const from = index === 0 ? details?.anchor?.id : doc.core.visits.find(v => v.id === day.visitIds[index - 1])?.placeId;
    const matches = (leg: RouteFact) => leg.toPlaceId === place.id && (!from || leg.fromPlaceId === from)
      && (!leg.applicableDate || leg.applicableDate === day.date);
    const slot = routeLegAt(details, index);
    const incoming = slot && matches(slot) ? slot : details?.legSlots ? undefined : details?.legs.find(matches);
    const mode = navigationModes[incoming?.mode ?? 'unknown'];
    links.push({ label: '高德地点', href: 'https://uri.amap.com/marker?position=' + encodeURIComponent(position) + '&name=' + encodeURIComponent(locationName) + '&coordinate=gaode&callnative=1' });
    links.push({ label: '高德导航', href: 'https://uri.amap.com/navigation?to=' + encodeURIComponent(position + ',' + locationName) + '&mode=' + mode + '&coordinate=gaode&callnative=1' });
  }
  links.push({ label: '高德搜索', href: 'https://uri.amap.com/search?keyword=' + encodedQuery + '&city=' + encodedCity + '&callnative=1' });
  links.push({ label: '携程酒店', href: 'https://hotels.ctrip.com/hotels/list?' + (cityId ? 'city=' + cityId + '&' : '') + 'cityName=' + encodedCity + '&checkin=' + encodedDate + '&checkout=' + encodeURIComponent(nextDate(day.date)) });
  links.push({ label: '携程火车票', href: 'https://trains.ctrip.com/webapp/train/list?dStationName=' + encodedCity + '&dDate=' + encodedDate + '&ticketType=0' });
  return links;
}

function nextDate(value: string): string {
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isNaN(parsed.getTime()) ? value : new Date(parsed.getTime() + 86_400_000).toISOString().slice(0, 10);
}
