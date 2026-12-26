export const cities = {
  hangzhou: { city: '杭州', water: '西湖', ambience: '湖水声' },
  shanghai: { city: '上海', water: '黄浦江', ambience: '江水声' },
  chongqing: { city: '重庆', water: '长江', ambience: '江水声' },
  guangzhou: { city: '广州', water: '珠江', ambience: '江水声' },
  chengdu: { city: '成都', water: '锦江', ambience: '水声' },
  suzhou: { city: '苏州', water: '平江河', ambience: '水巷声' },
} as const;
export type City = keyof typeof cities;
export const cityIds = Object.keys(cities) as City[];

export function islandCity(name: string): City | null {
  if (/成都|chengdu/i.test(name)) return 'chengdu';
  if (/广州|廣州|guangzhou|\bcanton\b/i.test(name)) return 'guangzhou';
  if (/重庆|重慶|chongqing/i.test(name)) return 'chongqing';
  if (/上海|shanghai/i.test(name)) return 'shanghai';
  if (/杭州|hangzhou/i.test(name)) return 'hangzhou';
  if (/苏州(?!河)|蘇州(?!河)|suzhou(?!\s+creek)/i.test(name)) return 'suzhou';
  return null;
}
