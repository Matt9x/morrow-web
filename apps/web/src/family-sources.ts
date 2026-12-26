// Official pages to consult when substituting real observations for exercise data.
const rail = { label: '铁路 12306 · 查车次和票价', url: 'https://www.12306.cn/index/' };
export const travelSourceLinks: Record<string, { label: string; url: string }[]> = {
  苏州: [rail, { label: '苏州市园林局 · 拙政园游览须知', url: 'https://ylj.suzhou.gov.cn/szsylj/ryxz/202407/921e9d7452614019bfabb78a4431a0ed.shtml' }],
  嘉兴: [rail, { label: '乌镇景区 · 官方预订与游览信息', url: 'https://www.ewuzhen.com/' }],
  无锡: [rail, { label: '太湖鼋头渚 · 景区公告', url: 'https://en.ytz.com.cn/' }],
  常州: [rail, { label: '常州博物馆 · 参观服务', url: 'https://www.czmuseum.cn/mobile/' }],
  杭州: [rail],
  湖州: [rail],
};
